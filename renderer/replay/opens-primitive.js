/**
 * The Asian, London and New York opens as thin vertical lines, tagged along the
 * top: where in the day a move happened is half of reading it. Intraday only;
 * on 4h and 1d candles the opens fall inside a bar.
 */

import { opensBetween } from './clock.js';

const FONT_PX = 10;
/** Below this many px between lines the tags run together, so they are left out. */
const TAG_ROOM = 34;

class OpensRenderer {
  constructor(source) {
    this.source = source;
  }

  draw(target) {
    const marks = this.source.layout;
    if (!marks.length) return;
    target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      ctx.save();
      ctx.font = `${Math.round(FONT_PX * vr)}px 'Segoe UI', 'Microsoft JhengHei', sans-serif`;
      ctx.textBaseline = 'top';
      ctx.lineWidth = Math.max(1, Math.floor(hr));
      ctx.setLineDash([2 * vr, 4 * vr]);
      for (const m of marks) {
        const x = Math.round(m.x * hr) + 0.5;
        ctx.globalAlpha = 0.45;
        ctx.strokeStyle = m.color;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, bitmapSize.height);
        ctx.stroke();
        if (!m.tagged) continue;
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = m.color;
        ctx.fillText(m.tag, x + 3 * hr, 3 * vr);
      }
      ctx.restore();
    });
  }
}

export class OpensPrimitive {
  /** @param {import('../chart.js').CardChart} card */
  constructor(card) {
    this.card = card;
    this.enabled = true;
    this.layout = [];
    this.opens = { key: '', list: [] };
    const renderer = new OpensRenderer(this);
    this.views = [{ renderer: () => renderer, zOrder: () => 'bottom' }];
  }

  paneViews() {
    return this.views;
  }

  updateAllViews() {
    this.layout = this.enabled ? this.computeLayout() : [];
  }

  computeLayout() {
    const card = this.card;
    const bars = card.bars;
    if (bars.length < 2 || !card.chart) return [];
    const range = card.chart.timeScale().getVisibleLogicalRange();
    if (!range) return [];
    const from = bars[Math.max(0, Math.min(bars.length - 1, Math.floor(range.from)))].time;
    const to = bars[Math.max(0, Math.min(bars.length - 1, Math.ceil(range.to)))].time;
    // The opens themselves move only when the span does: whole days are asked
    // for, so a pan within a day costs no date arithmetic.
    const key = `${Math.floor(from / 86400)}-${Math.floor(to / 86400)}`;
    if (key !== this.opens.key) {
      const first = Math.floor(from / 86400) * 86400 - 1;
      this.opens = { key, list: opensBetween(first, (Math.floor(to / 86400) + 1) * 86400) };
    }
    const out = [];
    let last = -Infinity;
    for (const open of this.opens.list) {
      // Never a line beyond the last bar: it would be the only thing there.
      if (open.time < from || open.time > to) continue;
      const x = card.logicalToX(card.logicalFromTime(open.time));
      if (x === null) continue;
      out.push({ ...open, x, tagged: x - last >= TAG_ROOM });
      last = x;
    }
    return out;
  }
}
