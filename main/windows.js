'use strict';

/**
 * Window / card lifecycle for both display modes (spec 4).
 *
 *   Float mode  -> one frameless transparent BrowserWindow per card.
 *   Board mode  -> one frameless transparent window hosting a CSS grid of cards.
 *
 * A third, permanently hidden "hub" window exists in both modes. It owns the
 * single Binance WebSocket connection shared by every card (spec 6 / 10);
 * card renderers reach it through IPC instead of opening their own sockets.
 */

const path = require('path');
const { BrowserWindow, screen } = require('electron');
const store = require('./store');
const { url } = require('./protocol');
const { t } = require('./i18n');

const PRELOAD = path.join(__dirname, '..', 'preload', 'preload.js');

const state = {
  hub: null,
  cards: new Map(), // cardId -> BrowserWindow
  board: null,
  journal: null,
  guide: null,
  replay: null,
  allHidden: false,
  clickThrough: false,
  // Set by shutdown(). Teardown fires the same events as a user closing one
  // card, and those handlers must not start work the process will not survive.
  quitting: false,
  isDev: process.argv.includes('--dev'),
  /** `--trace-windows`: log every window event, to diagnose a card that vanishes. */
  traceWindows: process.argv.includes('--trace-windows') || process.env.STOCKCARD_TRACE === '1',
  openDevTools: process.argv.includes('--devtools'),
};

const boundsTimers = new Map();

/**
 * How often to shove the pinned cards back to the front of the topmost band.
 * Long enough to be invisible in a profiler, short enough that a card buried by
 * a full-screen app is back within a few seconds rather than lost for good.
 */
const ON_TOP_REASSERT_MS = 3000;
let onTopTimer = null;

/* ------------------------------------------------------------- helpers */

/**
 * A card window must never stay minimized.
 *
 * Cards are `skipTaskbar`, so a minimized one has no taskbar button to click
 * it back with -- it is simply gone. And they are not minimizable from our own
 * UI, but Windows will still minimize them on request from outside: Win+M,
 * another app's "minimize all", some full-screen video players. The on-top
 * watchdog cannot see it either, since a minimized window still reports
 * itself visible and on top. So undo it the moment it happens.
 *
 * showInactive, not restore: restore() activates the window and would pull
 * focus off whatever the user is doing -- which is watching the video.
 */
function keepUnminimized(win) {
  win.on('minimize', () => {
    if (state.quitting || state.allHidden) return;
    console.log('[visibility] a card was minimized from outside; restoring it');
    // After the minimize has finished, or Windows finishes it on top of us.
    setImmediate(() => {
      if (!win.isDestroyed() && win.isMinimized()) win.showInactive();
    });
  });
}

/**
 * A card or board window is only ever closed by the app itself.
 *
 * Our own close paths (the card's ×, the tray, mode switches) all destroy()
 * the window, which never emits 'close'. So a 'close' event comes from outside:
 * most often "Close window" on the taskbar button an alert flash gives a card
 * for a while, or Alt+F4. Letting it through would take the card off screen
 * while the store still lists it -- gone now, back at the next launch. The user
 * was dismissing the alert, so treat it as that and keep the card.
 *
 * Quitting still closes everything, and so does Windows ending the session.
 */
function refuseOutsideClose(win) {
  win.on('session-end', () => {
    state.quitting = true;
  });
  win.on('close', (event) => {
    if (state.quitting) return;
    event.preventDefault();
    console.log('[visibility] a close request from outside was turned into dismissing the alert');
    stopFlash(win);
  });
}

/**
 * Diagnostic trail for "the card vanished": which of the ways a window can
 * leave the screen actually happened, in order. Off unless asked for.
 */
function traceWindow(win, label) {
  if (!state.traceWindows) return;
  const t0 = Date.now();
  const log = (what) => {
    if (win.isDestroyed()) return;
    const b = win.getBounds();
    console.log(
      `[trace ${label} +${Date.now() - t0}ms] ${what}  visible=${win.isVisible()} minimized=${win.isMinimized()} ` +
        `onTop=${win.isAlwaysOnTop()} focused=${win.isFocused()} opacity=${win.getOpacity()} ` +
        `bounds=${b.x},${b.y} ${b.width}x${b.height}`
    );
  };
  for (const name of ['focus', 'blur', 'show', 'hide', 'minimize', 'restore', 'moved', 'resized', 'always-on-top-changed']) {
    win.on(name, (_e, extra) => log(extra === undefined ? name : `${name} ${extra}`));
  }
  win.webContents.on('render-process-gone', (_e, details) => log(`render-process-gone ${details.reason}`));
  win.webContents.on('unresponsive', () => log('unresponsive'));
  win.webContents.on('responsive', () => log('responsive'));
}

/**
 * Clicking a pinned card can leave it *under* the window that had focus.
 *
 * Seen with VS Code maximized on the same monitor: the click activates the
 * card and, in the same moment, VS Code lands above it in the z-order -- a
 * non-topmost window above a topmost one. Every flag still reads right
 * (visible, topmost, not minimized), so nothing in Electron notices; only the
 * watchdog's moveTop, up to 3s later, put the card back. Do the same repair
 * on activation, a few times over, since the reorder lands after it.
 */
const ACTIVATION_REPAIR_DELAYS_MS = [0, 120, 400, 1000];

function keepOnTopWhenActivated(win) {
  win.on('focus', () => {
    if (!wantsOnTop(win)) return;
    for (const delay of ACTIVATION_REPAIR_DELAYS_MS) {
      setTimeout(() => {
        if (state.quitting || state.allHidden || win.isDestroyed() || !win.isVisible()) return;
        win.setAlwaysOnTop(true, 'floating');
        win.moveTop();
      }, delay);
    }
  });
}

/** Minimized or hidden while the app thinks it is showing: not on screen. */
function isMissing(win) {
  return win.isMinimized() || !win.isVisible();
}

function baseWebPreferences() {
  return {
    preload: PRELOAD,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    backgroundThrottling: false,
    spellcheck: false,
  };
}

function debouncePersist(key, fn, delay = 500) {
  clearTimeout(boundsTimers.get(key));
  boundsTimers.set(key, setTimeout(fn, delay));
}

function flushPersistTimers() {
  for (const [, timer] of boundsTimers) clearTimeout(timer);
  boundsTimers.clear();
}

/**
 * A window is only safe to send to while *both* halves are alive.
 *
 * `win.isDestroyed()` is not enough: on quit Electron tears the webContents
 * down first and the BrowserWindow only emits `closed` afterwards, so there is
 * a window where the wrapper still looks healthy and `webContents.send()`
 * throws "Object has been destroyed". Card teardown emits IPC in exactly that
 * gap, which is what crashed the main process on exit.
 */
function canSend(win) {
  return !!win && !win.isDestroyed() && !!win.webContents && !win.webContents.isDestroyed();
}

/** Every window that hosts card UI (i.e. everything except the hidden hub). */
function contentWindows() {
  const list = [...state.cards.values()];
  if (state.board) list.push(state.board);
  return list.filter((w) => w && !w.isDestroyed());
}

/**
 * Reload every window with text in it (cards, the board, the journal) -- a
 * language switch. The hub keeps running: it shows nothing, and reloading it
 * would drop every market connection.
 */
function reloadContent() {
  for (const win of [...contentWindows(), state.journal, state.guide, state.replay]) {
    if (canSend(win)) win.webContents.reload();
  }
}

function broadcast(channel, payload) {
  for (const win of contentWindows()) {
    if (canSend(win)) win.webContents.send(channel, payload);
  }
}

function sendToHub(channel, payload) {
  if (canSend(state.hub)) state.hub.webContents.send(channel, payload);
}

function sendToWebContents(id, channel, payload) {
  for (const win of [...contentWindows(), state.hub]) {
    if (canSend(win) && win.webContents.id === id) {
      win.webContents.send(channel, payload);
      return true;
    }
  }
  return false;
}

function windowForCard(cardId) {
  const win = state.cards.get(cardId);
  return win && !win.isDestroyed() ? win : null;
}

/** Resolve the window a renderer IPC message came from. */
function windowFromEvent(event) {
  return BrowserWindow.fromWebContents(event.sender) || null;
}

/* ----------------------------------------------------------------- hub */

function createHub() {
  if (state.hub && !state.hub.isDestroyed()) return state.hub;

  const hub = new BrowserWindow({
    width: 480,
    height: 320,
    show: false,
    frame: false,
    skipTaskbar: true,
    webPreferences: baseWebPreferences(),
  });

  hub.loadURL(url('hub.html'));
  hub.on('closed', () => {
    state.hub = null;
  });

  state.hub = hub;
  return hub;
}

/* --------------------------------------------------------- card windows */

/**
 * Where a card's window is to be remembered: the full card's bounds, or the
 * spot its compact form sits in.
 */
function cardGeometry(card, win) {
  const b = win.getBounds();
  if (card.compact === 'off') return { bounds: b };
  return { compactPos: { ...card.compactPos, [card.compact]: { x: b.x, y: b.y } } };
}

function saveCardGeometry(cardId, win) {
  const card = store.getCard(cardId);
  if (card && win && !win.isDestroyed()) store.updateCard(cardId, cardGeometry(card, win));
}

/** Size a card's window for its form: full, or a compact one of fixed size. */
function applyCardForm(win, card) {
  const compact = store.compactBounds(card);
  if (compact) {
    // The minimum first: the full card's would hold the window open.
    win.setMinimumSize(compact.width, compact.height);
    win.setBounds(compact);
    win.setResizable(false);
  } else {
    win.setResizable(true);
    win.setBounds(store.normalizeBounds(card.bounds));
    win.setMinimumSize(store.CARD_MIN_WIDTH, store.CARD_MIN_HEIGHT);
  }
}

function createCardWindow(card) {
  const existing = windowForCard(card.id);
  if (existing) return existing;

  const compact = store.compactBounds(card);
  const bounds = compact || store.normalizeBounds(card.bounds);

  const win = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: card.alwaysOnTop !== false,
    resizable: !compact,
    // Transparent windows cannot be maximized on Windows (spec 4.2 caveat).
    maximizable: false,
    // No taskbar button means no way back from a minimize; see keepUnminimized.
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    minWidth: compact ? compact.width : store.CARD_MIN_WIDTH,
    minHeight: compact ? compact.height : store.CARD_MIN_HEIGHT,
    show: false,
    hasShadow: false,
    webPreferences: baseWebPreferences(),
  });

  win.setMenu(null);
  keepUnminimized(win);
  refuseOutsideClose(win);
  traceWindow(win, `card ${card.symbol}`);
  keepOnTopWhenActivated(win);
  if (card.alwaysOnTop !== false) win.setAlwaysOnTop(true, 'floating');
  if (card.windowOpacity < 1) win.setOpacity(card.windowOpacity);

  win.loadURL(url('card.html', { cardId: card.id }));

  win.once('ready-to-show', () => {
    if (!state.allHidden) win.showInactive();
    if (state.clickThrough) applyClickThroughTo(win, true);
    if (state.openDevTools) win.webContents.openDevTools({ mode: 'detach' });
  });

  const persistBounds = () => {
    if (win.isDestroyed()) return;
    debouncePersist('card:' + card.id, () => saveCardGeometry(card.id, win));
  };
  win.on('move', persistBounds);
  win.on('resize', persistBounds);

  win.on('closed', () => {
    state.cards.delete(card.id);
  });

  state.cards.set(card.id, win);
  return win;
}

function destroyCardWindow(cardId) {
  const win = state.cards.get(cardId);
  state.cards.delete(cardId);
  if (win && !win.isDestroyed()) {
    // Persist the final position before the window goes away.
    clearTimeout(boundsTimers.get('card:' + cardId));
    saveCardGeometry(cardId, win);
    win.destroy();
  }
}

/* ------------------------------------------------------ journal window */

/**
 * The paper account's journal: an ordinary framed window, opened from the
 * settings. Not a card -- it is read, not glanced at -- so it has a title
 * bar, sits in the taskbar, and is not hidden with the cards.
 */
function openJournal() {
  if (state.journal && !state.journal.isDestroyed()) {
    if (state.journal.isMinimized()) state.journal.restore();
    state.journal.show();
    state.journal.focus();
    return state.journal;
  }
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(1100, area.width - 80);
  const height = Math.min(760, area.height - 80);
  const win = new BrowserWindow({
    width,
    height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    minWidth: 520,
    minHeight: 420,
    title: t('模擬交易紀錄'),
    backgroundColor: '#0b0f17',
    autoHideMenuBar: true,
    show: false,
    webPreferences: baseWebPreferences(),
  });
  win.setMenu(null);
  win.loadURL(url('journal.html'));
  win.once('ready-to-show', () => {
    win.show();
    if (state.openDevTools) win.webContents.openDevTools({ mode: 'detach' });
  });
  win.on('closed', () => {
    state.journal = null;
  });
  state.journal = win;
  return win;
}

/* -------------------------------------------------------- guide window */

/**
 * Shortcuts & tips: like the journal, an ordinary framed window -- read,
 * kept beside the cards while learning them, not hidden with them.
 */
function openGuide() {
  if (state.guide && !state.guide.isDestroyed()) {
    if (state.guide.isMinimized()) state.guide.restore();
    state.guide.show();
    state.guide.focus();
    return state.guide;
  }
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(1120, area.width - 80);
  const height = Math.min(720, area.height - 80);
  const win = new BrowserWindow({
    width,
    height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    minWidth: 420,
    minHeight: 360,
    title: t('快捷鍵與提示'),
    backgroundColor: '#0b0f17',
    autoHideMenuBar: true,
    show: false,
    webPreferences: baseWebPreferences(),
  });
  win.setMenu(null);
  win.loadURL(url('guide.html'));
  win.once('ready-to-show', () => {
    win.show();
    if (state.openDevTools) win.webContents.openDevTools({ mode: 'detach' });
  });
  win.on('closed', () => {
    state.guide = null;
  });
  state.guide = win;
  return win;
}

function sendToJournal(channel, payload) {
  if (canSend(state.journal)) state.journal.webContents.send(channel, payload);
}

/* ------------------------------------------------------- replay window */

/** Bar replay: an ordinary framed window like the two above, and apart from the live cards. */
function openReplay() {
  if (state.replay && !state.replay.isDestroyed()) {
    if (state.replay.isMinimized()) state.replay.restore();
    state.replay.show();
    state.replay.focus();
    return state.replay;
  }
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(1280, area.width - 80);
  const height = Math.min(800, area.height - 80);
  const win = new BrowserWindow({
    width,
    height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    minWidth: 640,
    minHeight: 460,
    title: t('K 棒復盤'),
    backgroundColor: '#0b0f17',
    autoHideMenuBar: true,
    show: false,
    webPreferences: baseWebPreferences(),
  });
  win.setMenu(null);
  win.loadURL(url('replay.html'));
  win.once('ready-to-show', () => {
    win.show();
    if (state.openDevTools) win.webContents.openDevTools({ mode: 'detach' });
  });
  win.on('closed', () => {
    state.replay = null;
  });
  state.replay = win;
  return win;
}

function sendToReplay(channel, payload) {
  if (canSend(state.replay)) state.replay.webContents.send(channel, payload);
}

/* -------------------------------------------------------- board window */

function createBoardWindow() {
  if (state.board && !state.board.isDestroyed()) return state.board;

  const board = store.getBoard();
  const area = screen.getPrimaryDisplay().workArea;
  const fallback = {
    width: 720,
    height: 520,
    x: Math.round(area.x + area.width - 760),
    y: Math.round(area.y + 60),
  };
  const bounds = store.normalizeBounds(board.bounds || fallback, {
    minWidth: 320,
    minHeight: 220,
  });

  const win = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: board.alwaysOnTop,
    resizable: true,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    minWidth: 320,
    minHeight: 220,
    show: false,
    hasShadow: false,
    webPreferences: baseWebPreferences(),
  });

  win.setMenu(null);
  keepUnminimized(win);
  refuseOutsideClose(win);
  keepOnTopWhenActivated(win);
  win.setAlwaysOnTop(board.alwaysOnTop, board.alwaysOnTop ? 'floating' : 'normal');
  win.loadURL(url('board.html'));

  win.once('ready-to-show', () => {
    if (!state.allHidden) win.showInactive();
    if (state.clickThrough) applyClickThroughTo(win, true);
    if (state.openDevTools) win.webContents.openDevTools({ mode: 'detach' });
  });

  const persistBounds = () => {
    if (win.isDestroyed()) return;
    debouncePersist('board', () => {
      if (win.isDestroyed()) return;
      store.setBoard({ bounds: win.getBounds() });
    });
  };
  win.on('move', persistBounds);
  win.on('resize', persistBounds);

  win.on('closed', () => {
    state.board = null;
  });

  state.board = win;
  return win;
}

function destroyBoardWindow() {
  const win = state.board;
  state.board = null;
  if (win && !win.isDestroyed()) {
    clearTimeout(boundsTimers.get('board'));
    store.setBoard({ bounds: win.getBounds() });
    win.destroy();
  }
}

/* ---------------------------------------------------------------- modes */

/**
 * Tear down the current mode's windows and build the other one's.
 * Card configuration lives in the store, so nothing is lost either way
 * (acceptance: Float <-> Board round trip must not lose card settings).
 */
function applyMode(mode) {
  const next = mode === 'board' ? 'board' : 'float';
  store.setMode(next);

  if (next === 'board') {
    for (const id of [...state.cards.keys()]) destroyCardWindow(id);
    createBoardWindow();
  } else {
    destroyBoardWindow();
    const cards = store.getCards();
    if (cards.length === 0) {
      addCard();
    } else {
      for (const card of cards) createCardWindow(card);
    }
  }
  broadcast('app:mode', { mode: next });
  return next;
}

function getMode() {
  return store.getMode();
}

function toggleMode() {
  return applyMode(getMode() === 'float' ? 'board' : 'float');
}

/* ------------------------------------------------------- card commands */

function addCard(partial = {}) {
  // A new card is not shown while everything is hidden (ready-to-show checks
  // allHidden), so adding one "did nothing" and read as the app being broken.
  // Whoever adds a card wants to see it: lift the hide first.
  if (state.allHidden) showAll('add card');
  const card = store.addCard(partial);
  if (getMode() === 'float') {
    createCardWindow(card);
  } else {
    const board = createBoardWindow();
    board.webContents.send('cards:changed', store.getCards());
  }
  return card;
}

function removeCard(cardId) {
  destroyCardWindow(cardId);
  store.removeCard(cardId);
  sendToHub('hub:release-owner', { cardId });
  if (state.board && !state.board.isDestroyed()) {
    state.board.webContents.send('cards:changed', store.getCards());
  }
  return store.getCards();
}

/** Applies a settings patch and forwards any window-level side effects. */
function updateCard(cardId, patch) {
  const win = windowForCard(cardId);
  const before = store.getCard(cardId);
  const reform = win && before && 'compact' in patch && patch.compact !== before.compact;
  if (reform) {
    // Remember where the window is in the form it is leaving -- a move or
    // resize still waiting on its debounce would otherwise be lost.
    clearTimeout(boundsTimers.get('card:' + cardId));
    patch = { ...cardGeometry(before, win), ...patch };
  }
  const card = store.updateCard(cardId, patch);
  if (!card) return null;

  if (win) {
    if (reform) applyCardForm(win, card);
    if ('alwaysOnTop' in patch) {
      win.setAlwaysOnTop(card.alwaysOnTop, card.alwaysOnTop ? 'floating' : 'normal');
    }
    if ('windowOpacity' in patch) {
      win.setOpacity(card.windowOpacity);
    }
  }
  return card;
}

/* ------------------------------------------------- visibility / on-top */

/*
 * Hide-all is easy to trigger by accident -- Ctrl+Alt+S is also a common app
 * shortcut (JetBrains IDEs use it for Settings) and a global shortcut swallows
 * it, and a stray left click on the tray icon toggles too. From the outside it
 * looks exactly like the cards crashing, so both directions say so in the log.
 */
function showAll(reason = 'unknown') {
  if (state.allHidden) console.log(`[visibility] showing all cards (${reason})`);
  state.allHidden = false;
  for (const win of contentWindows()) win.showInactive();
  // Ctrl+Alt+S doubles as the manual repair for a buried card, so do not wait
  // for the watchdog's next pass to put it back on top.
  reassertAlwaysOnTop();
  broadcast('app:visibility', { hidden: false });
}

/**
 * Push every pinned card back to the front of the topmost band.
 *
 * Windows has exactly one topmost band -- there is no z-order above
 * HWND_TOPMOST the way macOS has window levels -- so any other app that goes
 * topmost or full-screen lands *above* our cards and simply stays there. Photo
 * viewers and video players do this routinely, which is why it shows up while
 * looking at images. Nothing in Electron notices: the flag was never cleared,
 * `isAlwaysOnTop()` still answers true, the card is just buried. And because
 * cards are `skipTaskbar`, there is no taskbar button to dig one back out with,
 * so "covered" reads as "gone". Re-asserting the position is the only repair.
 */
function reassertAlwaysOnTop() {
  if (state.quitting || state.allHidden) return;
  for (const win of contentWindows()) {
    // Backstop for a minimize the 'minimize' event did not undo.
    if (win.isMinimized()) {
      console.log('[visibility] watchdog found a minimized card; restoring it');
      win.showInactive();
    }
    // Ask the store, not the window. When Windows strips the topmost flag --
    // starting a game does it -- `isAlwaysOnTop()` answers false too, so
    // asking the window skipped exactly the cards this exists to repair.
    if (!wantsOnTop(win) || !win.isVisible()) continue;
    if (!win.isAlwaysOnTop()) console.log('[visibility] Windows dropped always-on-top from a card; restoring it');
    // setAlwaysOnTop repairs the flag in the rarer case Windows really did drop
    // it; moveTop repairs the ordering *within* the band, which is the common
    // one. Neither subsumes the other.
    if (state.traceWindows) console.log('[trace watchdog] re-asserting on-top + moveTop');
    win.setAlwaysOnTop(true, 'floating');
    win.moveTop();
  }
}

/** Whether the user pinned this window, per the store -- the window may have lost it. */
function wantsOnTop(win) {
  if (win === state.board) return store.getBoard().alwaysOnTop;
  for (const [cardId, cardWin] of state.cards) {
    if (cardWin !== win) continue;
    const card = store.getCard(cardId);
    return !!card && card.alwaysOnTop !== false;
  }
  return false;
}

function startAlwaysOnTopWatch() {
  if (onTopTimer) return;
  onTopTimer = setInterval(reassertAlwaysOnTop, ON_TOP_REASSERT_MS);
}

function stopAlwaysOnTopWatch() {
  clearInterval(onTopTimer);
  onTopTimer = null;
}

function hideAll(reason = 'unknown') {
  console.log(`[visibility] all cards hidden (${reason}); Ctrl+Alt+S or the tray icon brings them back`);
  state.allHidden = true;
  for (const win of contentWindows()) win.hide();
  broadcast('app:visibility', { hidden: true });
}

/**
 * Show if anything is off screen, hide only if everything is showing.
 *
 * A plain flip on `allHidden` got this backwards exactly when it mattered: with
 * a card vanished (minimized from outside) the app still believed it was
 * showing, so the first press *hid* everything, nothing visibly changed, and
 * the shortcut read as broken. Whoever presses it while a card is missing
 * wants it back.
 */
function toggleShowAll(reason) {
  const missing = contentWindows().some(isMissing);
  if (state.allHidden || missing) showAll(reason);
  else hideAll(reason);
  return !state.allHidden;
}

function isHidden() {
  return state.allHidden;
}

function setAlwaysOnTopAll(flag) {
  for (const win of contentWindows()) {
    win.setAlwaysOnTop(flag, flag ? 'floating' : 'normal');
  }
  if (getMode() === 'float') {
    for (const card of store.getCards()) store.updateCard(card.id, { alwaysOnTop: flag });
  } else {
    store.setBoard({ alwaysOnTop: flag });
  }
  broadcast('app:always-on-top', { alwaysOnTop: flag });
}

/* ------------------------------------------------------- alert flashing */

const flashing = new Set();

/**
 * Flash the taskbar for an alert: the windows showing that symbol, or every
 * card if none does (the toast says which symbol it was).
 *
 * Cards are skipTaskbar, and a window with no taskbar button has nothing to
 * flash -- so each gets a button for as long as it flashes, and loses it again
 * the moment the user attends to it.
 */
function flashFor({ symbol, market }) {
  let targets;
  if (getMode() === 'board') {
    targets = state.board && !state.board.isDestroyed() ? [state.board] : [];
  } else {
    const showing = [...state.cards].filter(([id]) => {
      const card = store.getCard(id);
      return card && card.symbol === symbol && card.market === market;
    });
    targets = (showing.length ? showing : [...state.cards]).map(([, win]) => win);
  }
  for (const win of targets) {
    if (!win || win.isDestroyed() || flashing.has(win)) continue;
    flashing.add(win);
    win.setSkipTaskbar(false);
    win.flashFrame(true);
    // Clicking a card activates it, which is the acknowledgement.
    win.once('focus', () => stopFlash(win));
  }
}

function stopFlash(win) {
  if (!win || !flashing.has(win)) return;
  flashing.delete(win);
  if (win.isDestroyed()) return;
  win.flashFrame(false);
  win.setSkipTaskbar(true);
}

/* --------------------------------------------------------- click-through */

function applyClickThroughTo(win, enabled) {
  if (!win || win.isDestroyed()) return;
  // `forward: true` keeps mouse move events flowing to the renderer so the
  // "unlock" affordance can re-enable hit testing on hover (spec 4.2).
  win.setIgnoreMouseEvents(enabled, { forward: true });
}

function setClickThrough(enabled) {
  state.clickThrough = !!enabled;
  store.set('clickThrough', state.clickThrough);
  for (const win of contentWindows()) applyClickThroughTo(win, state.clickThrough);
  broadcast('app:click-through', { clickThrough: state.clickThrough });
  return state.clickThrough;
}

function toggleClickThrough() {
  return setClickThrough(!state.clickThrough);
}

function isClickThrough() {
  return state.clickThrough;
}

/**
 * Temporary hit-test override requested by a renderer: while the pointer is
 * over an interactive affordance we must stop ignoring mouse events, otherwise
 * the user can never click their way out of click-through mode.
 */
function setIgnoreMouseEventsFor(win, ignore) {
  if (!state.clickThrough || !win || win.isDestroyed()) return;
  applyClickThroughTo(win, ignore);
}

/* ------------------------------------------------------------ bootstrap */

function bootstrap() {
  createHub();
  state.clickThrough = store.get('clickThrough') === true;

  if (getMode() === 'board') {
    createBoardWindow();
  } else {
    const cards = store.getCards();
    if (cards.length === 0) {
      addCard({ symbol: 'BTCUSDT', interval: '1m', chartType: 'candlestick' });
    } else {
      for (const card of cards) createCardWindow(card);
    }
  }

  startAlwaysOnTopWatch();
}

function shutdown() {
  state.quitting = true;
  stopAlwaysOnTopWatch();
  flushPersistTimers();
  // Persist final geometry so the next launch restores exactly what was on screen.
  for (const [id, win] of state.cards) saveCardGeometry(id, win);
  if (state.board && !state.board.isDestroyed()) {
    store.setBoard({ bounds: state.board.getBounds() });
  }
}

module.exports = {
  state,
  bootstrap,
  shutdown,
  createHub,
  createCardWindow,
  createBoardWindow,
  destroyCardWindow,
  destroyBoardWindow,
  applyMode,
  getMode,
  toggleMode,
  addCard,
  removeCard,
  updateCard,
  showAll,
  hideAll,
  toggleShowAll,
  isHidden,
  setAlwaysOnTopAll,
  reassertAlwaysOnTop,
  setClickThrough,
  toggleClickThrough,
  isClickThrough,
  setIgnoreMouseEventsFor,
  flashFor,
  stopFlash,
  broadcast,
  reloadContent,
  sendToHub,
  sendToWebContents,
  windowForCard,
  windowFromEvent,
  contentWindows,
  openJournal,
  openGuide,
  sendToJournal,
  openReplay,
  sendToReplay,
};
