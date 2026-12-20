'use strict';

/**
 * Years of 5m bars for the replay, kept in the bar cache the cards already use
 * (bars2/_perp/{SYMBOL}/5m/{YYYY-MM}.bin): a month a card has loaded in full
 * is not downloaded again, and a downloaded one serves the cards too.
 *
 * Only 5m is stored. Every longer interval is built from it as the replay runs
 * (renderer/replay/tape.js), which needs no more disk and cannot show a 4h
 * candle's close before its time.
 *
 * Whole months come from Binance's archive (one small zip, no request quota);
 * the listing month, which the archive leaves out, and the current one come
 * from the REST API.
 *
 * The cache alone cannot say whether a hole is missing data or an exchange
 * outage, so a ledger beside the chunks records which months are complete:
 *
 *   _complete.json  { listing, months: { '2024-06': 8640 }, tail }
 *
 * It sits in the interval's own directory, so clearing the cache clears it.
 */

const fs = require('fs');
const path = require('path');
const barStore = require('../bar-store');
const { monthUrl, unzipFirst, parseKlines, rowToBar } = require('./archive');

const MARKET = 'perp';
const INTERVAL = '5m';
const STEP = 300;
const REST = 'https://fapi.binance.com/fapi/v1/klines';
const REST_LIMIT = 1500;
/** Share Binance's 2,400-a-minute request weight with the cards. */
const WEIGHT_PAUSE = 1200;
const PARALLEL = 4;

/**
 * What can be replayed. The order is part of every question's code
 * (renderer/replay/question.js): add at the end, never reorder.
 */
const SYMBOLS = Object.freeze(['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT']);

const monthOf = (sec) => new Date(sec * 1000).toISOString().slice(0, 7);
const monthStart = (month) => Date.parse(`${month}-01T00:00:00Z`) / 1000;
function nextMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

/** Every month from the one holding `fromSec` to the one holding `toSec`. */
function monthsBetween(fromSec, toSec) {
  const out = [];
  const last = monthOf(toSec);
  for (let m = monthOf(fromSec); m <= last; m = nextMonth(m)) out.push(m);
  return out;
}

const ledgerPath = (symbol) => path.join(barStore.dir(symbol, INTERVAL, MARKET), '_complete.json');

function readLedger(symbol) {
  try {
    const raw = JSON.parse(fs.readFileSync(ledgerPath(symbol), 'utf8'));
    return { listing: Number(raw.listing) || 0, months: raw.months && typeof raw.months === 'object' ? raw.months : {}, tail: Number(raw.tail) || 0 };
  } catch {
    return { listing: 0, months: {}, tail: 0 };
  }
}

function writeLedger(symbol, ledger) {
  const file = ledgerPath(symbol);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(ledger));
  fs.renameSync(`${file}.tmp`, file);
}

/** The unbroken span from the listing: {from, to} in seconds (bar times), or null. */
function coverage(ledger) {
  if (!ledger.listing) return null;
  let month = monthOf(ledger.listing);
  let to = 0;
  while (ledger.months[month]) {
    month = nextMonth(month);
    to = monthStart(month) - STEP;
  }
  // The month in progress counts only when everything before it is there.
  if (ledger.tail && monthOf(ledger.tail) === month) to = ledger.tail;
  return to > ledger.listing ? { from: ledger.listing, to } : null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {{fetch: typeof fetch, now?: () => number, pause?: (ms: number) => Promise<void>}} deps
 */
function createHistory({ fetch, now = Date.now, pause = sleep }) {
  async function rest(symbol, startSec, endSec, signal) {
    const out = [];
    let from = startSec;
    while (from <= endSec) {
      const url = `${REST}?symbol=${symbol}&interval=${INTERVAL}&startTime=${from * 1000}&endTime=${endSec * 1000}&limit=${REST_LIMIT}`;
      const res = await fetch(url, { signal });
      if (!res.ok) throw new Error(`Binance HTTP ${res.status}`);
      const rows = await res.json();
      const nowSec = now() / 1000;
      for (const row of rows) {
        const bar = rowToBar(row, STEP);
        // The newest is still forming, and half a candle must not be kept.
        if (bar && bar.time + STEP <= nowSec) out.push(bar);
      }
      if (Number(res.headers.get('x-mbx-used-weight-1m')) > WEIGHT_PAUSE) await pause(60_000 - (now() % 60_000));
      if (rows.length < REST_LIMIT) break;
      from = Math.floor(Number(rows[rows.length - 1][0]) / 1000) + STEP;
    }
    return out;
  }

  async function listingOf(symbol, signal) {
    const res = await fetch(`${REST}?symbol=${symbol}&interval=${INTERVAL}&startTime=0&limit=1`, { signal });
    if (!res.ok) throw new Error(`Binance HTTP ${res.status}`);
    const rows = await res.json();
    if (!rows.length) throw new Error(`no history for ${symbol}`);
    return Math.floor(Number(rows[0][0]) / 1000);
  }

  /** A finished month's bars: the archive, or the API where it has none. */
  async function wholeMonth(symbol, month, from, signal) {
    const res = await fetch(monthUrl(symbol, INTERVAL, month), { signal });
    const last = monthStart(nextMonth(month)) - STEP;
    if (res.status === 404) return rest(symbol, from, last, signal);
    if (!res.ok) throw new Error(`archive HTTP ${res.status}`);
    const bars = parseKlines(unzipFirst(await res.arrayBuffer()).toString('utf8'), STEP);
    return bars.filter((b) => b.time >= from && b.time <= last);
  }

  /**
   * Bring a symbol's history up to now. Safe to stop at any point: each month
   * is recorded once it is written, so the next run carries on from there.
   * @param {(p: {done: number, total: number}) => void} [onProgress]
   */
  async function ensure(symbol, { onProgress = () => {}, signal } = {}) {
    if (!SYMBOLS.includes(symbol)) throw new Error(`unknown symbol ${symbol}`);
    const ledger = readLedger(symbol);
    if (!ledger.listing) ledger.listing = await listingOf(symbol, signal);
    const nowSec = Math.floor(now() / 1000);
    const current = monthOf(nowSec);
    const months = monthsBetween(ledger.listing, nowSec);
    const queue = months.filter((m) => m !== current && !ledger.months[m]);
    const total = queue.length + 1;
    let done = 0;
    onProgress({ done, total });

    const finishMonth = (month, count) => {
      ledger.months[month] = count;
      writeLedger(symbol, ledger);
      done += 1;
      onProgress({ done, total });
    };
    const held = (from, to) => barStore.readRaw(symbol, INTERVAL, from, to, MARKET).length / barStore.FIELDS;

    const worker = async () => {
      for (let month = queue.shift(); month; month = queue.shift()) {
        if (signal && signal.aborted) throw new Error('aborted');
        const from = Math.max(ledger.listing, monthStart(month));
        const end = monthStart(nextMonth(month)) - STEP;
        const full = (end - from) / STEP + 1;
        // A month the cards already loaded whole needs no download.
        if (held(from, end) < full) {
          const bars = await wholeMonth(symbol, month, from, signal);
          if (!bars.length) throw new Error(`${symbol} ${month}: empty month`);
          barStore.write(symbol, INTERVAL, bars, MARKET);
        }
        finishMonth(month, held(from, end));
      }
    };
    // One failure stops the rest. All are waited for before it is reported:
    // a worker still writing would race the next attempt.
    const results = await Promise.allSettled(
      Array.from({ length: PARALLEL }, () =>
        worker().catch((err) => {
          queue.length = 0;
          throw err;
        })
      )
    );
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;

    // The month in progress, from where the last run left it.
    const begin = Math.max(ledger.listing, monthStart(current));
    const from = ledger.tail >= begin ? ledger.tail + STEP : begin;
    const bars = from + STEP <= nowSec ? await rest(symbol, from, nowSec, signal) : [];
    if (bars.length) {
      barStore.write(symbol, INTERVAL, bars, MARKET);
      ledger.tail = bars[bars.length - 1].time;
    }
    writeLedger(symbol, ledger);
    onProgress({ done: total, total });
    return coverage(ledger);
  }

  return { ensure };
}

function status(symbol) {
  return { symbol, range: coverage(readLedger(symbol)) };
}

/** The 5m records in a span, packed as bar-store.js keeps them. */
function readSpan(symbol, fromSec, toSec) {
  if (!SYMBOLS.includes(symbol)) throw new Error(`unknown symbol ${symbol}`);
  return barStore.readRaw(symbol, INTERVAL, fromSec, toSec, MARKET);
}

module.exports = { SYMBOLS, STEP, createHistory, coverage, monthsBetween, status, readSpan };
