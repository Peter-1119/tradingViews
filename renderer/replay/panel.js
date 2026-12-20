/**
 * One chart of the replay: an interval picker over a CardChart fed from the
 * tape. It owns no state of the replay itself, so any number can look at the
 * same tape at different intervals.
 */

import { el } from '../util.js';
import { CardChart } from '../chart.js';
import { OpensPrimitive } from './opens-primitive.js';
import { OrderLines } from './order-lines.js';
import { DrawingLayer } from './drawing-layer.js';

export const INTERVALS = Object.freeze({ '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 });

/** Candles drawn when an interval is opened: two weeks of 5m, and room to play a month more. */
const SHOWN = 4000;
const HELD = 14000;

export class Panel {
  /** @param {{interval: string, upDownColor: string, timezone: string, onInterval: (interval: string) => void,
   *          onFocus: () => void, onDrag: (id: string, price: number, done: boolean) => void}} options */
  constructor({ interval, upDownColor, timezone, onInterval, onFocus, onDrag }) {
    this.interval = INTERVALS[interval] ? interval : '5m';
    this.upDownColor = upDownColor;
    this.timezone = timezone;
    this.onInterval = onInterval;
    this.onDrag = onDrag;
    this.chart = null;
    this.tape = null;
    /** The tape's cursor as of the last draw. */
    this.drawn = -1;
    this.buttons = Object.keys(INTERVALS).map((id) =>
      el('button.rp-seg__btn', { type: 'button', text: id, dataset: { id }, onclick: () => this.setInterval(id) })
    );
    this.box = el('div.rp-chart');
    this.root = el('section.rp-panel', {}, el('div.rp-panel__bar.rp-seg', {}, this.buttons), this.box);
    this.root.addEventListener('pointerdown', onFocus, true);
    this.markInterval();
  }

  get seconds() {
    return INTERVALS[this.interval];
  }

  /** Show a tape; `formatters` label its times, null for the chart's own. A new chart each time: the library caches labels. */
  load(tape, formatters, layers, drawings) {
    this.close();
    this.tape = tape;
    this.chart = new CardChart(this.box, { upDownColor: this.upDownColor, timezone: this.timezone, maxBars: HELD });
    if (formatters) this.chart.formatters = formatters;
    this.opens = new OpensPrimitive(this.chart);
    this.chart.priceSeries.attachPrimitive(this.opens);
    this.orders = new OrderLines(this.box, this.chart, this.onDrag);
    // After the order lines, which are asked first.
    this.drawing = new DrawingLayer(this.box, this.chart, drawings);
    this.setLayers(layers);
    this.redraw();
    this.chart.resetView();
  }

  /** {volume, rsi, macd, boll, opens}, all booleans. */
  setLayers(layers) {
    this.layers = layers;
    if (!this.chart) return;
    // No thin-volume marks: the live half of them reads the wall clock.
    this.chart.setVolumeOptions({ threshold: null, intervalSec: this.seconds, overlay: true });
    this.chart.setVolumeVisible(layers.volume);
    this.chart.setIndicators({ rsi: layers.rsi ? 14 : null, macd: layers.macd });
    this.chart.setBollinger(layers.boll ? { period: 20, mult: 2 } : null);
    this.opens.enabled = layers.opens && this.seconds <= 3600;
    this.chart.chart.timeScale().applyOptions({});
  }

  setInterval(interval) {
    if (!INTERVALS[interval] || interval === this.interval) return;
    this.interval = interval;
    this.markInterval();
    if (this.chart) {
      this.setLayers(this.layers);
      this.redraw();
      this.chart.resetView();
    }
    this.onInterval(interval);
  }

  markInterval() {
    for (const b of this.buttons) b.classList.toggle('is-active', b.dataset.id === this.interval);
  }

  redraw() {
    if (!this.chart) return;
    // Measured in bars, which are about to be others.
    this.drawing.clearMeasure();
    this.chart.setData(this.tape.bars(this.seconds, SHOWN));
    this.drawn = this.tape.cursor;
  }

  /** Catch up with the tape: the candles that changed going forward, all of them going back. */
  sync() {
    if (!this.chart || this.drawn === this.tape.cursor) return;
    if (this.tape.cursor < this.drawn) {
      const scale = this.chart.chart.timeScale();
      const range = scale.getVisibleLogicalRange();
      const last = this.chart.bars.length;
      this.redraw();
      // Keep the zoom: the same distance from the new last bar as before.
      const shift = this.chart.bars.length - last;
      if (range) scale.setVisibleLogicalRange({ from: range.from + shift, to: range.to + shift });
      return;
    }
    for (const bar of this.tape.barsSince(this.seconds, this.drawn)) this.chart.update(bar);
    this.drawn = this.tape.cursor;
  }

  resetView() {
    if (this.chart) this.chart.resetView();
  }

  close() {
    if (this.chart) {
      this.drawing.destroy();
      this.orders.destroy();
      this.chart.destroy();
    }
    this.chart = null;
  }

  destroy() {
    this.close();
    this.root.remove();
  }
}
