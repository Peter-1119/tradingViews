/**
 * Geometry for box-select (cardview.js): which drawings a dragged box touches.
 * Pure, so the tests can load it without a chart.
 */

/**
 * Whether the segment a-b ({time, price} each) touches the area
 * {t0, t1, p0, p1}: Liang-Barsky clipping. It only compares along each axis
 * separately, so time and price being in different units does not matter.
 */
export function segmentTouchesBox(a, b, area) {
  if (!a || !b) return false;
  const dt = b.time - a.time;
  const dp = b.price - a.price;
  let lo = 0;
  let hi = 1;
  const clip = (p, q) => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > hi) return false;
      if (r > lo) lo = r;
    } else {
      if (r < lo) return false;
      if (r < hi) hi = r;
    }
    return true;
  };
  return (
    clip(-dt, a.time - area.t0) &&
    clip(dt, area.t1 - a.time) &&
    clip(-dp, a.price - area.p0) &&
    clip(dp, area.p1 - a.price)
  );
}
