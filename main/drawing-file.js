'use strict';

/**
 * The drawings file: every level, trend line, rectangle, Fib and range volume
 * profile of one symbol or of all of them, as plain JSON, so a chart drawn on
 * one computer can be carried to another (docs/guide/drawing.md).
 *
 *   {
 *     "app": "TapeCard", "kind": "drawings", "version": 1,
 *     "exportedAt": "2026-12-10T01:00:00.000Z",
 *     "scope": "all" | "symbol",
 *     "symbols": {
 *       "ETHUSDT": {
 *         "levels":     [{ "price": 1456.2, "color": "#22c55e" }],
 *         "trendlines": [{ "a": { "time": 1765300000, "price": 1400 }, "b": { ... }, "color": "#ef4444" }],
 *         "rects":      [{ "a": { ... }, "b": { ... } }],
 *         "fibs":       [{ "a": { ... }, "b": { ... } }],
 *         "vranges":    [{ "from": 1765300000, "to": null }]
 *       }
 *     }
 *   }
 *
 * Kept free of Electron and the store so it can be tested on its own; the
 * store sanitizes every record again as it writes it.
 *
 * Ids are left out of the file: they mean nothing on another computer, and an
 * imported drawing is given a new one. Times are unix seconds; for a file
 * written by hand or by a script, milliseconds and ISO date strings are
 * accepted too.
 */

const KINDS = ['levels', 'trendlines', 'rects', 'fibs', 'vranges'];

/** Far above anything drawn by hand; a guard against a wrong file, not a limit to reach. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;

const SYMBOL_RE = /^[A-Z0-9]{2,30}$/;

/** A failure the caller turns into words: `code` is one of the keys below. */
class DrawingFileError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/** Unix seconds from seconds, milliseconds or an ISO string; NaN otherwise. */
function toSeconds(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) return toSeconds(Number(trimmed));
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? Math.round(ms / 1000) : NaN;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return NaN;
  // Past 1e12 it can only be milliseconds: in seconds that is the year 33658.
  return Math.round(n > 1e12 ? n / 1000 : n);
}

function anchor(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return { time: toSeconds(raw.time), price: Number(raw.price) };
}

/** One record as read from a file, times normalized; the store's sanitizer has the last word. */
function normalizeRecord(kind, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const color = typeof raw.color === 'string' ? raw.color : undefined;
  const id = typeof raw.id === 'string' && raw.id ? raw.id : undefined;
  let out;
  if (kind === 'levels') out = { price: Number(raw.price) };
  else if (kind === 'vranges') out = { from: toSeconds(raw.from), to: raw.to == null ? null : toSeconds(raw.to) };
  else out = { a: anchor(raw.a), b: anchor(raw.b) };
  if (color && kind !== 'fibs' && kind !== 'vranges') out.color = color;
  if (id) out.id = id;
  return out;
}

/**
 * The same drawing, by where it is: a file loaded twice must not draw every
 * line twice. Colour is not part of it -- a recoloured line is the same line.
 */
function drawingKey(kind, d) {
  const p = (v) => (Number.isFinite(Number(v)) ? Number(v) : 'x');
  const tm = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 'x');
  if (kind === 'levels') return `${p(d.price)}`;
  if (kind === 'vranges') return `${tm(d.from)}|${d.to == null ? '' : tm(d.to)}`;
  const a = d.a || {};
  const b = d.b || {};
  return `${tm(a.time)}|${p(a.price)}|${tm(b.time)}|${p(b.price)}`;
}

/**
 * A parsed file: {scope, symbols: {SYMBOL: {kind: [record]}}}. Throws a
 * DrawingFileError when it is not a drawings file at all; records that are
 * merely broken are left for the store to drop.
 */
function parseDrawingFile(text) {
  if (typeof text !== 'string') throw new DrawingFileError('not-json');
  if (text.length > MAX_FILE_BYTES) throw new DrawingFileError('too-big');
  let data;
  try {
    // A BOM from Notepad would make JSON.parse fail on the first character.
    data = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new DrawingFileError('not-json');
  }
  if (!data || typeof data !== 'object' || !data.symbols || typeof data.symbols !== 'object' || Array.isArray(data.symbols)) {
    throw new DrawingFileError('not-drawings');
  }
  if (Number(data.version) > 1) throw new DrawingFileError('newer-version');
  const symbols = {};
  for (const [rawSymbol, entry] of Object.entries(data.symbols)) {
    const symbol = String(rawSymbol).toUpperCase();
    if (!SYMBOL_RE.test(symbol) || !entry || typeof entry !== 'object') continue;
    const kinds = {};
    for (const kind of KINDS) {
      if (!Array.isArray(entry[kind])) continue;
      const list = entry[kind].map((raw) => normalizeRecord(kind, raw)).filter(Boolean);
      if (list.length) kinds[kind] = list;
    }
    // A symbol listed with nothing in it still counts for a replace: it says
    // "this symbol has no drawings now".
    symbols[symbol] = kinds;
  }
  return { scope: data.scope === 'all' ? 'all' : 'symbol', symbols };
}

/** A file's contents from what the store holds: {SYMBOL: {kind: [record with id]}}. */
function buildDrawingFile(bySymbol, scope, now = new Date()) {
  const symbols = {};
  for (const symbol of Object.keys(bySymbol).sort()) {
    const entry = {};
    for (const kind of KINDS) {
      const list = bySymbol[symbol][kind];
      if (!Array.isArray(list) || !list.length) continue;
      entry[kind] = list.map(({ id, ...rest }) => rest);
    }
    if (Object.keys(entry).length) symbols[symbol] = entry;
  }
  return { app: 'TapeCard', kind: 'drawings', version: 1, exportedAt: now.toISOString(), scope, symbols };
}

/**
 * `existing` plus whatever in `incoming` is not already drawn. `keepIds` is
 * for undo, putting back the very records that were removed; an import gets
 * new ids from the store.
 */
function mergeList(kind, existing, incoming, { keepIds = false } = {}) {
  const seen = new Set(existing.map((d) => drawingKey(kind, d)));
  const ids = new Set(existing.map((d) => d.id));
  const added = [];
  for (const raw of incoming) {
    const key = drawingKey(kind, raw);
    if (seen.has(key)) continue;
    seen.add(key);
    const record = { ...raw };
    if (!keepIds || !record.id || ids.has(record.id)) delete record.id;
    added.push(record);
  }
  return { list: [...existing, ...added], added: added.length };
}

/** How many drawings, all kinds together, in {kind: [..]} or {SYMBOL: {kind: [..]}}. */
function countDrawings(entry) {
  return KINDS.reduce((n, kind) => n + (Array.isArray(entry && entry[kind]) ? entry[kind].length : 0), 0);
}

module.exports = {
  KINDS,
  DrawingFileError,
  toSeconds,
  drawingKey,
  parseDrawingFile,
  buildDrawingFile,
  mergeList,
  countDrawings,
};
