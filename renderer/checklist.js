/**
 * The condition checklist: where the tape stands on a handful of reads, each
 * one bullish, neutral or bearish, so a trader can see at a glance how many
 * line up. It is not a signal and gives no entry; it says which conditions
 * hold right now, on five-minute bars, whatever interval the card shows.
 *
 * The conditions are the ones that held up in a month of written calls
 * checked against what happened (the user's prediction log), plus the
 * user's own liquidation rule:
 *
 *   liq      Price reached a named liquidation pool. If it did not
 *            accelerate there (no volume burst, no OI drop, no close
 *            through), that is a reversal warning; if it did, the move has
 *            fuel. A level is remembered from when it was named, because
 *            price reaching it wipes it from the map.
 *   flow     The last 30 minutes, opening or closing: new longs, short
 *            covering, new shorts or long closing, by ΔOI and taker side.
 *   spot     Spot following the perpetual over the last hour. A rise bought
 *            only on the perpetual is shown but not counted against: in two
 *            years of hourly bars it gave back no more often than any other
 *            rise (69% against 66% half given back within four hours, BTC),
 *            though it was the lesson the written calls trusted most.
 *   cb       Coinbase's premium over Binance spot (USDT corrected).
 *   crowd    The crowd's long share against its own 30 days. Most crowded
 *            is a warning, not a confirmation, and a slow one: on 500 days
 *            of Bybit's ratio the week after was weak (BTC -2.6% against
 *            -0.8%), the next day barely different.
 *   top      The top traders' position ratio over four hours.
 *   flush    A volume burst with open interest falling: forced exits. On a
 *            down bar the selling has cleared; on an up bar the squeeze has.
 *   funding  Negative funding is shorts paying: fuel for a squeeze.
 *   session  Thursday (UTC) was the one weekday weak across years and
 *            coins; the US open (21:00-24:00 Taipei) turns the tape fastest,
 *            so the rest is read with care then.
 *   trend    Price against the 1h and 4h 20-bar averages.
 *
 * A volume burst (liq, flush) is measured against the same five-minute slot
 * on earlier days of the same kind (weekday or weekend, UTC), not against the
 * last 24 hours: against the day's median, 39% of the bars over three times
 * it fell in the US open's four hours, which hold 17% of the bars. The day's
 * median stands in while the slot has too few days behind it.
 *
 * The rows read different spans of time, and so different traders: a flush
 * is the last fifteen minutes, the crowd is ranked against thirty days. Their
 * votes are not added together; each row belongs to a horizon (HORIZONS) and
 * each horizon is counted on its own, so a fifteen-minute read and a
 * thirty-day one neither cancel nor pile up. Short decides a five-minute
 * trade; mid and long are the background it is taken against.
 *
 * evaluate() is pure: the card gathers the inputs (cardview.loadChecklist)
 * and draws the rows.
 */

export const STEP = 300;

/** Every threshold in one place; the rows' hints are written from these. */
export const RULES = Object.freeze({
  /** A pool counts as reached within this share of its price. */
  liqTouch: 0.0015,
  /** How long a named pool is remembered (ms). */
  liqMemoryMs: 90 * 60 * 1000,
  /** Acceleration: a bar this many times its slot's median volume... */
  liqVolMult: 2.5,
  /** ...or open interest falling this share over the touch and the next bar... */
  liqOiDrop: 0.002,
  /** ...or a close this far through the level. */
  liqThrough: 0.003,
  /** flow: bars read (30 minutes). */
  flowBars: 6,
  /** flow: the leading kind must hold this share of the four. */
  flowLead: 0.4,
  /** spot: bars summed (an hour). */
  spotBars: 12,
  /** spot: a net under this share of the volume is "flat". */
  spotFlat: 0.03,
  /** cb: premium (%) above which US buyers lead, below which they sell. */
  cbBull: 0.03,
  cbBear: -0.02,
  /** crowd: percentiles of its 30 days. */
  crowdHigh: 0.9,
  crowdLow: 0.1,
  /** top: change in long share (points) over four hours. */
  topMove: 1,
  /** flush: bars looked at, volume multiple, OI drop. */
  flushBars: 3,
  flushVolMult: 3,
  flushOiDrop: 0.003,
  /** Volume baseline: the same slot's median over this many earlier days of its kind... */
  slotDays: 20,
  /** ...once at least this many are there; the last 24 hours' median until then. */
  slotMin: 4,
  /** funding, per 8 hours, as a fraction. */
  fundingHigh: 0.0003,
  /** trend: averages' length. */
  maLen: 20,
});

const median = (values) => {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

const pct = (x, digits = 1) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(digits)}%`;
const usd = (x) => {
  const a = Math.abs(x);
  const s = a >= 1e9 ? `${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : `${(a / 1e3).toFixed(0)}K`;
  return `${x < 0 ? '−' : ''}$${s}`;
};

/**
 * Each five-minute slot's usual volume: (seconds) -> the median volume of the
 * same slot on the last `slotDays` days of the same kind (weekday or weekend,
 * UTC), or NaN with fewer than `slotMin`. `bars` is a few weeks of 5m bars,
 * oldest first; a bar is not its own baseline.
 */
export function slotBaseline(bars, R = RULES) {
  const kind = (sec) => {
    const day = new Date(sec * 1000).getUTCDay();
    return day === 0 || day === 6 ? 1 : 0;
  };
  const bySlot = new Map();
  for (const b of bars || []) {
    if (!(b.volume >= 0)) continue;
    const key = kind(b.time) * 288 + Math.floor((b.time % 86400) / STEP);
    if (!bySlot.has(key)) bySlot.set(key, []);
    bySlot.get(key).push([b.time, b.volume]);
  }
  return (sec) => {
    const key = kind(sec) * 288 + Math.floor((sec % 86400) / STEP);
    const list = bySlot.get(key);
    if (!list) return NaN;
    const before = list.filter(([t]) => t < sec).slice(-R.slotDays);
    return before.length >= R.slotMin ? median(before.map(([, v]) => v)) : NaN;
  };
}

/** A bar's volume baseline: its slot's when known, else the day's median `fallback`. */
const baseOf = (baseline, bar, fallback) => {
  const v = baseline ? baseline(bar.time) : NaN;
  return v > 0 ? v : fallback;
};

/** Open interest at an instant (seconds), from a Map of seconds -> coins. */
const oiAt = (oi, sec) => (oi && oi.has(sec) ? oi.get(sec) : NaN);

/* ------------------------------------------------------------ conditions */

/**
 * Pools remembered from earlier evaluations, newest first: [{side, price, t}]
 * (side 'short' above the price, 'long' below; t in ms). The newest one
 * reached decides.
 */
export function readLiq({ levels = [], bars, oi, price, now, baseline }, R = RULES) {
  if (!levels.length) return { state: 'na', key: 'noMap' };
  const vols = bars.map((b) => b.volume);
  const med = median(vols.slice(-288));
  const live = levels.filter((l) => now - l.t <= R.liqMemoryMs).sort((a, b) => b.t - a.t);
  for (const level of live) {
    const from = Math.floor(level.t / 1000 / STEP) * STEP;
    const i = bars.findIndex(
      (b) =>
        b.time >= from &&
        (level.side === 'short' ? b.high >= level.price * (1 - R.liqTouch) : b.low <= level.price * (1 + R.liqTouch))
    );
    if (i < 0) continue;
    const touch = bars.slice(i, i + 2);
    const volMult = Math.max(...touch.map((b) => b.volume / baseOf(baseline, b, med)));
    const o0 = oiAt(oi, touch[0].time);
    const o1 = oiAt(oi, touch[touch.length - 1].time + STEP);
    const oiDrop = o0 > 0 && o1 > 0 ? (o0 - o1) / o0 : 0;
    const dir = level.side === 'short' ? 1 : -1;
    const through = Math.max(...touch.map((b) => (dir * (b.close - level.price)) / level.price));
    const accel = volMult >= R.liqVolMult || oiDrop >= R.liqOiDrop || through >= R.liqThrough;
    const back = dir * (price - level.price) < 0;
    const facts = { side: level.side, level: level.price, volMult, oiDrop, through };
    if (accel) return { state: level.side === 'short' ? 'bull' : 'bear', key: 'liqAccel', facts };
    if (back) return { state: level.side === 'short' ? 'bear' : 'bull', key: 'liqStall', facts };
    return { state: 'neutral', key: 'liqAt', facts };
  }
  return { state: 'neutral', key: 'liqNone', facts: { levels: live } };
}

/** The last 30 minutes' openings and closings, in dollars of ΔOI. */
export function readFlow({ bars, oi }, R = RULES) {
  const sums = { longOpen: 0, shortCover: 0, shortOpen: 0, longClose: 0 };
  let n = 0;
  for (const b of bars.slice(-R.flowBars)) {
    const a = oiAt(oi, b.time);
    const z = oiAt(oi, b.time + STEP);
    if (!(a > 0) || !(z > 0) || !Number.isFinite(b.buyVolume)) continue;
    n++;
    const d = (z - a) * b.close;
    const buying = 2 * b.buyVolume - b.volume >= 0;
    if (d >= 0) sums[buying ? 'longOpen' : 'shortOpen'] += d;
    else sums[buying ? 'shortCover' : 'longClose'] += -d;
  }
  const total = Object.values(sums).reduce((s, x) => s + x, 0);
  if (!n || !(total > 0)) return { state: 'na', key: 'noOi' };
  const [lead, size] = Object.entries(sums).sort((a, b) => b[1] - a[1])[0];
  const share = size / total;
  const facts = { ...sums, lead, share };
  if (share < R.flowLead) return { state: 'neutral', key: 'flowMixed', facts };
  const state = lead === 'longOpen' ? 'bull' : lead === 'shortOpen' ? 'bear' : 'neutral';
  return { state, key: `flow_${lead}`, facts };
}

/** Spot's net taker flow against the perpetual's, over the last hour. */
export function readSpot({ bars, spot }, R = RULES) {
  if (!spot || !spot.length) return { state: 'na', key: 'noSpot' };
  const net = (list) => {
    let d = 0;
    let v = 0;
    for (const b of list.slice(-R.spotBars)) {
      if (!Number.isFinite(b.buyVolume)) continue;
      d += (2 * b.buyVolume - b.volume) * b.close;
      v += b.volume * b.close;
    }
    return { d, v };
  };
  const p = net(bars);
  const s = net(spot);
  const recent = bars.slice(-R.spotBars);
  const move = recent.length ? recent[recent.length - 1].close / recent[0].open - 1 : 0;
  const facts = { perp: p.d, spot: s.d, move };
  if (!(s.v > 0)) return { state: 'na', key: 'noSpot' };
  const flat = Math.abs(s.d) < R.spotFlat * s.v;
  if (!flat && s.d > 0) return { state: 'bull', key: p.d > 0 ? 'spotBoth' : 'spotAbsorb', facts };
  if (!flat && s.d < 0) return { state: 'bear', key: p.d < 0 ? 'spotBothSell' : 'spotSelling', facts };
  // Shown, not counted: no edge in two years of hourly bars (see the header).
  if (p.d > 0 && move > 0) return { state: 'neutral', key: 'spotNotFollowing', facts };
  return { state: 'neutral', key: 'spotFlat', facts };
}

/** Coinbase's premium (%), the mean of its last fifteen minutes. */
export function readCoinbase({ premium }, R = RULES) {
  if (!premium || !premium.length) return { state: 'na', key: 'noCb' };
  const last = premium.slice(-15);
  const value = last.reduce((s, x) => s + x, 0) / last.length;
  const facts = { value };
  if (value > R.cbBull) return { state: 'bull', key: 'cbBid', facts };
  if (value < R.cbBear) return { state: 'bear', key: 'cbOffer', facts };
  return { state: 'neutral', key: 'cbFlat', facts };
}

/** The crowd's long share now, ranked in its last 30 days (ratios long/short). */
export function readCrowd({ crowd, crowdNow }, R = RULES) {
  const share = (r) => r / (1 + r);
  const hist = (crowd || []).map(share).filter(Number.isFinite);
  if (hist.length < 48 || !Number.isFinite(crowdNow)) return { state: 'na', key: 'noCrowd' };
  const now = share(crowdNow);
  const rank = hist.filter((x) => x <= now).length / hist.length;
  const sorted = [...hist].sort((a, b) => a - b);
  const facts = { now, rank, lo: sorted[0], hi: sorted[sorted.length - 1] };
  if (rank >= R.crowdHigh) return { state: 'bear', key: 'crowdHigh', facts };
  if (rank <= R.crowdLow) return { state: 'bull', key: 'crowdLow', facts };
  return { state: 'neutral', key: 'crowdMid', facts };
}

/** Top traders' long share (from their position ratio), now against four hours ago. */
export function readTop({ top }, R = RULES) {
  const share = (r) => (r / (1 + r)) * 100;
  const rows = (top || []).filter((r) => Number.isFinite(r.top));
  if (rows.length < 2) return { state: 'na', key: 'noTop' };
  const last = rows[rows.length - 1];
  const then = rows.find((r) => r.time >= last.time - 4 * 3600 * 1000) || rows[0];
  const now = share(last.top);
  const change = now - share(then.top);
  const facts = { now, change };
  if (change >= R.topMove) return { state: 'bull', key: 'topAdding', facts };
  if (change <= -R.topMove) return { state: 'bear', key: 'topCutting', facts };
  return { state: 'neutral', key: 'topFlat', facts };
}

/** A volume burst with open interest falling, in the last three bars. */
export function readFlush({ bars, oi, baseline }, R = RULES) {
  const med = median(bars.slice(-288).map((b) => b.volume));
  if (!(med > 0)) return { state: 'na', key: 'noOi' };
  let found = null;
  for (const b of bars.slice(-R.flushBars)) {
    const a = oiAt(oi, b.time);
    const z = oiAt(oi, b.time + STEP);
    if (!(a > 0) || !(z > 0)) continue;
    const drop = (a - z) / a;
    const mult = b.volume / baseOf(baseline, b, med);
    if (mult >= R.flushVolMult && drop >= R.flushOiDrop) found = { bar: b, drop, mult };
  }
  if (!found) return { state: 'neutral', key: 'flushNone' };
  const down = found.bar.close < found.bar.open;
  const facts = { mult: found.mult, drop: found.drop, time: found.bar.time };
  return down ? { state: 'bull', key: 'flushDown', facts } : { state: 'bear', key: 'flushUp', facts };
}

/** Funding per 8 hours (a fraction), scaled from the symbol's own interval. */
export function readFunding({ funding }, R = RULES) {
  if (!funding || !Number.isFinite(funding.fundingRate)) return { state: 'na', key: 'noFunding' };
  const per8 = funding.fundingRate * (8 / (funding.intervalHours || 8));
  const facts = { per8 };
  if (per8 < 0) return { state: 'bull', key: 'fundingNeg', facts };
  if (per8 >= R.fundingHigh) return { state: 'bear', key: 'fundingHot', facts };
  return { state: 'neutral', key: 'fundingFlat', facts };
}

/** The weekday (UTC) and whether the US open is near (Taipei 21:00-24:00 on weekdays). */
export function readSession({ now }) {
  const d = new Date(now);
  const day = d.getUTCDay();
  const tw = (d.getUTCHours() + 8) % 24;
  const twDay = new Date(now + 8 * 3600 * 1000).getUTCDay();
  const usOpen = twDay >= 1 && twDay <= 5 && tw >= 21;
  const facts = { day, usOpen };
  if (day === 4) return { state: 'bear', key: 'thursday', facts, warn: usOpen };
  return {
    state: 'neutral',
    key: usOpen ? 'usOpen' : day === 0 || day === 6 ? 'weekend' : 'session',
    facts,
    warn: usOpen,
  };
}

/** Price against the 20-bar averages of 1h and 4h closes. */
export function readTrend({ price, h1, h4 }, R = RULES) {
  const ma = (bars) => {
    if (!bars || bars.length < R.maLen) return NaN;
    const last = bars.slice(-R.maLen);
    return last.reduce((s, b) => s + b.close, 0) / last.length;
  };
  const a = ma(h1);
  const b = ma(h4);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return { state: 'na', key: 'noTrend' };
  const facts = { h1: price / a - 1, h4: price / b - 1 };
  if (price > a && price > b) return { state: 'bull', key: 'trendUp', facts };
  if (price < a && price < b) return { state: 'bear', key: 'trendDown', facts };
  return { state: 'neutral', key: 'trendMixed', facts };
}

/** The horizons, shortest first, and the span each row reads. */
export const HORIZON_ORDER = Object.freeze(['short', 'mid', 'long']);
export const HORIZONS = Object.freeze({
  // 15 minutes to an hour
  liq: 'short',
  flow: 'short',
  spot: 'short',
  cb: 'short',
  flush: 'short',
  // 4 hours to a day
  top: 'mid',
  funding: 'mid',
  trend: 'mid',
  session: 'mid',
  // 30 days
  crowd: 'long',
});

export const CONDITIONS = Object.freeze([
  ['liq', readLiq],
  ['flow', readFlow],
  ['spot', readSpot],
  ['cb', readCoinbase],
  ['crowd', readCrowd],
  ['top', readTop],
  ['flush', readFlush],
  ['funding', readFunding],
  ['session', readSession],
  ['trend', readTrend],
]);

/**
 * Every condition, and the count of each state (n/a left out), per horizon
 * and in all.
 * @returns {{rows: {id, horizon, state, key, facts}[], counts: {bull, neutral, bear},
 *   groups: {short, mid, long: {bull, neutral, bear}}, warn: boolean}}
 */
export function evaluate(input, R = RULES) {
  const rows = [];
  const counts = { bull: 0, neutral: 0, bear: 0 };
  const groups = Object.fromEntries(HORIZON_ORDER.map((h) => [h, { bull: 0, neutral: 0, bear: 0 }]));
  let warn = false;
  for (const [id, fn] of CONDITIONS) {
    let r;
    try {
      r = fn(input, R);
    } catch {
      r = { state: 'na', key: 'error' };
    }
    if (r.warn) warn = true;
    const horizon = HORIZONS[id];
    if (counts[r.state] !== undefined) {
      counts[r.state]++;
      groups[horizon][r.state]++;
    }
    rows.push({ id, horizon, ...r });
  }
  return { rows, counts, groups, warn };
}

export const fmt = { pct, usd };
