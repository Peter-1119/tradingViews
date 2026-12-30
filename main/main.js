'use strict';

/**
 * App entry point: lifecycle, single-instance lock, and the whole IPC surface.
 *
 * All privileged operations funnel through here. The preload exposes a fixed
 * allow-list of these channels; renderers never touch Electron APIs directly
 * (spec 3).
 */

const fs = require('fs');
const path = require('path');
const { app, ipcMain, BrowserWindow, shell, dialog, screen, net } = require('electron');
const { randomUUID } = require('crypto');

// The app was called StockCard, and its settings, bar cache and encrypted
// keys live under %APPDATA%/stock-card. Electron names that folder after the
// app, and the packaged build's product name is now TapeCard -- so pin it,
// before anything below (the store opens its file as it loads) can ask.
// An explicit --user-data-dir (a separate test profile) still wins.
if (!app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', path.join(app.getPath('appData'), 'stock-card'));
}

const protocolSetup = require('./protocol');
const store = require('./store');
const windows = require('./windows');
const tray = require('./tray');
const shortcuts = require('./shortcuts');
const barStore = require('./bar-store');
const footprintStore = require('./footprint-store');
const alerts = require('./alerts');
const trading = require('./trading/service');
const paper = require('./trading/paper');
const secureDns = require('./secure-dns');
const drawingFile = require('./drawing-file');
const replay = require('./replay');
const logger = require('./logger');

/*
 * Errors nobody handled, into the log with their stacks (logger.js redacts
 * keys). A monitor, so Electron still deals with an uncaught exception as it
 * would have; this only makes sure it is written down.
 */
process.on('uncaughtExceptionMonitor', (err, origin) => {
  logger.error('main', `uncaught ${origin}: ${err && err.message}`, err && err.stack);
});
process.on('unhandledRejection', (reason) => {
  logger.error('main', `unhandled rejection: ${(reason && reason.message) || reason}`, reason && reason.stack);
});
app.on('render-process-gone', (_e, wc, details) => {
  logger.error('renderer', `a window's process ended: ${details.reason} (exit ${details.exitCode}) ${wc && !wc.isDestroyed() ? wc.getURL() : ''}`);
});
app.on('child-process-gone', (_e, details) => {
  logger.error('main', `child process ended: ${details.type} ${details.reason} (exit ${details.exitCode})`);
});
/*
 * From the windows: what nothing caught ("Uncaught ...") and the errors that
 * are bugs, not the network (TypeError and the like). A failed request is
 * already logged by main, by kind; the card's own note of it is not repeated.
 */
const RENDERER_BUG = /^Uncaught\b|\b(TypeError|ReferenceError|RangeError|SyntaxError)\b/;
app.on('web-contents-created', (_e, wc) => {
  wc.on('console-message', (event) => {
    const { level, message, lineNumber, sourceId } = event;
    if (level !== 'error' || !RENDERER_BUG.test(String(message))) return;
    logger.error('renderer', String(message).split('\n')[0], `${String(message)}\n(at ${sourceId}:${lineNumber})`);
  });
});

// A resting order filled or a TP/SL went off: say so on the desktop too.
trading.onFill((batch) => alerts.fireFill(batch));
const { t } = require('./i18n');

// Toasts are attributed by AppUserModelID; the same id the installer uses,
// so dev and packaged builds show up as the same app in Windows settings.
app.setAppUserModelId('com.stockcard.desktop');

// Must happen before `ready`.
protocolSetup.registerScheme();

// Helps transparent frameless windows composite correctly on some setups.
app.commandLine.appendSwitch('enable-transparent-visuals');

/* ------------------------------------------------- single instance lock */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    windows.showAll('second launch');
    tray.refresh();
  });
}

/* --------------------------------------------- hub request/response bus */

/**
 * The hub is a renderer, so main cannot `invoke` into it. This is a small
 * correlation-id bus over one-way IPC in both directions.
 */
const pendingHubRequests = new Map();
let hubReady = false;
const hubQueue = [];

function flushHubQueue() {
  while (hubQueue.length) {
    const { channel, payload } = hubQueue.shift();
    windows.sendToHub(channel, payload);
  }
}

function sendHub(channel, payload) {
  if (hubReady) windows.sendToHub(channel, payload);
  else hubQueue.push({ channel, payload });
}

function hubRequest(market, method, args, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const reqId = randomUUID();
    const timer = setTimeout(() => {
      pendingHubRequests.delete(reqId);
      const err = new Error(t('資料請求逾時（{s} 秒沒有回應）：{method}', { s: timeoutMs / 1000, method }));
      err.kind = 'timeout';
      reject(err);
    }, timeoutMs);

    pendingHubRequests.set(reqId, { resolve, reject, timer });
    sendHub('hub:request', { reqId, market, method, args });
  });
}

ipcMain.on('hub:ready', () => {
  hubReady = true;
  flushHubQueue();
  sendWatch();
  sendPriceAlerts();
});

/* ----------------------------------------------------------- price alerts */

/*
 * The hub watches prices, because it holds the sockets and keeps running with
 * every card hidden (Ctrl+Alt+S) or closed. Main owns the list: it persists,
 * tells the hub what to watch, and delivers a hit -- then drops the alert,
 * since they are one-shot.
 */
function sendPriceAlerts() {
  sendHub('hub:price-alerts', store.getPriceAlerts());
}

function priceAlertsChanged() {
  const list = store.getPriceAlerts();
  windows.broadcast('priceAlerts:changed', list);
  sendHub('hub:price-alerts', list);
}

ipcMain.handle('priceAlerts:list', () => store.getPriceAlerts());
ipcMain.handle('priceAlerts:add', (_event, partial = {}) => {
  const alert = store.addPriceAlert(partial);
  if (alert) priceAlertsChanged();
  return alert;
});
ipcMain.handle('priceAlerts:update', (_event, { id, ...fields } = {}) => {
  const patch = {};
  for (const key of ['price', 'direction', 'volume', 'notBefore']) {
    if (fields[key] !== undefined) patch[key] = fields[key];
  }
  const alert = store.updatePriceAlert(id, patch);
  if (alert) priceAlertsChanged();
  return alert;
});
ipcMain.handle('priceAlerts:remove', (_event, id) => {
  const removed = store.removePriceAlert(id);
  if (removed) priceAlertsChanged();
  return !!removed;
});
ipcMain.on('hub:price-alert-hit', (_event, { id, price, volume } = {}) => {
  // Removed first: a second report of the same hit finds nothing to deliver.
  const alert = store.removePriceAlert(id);
  if (!alert) return;
  priceAlertsChanged();
  if (alert.kind === 'volume') alerts.fireVolume(alert, volume);
  else alerts.firePrice(alert, price);
});

/** Tell the hub what to monitor for position alerts, and at which levels. */
function sendWatch() {
  const entries = store.getWatchlist();
  alerts.prune(entries);
  sendHub('hub:watch', { entries, levels: store.getAlerts().levels });
}

ipcMain.on('hub:alert', (_event, alert) => alerts.fire(alert));
ipcMain.on('liqAlerts:fire', (_event, payload) => alerts.fireLiq(payload));
ipcMain.on('hub:alert-state', (_event, state) => alerts.setState(state));
ipcMain.handle('alerts:states', () => alerts.getStates());
ipcMain.on('alerts:ack', (event) => windows.stopFlash(windows.windowFromEvent(event)));

ipcMain.on('hub:response', (_event, { reqId, ok, data, error, kind, status, stack }) => {
  const pending = pendingHubRequests.get(reqId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingHubRequests.delete(reqId);
  if (ok) pending.resolve(data);
  else pending.reject(Object.assign(new Error(error || 'datafeed error'), { kind: kind || 'unknown', status, hubStack: stack }));
});

/** Hub -> card routing. `ownerId === null` means broadcast (e.g. link status). */
ipcMain.on('hub:emit', (_event, { ownerId, channel, payload }) => {
  if (ownerId == null) windows.broadcast(channel, payload);
  else windows.sendToWebContents(ownerId, channel, payload);
});

/* ----------------------------------------------------------- IPC: app */

ipcMain.handle('app:bootstrap', (event, { cardId } = {}) => {
  const win = windows.windowFromEvent(event);
  return {
    cardId: cardId || null,
    card: cardId ? store.getCard(cardId) : null,
    cards: store.getCards(),
    prefs: store.getGlobalPrefs(),
    mode: windows.getMode(),
    hidden: windows.isHidden(),
    clickThrough: windows.isClickThrough(),
    bounds: win && !win.isDestroyed() ? win.getBounds() : null,
    limits: {
      minWidth: store.CARD_MIN_WIDTH,
      minHeight: store.CARD_MIN_HEIGHT,
    },
    intervals: store.INTERVALS,
    chartTypes: store.CHART_TYPES,
    isDev: windows.state.isDev,
  };
});

ipcMain.handle('prefs:get', () => store.getGlobalPrefs());

ipcMain.handle('prefs:set', (_event, patch = {}) => {
  if ('upDownColor' in patch) store.set('upDownColor', patch.upDownColor);
  if ('timezone' in patch) store.set('timezone', patch.timezone);
  // Text is laid out once per window; a new language reloads them.
  const language = patch.language === 'zh-TW' ? 'zh-TW' : 'en';
  const relabel = 'language' in patch && language !== store.getGlobalPrefs().language;
  if (relabel) store.set('language', language);
  if ('cacheBars' in patch) store.set('cacheBars', patch.cacheBars !== false);
  if ('clock' in patch && ['always', 'hover', 'off'].includes(patch.clock)) store.set('clock', patch.clock);
  if ('launchAtStartup' in patch) tray.setLaunchAtStartup(patch.launchAtStartup);
  if ('boardColumns' in patch) store.setBoard({ columns: patch.boardColumns });
  if ('watchlist' in patch) store.setWatchlist(patch.watchlist);
  if ('alerts' in patch) store.setAlerts(patch.alerts);
  if ('watchlist' in patch || 'alerts' in patch) sendWatch();
  const prefs = store.getGlobalPrefs();
  windows.broadcast('app:prefs', prefs);
  tray.refresh();
  if (relabel) setTimeout(() => windows.reloadContent(), 50);
  return prefs;
});

ipcMain.handle('shortcuts:update', (_event, patch = {}) => {
  const result = shortcuts.update(patch);
  windows.broadcast('app:prefs', store.getGlobalPrefs());
  tray.refresh();
  return { result, shortcuts: store.getShortcuts() };
});

ipcMain.handle('mode:set', (_event, mode) => {
  const next = windows.applyMode(mode);
  tray.refresh();
  return next;
});

ipcMain.handle('app:toggle-click-through', () => {
  const value = windows.toggleClickThrough();
  tray.refresh();
  return value;
});

ipcMain.handle('app:set-click-through', (_event, value) => {
  const next = windows.setClickThrough(value);
  tray.refresh();
  return next;
});

ipcMain.handle('app:hide-all', () => {
  windows.hideAll('board hide button');
  tray.refresh();
  return true;
});

ipcMain.handle('app:quit', () => {
  app.quit();
});

ipcMain.handle('app:open-external', (_event, url) => {
  if (typeof url === 'string' && /^https:\/\//i.test(url)) shell.openExternal(url);
});

/* ---------------------------------------------------------- IPC: cards */

ipcMain.handle('cards:list', () => store.getCards());

ipcMain.handle('card:add', (_event, partial = {}) => {
  const card = windows.addCard(partial);
  tray.refresh();
  return card;
});

ipcMain.handle('card:update', (_event, { cardId, patch } = {}) => {
  const card = windows.updateCard(cardId, patch || {});
  if (card) {
    // Keep any other view of the same card (e.g. board grid) in sync.
    windows.broadcast('card:changed', card);
    if (patch && ('symbol' in patch || 'interval' in patch || 'market' in patch)) tray.refresh();
  }
  return card;
});

ipcMain.handle('card:remove', (_event, cardId) => {
  const cards = windows.removeCard(cardId);
  tray.refresh();
  return cards;
});

ipcMain.handle('cards:reorder', (_event, ids = []) => {
  const cards = store.reorderCards(ids);
  tray.refresh();
  return cards;
});

/* ------------------------------------------------------ price levels */

/**
 * Levels belong to a symbol, not to the card that drew them, so every write
 * has to reach every other card showing that symbol -- including the Board
 * window. Broadcasting the whole list rather than a delta keeps the renderers
 * stateless about ordering and de-duplication.
 */
function broadcastLevels(symbol) {
  const levels = store.getLevels(symbol);
  windows.broadcast('levels:changed', { symbol: String(symbol).toUpperCase(), levels });
  return levels;
}

ipcMain.handle('levels:list', (_event, symbol) => store.getLevels(symbol));

ipcMain.handle('levels:add', (_event, { symbol, price, color } = {}) => {
  const level = store.addLevel(symbol, price, color);
  if (!level) return null;
  broadcastLevels(symbol);
  return level;
});

ipcMain.handle('levels:update', (_event, { symbol, id, price, color } = {}) => {
  const patch = {};
  if (price !== undefined) patch.price = price;
  if (color !== undefined) patch.color = color;
  const level = store.updateLevel(symbol, id, patch);
  broadcastLevels(symbol);
  return level;
});

ipcMain.handle('levels:remove', (_event, { symbol, id } = {}) => {
  store.removeLevel(symbol, id);
  return broadcastLevels(symbol);
});

function broadcastFibs(symbol) {
  const fibs = store.getFibs(symbol);
  windows.broadcast('fibs:changed', { symbol: String(symbol).toUpperCase(), fibs });
  return fibs;
}

ipcMain.handle('fibs:list', (_event, symbol) => store.getFibs(symbol));

ipcMain.handle('fibs:add', (_event, { symbol, a, b } = {}) => {
  const fib = store.addFib(symbol, a, b);
  if (!fib) return null;
  broadcastFibs(symbol);
  return fib;
});

ipcMain.handle('fibs:update', (_event, { symbol, id, patch } = {}) => {
  const fib = store.updateFib(symbol, id, patch || {});
  broadcastFibs(symbol);
  return fib;
});

ipcMain.handle('fibs:remove', (_event, { symbol, id } = {}) => {
  store.removeFib(symbol, id);
  return broadcastFibs(symbol);
});

function broadcastRects(symbol) {
  const rects = store.getRects(symbol);
  windows.broadcast('rects:changed', { symbol: String(symbol).toUpperCase(), rects });
  return rects;
}

ipcMain.handle('rects:list', (_event, symbol) => store.getRects(symbol));

ipcMain.handle('rects:add', (_event, { symbol, a, b, color } = {}) => {
  const rect = store.addRect(symbol, a, b, color);
  if (rect) broadcastRects(symbol);
  return rect;
});

ipcMain.handle('rects:update', (_event, { symbol, id, patch } = {}) => {
  const rect = store.updateRect(symbol, id, patch || {});
  broadcastRects(symbol);
  return rect;
});

ipcMain.handle('rects:remove', (_event, { symbol, id } = {}) => {
  store.removeRect(symbol, id);
  return broadcastRects(symbol);
});

function broadcastTrendlines(symbol) {
  const trendlines = store.getTrendlines(symbol);
  windows.broadcast('trendlines:changed', { symbol: String(symbol).toUpperCase(), trendlines });
  return trendlines;
}

ipcMain.handle('trendlines:list', (_event, symbol) => store.getTrendlines(symbol));

ipcMain.handle('trendlines:add', (_event, { symbol, a, b, color } = {}) => {
  const line = store.addTrendline(symbol, a, b, color);
  if (line) broadcastTrendlines(symbol);
  return line;
});

ipcMain.handle('trendlines:update', (_event, { symbol, id, patch } = {}) => {
  const line = store.updateTrendline(symbol, id, patch || {});
  broadcastTrendlines(symbol);
  return line;
});

ipcMain.handle('trendlines:remove', (_event, { symbol, id } = {}) => {
  store.removeTrendline(symbol, id);
  return broadcastTrendlines(symbol);
});

function broadcastVRanges(symbol) {
  const vranges = store.getVRanges(symbol);
  windows.broadcast('vranges:changed', { symbol: String(symbol).toUpperCase(), vranges });
  return vranges;
}

ipcMain.handle('vranges:list', (_event, symbol) => store.getVRanges(symbol));

ipcMain.handle('vranges:add', (_event, { symbol, from, to } = {}) => {
  const range = store.addVRange(symbol, from, to);
  if (range) broadcastVRanges(symbol);
  return range;
});

ipcMain.handle('vranges:update', (_event, { symbol, id, patch } = {}) => {
  const range = store.updateVRange(symbol, id, patch || {});
  broadcastVRanges(symbol);
  return range;
});

ipcMain.handle('vranges:remove', (_event, { symbol, id } = {}) => {
  store.removeVRange(symbol, id);
  return broadcastVRanges(symbol);
});

/* ------------------------------------------- all drawings: clear, files */

/** Every kind's broadcast for one symbol, after a change that touched them all. */
function broadcastDrawings(symbol) {
  broadcastLevels(symbol);
  broadcastFibs(symbol);
  broadcastRects(symbol);
  broadcastTrendlines(symbol);
  broadcastVRanges(symbol);
}

/** Remove by id ({kind: [id]}), or every drawing of the symbol when `ids` is null. Returns what went. */
ipcMain.handle('drawings:remove', (_event, { symbol, ids = null } = {}) => {
  if (!symbol) return {};
  const removed = store.removeDrawings(symbol, ids);
  if (drawingFile.countDrawings(removed)) broadcastDrawings(symbol);
  return removed;
});

/** Put back what drawings:remove returned (undo), ids and all. */
ipcMain.handle('drawings:restore', (_event, { symbol, drawings } = {}) => {
  if (!symbol || !drawings) return 0;
  const added = store.mergeDrawings(symbol, drawings, { keepIds: true });
  broadcastDrawings(symbol);
  return added;
});

/** Today and the time, for file names: 20261210-0130. */
function fileStamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}`;
}

/**
 * Before an import replaces drawings, the ones it replaces go to a file in
 * the app's folder: an import cannot be undone with Ctrl+Z, and a wrong file
 * would otherwise cost every line on the chart. The newest 20 are kept.
 */
function backupDrawings(bySymbol) {
  const dir = path.join(app.getPath('userData'), 'drawing-backups');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `drawings-${fileStamp()}-${randomUUID().slice(0, 4)}.json`);
  fs.writeFileSync(file, JSON.stringify(drawingFile.buildDrawingFile(bySymbol, 'all'), null, 2), 'utf8');
  const old = fs
    .readdirSync(dir)
    .filter((name) => /^drawings-.*\.json$/.test(name))
    .sort()
    .slice(0, -20);
  for (const name of old) {
    try {
      fs.unlinkSync(path.join(dir, name));
    } catch {
      /* a backup we could not delete is only clutter */
    }
  }
  return file;
}

/** One symbol's drawings to a file, or every symbol's when `symbol` is null. */
ipcMain.handle('drawings:export', async (event, { symbol = null } = {}) => {
  const bySymbol = store.getAllDrawings(symbol);
  const data = drawingFile.buildDrawingFile(bySymbol, symbol ? 'symbol' : 'all');
  const count = Object.values(data.symbols).reduce((n, entry) => n + drawingFile.countDrawings(entry), 0);
  if (!count) return { empty: true };
  const res = await dialog.showSaveDialog(windows.windowFromEvent(event), {
    title: symbol ? t('匯出 {symbol} 的繪圖', { symbol: String(symbol).toUpperCase() }) : t('匯出所有幣種的繪圖'),
    defaultPath: path.join(
      app.getPath('documents'),
      `tapecard-drawings-${symbol ? String(symbol).toUpperCase() : 'all'}-${fileStamp()}.json`
    ),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (res.canceled || !res.filePath) return { canceled: true };
  fs.writeFileSync(res.filePath, JSON.stringify(data, null, 2), 'utf8');
  return { path: res.filePath, count, symbols: Object.keys(data.symbols).length };
});

const DRAWING_FILE_ERRORS = {
  'not-json': () => t('這不是 JSON 檔案，或內容已經損壞'),
  'not-drawings': () => t('這個 JSON 不是 TapeCard 的繪圖檔（找不到 symbols）'),
  'newer-version': () => t('這個繪圖檔是較新版本的 TapeCard 匯出的，請先更新這台電腦的 TapeCard'),
  'too-big': () => t('檔案太大，不像是繪圖檔'),
};

/**
 * Load a drawings file. 'merge' adds what is not already drawn; 'replace'
 * makes the file the drawings: the symbols in it lose their current ones,
 * and a file of every symbol replaces every symbol's. A replace asks first
 * and backs up what it replaces.
 */
ipcMain.handle('drawings:import', async (event, { mode = 'merge' } = {}) => {
  const win = windows.windowFromEvent(event);
  const picked = await dialog.showOpenDialog(win, {
    title: mode === 'replace' ? t('載入繪圖檔（覆蓋）') : t('載入繪圖檔（合併）'),
    defaultPath: app.getPath('documents'),
    properties: ['openFile'],
    filters: [
      { name: 'JSON', extensions: ['json'] },
      { name: t('所有檔案'), extensions: ['*'] },
    ],
  });
  if (picked.canceled || !picked.filePaths.length) return { canceled: true };
  const file = picked.filePaths[0];
  let parsed;
  try {
    if (fs.statSync(file).size > 20 * 1024 * 1024) throw new drawingFile.DrawingFileError('too-big');
    parsed = drawingFile.parseDrawingFile(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    const words = err && DRAWING_FILE_ERRORS[err.code];
    return { error: words ? words() : t('讀不到這個檔案') };
  }
  const symbols = Object.keys(parsed.symbols);
  const inFile = symbols.reduce((n, s) => n + drawingFile.countDrawings(parsed.symbols[s]), 0);
  if (!symbols.length) return { error: t('檔案裡沒有任何繪圖') };

  const replace = mode === 'replace';
  // Replacing a file of every symbol clears the symbols it does not list too.
  const targets = replace && parsed.scope === 'all' ? [...new Set([...store.drawingSymbols(), ...symbols])] : symbols;
  let backup = null;
  let removed = 0;
  if (replace) {
    const current = {};
    for (const s of targets) current[s] = store.getDrawings(s);
    removed = Object.values(current).reduce((n, entry) => n + drawingFile.countDrawings(entry), 0);
    if (removed) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: [t('覆蓋'), t('取消')],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        title: t('載入繪圖檔（覆蓋）'),
        message:
          parsed.scope === 'all'
            ? t('會刪除所有幣種目前的 {removed} 個繪圖，換成檔案裡的 {count} 個。', { removed, count: inFile })
            : t('會刪除 {symbols} 目前的 {removed} 個繪圖，換成檔案裡的 {count} 個。', {
                symbols: symbols.join('、'),
                removed,
                count: inFile,
              }),
        detail: t('被刪除的繪圖會先備份到 TapeCard 資料夾的 drawing-backups，可以用「載入（合併）」放回來。'),
      });
      if (response !== 0) return { canceled: true };
      backup = backupDrawings(current);
    }
  }
  let added = 0;
  for (const s of targets) {
    added += store.mergeDrawings(s, parsed.symbols[s] || {}, { replace });
    broadcastDrawings(s);
  }
  return { added, skipped: Math.max(0, inFile - added), removed, symbols, backup };
});

/* -------------------------------------------------------- IPC: windows */

function senderWindow(event) {
  return windows.windowFromEvent(event);
}

ipcMain.handle('window:get-bounds', (event) => {
  const win = senderWindow(event);
  return win && !win.isDestroyed() ? win.getBounds() : null;
});

ipcMain.handle('window:set-size', (event, { width, height } = {}) => {
  const win = senderWindow(event);
  if (!win || win.isDestroyed()) return null;
  const [minW, minH] = win.getMinimumSize();
  const next = {
    width: Math.max(minW, Math.round(width)),
    height: Math.max(minH, Math.round(height)),
  };
  win.setSize(next.width, next.height);
  return win.getBounds();
});

ipcMain.handle('window:set-bounds', (event, bounds = {}) => {
  const win = senderWindow(event);
  if (!win || win.isDestroyed()) return null;
  win.setBounds(store.normalizeBounds({ ...win.getBounds(), ...bounds }));
  return win.getBounds();
});

// The page moving its own window (see attachMoveFallback in renderer/card.js).
// At 125% a position that falls on half a pixel makes setPosition / setBounds
// round the size up, and the window grows a pixel a step. So position and size
// are both kept to whole pixels (multiples of 4 DIP at 125%), the size taken
// once when the drag starts.
const moveSizes = new WeakMap();
function pixelGrid(scale) {
  for (let n = 1; n <= 8; n++) if (Math.abs(n * scale - Math.round(n * scale)) < 1e-6) return n;
  return 1;
}
ipcMain.on('window:move-to', (event, { x, y, start } = {}) => {
  const win = senderWindow(event);
  if (!win || win.isDestroyed() || !Number.isFinite(x) || !Number.isFinite(y)) return;
  const grid = pixelGrid(screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) }).scaleFactor);
  const snap = (v) => Math.round(v / grid) * grid;
  if (start || !moveSizes.has(win)) {
    const { width, height } = win.getBounds();
    moveSizes.set(win, { width: snap(width), height: snap(height) });
  }
  win.setBounds({ x: snap(x), y: snap(y), ...moveSizes.get(win) });
});

ipcMain.handle('window:set-always-on-top', (event, flag) => {
  const win = senderWindow(event);
  if (!win || win.isDestroyed()) return null;
  win.setAlwaysOnTop(!!flag, flag ? 'floating' : 'normal');
  return !!flag;
});

ipcMain.handle('window:set-opacity', (event, value) => {
  const win = senderWindow(event);
  if (!win || win.isDestroyed()) return null;
  const clamped = Math.min(1, Math.max(0.2, Number(value) || 1));
  win.setOpacity(clamped);
  return clamped;
});

ipcMain.handle('window:close', (event, { cardId } = {}) => {
  const win = senderWindow(event);
  if (cardId) {
    windows.removeCard(cardId);
    tray.refresh();
    return true;
  }
  if (win && !win.isDestroyed()) win.hide();
  tray.refresh();
  return true;
});

/**
 * Hover-driven hit-test override while click-through is active, so the unlock
 * affordance stays clickable (spec 4.2). One-way: high frequency, no reply needed.
 */
ipcMain.on('window:set-ignore-mouse', (event, { ignore } = {}) => {
  windows.setIgnoreMouseEventsFor(senderWindow(event), ignore !== false);
});

/* ---------------------------------------------------- IPC: bar cache */

ipcMain.handle('bars:read', (_event, { market, symbol, interval, from, to } = {}) =>
  store.get('cacheBars') === false ? [] : barStore.read(symbol, interval, from, to, market)
);

ipcMain.handle('bars:write', (_event, { market, symbol, interval, bars } = {}) =>
  store.get('cacheBars') === false ? 0 : barStore.write(symbol, interval, bars, market)
);

// For a series whose source revises its past: the span ends up holding
// exactly these records. See barStore.replace.
ipcMain.handle('bars:replace', (_event, { market, symbol, interval, from, to, bars } = {}) =>
  store.get('cacheBars') === false ? 0 : barStore.replace(symbol, interval, from, to, bars, market)
);

ipcMain.handle('bars:stats', () => barStore.stats());

ipcMain.handle('bars:clear', (_event, symbol) => barStore.clear(symbol));

/* --------------------------------------------------------- IPC: replay */

replay.register({ windows });

/* ------------------------------------------------- IPC: footprint cache */

// Only the hub collects footprints, so only it reads and writes them.
ipcMain.handle('footprint:read', (_event, { market, symbol, from, to } = {}) =>
  footprintStore.read(symbol, from, to, store.pickMarket(market))
);

ipcMain.handle('footprint:write', (_event, { market, symbol, records } = {}) =>
  footprintStore.write(symbol, records, store.pickMarket(market))
);

/* ------------------------------------------------------- IPC: datafeed */

ipcMain.handle('datafeed:call', async (_event, { market, method, args } = {}) => {
  const ALLOWED = [
    'getHistory',
    'getRange',
    'searchSymbols',
    'getTicker',
    'getFunding',
    'getLongShortRatio',
    'getOpenInterestHist',
    'getLongShortHist',
    'setFootprint',
    'setFlow',
    'setWalls',
    'setLiquidations',
    'setGauge',
    'setCoinbase',
    'coinbaseProduct',
    'coinbaseCandles',
    'venueHistory',
    'getStatus',
    'counterpart',
  ];
  // Answered as {ok, data} or {ok: false, error, kind} (preload turns the
  // latter back into a thrown Error): a rejected handler would have Electron
  // print its own "Error occurred in handler" with a stack for every failed
  // request, and this logs each kind of failure its own way instead.
  if (!ALLOWED.includes(method)) {
    logger.error('feed', `unknown datafeed method: ${method}`);
    return { ok: false, error: `unknown datafeed method: ${method}`, kind: 'unknown' };
  }
  try {
    return { ok: true, data: await hubRequest(store.pickMarket(market), method, args || []) };
  } catch (err) {
    logFeedError(method, err);
    return { ok: false, error: err.message, kind: err.kind || 'unknown', status: err.status };
  }
});

/**
 * A failed market-data request, logged by what went wrong. The network ones
 * (an exchange slow or unreachable, a rate limit) are warnings, and repeats
 * within a minute are counted, not written; an IP ban is an error; anything
 * without a known kind is a bug and goes with its stack.
 */
function logFeedError(method, err) {
  const what = `${method}: ${err.message}`;
  switch (err.kind) {
    case 'timeout':
    case 'network':
    case 'server':
      logger.warn('feed', what);
      break;
    case 'rate-limit':
      logger.warn('feed', `${what} -- too many requests; the exchange asks to back off`);
      break;
    case 'banned':
      logger.error('feed', `${what} -- the exchange has blocked this IP for a while`);
      break;
    case 'http':
    case 'bad-response':
      logger.warn('feed', what);
      break;
    default:
      logger.error('feed', `unexpected error in ${what}`, err.hubStack || err.stack);
  }
}

/*
 * OKX's open-interest history, for the hub. The endpoint sends no CORS
 * header, so the hub (on app://) cannot read it with fetch; the main process
 * is not held to CORS. One fixed URL, a validated instrument and time: this
 * is not a general fetch.
 */
ipcMain.handle('hub:okx-oi', async (_event, { instId, end } = {}) => {
  if (!/^[A-Z0-9]{1,20}-USDT-SWAP$/.test(String(instId))) throw new Error('bad instId');
  const endMs = Math.floor(Number(end));
  if (!Number.isFinite(endMs) || endMs <= 0) throw new Error('bad end');
  const url =
    'https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-history' +
    `?instId=${instId}&period=5m&limit=100&end=${endMs}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  // {ok, data} or {ok: false, error, kind}, as datafeed:call: preload rethrows.
  const fail = (kind, error) => {
    logger.warn('feed', `OKX open interest: ${error}`);
    return { ok: false, kind, error };
  };
  try {
    let res;
    try {
      res = await net.fetch(url, { signal: controller.signal });
    } catch (err) {
      if (err && err.name === 'AbortError') return fail('timeout', t('OKX 請求逾時（15 秒沒有回應）：{path}', { path: '/api/v5/rubik/stat/contracts/open-interest-history' }));
      return fail('network', t('無法連線到 OKX：{error}', { error: (err && err.message) || String(err) }));
    }
    if (res.status === 429) return fail('rate-limit', t('OKX 請求太頻繁，暫時被限制（429）'));
    if (!res.ok) return fail(res.status >= 500 ? 'server' : 'http', `OKX ${res.status}`);
    try {
      return { ok: true, data: await res.json() };
    } catch {
      return fail('bad-response', t('OKX 回傳的資料無法解析'));
    }
  } finally {
    clearTimeout(timer);
  }
});

ipcMain.on('datafeed:subscribe', (event, { subId, market, symbol, interval } = {}) => {
  sendHub('hub:subscribe', {
    subId,
    market: store.pickMarket(market),
    symbol,
    interval,
    ownerId: event.sender.id,
  });
});

ipcMain.on('datafeed:unsubscribe', (event, { subId, market } = {}) => {
  sendHub('hub:unsubscribe', { subId, market: store.pickMarket(market), ownerId: event.sender.id });
});

/* -------------------------------------------------------- IPC: trading */

/*
 * Every trading call answers {ok, data} or {ok: false, error}. A thrown error
 * would reach the renderer as "Error invoking remote method 'trading:place':
 * Error: ..." -- the user should read why an order failed, not that.
 */
function tradingHandle(channel, fn) {
  ipcMain.handle(channel, async (event, payload = {}) => {
    try {
      return { ok: true, data: await fn(event, payload) };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });
}

tradingHandle('trading:status', () => trading.status());
tradingHandle('trading:watch', (event, { symbol, owner }) => trading.watch(event.sender, symbol, owner));
tradingHandle('trading:unwatch', (event, { owner }) => trading.unwatch(event.sender, owner));
tradingHandle('trading:preview', (_e, req) => trading.preview(req));
tradingHandle('trading:place', (_e, req) => trading.placeOrder(req));
tradingHandle('trading:cancel', (_e, req) => trading.cancel(req));
tradingHandle('trading:close', (_e, req) => trading.closePosition(req));
tradingHandle('trading:reverse', (_e, req) => trading.reversePosition(req));
tradingHandle('trading:tpsl', (_e, req) => trading.setTpsl(req));
tradingHandle('trading:modify', (_e, req) => trading.modifyOrderPrice(req));
tradingHandle('trading:pending', (_e, req) => trading.updatePending(req));
tradingHandle('trading:set-env', (_e, { env, confirmLive }) => trading.setEnv(env, { confirmLive }));
tradingHandle('trading:set-keys', (_e, { env, apiKey, secret }) => trading.setCredentials(env, apiKey, secret));
/**
 * Self-generated key: the private key is chosen in a dialog and read here, in
 * the main process. The renderer sends only the API key, and never sees the
 * file's contents -- not even in transit.
 */
tradingHandle('trading:set-key-file', async (event, { env, apiKey }) => {
  const win = windows.windowFromEvent(event);
  const picked = await dialog.showOpenDialog(win, {
    title: t('選擇私鑰檔案（-----BEGIN PRIVATE KEY-----）'),
    properties: ['openFile'],
    filters: [
      { name: t('私鑰 (.pem / .key)'), extensions: ['pem', 'key', 'txt'] },
      { name: t('所有檔案'), extensions: ['*'] },
    ],
  });
  if (picked.canceled || !picked.filePaths.length) return { canceled: true };
  const file = picked.filePaths[0];
  // A PEM private key is a few KB at most; anything bigger is not one.
  if (fs.statSync(file).size > 16 * 1024) throw new Error(t('這個檔案太大，不是私鑰檔案'));
  return trading.setPrivateKey(env, apiKey, fs.readFileSync(file, 'utf8'));
});
tradingHandle('trading:clear-keys', (_e, { env }) => trading.clearCredentials(env));
tradingHandle('trading:leverage', (_e, { symbol }) => trading.getLeverage(symbol));
tradingHandle('trading:set-leverage', (_e, { symbol, leverage }) => trading.setSymbolLeverage(symbol, leverage));
tradingHandle('trading:one-way', () => trading.setOneWay());
tradingHandle('trading:default-notional', (_e, { value }) => trading.setDefaultNotional(value));
tradingHandle('trading:stop-options', (_e, opts) => trading.setStopOptions(opts || {}));
tradingHandle('paper:reset', (_e, { capital, makerFee, takerFee }) => trading.paperReset(capital, { makerFee, takerFee }));
tradingHandle('paper:fees', (_e, { makerFee, takerFee }) => trading.paperSetFees({ makerFee, takerFee }));
tradingHandle('paper:journal', () => paper.journal());
ipcMain.handle('app:open-guide', () => {
  windows.openGuide();
  return true;
});
tradingHandle('paper:open-journal', () => {
  windows.openJournal();
  return true;
});
tradingHandle('paper:export-csv', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const stamp = new Date().toISOString().slice(0, 10);
  const res = await dialog.showSaveDialog(win, {
    title: t('匯出模擬交易紀錄'),
    defaultPath: t('模擬交易紀錄-{stamp}.csv', { stamp }),
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  });
  if (res.canceled || !res.filePath) return { canceled: true };
  fs.writeFileSync(res.filePath, paper.historyCsv(), 'utf8');
  return { path: res.filePath };
});
tradingHandle('trading:test', () => trading.test());

/* ------------------------------------------------------------ lifecycle */

app.on('browser-window-created', (_event, win) => {
  const wcId = win.webContents.id;

  if (windows.state.isDev || windows.state.traceWindows) {
    // Surface renderer logs in the terminal; without this a failed module
    // import in a frameless transparent window is completely silent.
    win.webContents.on('console-message', (...args) => {
      const details = args[1] && typeof args[1] === 'object' ? args[1] : null;
      const message = details ? details.message : args[2];
      const source = details ? details.sourceId : args[4];
      const line = details ? details.lineNumber : args[3];
      console.log(`[renderer:${wcId}] ${message}  (${source}:${line})`);
    });
    win.webContents.on('did-fail-load', (_e, code, desc, url) => {
      logger.error('renderer', `window ${wcId} failed to load: ${code} ${desc} ${url}`);
    });
    win.webContents.on('preload-error', (_e, preloadPath, error) => {
      logger.error('renderer', `window ${wcId} preload error ${preloadPath}: ${error && error.message}`, error && error.stack);
    });
  }

  // Release the hub's subscriptions for a renderer that has gone away, so a
  // closed card stops costing us a Binance stream. On quit there is nothing to
  // reclaim -- the hub is being torn down in the same breath -- and asking it
  // to would only race its teardown.
  win.webContents.once('destroyed', () => {
    if (windows.state.quitting) return;
    sendHub('hub:release-owner', { ownerId: wcId });
  });

  // Cards are chrome-less widgets: block any navigation or popup.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
});

app.whenReady().then(() => {
  /*
   * A second instance has already handed off to the first via `second-instance`
   * and is on its way out. `app.quit()` does not stop this handler from
   * running, so without this guard the doomed process still registers the
   * global shortcuts, opens the Chromium cache and builds a tray -- all of
   * which the live instance already owns. The user sees a wall of
   * "failed to bind: taken" and "Unable to move the cache (0x5)" and no chart,
   * which reads like a GPU fault and is really just two instances colliding.
   */
  if (!gotLock) return;

  protocolSetup.registerHandler();
  // Before any window opens, so the hub's first request already uses it.
  secureDns.apply(store.getGlobalPrefs().secureDns);

  // The paper exchange runs whether or not it is the selected environment:
  // its stops and limit orders must keep working, as Binance's would.
  paper.init(app.getPath('userData'));
  let journalTimer = null;
  paper.onChange(() => {
    clearTimeout(journalTimer);
    journalTimer = setTimeout(() => windows.sendToJournal('paper:changed', {}), 400);
  });

  windows.bootstrap();
  tray.create();

  const result = shortcuts.register({
    onToggleShow: () => {
      windows.toggleShowAll('show/hide shortcut');
      tray.refresh();
    },
    onToggleClickThrough: () => {
      windows.toggleClickThrough();
      tray.refresh();
    },
  });

  for (const [name, r] of Object.entries(result)) {
    if (!r.ok) console.warn(`[shortcuts] failed to bind ${name}: ${r.reason}`);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) windows.bootstrap();
    else windows.showAll('app activate');
  });
});

// The tray keeps the app alive after the last card is closed.
app.on('window-all-closed', () => {
  // Intentionally empty: quitting is a tray/shortcut decision, not a window one.
});

app.on('before-quit', () => {
  trading.shutdown();
  paper.shutdown();
  windows.shutdown();
  shortcuts.unregisterAll();
  tray.destroy();
});
