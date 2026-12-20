'use strict';

/**
 * Local bar cache: fixed-width binary, chunked by time.
 *
 * Layout
 * ------
 *   userData/bars2/{SYMBOL}/{interval}/{chunk}.bin          spot
 *   userData/bars2/_perp/{SYMBOL}/{interval}/{chunk}.bin    USD-M perpetuals
 *   userData/bars2/_perp/{SYMBOL}/oi_1m/{chunk}.bin         open interest, recorded here
 *   userData/bars2/_perp/{SYMBOL}/oi_5m/{chunk}.bin         open interest, exchange history
 *   userData/bars2/[_perp/]{SYMBOL}/sweeps/{chunk}.bin      big taker orders (sweep-collector.js)
 *   userData/bars2/_perp/{SYMBOL}/liqs/{chunk}.bin          liquidations, three exchanges (liquidations.js)
 *   userData/bars2/{PAIR}/cb1m/{chunk}.bin                  Coinbase trades per minute, BTC-USD as BTCUSD (coinbase.js)
 *
 * Perpetuals get their own tree because BTCUSDT names both, and their candles
 * differ -- by the basis, and in volume by a wide margin. Spot keeps the
 * original layout, so a cache written before perpetuals existed stays valid.
 * The underscore keeps `_perp` from ever colliding with a symbol directory.
 *
 * Each record is 64 bytes -- eight float64, little endian:
 *
 *   [ time, open, high, low, close, volume, buyVolume, quoteVolume ]
 *
 * buyVolume is the taker-buy volume (what aggressive buyers took; the rest of
 * `volume` was taken by sellers) and quoteVolume the volume in USDT. Both are
 * NaN where a series has none -- open interest -- and read back as absent.
 *
 * The records were six fields wide until buyVolume and quoteVolume came in.
 * The cache moved to `bars2` rather than mixing widths: a bar cached without
 * the taker split would have kept its blank forever, since a cached range is
 * never asked of the network again. The old `bars` directory is deleted.
 *
 * float64 throughout, including the timestamp, so a whole file is one
 * Float64Array and reading it is a memcpy rather than a parse. A float64 holds
 * every integer to 2^53 exactly and epoch seconds are ~1.8e9, so nothing is
 * lost. float32 would halve the size and cannot be used: 86543.21 comes back as
 * 86543.2109375, and every realistic crypto price is affected.
 *
 * Why chunks
 * ----------
 * Live bars arrive newest-first and append; backfill arrives oldest-first and
 * would have to *prepend*, which a flat file cannot do. Chunking by time means
 * backfill writes a different file instead, so every file stays append-only and
 * internally sorted, chunk order is filename order, and there is never a global
 * sort or a whole-history rewrite. The alternative -- one flat file re-sorted at
 * startup -- costs ~9s of read/sort/write across ten symbols before the first
 * card can draw, and pays it on every launch regardless of what gets looked at.
 *
 * Only closed bars are ever written. The last bar of any Binance response is
 * still forming, and caching it would mean a request that happens to cross a
 * candle boundary bakes half a candle into the file permanently.
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const FIELDS = 8;
const RECORD = FIELDS * 8;

/**
 * 1m and 5m get a month per file; everything coarser gets a year. Keeps every
 * chunk in the low megabytes -- a month of 1m bars is ~2MB, a year of 1h is
 * ~0.4MB -- so the occasional whole-chunk rewrite stays cheap.
 */
const MONTHLY = new Set(['1m', '5m', 'sweeps', 'liqs', 'cb1m']);

/** 2100: past any bar, for telling a real bound from "everything". */
const MAX_TIME = 4102444800;

let rootDir = null;

function root() {
  if (!rootDir) {
    rootDir = path.join(app.getPath('userData'), 'bars2');
    // The six-field cache this one replaced; it is only a cache.
    fs.rm(path.join(app.getPath('userData'), 'bars'), { recursive: true, force: true }, () => {});
  }
  return rootDir;
}

function safeName(value) {
  // Symbols and intervals both come from our own allow-lists, but these end up
  // as path segments, so treat them as untrusted anyway.
  return String(value || '').replace(/[^A-Za-z0-9_-]/g, '');
}

function chunkKey(interval, timeSec) {
  const d = new Date(timeSec * 1000);
  const year = d.getUTCFullYear();
  // Series other than price share the layout: open interest is kept as
  // `oi_1m` / `oi_5m` and chunks exactly like the bars of its resolution.
  if (!MONTHLY.has(String(interval).replace(/^oi_/, ''))) return String(year);
  return `${year}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function marketRoot(market) {
  return market === 'perp' ? path.join(root(), '_perp') : root();
}

function chunkDir(symbol, interval, market) {
  return path.join(marketRoot(market), safeName(symbol).toUpperCase(), safeName(interval));
}

function chunkPath(symbol, interval, key, market) {
  return path.join(chunkDir(symbol, interval, market), `${key}.bin`);
}

/* ------------------------------------------------------------ encode/decode */

function encode(bars) {
  const a = new Float64Array(bars.length * FIELDS);
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const o = i * FIELDS;
    a[o] = b.time;
    a[o + 1] = b.open;
    a[o + 2] = b.high;
    a[o + 3] = b.low;
    a[o + 4] = b.close;
    a[o + 5] = b.volume;
    a[o + 6] = Number.isFinite(b.buyVolume) ? b.buyVolume : NaN;
    a[o + 7] = Number.isFinite(b.quoteVolume) ? b.quoteVolume : NaN;
  }
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength);
}

function decode(buf) {
  // A truncated tail means a write was interrupted; drop the partial record
  // rather than handing back a bar with garbage in it.
  const count = Math.floor(buf.length / RECORD);
  const out = new Array(count);
  const a = new Float64Array(buf.buffer, buf.byteOffset, count * FIELDS);
  for (let i = 0; i < count; i++) {
    const o = i * FIELDS;
    const bar = {
      time: a[o],
      open: a[o + 1],
      high: a[o + 2],
      low: a[o + 3],
      close: a[o + 4],
      volume: a[o + 5],
      closed: true,
    };
    if (Number.isFinite(a[o + 6])) bar.buyVolume = a[o + 6];
    if (Number.isFinite(a[o + 7])) bar.quoteVolume = a[o + 7];
    out[i] = bar;
  }
  return out;
}

/**
 * The chunks that can hold anything in [fromSec, toSec]. A symbol with years
 * of 5m bars (the replay's) has some eighty of them, and a card asking for
 * yesterday should not read them all.
 */
function chunkKeysIn(symbol, interval, fromSec, toSec, market) {
  // Outside what a chunk name can express, the bound is simply open.
  const inRange = (sec) => Number.isFinite(sec) && sec > 0 && sec < MAX_TIME;
  const first = inRange(fromSec) ? chunkKey(interval, fromSec) : '';
  const last = inRange(toSec) ? chunkKey(interval, toSec) : '9999';
  return chunkKeys(symbol, interval, market).filter((key) => key >= first && key <= last);
}

function readChunk(symbol, interval, key, market) {
  try {
    return decode(fs.readFileSync(chunkPath(symbol, interval, key, market)));
  } catch {
    return [];
  }
}

/* --------------------------------------------------------------------- api */

/** Chunk keys present on disk, in ascending order. */
function chunkKeys(symbol, interval, market = 'spot') {
  try {
    return fs
      .readdirSync(chunkDir(symbol, interval, market))
      .filter((name) => name.endsWith('.bin'))
      .map((name) => name.slice(0, -4))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Cached bars within [fromSec, toSec], ascending.
 * Chunks never overlap and each is internally sorted, so concatenating them in
 * filename order is already sorted -- no merge step.
 */
function read(symbol, interval, fromSec, toSec, market = 'spot') {
  const from = Number(fromSec);
  const to = Number(toSec);
  const out = [];
  for (const key of chunkKeysIn(symbol, interval, from, to, market)) {
    for (const bar of readChunk(symbol, interval, key, market)) {
      if (bar.time >= from && bar.time <= to) out.push(bar);
    }
  }
  return out;
}

/** Index of the first of `count` records at or after `time`. */
function lowerBound(records, count, time) {
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (records[mid * FIELDS] < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * `read`, as one packed Float64Array of FIELDS a record instead of objects:
 * for spans of a hundred thousand bars, where an object each is most of the
 * cost of getting them to a window.
 */
function readRaw(symbol, interval, fromSec, toSec, market = 'spot') {
  const from = Number(fromSec);
  const to = Number(toSec);
  const parts = [];
  let length = 0;
  for (const key of chunkKeysIn(symbol, interval, from, to, market)) {
    let buf;
    try {
      buf = fs.readFileSync(chunkPath(symbol, interval, key, market));
    } catch {
      continue;
    }
    const count = Math.floor(buf.length / RECORD);
    // Copied: a small file's buffer comes from a shared pool and may not be
    // aligned to eight bytes, which a Float64Array over it would need.
    const records = new Float64Array(count * FIELDS);
    Buffer.from(records.buffer).set(buf.subarray(0, count * RECORD));
    const part = records.subarray(lowerBound(records, count, from) * FIELDS, lowerBound(records, count, to + 1e-6) * FIELDS);
    if (!part.length) continue;
    parts.push(part);
    length += part.length;
  }
  const out = new Float64Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** The newest cached bar time for a symbol+interval, or 0. */
function latest(symbol, interval, market = 'spot') {
  const keys = chunkKeys(symbol, interval, market);
  for (let i = keys.length - 1; i >= 0; i--) {
    const bars = readChunk(symbol, interval, keys[i], market);
    if (bars.length) return bars[bars.length - 1].time;
  }
  return 0;
}

/**
 * Persist closed bars.
 *
 * Bars newer than everything in their chunk append, which is the live case and
 * costs one ~64-byte write. Anything landing inside a chunk's existing span
 * rewrites just that chunk -- bounded by the chunk size, and rare, since
 * backfill normally opens older chunks that do not exist yet.
 */
function write(symbol, interval, bars, market = 'spot') {
  const closed = (Array.isArray(bars) ? bars : []).filter(
    (b) => b && b.closed === true && Number.isFinite(b.time) && Number.isFinite(b.close)
  );
  if (!closed.length) return 0;

  const byChunk = new Map();
  for (const bar of closed) {
    const key = chunkKey(interval, bar.time);
    if (!byChunk.has(key)) byChunk.set(key, []);
    byChunk.get(key).push(bar);
  }

  fs.mkdirSync(chunkDir(symbol, interval, market), { recursive: true });
  let written = 0;

  for (const [key, incoming] of byChunk) {
    incoming.sort((a, b) => a.time - b.time);
    const file = chunkPath(symbol, interval, key, market);
    const existing = readChunk(symbol, interval, key, market);

    if (!existing.length) {
      fs.writeFileSync(file, encode(incoming));
      written += incoming.length;
      continue;
    }

    const maxTime = existing[existing.length - 1].time;
    const fresh = incoming.filter((b) => b.time > maxTime);

    if (fresh.length === incoming.length) {
      fs.appendFileSync(file, encode(fresh));
      written += fresh.length;
      continue;
    }

    // Overlaps what is already there: merge this one chunk and rewrite it.
    const merged = new Map();
    for (const bar of existing) merged.set(bar.time, bar);
    for (const bar of incoming) merged.set(bar.time, bar);
    const sorted = [...merged.values()].sort((a, b) => a.time - b.time);
    fs.writeFileSync(file, encode(sorted));
    written += sorted.length - existing.length;
  }
  return written;
}

/**
 * Make [fromSec, toSec] hold exactly `bars`: whatever was stored in that span
 * goes, including records `write` would have kept because nothing landed on
 * their time. For a source that revises its past -- the exchange's open
 * interest history was once served wrong, then corrected, and a merge alone
 * leaves the wrong samples that fall between the corrected ones.
 */
function replace(symbol, interval, fromSec, toSec, bars, market = 'spot') {
  const from = Number(fromSec);
  const to = Number(toSec);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) return 0;
  const incoming = (Array.isArray(bars) ? bars : []).filter(
    (b) => b && b.closed === true && Number.isFinite(b.time) && Number.isFinite(b.close) && b.time >= from && b.time <= to
  );

  const byChunk = new Map();
  for (const key of chunkKeys(symbol, interval, market)) byChunk.set(key, []);
  for (const bar of incoming) {
    const key = chunkKey(interval, bar.time);
    if (!byChunk.has(key)) byChunk.set(key, []);
    byChunk.get(key).push(bar);
  }

  fs.mkdirSync(chunkDir(symbol, interval, market), { recursive: true });
  let changed = 0;
  for (const [key, fresh] of byChunk) {
    const existing = readChunk(symbol, interval, key, market);
    const kept = existing.filter((b) => b.time < from || b.time > to);
    if (kept.length === existing.length && !fresh.length) continue;
    const merged = new Map();
    for (const bar of kept) merged.set(bar.time, bar);
    for (const bar of fresh) merged.set(bar.time, bar);
    const sorted = [...merged.values()].sort((a, b) => a.time - b.time);
    const file = chunkPath(symbol, interval, key, market);
    if (sorted.length) fs.writeFileSync(file, encode(sorted));
    else fs.rmSync(file, { force: true });
    changed += 1;
  }
  return changed;
}

function stats() {
  let files = 0;
  let bytes = 0;
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.bin')) {
        files += 1;
        try {
          bytes += fs.statSync(full).size;
        } catch {
          /* vanished mid-walk */
        }
      }
    }
  };
  walk(root());
  return { files, bytes, bars: Math.floor(bytes / RECORD), dir: root() };
}

function clear(symbol, market = 'spot') {
  const target = symbol ? path.join(marketRoot(market), safeName(symbol).toUpperCase()) : root();
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {
    /* nothing to remove */
  }
  return stats();
}

module.exports = {
  RECORD,
  FIELDS,
  chunkKey,
  dir: chunkDir,
  read,
  readRaw,
  write,
  replace,
  latest,
  chunkKeys,
  stats,
  clear,
  /** Test seam: point the cache somewhere other than userData. */
  _setRoot(dir) {
    rootDir = dir;
  },
};
