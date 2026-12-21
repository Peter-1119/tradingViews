'use strict';

/**
 * The replay window's side of the main process: its IPC, and nothing else.
 * The data is in history.js, the window in windows.js.
 */

const path = require('node:path');
const { app, ipcMain, net, shell } = require('electron');
const history = require('./history');
const journal = require('./journal');

/** One replay never needs more than this; it bounds what a page can ask for. */
const MAX_SPAN_SEC = 800 * 86400;

function register({ windows }) {
  // Chromium's stack, so it uses the app's encrypted DNS like the hub does.
  const source = history.createHistory({ fetch: (url, init) => net.fetch(url, init) });
  /** symbol -> {abort, promise} of the downloads running. */
  const running = new Map();

  const status = () => history.SYMBOLS.map((s) => ({ ...history.status(s), downloading: running.has(s) }));

  ipcMain.handle('replay:open', () => {
    windows.openReplay();
    return true;
  });
  ipcMain.handle('replay:status', () => status());

  ipcMain.handle('replay:download', async (_event, { symbol } = {}) => {
    if (!history.SYMBOLS.includes(symbol)) return { ok: false, error: 'unknown symbol' };
    if (!running.has(symbol)) {
      const abort = new AbortController();
      const promise = source.ensure(symbol, {
        signal: abort.signal,
        onProgress: (p) => windows.sendToReplay('replay:progress', { symbol, ...p }),
      });
      running.set(symbol, { abort, promise });
    }
    const job = running.get(symbol);
    try {
      await job.promise;
      return { ok: true };
    } catch (err) {
      const cancelled = job.abort.signal.aborted;
      if (!cancelled) console.warn('[replay] download failed', symbol, err && err.message);
      return { ok: false, cancelled, error: String((err && err.message) || err) };
    } finally {
      running.delete(symbol);
    }
  });

  ipcMain.handle('replay:cancel', (_event, { symbol } = {}) => {
    const job = running.get(symbol);
    if (job) job.abort.abort();
    return !!job;
  });

  const journalDir = () => path.join(app.getPath('userData'), 'replay-journal');
  ipcMain.handle('replay:journal', (_event, entry) => {
    try {
      journal.append(journalDir(), entry);
      return true;
    } catch (err) {
      console.warn('[replay] journal not saved:', err.message);
      return false;
    }
  });
  ipcMain.handle('replay:journal-count', () => journal.count(journalDir()));
  ipcMain.handle('replay:journal-folder', async () => {
    require('node:fs').mkdirSync(journalDir(), { recursive: true });
    return (await shell.openPath(journalDir())) === '';
  });

  ipcMain.handle('replay:bars', (_event, { symbol, from, to } = {}) => {
    const a = Number(from);
    const b = Number(to);
    if (!history.SYMBOLS.includes(symbol) || !(b > a) || b - a > MAX_SPAN_SEC) return new Float64Array(0);
    return history.readSpan(symbol, a, b);
  });
}

module.exports = { register };
