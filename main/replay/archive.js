'use strict';

/**
 * Binance's public archive (data.binance.vision), as bytes: one zip a month,
 * one CSV inside. Pure functions, no I/O, so they are tested on small
 * fixtures (scripts/test-replay.mjs). history.js does the fetching.
 *
 * The zip is read by hand rather than with a dependency: these archives hold
 * one deflated file, and Node already has inflate.
 */

const zlib = require('zlib');

const BASE = 'https://data.binance.vision/data/futures/um/monthly/klines';
/** A month of 5m bars unpacks to about 1 MB; anything near this is not one. */
const MAX_BYTES = 64 * 1024 * 1024;

function monthUrl(symbol, interval, month) {
  return `${BASE}/${symbol}/${interval}/${symbol}-${interval}-${month}.zip`;
}

/** The first file in a zip, inflated. Throws on anything malformed. */
function unzipFirst(input) {
  const buf = Buffer.from(input);
  // The central directory is found from the end record; its sizes are right
  // even when the local header leaves them to a trailing descriptor.
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('not a zip file');
  const dir = buf.readUInt32LE(end + 16);
  if (dir + 46 > buf.length || buf.readUInt32LE(dir) !== 0x02014b50) throw new Error('zip directory is damaged');
  const method = buf.readUInt16LE(dir + 10);
  const crc = buf.readUInt32LE(dir + 16);
  const packed = buf.readUInt32LE(dir + 20);
  const size = buf.readUInt32LE(dir + 24);
  const local = buf.readUInt32LE(dir + 42);
  if (size > MAX_BYTES) throw new Error('zip entry is too large');
  if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new Error('zip entry is damaged');
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  if (start + packed > buf.length) throw new Error('zip entry is cut short');
  const body = buf.subarray(start, start + packed);
  let out;
  if (method === 0) out = Buffer.from(body);
  else if (method === 8) out = zlib.inflateRawSync(body, { maxOutputLength: MAX_BYTES });
  else throw new Error(`zip method ${method} is not supported`);
  if (out.length !== size || zlib.crc32(out) !== crc) throw new Error('zip checksum does not match');
  return out;
}

/** One kline row, from the CSV or the REST API (the same columns), or null. */
function rowToBar(row, stepSec) {
  // Some of Binance's archives are stamped in microseconds.
  let ms = Number(row[0]);
  if (ms > 1e14) ms /= 1000;
  const time = Math.floor(ms / 1000);
  const bar = {
    time,
    open: Number(row[1]),
    high: Number(row[2]),
    low: Number(row[3]),
    close: Number(row[4]),
    volume: Number(row[5]),
    quoteVolume: Number(row[7]),
    buyVolume: Number(row[9]),
    closed: true,
  };
  if (!Number.isFinite(time) || time <= 0 || time % stepSec !== 0) return null;
  if (!(bar.low > 0) || !(bar.high >= bar.low) || !Number.isFinite(bar.open + bar.close + bar.volume)) return null;
  return bar;
}

/** Bars of a kline CSV, with or without its header line (older months have none). */
function parseKlines(text, stepSec) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (!line || line.charCodeAt(0) < 48 || line.charCodeAt(0) > 57) continue;
    const bar = rowToBar(line.split(','), stepSec);
    if (bar) out.push(bar);
  }
  return out;
}

module.exports = { monthUrl, unzipFirst, parseKlines, rowToBar };
