// Fib ratios chosen per card (renderer/fib-primitive.js) and their store check (main/store.js).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FIB_CHOICES, FIB_DEFAULT, fibRatios, fibLabel } from '../renderer/fib-primitive.js';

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

t('the default is the old fixed set', () => {
  assert.deepEqual(fibRatios(undefined), [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]);
  assert.deepEqual(fibRatios(FIB_DEFAULT), [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]);
});
t('0 and 1 are always drawn, even with nothing chosen', () => {
  assert.deepEqual(fibRatios([]), [0, 1]);
});
t('extensions both ways sort into place', () => {
  assert.deepEqual(fibRatios(['1.618', '-0.272', '0.5', '-1']), [-1, -0.272, 0, 0.5, 1, 1.618]);
});
t('unknown and repeated ratios are dropped', () => {
  assert.deepEqual(fibRatios(['0.5', '0.5', '0.333', 'x']), [0, 0.5, 1]);
});
t('labels', () => {
  assert.equal(fibLabel(0.618), '61.8%');
  assert.equal(fibLabel(1), '100%');
  assert.equal(fibLabel(-0.272), '−27.2%');
  assert.equal(fibLabel(2.618), '261.8%');
});
t('the store accepts exactly the ratios the menu offers', () => {
  const src = readFileSync(new URL('../main/store.js', import.meta.url), 'utf8');
  const list = (name) => {
    const from = src.indexOf('[', src.indexOf(`const ${name} = `));
    const text = src.slice(from, src.indexOf(']', from) + 1);
    return JSON.parse(text.replace(/'/g, '"').replace(/,\s*\]/, ']'));
  };
  assert.deepEqual(list('FIB_LEVELS'), [...FIB_CHOICES.retrace, ...FIB_CHOICES.beyondEnd, ...FIB_CHOICES.beyondStart]);
  assert.deepEqual(list('FIB_LEVELS_DEFAULT'), FIB_DEFAULT);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
