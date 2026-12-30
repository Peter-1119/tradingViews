// The log must never hold a credential: what redact() takes out, and what it leaves.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { redact } = require('../main/logger.js');

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); console.log('  ok   ' + name); pass++; } catch (e) { console.log('  FAIL ' + name + '\n       ' + e.message); fail++; } };

const KEY = 'vmPUZE6mv9SD5VNHk4HlWFsOr6aKE2zvsw0MuIgwCIPy6utIco14y7Ju91duEh8A';
const SECRET = 'NhqPtmdSJYdKjVHjA7PZj4Mge3R5YNiP1e3UZjInClVN65XAbvqqM6A7H5fATj0j';

t('a signed query loses everything after the "?"', () => {
  const out = redact(`GET https://fapi.binance.com/fapi/v3/positionRisk?symbol=BTCUSDT&timestamp=1&signature=c8db56825ae71d6d79447849e617115f4a920fa2acdcab2b053c4b2838bd6b71 failed`);
  assert.ok(!out.includes('c8db5682'), out);
  assert.ok(!out.includes('symbol=BTCUSDT'), out);
  assert.ok(out.includes('/fapi/v3/positionRisk'), out);
});

t('an API-key header, in any spelling', () => {
  for (const s of [`X-MBX-APIKEY: ${KEY}`, `{"X-MBX-APIKEY":"${KEY}"}`, `x-mbx-apikey=${KEY}`]) {
    assert.ok(!redact(s).includes(KEY.slice(0, 12)), redact(s));
  }
});

t('key = value pairs named like a credential', () => {
  for (const s of [`apiKey=${KEY.slice(0, 20)}`, `secret: "short-secret"`, `{"privateKey":"abc"}`, `password=hunter2`, `api_key: xyz`]) {
    const out = redact(s);
    assert.ok(out.includes('[redacted]'), out);
    assert.ok(!/short-secret|abc"|hunter2|xyz/.test(out), out);
  }
});

t('a bare 64-character key or secret anywhere in a message', () => {
  const out = redact(`stored key ${KEY} and ${SECRET} done`);
  assert.ok(!out.includes(KEY) && !out.includes(SECRET), out);
  assert.match(out, /stored key \[redacted\] and \[redacted\] done/);
});

t('a PEM private key, whole', () => {
  const pem = '-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIGx1c2VyLWtleS1ub3QtcmVhbA==\n-----END PRIVATE KEY-----';
  const out = redact(`loaded ${pem} ok`);
  assert.equal(out, 'loaded [redacted key] ok');
});

t('ordinary messages, paths and stacks are left alone', () => {
  const msg = 'refresh HYPEUSDT failed: no connection to Binance (UND_ERR_CONNECT_TIMEOUT) /fapi/v1/openOrders';
  assert.equal(redact(msg), msg);
  const stack = 'TypeError: x is undefined\n    at loadOI (app://renderer/cardview.js:2510:7)\n    at D:\\Projects\\tradingViews\\main\\trading\\service.js:474:5';
  assert.equal(redact(stack), stack);
  const feed = 'getOpenInterestHist: Binance request timed out (no answer in 15 s): /futures/data/openInterestHist';
  assert.equal(redact(feed), feed);
});

console.log(`${pass}/${pass + fail} passed`);
if (fail) process.exit(1);
