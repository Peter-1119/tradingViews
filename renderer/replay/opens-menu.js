/**
 * The small menus beside the replay's layer buttons: which opens it draws --
 * how many days, weeks and months back, and where the day starts -- and which
 * higher interval it lays over the candles. The opens are the cards' own menu
 * (ui/toolbar.js), so that the two cannot come to offer different ones.
 */

import { el } from '../util.js';
import { t } from '../i18n.js';
import { OPEN_DEFAULT, OPEN_KEYS } from '../sessions.js';
import { OPENS_MENU, NESTED_MENU } from '../ui/toolbar.js';

/** The higher intervals that can be laid over a chart: those the tape builds. */
export const HTF_INTERVALS = ['1h', '4h', '1d'];

/** A ▾ beside a layer button and the choices it opens; `render` fills them. */
class Drop {
  constructor({ layers, onChange, title }) {
    this.layers = layers;
    this.onChange = onChange;
    this.button = el('button.rp-btn.rp-more', { type: 'button', text: '▾', title, onclick: () => this.toggle() });
    this.box = el('div.rp-opens', { hidden: true });
    this.root = el('span.rp-drop', {}, this.button, this.box);
    window.addEventListener('mousedown', (e) => !this.root.contains(e.target) && this.close(), true);
    window.addEventListener('keydown', (e) => e.code === 'Escape' && this.close());
  }

  toggle() {
    this.box.hidden = !this.box.hidden;
    if (!this.box.hidden) this.render();
  }

  close() {
    this.box.hidden = true;
  }

  item({ value, label, title = '' }, active) {
    return el('button.rp-btn', {
      type: 'button',
      text: label,
      title,
      dataset: { value },
      class: active ? 'is-active' : '',
      onclick: () => this.choose(value),
    });
  }
}

export class OpensMenu extends Drop {
  /**
   * @param {{layers: object, now: () => number, onChange: () => void}} options
   *        `layers` is edited in place: levels, openAnchor, openSet. `now`: the replay's, in ms
   */
  constructor({ layers, now, onChange }) {
    super({ layers, onChange, title: t('選要畫哪幾天、哪幾週、哪幾個月的開盤價') });
    this.now = now;
  }

  /** As on the cards: the last one gone turns the layer off, any choice turns it on. */
  choose(value) {
    const { layers } = this;
    if (value === 'off') layers.levels = false;
    else if (value === 'reset') Object.assign(layers, { levels: true, openSet: [...OPEN_DEFAULT] });
    else if (OPEN_KEYS.includes(value)) {
      const on = !layers.openSet.includes(value);
      layers.openSet = OPEN_KEYS.filter((key) => (key === value ? on : layers.openSet.includes(key)));
      layers.levels = layers.openSet.length > 0;
    } else Object.assign(layers, { levels: true, openAnchor: value });
    this.onChange();
    this.render();
  }

  render() {
    const { levels, openAnchor, openSet } = this.layers;
    const item = (x, active) => this.item({ ...x, label: typeof x.label === 'function' ? x.label(this.now()) : x.label }, active);
    this.box.replaceChildren(
      ...OPENS_MENU.map((x) => {
        if (x.heading) return el('p.rp-dim', { text: x.heading });
        if (x.chips) return el('div.rp-years', {}, x.chips.map((chip) => item(chip, openSet.includes(chip.value))));
        return item(x, x.value === (levels ? openAnchor : 'off'));
      })
    );
  }
}

export class HtfMenu extends Drop {
  /** @param {{layers: object, onChange: () => void}} options  `layers` is edited in place: htf, htfInterval */
  constructor({ layers, onChange }) {
    super({ layers, onChange, title: t('選要疊哪個大週期') });
  }

  choose(value) {
    this.layers.htf = value !== 'off';
    if (value !== 'off') this.layers.htfInterval = value;
    this.onChange();
    this.render();
  }

  render() {
    const { htf, htfInterval } = this.layers;
    this.box.replaceChildren(
      ...HTF_INTERVALS.map((value) => this.item({ value, label: value.toUpperCase() }, htf && htfInterval === value)),
      this.item({ value: 'off', label: t('關閉') }, !htf),
      el('p.rp-dim', { text: t('只疊在比它小的週期上') })
    );
  }
}

export class NestedMenu extends Drop {
  /** @param {{layers: object, onChange: () => void}} options  `layers` is edited in place: nested, nestedMode */
  constructor({ layers, onChange }) {
    super({ layers, onChange, title: t('還沒收的線畫到哪裡') });
  }

  /** As on the cards: a choice turns the lines on too. */
  choose(value) {
    Object.assign(this.layers, { nested: true, nestedMode: value.slice(5) });
    this.onChange();
    this.render();
  }

  render() {
    const { nested, nestedMode } = this.layers;
    this.box.replaceChildren(
      ...NESTED_MENU.map((x) => {
        if (x.heading) return el('p.rp-dim', { text: x.heading });
        if (x.custom) return x.custom('rp-nested-style');
        return this.item(x, nested && x.value === `mode:${nestedMode}`);
      })
    );
  }
}
