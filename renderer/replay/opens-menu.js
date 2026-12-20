/**
 * Which opens the replay draws -- how many days, weeks and months back, and
 * where the day starts. The choices are the cards' own menu (ui/toolbar.js),
 * so that the two cannot come to offer different ones.
 */

import { el } from '../util.js';
import { t } from '../i18n.js';
import { OPEN_DEFAULT, OPEN_KEYS } from '../sessions.js';
import { OPENS_MENU } from '../ui/toolbar.js';

export class OpensMenu {
  /**
   * @param {{layers: object, now: () => number, onChange: () => void}} options
   *        `layers` is edited in place: levels, openAnchor, openSet. `now`: the replay's, in ms
   */
  constructor({ layers, now, onChange }) {
    this.layers = layers;
    this.now = now;
    this.onChange = onChange;
    this.button = el('button.rp-btn.rp-more', { type: 'button', text: '▾', title: t('選要畫哪幾天、哪幾週、哪幾個月的開盤價'), onclick: () => this.toggle() });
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
    const item = ({ value, label, title = '' }, active) =>
      el('button.rp-btn', {
        type: 'button',
        text: typeof label === 'function' ? label(this.now()) : label,
        title,
        dataset: { value },
        class: active ? 'is-active' : '',
        onclick: () => this.choose(value),
      });
    this.box.replaceChildren(
      ...OPENS_MENU.map((x) => {
        if (x.heading) return el('p.rp-dim', { text: x.heading });
        if (x.chips) return el('div.rp-years', {}, x.chips.map((chip) => item(chip, openSet.includes(chip.value))));
        return item(x, x.value === (levels ? openAnchor : 'off'));
      })
    );
  }
}
