// Each way an exchange request can fail comes back as its own kind, with a message naming the exchange and path.
import assert from 'node:assert/strict';
import { fetchJson, unwrap } from '../renderer/datafeed/fetch-json.js';

let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); console.log('  ok   ' + name); pass++; } catch (e) { console.log('  FAIL ' + name + '\n       ' + e.message); fail++; } };

const realFetch = globalThis.fetch;
const reply = (status, body) => async () => new Response(body, { status });
const kindOf = async (fake, opts = {}) => {
  globalThis.fetch = fake;
  try {
    await fetchJson('https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&signature=abc', { venue: 'Binance', ...opts });
    return null;
  } catch (err) {
    return err;
  } finally {
    globalThis.fetch = realFetch;
  }
};

await t('no answer in time is a timeout, saying how long and where', async () => {
  const never = (_url, { signal }) => new Promise((_res, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  const err = await kindOf(never, { timeoutMs: 50 });
  assert.equal(err.kind, 'timeout');
  assert.match(err.message, /Binance/);
  assert.match(err.message, /\/fapi\/v1\/klines/);
  assert.doesNotMatch(err.message, /signal is aborted/);
});

await t('no connection is network', async () => {
  const err = await kindOf(async () => { throw new TypeError('Failed to fetch'); });
  assert.equal(err.kind, 'network');
  assert.match(err.message, /Failed to fetch/);
});

await t('429, 418, 5xx and other 4xx each have their kind', async () => {
  assert.equal((await kindOf(reply(429, ''))).kind, 'rate-limit');
  assert.equal((await kindOf(reply(418, ''))).kind, 'banned');
  assert.equal((await kindOf(reply(503, ''))).kind, 'server');
  const bad = await kindOf(reply(400, '{"code":-1121,"msg":"Invalid symbol."}'));
  assert.equal(bad.kind, 'http');
  assert.equal(bad.status, 400);
  assert.match(bad.message, /Invalid symbol/);
});

await t('an answer that is not JSON is bad-response', async () => {
  assert.equal((await kindOf(reply(200, '<html>'))).kind, 'bad-response');
});

await t('the query string (a signature, say) is never in the message', async () => {
  const err = await kindOf(reply(400, 'nope'));
  assert.doesNotMatch(err.message, /signature|symbol=/);
});

await t('success is the parsed body', async () => {
  globalThis.fetch = reply(200, '[1,2]');
  try {
    assert.deepEqual(await fetchJson('https://x/y', { venue: 'X' }), [1, 2]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

await t('unwrap: data back, or an Error with its kind', async () => {
  assert.deepEqual(unwrap({ ok: true, data: [1] }), [1]);
  assert.throws(() => unwrap({ ok: false, error: 'slow', kind: 'timeout' }), (e) => e.kind === 'timeout' && e.message === 'slow');
  assert.throws(() => unwrap(null), (e) => e.kind === 'unknown');
});

console.log(`${pass}/${pass + fail} passed`);
if (fail) process.exit(1);
