/**
 * Five-minute bars and open interest from Bybit and OKX, for the estimated
 * liquidation map's "all venues" model (liquidation-map.js,
 * buildCombinedMap). Runs in the hub, like every other network call.
 *
 * Everything comes back on the Binance symbol's scale, the way recorded
 * liquidations do: OKX lists PEPE-USDT-SWAP where Binance has 1000PEPEUSDT,
 * so its prices are multiplied and its sizes divided by the 1000. Sizes are
 * in coins on both venues (Bybit's linear open interest is in the base coin,
 * OKX's oiCcy too), so they add to Binance's.
 *
 *   bars  [{time (s), open, high, low, close, volume, quoteVolume, closed}]
 *   oi    [{time (ms), value}], the open interest at that instant
 *
 * Neither venue sends a taker split with its bars; the map borrows Binance's
 * for the same five minutes.
 *
 * How far back: Bybit keeps 5-minute open interest for weeks; OKX's public
 * history stops at about five days, so its last two days of a week are
 * simply absent. Either venue failing leaves it out rather than failing the
 * map: Binance alone is still a map.
 *
 * Paging, measured: Bybit's klines take 1,000 a page and its open interest
 * 200 behind a cursor; OKX's history candles and open interest take 100 a
 * page, newest first, walked back with `after` / `end`. OKX's statistics
 * endpoint allows five requests per two seconds, hence the gap between
 * pages.
 */

import { splitSymbol, okxInstId } from '../liquidations.js';

const BYBIT = 'https://api.bybit.com';
const OKX = 'https://www.okx.com';
const STEP_MS = 300_000;
const TIMEOUT_MS = 15_000;
/** Between OKX pages: its open-interest statistics allow 5 requests / 2s, its candles 20. */
const OKX_OI_GAP_MS = 450;
const OKX_BAR_GAP_MS = 120;
/** A runaway range cannot page forever. */
const MAX_PAGES = 60;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`${res.status} ${url.split('?')[0]}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

const num = (x) => Number(x);

/** Bybit: same symbol as Binance (1000PEPEUSDT is 1000PEPEUSDT there too). */
export async function bybitHistory(symbol, fromMs, toMs, { now = Date.now() } = {}) {
  const sym = encodeURIComponent(String(symbol).toUpperCase());
  const bars = new Map();
  // Given a range, Bybit answers with the newest 1,000 bars in it: page back.
  const start = Math.floor(fromMs / STEP_MS) * STEP_MS;
  let end = Math.floor(toMs);
  for (let page = 0; page < MAX_PAGES && end >= start; page++) {
    const raw = await getJson(
      `${BYBIT}/v5/market/kline?category=linear&symbol=${sym}&interval=5&start=${start}&end=${end}&limit=1000`
    );
    const list = raw && raw.result && Array.isArray(raw.result.list) ? raw.result.list : [];
    if (raw.retCode !== 0 || !list.length) break;
    let oldest = end;
    for (const r of list) {
      const t = num(r[0]);
      oldest = Math.min(oldest, t);
      bars.set(t, {
        time: t / 1000,
        open: num(r[1]),
        high: num(r[2]),
        low: num(r[3]),
        close: num(r[4]),
        volume: num(r[5]),
        quoteVolume: num(r[6]),
        closed: t + STEP_MS <= now,
      });
    }
    if (list.length < 1000) break;
    end = oldest - 1;
  }
  const oi = new Map();
  let cursor = '';
  for (let page = 0; page < MAX_PAGES; page++) {
    const raw = await getJson(
      `${BYBIT}/v5/market/open-interest?category=linear&symbol=${sym}&intervalTime=5min` +
        `&startTime=${Math.floor(fromMs)}&endTime=${Math.floor(toMs)}&limit=200` +
        (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '')
    );
    const res = raw && raw.result;
    if (raw.retCode !== 0 || !res || !Array.isArray(res.list) || !res.list.length) break;
    for (const r of res.list)
      oi.set(num(r.timestamp), {
        time: num(r.timestamp),
        value: num(r.openInterest),
      });
    cursor = res.nextPageCursor;
    if (!cursor) break;
  }
  return { bars: sorted(bars, 'time'), oi: sorted(oi, 'time') };
}

/** OKX: BTCUSDT -> BTC-USDT-SWAP, rescaled to the Binance symbol's units. */
export async function okxHistory(symbol, fromMs, toMs, { okxOi = null, now = Date.now() } = {}) {
  const instId = okxInstId(symbol);
  const inst = encodeURIComponent(instId);
  // The open-interest endpoint sends no CORS header: in the app, main fetches it.
  const oiPage = okxOi
    ? (end) => okxOi(instId, end)
    : (end) =>
        getJson(
          `${OKX}/api/v5/rubik/stat/contracts/open-interest-history?instId=${inst}&period=5m&limit=100&end=${end}`
        );
  const { factor } = splitSymbol(symbol);
  // The two series have separate limits, so they page side by side.
  const bars = new Map();
  const oi = new Map();
  const walkBars = async () => {
    let after = Math.floor(toMs) + STEP_MS;
    for (let page = 0; page < MAX_PAGES && after > fromMs; page++) {
      const raw = await getJson(`${OKX}/api/v5/market/history-candles?instId=${inst}&bar=5m&limit=100&after=${after}`);
      const rows = raw && Array.isArray(raw.data) ? raw.data : [];
      if (raw.code !== '0' || !rows.length) break;
      for (const r of rows) {
        const t = num(r[0]);
        if (t < fromMs || t > toMs) continue;
        bars.set(t, {
          time: t / 1000,
          open: num(r[1]) * factor,
          high: num(r[2]) * factor,
          low: num(r[3]) * factor,
          close: num(r[4]) * factor,
          volume: num(r[6]) / factor,
          quoteVolume: num(r[7]),
          closed: r[8] === '1' || t + STEP_MS <= now,
        });
      }
      after = num(rows[rows.length - 1][0]);
      await sleep(OKX_BAR_GAP_MS);
    }
  };
  const walkOi = async () => {
    let end = Math.floor(toMs) + STEP_MS;
    for (let page = 0; page < MAX_PAGES && end > fromMs; page++) {
      const raw = await oiPage(end);
      const rows = raw && Array.isArray(raw.data) ? raw.data : [];
      if (raw.code !== '0' || !rows.length) break;
      for (const r of rows) {
        const t = num(r[0]);
        if (t >= fromMs - STEP_MS && t <= toMs + STEP_MS) oi.set(t, { time: t, value: num(r[2]) / factor });
      }
      const oldest = num(rows[rows.length - 1][0]);
      if (!(oldest < end)) break;
      end = oldest;
      await sleep(OKX_OI_GAP_MS);
    }
  };
  await Promise.all([walkBars(), walkOi()]);
  return { bars: sorted(bars, 'time'), oi: sorted(oi, 'time') };
}

/**
 * Both venues, each on its own: {bybit: {bars, oi}|null, okx: {bars, oi}|null}.
 * A venue that fails (no such market, blocked, rate limited) comes back null.
 * `okxOi(instId, end)` fetches OKX's open-interest page where fetch cannot
 * (the hub passes main's); without it, plain fetch (scripts, tests).
 */
export async function venueHistory(symbol, fromMs, toMs, { okxOi = null, logger = console } = {}) {
  const tryVenue = (name, fn) =>
    fn(symbol, fromMs, toMs, { okxOi }).catch((err) => {
      logger.warn(`[venues] ${name} ${symbol}: ${err && err.message ? err.message : err}`);
      return null;
    });
  const [bybit, okx] = await Promise.all([tryVenue('bybit', bybitHistory), tryVenue('okx', okxHistory)]);
  return { bybit, okx };
}

function sorted(map, key) {
  return [...map.values()].sort((a, b) => a[key] - b[key]);
}
