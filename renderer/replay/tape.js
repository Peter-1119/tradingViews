/**
 * A stretch of 5m history and a cursor on it: everything the replay shows
 * comes through here, and nothing after the cursor ever leaves.
 *
 * That rule is the point of the file. The bars to come are private to the
 * tape, every longer interval is folded from the 5m bars up to the cursor, and
 * so a 4h candle is shown half-formed, as it was at that minute -- its real
 * close is not merely hidden, it is never computed.
 *
 * Records are packed as main/bar-store.js keeps them, eight float64 a bar:
 * time, open, high, low, close, volume, buyVolume, quoteVolume.
 */

export const FIELDS = 8;
export const STEP = 300;

export class Tape {
  #data;
  #count;
  #cursor;
  #furthest;

  /**
   * @param {Float64Array} data   5m records, ascending
   * @param {number} startSec     the replay begins with the bar that closes here
   * @param {number} [cursor]     carry on from another tape of the same records
   */
  constructor(data, startSec, cursor) {
    this.#data = data;
    this.#count = Math.floor(data.length / FIELDS);
    this.first = Math.max(0, this.#at(startSec) - 1);
    this.#cursor = cursor === undefined ? this.first : Math.max(this.first, Math.min(this.#count - 1, cursor));
    this.#furthest = this.#cursor;
    /** Where going back stops: the start, or the last trade (see hold). */
    this.floor = this.first;
  }

  /** Index of the first bar at or after `sec`. */
  #at(sec) {
    let lo = 0;
    let hi = this.#count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.#data[mid * FIELDS] < sec) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  get cursor() {
    return this.#cursor;
  }

  /** The moment shown, in seconds: when the last visible 5m bar closed. */
  get now() {
    return this.#data[this.#cursor * FIELDS] + STEP;
  }

  /** When the oldest bar held opened. */
  get oldest() {
    return this.#data[0];
  }

  /** Put older records in front, all of them before `oldest`. Returns how far every index moved. */
  prepend(older) {
    const added = Math.floor(older.length / FIELDS);
    this.#data = joined(older, this.#data);
    this.#count += added;
    this.#cursor += added;
    this.#furthest += added;
    this.first += added;
    this.floor += added;
    return added;
  }

  get price() {
    return this.#data[this.#cursor * FIELDS + 4];
  }

  get ended() {
    return this.#cursor >= this.#count - 1;
  }

  /** Has a bar after the cursor already been shown? */
  get peeked() {
    return this.#cursor < this.#furthest;
  }

  /** The furthest moment shown so far. */
  get reached() {
    return this.#data[this.#furthest * FIELDS] + STEP;
  }

  /** No going back past this moment: something was decided here. */
  hold() {
    this.floor = this.#cursor;
  }

  /** 5m bars played since the start. */
  get played() {
    return this.#cursor - this.first;
  }

  /**
   * Forward to the close of the current `sec` candle, or of the next one when
   * this one is already complete. Returns the 5m bars moved.
   * @param {(bar: object) => boolean} [each] called with every 5m bar passed, in
   *        order; returning true stops there
   */
  step(sec = STEP, each = null) {
    const before = this.#cursor;
    const close = (Math.floor(this.now / sec) + 1) * sec;
    // The last bar that has closed by then; at least one, across a gap in the data.
    const target = Math.min(this.#count - 1, Math.max(before + 1, this.#at(close) - 1));
    if (!each) this.#cursor = target;
    while (this.#cursor < target) {
      this.#cursor += 1;
      if (each(this.#fold(STEP, this.#cursor)[0])) break;
    }
    this.#furthest = Math.max(this.#furthest, this.#cursor);
    return this.#cursor - before;
  }

  /** Back one `sec` candle, never before the floor. */
  back(sec = STEP) {
    const before = this.#cursor;
    const close = (Math.ceil(this.now / sec) - 1) * sec;
    this.#cursor = Math.max(this.floor, Math.min(before - 1, this.#at(close) - 1));
    return before - this.#cursor;
  }

  /** Back as far as going back goes. */
  restart() {
    this.#cursor = this.floor;
  }

  /** The newest `limit` candles of `sec` seconds as of the cursor; the last may be forming. */
  bars(sec, limit) {
    const bucket = Math.floor(this.#data[this.#cursor * FIELDS] / sec) * sec;
    return this.#fold(sec, this.#at(bucket - (limit - 1) * sec));
  }

  /** The `limit` candles of `sec` seconds before the one that opens at `time`. */
  before(sec, time, limit) {
    return this.#fold(sec, this.#at(time - limit * sec), Math.min(this.#cursor, this.#at(time) - 1));
  }

  /** The candles of `sec` seconds that changed since the cursor was at `index`. */
  barsSince(sec, index) {
    const from = Math.min(index, this.#cursor);
    return this.#fold(sec, this.#at(Math.floor(this.#data[from * FIELDS] / sec) * sec));
  }

  #fold(sec, from, to = this.#cursor) {
    const d = this.#data;
    const out = [];
    let bar = null;
    for (let i = from; i <= to; i++) {
      const o = i * FIELDS;
      const time = Math.floor(d[o] / sec) * sec;
      if (!bar || bar.time !== time) {
        bar = { time, open: d[o + 1], high: d[o + 2], low: d[o + 3], close: d[o + 4], volume: 0, buyVolume: 0, quoteVolume: 0, closed: true };
        out.push(bar);
      }
      if (d[o + 2] > bar.high) bar.high = d[o + 2];
      if (d[o + 3] < bar.low) bar.low = d[o + 3];
      bar.close = d[o + 4];
      bar.volume += d[o + 5];
      bar.buyVolume += d[o + 6];
      bar.quoteVolume += d[o + 7];
    }
    if (bar) bar.closed = this.now >= bar.time + sec;
    return out;
  }
}

/** Two runs of records as one. */
export function joined(older, newer) {
  const out = new Float64Array(older.length + newer.length);
  out.set(older);
  out.set(newer, older.length);
  return out;
}

/**
 * What to scale records by so the bar closing at `startSec` closes at 1,000,
 * and volumes so the median bar before it trades 1,000: the shape of
 * the market without the figures that name it. Only bars before the start
 * decide the scale, so it says nothing about what follows.
 * @returns {{price: number, volume: number}}
 */
export function disguiseOf(data, startSec) {
  const volumes = [];
  let close = 0;
  for (let o = 0; o < data.length && data[o] < startSec; o += FIELDS) {
    close = data[o + 4];
    volumes.push(data[o + 5]);
  }
  if (!(close > 0)) return { price: 1, volume: 1 };
  volumes.sort((a, b) => a - b);
  return { price: 1000 / close, volume: 1000 / (volumes[volumes.length >> 1] || 1) };
}

/** A copy of the records, scaled. */
export function scaled(data, { price, volume }) {
  const out = new Float64Array(data.length);
  for (let o = 0; o < data.length; o += FIELDS) {
    out[o] = data[o];
    for (let i = 1; i <= 4; i++) out[o + i] = data[o + i] * price;
    out[o + 5] = data[o + 5] * volume;
    out[o + 6] = data[o + 6] * volume;
    out[o + 7] = data[o + 7] * price * volume;
  }
  return out;
}
