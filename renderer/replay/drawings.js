/**
 * What is drawn on a question: horizontal levels, trend lines, boxes and
 * Fibonacci retracements, one list shown on every chart. They belong to the question and go with it; the
 * cards' own drawings are another store and are not touched.
 *
 * A drawing is {id, kind, color, a, b, iv}, its anchors {time, price} as the cards
 * have them, so it holds across intervals; `iv` is the interval it was drawn on. A level has only `a`, and only the
 * price of it counts.
 */

import { History } from './history.js';

export class Drawings {
  /**
   * @param {() => void} onChange
   * @param {History} history where the way back from each change is kept
   */
  constructor(onChange, history = new History()) {
    this.onChange = onChange;
    this.history = history;
    this.list = [];
    this.seq = 0;
    /** 'cursor' | 'level' | 'trend' | 'rect' | 'fib' */
    this.tool = 'cursor';
    /** The one being drawn or moved, shown in place of its stored self. */
    this.draft = null;
  }

  #commit(list) {
    const before = this.list;
    this.history.push(() => {
      this.list = before;
      this.draft = null;
      this.onChange();
    });
    this.list = list;
    this.draft = null;
    this.onChange();
  }

  setTool(tool) {
    // The same tool again puts it down.
    this.tool = tool === this.tool ? 'cursor' : tool;
    this.draft = null;
    this.onChange();
  }

  setDraft(draft) {
    this.draft = draft;
    this.onChange();
  }

  /** Keep a drawing: a new one, or a moved one in place of what it was. */
  put(drawing) {
    const moved = this.list.some((d) => d.id === drawing.id);
    if (moved) this.#commit(this.list.map((d) => (d.id === drawing.id ? drawing : d)));
    else this.#commit([...this.list, { ...drawing, id: `d${++this.seq}` }]);
  }

  remove(id) {
    if (this.list.some((d) => d.id === id)) this.#commit(this.list.filter((d) => d.id !== id));
  }

  clear() {
    if (this.list.length) this.#commit([]);
  }

  /** The same drawings on prices `factor` times as high: the answer shows the real ones. Nothing before it can be undone. */
  scale(factor) {
    const at = (p) => p && { ...p, price: p.price * factor };
    this.list = this.list.map((d) => ({ ...d, a: at(d.a), b: at(d.b) }));
    this.history.clear();
    this.draft = null;
  }

  get(id) {
    return this.list.find((d) => d.id === id) || null;
  }

  /** Everything of one kind, with the draft where it belongs. */
  shown(kind) {
    const { draft } = this;
    const list = this.list.filter((d) => d.kind === kind).map((d) => (draft && draft.id === d.id ? draft : d));
    return draft && draft.kind === kind && !this.get(draft.id) ? [...list, draft] : list;
  }
}

/** A corner of a box: 0 top left, clockwise. */
function corner({ a, b }, n) {
  return {
    time: n === 1 || n === 2 ? Math.max(a.time, b.time) : Math.min(a.time, b.time),
    price: n >= 2 ? Math.min(a.price, b.price) : Math.max(a.price, b.price),
  };
}

/**
 * The point Shift lines a grabbed part up with: the other end of a line, the
 * corner of a box as it was. Null when the whole shape is being moved.
 */
export function reference(drawing, hit) {
  if (hit.part === 'a') return drawing.b;
  if (hit.part === 'b') return drawing.a;
  return hit.part === 'corner' ? corner(drawing, hit.corner) : null;
}

/**
 * A drawing with the part that was grabbed moved from one anchor to another.
 * `hit` is the primitives' own: an end of a line, a corner of a box (0 top
 * left, clockwise), or anything else for the whole of it.
 */
export function moved(drawing, hit, from, to) {
  if (drawing.kind === 'level') return { ...drawing, a: to };
  if (hit.part === 'a' || hit.part === 'b') return { ...drawing, [hit.part]: to };
  const { a, b } = drawing;
  if (hit.part === 'corner') return { ...drawing, a: corner(drawing, (hit.corner + 2) % 4), b: to };
  const shift = (p) => ({ time: p.time + to.time - from.time, price: p.price + (to.price - from.price) });
  return { ...drawing, a: shift(a), b: shift(b) };
}
