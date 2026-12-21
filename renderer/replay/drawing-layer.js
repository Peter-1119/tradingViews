/**
 * Drawing with the mouse on one panel: the tools, and grabbing what is there.
 * The shapes are the cards' own (chart.js's levels, trends, rects and fibs); the
 * list behind them is drawings.js, shared by the panels.
 *
 * A trend line or a box is dragged out, or given as two clicks. Ctrl snaps to
 * the nearest open, high, low or close; Shift keeps a line level or upright and
 * a move to one direction. Shift and drag anywhere else measures. All as on the
 * cards.
 */

import { el } from '../util.js';
import { t } from '../i18n.js';
import { DRAWING_COLORS } from '../drawing-colors.js';
import { FIB_DEFAULT } from '../fib-primitive.js';
import { moved, reference } from './drawings.js';

/** Less than this between press and release is a click, not a drag. */
const CLICK_PX = 4;
/** The cards' ratios, and the first ones past the swing: at a new high there is nothing else to go by. */
const RATIOS = [...FIB_DEFAULT, '-0.272', '-0.618', '-1'];

export class DrawingLayer {
  /**
   * @param {HTMLElement} box the chart's element
   * @param {import('../chart.js').CardChart} card
   * @param {import('./drawings.js').Drawings} drawings
   * @param {() => string} interval the chart's, kept with what is drawn on it
   */
  constructor(box, card, drawings, interval) {
    this.box = box;
    this.interval = interval;
    this.card = card;
    this.drawings = drawings;
    /** The press under way: {hit, from, x, y, original} for a grab, {x, y} for a new one, {measure} for a measure. */
    this.press = null;
    this.menu = null;
    /** Where the pointer was last, for the keys. */
    this.last = null;
    card.fibLayer.setRatios(RATIOS);

    const listen = (target, type, fn, capture = false) => {
      target.addEventListener(type, fn, capture);
      this.off.push(() => target.removeEventListener(type, fn, capture));
    };
    this.off = [];
    // Captured, so that the chart does not pan along.
    listen(box, 'mousedown', (e) => this.onDown(e), true);
    listen(window, 'mousemove', (e) => this.onMove(e));
    listen(window, 'mouseup', (e) => this.onUp(e));
    listen(window, 'keydown', (e) => this.onKey(e));
    listen(window, 'keyup', (e) => this.onKey(e));
    listen(box, 'dblclick', (e) => this.onDouble(e), true);
    listen(box, 'contextmenu', (e) => this.onContext(e));
    listen(window, 'mousedown', (e) => this.menu && !this.menu.contains(e.target) && this.closeMenu(), true);
    this.render();
  }

  /** Pointer position on the price pane, or null when it is elsewhere. */
  point(e) {
    const r = this.box.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const inside = x >= 0 && y >= 0 && x < r.width - this.card.priceScaleWidth() && y < this.card.chart.panes()[0].getHeight();
    return { x, y, inside };
  }

  anchor(p, e) {
    return this.card.anchorAt(p.x, p.y, { magnet: e.ctrlKey });
  }

  /** {id, part} of the drawing under a point; a box's inside only for `deep`. */
  hit(p, deep = false) {
    const fib = this.card.fibLayer.hitTest(p.x, p.y);
    if (fib) return { id: fib.id, part: fib.end };
    const line = this.card.trends.hitTest(p.x, p.y);
    if (line) return line;
    const rect = this.card.rects.hitTest(p.x, p.y);
    if (rect && rect.part !== 'inside') return rect;
    const level = this.card.levelAt(p.y);
    if (level) return { id: level, part: 'level' };
    return deep ? rect : null;
  }

  onDown(e) {
    const p = this.point(e);
    // Prevented: an order line took it.
    if (e.button !== 0 || e.defaultPrevented || !p.inside) return;
    const { drawings } = this;
    this.clearMeasure();
    if (e.shiftKey && drawings.tool !== 'trend' && !drawings.draft) {
      const from = this.card.pointAt(p.x, p.y, { magnet: e.ctrlKey });
      if (!from) return;
      e.preventDefault();
      e.stopPropagation();
      this.press = { measure: { from, to: from } };
      return;
    }
    const at = this.anchor(p, e);
    if (!at) return;
    if (drawings.tool !== 'cursor') {
      e.preventDefault();
      e.stopPropagation();
      if (drawings.tool === 'level') drawings.put({ kind: 'level', color: null, a: at, iv: this.interval() });
      else if (drawings.draft) this.finish({ ...drawings.draft, b: this.end(p, e) });
      else {
        this.press = { x: p.x, y: p.y };
        drawings.setDraft({ id: '__draft__', kind: drawings.tool, color: null, a: at, b: at, iv: this.interval() });
        return;
      }
      drawings.setTool('cursor');
      return;
    }
    const hit = this.hit(p);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    this.press = { x: p.x, y: p.y, hit, from: this.card.anchorAt(p.x, p.y), original: drawings.get(hit.id) };
  }

  onMove(e) {
    this.last = { clientX: e.clientX, clientY: e.clientY };
    if (this.follow(e)) return;
    const { drawings } = this;
    const p = this.point(e);
    const hit = p.inside && drawings.tool === 'cursor' && this.box.contains(e.target) ? this.hit(p) : null;
    const held = hit && drawings.get(hit.id);
    this.card.fibLayer.setHover(held && held.kind === 'fib' ? { id: hit.id, end: hit.part } : null);
    this.card.trends.setActive(hit ? hit.id : null);
    this.card.rects.setActive(hit ? hit.id : null);
    this.card.setActiveLevel(hit ? hit.id : null);
    this.box.classList.toggle('is-over', !!hit);
  }

  /**
   * What is being drawn, moved or measured follows the pointer; false when
   * there is no such thing. Also asked when Ctrl or Shift goes down or up.
   */
  follow(e) {
    const { drawings, press, card } = this;
    const p = this.point(e);
    if (press && press.measure) {
      press.measure.to = card.pointAt(p.x, p.y, { magnet: e.ctrlKey }) || press.measure.to;
      card.measureLayer.set({ ...press.measure });
      return true;
    }
    if (press && press.hit) {
      if (!press.going && Math.hypot(p.x - press.x, p.y - press.y) < CLICK_PX) return true;
      press.going = true;
      const ref = reference(press.original, press.hit);
      // The whole of a shape is moved by an offset, which a snap would upset.
      let to = ref || press.hit.part === 'level' ? this.anchor(p, e) : card.anchorAt(p.x, p.y);
      if (to && e.shiftKey && press.hit.part !== 'level' && press.original.kind !== 'fib') to = this.straighten(ref || press.from, to, p);
      if (to) drawings.setDraft(moved(press.original, press.hit, press.from, to));
      return true;
    }
    const { draft } = drawings;
    if (!draft || drawings.tool === 'cursor') return false;
    // On whichever panel the pointer is over.
    const to = (press || p.inside) && this.end(p, e);
    if (to) drawings.setDraft({ ...draft, b: to });
    return true;
  }

  /** The far end of the new line or box; Shift keeps a line level or upright. */
  end(p, e) {
    const { draft } = this.drawings;
    const at = this.anchor(p, e);
    return at && e.shiftKey && draft.kind === 'trend' ? this.straighten(draft.a, at, p) : at;
  }

  /** `to` on the horizontal or the vertical through `from`, whichever the pointer is nearer to. */
  straighten(from, to, p) {
    const at = this.card.anchorToPixel(from);
    const level = !at || Math.abs(p.x - at.x) >= Math.abs(p.y - at.y);
    return level ? { time: to.time, price: from.price } : { time: from.time, price: to.price };
  }

  /** Ctrl and Shift work at once, without waiting for the mouse to move. */
  onKey(e) {
    if ((e.key === 'Shift' || e.key === 'Control') && this.last) this.follow({ ...this.last, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey });
  }

  /** Keep a new one; a retracement of no height is none. */
  finish(drawing) {
    if (drawing.kind !== 'fib' || drawing.a.price !== drawing.b.price) this.drawings.put(drawing);
  }

  clearMeasure() {
    this.card.measureLayer.set(null);
  }

  onUp(e) {
    const { drawings, press } = this;
    if (!press) return;
    this.press = null;
    // The reading stays until the next press.
    if (press.measure) return;
    if (press.hit) {
      if (press.going && drawings.draft) drawings.put(drawings.draft);
      return;
    }
    const p = this.point(e);
    // A click: the second one will end it.
    if (!drawings.draft || Math.hypot(p.x - press.x, p.y - press.y) < CLICK_PX) return;
    this.finish(drawings.draft);
    drawings.setTool('cursor');
  }

  onDouble(e) {
    const p = this.point(e);
    const hit = p.inside && this.drawings.tool === 'cursor' && this.hit(p, true);
    if (!hit) return;
    e.stopPropagation();
    this.drawings.remove(hit.id);
  }

  onContext(e) {
    e.preventDefault();
    const p = this.point(e);
    const hit = p.inside && this.hit(p, true);
    this.closeMenu();
    if (!hit) return;
    const drawing = this.drawings.get(hit.id);
    const pick = (fn) => () => {
      this.closeMenu();
      fn();
    };
    this.menu = el(
      'div.rp-menu',
      {},
      // A retracement has the one colour.
      (drawing.kind === 'fib' ? [] : DRAWING_COLORS).map((c) =>
        el('button.rp-swatch', {
          type: 'button',
          title: c.label,
          style: `--c:${c.value || '#5b9cff'}`,
          class: drawing.color === c.value ? 'is-active' : '',
          onclick: pick(() => this.drawings.put({ ...drawing, color: c.value })),
        })
      ),
      el('button.rp-btn', { type: 'button', text: t('刪除'), onclick: pick(() => this.drawings.remove(hit.id)) })
    );
    this.box.append(this.menu);
    this.menu.style.left = `${Math.max(0, Math.min(p.x, this.box.clientWidth - this.menu.offsetWidth - 4))}px`;
    this.menu.style.top = `${Math.max(0, Math.min(p.y, this.box.clientHeight - this.menu.offsetHeight - 4))}px`;
  }

  closeMenu() {
    if (this.menu) this.menu.remove();
    this.menu = null;
  }

  /** Show the list as it is now. */
  render() {
    const { drawings, card, box } = this;
    const { draft } = drawings;
    box.classList.toggle('is-drawing', drawings.tool !== 'cursor');
    card.setLevels(drawings.shown('level').map((d) => ({ id: d.id, price: d.a.price, color: d.color })));
    // The draft of a line or box is drawn by its primitive, dashed while new.
    card.trends.setLines(drawings.list.filter((d) => d.kind === 'trend'));
    card.trends.setDraft(draft && draft.kind === 'trend' ? draft : null);
    card.rects.setRects(drawings.list.filter((d) => d.kind === 'rect'));
    card.rects.setDraft(draft && draft.kind === 'rect' ? draft : null);
    card.fibLayer.set(drawings.shown('fib'));
  }

  destroy() {
    for (const off of this.off) off();
    this.closeMenu();
    this.box.classList.remove('is-drawing', 'is-over');
  }
}
