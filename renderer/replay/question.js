/**
 * Which stretch of history to practise on: drawn at random, or from a code.
 *
 * A question is a symbol and a start time, nothing else, so it fits in a short
 * code that brings the same stretch back on any computer with the data. The
 * code is scrambled only so that reading it does not give the date away.
 */

import { periodStart } from '../sessions.js';
import { STEP } from './tape.js';

const DAY = 86400;
/** History wanted before the start, for the daily chart and slow indicators... */
export const LOOKBACK = 240 * DAY;
/** ...and the least worth starting with. */
export const MIN_LOOKBACK = 60 * DAY;
/** How far a question can be played. */
export const AHEAD = 30 * DAY;

/** Where a question starts: any bar, or half an hour before a market opens. */
export const STARTS = Object.freeze({ any: null, asia: 'utc', london: 'lse', newyork: 'nyse' });
const LEAD = 1800;

/** Stock markets are shut at the weekend; the Asian open is the crypto day's own and is not. */
export function isOpenDay(anchor, openSec) {
  if (anchor === 'utc') return true;
  const day = new Date(openSec * 1000).getUTCDay();
  return day !== 0 && day !== 6;
}

/**
 * @param {{symbol: string, range: {from: number, to: number}}[]} sources
 * @param {{start?: string, from?: number, to?: number, random?: () => number}} [options]
 *        `from`, `to`: questions start between these, in seconds
 * @returns {{symbol: string, start: number} | null} null when there is no such moment
 */
export function pick(sources, { start = 'any', from = 0, to = Infinity, random = Math.random } = {}) {
  // Each symbol by the time it has to offer, so every eligible moment is as
  // likely as any other.
  const spans = sources
    .filter((s) => s.range)
    .map((s) => ({ symbol: s.symbol, from: Math.max(from, s.range.from + MIN_LOOKBACK), to: Math.min(to, s.range.to - AHEAD) }))
    .filter((s) => s.to > s.from);
  const total = spans.reduce((sum, s) => sum + s.to - s.from, 0);
  if (!total) return null;
  const anchor = STARTS[start] || null;
  // A draw can land on a weekend with no open; the next one will not.
  for (let tries = 0; tries < 200; tries++) {
    let at = random() * total;
    const span = spans.find((s) => (at -= s.to - s.from) < 0) || spans[spans.length - 1];
    const sec = span.to + Math.min(0, at);
    if (!anchor) return { symbol: span.symbol, start: Math.max(Math.ceil(span.from / STEP), Math.floor(sec / STEP)) * STEP };
    const open = periodStart('D', anchor, sec * 1000) / 1000;
    if (isOpenDay(anchor, open) && open - LEAD >= span.from) return { symbol: span.symbol, start: open - LEAD };
  }
  return null;
}

/**
 * The seconds two calendar days span, the last one included; '' leaves an end
 * open. Days are the computer's own.
 * @param {string} from 'YYYY-MM-DD'
 */
export function daysBetween(from, to) {
  const at = (day, add) => {
    const [y, m, d] = day.split('-').map(Number);
    return new Date(y, m - 1, d + add).getTime() / 1000;
  };
  return { from: from ? at(from, 0) : 0, to: to ? at(to, 1) - 1 : Infinity };
}

/**
 * A moment typed on the computer's clock, 'YYYY-MM-DDTHH:MM' as a
 * datetime-local field gives it, as the start of a question: the 5m bar that
 * closes then is the last one shown. Null for anything else.
 */
export function momentOf(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(text || ''));
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const sec = new Date(y, mo - 1, d, h, mi).getTime() / 1000;
  return Number.isFinite(sec) ? Math.floor(sec / STEP) * STEP : null;
}

/* ---------------------------------------------------------------- codes */

/** An odd number's multiples mod 2^32 never collide, and its inverse undoes it. */
const SCRAMBLE = 2654435761n;
const UNSCRAMBLE = 244002641n;
const MASK = 0xffffffffn;
const SLOTS = 16;

/** @param {string[]} symbols  main/replay/history.js's list, whose order is fixed */
export function encode({ symbol, start }, symbols) {
  const slot = symbols.indexOf(symbol);
  if (slot < 0 || slot >= SLOTS) return '';
  const n = BigInt((start / STEP) * SLOTS + slot);
  return ((n * SCRAMBLE) & MASK).toString(36).toUpperCase().padStart(7, '0');
}

/** The question a code names, or null for anything that is not one. */
export function decode(code, symbols) {
  const text = String(code || '').trim().toLowerCase();
  if (!/^[0-9a-z]{7}$/.test(text)) return null;
  const scrambled = BigInt(parseInt(text, 36));
  if (scrambled > MASK) return null;
  const n = Number((scrambled * UNSCRAMBLE) & MASK);
  const symbol = symbols[n % SLOTS];
  return symbol ? { symbol, start: Math.floor(n / SLOTS) * STEP } : null;
}
