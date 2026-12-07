/**
 * The depth and liquidation gauge (renderer/gauge.js) and the depth readout
 * it reads (order-book.js depthAround), on hand-made books and tapes.
 */
import assert from 'node:assert/strict';
import {
  flowBaseline,
  readDepth,
  DepthHistory,
  OWN_MIN_MS,
  historySums,
  readSide,
  readLiquidations,
  LIQ_WINDOW_MS,
  MIN_RANKED,
} from '../renderer/gauge.js';
import { depthAround } from '../renderer/datafeed/order-book.js';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL ${name}\n       ${err.message}`);
  }
}

console.log('gauge');

/** A book around 100: `bids` and `asks` as [[price, qty], ...]. */
function book(bids, asks) {
  const b = { bids: new Map(bids), asks: new Map(asks) };
  b.bestBid = () => Math.max(...b.bids.keys());
  b.bestAsk = () => Math.min(...b.asks.keys());
  return b;
}

await test('depthAround sums 1% and 2% a side and says how far the book reaches', () => {
  const d = depthAround(
    book(
      [
        [99.9, 10],
        [99.2, 10],
        [98.5, 10],
        [97, 10],
      ],
      [
        [100.1, 5],
        [100.9, 5],
        [101.5, 5],
      ]
    )
  );
  assert.equal(d.mid, 100);
  assert.ok(Math.abs(d.bid[0] - (999 + 992)) < 1e-6);
  assert.ok(Math.abs(d.bid[1] - (999 + 992 + 985)) < 1e-6);
  assert.ok(Math.abs(d.ask[0] - (500.5 + 504.5)) < 1e-6);
  assert.ok(Math.abs(d.reach.bid - 0.03) < 1e-9);
  assert.ok(Math.abs(d.reach.ask - 0.015) < 1e-9);
});

await test('depthAround: a crossed or empty book is null', () => {
  assert.equal(depthAround(book([[100, 1]], [[99, 1]])), null);
});

await test('flowBaseline: the median bar split by its taker-buy share, per minute', () => {
  const bars = [];
  for (let i = 0; i < 9; i++) bars.push({ volume: 10, buyVolume: 6, close: 100, quoteVolume: 1000 });
  bars.push({ volume: 1000, buyVolume: 1000, close: 100, quoteVolume: 100000 });
  const b = flowBaseline(bars);
  assert.equal(b.volume5m, 1000);
  assert.equal(b.buyPerMin, 120);
  assert.equal(b.sellPerMin, 80);
});

const BASE = { buyPerMin: 100_000, sellPerMin: 100_000 };
const depth = (bid, ask, reach = 0.05) => ({ mid: 100, bid: [bid, bid * 2], ask: [ask, ask * 2], reach: { bid: reach, ask: reach } });

await test('readDepth: minutes of usual flow, bands, and the thinner side', () => {
  const r = readDepth(depth(1_000_000, 200_000), BASE);
  assert.equal(r.ask.minutes, 2);
  assert.equal(r.ask.level, 'thin');
  assert.equal(r.bid.minutes, 10);
  assert.equal(r.bid.level, 'normal');
  assert.equal(r.heavier, 'bid');
  assert.equal(r.verdict, 'askThin');
  assert.equal(r.partial, null);
});

await test('readDepth: both sides thick is ok, both thin says so', () => {
  assert.equal(readDepth(depth(3_000_000, 2_500_000), BASE).verdict, 'ok');
  assert.equal(readDepth(depth(200_000, 240_000), BASE).verdict, 'bothThin');
  // Lean (2.5 to 5 minutes) is shown, but does not warn.
  assert.equal(readDepth(depth(400_000, 450_000), BASE).verdict, 'ok');
});

await test('readDepth: under $100K within 1% is small, whatever the minutes', () => {
  const r = readDepth(depth(24_000, 24_000), { buyPerMin: 400, sellPerMin: 400 });
  assert.equal(r.ask.level, 'thick');
  assert.equal(r.small, true);
  assert.equal(readDepth(depth(1_000_000, 1_000_000), BASE).small, false);
});

await test('readDepth: a book that does not reach 1% is partial', () => {
  const r = readDepth(depth(1_000_000, 1_000_000, 0.004), BASE);
  assert.equal(r.partial, 0.004);
});

await test('readDepth: against its own median', () => {
  const r = readDepth(depth(500_000, 1_000_000), BASE, { bid: 1_000_000, ask: 1_000_000 });
  assert.equal(r.bid.own, -0.5);
  assert.equal(r.ask.own, 0);
});

await test('DepthHistory: no median until ten minutes are seen, then the median', () => {
  const h = new DepthHistory();
  for (let s = 0; s <= 300; s++) h.add(s * 1000, depth(1000, 2000));
  assert.equal(h.own(), null);
  for (let s = 301; s <= OWN_MIN_MS / 1000 + 300; s++) h.add(s * 1000, depth(3000, 2000));
  const own = h.own();
  assert.equal(own.ask, 2000);
  assert.equal(own.bid, 3000);
});

/* ---------------------------------------------------------- liquidations */

const NOW = 1_800_000_000_000;
const MIN = 60_000;
/** One event per five minutes for `days`, alternating sides, $10K-$100K. */
function history(days = 2) {
  const out = [];
  const start = NOW - days * 86_400_000;
  for (let t = start, i = 0; t < NOW - 20 * MIN; t += LIQ_WINDOW_MS, i++) {
    out.push({ t: t + 1000, side: i % 2 ? 'long' : 'short', usd: 10_000 + (i % 10) * 10_000 });
  }
  return out;
}

await test('historySums: five-minute buckets a side, sorted, before the cut', () => {
  const s = historySums(
    [
      { t: 0, side: 'long', usd: 5 },
      { t: 1000, side: 'long', usd: 5 },
      { t: 1000, side: 'short', usd: 3 },
      { t: LIQ_WINDOW_MS, side: 'long', usd: 1 },
      { t: 10 * LIQ_WINDOW_MS, side: 'long', usd: 99 },
    ],
    5 * LIQ_WINDOW_MS
  );
  assert.deepEqual(s, [1, 3, 10]);
});

await test('readSide: a sum above every recorded one is extreme, ranked', () => {
  const ev = history();
  ev.push({ t: NOW - 30_000, side: 'short', usd: 500_000 });
  const h = historySums(ev, NOW - 15 * MIN);
  assert.ok(h.length >= MIN_RANKED);
  const r = readSide(ev, 'short', NOW, h, 1e7);
  assert.equal(r.by, 'rank');
  assert.equal(r.level, 'extreme');
  assert.equal(r.burst.fuel, 'burning');
});

await test('readSide: too little history ranks by the share of volume', () => {
  const ev = [{ t: NOW - 10_000, side: 'long', usd: 40_000 }];
  const r = readSide(ev, 'long', NOW, [], 1_000_000);
  assert.equal(r.by, 'volume');
  assert.equal(r.level, 'large');
  assert.ok(Math.abs(r.share - 0.04) < 1e-12);
});

await test('readSide: a burst seven minutes ago, little since: faded', () => {
  const ev = history();
  ev.push({ t: NOW - 7 * MIN, side: 'short', usd: 800_000 });
  ev.push({ t: NOW - 6.5 * MIN, side: 'short', usd: 300_000 });
  ev.push({ t: NOW - 30_000, side: 'short', usd: 20_000 });
  const r = readLiquidations(ev, NOW, 1e7);
  assert.equal(r.short.burst.fuel, 'faded');
  assert.equal(r.verdict, 'short_faded');
  assert.equal(r.short.burst.peakUsd, 800_000);
});

await test('readSide: a burst two minutes ago, half its pace now: cooling, not yet faded', () => {
  const ev = history();
  ev.push({ t: NOW - 2.5 * MIN, side: 'long', usd: 800_000 });
  ev.push({ t: NOW - 1.5 * MIN, side: 'long', usd: 300_000 });
  ev.push({ t: NOW - 30_000, side: 'long', usd: 100_000 });
  const r = readLiquidations(ev, NOW, 1e7);
  assert.equal(r.long.burst.fuel, 'cooling');
  assert.equal(r.verdict, 'long_cooling');
});

await test('readLiquidations: nothing unusual is quiet', () => {
  const ev = history();
  ev.push({ t: NOW - 60_000, side: 'long', usd: 10_000 });
  const r = readLiquidations(ev, NOW, 1e7);
  assert.equal(r.long.burst, null);
  assert.equal(r.verdict, 'quiet');
});

console.log('');
console.log(`${passed}/${passed + failed} passed`);
if (failed) process.exit(1);
