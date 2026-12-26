// The replay's data and rules: archive parsing, the download ledger, the tape
// that must never show the future, and the question codes. No network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { Tape, disguiseOf, scaled, joined, FIELDS, STEP } from '../renderer/replay/tape.js';
import { momentOf, pick, daysBetween, encode, decode, isOpenDay, MIN_LOOKBACK, AHEAD } from '../renderer/replay/question.js';
import { Desk, breakEven, FEES, sizeOf } from '../renderer/replay/desk.js';
import { Record, summarize } from '../renderer/replay/record.js';
import { Drawings, moved, reference } from '../renderer/replay/drawings.js';
import { History } from '../renderer/replay/history.js';
import { nestedOpens, NestedOpensPrimitive } from '../renderer/nested-opens-primitive.js';
import { cleanNestedStyle } from '../renderer/nested-style.js';
import { Journal, episodes, partsOf, snapsOf, nearby, tagsOf } from '../renderer/replay/journal.js';
import { hiddenDates, openPrices, opensBetween, marketsOpen, newYorkTime, sessionAt } from '../renderer/replay/clock.js';

const require = createRequire(import.meta.url);
require.cache[require.resolve('electron')] = { exports: { app: { getPath: () => os.tmpdir() } } };
const store = require('../main/bar-store.js');
const { unzipFirst, parseKlines } = require('../main/replay/archive.js');
const { createHistory, coverage, monthsBetween, readSpan, status, SYMBOLS } = require('../main/replay/history.js');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-'));
store._setRoot(DIR);

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log('  ok   ' + name);
    pass++;
  } catch (e) {
    console.log('  FAIL ' + name + '\n       ' + e.message);
    fail++;
  }
}
const utc = (...a) => Date.UTC(...a) / 1000;

/* ------------------------------------------------------------- fixtures */

function zip(text, { damage = false } = {}) {
  const raw = Buffer.from(text);
  const body = zlib.deflateRawSync(raw);
  const crc = zlib.crc32(raw) ^ (damage ? 1 : 0);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(5, 26);
  const dir = Buffer.alloc(46);
  dir.writeUInt32LE(0x02014b50, 0);
  dir.writeUInt16LE(8, 10);
  dir.writeUInt32LE(crc >>> 0, 16);
  dir.writeUInt32LE(body.length, 20);
  dir.writeUInt32LE(raw.length, 24);
  dir.writeUInt16LE(5, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(30 + 5 + body.length, 16);
  return Buffer.concat([local, Buffer.from('a.csv'), body, dir, Buffer.from('a.csv'), end]);
}
const price = (sec) => 100 + Math.sin(sec / 7000) * 10 + (sec % 86400) / 86400;
const row = (sec) => [sec * 1000, price(sec), price(sec) + 2, price(sec) - 2, price(sec) + 1, 10, sec * 1000 + 299999, 1000, 5, 4, 400, 0];
function packed(from, count, f = row) {
  const out = new Float64Array(count * FIELDS);
  for (let i = 0; i < count; i++) {
    const r = f(from + i * STEP, i);
    out.set([r[0] / 1000, r[1], r[2], r[3], r[4], r[5], r[9], r[7]], i * FIELDS);
  }
  return out;
}

/* -------------------------------------------------------------- archive */

await t('a zip is unpacked, and a damaged one refused', () => {
  assert.equal(unzipFirst(zip('hello\n')).toString(), 'hello\n');
  assert.throws(() => unzipFirst(zip('hello\n', { damage: true })), /checksum/);
  assert.throws(() => unzipFirst(Buffer.from('<html>not a zip</html>..........')), /not a zip/);
});

await t('klines parse with and without a header, in ms or microseconds; bad rows are dropped', () => {
  const at = utc(2024, 5, 1);
  const good = row(at).join(',');
  const micro = [row(at + 300)[0] * 1000, ...row(at + 300).slice(1)].join(',');
  const offGrid = row(at + 7).join(',');
  const bars = parseKlines(`open_time,open,high\n${good}\n${micro}\n${offGrid}\n`, 300);
  assert.deepEqual(bars.map((b) => b.time), [at, at + 300]);
  assert.equal(bars[0].buyVolume, 4);
  assert.equal(bars[0].quoteVolume, 1000);
});

/* ------------------------------------------------------------ bar store */

await t('a packed read matches the object read, across months and at both edges', () => {
  const from = utc(2024, 0, 31, 22);
  const bars = parseKlines(Array.from({ length: 60 }, (_, i) => row(from + i * 300).join(',')).join('\n'), 300);
  store.write('RAWUSDT', '5m', bars, 'perp');
  const a = from + 5 * 300;
  const b = from + 40 * 300;
  const raw = store.readRaw('RAWUSDT', '5m', a, b, 'perp');
  const objects = store.read('RAWUSDT', '5m', a, b, 'perp');
  assert.equal(raw.length / FIELDS, 36);
  assert.deepEqual(objects.map((x) => x.time), Array.from({ length: 36 }, (_, i) => raw[i * FIELDS]));
  assert.equal(raw[4], objects[0].close);
  assert.equal(store.read('RAWUSDT', '5m', 0, 1e12, 'perp').length, 60, 'open bounds read everything');
});

/* -------------------------------------------------------------- history */

/** A pretend Binance: listed `listing`, archive files for the months in `archived`. */
function exchange({ listing, now, archived, failing = new Set() }) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    const reply = (body, statusCode = 200) => ({
      ok: statusCode === 200,
      status: statusCode,
      headers: { get: () => '10' },
      json: async () => body,
      arrayBuffer: async () => body,
    });
    const zipMonth = /-5m-(\d{4}-\d\d)\.zip$/.exec(url);
    if (zipMonth) {
      const m = zipMonth[1];
      if (failing.has(m)) return reply(null, 500);
      if (!archived.has(m)) return reply(null, 404);
      const a = Date.parse(`${m}-01T00:00:00Z`) / 1000;
      const lines = [];
      for (let s = a; new Date(s * 1000).toISOString().startsWith(m); s += 300) lines.push(row(s).join(','));
      return reply(zip(lines.join('\n')));
    }
    const q = new URL(url).searchParams;
    const start = Math.max(listing, Math.ceil(Number(q.get('startTime')) / 300000) * 300);
    const end = Math.min(Number(q.get('endTime') || Infinity) / 1000, now());
    const rows = [];
    for (let s = start; s <= end && rows.length < Number(q.get('limit')); s += 300) rows.push(row(s));
    return reply(rows);
  };
  return { fetch, calls };
}

const LISTING = utc(2024, 0, 20, 7, 45);
let clock = utc(2024, 3, 3, 12, 2) * 1000;

await t('history: listing month and current month from the API, whole ones from the archive', async () => {
  const x = exchange({ listing: LISTING, now: () => clock / 1000, archived: new Set(['2024-02', '2024-03']) });
  const seen = [];
  const range = await createHistory({ fetch: x.fetch, now: () => clock }).ensure('ETHUSDT', { onProgress: (p) => seen.push(p) });
  assert.deepEqual(range, { from: LISTING, to: utc(2024, 3, 3, 11, 55) }, 'the forming 12:00 bar is not kept');
  const raw = readSpan('ETHUSDT', range.from, range.to);
  assert.equal(raw.length / FIELDS, (range.to - range.from) / 300 + 1, 'no holes');
  assert.equal(x.calls.filter((u) => u.endsWith('.zip')).length, 3);
  assert.deepEqual(seen.at(-1), { done: 4, total: 4 });
});

await t('history: a second run asks only for what is new', async () => {
  clock += 3600_000;
  const x = exchange({ listing: LISTING, now: () => clock / 1000, archived: new Set() });
  const range = await createHistory({ fetch: x.fetch, now: () => clock }).ensure('ETHUSDT');
  assert.equal(x.calls.length, 1);
  assert.match(x.calls[0], new RegExp(`startTime=${utc(2024, 3, 3, 12) * 1000}&`));
  assert.equal(range.to, utc(2024, 3, 3, 12, 55));
});

await t('history: a month the cards already hold in full is not downloaded', async () => {
  const bars = [];
  for (let s = utc(2024, 1, 1); s < utc(2024, 2, 1); s += 300) bars.push(...parseKlines(row(s).join(','), 300));
  store.write('BTCUSDT', '5m', bars, 'perp');
  const x = exchange({ listing: LISTING, now: () => clock / 1000, archived: new Set(['2024-02', '2024-03']) });
  await createHistory({ fetch: x.fetch, now: () => clock }).ensure('BTCUSDT');
  assert.ok(!x.calls.some((u) => u.includes('2024-02')), 'February was there');
});

await t('history: a failure keeps what is done, covers no gap, and the next run finishes', async () => {
  const months = new Set(['2024-02', '2024-03']);
  const bad = exchange({ listing: LISTING, now: () => clock / 1000, archived: months, failing: new Set(['2024-02']) });
  await assert.rejects(createHistory({ fetch: bad.fetch, now: () => clock }).ensure('SOLUSDT'), /500/);
  const held = status('SOLUSDT').range;
  assert.ok(!held || held.to < utc(2024, 1, 1), 'nothing past the missing month is offered');
  const good = exchange({ listing: LISTING, now: () => clock / 1000, archived: months });
  const range = await createHistory({ fetch: good.fetch, now: () => clock }).ensure('SOLUSDT');
  assert.deepEqual([range.from, range.to], [LISTING, utc(2024, 3, 3, 12, 55)]);
});

await t('months and coverage: year ends, and an unknown listing', () => {
  assert.deepEqual(monthsBetween(utc(2023, 10, 5), utc(2024, 1, 1)), ['2023-11', '2023-12', '2024-01', '2024-02']);
  assert.equal(coverage({ listing: 0, months: {}, tail: 0 }), null);
});

/* ----------------------------------------------------------------- tape */

const T0 = utc(2024, 5, 3);
const SPAN = 5 * 288;
const START = T0 + 2 * 86400 + 9 * 3600 + 600;
const INTERVALS = [300, 900, 3600, 14400, 86400];

await t('tape: nothing it returns depends on a bar after the cursor', () => {
  const honest = packed(T0, SPAN);
  const poisoned = honest.slice();
  const a = new Tape(honest, START);
  const cut = a.cursor + 1 + 40;
  for (let i = cut * FIELDS; i < poisoned.length; i++) if (i % FIELDS) poisoned[i] = 1e9;
  const b = new Tape(poisoned, START);
  for (let k = 0; k <= 40; k++) {
    for (const sec of INTERVALS) {
      const bars = b.bars(sec, 5000);
      assert.deepEqual(bars, a.bars(sec, 5000));
      assert.ok(bars.every((x) => x.high < 1e6 && x.time + (sec === 300 ? 300 : 0) <= b.now), 'no future bar');
    }
    assert.equal(b.price, a.price);
    a.step();
    b.step();
  }
});

await t('tape: the replay opens on the bar that has just closed', () => {
  const tape = new Tape(packed(T0, SPAN), START);
  assert.equal(tape.now, START);
  assert.equal(tape.bars(300, 10).length, 10);
  assert.equal(tape.bars(300, 10).at(-1).time, START - 300);
});

await t('tape: a long candle is half-formed until its time, then closed', () => {
  const tape = new Tape(packed(T0, SPAN), START); // 09:10
  const hour = () => tape.bars(3600, 1)[0];
  assert.equal(hour().closed, false);
  assert.equal(hour().volume, 20, 'two 5m bars so far');
  assert.equal(tape.step(3600), 10);
  assert.equal(tape.now % 3600, 0);
  assert.equal(hour().closed, true);
  assert.equal(hour().volume, 120);
  assert.equal(tape.step(3600), 12, 'then a whole hour at a time');
});

await t('tape: the changed candles rebuild the same chart as a full redraw', () => {
  const tape = new Tape(packed(T0, SPAN), START);
  for (const sec of INTERVALS) {
    const shown = new Map(tape.bars(sec, 5000).map((b) => [b.time, b]));
    for (const move of [300, 3600, 900, 14400]) {
      const before = tape.cursor;
      tape.step(move);
      for (const b of tape.barsSince(sec, before)) shown.set(b.time, b);
      assert.deepEqual([...shown.values()], tape.bars(sec, 5000));
    }
  }
});

await t('tape: back undoes a step, stops at the start, and the end stops too', () => {
  const tape = new Tape(packed(T0, SPAN), START);
  tape.step(3600);
  const at = tape.now;
  tape.step(3600);
  tape.back(3600);
  assert.equal(tape.now, at);
  for (let i = 0; i < 5; i++) tape.back(14400);
  assert.equal(tape.now, START);
  assert.equal(tape.back(), 0);
  while (!tape.ended) tape.step(86400);
  assert.equal(tape.step(), 0);
});

await t('tape: an outage in the data does not stall it', () => {
  const whole = packed(T0, SPAN);
  const i = new Tape(whole, START).cursor;
  const holed = new Float64Array(whole.length - 30 * FIELDS);
  holed.set(whole.subarray(0, (i + 1) * FIELDS));
  holed.set(whole.subarray((i + 31) * FIELDS), (i + 1) * FIELDS);
  const tape = new Tape(holed, START);
  assert.equal(tape.step(), 1);
  assert.equal(tape.now, START + 31 * 300);
});

await t('tape: older history put in front changes nothing already shown, and joins without a seam', () => {
  const whole = packed(T0, SPAN);
  const cut = 288 * FIELDS; // a whole day
  const full = new Tape(whole, START);
  const late = new Tape(whole.slice(cut), START);
  for (const tape of [full, late]) {
    tape.step(3600);
    tape.hold();
    tape.step(3600);
    tape.back(300);
  }
  const before = late.bars(3600, 50);
  assert.equal(late.prepend(whole.slice(0, cut)), 288);
  assert.deepEqual(late.bars(3600, before.length), before);
  for (const key of ['cursor', 'first', 'floor', 'now', 'played', 'peeked', 'oldest']) assert.equal(late[key], full[key], key);
  assert.deepEqual(late.bars(3600, 5000), full.bars(3600, 5000));
  assert.deepEqual(late.before(3600, before[0].time, 5000).concat(before), full.bars(3600, 5000));
  assert.deepEqual(late.before(3600, T0, 10), []);
  assert.deepEqual(joined(whole.slice(0, cut), whole.slice(cut)), whole);
  const ahead = late.before(300, late.now + 86400, 5000);
  assert.ok(ahead.at(-1).time < late.now, 'never past the cursor');
});

await t('opens: the day, week and month of the last bar shown, changing with the first bar of a day', () => {
  const from = utc(2024, 0, 25);
  const tape = new Tape(packed(from, 12 * 288), utc(2024, 1, 1)); // Thursday the 1st
  const usual = { openAnchor: 'utc', openSet: ['D0', 'W0', 'M0'] };
  const opens = () => Object.fromEntries(openPrices(tape, usual).map((l) => [l.id, l.time]));
  const day = (n) => utc(2024, 0, n);
  assert.equal(opens()['D-open'], day(31), 'at midnight sharp the last bar is still yesterday\'s');
  assert.equal(opens()['M-open'], undefined, 'January 1st is not held');
  tape.step(300);
  assert.deepEqual(opens(), { 'D-open': day(32), 'W-open': day(29), 'M-open': day(32) });
  assert.equal(openPrices(tape, usual)[0].price, tape.bars(300, 1)[0].open);
  const times = (openAnchor, openSet) => openPrices(tape, { openAnchor, openSet }).map((l) => l.time);
  assert.deepEqual(times('utc', ['D0', 'D3', 'D6', 'W1']), [day(32), day(29), day(26)], 'the Monday before is older than the history');
  assert.deepEqual(times('nyse', ['D0', 'D1']), [day(31) + 14.5 * 3600, day(30) + 14.5 * 3600], 'New York opens at 14:30 in winter');
  assert.deepEqual(times('utc', []), []);
});

await t('drawings: an end of a retracement moves alone', () => {
  const fib = { id: 'd1', kind: 'fib', color: null, a: { time: 100, price: 10 }, b: { time: 200, price: 20 } };
  assert.deepEqual(moved(fib, { id: 'd1', part: 'b' }, fib.b, { time: 300, price: 25 }), { ...fib, b: { time: 300, price: 25 } });
});

const disguise = (data, start) => scaled(data, disguiseOf(data, start));
await t('disguise: starts at 1,000, keeps every ratio, ignores the future, leaves the original', () => {
  const raw = packed(T0, SPAN);
  const copy = raw.slice();
  const d = disguise(raw, START);
  const tape = new Tape(d, START);
  assert.ok(Math.abs(tape.price - 1000) < 1e-9);
  assert.ok(Math.abs(d[4] / d[FIELDS + 4] - raw[4] / raw[FIELDS + 4]) < 1e-12);
  assert.deepEqual(raw, copy);
  const later = raw.slice();
  for (let i = (tape.cursor + 1) * FIELDS; i < later.length; i++) if (i % FIELDS) later[i] *= 7;
  assert.deepEqual(disguise(later, START).slice(0, (tape.cursor + 1) * FIELDS), d.slice(0, (tape.cursor + 1) * FIELDS));
});

/* ------------------------------------------------------------ questions */

const RANGE = { from: utc(2020, 0, 1), to: utc(2026, 11, 1) };
let seed = 7;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;

await t('question: always on the grid, with history before and room after', () => {
  const sources = [{ symbol: 'BTCUSDT', range: RANGE }, { symbol: 'ETHUSDT', range: { from: utc(2023, 0, 1), to: RANGE.to } }, { symbol: 'SOLUSDT', range: null }];
  const counts = { BTCUSDT: 0, ETHUSDT: 0 };
  for (let i = 0; i < 4000; i++) {
    const q = pick(sources, { random });
    const { range } = sources.find((s) => s.symbol === q.symbol);
    assert.equal(q.start % STEP, 0);
    assert.ok(q.start >= range.from + MIN_LOOKBACK && q.start + AHEAD <= range.to);
    counts[q.symbol]++;
  }
  assert.ok(counts.BTCUSDT > counts.ETHUSDT * 1.4, 'more history, more questions');
  assert.equal(pick([{ symbol: 'BTCUSDT', range: { from: 0, to: 86400 * 80 } }], { random }), null);
});

await t('question: a date range holds every start, at random and before an open, and an empty one gives none', () => {
  const sources = [{ symbol: 'BTCUSDT', range: RANGE }];
  const days = daysBetween('2021-03-01', '2021-03-31');
  assert.equal(new Date(days.from * 1000).getDate(), 1);
  assert.equal(new Date(days.to * 1000).getDate(), 31);
  for (const start of ['any', 'newyork', 'asia']) {
    for (let i = 0; i < 300; i++) {
      const q = pick(sources, { start, ...days, random });
      assert.ok(q.start >= days.from && q.start <= days.to, new Date(q.start * 1000).toISOString());
    }
  }
  assert.ok(pick(sources, { ...daysBetween('2021-03-01', '2021-03-01'), random }), 'a single day will do');
  assert.equal(pick(sources, { ...daysBetween('2019-01-01', '2019-12-31'), random }), null);
  assert.equal(pick(sources, { start: 'newyork', ...daysBetween('2021-03-06', '2021-03-06'), random }), null, 'a Saturday');
  assert.deepEqual(daysBetween('', ''), { from: 0, to: Infinity });
});

await t('question: session starts land 30 minutes before the open, on both sides of daylight saving', () => {
  const clockIn = (zone, sec) => new Date(sec * 1000).toLocaleString('en-GB', { timeZone: zone, weekday: 'short', hour: '2-digit', minute: '2-digit' });
  for (let i = 0; i < 300; i++) {
    assert.match(clockIn('America/New_York', pick([{ symbol: 'BTCUSDT', range: RANGE }], { start: 'newyork', random }).start), /^(Mon|Tue|Wed|Thu|Fri).* 09:00$/);
    assert.match(clockIn('Europe/London', pick([{ symbol: 'BTCUSDT', range: RANGE }], { start: 'london', random }).start), /^(Mon|Tue|Wed|Thu|Fri).* 07:30$/);
    assert.match(clockIn('Asia/Taipei', pick([{ symbol: 'BTCUSDT', range: RANGE }], { start: 'asia', random }).start), / 07:30$/);
  }
  assert.equal(isOpenDay('nyse', utc(2026, 11, 20, 14, 30)), false, 'a Sunday');
});

await t('question: a code brings back the same question, and rubbish brings none', () => {
  for (let i = 0; i < 2000; i++) {
    const q = { symbol: SYMBOLS[i % SYMBOLS.length], start: Math.floor((RANGE.from + random() * (RANGE.to - RANGE.from)) / STEP) * STEP };
    const code = encode(q, SYMBOLS);
    assert.match(code, /^[0-9A-Z]{7}$/);
    assert.deepEqual(decode(` ${code.toLowerCase()} `, SYMBOLS), q);
  }
  for (const bad of ['', 'abc', 'ZZZZZZZ', '!!!!!!!', null]) assert.equal(decode(bad, SYMBOLS), null);
});

/* ---------------------------------------------------------------- clock */

await t('clock: the hour and weekday are true and the date is only counted', () => {
  const start = utc(2024, 2, 14, 13); // Thu 21:00 Taipei
  const f = hiddenDates(start, 'Asia/Taipei');
  assert.match(f.crosshair(start), /^D\+0 .*四 21:00$/);
  assert.match(f.crosshair(start + 4 * 3600), /^D\+1 .*五 01:00$/);
  assert.match(f.tickMark(start - 86400, 2), /^D−1 .*三$/);
  for (const type of [0, 1, 2, 3]) assert.doesNotMatch(f.tickMark(start, type), /2024|3月|14/);
});

await t('clock: opens and market hours follow daylight saving and skip the weekend', () => {
  const summer = opensBetween(utc(2024, 6, 1) - 1, utc(2024, 6, 2) - 1); // a Monday
  assert.deepEqual(summer.map((o) => o.time), [utc(2024, 6, 1), utc(2024, 6, 1, 7), utc(2024, 6, 1, 13, 30)]);
  const winter = opensBetween(utc(2024, 0, 8) - 1, utc(2024, 0, 9) - 1);
  assert.deepEqual(winter.map((o) => o.time), [utc(2024, 0, 8), utc(2024, 0, 8, 8), utc(2024, 0, 8, 14, 30)]);
  assert.equal(opensBetween(utc(2024, 6, 6) - 1, utc(2024, 6, 7) - 1).length, 1, 'Saturday: the crypto day only');
  assert.equal(marketsOpen(utc(2024, 6, 1, 14)).length, 2, 'London and New York overlap');
  assert.equal(marketsOpen(utc(2024, 6, 6, 14)).length, 0);
  assert.equal(newYorkTime(utc(2024, 6, 1, 13, 30)), '09:30');
  assert.deepEqual([14, 9, 2, 21].map((h) => sessionAt(utc(2024, 6, 1, h))), ['newyork', 'london', 'asia', '']);
});

/* ------------------------------------------------------------ the desk */

const flatBar = (i, open, high = open, low = open) => ({ time: T0 + i * 300, open, high, low, close: open });
const one = (price) => [{ price, share: 1 }];
const long = { side: 1, type: 'market', stop: 99, takes: one(103), amount: 900 };
const short = { side: -1, type: 'market', stop: 101, takes: one(97), amount: 900 };
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);

await t('desk: a stop costs exactly what the plan said, fees included, long and short', () => {
  for (const [plan, hit] of [[long, flatBar(1, 100, 100, 98.5)], [short, flatBar(1, 100, 101.5, 100)]]) {
    const desk = new Desk(1000);
    assert.equal(desk.place(plan, 100, T0), null);
    const { trade } = desk.onBar(hit);
    assert.equal(trade.why, 'sl');
    near(trade.net, -sizeOf(plan, 100).loss);
    near(trade.r, -1);
    near(desk.equity, 1000 + trade.net);
  }
});

await t('desk: the size is the one asked for, refused only when the stop would take the whole balance', () => {
  const desk = new Desk(1000);
  assert.equal(desk.place({ ...long, amount: 5000 }, 100, T0), null);
  near(desk.position.size * 100, 5000);
  near(sizeOf({ ...long, amount: 5000 }, 100).loss, 50 + 2.5 + 50 * 99 * FEES.taker);
  for (const amount of [0, -5, NaN, undefined, 100_000]) assert.ok(new Desk(1000).place({ ...long, amount }, 100, T0), String(amount));
});

await t('desk: the same fills through the paper account give the same money', () => {
  const engine = require('../main/trading/paper-engine.js');
  for (const plan of [long, short]) {
    const desk = new Desk(1000);
    const acct = engine.newAccount(1000);
    const [enter, leave] = plan.side > 0 ? ['BUY', 'SELL'] : ['SELL', 'BUY'];
    desk.place(plan, 100, T0);
    const qty = desk.position.size;
    engine.applyFill(acct, { symbol: 'X', side: enter, qty, price: 100 });
    const half = 100 + plan.side * 1.2;
    desk.close(half, T0 + 300, { fraction: 0.5 });
    engine.applyFill(acct, { symbol: 'X', side: leave, qty: qty / 2, price: half });
    const { trade } = desk.onBar(flatBar(2, half, 104, 96.5 + (plan.side > 0 ? 3 : 0)));
    assert.equal(trade.why, plan.side > 0 ? 'tp' : 'sl');
    engine.applyFill(acct, { symbol: 'X', side: leave, qty: qty / 2, price: plan.side > 0 ? 103 : 101 });
    near(desk.equity, acct.wallet, 1e-5);
    near(trade.fees, acct.history[0].fees, 1e-5);
  }
});

await t('desk: every doubt inside a bar goes against the trader', () => {
  const both = new Desk(1000);
  both.place(long, 100, T0);
  assert.equal(both.onBar(flatBar(1, 100, 104, 98)).trade.why, 'sl', 'stop and target in one bar');
  const gap = new Desk(1000);
  gap.place(long, 100, T0);
  assert.equal(gap.onBar(flatBar(1, 97, 98, 96)).trade.exit, 97, 'a gap fills at the open');
  const limit = { ...long, type: 'limit', limit: 99.5, stop: 98.5 };
  const touch = new Desk(1000);
  touch.place(limit, 100, T0);
  assert.equal(touch.onBar(flatBar(1, 100, 100, 99.5)).filled, false, 'a touch is not a fill');
  const r = touch.onBar(flatBar(2, 100, 104, 99));
  assert.equal(r.filled, true);
  assert.equal(r.trade, null, 'the high may have come before the fill');
  assert.equal(touch.position.entry, 99.5);
  const through = new Desk(1000);
  through.place(limit, 100, T0);
  const worst = through.onBar(flatBar(1, 100, 100, 98)).trade;
  assert.equal(worst.why, 'sl');
  near(worst.r, -1);
});

await t('desk: what is refused -- no stop, wrong side, adding, widening', () => {
  const desk = new Desk(1000);
  for (const bad of [{ stop: 0 }, { stop: 100.5 }, { takes: one(99.5) }, { type: 'limit', limit: 101 }]) {
    assert.ok(desk.place({ ...long, ...bad }, 100, T0), JSON.stringify(bad));
    assert.ok(desk.flat);
  }
  assert.equal(desk.place({ ...long, takes: one(null) }, 100, T0), null, 'a target is optional');
  assert.ok(desk.place(long, 100, T0), 'no adding');
  assert.ok(desk.amend({ stop: 98.5 }, 100), 'no widening');
  assert.ok(desk.amend({ stop: 100.5 }, 100), 'not past the price');
  assert.equal(desk.position.stop, 99);
  assert.equal(desk.amend({ stop: 99.5, takes: one(105) }, 100), null);
  assert.equal(desk.position.stop, 99.5);
});

await t('desk: losses do not stop a question', () => {
  const desk = new Desk(1000);
  for (let i = 0; i < 5; i++) {
    assert.equal(desk.place(long, 100, T0), null);
    assert.equal(desk.onBar(flatBar(1, 100, 100, 98)).trade.why, 'sl');
  }
});

await t('desk: an early close is followed to where the plan would have ended', () => {
  const desk = new Desk(1000);
  desk.place(long, 100, T0);
  desk.amend({ stop: 100.2 }, 101);
  const early = desk.close(101, T0 + 300);
  assert.equal(early.planR, null);
  assert.deepEqual(desk.onBar(flatBar(1, 101, 102, 100)).settled, []);
  assert.deepEqual(desk.onBar(flatBar(2, 102, 103.5, 101)).settled, [early]);
  const kept = new Desk(1000);
  kept.place(long, 100, T0);
  near(early.planR, kept.onBar(flatBar(1, 101, 103.5, 100)).trade.r);
});

const three = { ...long, takes: [{ price: 101, share: 0.4 }, { price: 102, share: 0.3 }, { price: 103, share: 0.3 }] };

await t('desk: three targets leave 40, 30 and 30, and match the paper account', () => {
  const engine = require('../main/trading/paper-engine.js');
  const desk = new Desk(1000);
  desk.place(three, 100, T0);
  const { size } = desk.position;
  assert.equal(desk.onBar(flatBar(1, 100, 101.5, 99.5)).hit, true);
  near(desk.position.qty / size, 0.6);
  const { trade } = desk.onBar(flatBar(2, 101.5, 103.2, 101));
  assert.deepEqual([trade.why, trade.hits], ['tp', 3]);
  const acct = engine.newAccount(1000);
  engine.applyFill(acct, { symbol: 'X', side: 'BUY', qty: size, price: 100 });
  for (const x of three.takes) engine.applyFill(acct, { symbol: 'X', side: 'SELL', qty: size * x.share, price: x.price });
  near(desk.equity, acct.wallet, 1e-5);
  near(sizeOf(three, 100).reward, trade.net);
});

await t('desk: scaling out is compared with leaving whole at each target', () => {
  const desk = new Desk(1000);
  desk.place(three, 100, T0);
  desk.onBar(flatBar(1, 100, 101.5, 99.5));
  const { trade } = desk.onBar(flatBar(2, 101, 101, 98.5));
  assert.deepEqual([trade.why, trade.hits], ['sl', 1]);
  const whole = (bars, price) => {
    const d = new Desk(1000);
    d.place({ ...long, takes: one(price) }, 100, T0);
    return bars.map((b) => d.onBar(b).trade).find(Boolean).r;
  };
  const bars = [flatBar(1, 100, 101.5, 99.5), flatBar(2, 101, 101, 98.5)];
  near(trade.alt[0], whole(bars, 101));
  near(trade.alt[1], -1);
  near(trade.alt[2], -1);
  near(trade.planR, trade.r);
  const s = summarize([trade, { ...trade, alt: [1, null, null] }], 1000).scaled[3];
  assert.deepEqual([s.count, s.pending, s.ways.length], [1, 1, 4]);
  near(s.ways[0].r, trade.r);
});

await t('desk: break-even after TP1 costs nothing more, and copies do not follow a hand on the trade', () => {
  const desk = new Desk(1000);
  desk.place({ ...three, even: true }, 100, T0);
  desk.onBar(flatBar(1, 101, 101.2, 99.5));
  near(desk.position.stop, breakEven({ entry: 100, side: 1, feeIn: FEES.taker }));
  const { trade } = desk.onBar(flatBar(2, 100.5, 100.6, 99.8));
  assert.equal(trade.why, 'sl');
  const only = (0.4 * trade.size * (1 - 0.05 - 101 * FEES.taker)) / trade.risk;
  near(trade.r, only, 1e-6);
  assert.deepEqual(trade.alt.slice(1), [null, null], 'the others still run on the first stop');
  assert.deepEqual(desk.onBar(flatBar(3, 101, 103.5, 100.5)).settled, [trade]);
  assert.ok(trade.alt[2] > trade.alt[1] && trade.alt[1] > trade.alt[0]);
  const same = new Desk(1000);
  same.place({ ...three, even: true }, 100, T0);
  assert.equal(same.onBar(flatBar(1, 100, 101.2, 99.5)).trade.why, 'sl', 'closed back under it within the bar');
});

await t('desk: targets out of order, empty shares and a gap before the last are refused; a runner is not', () => {
  const place = (takes) => new Desk(1000).place({ ...long, takes }, 100, T0);
  assert.ok(place([{ price: 102, share: 0.5 }, { price: 101, share: 0.5 }]));
  assert.ok(place([{ price: 101, share: 1 }, { price: 102, share: 0 }]));
  assert.ok(place([{ price: null, share: 0.5 }, { price: 102, share: 0.5 }]));
  assert.equal(place([{ price: 101, share: 0.5 }, { price: null, share: 0.5 }]), null);
  const desk = new Desk(1000);
  desk.place(three, 100, T0);
  desk.onBar(flatBar(1, 101.2, 101.3, 100.5));
  assert.ok(desk.amend({ takes: desk.position.takes.map((x, i) => (i === 1 ? { ...x, price: 104 } : x)) }, 101.2), 'TP2 past TP3');
  assert.equal(desk.amend({ takes: desk.position.takes.map((x, i) => (i === 2 ? { ...x, price: 106 } : x)) }, 101.2), null);
  const trade = desk.end(101.2, T0 + 900);
  assert.equal(trade.why, 'end');
  assert.ok(trade.alt.every(Number.isFinite), 'the end settles the copies too');
});

await t('desk: practice leaves the balance alone', () => {
  const desk = new Desk(1000);
  desk.place({ ...long, practice: true }, 100, T0);
  assert.equal(desk.onBar(flatBar(1, 100, 100, 98)).trade.practice, true);
  assert.equal(desk.equity, 1000);
});

await t('tape: stepping hands over each bar, can stop there, and holds its ground', () => {
  const tape = new Tape(packed(T0, SPAN), START);
  const seen = [];
  assert.equal(tape.step(3600, (b) => seen.push(b.time) === 3), 3);
  assert.deepEqual(seen, [START, START + 300, START + 600]);
  assert.equal(tape.now, START + 900);
  tape.hold();
  assert.equal(tape.back(3600), 0);
  tape.step();
  tape.back();
  assert.equal(tape.peeked, true);
  tape.step();
  assert.equal(tape.peeked, false);
});

await t('record: kept between sessions, replays recognised, figures right', () => {
  const box = new Map();
  const storage = { getItem: (k) => box.get(k) ?? null, setItem: (k, v) => box.set(k, v) };
  const a = new Record(storage);
  assert.equal(a.play('AAAAAAA'), false);
  for (const [net, r, session, planR] of [[20, 2, 'newyork', null], [-10, -1, 'newyork', null], [5, 0.5, 'asia', 2]]) a.add({ net, r, session, planR, why: r < 2 && r > 0 ? 'manual' : r < 0 ? 'sl' : 'manual' });
  const b = new Record(storage);
  assert.equal(b.play('AAAAAAA'), true);
  assert.equal(b.equity, 1015);
  const s = summarize(b.trades, b.data.capital);
  near(s.totalR, 1.5);
  near(s.profitFactor, 2.5);
  near(s.drawdown, 10 / 1020);
  assert.deepEqual(s.early, { count: 1, pending: 1, r: 0.5, planR: 2 });
  assert.deepEqual(s.sessions.newyork, { count: 2, wins: 1, r: 1 });
  b.reset(500);
  assert.equal(new Record(storage).equity, 500);
  assert.equal(new Record(storage).play('AAAAAAA'), true, 'a reset does not make a seen question new');
  box.set('replay-record', '{broken');
  assert.equal(new Record(storage).trades.length, 0);
});

/* ------------------------------------------------------------- drawings */

await t('drawings: add, move, remove and clear all undo, one step each', () => {
  const d = new Drawings(() => {});
  d.put({ kind: 'level', color: null, a: { time: 1, price: 100 } });
  const [one] = d.list;
  d.put({ ...one, a: { time: 1, price: 101 } });
  assert.deepEqual(d.list.map((x) => [x.id, x.a.price]), [[one.id, 101]]);
  d.put({ kind: 'rect', color: null, a: { time: 1, price: 1 }, b: { time: 2, price: 2 } });
  d.clear();
  assert.equal(d.list.length, 0);
  d.history.undo();
  assert.equal(d.list.length, 2);
  d.history.undo();
  d.history.undo();
  assert.deepEqual(d.list, [one]);
  d.setDraft({ ...one, a: { time: 1, price: 105 } });
  assert.deepEqual(d.shown('level').map((x) => x.a.price), [105], 'a draft stands in for its own');
  d.setTool('trend');
  d.setTool('trend');
  assert.equal(d.tool, 'cursor');
  d.scale(2);
  assert.equal(d.list[0].a.price, 200);
});

await t('history: drawings and orders go back in one sequence; a candle settles the orders', () => {
  const history = new History();
  const d = new Drawings(() => {}, history);
  const said = [];
  const level = (price) => d.put({ kind: 'level', color: null, a: { time: 1, price } });
  level(1);
  history.push(() => said.push('order'), true);
  level(2);
  history.undo();
  assert.deepEqual([d.list.length, said.length], [1, 0]);
  history.undo();
  assert.deepEqual([d.list.length, said.length], [1, 1]);
  history.push(() => said.push('order'), true);
  history.dropOrders();
  history.undo();
  assert.deepEqual([d.list.length, said.length], [0, 1]);
  assert.equal(history.undo(), false);
});

await t('desk: placing, moving the stop and closing half go back without a trace', () => {
  const desk = new Desk(1000);
  const plan = { side: 1, type: 'market', stop: 99, takes: [{ price: 102, share: 1 }], amount: 1000 };
  const empty = desk.mark();
  assert.equal(desk.place(plan, 100, 0), null);
  const opened = desk.mark();
  const before = structuredClone(desk.position);
  assert.equal(desk.amend({ stop: 99.5 }, 100), null);
  assert.equal(desk.close(100, 0, { fraction: 0.5 }), null);
  opened();
  assert.deepEqual(desk.position, before);
  assert.equal(desk.tracks.length, 1);
  empty();
  assert.deepEqual([desk.flat, desk.tracks.length, desk.equity], [true, 0, 1000]);
  const limit = { ...plan, type: 'limit', limit: 99.8 };
  desk.place(limit, 100, 0);
  const working = desk.mark();
  desk.cancel();
  working();
  assert.equal(desk.order.limit, 99.8);
});

await t('question: a moment typed on the clock starts on the 5m bar that closes then, and its code brings it back', () => {
  const start = momentOf('2024-03-15T18:17');
  assert.equal(start, new Date(2024, 2, 15, 18, 15).getTime() / 1000);
  assert.equal(start % STEP, 0);
  assert.equal(momentOf(''), null);
  assert.equal(momentOf('2024-03-15'), null);
  const symbols = ['BTCUSDT', 'ETHUSDT'];
  assert.deepEqual(decode(encode({ symbol: 'ETHUSDT', start }, symbols), symbols), { symbol: 'ETHUSDT', start });
});

/* --------------------------------------------------------- nested opens */

await t('nested opens: each to the close above it, only longer than the candles, none from a partial start', () => {
  const H = 3600;
  // 1h candles from Sunday 2024-03-17 22:00 UTC to Monday 06:00: the first day starts partway, the second whole.
  const t0 = Date.UTC(2024, 2, 17, 22) / 1000;
  const bars = Array.from({ length: 9 }, (_, i) => ({ time: t0 + i * H, open: 100 + i }));
  const got = nestedOpens(bars, H * 1.5);
  const at = (s) => new Date(s * 1000).toISOString().slice(5, 16);
  assert.deepEqual(got.map((x) => [x.level, x.price, at(x.from), at(x.to)]), [
    ['4H', 102, '03-18T00:00', '03-19T00:00'],
    ['4H', 106, '03-18T04:00', '03-19T00:00'],
    ['1D', 102, '03-18T00:00', '03-25T00:00'],
  ]);
  const fives = Array.from({ length: 24 }, (_, i) => ({ time: t0 + 2 * H + i * 300, open: i }));
  const hours = nestedOpens(fives, 450).filter((x) => x.level === '1H');
  assert.deepEqual(hours.map((x) => [x.price, at(x.to)]), [[0, '03-18T04:00'], [12, '03-18T04:00']]);
});

await t('nested opens: another symbol over the same times gets its own lines; live stops at the candle now forming', () => {
  const H = 3600;
  const t0 = Date.UTC(2024, 2, 18) / 1000; // a Monday, 00:00 UTC
  const make = (base) => Array.from({ length: 6 }, (_, i) => ({ time: t0 + i * H, open: base + i }));
  // Ten px a candle, y the price itself: enough of a chart to lay the lines out.
  const card = {
    bars: make(100),
    secondsPerBar: () => H,
    chart: { timeScale: () => ({ getVisibleLogicalRange: () => ({ from: 0, to: 40 }) }) },
    logicalFromTime: (time) => (time - card.bars[0].time) / H,
    logicalToX: (logical) => logical * 10,
    priceToY: (price) => price,
  };
  const prim = new NestedOpensPrimitive(card);
  prim.setEnabled(true);
  prim.updateAllViews();
  const fourH = () => prim.lines.filter((l) => l.width === 2).map((l) => [l.y, l.x0, l.x1]);
  assert.deepEqual(fourH(), [[100, -5, 235], [104, 35, 235]]);
  // Same length, same times, another coin: a new array, not the cached lines.
  card.bars = make(5000);
  prim.updateAllViews();
  assert.deepEqual(fourH(), [[5000, -5, 235], [5004, 35, 235]]);
  // Live: to the close of the last candle (index 5, so x = 55), not to the day's close.
  prim.setEnabled(true, 'live');
  prim.updateAllViews();
  assert.deepEqual(fourH(), [[5000, -5, 55], [5004, 35, 55]]);
  // A line whose period has closed is drawn whole either way.
  card.bars = Array.from({ length: 30 }, (_, i) => ({ time: t0 + i * H, open: 1 + i }));
  prim.updateAllViews();
  const first = prim.lines.find((l) => l.width === 2 && l.y === 1);
  assert.deepEqual([first.x0, first.x1], [-5, 235]);
});

await t('nested opens: the longer periods drawn last, on top; each level in its chosen colour and width', () => {
  const H = 3600;
  const t0 = Date.UTC(2024, 2, 18) / 1000; // a Monday, 00:00 UTC
  // 15m candles over a whole day: 1H, 4H and 1D lines all at the same prices.
  const card = {
    bars: Array.from({ length: 96 }, (_, i) => ({ time: t0 + i * 900, open: 100 })),
    secondsPerBar: () => 900,
    chart: { timeScale: () => ({ getVisibleLogicalRange: () => ({ from: 0, to: 96 }) }) },
    logicalFromTime: (time) => (time - t0) / 900,
    logicalToX: (logical) => logical * 4,
    priceToY: (price) => price,
  };
  const prim = new NestedOpensPrimitive(card);
  prim.setEnabled(true);
  prim.updateAllViews();
  const order = prim.lines.map((l) => l.width);
  const last = (w) => order.lastIndexOf(w);
  const first = (w) => order.indexOf(w);
  assert.ok(last(1.25) < first(2) && last(2) < first(2.5), `drawn ${order.join(',')}`);
  prim.setStyle(cleanNestedStyle({ '1H': { color: '#123456', width: 0.5 }, '4H': { color: 'red', width: 7 } }));
  prim.updateAllViews();
  const of = (y) => prim.lines.filter((l) => l.width === y).length;
  assert.ok(prim.lines.some((l) => l.color === '#123456' && l.width === 0.5));
  // A colour or width it cannot take is left at the default.
  assert.ok(prim.lines.some((l) => l.color === '#ff8a00' && l.width === 2));
  assert.equal(of(7), 0);
  assert.deepEqual(cleanNestedStyle(null)['1D'], { color: '#2f7bff', width: 2.5 });
});

/* -------------------------------------------------------------- journal */

/** Packed 5m bars from [open, high, low, close], the first opening at `t0`. */
const bars5m = (rows, t0 = 0) => {
  const out = new Float64Array(rows.length * FIELDS);
  rows.forEach(([o, h, l, c], i) => out.set([t0 + i * STEP, o, h, l, c, 1, 0.5, c], i * FIELDS));
  return out;
};

await t('journal: a touch from above that held, one that broke, a false break, and none before the drawing', () => {
  const raw = bars5m([
    [105, 106, 99, 104], // before it was drawn: not counted
    [104, 104, 103, 103.5],
    [103, 103, 99.5, 101], // to 100 from above, and back
    [101, 104, 101, 103],
    [103, 103, 98, 99], // through
    [99, 99.5, 97, 98],
    [98, 101, 97, 101.5], // from below, a close above, then back down
    [101, 101, 96, 97],
    [97, 98, 96, 97],
  ]);
  const level = partsOf('level', { a: { time: 0, price: 100 } })[0];
  const got = episodes(raw, level.at, STEP, 9 * STEP);
  assert.deepEqual(got.map((x) => [x.from / STEP, x.bars, x.approach, x.exit, x.result, x.closedThrough]), [
    [2, 1, 'above', 'above', 'held', 0],
    [4, 1, 'above', 'below', 'broke', 1],
    [6, 2, 'below', 'below', 'held', 1],
  ]);
  assert.equal(got[1].depth, 0.02);
  const cut = episodes(raw, level.at, STEP, 7 * STEP);
  assert.equal(cut.at(-1).exit, null, 'still on it at the end');
});

await t('journal: parts of each kind, a trend carried on, and snaps to the candle drawn on', () => {
  const trend = partsOf('trend', { a: { time: 0, price: 100 }, b: { time: 100, price: 110 } })[0];
  assert.deepEqual(trend.at(200), [120, 120]);
  assert.equal(trend.at(-1), null);
  assert.deepEqual(partsOf('rect', { a: { time: 0, price: 9 }, b: { time: 1, price: 5 } })[0].at(), [5, 9]);
  const fib = partsOf('fib', { a: { time: 0, price: 100 }, b: { time: 1, price: 200 } });
  assert.deepEqual(fib.find((p) => p.name === '0.5').at(), [150, 150]);
  assert.deepEqual(fib.find((p) => p.name === '-0.272').at(), [227.2, 227.2]);
  const raw = bars5m([[10, 12, 9, 11], [11, 15, 10, 14], [14, 14, 8, 9]]);
  assert.deepEqual(snapsOf(raw, 900, { a: { time: 0, price: 15 }, b: { time: 0, price: 8 } }), { a: 'high', b: 'low' });
  assert.deepEqual(snapsOf(raw, 300, { a: { time: 300, price: 11 }, b: null }), { a: 'open', b: null });
  assert.deepEqual(snapsOf(raw, 300, { a: { time: 300, price: 12 }, b: null }), { a: null, b: null });
  assert.deepEqual(tagsOf('#回踩 日開有守 #回踩,#假突破'), ['回踩', '假突破']);
});

await t('journal: versions follow changes and undo, prices are real, trades know their nearest lines', () => {
  const j = new Journal({ code: 'X', symbol: 'ETHUSDT', start: 0 });
  const shown = { id: 'd1', kind: 'level', color: null, a: { time: 0, price: 2000 }, iv: '1h' };
  j.observe([shown], 600, 0.5);
  j.observe([shown], 900, 0.5);
  const moved = { ...shown, a: { time: 0, price: 2100 } };
  j.observe([moved], 1200, 0.5);
  j.observe([{ ...shown }], 1500, 0.5);
  j.observe([], 1800, 0.5);
  j.observe([{ ...shown, a: { time: 0, price: 1000 } }], 2100, 1);
  const { versions } = j.drawings.get('d1');
  assert.deepEqual(versions.map((v) => [v.from, v.to, v.a.price]), [[600, 1200, 1000], [1200, 1500, 1050], [1500, 1800, 1000], [2100, null, 1000]]);
  j.trade({ side: 1, entry: 2010, exit: 2040, stop: 1990, takes: [{ price: 2040, share: 1 }], openedAt: 2400, note: '#回踩 守住' }, 0.5);
  const raw = bars5m(Array.from({ length: 12 }, () => [1006, 1008, 999, 1005]));
  const entry = j.entry({ raw, end: 3600, seconds: { '1h': 3600 }, extra: { seen: false } });
  assert.equal(entry.kind, 'replay-journal');
  assert.equal(entry.seen, false);
  const [x] = entry.trades;
  assert.deepEqual([x.entry, x.stop, x.takes[0].price, x.tags], [1005, 995, 1020, ['回踩']]);
  assert.deepEqual(x.near.map((n) => [n.id, n.v, n.dist]), [['d1', 3, 0.004975]]);
  assert.equal(x.stopNear.dist, -0.005025);
  assert.ok(entry.touches.every((tc) => tc.from >= 600), 'nothing before it was drawn');
  assert.equal(new Journal({ code: 'Y', symbol: 'ETHUSDT', start: 0 }).entry({ raw, end: 3600, seconds: {} }), null, 'an empty question keeps nothing');
});

await t('desk: why and how long it took go with the trade', () => {
  const desk = new Desk(1000);
  desk.place({ side: 1, type: 'market', stop: 99, takes: [{ price: 102, share: 1 }], amount: 1000, note: '#回踩', thinkSec: 12 }, 100, 0);
  const trade = desk.close(100, 300);
  assert.deepEqual([trade.note, trade.thinkSec], ['#回踩', 12]);
});

await t('drawings: a corner keeps the one opposite, a border moves the box, an end moves alone', () => {
  const rect = { kind: 'rect', a: { time: 10, price: 5 }, b: { time: 20, price: 9 } };
  const to = { time: 30, price: 1 };
  const span = (r) => [Math.min(r.a.time, r.b.time), Math.max(r.a.time, r.b.time), Math.min(r.a.price, r.b.price), Math.max(r.a.price, r.b.price)];
  assert.deepEqual(span(moved(rect, { part: 'corner', corner: 2 }, null, to)), [10, 30, 1, 9], 'bottom right');
  assert.deepEqual(span(moved(rect, { part: 'corner', corner: 0 }, null, { time: 5, price: 12 })), [5, 20, 5, 12], 'top left');
  assert.deepEqual(span(moved(rect, { part: 'edge' }, { time: 10, price: 5 }, { time: 13, price: 6 })), [13, 23, 6, 10]);
  const line = { kind: 'trend', a: { time: 1, price: 1 }, b: { time: 2, price: 2 } };
  assert.deepEqual(moved(line, { part: 'b' }, null, to), { ...line, b: to });
  assert.deepEqual(reference(line, { part: 'b' }), line.a);
  assert.deepEqual([0, 1, 2, 3].map((corner) => Object.values(reference(rect, { part: 'corner', corner }))), [[10, 9], [20, 9], [20, 5], [10, 5]]);
  assert.equal(reference(rect, { part: 'edge' }), null);
});

fs.rmSync(DIR, { recursive: true, force: true });
console.log(`replay: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
