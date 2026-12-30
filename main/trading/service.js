'use strict';

/**
 * Trading on Binance USDⓈ-M perpetuals: one service in the main process.
 *
 * Owns the credentials (via the vault), the REST client and the user-data
 * stream, and keeps a snapshot per symbol -- position, open orders, TP/SL --
 * that it pushes to every card window showing that symbol. Renderers only
 * ever send *intents* (place this, cancel that) and get snapshots back; every
 * order is validated and rounded here, against the exchange's own filters,
 * no matter what the renderer computed.
 *
 * The account runs cross margin in one-way mode (the user's choice).
 *
 * Leverage is per symbol, and Binance is the record of it: the ticket shows
 * the symbol's current leverage as the exchange has it (symbolConfig), and a
 * change is written straight back (POST /leverage). Nothing here overrides it
 * at order time -- what the ticket shows is what the order uses. Each symbol's
 * ceiling comes from its leverage brackets, and falls as the position grows.
 *
 * Testnet first: the default environment is Binance's demo exchange, and
 * switching to live needs an explicit confirmation in the settings.
 *
 * A third environment, paper, needs no key at all: paper.js is a local
 * exchange that answers the FuturesClient's calls against the live market,
 * with a balance the user sets. Everything below runs on it unchanged.
 */

const { webContents } = require('electron');
const { randomUUID } = require('crypto');
const store = require('../store');
const vault = require('./vault');
const rules = require('./rules');
const { FuturesClient, BinanceError, friendly } = require('./client');
const logger = require('../logger');
const { UserStream } = require('./stream');
const paper = require('./paper');
const { t } = require('../i18n');

/** paper first: it is the one that needs nothing set up. */
const ENVS = ['paper', ...vault.ENVS];

const POLL_FAST_MS = 3000; // stream down: polling is all there is
const POLL_SLOW_MS = 12000; // stream up: polling is only the safety net
const ACCOUNT_MS = 10000;
const LEVERAGE_MIN = 1;
const LEVERAGE_MAX = 125;

const DEFAULT_CONFIG = Object.freeze({
  env: 'testnet',
  leverage: 10,
  liveConfirmed: false,
  pending: {},
  defaultNotional: null,
  stopTrigger: 'CONTRACT_PRICE',
  priceProtect: false,
});
/** What a TP/SL watches: the last trade (as the Binance app does by default) or the mark. */
const STOP_TRIGGERS = ['CONTRACT_PRICE', 'MARK_PRICE'];

/* ------------------------------------------------------------------ state */

const state = {
  client: null,
  stream: null,
  env: null,
  connection: 'idle', // idle | connecting | ready | error
  error: '',
  streamState: 'off',
  oneWay: null,
  rules: new Map(), // symbol -> parsed filters
  brackets: new Map(), // symbol -> maintenance brackets
  symbolConfig: new Map(), // symbol -> {leverage, marginType}
  snapshots: new Map(), // symbol -> last snapshot
  account: null,
  watchers: new Map(), // webContents id -> Set(symbol)
  pollTimer: null,
  accountTimer: null,
  refreshQueued: new Map(),
  busy: new Set(), // symbols with an order action in flight
  flipCleared: new Set(), // reversal orders whose old-side stops are already gone
};

function config() {
  const raw = store.get('trading') || {};
  return {
    env: ENVS.includes(raw.env) ? raw.env : DEFAULT_CONFIG.env,
    leverage: clampLeverage(raw.leverage),
    liveConfirmed: raw.liveConfirmed === true,
    pending: raw.pending && typeof raw.pending === 'object' ? raw.pending : {},
    // USDT the order ticket opens with, every symbol alike; null for none.
    defaultNotional: Number(raw.defaultNotional) > 0 ? Number(raw.defaultNotional) : null,
    stopTrigger: STOP_TRIGGERS.includes(raw.stopTrigger) ? raw.stopTrigger : DEFAULT_CONFIG.stopTrigger,
    priceProtect: raw.priceProtect === true,
  };
}

function saveConfig(patch) {
  store.set('trading', { ...config(), ...patch });
}

function clampLeverage(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_CONFIG.leverage;
  return Math.min(LEVERAGE_MAX, Math.max(LEVERAGE_MIN, n));
}

/* --------------------------------------------------------------- outbound */

function send(wc, channel, payload) {
  if (wc && !wc.isDestroyed()) wc.send(channel, payload);
}

/** Every window with a card watching a symbol (a board window counts once). */
function allWatchers() {
  const ids = new Set([...state.watchers.values()].map((w) => w.wcId));
  return [...ids].map((id) => webContents.fromId(id)).filter(Boolean);
}

/** Status goes to every window, not just watchers: a spot card's settings show it too. */
function broadcastStatus() {
  const payload = status();
  for (const wc of webContents.getAllWebContents()) send(wc, 'trading:status', payload);
}

function notice(level, text, symbol = null) {
  const line = `${text}${symbol ? ` (${symbol})` : ''}`;
  // What the card says goes to the log too; an error or a warning to the file.
  if (level === 'error') logger.error('trading', line);
  else if (level === 'warn') logger.warn('trading', line);
  else console.log(`[trading] ${level}: ${line}`);
  for (const wc of allWatchers()) send(wc, 'trading:notice', { level, text, symbol, at: Date.now() });
}

/**
 * A background trading request failed (a refresh, a guard): logged by what
 * went wrong. Binance slow or unreachable is a warning, and repeats within a
 * minute are counted rather than written; Binance refusing with a code is a
 * warning with the code; an IP ban an error; anything that is not a
 * BinanceError at all is a bug, with its stack. The request's query (with
 * its signature) is never on the error -- only the path.
 */
function logTradingError(what, symbol, err) {
  const where = `${what} ${symbol || ''}`.trim();
  if (!(err instanceof BinanceError)) {
    logger.error('trading', `unexpected error in ${where}: ${(err && err.message) || err}`, err && err.stack);
    return;
  }
  const path = err.path ? ` ${err.path}` : '';
  switch (err.kind) {
    case 'timeout':
      logger.warn('trading', `${where} failed: Binance did not answer within 10 s${path}`);
      break;
    case 'network':
      logger.warn('trading', `${where} failed: no connection to Binance (${err.causeCode || err.message})${path}`);
      break;
    case 'rate-limit':
      logger.warn('trading', `${where} failed: too many requests (429), Binance asks to back off${path}`);
      break;
    case 'banned':
      logger.error('trading', `${where} failed: Binance has blocked this IP for a while (418)${path}`);
      break;
    case 'server':
      logger.warn('trading', `${where} failed: Binance server error (${err.status})${path}`);
      break;
    default:
      logger.warn('trading', `${where} failed: ${friendly(err)} [HTTP ${err.status}]${path}`);
  }
}

/* ------------------------------------------------------- fill alerts */

/** Fills this close together are one alert: a split order fills as several at once. */
const FILL_GATHER_MS = 1200;
let fillListener = null;
const fillBatches = new Map();
/** Orders already announced as part-filled, so a slow fill is one alert, not many. */
const partAnnounced = new Set();

/** Main hands this on to the desktop alert: a resting order filled, or a TP/SL went off. */
function onFill(cb) {
  fillListener = cb;
}

function gatherFill(key, symbol, merge) {
  let batch = fillBatches.get(key);
  if (!batch) {
    batch = { symbol, count: 0, qty: 0, cost: 0 };
    fillBatches.set(key, batch);
    setTimeout(() => {
      fillBatches.delete(key);
      if (fillListener) fillListener(batch);
    }, FILL_GATHER_MS);
  }
  merge(batch);
}

/**
 * Only orders that were waiting on the book: a limit filled as maker. One
 * that filled the moment it was sent (a market order, a marketable limit)
 * was watched going in, and the card already says so.
 */
function alertOrderFill(o) {
  if (o.o !== 'LIMIT' || !(o.m === true || o.m === 'true')) return;
  const id = `${o.s}:${o.i}`;
  const partial = o.X === 'PARTIALLY_FILLED';
  if (partial) {
    if (partAnnounced.has(id)) return;
    partAnnounced.add(id);
  } else {
    partAnnounced.delete(id);
  }
  const qty = Number(o.z) || 0;
  const avg = Number(o.ap) || Number(o.L) || 0;
  gatherFill(`${o.s}:${o.S}:${partial ? 'part' : 'full'}`, o.s, (b) => {
    Object.assign(b, { kind: 'limit', side: o.S, partial, reduceOnly: o.R === true || o.R === 'true' });
    b.count += 1;
    b.qty += qty;
    b.cost += qty * avg;
    if (partial) b.orderQty = (b.orderQty || 0) + (Number(o.q) || 0);
  });
}

function publish(symbol) {
  const snap = state.snapshots.get(symbol);
  if (!snap) return;
  const sent = new Set();
  for (const w of state.watchers.values()) {
    if (w.symbol !== symbol || sent.has(w.wcId)) continue;
    sent.add(w.wcId);
    send(webContents.fromId(w.wcId), 'trading:snapshot', snap);
  }
}

/* ----------------------------------------------------------------- status */

function status() {
  const cfg = config();
  return {
    env: cfg.env,
    leverage: cfg.leverage,
    liveConfirmed: cfg.liveConfirmed,
    defaultNotional: cfg.defaultNotional,
    stopTrigger: cfg.stopTrigger,
    priceProtect: cfg.priceProtect,
    keys: { paper: { configured: true, keyTail: '', type: 'paper' }, testnet: vault.describe('testnet'), live: vault.describe('live') },
    paper: cfg.env === 'paper' ? paperBrief() : null,
    connection: state.connection,
    error: state.error,
    stream: state.streamState,
    oneWay: state.oneWay,
    account: state.account ? summarizeAccount(state.account) : null,
  };
}

function summarizeAccount(acc) {
  return {
    walletBalance: Number(acc.totalWalletBalance) || 0,
    availableBalance: Number(acc.availableBalance) || 0,
    marginBalance: Number(acc.totalMarginBalance) || 0,
    unrealized: Number(acc.totalUnrealizedProfit) || 0,
  };
}

/* ------------------------------------------------------------- connection */

function disconnect() {
  clearInterval(state.pollTimer);
  clearInterval(state.accountTimer);
  state.pollTimer = null;
  state.accountTimer = null;
  if (state.stream) state.stream.stop();
  state.stream = null;
  state.client = null;
  state.env = null;
  state.connection = 'idle';
  state.error = '';
  state.streamState = 'off';
  state.oneWay = null;
  state.account = null;
  state.rules.clear();
  state.brackets.clear();
  state.symbolConfig.clear();
  state.snapshots.clear();
}

/** Connect to the configured environment if there is a key for it. Idempotent. */
async function connect() {
  const cfg = config();
  if (cfg.env === 'live' && !cfg.liveConfirmed) return false;
  const isPaper = cfg.env === 'paper';
  const creds = isPaper ? null : vault.get(cfg.env);
  if (!isPaper && !creds) return false;
  if (state.client && state.env === cfg.env && state.connection === 'ready') return true;
  if (state.connecting) return state.connecting;

  disconnect();
  state.env = cfg.env;
  state.connection = 'connecting';
  broadcastStatus();
  state.client = isPaper ? paper.client : new FuturesClient({ env: cfg.env, ...creds });

  state.connecting = (async () => {
    try {
      const client = state.client;
      const [info, mode, account] = await Promise.all([
        client.exchangeInfo(),
        client.positionMode(),
        client.account(),
      ]);
      if (client !== state.client) return false;
      for (const s of info.symbols || []) {
        if (s.contractType && s.contractType !== 'PERPETUAL' && s.contractType !== 'TRADIFI_PERPETUAL') continue;
        const parsed = rules.parseSymbolRules(s);
        if (parsed) state.rules.set(s.symbol, parsed);
      }
      state.oneWay = mode && mode.dualSidePosition === false;
      state.account = account;
      state.connection = 'ready';
      state.error = '';
      const handlers = {
        onEvent: onStreamEvent,
        onState: (s) => {
          state.streamState = s;
          broadcastStatus();
          schedulePolling();
        },
      };
      state.stream = isPaper ? paper.stream(handlers) : new UserStream(client, handlers);
      state.stream.start();
      schedulePolling();
      state.accountTimer = setInterval(refreshAccount, ACCOUNT_MS);
      broadcastStatus();
      for (const symbol of watchedSymbols()) refreshSymbol(symbol);
      if (!state.oneWay) notice('warn', t('帳戶目前是「雙向持倉」，下單前需要切換為單向持倉（設定 → 交易）'));
      return true;
    } catch (err) {
      state.connection = 'error';
      state.error = friendly(err);
      logTradingError('connect', '', err);
      broadcastStatus();
      return false;
    } finally {
      state.connecting = null;
    }
  })();
  return state.connecting;
}

function schedulePolling() {
  clearInterval(state.pollTimer);
  if (!state.client || state.connection !== 'ready') return;
  const every = state.streamState === 'live' ? POLL_SLOW_MS : POLL_FAST_MS;
  state.pollTimer = setInterval(() => {
    for (const symbol of watchedSymbols()) refreshSymbol(symbol);
  }, every);
}

/** Symbols on screen, plus any with a TP/SL waiting on an entry to fill. */
function watchedSymbols() {
  const out = new Set();
  for (const w of state.watchers.values()) out.add(w.symbol);
  const pending = config().pending[state.env] || {};
  for (const p of Object.values(pending)) out.add(p.symbol);
  return out;
}

function onStreamEvent(data) {
  const symbols = new Set();
  if (data.e === 'PAPER_NOTICE') {
    notice(data.level || 'info', data.text, data.s || null);
    return;
  }
  if (data.e === 'ORDER_TRADE_UPDATE' && data.o) {
    symbols.add(data.o.s);
    const o = data.o;
    if (o.X === 'FILLED' || o.X === 'PARTIALLY_FILLED') {
      const side = o.S === 'BUY' ? t('買入') : t('賣出');
      if (o.X === 'FILLED') notice('fill', t('{symbol} {side} {qty} 已成交，均價 {avg}', { symbol: o.s, side, qty: o.z, avg: o.ap }), o.s);
      alertOrderFill(o);
    }
  } else if (data.e === 'ACCOUNT_UPDATE' && data.a) {
    for (const p of data.a.P || []) symbols.add(p.s);
    refreshAccount();
  } else if (data.e === 'ALGO_UPDATE') {
    const o = data.o || data.ao || {};
    if (o.s) symbols.add(o.s);
    if (o.X === 'TRIGGERED' || o.X === 'TRIGGERING') {
      const tp = /TAKE_PROFIT/.test(o.o || '');
      const what = tp ? t('止盈') : t('止損');
      notice('fill', t('{symbol} {what}已觸發', { symbol: o.s, what }), o.s);
      // TRIGGERING then TRIGGERED arrive together: gathered, they are one alert.
      gatherFill(`${o.s}:${tp ? 'tp' : 'sl'}`, o.s, (b) => Object.assign(b, { kind: tp ? 'tp' : 'sl' }));
    } else if (o.X === 'REJECTED') {
      notice(
        'error',
        o.rm ? t('{symbol} 條件單被拒絕：{reason}', { symbol: o.s, reason: o.rm }) : t('{symbol} 條件單被拒絕', { symbol: o.s }),
        o.s
      );
    }
  }
  for (const s of symbols) queueRefresh(s);
}

/** Coalesce a burst of events (a fill is several) into one REST round. */
function queueRefresh(symbol, delay = 150) {
  if (!symbol || state.refreshQueued.has(symbol)) return;
  state.refreshQueued.set(
    symbol,
    setTimeout(() => {
      state.refreshQueued.delete(symbol);
      refreshSymbol(symbol);
    }, delay)
  );
}

async function refreshAccount() {
  if (!state.client || state.connection !== 'ready') return;
  try {
    state.account = await state.client.account();
    broadcastStatus();
  } catch (err) {
    logTradingError('account refresh', '', err); // tried again next tick
  }
}

/* -------------------------------------------------------------- snapshots */

async function ensureSymbolMeta(symbol) {
  const client = state.client;
  if (!state.brackets.has(symbol)) {
    const res = await client.leverageBracket(symbol);
    const entry = Array.isArray(res) ? res.find((r) => r.symbol === symbol) || res[0] : res;
    state.brackets.set(symbol, (entry && entry.brackets) || []);
  }
  if (!state.symbolConfig.has(symbol)) {
    const res = await client.symbolConfig(symbol);
    const entry = Array.isArray(res) ? res.find((r) => r.symbol === symbol) || res[0] : res;
    if (entry) state.symbolConfig.set(symbol, { leverage: Number(entry.leverage), marginType: entry.marginType });
  }
}

function classifyAlgo(a) {
  const type = String(a.orderType || a.type || '');
  return {
    id: String(a.algoId),
    kind: type.startsWith('TAKE_PROFIT') ? 'tp' : 'sl',
    side: a.side,
    trigger: Number(a.triggerPrice),
    qty: Number(a.quantity) || 0,
    closePosition: a.closePosition === true || a.closePosition === 'true',
    reduceOnly: a.reduceOnly === true || a.reduceOnly === 'true',
  };
}

async function refreshSymbol(symbol) {
  const client = state.client;
  if (!client || state.connection !== 'ready' || !state.rules.has(symbol)) return;
  try {
    await ensureSymbolMeta(symbol);
    const [risk, orders, algos] = await Promise.all([
      client.positionRisk(symbol),
      client.openOrders(symbol),
      client.openAlgoOrders(symbol).catch(() => []),
    ]);
    if (client !== state.client) return;
    const rows = Array.isArray(risk) ? risk.filter((p) => p.symbol === symbol) : [];
    const row = rows.find((p) => Number(p.positionAmt) !== 0) || null;
    const cfg = state.symbolConfig.get(symbol) || {};
    const position = row
      ? {
          amt: Number(row.positionAmt),
          entry: Number(row.entryPrice),
          breakEven: Number(row.breakEvenPrice) || Number(row.entryPrice),
          mark: Number(row.markPrice),
          upnl: Number(row.unRealizedProfit),
          liq: Number(row.liquidationPrice) || null,
          notional: Math.abs(Number(row.notional)),
          initialMargin: Number(row.initialMargin) || 0,
          maintMargin: Number(row.maintMargin) || 0,
          leverage: cfg.leverage || null,
          marginType: cfg.marginType || 'CROSSED',
        }
      : null;
    const algoList = (Array.isArray(algos) ? algos : (algos && algos.orders) || [])
      .filter((a) => !a.symbol || a.symbol === symbol)
      .map(classifyAlgo);
    const snap = {
      symbol,
      env: state.env,
      at: Date.now(),
      position,
      orders: (orders || [])
        .filter((o) => o.type === 'LIMIT')
        .map((o) => ({
          id: String(o.orderId),
          side: o.side,
          price: Number(o.price),
          qty: Number(o.origQty),
          filled: Number(o.executedQty),
          reduceOnly: o.reduceOnly === true,
        })),
      tp: algoList.find((a) => a.kind === 'tp') || null,
      sl: algoList.find((a) => a.kind === 'sl') || null,
      algos: algoList,
      pending: pendingFor(symbol),
      leverage: cfg.leverage || null,
      maxLeverage: rules.maxLeverage(state.brackets.get(symbol)),
      rules: state.rules.get(symbol),
    };
    state.snapshots.set(symbol, snap);
    publish(symbol);
    await guardReversals(symbol, snap);
    await settlePending(symbol, snap);
  } catch (err) {
    logTradingError('refresh', symbol, err);
  }
}

/* ------------------------------------------- TP/SL waiting on a limit fill */

function pendingFor(symbol) {
  const pending = config().pending[state.env] || {};
  return Object.entries(pending)
    .filter(([, p]) => p.symbol === symbol)
    .map(([orderId, p]) => ({ orderId, tp: p.tp, sl: p.sl, slAlgo: p.slAlgo || null, reverse: p.reverse || null }));
}

function setPending(orderId, value) {
  const cfg = config();
  const env = { ...(cfg.pending[state.env] || {}) };
  if (value) env[orderId] = value;
  else delete env[orderId];
  saveConfig({ pending: { ...cfg.pending, [state.env]: env } });
}

/**
 * A limit entry with TP/SL attached places the TP/SL only once it fills --
 * a close-position stop sitting there before there is a position would just
 * be rejected or, worse, close whatever *else* is open. Checked on every
 * refresh, so it also catches fills that happened while the app was closed.
 */
async function settlePending(symbol, snap) {
  for (const p of snap.pending) {
    if (snap.orders.some((o) => o.id === p.orderId)) continue; // still working
    let order;
    try {
      order = await state.client.getOrder(symbol, p.orderId);
    } catch (err) {
      logTradingError('order check', symbol, err); // tried again next refresh
      continue;
    }
    const filled = Number(order.executedQty) > 0;
    const done = ['FILLED', 'CANCELED', 'EXPIRED', 'REJECTED'].includes(order.status);
    if (!done) continue;
    setPending(p.orderId, null);
    state.flipCleared.delete(p.orderId);
    if (p.reverse) {
      if (p.reverse.split) await settleSplitReversal(symbol, p, order);
      else if (filled && snap.position) await settleReversal(symbol, snap, p);
      continue;
    }
    // A stop put on Binance with the order (armStop) is already there.
    const armed = !!p.slAlgo && snap.algos.some((a) => a.id === p.slAlgo);
    if (filled && snap.position) {
      await placeTpsl(symbol, snap.position.amt > 0 ? 'long' : 'short', { tp: p.tp, sl: armed ? undefined : p.sl });
      if (armed) await upgradeStop(symbol, p.slAlgo);
      queueRefresh(symbol, 300);
    } else if (armed) {
      // Cancelled or expired unfilled -- in the Binance app too, or while this
      // app was closed: its stop has nothing left to protect.
      await releaseStop(symbol, p.slAlgo);
    }
  }
}

/* ------------------------------------------ a limit entry's stop, on Binance */

/**
 * A TP or SL as Binance takes it, on the trigger the settings choose: closing
 * the whole position, or -- given `qty` -- reduce-only for that much, which
 * is what Binance accepts before there is a position (close-position is
 * refused then, -4509). Reduce-only can never open a position: with nothing
 * to reduce when it triggers, it does nothing.
 */
function stopOrder(symbol, kind, closeSide, trigger, qty = null) {
  const cfg = config();
  return {
    symbol,
    side: closeSide,
    type: kind === 'tp' ? 'TAKE_PROFIT_MARKET' : 'STOP_MARKET',
    triggerPrice: rules.roundPrice(Number(trigger), rulesFor(symbol)),
    ...(qty ? { quantity: String(qty), reduceOnly: 'true' } : { closePosition: 'true' }),
    workingType: cfg.stopTrigger,
    priceProtect: cfg.priceProtect ? 'true' : 'false',
    clientAlgoId: `sc_${kind}_${randomUUID().replace(/-/g, '').slice(0, 20)}`,
  };
}

/** Is there no position on the symbol, as the exchange has it now? */
async function isFlat(symbol) {
  const risk = await state.client.positionRisk(symbol);
  return !(risk || []).some((x) => x.symbol === symbol && Number(x.positionAmt) !== 0);
}

/**
 * A limit entry's stop, put on Binance with the order instead of after it
 * fills, so it is there whether this app is open or not. The Binance API has
 * no order that arms a stop on another order's fill (the app's own TP/SL on
 * a limit order is not in the API), and refuses a close-position stop with
 * no position (-4509), so this is a reduce-only STOP_MARKET for the entry's
 * quantity, on the side that closes the position the entry opens. Price has
 * to trade through the entry before it can reach the stop, so by the time the
 * stop triggers, the position is there. Once the entry is done it becomes a
 * close-position stop (upgradeStop).
 *
 * Only from flat (the caller checks): on top of a position it would put this
 * stop on that position before the entry had filled. Returns the stop's id,
 * or null -- the stop then goes on at the fill, as before, and a notice says
 * why.
 */
async function armStop(symbol, entrySide, sl, qty) {
  try {
    const res = await state.client.newAlgoOrder(stopOrder(symbol, 'sl', entrySide === 'BUY' ? 'SELL' : 'BUY', sl, qty));
    return String(res.algoId);
  } catch (err) {
    notice(
      'warn',
      err.code === -4130
        ? t('{symbol} 已經有一張止損條件單，這筆限價單的止損改成成交後才設定（TapeCard 要開著）', { symbol })
        : t('{symbol} 止損沒能先掛到幣安（{error}），改成成交後才設定（TapeCard 要開著）', { symbol, error: friendly(err) }),
      symbol
    );
    return null;
  }
}

/**
 * The entry is done and there is a position: its reduce-only stop (sized for
 * the entry, which a part fill or a later add no longer matches) becomes the
 * position's close-position stop at the same price. The new one goes on
 * before the old comes off, so there is never a moment without one; if it is
 * refused, the reduce-only stop stays. Waits while another part of a split
 * order still shares it.
 */
async function upgradeStop(symbol, algoId) {
  if (pendingFor(symbol).some((p) => p.slAlgo === algoId)) return;
  const open = await state.client.openAlgoOrders(symbol).catch(() => []);
  const old = (Array.isArray(open) ? open : (open && open.orders) || []).map(classifyAlgo).find((a) => a.id === algoId);
  if (!old || old.closePosition) return;
  try {
    await state.client.newAlgoOrder(stopOrder(symbol, 'sl', old.side, old.trigger));
  } catch (err) {
    logTradingError('stop upgrade', symbol, err);
    return;
  }
  await state.client.cancelAlgoOrder(algoId).catch(() => {});
}

/**
 * The entry a stop was armed for is gone unfilled. The stop goes too -- unless
 * another part of a split order still waits on it, or there is a position for
 * it to protect (another part filled). Not knowing the position, it stays.
 */
async function releaseStop(symbol, algoId) {
  if (pendingFor(symbol).some((p) => p.slAlgo === algoId)) return;
  let flat;
  try {
    flat = await isFlat(symbol);
  } catch (err) {
    logTradingError('stop release', symbol, err);
    return;
  }
  if (!flat) return;
  try {
    await state.client.cancelAlgoOrder(algoId);
    notice('info', t('{symbol} 限價單已不在，預先掛在幣安的止損也一併取消', { symbol }), symbol);
  } catch (err) {
    if (err.code !== -2011) logTradingError('cancel', symbol, err); // -2011: already gone
  }
  queueRefresh(symbol, 200);
}

/** A position left without the stop it was meant to have: said loudly, on the card and the desktop. */
function warnNoStop(symbol, sl, err) {
  const text =
    err && err.code === -2021
      ? t('{symbol} 止損沒有掛上：價格已經越過止損價 {price}，這個倉位目前沒有止損。需要的話請按「平倉」', { symbol, price: sl })
      : t('{symbol} 止損沒有掛上（{error}），這個倉位目前沒有止損。需要的話請按「平倉」', { symbol, error: friendly(err) });
  notice('error', text, symbol);
  if (fillListener) fillListener({ kind: 'nostop', symbol, price: sl, passed: !!err && err.code === -2021 });
}

/* -------------------------------------------------------------- reversals */

const directionWord = (amt) => (amt > 0 ? t('多') : t('空'));

/**
 * After a flip, the old position's TP/SL and reduce-only orders sit on the
 * wrong side of the new one: a long's stop is a sell, and the position is now
 * short. They cannot do anything useful and could only confuse, so they go.
 * `side` is the side that closed the old position.
 */
async function clearStale(symbol, side) {
  const [algos, orders] = await Promise.all([
    state.client.openAlgoOrders(symbol).catch(() => []),
    state.client.openOrders(symbol).catch(() => []),
  ]);
  let n = 0;
  const algoList = (Array.isArray(algos) ? algos : (algos && algos.orders) || [])
    .filter((a) => !a.symbol || a.symbol === symbol)
    .map(classifyAlgo);
  for (const a of algoList) {
    if (a.side !== side || !(a.closePosition || a.reduceOnly)) continue;
    try {
      await state.client.cancelAlgoOrder(a.id);
      n++;
    } catch (err) {
      if (err.code !== -2011) logTradingError('cancel', symbol, err); // -2011: already gone
    }
  }
  for (const o of orders || []) {
    if (o.side !== side || !(o.reduceOnly === true || o.reduceOnly === 'true')) continue;
    try {
      await state.client.cancelOrder(symbol, o.orderId);
      n++;
    } catch (err) {
      if (err.code !== -2011) logTradingError('cancel', symbol, err); // -2011: already gone
    }
  }
  if (n) notice('info', t('{symbol} 已取消原倉位的 {n} 筆止盈止損／減倉單', { symbol, n }), symbol);
}

/**
 * A working limit reversal is only safe while the position is the one it was
 * sized for. If a stop triggers first, or the position is closed by hand, the
 * order would open *twice* the size the other way -- so it is cancelled.
 *
 * Position and open orders are read in parallel for the snapshot, and a fill
 * landing between the two reads looks exactly like a changed position. So a
 * mismatch is confirmed with reads in order -- the order, the position, the
 * order again -- and only acted on if the order did not move in between.
 */
async function guardReversals(symbol, snap) {
  for (const p of snap.pending) {
    if (!p.reverse) continue;
    const o = snap.orders.find((x) => x.id === p.orderId);
    if (!o) continue; // done: settlePending takes it from here
    const r = rulesFor(symbol);
    const amt = snap.position ? snap.position.amt : 0;
    const want = p.reverse.side === 'BUY' ? 1 : -1;
    if (rules.reverseIntact({ ...p.reverse, filled: o.filled, amt }, r)) {
      // Part filled and already past flat: the old side's stops are now in the way.
      if (Math.sign(amt) === want && !state.flipCleared.has(p.orderId)) {
        state.flipCleared.add(p.orderId);
        await clearStale(symbol, p.reverse.side);
      }
      continue;
    }
    try {
      const before = await state.client.getOrder(symbol, p.orderId);
      const risk = await state.client.positionRisk(symbol);
      const after = await state.client.getOrder(symbol, p.orderId);
      if (before.executedQty !== after.executedQty) continue; // filling right now
      if (!['NEW', 'PARTIALLY_FILLED'].includes(after.status)) continue;
      const row = (risk || []).find((x) => x.symbol === symbol && Number(x.positionAmt) !== 0);
      const now = row ? Number(row.positionAmt) : 0;
      if (rules.reverseIntact({ ...p.reverse, filled: Number(after.executedQty), amt: now }, r)) continue;
      await state.client.cancelOrder(symbol, p.orderId);
      setPending(p.orderId, null);
      notice(
        'warn',
        t('{symbol} 倉位在反手單成交前變了（可能是止盈止損觸發或手動平倉），已取消反手限價單，避免開出兩倍的反向倉位', { symbol }),
        symbol
      );
      queueRefresh(symbol, 200);
    } catch (err) {
      logTradingError('reversal guard', symbol, err);
    }
  }
}

/** A limit reversal is done: clear the old side, then put on the new TP/SL. */
async function settleReversal(symbol, snap, p) {
  const want = p.reverse.side === 'BUY' ? 1 : -1;
  const amt = snap.position.amt;
  if (Math.sign(amt) !== want) {
    notice(
      'warn',
      t('{symbol} 反手限價單只成交了一部分，倉位還是{direction} {size}', { symbol, direction: directionWord(amt), size: Math.abs(amt) }) +
        (p.tp || p.sl ? t('，新的止盈止損沒有設定') : ''),
      symbol
    );
    return;
  }
  await clearStale(symbol, p.reverse.side);
  if (p.tp || p.sl) {
    await placeTpsl(symbol, want > 0 ? 'long' : 'short', { tp: p.tp || undefined, sl: p.sl || undefined });
  }
  queueRefresh(symbol, 300);
}

/**
 * The first half of a limit reversal in two -- the reduce-only close -- is
 * done. Filled in full and flat: clear the old side's stops and put the open
 * in at the close's price, carrying the reversal's TP/SL as an ordinary
 * limit entry's (placed once it fills). Through the market by now, it fills
 * at once at that price or better; otherwise it rests there.
 *
 * Anything else -- cancelled, part filled, a position that is not flat --
 * means the reversal is off, and the open is not sent.
 */
async function settleSplitReversal(symbol, p, order) {
  const r = rulesFor(symbol);
  const { side, qty } = p.reverse;
  const done = Number(order.executedQty) || 0;
  if (Math.abs(done - Number(qty)) > Number(r.stepSize) / 2) {
    if (done > 0) notice('warn', t('{symbol} 反手的平倉限價單只成交了 {done}／{qty}，沒有開反向倉，請確認倉位', { symbol, done, qty }), symbol);
    return;
  }
  const risk = await state.client.positionRisk(symbol).catch(() => null);
  const row = (risk || []).find((x) => x.symbol === symbol && Number(x.positionAmt) !== 0);
  if (row) {
    notice('warn', t('{symbol} 反手的平倉單成交了，但倉位還有 {amt}，沒有開反向倉，請確認', { symbol, amt: row.positionAmt }), symbol);
    return;
  }
  await clearStale(symbol, side);
  const price = order.price;
  try {
    const open = await state.client.newOrder({
      symbol,
      side,
      type: 'LIMIT',
      price,
      quantity: qty,
      timeInForce: 'GTC',
      newClientOrderId: `sc_rev_${randomUUID().replace(/-/g, '').slice(0, 20)}`,
    });
    if (p.tp || p.sl) {
      const slAlgo = p.sl ? await armStop(symbol, side, p.sl, qty) : null;
      setPending(String(open.orderId), { symbol, tp: p.tp, sl: p.sl, slAlgo, at: Date.now() });
    }
    notice(
      'fill',
      t('{symbol} 反手第一步平倉已成交；第二步限價{side} {qty} @ {price} 已送出', {
        symbol,
        side: side === 'SELL' ? t('賣出') : t('買入'),
        qty,
        price,
      }),
      symbol
    );
  } catch (err) {
    notice('warn', t('{symbol} 已平倉，但反手的開倉限價單失敗：{error}。目前沒有倉位，請確認後再下單', { symbol, error: friendly(err) }), symbol);
  }
  queueRefresh(symbol, 200);
}

/**
 * A market reversal as two orders, for when one will not fit the margin:
 * close the position (reduce-only, so it can never open anything), then open
 * the same size the other way with the margin that freed. Returns the
 * opening order. If the open fails the position is flat, not reversed -- the
 * old side's stops are cleared all the same, and the error says so.
 */
async function reverseInTwo(symbol, amt, side, r, clientId) {
  const qty = rules.roundQty(Math.abs(amt), r, { market: true });
  await state.client.newOrder({ symbol, side, type: 'MARKET', quantity: qty, reduceOnly: 'true', newClientOrderId: clientId() });
  try {
    return await state.client.newOrder({ symbol, side, type: 'MARKET', quantity: qty, newClientOrderId: clientId() });
  } catch (err) {
    if (err.unknown) throw err; // may have opened after all: the caller says to check
    queueRefresh(symbol, 200);
    await clearStale(symbol, side).catch(() => {});
    const e = new Error(t('已平倉，但開反向倉失敗：{error}。目前沒有倉位，請確認後再下單', { error: friendly(err) }));
    e.flat = true;
    throw e;
  }
}

/**
 * Reverse the position: long to short of the same size, or short to long.
 * Market fills now; limit rests on the far side of the market, guarded until
 * it fills. Either way, once flipped, the old side's TP/SL and reduce-only
 * orders are cancelled and the new TP/SL (if any) placed.
 *
 * `expectAmt` is the size the user saw when confirming. If the exchange says
 * otherwise, nothing is sent: the summary they agreed to is no longer true.
 */
async function reversePosition(req) {
  await ready();
  const symbol = String(req.symbol || '').toUpperCase();
  if (state.busy.has(symbol)) throw new Error(t('上一筆指令還在處理中'));
  state.busy.add(symbol);
  try {
    await prepareSymbol(symbol);
    const r = rulesFor(symbol);
    const market = req.type !== 'LIMIT';
    const risk = await state.client.positionRisk(symbol);
    const row = (risk || []).find((p) => p.symbol === symbol && Number(p.positionAmt) !== 0);
    if (!row) throw new Error(t('目前沒有倉位'));
    const amt = Number(row.positionAmt);
    if (req.expectAmt !== undefined && Math.abs(Number(req.expectAmt) - amt) > Number(r.stepSize) / 2) {
      throw new Error(t('倉位剛剛變成{direction} {size}，請確認後再反手', { direction: directionWord(amt), size: Math.abs(amt) }));
    }
    if (!market && pendingFor(symbol).some((p) => p.reverse)) {
      throw new Error(t('已經有一筆反手限價單在等成交，要改價請拖曳它，或先取消'));
    }
    const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
    const tp = num(req.tp);
    const sl = num(req.sl);
    const [last, mark] = await Promise.all([state.client.lastPrice(symbol), state.client.markPrice(symbol)]);
    const plan = rules.planReverse(
      { positionAmt: amt, market, price: req.price, lastPrice: Number(last), markPrice: Number(mark), tp, sl },
      r
    );
    if (plan.errors.length) throw new Error(plan.errors[0]);
    const from = `${directionWord(amt)} ${Math.abs(amt)}`;
    const to = `${directionWord(plan.target)} ${Math.abs(plan.target)}`;
    const clientId = () => `sc_rev_${randomUUID().replace(/-/g, '').slice(0, 20)}`;

    // A reversal is one order when the margin allows -- no moment flat, one
    // round trip. When the opening half will not fit beside the position
    // still holding its margin, it is two: close, then open. Judged from the
    // last account read; if that was stale and Binance says -2019 anyway, the
    // one order did nothing and the two-order way follows.
    //
    // A limit reversal in two rests a reduce-only close at the price; once it
    // has filled, the open goes in at the same price (settleSplitReversal).
    let order = null;
    const leverage = (state.symbolConfig.get(symbol) || {}).leverage || config().leverage;
    const account = state.account ? summarizeAccount(state.account) : null;
    let split = !rules.reverseFitsOneOrder({
      positionAmt: amt,
      price: market ? Number(last) || Number(mark) : Number(plan.price),
      leverage,
      available: account ? account.availableBalance : undefined,
    });
    const closeQty = rules.roundQty(Math.abs(amt), r, { market });
    if (market) {
      if (!split) {
        try {
          order = await state.client.newOrder({ symbol, side: plan.side, type: 'MARKET', quantity: plan.qty, newClientOrderId: clientId() });
        } catch (err) {
          if (err.code !== -2019) throw err;
          split = true;
        }
      }
      if (split) order = await reverseInTwo(symbol, amt, plan.side, r, clientId);
    } else {
      const limit = (extra) =>
        state.client.newOrder({ symbol, side: plan.side, type: 'LIMIT', price: plan.price, timeInForce: 'GTC', newClientOrderId: clientId(), ...extra });
      if (!split) {
        try {
          order = await limit({ quantity: plan.qty });
        } catch (err) {
          if (err.code !== -2019) throw err;
          split = true;
        }
      }
      if (split) order = await limit({ quantity: closeQty, reduceOnly: 'true' });
    }

    if (market) {
      const avg = Number(order.avgPrice) > 0 ? t('，均價 {avg}', { avg: order.avgPrice }) : '';
      const how = split ? t('（保證金不足以一筆反手，已分成平倉＋開倉兩筆）') : '';
      notice('fill', t('{symbol} 已市價反手：{from} → {to}', { symbol, from, to }) + avg + how, symbol);
      const now = await state.client.positionRisk(symbol);
      const nrow = (now || []).find((p) => p.symbol === symbol && Number(p.positionAmt) !== 0);
      const namt = nrow ? Number(nrow.positionAmt) : 0;
      if (Math.sign(namt) === Math.sign(plan.target)) {
        await clearStale(symbol, plan.side);
        if (tp || sl) {
          await placeTpsl(symbol, plan.target > 0 ? 'long' : 'short', { tp: tp || undefined, sl: sl || undefined });
        }
      } else {
        notice('warn', t('{symbol} 反手單沒有完全成交，目前倉位 {amt}，請確認', { symbol, amt: namt }), symbol);
      }
    } else {
      setPending(String(order.orderId), {
        symbol,
        tp,
        sl,
        at: Date.now(),
        reverse: split ? { from: amt, side: plan.side, qty: closeQty, split: true } : { from: amt, side: plan.side, qty: plan.qty },
      });
      const verb = plan.side === 'SELL' ? t('賣出') : t('買入');
      notice(
        'info',
        split
          ? t('{symbol} 保證金不足以一筆反手，改分兩步：先掛只減倉限價{side} {qty} @ {price}，成交後再以同價掛開倉單，完成後 {from} → {to}', {
              symbol,
              side: verb,
              qty: closeQty,
              price: plan.price,
              from,
              to,
            })
          : t('{symbol} 反手限價{side} {qty} @ {price} 已掛單，成交後 {from} → {to}', { symbol, side: verb, qty: plan.qty, price: plan.price, from, to }),
        symbol
      );
    }
    queueRefresh(symbol, 200);
    return { ok: true, orderId: String(order.orderId) };
  } catch (err) {
    if (err.flat) {
      notice('warn', `${symbol} ${err.message}`, symbol);
      throw err;
    }
    if (err.unknown) {
      queueRefresh(symbol, 500);
      throw new Error(t('反手結果不明（逾時或幣安忙碌），請確認倉位與掛單後再操作'));
    }
    throw new Error(friendly(err));
  } finally {
    state.busy.delete(symbol);
  }
}

/* ----------------------------------------------------------------- orders */

async function ready() {
  const ok = await connect();
  if (!ok || state.connection !== 'ready') {
    throw new Error(state.error || t('尚未連線到幣安：請先在設定 → 交易填入 API Key'));
  }
  if (!state.oneWay) throw new Error(t('帳戶是雙向持倉模式，請先在設定 → 交易切換為單向持倉'));
}

/** Cross margin, set on a symbol before its first order. Leverage is left as the user set it. */
async function prepareSymbol(symbol) {
  await ensureSymbolMeta(symbol);
  const cfg = state.symbolConfig.get(symbol) || {};
  if (cfg.marginType && cfg.marginType !== 'CROSSED') {
    try {
      await state.client.setMarginType(symbol, 'CROSSED');
      cfg.marginType = 'CROSSED';
    } catch (err) {
      if (err.code !== -4046) notice('warn', t('無法切換為全倉，將沿用逐倉：{error}', { error: friendly(err) }), symbol);
    }
  }
  state.symbolConfig.set(symbol, cfg);
}

/** The symbol's leverage as Binance has it, and how far it can go. */
async function getLeverage(symbol) {
  await ready();
  const sym = String(symbol || '').toUpperCase();
  rulesFor(sym);
  await ensureSymbolMeta(sym);
  return leverageInfo(sym);
}

function leverageInfo(symbol) {
  const brackets = state.brackets.get(symbol);
  const leverage = (state.symbolConfig.get(symbol) || {}).leverage || null;
  return {
    symbol,
    leverage,
    max: rules.maxLeverage(brackets),
    maxNotional: leverage ? rules.maxNotionalAt(brackets, leverage) : null,
  };
}

/** Change one symbol's leverage on Binance. */
async function setSymbolLeverage(symbol, value) {
  await ready();
  const sym = String(symbol || '').toUpperCase();
  rulesFor(sym);
  await ensureSymbolMeta(sym);
  const max = rules.maxLeverage(state.brackets.get(sym)) || LEVERAGE_MAX;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < LEVERAGE_MIN || n > max) throw new Error(t('{symbol} 的槓桿要在 1～{max}x 之間', { symbol: sym, max }));
  const res = await state.client.setLeverage(sym, n);
  const cfg = state.symbolConfig.get(sym) || {};
  cfg.leverage = Number(res.leverage) || n;
  state.symbolConfig.set(sym, cfg);
  queueRefresh(sym);
  return leverageInfo(sym);
}

function rulesFor(symbol) {
  const r = state.rules.get(symbol);
  if (!r) throw new Error(t('{symbol} 不是可交易的 U 本位永續合約', { symbol }));
  return r;
}

/**
 * Everything the order ticket shows before sending: the rounded quantity,
 * real notional, margin, the estimated liquidation price after the fill, and
 * what the TP/SL would make or lose. Also the validation errors, so the
 * ticket can explain why its button is disabled.
 */
async function preview(req) {
  const symbol = String(req.symbol || '').toUpperCase();
  const r = rulesFor(symbol);
  const snap = state.snapshots.get(symbol) || {};
  const side = req.side === 'SELL' ? 'SELL' : 'BUY';
  const market = req.type === 'MARKET';
  const reduceOnly = req.reduceOnly === true;
  const markPrice = Number(req.markPrice) || (snap.position && snap.position.mark) || 0;
  const refPrice = market ? Number(req.lastPrice) || markPrice : Number(req.price);
  const price = market ? null : rules.roundPrice(Number(req.price), r);
  const at = market ? refPrice : Number(price);
  let q;
  const reduceErrors = [];
  if (reduceOnly) {
    // Only ever against the position: the side that closes it, and no more
    // than its size. TP/SL make no sense on an order that only closes.
    const pos = snap.position;
    const r2 = rules.reduceQuantity(
      { positionAmt: pos ? pos.amt : 0, pct: Number(req.reducePct) || 0, notional: Number(req.notional), qty: Number(req.qty) || 0, price: at, market },
      r
    );
    if (r2.error) reduceErrors.push(r2.error);
    else q = r2;
    if (pos && pos.amt !== 0) {
      const closing = pos.amt > 0 ? 'SELL' : 'BUY';
      if (side !== closing) {
        reduceErrors.unshift(pos.amt > 0 ? t('持多倉時，只減倉只能賣出') : t('持空倉時，只減倉只能買入'));
      }
    }
  } else {
    // The ticket sends a quantity in coin mode, a notional in USDT mode.
    q = Number(req.qty) > 0
      ? rules.quantityOf(Number(req.qty), at, r, { market })
      : rules.quantityForNotional(Number(req.notional), at, r, { market });
  }
  const qty = q ? q.qty : '0';
  if (state.client && state.connection === 'ready') await ensureSymbolMeta(symbol);
  const leverage = (state.symbolConfig.get(symbol) || {}).leverage || config().leverage;
  const tp = !reduceOnly && req.tp ? Number(rules.roundPrice(Number(req.tp), r)) : null;
  const sl = !reduceOnly && req.sl ? Number(rules.roundPrice(Number(req.sl), r)) : null;
  const errors = [
    ...reduceErrors,
    ...rules.validateOrder({ side, type: market ? 'MARKET' : 'LIMIT', price, qty, refPrice, tp, sl, markPrice, reduceOnly }, r),
  ];

  // Split (limit only): the same quantity as several orders at the price, to
  // be dragged apart on the chart. Each must be an order Binance takes.
  const count = market ? 1 : Math.max(1, Math.min(rules.MAX_SPLITS, Math.floor(Number(req.splits) || 1)));
  let parts = null;
  if (count > 1 && q) {
    parts = rules.splitQuantity(q.qty, count, r);
    if (!parts) {
      errors.push(t('數量太小，拆不成 {n} 筆', { n: count }));
    } else {
      const smallest = parts[parts.length - 1];
      const partErrors = rules.validateOrder({ side, type: 'LIMIT', price, qty: smallest, refPrice, reduceOnly }, r);
      if (partErrors.length) errors.push(t('拆成 {n} 筆後每筆太小：{error}', { n: count, error: partErrors[0] }));
    }
  }

  const account = state.account ? summarizeAccount(state.account) : null;
  const notional = q ? q.notional : 0;
  // Closing frees margin rather than using it, and cannot grow the position.
  const margin = reduceOnly ? 0 : notional / leverage;
  if (account && margin > account.availableBalance + 1e-9) errors.push(t('可用保證金不足'));
  // The bracket ceiling: say so here rather than let Binance refuse the order.
  if (q && !reduceOnly) {
    const after = rules.positionAfter(snap.position, side, q.qtyNum, refPrice);
    const cap = rules.maxNotionalAt(state.brackets.get(symbol), leverage);
    if (Math.abs(after.amt) * refPrice > cap) {
      errors.push(t('{leverage}x 時這個幣種的倉位上限是 {cap} USDT，請降低槓桿或金額', { leverage, cap: Math.floor(cap).toLocaleString() }));
    }
  }

  let liq = null;
  if (q && state.account && !reduceOnly) {
    const after = rules.positionAfter(snap.position, side, q.qtyNum, refPrice);
    const others = (state.account.positions || []).filter((p) => p.symbol !== symbol);
    liq = rules.estimateLiquidation({
      amt: after.amt,
      entry: after.entry,
      walletBalance: Number(state.account.totalWalletBalance) || 0,
      otherMaint: others.reduce((s, p) => s + (Number(p.maintMargin) || 0), 0),
      otherUpnl: others.reduce((s, p) => s + (Number(p.unrealizedProfit) || 0), 0),
      brackets: state.brackets.get(symbol),
    });
  }
  const signed = side === 'BUY' ? 1 : -1;
  const outcome = (at) => (at && q ? { pnl: (at - refPrice) * q.qtyNum * signed, roe: margin > 0 ? ((at - refPrice) * q.qtyNum * signed * 100) / margin : 0 } : null);
  return {
    symbol,
    side,
    type: market ? 'MARKET' : 'LIMIT',
    price,
    qty,
    parts,
    notional,
    margin,
    leverage,
    liq,
    tp: outcome(tp),
    sl: outcome(sl),
    errors,
    baseAsset: r.baseAsset,
    reduceOnly,
    positionSize: snap.position ? Math.abs(snap.position.amt) : 0,
  };
}

async function placeOrder(req) {
  await ready();
  const symbol = String(req.symbol || '').toUpperCase();
  if (state.busy.has(symbol)) throw new Error(t('上一筆指令還在處理中'));
  state.busy.add(symbol);
  try {
    await prepareSymbol(symbol);
    const r = rulesFor(symbol);
    const market = req.type === 'MARKET';
    const reduceOnly = req.reduceOnly === true;
    // A reduce-only order is sized against the position: check the one the
    // exchange has now, not the one a snapshot saw seconds ago.
    if (reduceOnly) await refreshSymbol(symbol);
    const lastPrice = market ? await state.client.lastPrice(symbol) : null;
    const markPrice = await state.client.markPrice(symbol);
    const p = await preview({ ...req, symbol, lastPrice, markPrice });
    if (p.errors.length) throw new Error(p.errors[0]);

    const side = reduceOnly ? (p.side === 'BUY' ? t('只減倉買入') : t('只減倉賣出')) : p.side === 'BUY' ? t('做多') : t('做空');
    const hasBracket = !reduceOnly && (req.tp || req.sl);
    // A limit entry's stop goes on Binance with the order when there is no
    // position yet (armStop); with one, it still waits for the fill.
    const armWanted = !market && !reduceOnly && !!req.sl && (await isFlat(symbol).catch(() => false));
    let slAlgo = null;
    const armedNote = () =>
      !market && req.sl && !reduceOnly
        ? slAlgo
          ? t('，止損 {price} 已掛在幣安', { price: rules.roundPrice(Number(req.sl), r) })
          : armWanted
            ? ''
            : t('。已有倉位，止損會在成交後才設定（TapeCard 要開著）')
        : '';
    const send = (quantity) => {
      const params = {
        symbol,
        side: p.side,
        type: p.type,
        quantity,
        newClientOrderId: `sc_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
      };
      if (!market) Object.assign(params, { price: p.price, timeInForce: 'GTC' });
      if (reduceOnly) params.reduceOnly = 'true';
      return state.client.newOrder(params);
    };

    if (p.parts) {
      // One after another; each one placed keeps its TP/SL, however far the
      // rest get. A failure part-way leaves those on the book and says so.
      const placed = [];
      for (const quantity of p.parts) {
        let order;
        try {
          order = await send(quantity);
        } catch (err) {
          if (!placed.length) throw err;
          queueRefresh(symbol, 300);
          const why = err.unknown ? t('送單結果不明，請確認掛單') : friendly(err);
          const partial = new Error(t('已掛 {done} / {n} 筆，其餘沒有送出：{error}', { done: placed.length, n: p.parts.length, error: why }));
          partial.partial = true;
          throw partial;
        }
        placed.push(order);
        if (placed.length === 1 && armWanted) slAlgo = await armStop(symbol, p.side, req.sl, p.qty);
        if (hasBracket) setPending(String(order.orderId), { symbol, tp: req.tp || null, sl: req.sl || null, slAlgo, at: Date.now() });
      }
      notice(
        'info',
        t('{symbol} 限價{side} {qty} @ {price} 已掛單，拆成 {n} 筆', { symbol, side, qty: p.qty, price: p.price, n: placed.length }) + armedNote(),
        symbol
      );
      queueRefresh(symbol, 200);
      return { ok: true, orderId: String(placed[0].orderId), orderIds: placed.map((o) => String(o.orderId)) };
    }

    const order = await send(p.qty);
    if (market) {
      const avg = order.avgPrice ? t('，均價 {avg}', { avg: order.avgPrice }) : '';
      notice('fill', t('{symbol} 市價{side} {qty} 已送出', { symbol, side, qty: order.executedQty || p.qty }) + avg, symbol);
      if (hasBracket) {
        await placeTpsl(symbol, p.side === 'BUY' ? 'long' : 'short', { tp: req.tp, sl: req.sl });
      }
    } else {
      if (armWanted) slAlgo = await armStop(symbol, p.side, req.sl, p.qty);
      notice('info', t('{symbol} 限價{side} {qty} @ {price} 已掛單', { symbol, side, qty: p.qty, price: p.price }) + armedNote(), symbol);
      if (hasBracket) {
        setPending(String(order.orderId), { symbol, tp: req.tp || null, sl: req.sl || null, slAlgo, at: Date.now() });
      }
    }
    queueRefresh(symbol, 200);
    return { ok: true, orderId: String(order.orderId) };
  } catch (err) {
    if (err.partial) throw err;
    if (err.unknown) {
      queueRefresh(symbol, 500);
      throw new Error(t('送單結果不明（逾時或幣安忙碌），請確認倉位與掛單後再操作'));
    }
    throw new Error(friendly(err));
  } finally {
    state.busy.delete(symbol);
  }
}

/**
 * Position TP/SL as close-position conditional orders, on the trigger price
 * and price protection the settings choose (stopOrder). `undefined` leaves a
 * side alone; `null` removes it.
 */
async function placeTpsl(symbol, direction, { tp, sl }) {
  const closeSide = direction === 'long' ? 'SELL' : 'BUY';
  const existing = (await state.client.openAlgoOrders(symbol).catch(() => []))
    .filter((a) => !a.symbol || a.symbol === symbol)
    .map(classifyAlgo);
  const results = [];
  for (const [kind, value] of [
    ['tp', tp],
    ['sl', sl],
  ]) {
    if (value === undefined) continue;
    const label = kind === 'tp' ? t('止盈') : t('止損');
    const old = existing.filter((x) => x.kind === kind);
    // Binance has no way to amend a conditional order, so a new price means
    // cancel and re-place -- cancel first, because a second close-position
    // order in the same direction is refused while the first stands.
    for (const a of old) {
      await state.client.cancelAlgoOrder(a.id).catch(() => {});
    }
    if (value === null) continue;
    const place = (trigger) => state.client.newAlgoOrder(stopOrder(symbol, kind, closeSide, trigger));
    try {
      await place(value);
      results.push(kind);
    } catch (err) {
      // The old one is already gone. Leaving the position without a stop
      // because the *new* price was refused (it would have triggered at once,
      // say) is the worst outcome on offer, so put the old one back.
      const previous = old[0] && old[0].trigger;
      if (!previous) {
        // No stop at all now: not a line in the log but an alarm. Never a
        // market close in its place -- the price may simply have been set
        // wrong, and closing is one press of the close button away.
        if (kind === 'sl') warnNoStop(symbol, value, err);
        else notice('error', t('{label}設定失敗：{error}', { label, error: friendly(err) }), symbol);
        continue;
      }
      try {
        await place(previous);
        notice('error', t('{label}調整失敗：{error}。已恢復為原本的 {previous}', { label, error: friendly(err), previous }), symbol);
      } catch (restoreErr) {
        notice(
          'error',
          t('{label}調整失敗，而且無法恢復原本的 {previous}：{error}。這個倉位目前沒有{label}，請立刻檢查！', {
            label,
            previous,
            error: friendly(restoreErr),
          }),
          symbol
        );
      }
    }
  }
  if (results.length) {
    const what = results.map((k) => (k === 'tp' ? t('止盈') : t('止損'))).join(t('、'));
    notice('info', t('{symbol} 已設定{what}', { symbol, what }), symbol);
  }
}

async function setTpsl(req) {
  await ready();
  const symbol = String(req.symbol || '').toUpperCase();
  await refreshSymbol(symbol);
  const snap = state.snapshots.get(symbol);
  if (!snap || !snap.position) throw new Error(t('目前沒有倉位，止盈止損請在下單時一起設定'));
  const long = snap.position.amt > 0;
  const mark = snap.position.mark;
  const check = (value, kind) => {
    if (value === undefined || value === null) return;
    if (!(Number(value) > 0)) throw new Error(t('價格不正確'));
    if (kind === 'tp' && (long ? value <= mark : value >= mark)) throw new Error(t('止盈價會立刻觸發，請放在目前價格的獲利方向'));
    if (kind === 'sl' && (long ? value >= mark : value <= mark)) throw new Error(t('止損價會立刻觸發，請放在目前價格的虧損方向'));
  };
  check(req.tp, 'tp');
  check(req.sl, 'sl');
  try {
    await placeTpsl(symbol, long ? 'long' : 'short', { tp: req.tp, sl: req.sl });
  } finally {
    queueRefresh(symbol, 200);
  }
  return { ok: true };
}

/**
 * A working limit order dragged to a new price: modified in place. Refused if
 * the new price is through the market -- a buy above or a sell below the
 * last trade would fill on the spot as a taker, which a drag should not do.
 */
async function modifyOrderPrice(req) {
  await ready();
  const symbol = String(req.symbol || '').toUpperCase();
  const r = rulesFor(symbol);
  const orders = await state.client.openOrders(symbol);
  const order = (orders || []).find((o) => String(o.orderId) === String(req.orderId));
  if (!order) throw new Error(t('找不到這筆委託（可能已經成交或取消）'));
  if (order.type !== 'LIMIT') throw new Error(t('只有限價委託可以拖曳改價'));
  const price = rules.roundPrice(Number(req.price), r);
  if (!(Number(price) > 0)) throw new Error(t('價格不正確'));
  const last = Number(await state.client.lastPrice(symbol));
  if (last > 0 && (order.side === 'BUY' ? Number(price) >= last : Number(price) <= last)) {
    throw new Error(t('拖過目前價格會立刻成交；要立刻成交請用下單票的市價單'));
  }
  try {
    await state.client.modifyOrder({ symbol, orderId: order.orderId, side: order.side, quantity: order.origQty, price });
  } catch (err) {
    throw new Error(friendly(err));
  } finally {
    queueRefresh(symbol, 150);
  }
  notice('info', order.side === 'BUY' ? t('{symbol} 限價買已改到 {price}', { symbol, price }) : t('{symbol} 限價賣已改到 {price}', { symbol, price }), symbol);
  return { ok: true, price };
}

/**
 * The TP or SL waiting for a limit order to fill: only stored here, so a drag
 * just rewrites it -- checked against the order's own price and side, since
 * that is where the position will start.
 */
async function updatePending(req) {
  await ready();
  const symbol = String(req.symbol || '').toUpperCase();
  const r = rulesFor(symbol);
  const id = String(req.orderId);
  const record = (config().pending[state.env] || {})[id];
  if (!record) throw new Error(t('找不到這筆委託的止盈止損'));
  const order = ((await state.client.openOrders(symbol)) || []).find((o) => String(o.orderId) === id);
  if (!order) throw new Error(t('找不到這筆委託（可能已經成交或取消）'));
  const entry = Number(order.price);
  const long = order.side === 'BUY';
  const next = { ...record };
  for (const kind of ['tp', 'sl']) {
    if (req[kind] === undefined) continue;
    const value = Number(rules.roundPrice(Number(req[kind]), r));
    const wrong = kind === 'tp' ? (long ? value <= entry : value >= entry) : long ? value >= entry : value <= entry;
    if (wrong) throw new Error(kind === 'tp' ? t('止盈要放在委託價的獲利方向') : t('止損要放在委託價的虧損方向'));
    next[kind] = value;
  }
  if (req.sl !== undefined && record.slAlgo) {
    // The stored price follows the stop on Binance only once it has moved.
    setPending(id, { ...next, sl: record.sl });
    // A fresh stop, if the old one is gone, covers every order still sharing it.
    const pend = config().pending[state.env] || {};
    const left = ((await state.client.openOrders(symbol)) || [])
      .filter((o) => pend[String(o.orderId)] && pend[String(o.orderId)].slAlgo === record.slAlgo)
      .reduce((sum, o) => sum + Number(o.origQty) - Number(o.executedQty), 0);
    await rearmStop(symbol, order.side, record.slAlgo, next.sl, rules.roundQty(left, r));
  } else setPending(id, next);
  queueRefresh(symbol, 50);
  return { ok: true };
}

/** Every waiting entry sharing a stop (the parts of a split order) gets the change. */
function repointStop(oldId, patch) {
  for (const [oid, p] of Object.entries(config().pending[state.env] || {})) {
    if (p.slAlgo === oldId) setPending(oid, { ...p, ...patch });
  }
}

/**
 * An entry's stop on Binance dragged to a new price: Binance cannot amend a
 * conditional order, so it is cancelled and placed again -- and put back where
 * it was if the new price is refused, rather than leave the entry without one.
 * Already gone (cancelled in the Binance app, say): placed afresh if still flat.
 */
async function rearmStop(symbol, entrySide, oldId, price, qty) {
  const closeSide = entrySide === 'BUY' ? 'SELL' : 'BUY';
  const open = await state.client.openAlgoOrders(symbol).catch(() => []);
  const old = (Array.isArray(open) ? open : (open && open.orders) || []).map(classifyAlgo).find((a) => a.id === oldId);
  if (!old) {
    const fresh = (await isFlat(symbol).catch(() => false)) ? await armStop(symbol, entrySide, price, qty) : null;
    repointStop(oldId, { sl: price, slAlgo: fresh });
    return;
  }
  await state.client.cancelAlgoOrder(oldId).catch(() => {});
  const size = old.closePosition ? null : old.qty;
  try {
    const res = await state.client.newAlgoOrder(stopOrder(symbol, 'sl', closeSide, price, size));
    repointStop(oldId, { sl: price, slAlgo: String(res.algoId) });
  } catch (err) {
    try {
      const back = await state.client.newAlgoOrder(stopOrder(symbol, 'sl', closeSide, old.trigger, size));
      repointStop(oldId, { slAlgo: String(back.algoId) });
    } catch {
      repointStop(oldId, { slAlgo: null });
      warnNoStop(symbol, old.trigger, err);
    }
    throw new Error(friendly(err));
  }
}

/** Is the order (or conditional order) a cancel was refused for still working? */
async function stillOpen(symbol, req) {
  try {
    if (req.kind === 'algo') {
      const algos = await state.client.openAlgoOrders(symbol);
      const list = Array.isArray(algos) ? algos : (algos && algos.orders) || [];
      return list.some((a) => String(a.algoId) === String(req.id));
    }
    const orders = await state.client.openOrders(symbol);
    return (orders || []).some((o) => String(o.orderId) === String(req.id));
  } catch {
    return true; // unknown: keep the error
  }
}

async function cancel(req) {
  await ready();
  const symbol = String(req.symbol || '').toUpperCase();
  try {
    if (req.kind === 'algo') {
      await state.client.cancelAlgoOrder(req.id);
      notice('info', t('{symbol} 已取消條件單', { symbol }), symbol);
    } else {
      const record = (config().pending[state.env] || {})[String(req.id)];
      const res = await state.client.cancelOrder(symbol, req.id);
      setPending(String(req.id), null);
      const at = res && res.price ? ` @ ${Number(res.price)}` : '';
      const sell = res && res.side === 'SELL';
      notice('info', (sell ? t('{symbol} 已取消限價賣', { symbol }) : t('{symbol} 已取消限價買', { symbol })) + at, symbol);
      if (record && record.slAlgo) await releaseStop(symbol, record.slAlgo);
    }
  } catch (err) {
    // -2011 "Unknown order sent": usually a second press on a line still
    // drawn after the first press had already cancelled it (or the order
    // filled meanwhile). If it really is gone, the user got what they asked
    // for -- say so plainly instead of showing an alarming error.
    if (err.code === -2011 && !(await stillOpen(symbol, req))) {
      if (req.kind !== 'algo') {
        const record = (config().pending[state.env] || {})[String(req.id)];
        setPending(String(req.id), null);
        if (record && record.slAlgo) await releaseStop(symbol, record.slAlgo);
      }
      notice('info', t('{symbol} 這筆委託已經不在了（已取消或已成交）', { symbol }), symbol);
      return { ok: true, gone: true };
    }
    throw new Error(friendly(err));
  } finally {
    queueRefresh(symbol, 150);
    // Binance's open-order list can trail a cancel; look again a little later
    // rather than wait for the next poll to drop the line.
    setTimeout(() => refreshSymbol(symbol), 1500);
  }
  return { ok: true };
}

async function closePosition(req) {
  await ready();
  const symbol = String(req.symbol || '').toUpperCase();
  if (state.busy.has(symbol)) throw new Error(t('上一筆指令還在處理中'));
  state.busy.add(symbol);
  try {
    const risk = await state.client.positionRisk(symbol);
    const row = (risk || []).find((p) => p.symbol === symbol && Number(p.positionAmt) !== 0);
    if (!row) throw new Error(t('目前沒有倉位'));
    const amt = Number(row.positionAmt);
    const r = rulesFor(symbol);
    // The exact size, as the exchange reports it -- not a float round trip.
    const qty = rules.roundQty(Math.abs(amt), r, { market: true });
    await state.client.newOrder({
      symbol,
      side: amt > 0 ? 'SELL' : 'BUY',
      type: 'MARKET',
      quantity: qty,
      reduceOnly: 'true',
      newClientOrderId: `sc_close_${randomUUID().replace(/-/g, '').slice(0, 18)}`,
    });
    notice('fill', t('{symbol} 已市價平倉 {qty}', { symbol, qty }), symbol);
    return { ok: true };
  } catch (err) {
    if (err.unknown) throw new Error(t('平倉結果不明，請確認倉位'));
    throw new Error(friendly(err));
  } finally {
    state.busy.delete(symbol);
    queueRefresh(symbol, 200);
  }
}

/* ------------------------------------------------------------- settings */

async function setEnv(env, { confirmLive = false } = {}) {
  if (!ENVS.includes(env)) throw new Error('unknown environment');
  const patch = { env };
  if (env === 'live' && confirmLive) patch.liveConfirmed = true;
  if (env !== 'live') patch.liveConfirmed = false;
  saveConfig(patch);
  disconnect();
  broadcastStatus();
  if (state.watchers.size) await connect();
  return status();
}

async function reconnectAfterKeyChange(env) {
  if (config().env === env) {
    disconnect();
    await connect();
  }
  broadcastStatus();
  return status();
}

/** A System-generated (HMAC) key. */
async function setCredentials(env, apiKey, secret) {
  vault.set(env, apiKey, secret);
  return reconnectAfterKeyChange(env);
}

/** A Self-generated key: the API key, and the private key's PEM text. */
async function setPrivateKey(env, apiKey, pem) {
  vault.setPrivateKey(env, apiKey, pem);
  return reconnectAfterKeyChange(env);
}

function clearCredentials(env) {
  vault.clear(env);
  if (config().env === env) disconnect();
  broadcastStatus();
  return status();
}

/** The amount the order ticket opens with; 0 or empty clears it. */
function setDefaultNotional(value) {
  const n = Math.round(Number(value) * 100) / 100;
  saveConfig({ defaultNotional: Number.isFinite(n) && n > 0 ? n : null });
  broadcastStatus();
  return status();
}

/** What TP/SL watch, and whether Binance's price protection holds them back. New orders only. */
function setStopOptions({ trigger, priceProtect } = {}) {
  const patch = {};
  if (STOP_TRIGGERS.includes(trigger)) patch.stopTrigger = trigger;
  if (typeof priceProtect === 'boolean') patch.priceProtect = priceProtect;
  saveConfig(patch);
  broadcastStatus();
  return status();
}

async function setOneWay() {
  if (!(await connect())) throw new Error(state.error || t('尚未連線'));
  try {
    await state.client.setOneWayMode();
  } catch (err) {
    if (err.code !== -4059) throw new Error(friendly(err));
  }
  state.oneWay = true;
  broadcastStatus();
  return status();
}

/** Test the stored key: connect and report balance, or the reason it failed. */
async function test() {
  disconnect();
  await connect();
  return status();
}

/* ------------------------------------------------------------------ paper */

function paperBrief() {
  const s = paper.summary();
  return { capital: s.capital, settings: s.settings, wallet: s.stats.wallet, net: s.stats.net, returnPct: s.stats.returnPct };
}

/** Start the paper account over; reconnects so every card sees the new balance. */
async function paperReset(capital, settings) {
  paper.reset(capital, settings);
  if (config().env === 'paper') {
    disconnect();
    if (state.watchers.size) await connect();
  }
  broadcastStatus();
  return status();
}

function paperSetFees(fees) {
  paper.setFees(fees);
  broadcastStatus();
  return status();
}

/* --------------------------------------------------------------- watchers */

/**
 * A card (owner) in a window watches one symbol. Keyed by window *and* card,
 * since a board window holds several cards.
 */
function watch(wc, symbol, owner = '') {
  const sym = String(symbol || '').toUpperCase();
  if (!sym) return status();
  const key = `${wc.id}:${owner}`;
  if (![...state.watchers.values()].some((w) => w.wcId === wc.id)) {
    const wcId = wc.id;
    wc.once('destroyed', () => {
      for (const [k, w] of state.watchers) if (w.wcId === wcId) state.watchers.delete(k);
    });
  }
  state.watchers.set(key, { wcId: wc.id, symbol: sym });
  connect().then((ok) => {
    if (!ok) return;
    const snap = state.snapshots.get(sym);
    if (snap) send(wc, 'trading:snapshot', snap);
    refreshSymbol(sym);
  });
  return status();
}

function unwatch(wc, owner = '') {
  state.watchers.delete(`${wc.id}:${owner}`);
}

function shutdown() {
  disconnect();
}

module.exports = {
  status,
  watch,
  unwatch,
  preview: async (req) => {
    if (!(await connect())) throw new Error(state.error || t('尚未連線'));
    return preview(req);
  },
  placeOrder,
  cancel,
  closePosition,
  reversePosition,
  setTpsl,
  modifyOrderPrice,
  updatePending,
  setEnv,
  setCredentials,
  setPrivateKey,
  clearCredentials,
  getLeverage,
  setSymbolLeverage,
  setOneWay,
  setDefaultNotional,
  setStopOptions,
  onFill,
  paperReset,
  paperSetFees,
  test,
  shutdown,
};
