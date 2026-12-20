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
 * Fees are the paper account's. There is no liquidation to model: size is
 * capped so that the stop comes long before it.
 */

import { t } from '../i18n.js';

export const FEES = Object.freeze({ maker: 0.0002, taker: 0.0005 });
export const RISKS = Object.freeze([0.0025, 0.005, 0.01]);
export const MAX_RISK = 0.01;
export const MAX_LEVERAGE = 20;
/** Losses on one question that end its trading, and how much of the risk counts as one. */
export const MAX_LOSSES = 2;
const LOSS_R = -0.5;

/**
 * What a plan comes to: `loss` is all of it, fees included, if the stop fills
 * at its price.
 * @param {{side: 1|-1, type: 'market'|'limit', limit?: number, stop: number, take?: number|null, risk: number}} plan
 */
export function sizeOf(plan, last, equity) {
  const limit = plan.type === 'limit';
  const entry = limit ? plan.limit : last;
  const feeIn = limit ? FEES.maker : FEES.taker;
  const unit = Math.abs(entry - plan.stop) + entry * feeIn + plan.stop * FEES.taker;
  const wanted = (equity * Math.min(plan.risk, MAX_RISK)) / unit;
  const most = (equity * MAX_LEVERAGE) / entry;
  const qty = Math.min(wanted, most);
  const loss = qty * unit;
  const reward = plan.take ? qty * (Math.abs(plan.take - entry) - entry * feeIn - plan.take * FEES.taker) : null;
  return {
    entry,
    qty,
    loss,
    reward,
    notional: qty * entry,
    leverage: (qty * entry) / equity,
    ratio: reward === null ? null : reward / loss,
    capped: wanted > most,
  };
}

export class Desk {
  constructor(equity) {
    this.equity = equity;
    this.position = null;
    this.order = null;
    this.losses = 0;
    /** Trades closed by hand, followed to where their plan would have ended. */
    this.ghosts = [];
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
    const { side, type, limit, stop, take } = plan;
    if (type === 'limit' && !(limit > 0 && (last - limit) * side > 0)) {
      return side > 0 ? t('限價做多要低於現價') : t('限價做空要高於現價');
    }
    const entry = type === 'limit' ? limit : last;
    if (!(stop > 0)) return t('要先設止損');
    if ((entry - stop) * side <= 0) return side > 0 ? t('做多的止損要低於進場價') : t('做空的止損要高於進場價');
    if (take && (take - entry) * side <= 0) return side > 0 ? t('做多的止盈要高於進場價') : t('做空的止盈要低於進場價');
    if (!String(plan.reason || '').trim()) return t('先寫下：看到什麼就代表我錯了');
    return null;
  }

  /** Place a plan at `last`; a market order fills there. Returns an error text or null. */
  place(plan, last, time) {
    const error = this.check(plan, last);
    if (error) return error;
    const { qty, loss } = sizeOf(plan, last, this.equity);
    const order = { ...plan, take: plan.take || null, reason: plan.reason.trim(), qty, loss };
    if (plan.type === 'limit') this.order = order;
    else this.#open(order, last, FEES.taker, time);
    return null;
  }

  cancel() {
    this.order = null;
  }

  /** Move the stop, the target or a working order's price. Returns an error text or null. */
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
    if (patch.take !== undefined) {
      if (patch.take && (patch.take - last) * p.side <= 0) return t('止盈已經越過現價，要出場請按平倉');
      p.take = patch.take || null;
    }
    return null;
  }

  /** Close `fraction` of what was opened. Returns the finished trade, or null while some is left. */
  close(last, time, { fraction = 1, why = 'manual' } = {}) {
    return this.position ? this.#exit(this.position.size * fraction, last, time, why) : null;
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
   * @returns {{filled: boolean, trade: object|null, settled: object[]}} a limit
   *          order filled; a trade finished; earlier trades whose plan has now ended
   */
  onBar(bar) {
    const time = bar.time + 300;
    const out = { filled: false, trade: null, settled: this.#follow(bar) };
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
    if (!p) return out;
    const against = p.side > 0 ? bar.low : bar.high;
    const along = p.side > 0 ? bar.high : bar.low;
    if ((p.stop - against) * p.side >= 0) {
      const price = stopFill(p.side, p.stop, bar);
      this.#reach(price);
      out.trade = this.#exit(p.qty, price, time, 'sl');
      return out;
    }
    this.#reach(against);
    if (!whole) return out;
    if (p.take && (along - p.take) * p.side >= 0) {
      this.#reach(p.take);
      out.trade = this.#exit(p.qty, p.take, time, 'tp');
    } else this.#reach(along);
    return out;
  }

  #open(order, price, feeIn, time) {
    this.position = {
      side: order.side,
      size: order.qty,
      qty: order.qty,
      entry: price,
      stop: order.stop,
      take: order.take,
      /** As first placed, whatever is moved later. */
      plan: { stop: order.stop, take: order.take, feeIn },
      risk: order.loss,
      reason: order.reason,
      practice: !!order.practice,
      session: order.session || '',
      openedAt: time,
      gross: 0,
      fees: order.qty * price * feeIn,
      exitValue: 0,
      best: 0,
      worst: 0,
    };
  }

  /** The furthest the position has been each way, in R before fees. */
  #reach(price) {
    const p = this.position;
    const r = ((price - p.entry) * p.side * p.size) / p.risk;
    p.best = Math.max(p.best, r);
    p.worst = Math.min(p.worst, r);
  }

  #exit(wanted, price, time, why) {
    const p = this.position;
    const qty = wanted > p.qty * 0.999999 ? p.qty : wanted;
    p.gross += (price - p.entry) * p.side * qty;
    p.fees += price * qty * FEES.taker;
    p.exitValue += price * qty;
    p.qty -= qty;
    if (p.qty > 0) return null;
    this.position = null;
    const net = p.gross - p.fees;
    const trade = {
      side: p.side,
      size: p.size,
      entry: p.entry,
      exit: p.exitValue / p.size,
      stop: p.plan.stop,
      take: p.plan.take,
      risk: p.risk,
      fees: p.fees,
      net,
      r: net / p.risk,
      best: p.best,
      worst: p.worst,
      openedAt: p.openedAt,
      closedAt: time,
      why,
      reason: p.reason,
      practice: p.practice,
      session: p.session,
      /** In R, what the first stop and target would have made if left alone; known later, if at all. */
      planR: null,
    };
    if (!trade.practice) this.equity += net;
    if (trade.r <= LOSS_R) this.losses += 1;
    if (why === 'manual' && trade.take) this.ghosts.push({ trade, feeIn: p.plan.feeIn });
    return trade;
  }

  #follow(bar) {
    const settled = [];
    this.ghosts = this.ghosts.filter(({ trade, feeIn }) => {
      const { side, stop, take, entry, size, risk } = trade;
      const stopped = side > 0 ? bar.low <= stop : bar.high >= stop;
      const reached = side > 0 ? bar.high >= take : bar.low <= take;
      if (!stopped && !reached) return true;
      const exit = stopped ? stopFill(side, stop, bar) : take;
      trade.planR = (size * ((exit - entry) * side - entry * feeIn - exit * FEES.taker)) / risk;
      settled.push(trade);
      return false;
    });
    return settled;
  }
}

/** Where a stop fills: at its price, or at the open of a bar that gapped past it. */
function stopFill(side, stop, bar) {
  return side > 0 ? Math.min(stop, bar.open) : Math.max(stop, bar.open);
}
