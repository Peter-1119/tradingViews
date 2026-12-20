/**
 * Time in a replay: the hour, the weekday and which market is open are kept --
 * they are much of what there is to read -- and only the date is hidden,
 * counted instead from the day the question starts ("D+2 週四 21:30").
 */

import { t, locale } from '../i18n.js';
import { periodStart, periodLevels, openSetStart, barsIntervalFor } from '../sessions.js';
import { isOpenDay } from './question.js';

/** The markets' hours in their own clocks; holidays are not modelled, as in sessions.js. */
const MARKETS = [
  { id: 'asia', name: t('東京'), zone: 'Asia/Tokyo', open: 9 * 60, close: 15 * 60 + 30 },
  { id: 'london', name: t('倫敦'), zone: 'Europe/London', open: 8 * 60, close: 16 * 60 + 30 },
  { id: 'newyork', name: t('美股'), zone: 'America/New_York', open: 9 * 60 + 30, close: 16 * 60 },
];

/** The opens marked on the chart: sessions.js's anchor, the tag, the colour. */
export const OPENS = Object.freeze([
  { anchor: 'utc', tag: t('亞洲'), color: '#5aa9e6' },
  { anchor: 'lse', tag: t('倫敦'), color: '#c58af9' },
  { anchor: 'nyse', tag: t('美股'), color: '#f0b45a' },
]);

/** Every market open in (fromSec, toSec], oldest first: [{time, tag, color}]. */
export function opensBetween(fromSec, toSec) {
  const out = [];
  for (const { anchor, tag, color } of OPENS) {
    for (let day = 0; ; day++) {
      const time = periodStart('D', anchor, toSec * 1000, -day) / 1000;
      if (time <= fromSec) break;
      if (isOpenDay(anchor, time)) out.push({ time, tag, color });
    }
  }
  return out.sort((a, b) => a.time - b.time);
}

/**
 * The opens chosen (sessions.js's OPEN_KEYS), counted back from a tape's last
 * bar, as CardChart's setPeriodLevels takes them. One older than the tape's
 * history is left out.
 */
export function openPrices(tape, { openAnchor: anchor, openSet }) {
  if (!openSet.length) return [];
  const now = (tape.now - 300) * 1000;
  const sec = barsIntervalFor(anchor) === '30m' ? 1800 : 3600;
  const count = Math.ceil((now - openSetStart(openSet, anchor, now)) / 1000 / sec) + 1;
  return periodLevels(tape.bars(sec, count), { anchor, periods: [], openSet, now });
}

const cache = new Map();
/** {day: days since 1970 in that zone, minute: of the day, weekday: 0-6} */
function wall(sec, zone) {
  const key = zone || 'local';
  if (!cache.has(key)) {
    cache.set(
      key,
      new Intl.DateTimeFormat('en-US', {
        ...(zone ? { timeZone: zone } : {}),
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
      })
    );
  }
  const p = {};
  for (const { type, value } of cache.get(key).formatToParts(new Date(sec * 1000))) p[type] = Number(value);
  const day = Date.UTC(p.year, p.month - 1, p.day) / 864e5;
  return { day, minute: p.hour * 60 + p.minute, weekday: (day + 4) % 7 };
}

const pad = (n) => String(n).padStart(2, '0');
const hm = (minute) => `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;

/** The markets trading at `sec`, by name. */
export function marketsOpen(sec) {
  return MARKETS.filter((m) => {
    const w = wall(sec, m.zone);
    return w.weekday !== 0 && w.weekday !== 6 && w.minute >= m.open && w.minute < m.close;
  }).map((m) => m.name);
}

/** Whose hours these are, the last market to open first: 'newyork', 'london', 'asia' or ''. */
export function sessionAt(sec) {
  const open = marketsOpen(sec);
  const market = MARKETS.findLast((m) => open.includes(m.name));
  return market ? market.id : '';
}

/** "08:35" on New York's clock: the one the US data and the US open run on. */
export function newYorkTime(sec) {
  return hm(wall(sec, 'America/New_York').minute);
}

/** Axis and crosshair labels with the date counted from `startSec`; CardChart's `formatters`. */
export function hiddenDates(startSec, timezone) {
  const zone = timezone && timezone !== 'auto' ? timezone : null;
  const first = wall(startSec, zone).day;
  const names = new Intl.DateTimeFormat(locale(), { weekday: 'short', timeZone: 'UTC' });
  const weekday = (n) => names.format(new Date(Date.UTC(1970, 0, 4 + n)));
  const dayLabel = (w) => {
    const n = w.day - first;
    return `D${n < 0 ? '−' : '+'}${Math.abs(n)} ${weekday(w.weekday)}`;
  };
  const full = (sec) => {
    const w = wall(Number(sec), zone);
    return `${dayLabel(w)} ${hm(w.minute)}`;
  };
  return {
    // 3 is the library's "time of day"; year, month and day ticks all name the day.
    tickMark: (sec, type) => (type >= 3 ? hm(wall(Number(sec), zone).minute) : dayLabel(wall(Number(sec), zone))),
    crosshair: full,
  };
}

/** The same with the real date, for after the answer is shown. */
export function realDate(sec, timezone) {
  const zone = timezone && timezone !== 'auto' ? { timeZone: timezone } : {};
  return new Intl.DateTimeFormat(locale(), { dateStyle: 'full', timeStyle: 'short', hourCycle: 'h23', ...zone }).format(new Date(sec * 1000));
}
