/**
 * The practice account across questions: its balance, its trades, and which
 * questions have been seen. Only trades made without knowing what came next
 * are kept; a replayed question or a step back makes practice, not a record.
 */

const KEY = 'replay-record';
const TRADES_MAX = 2000;
const PLAYED_MAX = 5000;
export const DEFAULT_CAPITAL = 1000;

const trim = (list, max) => list.splice(0, Math.max(0, list.length - max));

export class Record {
  /** @param {{getItem: Function, setItem: Function}} storage */
  constructor(storage) {
    this.storage = storage;
    let saved = null;
    try {
      saved = JSON.parse(storage.getItem(KEY));
    } catch {
      /* unreadable: start afresh */
    }
    const ok = saved && saved.capital > 0 && Number.isFinite(saved.equity) && Array.isArray(saved.trades) && Array.isArray(saved.played);
    this.data = ok ? saved : { capital: DEFAULT_CAPITAL, equity: DEFAULT_CAPITAL, trades: [], played: [] };
  }

  get equity() {
    return this.data.equity;
  }

  get trades() {
    return this.data.trades;
  }

  save() {
    this.storage.setItem(KEY, JSON.stringify(this.data));
  }

  /** Note that a question has been opened. Returns whether it had been before. */
  play(code) {
    const seen = this.data.played.includes(code);
    if (!seen) {
      this.data.played.push(code);
      trim(this.data.played, PLAYED_MAX);
      this.save();
    }
    return seen;
  }

  add(trade) {
    this.data.trades.push(trade);
    trim(this.data.trades, TRADES_MAX);
    this.data.equity += trade.net;
    this.save();
  }

  /** A new account. The questions already seen stay seen. */
  reset(capital) {
    this.data = { capital, equity: capital, trades: [], played: this.data.played };
    this.save();
  }
}

/** The figures of a list of trades, oldest first. */
export function summarize(trades, capital) {
  const sum = (list, f) => list.reduce((s, x) => s + f(x), 0);
  const wins = trades.filter((x) => x.net > 0);
  const won = sum(wins, (x) => x.net);
  const lost = won - sum(trades, (x) => x.net);
  let equity = capital;
  let peak = capital;
  let drawdown = 0;
  for (const x of trades) {
    equity += x.net;
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, (peak - equity) / peak);
  }
  // Closed by hand against left alone. What has not been played to its end is
  // counted apart: leaving it out in silence would flatter whichever is quicker.
  const byHand = trades.filter((x) => x.why === 'manual');
  const early = byHand.filter((x) => Number.isFinite(x.planR));
  const scaled = {};
  for (const x of trades) {
    const n = (x.takes || []).length;
    if (n < 2 || !x.takes.every((y) => y.price)) continue;
    const s = (scaled[n] ||= { count: 0, pending: 0, ways: Array.from({ length: n + 1 }, () => ({ r: 0, wins: 0 })) });
    const results = [x.planR, ...x.alt];
    if (results.length !== n + 1 || !results.every(Number.isFinite)) {
      s.pending += 1;
      continue;
    }
    s.count += 1;
    results.forEach((value, i) => {
      s.ways[i].r += value;
      s.ways[i].wins += value > 0 ? 1 : 0;
    });
  }
  const sessions = {};
  for (const x of trades) {
    const s = (sessions[x.session] ||= { count: 0, wins: 0, r: 0 });
    s.count += 1;
    s.wins += x.net > 0 ? 1 : 0;
    s.r += x.r;
  }
  const totalR = sum(trades, (x) => x.r);
  return {
    count: trades.length,
    winRate: trades.length ? wins.length / trades.length : 0,
    totalR,
    avgR: trades.length ? totalR / trades.length : 0,
    profitFactor: lost > 1e-9 ? won / lost : won > 0 ? Infinity : 0,
    drawdown,
    early: { count: early.length, pending: byHand.length - early.length, r: sum(early, (x) => x.r), planR: sum(early, (x) => x.planR) },
    /** By number of targets: `ways` is the plan as scaled, then all of it at TP1, TP2... */
    scaled,
    sessions,
  };
}
