// The drawings file (main/drawing-file.js) and box-select geometry (renderer/box-select.js).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { segmentTouchesBox } from '../renderer/box-select.js';

const require = createRequire(import.meta.url);
const df = require('../main/drawing-file.js');

let pass = 0,
  fail = 0;
const t = (name, fn) => {
  try {
    fn();
    console.log('  ok   ' + name);
    pass++;
  } catch (e) {
    console.log('  FAIL ' + name + '\n       ' + e.message);
    fail++;
  }
};

const A = { time: 1765300000, price: 1400 };
const B = { time: 1765303600, price: 1500 };
const stored = {
  ETHUSDT: {
    levels: [{ id: 'l1', price: 1456.2, color: '#22c55e' }],
    trendlines: [{ id: 't1', a: A, b: B, color: '#ef4444' }],
    rects: [],
    fibs: [{ id: 'f1', a: A, b: B }],
    vranges: [{ id: 'v1', from: 1765300000, to: null }],
  },
  BTCUSDT: { levels: [], trendlines: [], rects: [], fibs: [], vranges: [] },
};

t('export leaves out ids, empty kinds and empty symbols', () => {
  const file = df.buildDrawingFile(stored, 'all', new Date('2026-12-10T00:00:00Z'));
  assert.equal(file.app, 'TapeCard');
  assert.equal(file.version, 1);
  assert.equal(file.scope, 'all');
  assert.deepEqual(Object.keys(file.symbols), ['ETHUSDT']);
  assert.deepEqual(file.symbols.ETHUSDT.levels, [{ price: 1456.2, color: '#22c55e' }]);
  assert.equal('rects' in file.symbols.ETHUSDT, false);
  assert.equal(JSON.stringify(file).includes('"id"'), false);
});

t('a file round-trips through parse', () => {
  const text = JSON.stringify(df.buildDrawingFile(stored, 'symbol'));
  const parsed = df.parseDrawingFile(text);
  assert.equal(parsed.scope, 'symbol');
  assert.deepEqual(parsed.symbols.ETHUSDT.trendlines, [{ a: A, b: B, color: '#ef4444' }]);
  assert.deepEqual(parsed.symbols.ETHUSDT.vranges, [{ from: 1765300000, to: null }]);
  assert.equal(df.countDrawings(parsed.symbols.ETHUSDT), 4);
});

t('a BOM, lower-case symbols, milliseconds and ISO times are accepted', () => {
  const text = '﻿' + JSON.stringify({
    symbols: {
      ethusdt: {
        rects: [{ a: { time: 1765300000000, price: 1 }, b: { time: '2025-12-09T18:13:20Z', price: 2 } }],
        vranges: [{ from: '1765300000', to: 1765303600000 }],
      },
    },
  });
  const parsed = df.parseDrawingFile(text);
  assert.deepEqual(parsed.symbols.ETHUSDT.rects[0].a, { time: 1765300000, price: 1 });
  assert.equal(parsed.symbols.ETHUSDT.rects[0].b.time, Date.parse('2025-12-09T18:13:20Z') / 1000);
  assert.deepEqual(parsed.symbols.ETHUSDT.vranges[0], { from: 1765300000, to: 1765303600 });
});

t('what is not a drawings file is refused with a reason', () => {
  assert.throws(() => df.parseDrawingFile('{oops'), (e) => e.code === 'not-json');
  assert.throws(() => df.parseDrawingFile('[1,2]'), (e) => e.code === 'not-drawings');
  assert.throws(() => df.parseDrawingFile('{"symbols":[]}'), (e) => e.code === 'not-drawings');
  assert.throws(() => df.parseDrawingFile('{"version":2,"symbols":{}}'), (e) => e.code === 'newer-version');
});

t('bad symbol names are skipped, an empty symbol is kept (it means "none now")', () => {
  const parsed = df.parseDrawingFile(JSON.stringify({ symbols: { 'BTC/USDT': { levels: [{ price: 1 }] }, SOLUSDT: {} } }));
  assert.deepEqual(Object.keys(parsed.symbols), ['SOLUSDT']);
});

t('merging skips drawings already there, whatever their colour', () => {
  const existing = [{ id: 'x', a: A, b: B, color: '#ffffff' }];
  const res = df.mergeList('trendlines', existing, [{ a: A, b: B, color: '#ef4444' }, { a: A, b: { ...B, price: 1600 } }]);
  assert.equal(res.added, 1);
  assert.equal(res.list.length, 2);
  assert.equal(res.list[1].id, undefined);
});

t('the same file twice adds nothing the second time', () => {
  const incoming = [{ price: 1 }, { price: 2 }, { price: 2 }];
  const first = df.mergeList('levels', [], incoming);
  assert.equal(first.added, 2);
  assert.equal(df.mergeList('levels', first.list, incoming).added, 0);
});

t('undo keeps ids; an import does not', () => {
  const back = df.mergeList('levels', [], [{ id: 'keep', price: 5 }], { keepIds: true });
  assert.equal(back.list[0].id, 'keep');
  const imported = df.mergeList('levels', [], [{ id: 'keep', price: 5 }]);
  assert.equal(imported.list[0].id, undefined);
  // A kept id already in use is dropped, not duplicated.
  const clash = df.mergeList('levels', [{ id: 'keep', price: 6 }], [{ id: 'keep', price: 5 }], { keepIds: true });
  assert.equal(clash.list[1].id, undefined);
});

const area = { t0: 100, t1: 200, p0: 10, p1: 20 };
t('box: a segment inside, crossing, or with one end in it is touched', () => {
  assert.equal(segmentTouchesBox({ time: 120, price: 12 }, { time: 180, price: 18 }, area), true);
  assert.equal(segmentTouchesBox({ time: 50, price: 15 }, { time: 250, price: 15 }, area), true);
  assert.equal(segmentTouchesBox({ time: 150, price: 15 }, { time: 400, price: 90 }, area), true);
  // Diagonal through the box with both ends outside it.
  assert.equal(segmentTouchesBox({ time: 50, price: 5 }, { time: 250, price: 25 }, area), true);
});
t('box: a segment that passes beside it is not', () => {
  assert.equal(segmentTouchesBox({ time: 50, price: 5 }, { time: 90, price: 25 }, area), false);
  assert.equal(segmentTouchesBox({ time: 100, price: 30 }, { time: 200, price: 40 }, area), false);
  // Crosses the box's time span and its price span, but not at the same time.
  assert.equal(segmentTouchesBox({ time: 50, price: 30 }, { time: 250, price: 21 }, area), false);
});
t('box: vertical and horizontal segments', () => {
  assert.equal(segmentTouchesBox({ time: 150, price: 0 }, { time: 150, price: 100 }, area), true);
  assert.equal(segmentTouchesBox({ time: 300, price: 0 }, { time: 300, price: 100 }, area), false);
  assert.equal(segmentTouchesBox({ time: 0, price: 15 }, { time: 99, price: 15 }, area), false);
});

console.log(`\ndrawing-file: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
