'use strict';

/**
 * The replay's journal on disk: one line of JSON per question played
 * (renderer/replay/journal.js), a file a month, in the app's own folder. Plain
 * files rather than localStorage, which has a few megabytes for everything.
 */

const fs = require('node:fs');
const path = require('node:path');

/** Far above a question played by hand; a guard against a runaway page. */
const MAX_LINE_BYTES = 4 * 1024 * 1024;

/** Append one question's entry. Returns the file written, or throws. */
function append(dir, entry) {
  if (!entry || typeof entry !== 'object' || entry.kind !== 'replay-journal') throw new Error('not a journal entry');
  const line = JSON.stringify(entry);
  if (line.length > MAX_LINE_BYTES) throw new Error('entry too large');
  const month = (Date.parse(entry.savedAt) ? new Date(entry.savedAt) : new Date()).toISOString().slice(0, 7);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `journal-${month}.jsonl`);
  fs.appendFileSync(file, `${line}\n`, 'utf8');
  return file;
}

/** Questions kept so far. */
function count(dir) {
  let n = 0;
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!/^journal-\d{4}-\d{2}\.jsonl$/.test(name)) continue;
      const text = fs.readFileSync(path.join(dir, name), 'utf8');
      for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n += 1;
    }
  } catch {
    /* no folder yet */
  }
  return n;
}

module.exports = { append, count };
