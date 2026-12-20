/**
 * Drawing with the mouse on one panel: the tools, and grabbing what is there.
 * The shapes are the cards' own (chart.js's levels, trends and rects); the
 * list behind them is drawings.js, shared by the panels.
 *
 * A trend line or a box is dragged out, or given as two clicks. Ctrl snaps to
 * the nearest open, high, low or close, as on the cards.
 */

import { el } from '../util.js';
import { t } from '../i18n.js';
import { DRAWING_COLORS } from '../drawing-colors.js';
import { moved } from './drawings.js';

/** Less than this between press and release is a click, not a drag. */
const CLICK_PX = 4;

export class DrawingLayer {
  /**
   * @param {HTMLElement} box the chart's element
   * @param {import('../chart.js').CardChart} card
   * @param {import('./drawings.js').Drawings} drawings
   */
  constructor(box, card, drawings) {
    this.box = box;
    this.card = card;
    this.drawings = drawings;
    /** The press under way: {hit, from, x, y, original} for a grab, {x, y} for a new one. */
    this.press = null;
    this.menu = null;

    const listen = (target, type, fn, capture = false) => {
      target.addEventListener(type, fn, capture);
      this.off.push(() => target.removeEventListener(type, fn, capture));
    };
    this.off = [];
    // Captured, so that the chart does not pan along.
    listen(box, 'mousedown', (e) => this.onDown(e), true);
    listen(window, 'mousemove', (e) => this.onMove(e));
    listen(window, 'mouseup', (e) => this.onUp(e));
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
    const at = this.anchor(p, e);
    if (!at) return;
    if (drawings.tool !== 'cursor') {
      e.preventDefault();
      e.stopPropagation();
      if (drawings.tool === 'level') drawings.put({ kind: 'level', color: null, a: at });
      else if (drawings.draft) drawings.put({ ...drawings.draft, b: at });
      else {
        this.press = { x: p.x, y: p.y };
        drawings.setDraft({ id: '__draft__', kind: drawings.tool, color: null, a: at, b: at });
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
    const { drawings, press } = this;
    const p = this.point(e);
    if (press && press.hit) {
      if (!press.going && Math.hypot(p.x - press.x, p.y - press.y) < CLICK_PX) return;
      press.going = true;
      const to = this.anchor(p, e);
      if (to) drawings.setDraft(moved(press.original, press.hit, press.from, to));
      return;
    }
    if (drawings.draft && drawings.tool !== 'cursor') {
      // Follows the pointer on whichever panel it is over.
      const to = (press || p.inside) && this.anchor(p, e);
      if (to) drawings.setDraft({ ...drawings.draft, b: to });
      return;
    }
    const hit = p.inside && drawings.tool === 'cursor' && this.box.contains(e.target) ? this.hit(p) : null;
    this.card.trends.setActive(hit ? hit.id : null);
    this.card.rects.setActive(hit ? hit.id : null);
    this.card.setActiveLevel(hit ? hit.id : null);
    this.box.classList.toggle('is-over', !!hit);
  }

  onUp(e) {
    const { drawings, press } = this;
    if (!press) return;
    this.press = null;
    if (press.hit) {
      if (press.going && drawings.draft) drawings.put(drawings.draft);
      return;
    }
    const p = this.point(e);
    // A click: the second one will end it.
    if (!drawings.draft || Math.hypot(p.x - press.x, p.y - press.y) < CLICK_PX) return;
    drawings.put(drawings.draft);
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
      DRAWING_COLORS.map((c) =>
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
  }

  destroy() {
    for (const off of this.off) off();
    this.closeMenu();
    this.box.classList.remove('is-drawing', 'is-over');
  }
}
