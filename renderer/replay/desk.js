/**
 * Trading on a replay: one position at a time, always with a stop, sized from
 * what it may lose. Pure bookkeeping -- no DOM, no clock, no storage.
 *
 * The rules are the point of practising, so they live here and not in the
 * form: at most 1% of the account per trade, no adding to a position, a stop
 * that only ever moves closer, and no more trades on a question after two
 * losses of half the planned risk or more.
 *
 * A 5m bar does not say in which order its high and low came. Every doubt is
 * settled against the trader: the stop before the target when a bar holds
 * both, a limit order filled only when price trades through it, no target on
 * the bar that filled it, and a gap past the stop fills at the open.
 *
 * A position can leave in up to three parts, at `takes`: [{price, share}],
 * nearest first. The last takes whatever is left, or has no price and lets it
 * run. Beside each trade run copies of it -- the plan untouched by hand, and
 * one leaving whole at each target -- so that what scaling out or closing early
 * was worth can be told from the same candles.
 *
 * Fees are the paper account's, and so is cross margin: leverage sets how much
 * of the balance a position ties up, not what it can lose. There is no
 * liquidation to model, since a loss of 1% at the stop comes long before it.
 */

import { t } from '../i18n.js';

export const FEES = Object.freeze({ maker: 0.0002, taker: 0.0005 });
export const RISKS = Object.freeze([0.0025, 0.005, 0.01]);
export const MAX_RISK = 0.01;
export const LEVERAGES = Object.freeze([1, 2, 3, 5, 10, 20, 50, 100]);
export const MAX_TAKES = 3;
/** Losses on one question that end its trading, and how much of the risk counts as one. */
export const MAX_LOSSES = 2;
const LOSS_R = -0.5;

/**
 * What a plan comes to: `loss` is all of it, fees included, if the stop fills
 * at its price. The size is what loses `risk` of the balance there, as far as
 * balance times leverage goes; or, with a `margin` given, that times leverage.
 * @param {{side: 1|-1, type: 'market'|'limit', limit?: number, stop: number,
 *   takes: {price: number|null, share: number}[], risk: number,
 *   leverage: number, margin?: number|null}} plan
 */
export function sizeOf(plan, last, equity) {
  const limit = plan.type === 'limit';
  const entry = limit ? plan.limit : last;
  const feeIn = limit ? FEES.maker : FEES.taker;
  const unit = Math.abs(entry - plan.stop) + entry * feeIn + plan.stop * FEES.taker;
  const wanted = (equity * Math.min(plan.risk, MAX_RISK)) / unit;
  const most = (equity * plan.leverage) / entry;
  const own = Number.isFinite(plan.margin);
  const qty = own ? (plan.margin * plan.leverage) / entry : Math.min(wanted, most);
  const loss = qty * unit;
  const aims = plan.takes.filter((x) => x.price);
  const reward = aims.length
    ? aims.reduce((sum, x) => sum + qty * x.share * (Math.abs(x.price - entry) - entry * feeIn - x.price * FEES.taker), 0)
    : null;
  return {
    entry,
    qty,
    loss,
    reward,
    notional: qty * entry,
    margin: (qty * entry) / plan.leverage,
    /** The margin that would lose the most a trade may. */
    mostMargin: Math.min(equity, (equity * MAX_RISK * entry) / unit / plan.leverage),
    ratio: reward === null ? null : reward / loss,
    capped: !own && wanted > most,
  };
}

export class Desk {
  constructor(equity) {
    this.equity = equity;
    this.position = null;
    this.order = null;
    this.losses = 0;
    /** [{trade, runs: [{p, r}]}]: the copies, kept going after their trade until each has ended. */
    this.tracks = [];
  }

  get locked() {
    return this.losses >= MAX_LOSSES;
  }

  get flat() {
    return !this.position && !this.order;
  }

  /** Why a plan cannot be placed, or null. */
  check(plan, last) {
    if (this.position) return t('一次只能有一筆部位，不能加碼');
    if (this.locked) return t('這一題已經虧損兩次，先停手，換下一題');
    const { side, type, limit, stop, takes } = plan;
    if (type === 'limit' && !(limit > 0 && (last - limit) * side > 0)) {
      return side > 0 ? t('限價做多要低於現價') : t('限價做空要高於現價');
    }
    const entry = type === 'limit' ? limit : last;
    if (!(stop > 0)) return t('要先設止損');
    if ((entry - stop) * side <= 0) return side > 0 ? t('做多的止損要低於進場價') : t('做空的止損要高於進場價');
    if (takes.some((x) => x.price && (x.price - entry) * side <= 0)) return side > 0 ? t('做多的止盈要高於進場價') : t('做空的止盈要低於進場價');
    const order = misordered(takes, side);
    if (order) return order;
    if (takes.some((x) => !(x.share > 0))) return t('每一批的比例都要大於 0，加起來不超過 100%');
    const size = sizeOf(plan, last, this.equity);
    if (!(size.qty > 0)) return t('先填要用多少保證金');
    if (size.margin > this.equity * (1 + 1e-9)) return t('保證金超過練習資金');
    if (size.loss > this.equity * MAX_RISK * (1 + 1e-9)) {
      const most = Math.floor(size.mostMargin * 100) / 100;
      return t('打到止損會虧 {p}%，上限是 1%。保證金最多 {most} U，或把止損拉近', { p: ((size.loss / this.equity) * 100).toFixed(1), most });
    }
    if (!String(plan.reason || '').trim()) return t('先寫下：看到什麼就代表我錯了');
    return null;
  }

  /** Place a plan at `last`; a market order fills there. Returns an error text or null. */
  place(plan, last, time) {
    const error = this.check(plan, last);
    if (error) return error;
    const { qty, loss } = sizeOf(plan, last, this.equity);
    const order = { ...plan, reason: plan.reason.trim(), qty, loss };
    if (plan.type === 'limit') this.order = order;
    else this.#open(order, last, FEES.taker, time);
    return null;
  }

  cancel() {
    this.order = null;
  }

  /** Move the stop, the targets or a working order's price. Returns an error text or null. */
  amend(patch, last) {
    if (this.order) {
      const plan = { ...this.order, ...patch };
      const error = this.check(plan, last);
      if (error) return error;
      const { qty, loss } = sizeOf(plan, last, this.equity);
      this.order = { ...plan, qty, loss };
      return null;
    }
    const p = this.position;
    if (!p) return null;
    if (patch.stop !== undefined) {
      if (!(patch.stop > 0) || (patch.stop - p.stop) * p.side < 0) return t('止損只能往獲利方向移，不能放寬');
      if ((last - patch.stop) * p.side <= 0) return t('止損已經越過現價，要出場請按平倉');
      p.stop = patch.stop;
    }
    if (patch.takes) {
      const left = patch.takes.slice(p.hits);
      if (left.some((x) => x.price && (x.price - last) * p.side <= 0)) return t('止盈已經越過現價，要出場請按平倉');
      const order = misordered(patch.takes, p.side);
      if (order) return order;
      p.takes = patch.takes;
    }
    return null;
  }

  /** Close `fraction` of what was opened. Returns the finished trade, or null while some is left. */
  close(last, time, { fraction = 1, why = 'manual' } = {}) {
    const p = this.position;
    return p && leave(p, p.size * fraction, last) ? this.#finish(time, why) : null;
  }

  /** The question is over: everything ends at `last`, the copies too. Returns the trade it finished, if any. */
  end(last, time) {
    this.order = null;
    const trade = this.close(last, time, { why: 'end' });
    for (const { runs } of this.tracks) {
      for (const run of runs) if (run.r === null && leave(run.p, run.p.qty, last)) run.r = result(run.p);
    }
    this.#note();
    return trade;
  }

  /** Nothing more to follow: the prices are about to be others. */
  forget() {
    this.order = null;
    this.tracks = [];
  }

  /** What the position would come to if closed at `last`, in money and in R. */
  openResult(last) {
    const p = this.position;
    if (!p) return null;
    const net = p.gross - p.fees + (last - p.entry) * p.side * p.qty - last * p.qty * FEES.taker;
    return { net, r: net / p.risk };
  }

  /**
   * One 5m bar goes by.
   * @returns {{filled: boolean, hit: boolean, trade: object|null, settled: object[]}}
   *          a limit order filled; a target reached with some left; a trade
   *          finished; trades one of whose copies has now ended
   */
  onBar(bar) {
    const time = bar.time + 300;
    const out = { filled: false, hit: false, trade: null, settled: [] };
    // Was the position there for all of the bar?
    let whole = true;
    const o = this.order;
    if (o && (o.side > 0 ? bar.low < o.limit : bar.high > o.limit)) {
      whole = (o.limit - bar.open) * o.side >= 0;
      this.order = null;
      this.#open(o, whole ? bar.open : o.limit, FEES.maker, time);
      out.filled = true;
    }
    const p = this.position;
    const newest = p && this.tracks[this.tracks.length - 1];
    if (p) {
      const before = p.hits;
      const why = pass(p, bar, whole);
      if (why) out.trade = this.#finish(time, why);
      else out.hit = p.hits > before;
    }
    for (const track of this.tracks) {
      for (const run of track.runs) if (run.r === null && pass(run.p, bar, track === newest ? whole : true)) run.r = result(run.p);
    }
    out.settled = this.#note();
    return out;
  }

  #open(order, price, feeIn, time) {
    const p = {
      side: order.side,
      size: order.qty,
      qty: order.qty,
      entry: price,
      leverage: order.leverage,
      feeIn,
      stop: order.stop,
      takes: order.takes,
      /** Targets reached so far. */
      hits: 0,
      /** Move the stop to break-even at the first one. */
      even: !!order.even,
      risk: order.loss,
      gross: 0,
      fees: order.qty * price * feeIn,
      exitValue: 0,
      best: 0,
      worst: 0,
    };
    const runs = [{ p: { ...p }, r: null }];
    if (p.takes.length > 1) {
      for (const x of p.takes) if (x.price) runs.push({ p: { ...p, takes: [{ price: x.price, share: 1 }], even: false }, r: null });
    }
    this.tracks.push({ trade: null, runs });
    this.position = Object.assign(p, {
      plan: { stop: order.stop, takes: order.takes },
      reason: order.reason,
      practice: !!order.practice,
      session: order.session || '',
      openedAt: time,
    });
  }

  #finish(time, why) {
    const p = this.position;
    this.position = null;
    const net = p.gross - p.fees;
    const trade = {
      side: p.side,
      size: p.size,
      leverage: p.leverage,
      entry: p.entry,
      exit: p.exitValue / p.size,
      stop: p.plan.stop,
      takes: p.plan.takes,
      even: p.even,
      hits: p.hits,
      risk: p.risk,
      fees: p.fees,
      net,
      r: result(p),
      best: p.best,
      worst: p.worst,
      openedAt: p.openedAt,
      closedAt: time,
      why,
      reason: p.reason,
      practice: p.practice,
      session: p.session,
      /** In R: the plan as first placed and left alone; and leaving whole at each target. Null until known. */
      planR: null,
      alt: [],
    };
    this.tracks[this.tracks.length - 1].trade = trade;
    this.#note();
    if (!trade.practice) this.equity += net;
    if (trade.r <= LOSS_R) this.losses += 1;
    return trade;
  }

  /** Write what the copies have come to on their trades, and drop those all ended. Returns the trades changed. */
  #note() {
    const changed = [];
    this.tracks = this.tracks.filter(({ trade, runs }) => {
      if (!trade) return true;
      const [plan, ...alt] = runs.map((run) => run.r);
      if (plan !== trade.planR || alt.some((r, i) => r !== trade.alt[i])) {
        trade.planR = plan;
        trade.alt = alt;
        changed.push(trade);
      }
      return runs.some((run) => run.r === null);
    });
    return changed;
  }
}

/** Why targets are not in order, or null: nearest first, and only the last may be left open. */
function misordered(takes, side) {
  for (let i = 1; i < takes.length; i++) {
    if (!takes[i - 1].price) return t('只有最後一批可以不設止盈');
    if (takes[i].price && (takes[i].price - takes[i - 1].price) * side <= 0) return t('止盈要由近到遠：TP1、TP2、TP3');
  }
  return null;
}

/** The exit that pays back both fees. */
export function breakEven({ entry, side, feeIn }) {
  return side > 0 ? (entry * (1 + feeIn)) / (1 - FEES.taker) : (entry * (1 - feeIn)) / (1 + FEES.taker);
}

const result = (p) => (p.gross - p.fees) / p.risk;

/** Take up to `wanted` out of a position at `price`. True when nothing is left. */
function leave(p, wanted, price) {
  const qty = wanted > p.qty * 0.999999 ? p.qty : wanted;
  p.gross += (price - p.entry) * p.side * qty;
  p.fees += price * qty * FEES.taker;
  p.exitValue += price * qty;
  p.qty -= qty;
  return p.qty === 0;
}

/** The furthest a position has been each way, in R before fees, had all of it stayed. */
function reach(p, price) {
  const r = ((price - p.entry) * p.side * p.size) / p.risk;
  p.best = Math.max(p.best, r);
  p.worst = Math.min(p.worst, r);
}

/**
 * A bar passes over a position. `whole`: it was there from the bar's open.
 * @returns {'sl'|'tp'|null} what ended it
 */
function pass(p, bar, whole) {
  const against = p.side > 0 ? bar.low : bar.high;
  const along = p.side > 0 ? bar.high : bar.low;
  if ((p.stop - against) * p.side >= 0) {
    const price = stopFill(p.side, p.stop, bar);
    reach(p, price);
    leave(p, p.qty, price);
    return 'sl';
  }
  reach(p, against);
  if (!whole) return null;
  for (let x = p.takes[p.hits]; x && x.price && (along - x.price) * p.side >= 0; x = p.takes[p.hits]) {
    reach(p, x.price);
    p.hits += 1;
    if (leave(p, p.hits === p.takes.length ? p.qty : p.size * x.share, x.price)) return 'tp';
    if (p.hits === 1 && p.even) p.stop = p.side > 0 ? Math.max(p.stop, breakEven(p)) : Math.min(p.stop, breakEven(p));
  }
  reach(p, along);
  // A stop moved up within the bar was certainly passed again if the bar closed behind it.
  if ((p.stop - bar.close) * p.side < 0) return null;
  leave(p, p.qty, p.stop);
  return 'sl';
}

/** Where a stop fills: at its price, or at the open of a bar that gapped past it. */
function stopFill(side, stop, bar) {
  return side > 0 ? Math.min(stop, bar.open) : Math.max(stop, bar.open);
}
