/**
 * Nested opens: each hour's open drawn from the hour to the close of its 4h
 * candle, each 4h open to the close of its day, each day's open to the close
 * of its week -- the opens a move turns at, kept only as long as the candle
 * above them is still forming. A series primitive, as htf-primitive.js is.
 *
 * Worked out from the chart's own candles, so it needs no data of its own and
 * is right on the cards and in the replay alike: an open is the open of the
 * first candle in its period. Only periods longer than the chart's candles are
 * drawn; on a 1h chart every candle's open would be one.
 *
 * Periods are the exchange's: UTC, the week from Monday.
 *
 * Two ways to draw the lines still in play: 'full' runs each to the close of
 * the candle above it, out over the empty space ahead; 'live' stops each at the
 * candle now forming, so that it grows with time and keeps clear of whatever
 * is drawn ahead of the price.
 */

const HOUR = 3600;
const DAY = 86400;
const WEEK = 7 * DAY;
/** 1970-01-05, the first Monday: weeks are counted from it. */
const MONDAY = 4 * DAY;

export const NESTED_MODES = Object.freeze(['full', 'live']);

/**
 * Shortest first; `until` is when the period above it ends. Bright and thicker
 * as the period gets longer, apart from the opens' teal, violet and pink: the
 * defaults, which nested-style.js lets each level change.
 */
export const NESTED = Object.freeze([
  { id: '1H', sec: HOUR, until: (t) => (Math.floor(t / (4 * HOUR)) + 1) * 4 * HOUR, color: '#e5e7eb', width: 1.25 },
  { id: '4H', sec: 4 * HOUR, until: (t) => (Math.floor(t / DAY) + 1) * DAY, color: '#ff8a00', width: 2 },
  { id: '1D', sec: DAY, until: (t) => Math.floor((t - MONDAY) / WEEK + 1) * WEEK + MONDAY, color: '#2f7bff', width: 2.5 },
]);

const FONT = "10px 'Segoe UI', -apple-system, 'Noto Sans TC', 'Microsoft JhengHei', sans-serif";
/** A line still in play is named at its start when it is at least this long, in px. */
const TAG_MIN_PX = 24;

/**
 * Every nested open in `bars`: {level, price, from, to}, in unix seconds, `to`
 * maybe still ahead. Periods of `shortest` seconds or less are left out, and so
 * is the first period of each when the bars begin partway through it: its
 * open is not among them. Exported for the tests.
 */
export function nestedOpens(bars, shortest) {
  const out = [];
  for (const level of NESTED) {
    if (level.sec <= shortest) continue;
    let period = null;
    for (const bar of bars) {
      const start = Math.floor(bar.time / level.sec) * level.sec;
      if (start === period) continue;
      const partial = period === null && bar.time !== start;
      period = start;
      if (!partial) out.push({ level: level.id, price: bar.open, from: start, to: level.until(start) });
    }
  }
  return out;
}

/** The names of the lines still in play, over the candles. */
class TagRenderer {
  constructor(source) {
    this.source = source;
  }

  draw(target) {
    const tagged = this.source.lines.filter((l) => l.tag);
    if (!tagged.length) return;
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      ctx.save();
      ctx.font = `600 ${FONT.replace('10px', `${Math.round(10 * vr)}px`)}`;
      ctx.textBaseline = 'middle';
      const padX = 3 * hr;
      const h = Math.round(13 * vr);
      for (const l of tagged) {
        // A chip in the line's colour, readable over the candles.
        const y = Math.round(l.y * vr);
        const x = Math.round(l.x0 * hr);
        const w = Math.ceil(ctx.measureText(l.tag).width) + 2 * padX;
        ctx.fillStyle = l.color;
        ctx.fillRect(x, y - h / 2, w, h);
        ctx.fillStyle = '#0b0e14';
        ctx.fillText(l.tag, x + padX, y + 0.5 * vr);
      }
      ctx.restore();
    });
  }
}

/** The lines, beneath the candles. */
class LineRenderer {
  constructor(source) {
    this.source = source;
  }

  draw() {
    /* in drawBackground */
  }

  drawBackground(target) {
    const { lines } = this.source;
    if (!lines.length) return;
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      ctx.save();
      for (const l of lines) {
        // Under a device pixel, a pixel at that share of the colour: a thin
        // line rather than a blurred one.
        const exact = l.width * hr;
        const width = Math.max(1, Math.round(exact));
        const y = Math.round(l.y * vr) + (width % 2 ? 0.5 : 0);
        ctx.globalAlpha = Math.min(1, exact);
        ctx.strokeStyle = l.color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(Math.round(l.x0 * hr), y);
        ctx.lineTo(Math.round(l.x1 * hr), y);
        ctx.stroke();
      }
      ctx.restore();
    });
  }
}

class PaneView {
  constructor(renderer, z) {
    this.rendererInstance = renderer;
    this.z = z;
  }

  zOrder() {
    return this.z;
  }

  renderer() {
    return this.rendererInstance;
  }
}

export class NestedOpensPrimitive {
  /** @param {import('./chart.js').CardChart} card  for its bars and conversions */
  constructor(card) {
    this.card = card;
    this.enabled = false;
    this.mode = 'full';
    this.lines = [];
    /** {[level id]: {color, width}}; null for NESTED's own. */
    this.style = null;
    this.requestUpdate = null;
    /** The opens worked out, and from which candles. */
    this.cache = { bars: null, key: '', opens: [] };
    this.views = [new PaneView(new LineRenderer(this), 'bottom'), new PaneView(new TagRenderer(this), 'top')];
  }

  attached({ requestUpdate }) {
    this.requestUpdate = requestUpdate;
  }

  detached() {
    this.requestUpdate = null;
  }

  paneViews() {
    return this.views;
  }

  updateAllViews() {
    this.lines = this.enabled ? this.layout() : [];
  }

  setEnabled(enabled, mode = this.mode) {
    const next = NESTED_MODES.includes(mode) ? mode : 'full';
    if (this.enabled === !!enabled && this.mode === next) return;
    this.enabled = !!enabled;
    this.mode = next;
    if (this.requestUpdate) this.requestUpdate();
  }

  setStyle(style) {
    this.style = style;
    if (this.requestUpdate) this.requestUpdate();
  }

  /**
   * The opens, again only when a candle has been added or the history has
   * changed. The array itself is part of the key: another symbol's history
   * comes as a new array of the same length over the same times, and its
   * opens are at other prices.
   */
  opens() {
    const { bars } = this.card;
    if (bars.length < 2) return [];
    const barSec = Math.round(this.card.secondsPerBar());
    const key = `${bars.length}:${bars[0].time}:${bars[bars.length - 1].time}:${barSec}`;
    // Half again the candle, against a gap in the history pulling the average up.
    if (this.cache.bars !== bars || this.cache.key !== key) this.cache = { bars, key, opens: nestedOpens(bars, barSec * 1.5) };
    return this.cache.opens;
  }

  layout() {
    const card = this.card;
    const range = card.chart.timeScale().getVisibleLogicalRange();
    if (!range) return [];
    const colors = Object.fromEntries(NESTED.map((l) => [l.id, (this.style && this.style[l.id]) || l]));
    // Only those whose longer candle has not closed are named: the rest are history.
    const now = card.bars[card.bars.length - 1].time;
    // In 'live', no further than the close of the candle now forming.
    const edge = this.mode === 'live' ? now + Math.round(card.secondsPerBar()) : Infinity;
    const out = [];
    for (const o of this.opens()) {
      // On bar boundaries, as the higher-timeframe boxes are.
      const from = card.logicalFromTime(o.from) - 0.5;
      const to = card.logicalFromTime(Math.min(o.to, edge)) - 0.5;
      if (!(to > range.from - 1 && from < range.to + 1)) continue;
      const x0 = card.logicalToX(from);
      const x1 = card.logicalToX(to);
      const y = card.priceToY(o.price);
      if (x0 === null || x1 === null || y === null || x1 <= x0) continue;
      const { color, width } = colors[o.level];
      out.push({ x0, x1, y, color, width, tag: o.to > now && x1 - x0 >= TAG_MIN_PX ? o.level : '' });
    }
    // Drawn in order, so the longer periods, which come last, end on top:
    // a 4h line is never hidden under an hour's at the same price.
    return out;
  }
}
