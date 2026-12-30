/**
 * The DataProvider card renderers actually use: a thin proxy to the hub.
 *
 * It satisfies the same interface as BinanceProvider, so the chart and UI
 * layers cannot tell whether data arrives over a socket in this process or
 * over IPC from the hub — which is the point of the abstraction (spec 6).
 *
 * One proxy per market, mirroring the hub's one provider per market. Every
 * event from the hub names its market, and each proxy ignores the other's:
 * a card that just switched market keeps its subId, so a frame still in flight
 * from the old side would otherwise land on the new chart.
 */

import { DataProvider, STATUS } from './provider.js';
import { unwrap } from './fetch-json.js';

export const MARKET_IDS = ['spot', 'perp'];

export class RemoteProvider extends DataProvider {
  constructor(market = 'spot') {
    super();
    this.market = market;
    this.bridge = window.stockcard.datafeed;
    /** subId -> handlers */
    this.subs = new Map();
    /** subId -> {symbol, interval} it is subscribed to now. */
    this.subKeys = new Map();
    this.status = STATUS.IDLE;
    this.statusListeners = new Set();

    const route = (handlerName, field) => (payload) => {
      if (!payload || payload.market !== this.market) return;
      const handlers = this.subs.get(payload.subId);
      if (handlers && handlers[handlerName]) handlers[handlerName](payload[field]);
    };
    // A switch of interval or symbol keeps the subId, and bars of the old one
    // already sent by the hub arrive after the new history is drawn. A 1h bar
    // on a 4h chart lands after the last 4h bar as a new candle, and every
    // live 4h update after it is older, so it is dropped and the chart stops.
    // Bars say what they are bars of; anything not of the current one goes.
    const routeBar = route('onBar', 'bar');
    this.bridge.onBar((payload) => {
      const key = payload && this.subKeys.get(payload.subId);
      if (key && payload.interval && (payload.interval !== key.interval || payload.symbol !== key.symbol)) return;
      routeBar(payload);
    });
    this.bridge.onTicker(route('onTicker', 'ticker'));
    this.bridge.onFunding(route('onFunding', 'funding'));
    this.bridge.onOI(route('onOI', 'oi'));
    this.bridge.onFootprint(route('onFootprint', 'footprint'));
    this.bridge.onSweep(route('onSweep', 'sweep'));
    this.bridge.onWalls(route('onWalls', 'walls'));
    this.bridge.onLiq(route('onLiq', 'events'));
    this.bridge.onGauge(route('onGauge', 'update'));
    this.bridge.onCoinbase(route('onCoinbase', 'update'));

    this.bridge.onStatus(({ market, status }) => {
      if (market !== this.market || this.status === status) return;
      this.status = status;
      for (const cb of this.statusListeners) cb(status);
    });
  }

  get name() {
    return this.market === 'perp' ? 'Binance USD-M' : 'Binance Spot';
  }

  call(method, args) {
    return this.bridge.call(this.market, method, args).then(unwrap);
  }

  getHistory(symbol, interval, limit = 500) {
    return this.call('getHistory', [symbol, interval, limit]);
  }

  getRange(symbol, interval, startMs, endMs) {
    return this.call('getRange', [symbol, interval, startMs, endMs]);
  }

  getTicker(symbol) {
    return this.call('getTicker', [symbol]);
  }

  /** @returns {Promise<{symbol, markPrice, fundingRate, nextFundingTime}|null>} null on spot */
  getFunding(symbol) {
    return this.call('getFunding', [symbol]);
  }

  /** Perpetuals only: {symbol, time, accounts: {long, short}, top: {long, short}|null}. */
  getLongShortRatio(symbol) {
    return this.call('getLongShortRatio', [symbol]);
  }

  /** Perpetuals only: [{time (ms), value, valueUsd}], 5m and up, 30 days deep. */
  getOpenInterestHist(symbol, period, startMs, endMs) {
    return this.call('getOpenInterestHist', [symbol, period, startMs, endMs]);
  }

  /** Perpetuals only: [{time (ms), accounts, top}], long/short ratios, 5m to 1d, 30 days deep. */
  getLongShortHist(symbol, period, startMs, endMs) {
    return this.call('getLongShortHist', [symbol, period, startMs, endMs]);
  }

  /**
   * Footprint for a subscription, on or off. On, resolves with the minutes
   * held from `fromSec`; the subscription's onFootprint then hears changes.
   */
  setFootprint(subId, enabled, fromSec) {
    return this.call('setFootprint', [subId, enabled, fromSec]);
  }

  /**
   * Big taker orders for a subscription, on or off. On, resolves with
   * {sweeps, cutoffs} from `fromSec`; the subscription's onSweep then hears
   * each new one.
   */
  setFlow(subId, enabled, fromSec) {
    return this.call('setFlow', [subId, enabled, fromSec]);
  }

  /**
   * Order-book walls for a subscription, on or off; `both` adds the other
   * market's book. On, resolves with {sources: [...]}; the subscription's
   * onWalls then hears each second's news, one source at a time.
   */
  setWalls(subId, enabled, both = false, fromMs = 0) {
    return this.call('setWalls', [subId, enabled, both, fromMs]);
  }

  /**
   * Liquidations on Binance, Bybit and OKX for a subscription, on or off: the
   * perpetual's own, or a spot card's perpetual counterpart. On, resolves
   * with {symbol, events, since} from `fromSec`; the subscription's onLiq
   * then hears new events each second.
   */
  setLiquidations(subId, enabled, fromSec = 0) {
    return this.call('setLiquidations', [subId, enabled, fromSec]);
  }

  /**
   * The depth and liquidation gauge for a subscription, on or off: resolves
   * with {book, liq} (hub.js setGauge); the subscription's onGauge then hears
   * each second's depth and new liquidations.
   */
  setGauge(subId, enabled, fromSec = 0) {
    return this.call('setGauge', [subId, enabled, fromSec]);
  }

  /**
   * Coinbase's trades for a subscription, on or off, in buckets of `step`
   * seconds from `fromSec`: resolves with {product, factor, quote, buckets,
   * since, filling}, or {product: null} when Coinbase has no dollar pair;
   * the subscription's onCoinbase hears the changes.
   */
  setCoinbase(subId, enabled, step = 60, fromSec = 0) {
    return this.call('setCoinbase', [subId, enabled, step, fromSec]);
  }

  /** Coinbase's dollar pair for a Binance symbol ({product, factor, quote}), or null when Coinbase lists none. */
  coinbaseProduct(symbol) {
    return this.call('coinbaseProduct', [symbol]);
  }

  /** Coinbase candles ({time, close}, oldest first) for `product`, `granularity` seconds each. */
  coinbaseCandles(product, granularity, fromSec, toSec) {
    return this.call('coinbaseCandles', [product, granularity, fromSec, toSec]);
  }

  /**
   * Bybit's and OKX's 5m bars and open interest for a Binance perpetual, on
   * its scale: {bybit: {bars, oi}|null, okx: {bars, oi}|null}.
   */
  venueHistory(symbol, fromMs, toMs) {
    return this.call('venueHistory', [symbol, fromMs, toMs]);
  }

  searchSymbols(query) {
    return this.call('searchSymbols', [query]);
  }

  /** The same instrument on `toMarket` (PEPEUSDT -> 1000PEPEUSDT), or null. */
  counterpart(symbol, toMarket) {
    return this.call('counterpart', [symbol, this.market, toMarket]);
  }

  subscribe(subId, symbol, interval, handlers = {}) {
    this.subs.set(subId, handlers);
    this.subKeys.set(subId, { symbol: String(symbol).toUpperCase(), interval });
    this.bridge.subscribe(subId, this.market, symbol, interval);
  }

  unsubscribe(subId) {
    if (!this.subs.has(subId)) return;
    this.subs.delete(subId);
    this.subKeys.delete(subId);
    this.bridge.unsubscribe(subId, this.market);
  }

  getStatus() {
    return this.status;
  }

  onStatusChange(cb) {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }
}

/** One proxy per market per renderer; every card in the window shares it. */
const shared = new Map();

export function getProvider(market = 'spot') {
  const key = MARKET_IDS.includes(market) ? market : 'spot';
  if (!shared.has(key)) shared.set(key, new RemoteProvider(key));
  return shared.get(key);
}
