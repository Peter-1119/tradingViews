// The card's proxy to the hub (renderer/datafeed/remote.js): a bar of the
// interval or symbol a card just switched away from must not reach it.
import assert from 'node:assert/strict';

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

// A stand-in for the preload bridge: keeps the listeners so the test can play the hub.
const listeners = {};
const noop = () => {};
globalThis.window = {
  stockcard: {
    datafeed: new Proxy(
      { subscribe: noop, unsubscribe: noop, call: async () => ({ ok: true, data: null }) },
      {
        get(target, prop) {
          if (prop in target) return target[prop];
          return (cb) => {
            listeners[prop] = cb;
          };
        },
      }
    ),
  },
};
const { RemoteProvider } = await import('../renderer/datafeed/remote.js');

const feed = new RemoteProvider('perp');
const got = [];
const bar = (time) => ({ time, open: 1, high: 1, low: 1, close: 1 });
const send = (payload) => listeners.onBar({ subId: 'card1', market: 'perp', ...payload });

t('a bar of the subscribed interval arrives', () => {
  feed.subscribe('card1', 'ETHUSDT', '1h', { onBar: (b) => got.push(b.time) });
  send({ symbol: 'ETHUSDT', interval: '1h', bar: bar(3600) });
  assert.deepEqual(got, [3600]);
});
t('after switching 1h -> 4h, a 1h bar still in flight is dropped', () => {
  got.length = 0;
  feed.subscribe('card1', 'ETHUSDT', '4h', { onBar: (b) => got.push(b.time) });
  send({ symbol: 'ETHUSDT', interval: '1h', bar: bar(7200) });
  send({ symbol: 'ETHUSDT', interval: '4h', bar: bar(0) });
  assert.deepEqual(got, [0]);
});
t('after switching symbol, the old symbol is dropped', () => {
  got.length = 0;
  feed.subscribe('card1', 'btcusdt', '4h', { onBar: (b) => got.push(b.time) });
  send({ symbol: 'ETHUSDT', interval: '4h', bar: bar(0) });
  send({ symbol: 'BTCUSDT', interval: '4h', bar: bar(14400) });
  assert.deepEqual(got, [14400]);
});
t('the other market is ignored, as before', () => {
  got.length = 0;
  listeners.onBar({ subId: 'card1', market: 'spot', symbol: 'BTCUSDT', interval: '4h', bar: bar(1) });
  assert.deepEqual(got, []);
});

console.log(`\nremote-feed: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
