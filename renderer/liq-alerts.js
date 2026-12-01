/**
 * Alerts for price breaking through estimated liquidation pools, grouped.
 *
 * A breakout runs through a ladder of pools, often several in a minute, and
 * a notification per pool would bury the one that matters. So the pools
 * broken in one move on one side make an episode:
 *
 *   - the first break is notified at once;
 *   - the breaks after it are held;
 *   - the episode ends after QUIET_MS without a new break, or MAX_MS after it
 *     began, and if anything was held, one summary of the whole episode goes;
 *   - an episode that begins on the side last notified, within REARM_MS and
 *     not an ATR further, begins quietly: chop through a range is not news;
 *   - in between, a break is notified at once when it is "far": price has gone
 *     another hourly ATR past the last notified price (FAR_ATR of them), or it
 *     breaks the side's largest pool. A fixed percentage could not say "far"
 *     for both coins: BTC's hourly ATR is about 0.6%, ZEC's 1.5%.
 *   - at most HOUR_CAP notifications an hour; held breaks wait for the next.
 *
 * A break on the other side ends the episode (with its summary) and opens a
 * new one. Pools are remembered when the map names them, because price
 * reaching one wipes it from the map: a pool is broken when the live price
 * reaches it from the side it was named on. Pools closer than half an hourly
 * ATR are one (ZEC's pools sit 0.3% apart, its ATR is near 3%). Pools named on the wrong side of
 * the price (passed while nothing watched) are dropped without a word.
 *
 * Pure logic, no timers: the card feeds it prices and the clock, and sends
 * what comes back.
 */

export const LIQ_ALERT = Object.freeze({
  /**
   * A pool is watched if it holds at least this share of its side's largest.
   * Replayed over 2026-11-24 to 12-01 (one map a 5 minutes, 1m prices): 0.5
   * gave BTC 1.7 notifications a day, ETH 2.1, ZEC 6.6; 0.3 gave 3.3, 3.7, 10.9.
   */
  MIN_SHARE: 0.5,
  /** Pools closer than this (a share of price) are one pool. */
  SAME: 0.002,
  /** A pool the map has not named for this long is forgotten. */
  FORGET_MS: 60 * 60 * 1000,
  /** Longer than the map's 5-minute rebuild, which names the next pools of a trend. */
  QUIET_MS: 10 * 60 * 1000,
  MAX_MS: 30 * 60 * 1000,
  FAR_ATR: 1,
  HOUR_CAP: 4,
  /** Pools closer than this many hourly ATRs are one pool too, the larger kept. */
  GAP_ATR: 0.5,
  /** A new episode on the side last notified, this soon and not an ATR further, starts quietly. */
  REARM_MS: 30 * 60 * 1000,
});

/** Average true range over the last `n` closed bars ({high, low, close}, oldest first). */
export function atr(bars, n = 14) {
  if (!Array.isArray(bars) || bars.length < 2) return NaN;
  const tr = [];
  for (let i = 1; i < bars.length; i++) {
    const { high, low } = bars[i];
    const prev = bars[i - 1].close;
    if (![high, low, prev].every(Number.isFinite)) continue;
    tr.push(Math.max(high - low, Math.abs(high - prev), Math.abs(low - prev)));
  }
  const last = tr.slice(-n);
  return last.length ? last.reduce((a, b) => a + b, 0) / last.length : NaN;
}

export class LiqAlertTracker {
  constructor(opts = {}) {
    this.o = { ...LIQ_ALERT, ...opts };
    /** {side: 'short'|'long', price, usd, top, seen} */
    this.pools = [];
    this.atr = NaN;
    this.episode = null;
    /** Times of notifications sent, for the hourly cap. */
    this.sent = [];
    /** The last notification: {side, price, t}. */
    this.last = null;
  }

  setAtr(value) {
    this.atr = Number.isFinite(value) && value > 0 ? value : NaN;
  }

  /**
   * The pools the map names now (LiquidationMap.levels(price)), at `price`.
   * New ones are remembered; known ones refreshed.
   */
  updateLevels(levels, price, now) {
    if (!levels || !(price > 0)) return;
    for (const [list, side] of [[levels.above, 'short'], [levels.below, 'long']]) {
      if (!Array.isArray(list) || !list.length) continue;
      const max = Math.max(...list.map((l) => l.usd || 0));
      for (const l of list) {
        const share = Number.isFinite(l.share) ? l.share : max > 0 ? l.usd / max : 0;
        if (!(l.price > 0) || !(share >= this.o.MIN_SHARE)) continue;
        // Named on the wrong side of the price: already passed.
        if (side === 'short' ? l.price <= price : l.price >= price) continue;
        const top = share >= 0.999;
        // One pool, if close: a fixed share of price, or half an hourly ATR on a coin that moves more.
        const gap = Math.max(this.o.SAME * l.price, Number.isFinite(this.atr) ? this.o.GAP_ATR * this.atr : 0);
        const known = this.pools.find((p) => p.side === side && Math.abs(p.price - l.price) < gap);
        if (!known) this.pools.push({ side, price: l.price, usd: l.usd, top, seen: now });
        else if (Math.abs(known.price / l.price - 1) < this.o.SAME || l.usd >= known.usd) Object.assign(known, { price: l.price, usd: l.usd, top, seen: now });
        else Object.assign(known, { top: known.top || top, seen: now });
      }
      // Only one largest a side: the newest naming decides.
      for (const p of this.pools) if (p.side === side && p.seen !== now) p.top = false;
    }
    this.pools = this.pools.filter((p) => now - p.seen <= this.o.FORGET_MS);
  }

  /** A live price. Returns the notifications to send now. */
  onPrice(price, now) {
    if (!(price > 0)) return [];
    if (this.episode) this.episode.lastPrice = price;
    const out = [];
    const hit = this.pools.filter((p) => (p.side === 'short' ? price >= p.price : price <= p.price));
    if (!hit.length) return this.tick(now, price);
    this.pools = this.pools.filter((p) => !hit.includes(p));
    for (const side of ['short', 'long']) {
      const mine = hit.filter((p) => p.side === side).sort((a, b) => (side === 'short' ? a.price - b.price : b.price - a.price));
      if (!mine.length) continue;
      let ep = this.episode;
      if (ep && ep.side !== side) {
        out.push(...this.close(now));
        ep = null;
      }
      if (!ep) {
        ep = this.episode = { side, start: now, last: now, all: [], held: [], noticePrice: NaN, lastPrice: price };
        ep.all.push(...mine);
        ep.held.push(...mine);
        // Back through pools on the side just notified, without getting further: held for the summary.
        const L = this.last;
        const quiet =
          L &&
          L.side === side &&
          now - L.t < this.o.REARM_MS &&
          !mine.some((p) => p.top) &&
          !(Number.isFinite(this.atr) && (price - L.price) * (side === 'short' ? 1 : -1) >= this.o.FAR_ATR * this.atr);
        if (quiet) ep.noticePrice = L.price;
        else out.push(...this.send('start', price, now));
        continue;
      }
      ep.last = now;
      ep.all.push(...mine);
      ep.held.push(...mine);
      const dir = side === 'short' ? 1 : -1;
      const far = Number.isFinite(this.atr) && Number.isFinite(ep.noticePrice) && (price - ep.noticePrice) * dir >= this.o.FAR_ATR * this.atr;
      const top = mine.some((p) => p.top);
      if (top || far) out.push(...this.send(top ? 'top' : 'far', price, now));
    }
    return out.concat(this.tick(now, price));
  }

  /** The clock: ends a quiet or long episode with its summary. */
  tick(now, price = NaN) {
    const ep = this.episode;
    if (!ep) return [];
    if (now - ep.last < this.o.QUIET_MS && now - ep.start < this.o.MAX_MS) return [];
    return this.close(now, price);
  }

  close(now, price = NaN) {
    const ep = this.episode;
    if (!ep) return [];
    const out = ep.held.length ? this.send('summary', Number.isFinite(price) ? price : ep.lastPrice, now) : [];
    this.episode = null;
    return out;
  }

  /** One notification of the held breaks (or, for a summary, the whole episode), within the cap. */
  send(kind, price, now) {
    const ep = this.episode;
    this.sent = this.sent.filter((t) => now - t < 3600 * 1000);
    if (this.sent.length >= this.o.HOUR_CAP) return [];
    const pools = kind === 'summary' ? ep.all : ep.held;
    if (!pools.length) return [];
    ep.held = [];
    ep.noticePrice = price;
    this.sent.push(now);
    this.last = { side: ep.side, price, t: now };
    const prices = pools.map((p) => p.price);
    return [
      {
        kind,
        side: ep.side,
        count: pools.length,
        from: prices[0],
        to: prices[prices.length - 1],
        usd: pools.reduce((s, p) => s + (p.usd || 0), 0),
        top: pools.some((p) => p.top),
        price,
        atr: this.atr,
      },
    ];
  }
}
