/**
 * Entry, stop and target as lines on one panel's price chart, the movable ones
 * dragged with the mouse; and marks where trades were opened and closed.
 * Lines are painted by the cards' TradePrimitive; their labels are DOM.
 */

import { el } from '../util.js';
import { createSeriesMarkers } from '../vendor/lightweight-charts.mjs';
import { TradePrimitive } from '../trade/trade-primitive.js';

const GRAB_PX = 6;
const SNAP_PX = 14;

export class OrderLines {
  /**
   * @param {HTMLElement} box the chart's element
   * @param {import('../chart.js').CardChart} card
   * @param {(id: string, price: number, done: boolean) => void} onDrag
   */
  constructor(box, card, onDrag) {
    this.box = box;
    this.primitive = new TradePrimitive(card);
    card.priceSeries.attachPrimitive(this.primitive);
    this.markers = createSeriesMarkers(card.priceSeries, []);
    this.labels = el('div.rp-lines');
    box.append(this.labels);
    this.primitive.onLayout = (items) => this.place(items);
    /** The id of the line being dragged. */
    this.drag = null;

    const yOf = (e) => e.clientY - box.getBoundingClientRect().top;
    const near = (e) => {
      if (e.clientX - box.getBoundingClientRect().left > box.clientWidth - card.priceScaleWidth()) return null;
      const y = yOf(e);
      const close = this.primitive.layout.filter((it) => it.drag && Math.abs(it.y - y) <= GRAB_PX);
      return close.sort((a, b) => Math.abs(a.y - y) - Math.abs(b.y - y))[0] || null;
    };
    const report = (e, done) => {
      // Ctrl snaps to the candle under the pointer, for a stop at a low.
      const x = e.clientX - box.getBoundingClientRect().left;
      const price = card.priceAt(x, yOf(e), { magnet: e.ctrlKey, maxSnapPx: SNAP_PX });
      if (price > 0) onDrag(this.drag, price, done);
    };
    this.onDown = (e) => {
      // A drawing tool in hand comes first, and so does measuring.
      const hit = e.button === 0 && !e.shiftKey && !box.classList.contains('is-drawing') && near(e);
      if (!hit) return;
      this.drag = hit.id;
      // Before the chart sees it, or it pans along.
      e.preventDefault();
      e.stopPropagation();
    };
    this.onMove = (e) => {
      if (this.drag) report(e, false);
      else box.classList.toggle('is-grab', !!near(e));
    };
    this.onUp = (e) => {
      if (!this.drag) return;
      report(e, true);
      this.drag = null;
    };
    box.addEventListener('mousedown', this.onDown, true);
    window.addEventListener('mousemove', this.onMove);
    window.addEventListener('mouseup', this.onUp);
  }

  /** @param {{id, price, color, label, drag?: boolean, dash?: number[]}[]} items */
  set(items) {
    // Off the top until the chart has laid them out.
    this.labels.replaceChildren(...items.map((it) => el('span.rp-line', { text: it.label, style: `--c:${it.color};transform:translateY(-100px)` })));
    this.primitive.setItems(items.map((it) => ({ ...it, axis: true })));
  }

  place(items) {
    const at = new Map(items.map((it) => [it.id, it.y]));
    this.primitive.items.forEach((it, i) => {
      const node = this.labels.children[i];
      if (node) node.style.transform = `translateY(${Math.round(at.get(it.id) ?? -100)}px)`;
    });
  }

  /** A mark at each fill up to `now`, on the candle of `sec` seconds it belongs to. */
  mark(trades, position, sec, now) {
    const candle = (time) => Math.floor((time - 1) / sec) * sec;
    const out = [];
    const entry = (x) => {
      const long = x.side > 0;
      out.push({ time: candle(x.openedAt), position: long ? 'belowBar' : 'aboveBar', shape: long ? 'arrowUp' : 'arrowDown', color: '#4f8ff7' });
    };
    for (const x of trades) {
      entry(x);
      const text = `${x.r >= 0 ? '+' : '−'}${Math.abs(x.r).toFixed(2)}R`;
      out.push({ time: candle(x.closedAt), position: x.side > 0 ? 'aboveBar' : 'belowBar', shape: 'circle', color: x.net > 0 ? '#22c37a' : '#ed5465', text });
    }
    if (position) entry(position);
    this.markers.setMarkers(out.filter((m) => m.time < now).sort((a, b) => a.time - b.time));
  }

  destroy() {
    this.box.removeEventListener('mousedown', this.onDown, true);
    window.removeEventListener('mousemove', this.onMove);
    window.removeEventListener('mouseup', this.onUp);
    this.labels.remove();
  }
}
