/**
 * What Ctrl+Z takes back on a question, newest first: changes to the drawings
 * and to the order, in the one sequence they were made in.
 */

const MAX = 200;

export class History {
  constructor() {
    /** [{back, order}] */
    this.steps = [];
  }

  /**
   * Keep the way back from a change about to be made.
   * @param {() => void} back
   * @param {boolean} order it is about the order, and `dropOrders` forgets it
   */
  push(back, order = false) {
    this.steps.push({ back, order });
    if (this.steps.length > MAX) this.steps.shift();
  }

  undo() {
    const step = this.steps.pop();
    if (step) step.back();
    return !!step;
  }

  /** A candle has gone by or a trade is done: what led there stands. */
  dropOrders() {
    this.steps = this.steps.filter((step) => !step.order);
  }

  clear() {
    this.steps = [];
  }
}
