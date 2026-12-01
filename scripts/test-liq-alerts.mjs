/**
 * Liquidation-pool alerts: pools remembered from the map, breaks grouped into
 * episodes, "far" in hourly ATRs, the largest pool, the hourly cap.
 * Run: node scripts/test-liq-alerts.mjs
 */
import assert from 'node:assert/strict';
import { LiqAlertTracker, atr, LIQ_ALERT } from '../renderer/liq-alerts.js';

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL ${name}\n       ${err.message}`);
  }
}

const MIN = 60 * 1000;
/** Short pools above 100 at these prices, the last the largest. */
const ladder = (prices, below = []) => ({
  above: prices.map((p, i) => ({ price: p, usd: 10 + i, share: (10 + i) / (9 + prices.length) })),
  below: below.map((p) => ({ price: p, usd: 10, share: 1 })),
});

test('atr averages the true range', () => {
  const bars = [
    { high: 10, low: 9, close: 9.5 },
    { high: 10, low: 9, close: 9.8 },
    { high: 11, low: 10, close: 10.5 }, // gap up: high - prev close = 1.2
  ];
  assert.ok(Math.abs(atr(bars, 14) - 1.1) < 1e-9);
  assert.ok(Number.isNaN(atr([], 14)));
});

test('a first break is notified at once, the rest summed when quiet', () => {
  const tr = new LiqAlertTracker();
  tr.updateLevels(ladder([101, 101.5, 102, 110]), 100, 0);
  let out = tr.onPrice(101.1, 1000);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'start');
  assert.equal(out[0].count, 1);
  assert.equal(out[0].from, 101);
  assert.equal(tr.onPrice(101.6, 20_000).length, 0);
  assert.equal(tr.onPrice(102.1, 40_000).length, 0);
  assert.equal(tr.tick(40_000 + LIQ_ALERT.QUIET_MS - 1).length, 0);
  out = tr.tick(40_000 + LIQ_ALERT.QUIET_MS);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'summary');
  assert.equal(out[0].count, 3);
  assert.equal(out[0].from, 101);
  assert.equal(out[0].to, 102);
  assert.equal(tr.episode, null);
});

test('one break alone sends no summary', () => {
  const tr = new LiqAlertTracker();
  tr.updateLevels(ladder([101, 110]), 100, 0);
  assert.equal(tr.onPrice(101, 0).length, 1);
  assert.equal(tr.tick(LIQ_ALERT.QUIET_MS + 1).length, 0);
});

test('a jump through several pools is one notification', () => {
  const tr = new LiqAlertTracker();
  tr.updateLevels(ladder([101, 101.5, 102, 110]), 100, 0);
  const out = tr.onPrice(102.5, 0);
  assert.equal(out.length, 1);
  assert.equal(out[0].count, 3);
  assert.equal(out[0].to, 102);
});

test('another hourly ATR past the last notice is notified at once', () => {
  const tr = new LiqAlertTracker();
  tr.setAtr(1);
  tr.updateLevels(ladder([101, 101.5, 102.2, 110]), 100, 0);
  tr.onPrice(101, 0);
  assert.equal(tr.onPrice(101.5, 1000).length, 0); // half an ATR
  const out = tr.onPrice(102.2, 2000); // 1.2 ATR past the notice at 101
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'far');
  assert.equal(out[0].count, 2);
});

test("the side's largest pool is notified at once", () => {
  const tr = new LiqAlertTracker();
  tr.updateLevels(ladder([101, 101.3, 101.6]), 100, 0);
  tr.onPrice(101, 0);
  assert.equal(tr.onPrice(101.3, 1000).length, 0);
  const out = tr.onPrice(101.6, 2000);
  assert.equal(out[0].kind, 'top');
  assert.equal(out[0].top, true);
});

test('a break on the other side ends the episode and starts one', () => {
  const tr = new LiqAlertTracker();
  tr.updateLevels(ladder([101, 101.5, 110], [98]), 100, 0);
  tr.onPrice(101, 0);
  tr.onPrice(101.5, 1000);
  const out = tr.onPrice(97.9, 2000);
  assert.deepEqual(
    out.map((n) => [n.kind, n.side]),
    [
      ['summary', 'short'],
      ['start', 'long'],
    ]
  );
});

test('an episode ends after its longest run even while breaking', () => {
  const tr = new LiqAlertTracker();
  const prices = [101, 101.5, 102, 102.5, 103, 103.5, 104, 110];
  tr.updateLevels(ladder(prices), 100, 0);
  for (let k = 0; k < 6; k++) tr.onPrice(prices[k], k * 5 * MIN);
  const out = tr.onPrice(104, LIQ_ALERT.MAX_MS);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'summary');
  assert.equal(out[0].count, 7);
  assert.equal(tr.episode, null);
});

test('back through the side just notified, not an ATR further, starts quietly', () => {
  const tr = new LiqAlertTracker();
  tr.setAtr(1);
  tr.updateLevels(ladder([101, 101.5, 103, 110]), 100, 0);
  assert.equal(tr.onPrice(101, 0)[0].kind, 'start');
  assert.equal(tr.tick(LIQ_ALERT.QUIET_MS).length, 0); // one break: no summary
  assert.equal(tr.onPrice(101.5, LIQ_ALERT.QUIET_MS + MIN).length, 0); // half an ATR on
  const out = tr.onPrice(103, LIQ_ALERT.QUIET_MS + 2 * MIN); // two ATRs past the last notice
  assert.equal(out[0].kind, 'far');
});

test('pools closer than half an hourly ATR are one, the larger kept', () => {
  const tr = new LiqAlertTracker();
  tr.setAtr(2);
  tr.updateLevels({ above: [{ price: 101, usd: 6, share: 0.6 }, { price: 101.8, usd: 10, share: 1 }, { price: 104, usd: 8, share: 0.8 }], below: [] }, 100, 0);
  assert.deepEqual(
    tr.pools.map((p) => p.price),
    [101.8, 104]
  );
});

test('pools named on the wrong side, or small, are not watched', () => {
  const tr = new LiqAlertTracker();
  tr.updateLevels(
    {
      above: [
        { price: 99, usd: 50, share: 1 }, // below the price: already passed
        { price: 103, usd: 5, share: 0.1 }, // too small
        { price: 104, usd: 50, share: 1 },
      ],
      below: [],
    },
    100,
    0
  );
  assert.deepEqual(
    tr.pools.map((p) => p.price),
    [104]
  );
});

test('pools closer than SAME are one pool', () => {
  const tr = new LiqAlertTracker();
  tr.updateLevels(ladder([101, 101.1, 110]), 100, 0);
  assert.equal(tr.pools.length, 2);
});

test('a pool named again is one pool, and an unnamed one is forgotten', () => {
  const tr = new LiqAlertTracker();
  tr.updateLevels(ladder([101, 110]), 100, 0);
  tr.updateLevels(ladder([101.1, 110]), 100, 5 * MIN);
  assert.equal(tr.pools.length, 2);
  tr.updateLevels({ above: [{ price: 120, usd: 10, share: 1 }], below: [] }, 100, 5 * MIN + LIQ_ALERT.FORGET_MS + 1);
  assert.deepEqual(
    tr.pools.map((p) => p.price),
    [120]
  );
});

test('no more than the hourly cap; what is held waits for the next', () => {
  const tr = new LiqAlertTracker({ HOUR_CAP: 2 });
  tr.updateLevels(ladder([101, 101.5, 102, 102.5, 120]), 100, 0);
  assert.equal(tr.onPrice(101, 0).length, 1);
  tr.onPrice(101.5, 1000);
  assert.equal(tr.tick(1000 + LIQ_ALERT.QUIET_MS).length, 1); // the summary: two sent
  assert.equal(tr.onPrice(102, 10 * MIN).length, 0); // capped
  assert.equal(tr.onPrice(102.5, 11 * MIN).length, 0); // held into the open episode
  const out = tr.tick(61 * MIN);
  assert.equal(out.length, 1);
  assert.equal(out[0].count, 2);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
