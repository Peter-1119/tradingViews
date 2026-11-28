/**
 * The condition checklist (renderer/checklist.js): each read on small,
 * hand-made tapes, and the counts.
 */
import assert from 'node:assert/strict';
import {
  RULES,
  readLiq,
  readFlow,
  readSpot,
  readCoinbase,
  readCrowd,
  readTop,
  readFlush,
  readFunding,
  readSession,
  readTrend,
  evaluate,
  HORIZONS,
  HORIZON_ORDER,
  CONDITIONS,
} from '../renderer/checklist.js';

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

console.log('checklist');

const T0 = 1_800_000_000;
/** n flat 5m bars at 100 with volume 10, half bought; OI 1000 throughout. */
function tape(n = 300) {
  const bars = [];
  const oi = new Map();
  for (let i = 0; i < n; i++) {
    const time = T0 + i * 300;
    bars.push({ time, open: 100, high: 100.1, low: 99.9, close: 100, volume: 10, buyVolume: 5 });
    oi.set(time, 1000);
  }
  oi.set(T0 + n * 300, 1000);
  return { bars, oi };
}
const nowOf = (bars) => (bars[bars.length - 1].time + 300) * 1000;

await test('liq: a short pool reached without acceleration, price back below: bearish', () => {
  const { bars, oi } = tape();
  const level = { side: 'short', price: 101, t: (bars[290].time - 1) * 1000 };
  bars[295] = { ...bars[295], high: 101.05, close: 100.2 };
  const r = readLiq({ levels: [level], bars, oi, price: 100.2, now: nowOf(bars) });
  assert.equal(r.state, 'bear');
  assert.equal(r.key, 'liqStall');
});

await test('liq: the same touch with a volume burst: bullish, the fuel is there', () => {
  const { bars, oi } = tape();
  const level = { side: 'short', price: 101, t: (bars[290].time - 1) * 1000 };
  bars[295] = { ...bars[295], high: 101.05, close: 100.2, volume: 10 * (RULES.liqVolMult + 1) };
  const r = readLiq({ levels: [level], bars, oi, price: 100.2, now: nowOf(bars) });
  assert.equal(r.state, 'bull');
  assert.equal(r.key, 'liqAccel');
});

await test('liq: a long pool reached, OI falling hard: bearish; not reached: neutral; no map: n/a', () => {
  const { bars, oi } = tape();
  const level = { side: 'long', price: 99, t: (bars[290].time - 1) * 1000 };
  bars[296] = { ...bars[296], low: 98.95, close: 99.6 };
  oi.set(bars[296].time + 600, 990); // -1% over the touch and the next bar
  const r = readLiq({ levels: [level], bars, oi, price: 99.6, now: nowOf(bars) });
  assert.equal(r.state, 'bear');
  const far = readLiq({
    levels: [{ side: 'long', price: 90, t: level.t }],
    bars: tape().bars,
    oi,
    price: 100,
    now: nowOf(bars),
  });
  assert.equal(far.key, 'liqNone');
  assert.equal(readLiq({ levels: [], bars, oi, price: 100, now: nowOf(bars) }).state, 'na');
});

await test('liq: a pool named before the memory window is forgotten', () => {
  const { bars, oi } = tape();
  const level = { side: 'short', price: 101, t: nowOf(bars) - RULES.liqMemoryMs - 1 };
  bars[295] = { ...bars[295], high: 101.05 };
  assert.equal(readLiq({ levels: [level], bars, oi, price: 100, now: nowOf(bars) }).key, 'liqNone');
});

await test('flow: OI rising on taker buying is new longs; on selling, new shorts', () => {
  const { bars, oi } = tape();
  for (let i = 294; i < 300; i++) {
    bars[i] = { ...bars[i], buyVolume: 8 };
    oi.set(bars[i].time + 300, 1000 + (i - 293) * 10);
  }
  assert.equal(readFlow({ bars, oi }).state, 'bull');
  for (let i = 294; i < 300; i++) bars[i] = { ...bars[i], buyVolume: 2 };
  assert.equal(readFlow({ bars, oi }).state, 'bear');
});

await test('flow: covering leads is neutral, and no OI is n/a', () => {
  const { bars, oi } = tape();
  for (let i = 294; i < 300; i++) {
    bars[i] = { ...bars[i], buyVolume: 8 };
    oi.set(bars[i].time + 300, 1000 - (i - 293) * 10);
  }
  const r = readFlow({ bars, oi });
  assert.equal(r.key, 'flow_shortCover');
  assert.equal(r.state, 'neutral');
  assert.equal(readFlow({ bars, oi: new Map() }).state, 'na');
});

await test('spot: a rise bought only on the perpetual is bearish; spot buying is bullish', () => {
  const { bars } = tape(20);
  for (let i = 8; i < 20; i++) bars[i] = { ...bars[i], buyVolume: 8, close: 100 + i * 0.05 };
  const flatSpot = tape(20).bars;
  assert.equal(readSpot({ bars, spot: flatSpot }).key, 'spotNotFollowing');
  const buyingSpot = flatSpot.map((b) => ({ ...b, buyVolume: 7 }));
  assert.equal(readSpot({ bars, spot: buyingSpot }).state, 'bull');
  const sellingSpot = flatSpot.map((b) => ({ ...b, buyVolume: 3 }));
  assert.equal(readSpot({ bars, spot: sellingSpot }).state, 'bear');
  assert.equal(readSpot({ bars, spot: null }).state, 'na');
});

await test('coinbase: above, between and below the thresholds', () => {
  assert.equal(readCoinbase({ premium: [0.05, 0.04, 0.06] }).state, 'bull');
  assert.equal(readCoinbase({ premium: [0.0, 0.01, -0.01] }).state, 'neutral');
  assert.equal(readCoinbase({ premium: [-0.03, -0.04] }).state, 'bear');
  assert.equal(readCoinbase({ premium: [] }).state, 'na');
});

await test('crowd: the most crowded tenth of 30 days is bearish, the least bullish', () => {
  const crowd = Array.from({ length: 720 }, (_, i) => 1 + i / 720); // ratios 1.0 .. 2.0
  assert.equal(readCrowd({ crowd, crowdNow: 2.5 }).state, 'bear');
  assert.equal(readCrowd({ crowd, crowdNow: 0.9 }).state, 'bull');
  assert.equal(readCrowd({ crowd, crowdNow: 1.5 }).state, 'neutral');
  assert.equal(readCrowd({ crowd: crowd.slice(0, 10), crowdNow: 1.5 }).state, 'na');
});

await test('top: long share up or down over four hours', () => {
  const at = (h, top) => ({ time: T0 * 1000 + h * 3600 * 1000, top });
  // 1.5 -> 60%, 1.8 -> 64.3%: +4.3 points.
  assert.equal(readTop({ top: [at(0, 1.5), at(4, 1.8)] }).state, 'bull');
  assert.equal(readTop({ top: [at(0, 1.8), at(4, 1.5)] }).state, 'bear');
  assert.equal(readTop({ top: [at(0, 1.5), at(4, 1.51)] }).state, 'neutral');
});

await test('flush: a burst with OI falling, on a down bar bullish, on an up bar bearish', () => {
  const { bars, oi } = tape();
  const i = 298;
  bars[i] = { ...bars[i], open: 100, close: 99, volume: 40 };
  oi.set(bars[i].time + 300, 990);
  oi.set(bars[i + 1].time, 990);
  oi.set(bars[i + 1].time + 300, 990);
  assert.equal(readFlush({ bars, oi }).state, 'bull');
  bars[i] = { ...bars[i], open: 99, close: 100 };
  assert.equal(readFlush({ bars, oi }).state, 'bear');
  assert.equal(readFlush(tape()).key, 'flushNone');
});

await test('funding: scaled to 8 hours, negative bullish, hot bearish', () => {
  assert.equal(readFunding({ funding: { fundingRate: -0.0001, intervalHours: 8 } }).state, 'bull');
  assert.equal(readFunding({ funding: { fundingRate: 0.0001, intervalHours: 8 } }).state, 'neutral');
  // 0.01% every hour is 0.08% per 8 hours.
  assert.equal(readFunding({ funding: { fundingRate: 0.0001, intervalHours: 1 } }).state, 'bear');
  assert.equal(readFunding({ funding: null }).state, 'na');
});

await test('session: Thursday UTC bearish; the US open warns on weekdays only', () => {
  // 2026-11-26 is a Thursday; 10:00 UTC is 18:00 in Taipei.
  assert.equal(readSession({ now: Date.UTC(2026, 10, 26, 10) }).state, 'bear');
  // Friday 14:00 UTC is 22:00 Taipei: the US open.
  const fri = readSession({ now: Date.UTC(2026, 10, 27, 14) });
  assert.equal(fri.key, 'usOpen');
  assert.ok(fri.warn);
  // Saturday 14:00 UTC: no open.
  const sat = readSession({ now: Date.UTC(2026, 10, 28, 14) });
  assert.equal(sat.key, 'weekend');
  assert.ok(!sat.warn);
});

await test('trend: above both averages, below both, mixed', () => {
  const closes = (n, c) => Array.from({ length: n }, () => ({ close: c }));
  assert.equal(readTrend({ price: 110, h1: closes(20, 100), h4: closes(20, 100) }).state, 'bull');
  assert.equal(readTrend({ price: 90, h1: closes(20, 100), h4: closes(20, 100) }).state, 'bear');
  assert.equal(readTrend({ price: 100, h1: closes(20, 95), h4: closes(20, 105) }).state, 'neutral');
  assert.equal(readTrend({ price: 100, h1: closes(5, 95), h4: closes(20, 105) }).state, 'na');
});

await test('evaluate: every condition gets a row, n/a is not counted, a throw is n/a', () => {
  const { bars, oi } = tape();
  const r = evaluate({ now: Date.UTC(2026, 10, 28, 3), price: 100, bars, oi });
  assert.equal(r.rows.length, 10);
  const counted = r.counts.bull + r.counts.neutral + r.counts.bear;
  assert.equal(counted, r.rows.filter((x) => x.state !== 'na').length);
  const broken = evaluate({ now: Date.UTC(2026, 10, 28, 3), price: 100, bars: null, oi });
  assert.ok(broken.rows.every((x) => ['na', 'neutral', 'bull', 'bear'].includes(x.state)));
});

await test('evaluate: each horizon is counted on its own, and the horizons add up to the total', () => {
  for (const [id] of CONDITIONS) assert.ok(HORIZON_ORDER.includes(HORIZONS[id]), id);
  const { bars, oi } = tape();
  const r = evaluate({ now: Date.UTC(2026, 10, 26, 3), price: 100, bars, oi });
  assert.ok(r.rows.every((x) => x.horizon === HORIZONS[x.id]));
  for (const state of ['bull', 'neutral', 'bear']) {
    const sum = HORIZON_ORDER.reduce((s, h) => s + r.groups[h][state], 0);
    assert.equal(sum, r.counts[state], state);
  }
  // A Thursday is a mid-horizon bear, and leaves the short count alone.
  const thu = r.rows.find((x) => x.id === 'session');
  assert.equal(thu.state, 'bear');
  assert.ok(r.groups.mid.bear >= 1);
  const short = r.rows.filter((x) => x.horizon === 'short' && x.state === 'bear').length;
  assert.equal(r.groups.short.bear, short);
});

console.log('');
console.log(`${passed}/${passed + failed} passed`);
if (failed) process.exit(1);
