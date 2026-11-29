/**
 * Bollinger Bands over the candles: the middle line (the mean) and the two
 * bands, on the price pane and its scale. The arithmetic is in indicators.js.
 *
 * Like the oscillator panes, everything is computed once when the bars are
 * replaced (`render`) and after that only the newest point per tick
 * (`update`), from the window carried over the closed bars.
 */

import { LineSeries, LineStyle } from './vendor/lightweight-charts.mjs';
import { Bollinger, Track } from './indicators.js';

const BASIS_COLOR = '#f5a524';
const BAND_COLOR = 'rgba(91, 156, 245, 0.85)';

const point = (time, value) => (Number.isFinite(value) ? { time, value } : { time });

export class BollingerOverlay {
  /** @param {{period: number, mult: number}} opts */
  constructor(card, { period, mult }) {
    this.card = card;
    this.period = period;
    this.mult = mult;
    this.track = new Track(() => new Bollinger(period, mult));
    const common = {
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    };
    const chart = card.chart;
    // Pane 0 is the price pane: the bands share the candles' scale.
    this.upper = chart.addSeries(LineSeries, { ...common, color: BAND_COLOR }, 0);
    this.basis = chart.addSeries(LineSeries, { ...common, color: BASIS_COLOR, lineStyle: LineStyle.Solid }, 0);
    this.lower = chart.addSeries(LineSeries, { ...common, color: BAND_COLOR }, 0);
    this.precision = null;
  }

  /** The bands are prices: shown with the card's precision. */
  applyPrecision() {
    const precision = this.card.precision;
    if (precision === this.precision) return;
    this.precision = precision;
    const priceFormat = { type: 'price', precision, minMove: 10 ** -precision };
    for (const s of [this.upper, this.basis, this.lower]) s.applyOptions({ priceFormat });
  }

  render() {
    this.applyPrecision();
    const bars = this.card.bars;
    const out = this.track.compute(bars);
    this.upper.setData(bars.map((b, i) => point(b.time, out[i].upper)));
    this.basis.setData(bars.map((b, i) => point(b.time, out[i].basis)));
    this.lower.setData(bars.map((b, i) => point(b.time, out[i].lower)));
  }

  update(bar, isNew) {
    const p = this.track.next(this.card.bars, isNew);
    if (!p) return;
    this.upper.update(point(bar.time, p.upper));
    this.basis.update(point(bar.time, p.basis));
    this.lower.update(point(bar.time, p.lower));
  }

  destroy() {
    const chart = this.card.chart;
    chart.removeSeries(this.lower);
    chart.removeSeries(this.basis);
    chart.removeSeries(this.upper);
  }
}
