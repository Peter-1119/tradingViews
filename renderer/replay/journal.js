/**
 * The journal of one question, kept for working out later, by hand or by a
 * program, what the drawings and the trades had to do with what price did.
 * Saved as one line of JSON per question (main/replay/journal.js); the format
 * is in docs/guide/replay.md, under Journal.
 *
 * Everything is in real prices, whatever was shown, and in unix seconds of the
 * replay's own time. A drawing is kept as its versions, one per change, each
 * with the replay time it held from and to. What price did at a drawing is
 * worked out at the end from the 5m bars, and only after the drawing was made:
 * what came before was what it was drawn from.
 */

import { FIELDS, STEP } from './tape.js';

export const VERSION = 1;
/** The Fibonacci ratios drawn (drawing-layer.js), as numbers. */
export const FIB_RATIOS = [-1, -0.618, -0.272, 0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
/** Enough for any question played by hand; a bound on a runaway, not a target. */
const TOUCHES_MAX = 5000;
const NEAR = 3;

const same = (x, y) => (!x && !y) || (x && y && x.time === y.time && Math.abs(x.price - y.price) <= Math.abs(y.price) * 1e-9);
/** To `places` decimals: shares of price need no more. */
const round = (n, places = 6) => Math.round(n * 10 ** places) / 10 ** places;

export class Journal {
  /** @param {{code: string, symbol: string, start: number}} question */
  constructor({ code, symbol, start }) {
    this.code = code;
    this.symbol = symbol;
    this.start = start;
    this.wallStart = Date.now();
    /** id -> {id, kind, iv, versions: [{from, to, color, a, b}]} */
    this.drawings = new Map();
    /** id -> the object last seen, to skip what has not changed. */
    this.seen = new Map();
    this.trades = [];
  }

  /**
   * The drawings as they are at replay time `now`. `factor` takes a shown price
   * to the real one.
   */
  observe(list, now, factor) {
    const real = (p) => p && { time: p.time, price: p.price * factor };
    const next = new Map();
    for (const d of list) {
      next.set(d.id, d);
      if (this.seen.get(d.id) === d) continue;
      const entry = this.drawings.get(d.id) || { id: d.id, kind: d.kind, iv: d.iv || null, versions: [] };
      this.drawings.set(d.id, entry);
      const last = entry.versions[entry.versions.length - 1];
      const a = real(d.a);
      const b = real(d.b);
      // Back again after an undo, or the same drawing in other prices.
      if (last && last.to === null && last.color === d.color && same(last.a, a) && same(last.b, b)) continue;
      if (last && last.to === null) last.to = now;
      entry.versions.push({ from: now, to: null, color: d.color || null, a, b });
    }
    for (const [id] of this.seen) {
      if (next.has(id)) continue;
      const versions = this.drawings.get(id).versions;
      const last = versions[versions.length - 1];
      if (last.to === null) last.to = now;
    }
    this.seen = next;
  }

  /** A finished trade, from the desk, in shown prices. */
  trade(trade, factor) {
    const real = (n) => (n ? n * factor : n);
    const note = trade.note || '';
    this.trades.push({
      ...trade,
      entry: real(trade.entry),
      exit: real(trade.exit),
      stop: real(trade.stop),
      takes: (trade.takes || []).map((x) => ({ ...x, price: real(x.price) })),
      note,
      tags: tagsOf(note),
    });
  }

  /**
   * The line to keep, or null when there is nothing in it.
   * @param {{raw: Float64Array, end: number, seconds: Record<string, number>, extra: object}} at
   *        `raw` the real 5m records, `end` the furthest replay time reached,
   *        `seconds` an interval's length by its name
   */
  entry({ raw, end, seconds, extra = {} }) {
    if (!this.drawings.size && !this.trades.length) return null;
    const drawings = [...this.drawings.values()].map((d) => ({
      ...d,
      versions: d.versions.map((v) => ({ ...v, snap: snapsOf(raw, seconds[d.iv], v) })),
    }));
    let touches = [];
    for (const d of drawings) {
      d.versions.forEach((v, i) => {
        for (const part of partsOf(d.kind, v)) {
          for (const x of episodes(raw, part.at, v.from, v.to === null ? end : Math.min(v.to, end))) touches.push({ id: d.id, v: i, part: part.name, ...x });
        }
      });
    }
    touches.sort((x, y) => x.from - y.from);
    const truncated = touches.length > TOUCHES_MAX;
    if (truncated) touches = touches.slice(0, TOUCHES_MAX);
    const trades = this.trades.map((x) => ({
      ...x,
      near: nearby(drawings, x.openedAt, x.entry),
      stopNear: nearby(drawings, x.openedAt, x.stop, 1)[0] || null,
    }));
    return {
      app: 'TapeCard',
      kind: 'replay-journal',
      version: VERSION,
      savedAt: new Date().toISOString(),
      code: this.code,
      symbol: this.symbol,
      start: this.start,
      end,
      bars: Math.max(0, Math.round((end - this.start) / STEP)),
      wallSec: Math.round((Date.now() - this.wallStart) / 1000),
      ...extra,
      drawings,
      touches,
      truncated,
      trades,
    };
  }
}

/** The words after #, in order, once each. */
export function tagsOf(note) {
  return [...new Set((note.match(/#[^\s#，,。]+/g) || []).map((x) => x.slice(1)))];
}

/** Each line or zone of a drawing version: `at(time)` its [low, high] then, or null. */
export function partsOf(kind, { a, b }) {
  if (kind === 'level') return [{ name: 'level', at: () => [a.price, a.price] }];
  if (kind === 'rect') {
    const range = [Math.min(a.price, b.price), Math.max(a.price, b.price)];
    return [{ name: 'zone', at: () => range }];
  }
  if (kind === 'trend') {
    if (a.time === b.time) return [];
    const slope = (b.price - a.price) / (b.time - a.time);
    // Carried on past its far end, as a trend line is read.
    return [{ name: 'line', at: (time) => (time < Math.min(a.time, b.time) ? null : [a.price + slope * (time - a.time), a.price + slope * (time - a.time)]) }];
  }
  if (kind === 'fib') {
    return FIB_RATIOS.map((r) => {
      const price = b.price - (b.price - a.price) * r;
      return { name: String(r), at: () => (price > 0 ? [price, price] : null) };
    });
  }
  return [];
}

const sideOf = (price, [lo, hi]) => (price > hi ? 'above' : price < lo ? 'below' : 'inside');

/**
 * Every time price came to a line or zone: from the first 5m bar in [from, to)
 * that reached it to the last one in a row that did. `approach` is where the
 * close before was; `exit` where price went on leaving, null while it had not
 * left by `to`. `depth` is how far past the near side it went, as a share of
 * price; `closedThrough` how many closes were on the far side.
 */
export function episodes(raw, at, from, to) {
  const out = [];
  let ep = null;
  let before = null;
  for (let o = 0; o < raw.length; o += FIELDS) {
    const time = raw[o];
    if (time + STEP > to) break;
    const close = raw[o + 4];
    const range = at(time + STEP / 2);
    if (time < from) {
      if (range) before = sideOf(close, range);
      continue;
    }
    if (!range) {
      before = null;
      continue;
    }
    const [lo, hi] = range;
    const high = raw[o + 2];
    const low = raw[o + 3];
    if (low <= hi && high >= lo) {
      if (!ep) ep = { from: time, to: 0, bars: 0, approach: before, exit: null, result: null, depth: 0, closedThrough: 0 };
      ep.to = time + STEP;
      ep.bars += 1;
      if (ep.approach === 'above') {
        ep.depth = Math.max(ep.depth, (lo - low) / lo);
        if (close < lo) ep.closedThrough += 1;
      } else if (ep.approach === 'below') {
        ep.depth = Math.max(ep.depth, (high - hi) / hi);
        if (close > hi) ep.closedThrough += 1;
      }
    } else if (ep) {
      ep.exit = low > hi ? 'above' : 'below';
      out.push(finish(ep));
      ep = null;
    }
    before = sideOf(close, range);
  }
  if (ep) out.push(finish(ep));
  return out;
}

function finish(ep) {
  const sided = ep.approach === 'above' || ep.approach === 'below';
  ep.result = !ep.exit || !sided ? null : ep.exit === ep.approach ? 'held' : 'broke';
  ep.depth = round(Math.max(0, ep.depth));
  return ep;
}

/**
 * Which of open, high, low and close of its candle each end of a drawing lies
 * on: the snap Ctrl gives. Null for an end that is on none, or not known.
 */
export function snapsOf(raw, sec, { a, b }) {
  const one = (p) => {
    if (!p || !sec) return null;
    const bucket = Math.floor(p.time / sec) * sec;
    let bar = null;
    for (let o = 0; o < raw.length; o += FIELDS) {
      const time = raw[o];
      if (time < bucket) continue;
      if (time >= bucket + sec) break;
      if (!bar) bar = { open: raw[o + 1], high: raw[o + 2], low: raw[o + 3], close: raw[o + 4] };
      bar.high = Math.max(bar.high, raw[o + 2]);
      bar.low = Math.min(bar.low, raw[o + 3]);
      bar.close = raw[o + 4];
    }
    if (!bar) return null;
    return ['high', 'low', 'open', 'close'].find((k) => Math.abs(bar[k] - p.price) <= bar[k] * 1e-7) || null;
  };
  return { a: one(a), b: b ? one(b) : null };
}

/** The `n` lines nearest to `price` among those standing at `time`, distance as a share of price. */
export function nearby(drawings, time, price, n = NEAR) {
  if (!(price > 0)) return [];
  const out = [];
  for (const d of drawings) {
    d.versions.forEach((v, i) => {
      if (v.from > time || (v.to !== null && v.to <= time)) return;
      for (const part of partsOf(d.kind, v)) {
        const range = part.at(time);
        if (!range) continue;
        const gap = price > range[1] ? price - range[1] : price < range[0] ? price - range[0] : 0;
        out.push({ id: d.id, v: i, part: part.name, dist: round(gap / price) });
      }
    });
  }
  return out.sort((x, y) => Math.abs(x.dist) - Math.abs(y.dist)).slice(0, n);
}
