/**
 * The depth and liquidation gauge: the order book's depth and the forced
 * liquidations, put on a scale that means the same on every coin.
 *
 * Why not dollars. Measured on 2026-12-06, the money resting within 1% of the
 * price ran from about $20K (ORDI spot) to over $60M (BTC perpetual), three
 * thousand times apart, so no dollar line says "thin" on both. Divided by
 * what takers usually trade, the same books came to between 2 and 56
 * minutes, most of them 5 to 25.
 *
 * Depth, in minutes. The asks within 1% over the usual taker buying a minute
 * (the median five-minute bar of the last day, over five): how long ordinary
 * buying would take to lift the price 1% if nobody added an order. The bids
 * likewise against taker selling. A real push trades many times the usual
 * rate, so the minutes are a comparison between coins and sides, not a
 * forecast.
 *
 * Liquidations, ranked. A five-minute sum of one side's liquidations is
 * ranked among the coin's own five-minute sums that had any, over what the
 * app has recorded (big orders and the liquidation marks are ranked the same
 * way). With too little recorded it falls back to the sum as a share of the
 * perpetual's usual five-minute volume.
 *
 * Fuel. After a burst, the last minute against the burst's largest minute:
 * still burning, or down to a fraction of its peak. The rule a trader
 * described -- wait until the forced buying is used up before shorting a
 * squeeze -- is this second state. It says the forced orders slowed, not
 * that price will turn.
 */

/** Minutes of usual taker flow: below each, the side reads as this. */
export const DEPTH_BANDS = [
  { below: 2.5, level: 'thin' },
  { below: 5, level: 'lean' },
  { below: 20, level: 'normal' },
  { below: Infinity, level: 'thick' },
];
/**
 * Under this much within 1% (USDT) a side is small whatever the minutes say:
 * a coin that trades $400 a minute reads as thick at $24K, which one trader
 * can still lift.
 */
export const SMALL_USD = 100_000;
/** Bids over asks past this (or under its inverse) is one side heavier. */
export const IMBALANCE = 1.5;
/** The depth's own recent median: samples kept, and needed before it is shown. */
export const OWN_KEEP_MS = 60 * 60_000;
export const OWN_MIN_MS = 10 * 60_000;
/** A side that moved this far from its own median is called out. */
export const OWN_MOVE = 0.3;

/** Liquidation sums are taken over this window, and history in buckets of it. */
export const LIQ_WINDOW_MS = 5 * 60_000;
/** The burst is looked for within this, a minute at a time. */
export const BURST_MS = 15 * 60_000;
const MINUTE = 60_000;
/** History buckets needed before ranking; fewer fall back to volume. */
export const MIN_RANKED = 30;
/** Percentile bands of the coin's own five-minute sums. */
export const LIQ_RANKS = [
  { from: 0.99, level: 'extreme' },
  { from: 0.95, level: 'large' },
  { from: 0.8, level: 'raised' },
  { from: 0, level: 'normal' },
];
/** The fallback: the sum as a share of the usual five-minute volume. */
export const LIQ_VOLUME = [
  { from: 0.08, level: 'extreme' },
  { from: 0.03, level: 'large' },
  { from: 0.01, level: 'raised' },
  { from: 0, level: 'normal' },
];
const LEVEL_ORDER = ['none', 'normal', 'raised', 'large', 'extreme'];
/** A burst still burning: the last minute holds this share of its peak minute. */
export const BURNING = 0.5;
/** Faded: the last two minutes together hold at most this share of the peak minute. */
export const FADED = 0.25;
/** ...and the peak minute is at least this old. */
export const FADE_AFTER_MS = 3 * MINUTE;

function median(values) {
  const s = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * The usual taker flow from five-minute bars ({buyVolume, volume, close,
 * quoteVolume}), the forming bar left out by the caller.
 * @returns {{buyPerMin, sellPerMin, volume5m}} USDT; NaN when there are no bars
 */
export function flowBaseline(bars) {
  const buys = [];
  const sells = [];
  const vols = [];
  for (const b of bars || []) {
    const quote = Number.isFinite(b.quoteVolume) ? b.quoteVolume : b.volume * b.close;
    if (!(quote >= 0)) continue;
    const share = b.volume > 0 && b.buyVolume >= 0 ? Math.min(1, b.buyVolume / b.volume) : 0.5;
    buys.push(quote * share);
    sells.push(quote * (1 - share));
    vols.push(quote);
  }
  return { buyPerMin: median(buys) / 5, sellPerMin: median(sells) / 5, volume5m: median(vols) };
}

function depthLevel(minutes) {
  if (!Number.isFinite(minutes)) return null;
  return DEPTH_BANDS.find((b) => minutes < b.below).level;
}

/**
 * The depth readout (order-book.js depthAround) on the coin-free scale.
 * `own` is {bid, ask}: the side's median 1% depth over the recent past, or
 * null while too little has been seen.
 * @returns {null|{
 *   bid: {usd, minutes, level, own}, ask: {usd, minutes, level, own},
 *   ratio, heavier: 'bid'|'ask'|null, partial: number|null, verdict
 * }}
 */
export function readDepth(depth, baseline, own = null) {
  if (!depth || !baseline) return null;
  const bidUsd = depth.bid[0];
  const askUsd = depth.ask[0];
  // The book reaches less than 1% out on a side: the sum is short of it.
  const reach = Math.min(depth.reach?.bid ?? 1, depth.reach?.ask ?? 1);
  const partial = reach < 0.0099 ? reach : null;
  const side = (usd, perMin, ownMedian) => {
    const minutes = perMin > 0 ? usd / perMin : NaN;
    return {
      usd,
      minutes,
      level: depthLevel(minutes),
      own: ownMedian > 0 ? usd / ownMedian - 1 : null,
      small: usd < SMALL_USD,
    };
  };
  const bid = side(bidUsd, baseline.sellPerMin, own && own.bid);
  const ask = side(askUsd, baseline.buyPerMin, own && own.ask);
  const ratio = askUsd > 0 ? bidUsd / askUsd : NaN;
  const heavier = ratio >= IMBALANCE ? 'bid' : ratio > 0 && ratio <= 1 / IMBALANCE ? 'ask' : null;
  return { bid, ask, ratio, heavier, partial, small: bid.small || ask.small, verdict: depthVerdict(bid, ask) };
}

/**
 * The one line a beginner reads first. Only 'thin' warns: BTC, ETH and SOL
 * spot sat at 5 to 7 minutes on an ordinary day, by the lean band's edge,
 * and a warning that is on most of the time is not read.
 */
function depthVerdict(bid, ask) {
  const thin = (s) => s.level === 'thin';
  if (!bid.level || !ask.level) return 'unknown';
  if (thin(ask) && thin(bid)) return 'bothThin';
  if (thin(ask) && ask.minutes < bid.minutes) return 'askThin';
  if (thin(bid)) return 'bidThin';
  if (thin(ask)) return 'askThin';
  return 'ok';
}

/**
 * Keeps the 1% depth a side once a second for OWN_KEEP_MS, for each side's
 * own median: "half what it was an hour ago" is the other half of thin.
 */
export class DepthHistory {
  constructor() {
    this.samples = [];
  }

  clear() {
    this.samples = [];
  }

  add(t, depth) {
    if (!depth) return;
    this.samples.push({ t, bid: depth.bid[0], ask: depth.ask[0] });
    const cutoff = t - OWN_KEEP_MS;
    while (this.samples.length && this.samples[0].t < cutoff) this.samples.shift();
  }

  /** {bid, ask} medians, or null until OWN_MIN_MS has been seen. */
  own() {
    const s = this.samples;
    if (s.length < 2 || s[s.length - 1].t - s[0].t < OWN_MIN_MS) return null;
    return { bid: median(s.map((x) => x.bid)), ask: median(s.map((x) => x.ask)) };
  }
}

/* -------------------------------------------------------- liquidations */

/**
 * Each side's five-minute sums with any liquidations, in fixed buckets,
 * from events ({t, side, usd}, oldest first) before `beforeMs`.
 * @returns {number[]} sorted ascending, both sides pooled
 */
export function historySums(events, beforeMs) {
  const buckets = new Map();
  for (const e of events) {
    if (e.t >= beforeMs) break;
    const key = `${Math.floor(e.t / LIQ_WINDOW_MS)}:${e.side}`;
    buckets.set(key, (buckets.get(key) || 0) + e.usd);
  }
  return [...buckets.values()].filter((v) => v > 0).sort((a, b) => a - b);
}

/** The share of `sorted` strictly below `value`. */
function percentile(sorted, value) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return sorted.length ? lo / sorted.length : NaN;
}

function rankLevel(sum, history, volume5m) {
  if (!(sum > 0)) return { level: 'none', pct: null, by: null };
  if (history.length >= MIN_RANKED) {
    const pct = percentile(history, sum);
    return { level: LIQ_RANKS.find((b) => pct >= b.from).level, pct, by: 'rank' };
  }
  if (volume5m > 0) {
    const share = sum / volume5m;
    return { level: LIQ_VOLUME.find((b) => share >= b.from).level, pct: null, by: 'volume' };
  }
  return { level: 'normal', pct: null, by: null };
}

const atLeast = (level, floor) => LEVEL_ORDER.indexOf(level) >= LEVEL_ORDER.indexOf(floor);

/**
 * One side's liquidations now.
 * @param {{t, side, usd}[]} events  oldest first, at least the last BURST_MS
 * @param {'long'|'short'} side
 * @param {number} now  ms
 * @param {number[]} history  historySums from before the burst window
 * @param {number} volume5m  the perpetual's usual five-minute volume, USDT
 * @returns {{
 *   sum5, share, level, pct, by,
 *   burst: null|{peakUsd, peakAt, peakLevel, lastUsd, recentUsd, fuel: 'burning'|'faded'|'cooling'}
 * }}
 */
export function readSide(events, side, now, history, volume5m) {
  const minutes = new Array(BURST_MS / MINUTE).fill(0);
  let sum5 = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    const age = now - e.t;
    if (age >= BURST_MS) break;
    if (age < 0 || e.side !== side) continue;
    minutes[Math.floor(age / MINUTE)] += e.usd;
    if (age < LIQ_WINDOW_MS) sum5 += e.usd;
  }
  const share = volume5m > 0 ? sum5 / volume5m : NaN;
  const now5 = rankLevel(sum5, history, volume5m);

  // The burst: the largest five-minute run of minutes within the window.
  const per = LIQ_WINDOW_MS / MINUTE;
  let best = 0;
  for (let i = 0; i + per <= minutes.length; i++) {
    let s = 0;
    for (let k = i; k < i + per; k++) s += minutes[k];
    if (s > best) best = s;
  }
  const bestLevel = rankLevel(best, history, volume5m).level;
  let burst = null;
  if (atLeast(bestLevel, 'large')) {
    let peakIdx = 0;
    for (let i = 1; i < minutes.length; i++) if (minutes[i] > minutes[peakIdx]) peakIdx = i;
    const peakUsd = minutes[peakIdx];
    const lastUsd = minutes[0];
    const recentUsd = minutes[0] + minutes[1];
    let fuel = 'cooling';
    if (lastUsd >= peakUsd * BURNING) fuel = 'burning';
    else if (peakIdx * MINUTE >= FADE_AFTER_MS && recentUsd <= peakUsd * FADED) fuel = 'faded';
    burst = { peakUsd, peakAt: now - peakIdx * MINUTE, peakLevel: bestLevel, lastUsd, recentUsd, fuel };
  }
  return { sum5, share, ...now5, burst };
}

/**
 * Both sides, from everything recorded (oldest first).
 * @returns {{long, short, ranked: number, verdict}}
 */
export function readLiquidations(events, now, volume5m) {
  const history = historySums(events, now - BURST_MS);
  const long = readSide(events, 'long', now, history, volume5m);
  const short = readSide(events, 'short', now, history, volume5m);
  return { long, short, ranked: history.length, verdict: liqVerdict(long, short) };
}

/**
 * The line read first: the side whose burst is larger speaks. Shorts being
 * liquidated are forced buys (a squeeze up), longs forced sells.
 */
function liqVerdict(long, short) {
  const pick = [short, long]
    .map((s, i) => ({ s, side: i === 0 ? 'short' : 'long' }))
    .filter((x) => x.s.burst)
    .sort((a, b) => b.s.burst.peakUsd - a.s.burst.peakUsd)[0];
  if (!pick) return atLeast(long.level, 'raised') || atLeast(short.level, 'raised') ? 'some' : 'quiet';
  return `${pick.side}_${pick.s.burst.fuel}`;
}
