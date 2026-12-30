'use strict';

/**
 * The app's log: errors and warnings worth reading later, in the terminal and
 * in <userData>/logs/tapecard.log (2 MB, then rotated to tapecard.1.log).
 *
 * Nothing secret may reach it. Every line goes through redact() first, which
 * strips request signatures, API-key headers, key = value pairs named like a
 * credential, PEM blocks and any long unbroken token (a Binance API key or
 * secret is 64 such characters). The trading client never hands its URLs or
 * headers over in the first place; this is the net under that.
 *
 * The same message again within a minute is counted rather than written, so
 * an outage that fails every request for five minutes is a handful of lines
 * saying how often, not thousands.
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const MAX_BYTES = 2 * 1024 * 1024;
const QUIET_MS = 60_000;

let dir = null;
const recent = new Map(); // key -> { at, repeats }

function logFile() {
  if (!dir) {
    dir = app.getPath('logs');
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, 'tapecard.log');
}

/** Strip anything that could be a credential. Exported for the tests. */
function redact(value) {
  let s = typeof value === 'string' ? value : String(value);
  return (
    s
      .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g, '[redacted key]')
      // A signed query: everything after the "?" goes, not only the signature.
      .replace(/\?[^\s"'<>]*signature=[^\s"'<>]*/gi, '?[query redacted]')
      .replace(/signature=[^\s&"'<>]+/gi, 'signature=[redacted]')
      .replace(/(x-mbx-apikey["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1[redacted]')
      .replace(
        /((?:api[_-]?key|secret(?:[_-]?key)?|private[_-]?key|passphrase|password|token|pem)["']?\s*[:=]\s*["']?)[^\s"',}&]+/gi,
        '$1[redacted]'
      )
      // Any long run of key-like characters: API keys and secrets are 64.
      // No "/" in the set, so paths in stacks and URLs survive.
      .replace(/[A-Za-z0-9+_=-]{40,}/g, '[redacted]')
  );
}

function rotate(file) {
  try {
    if (fs.statSync(file).size < MAX_BYTES) return;
    fs.renameSync(file, file.replace(/\.log$/, '.1.log'));
  } catch {
    /* no file yet */
  }
}

function append(line) {
  try {
    const file = logFile();
    rotate(file);
    fs.appendFileSync(file, `${line}\n`);
  } catch {
    /* the terminal still has it */
  }
}

/**
 * Write one entry. `area` says where (feed, trading, renderer, main);
 * `detail` (a stack, say) is indented under it. Returns false when the same
 * message was written less than a minute ago and this one was only counted.
 */
function write(level, area, message, detail = '') {
  const text = redact(message);
  const key = `${level}|${area}|${text}`;
  const now = Date.now();
  const seen = recent.get(key);
  if (seen && now - seen.at < QUIET_MS) {
    seen.repeats += 1;
    return false;
  }
  const again = seen && seen.repeats ? ` (and ${seen.repeats} more like it in the minute before)` : '';
  recent.set(key, { at: now, repeats: 0 });
  if (recent.size > 500) {
    for (const [k, v] of recent) if (now - v.at > QUIET_MS) recent.delete(k);
  }
  const body = detail ? `\n    ${redact(detail).split('\n').join('\n    ')}` : '';
  const line = `${new Date(now).toISOString()} ${level.toUpperCase().padEnd(5)} [${area}] ${text}${again}${body}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
  append(line);
  return true;
}

module.exports = {
  info: (area, message, detail) => write('info', area, message, detail),
  warn: (area, message, detail) => write('warn', area, message, detail),
  error: (area, message, detail) => write('error', area, message, detail),
  redact,
  file: () => logFile(),
};
