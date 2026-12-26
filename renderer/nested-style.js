/**
 * The colour and thickness of each level of the nested opens, chosen once and
 * used everywhere: every card and the bar replay. Kept in localStorage, which
 * all the app's windows share; another window hears of a change through the
 * `storage` event, this one through NESTED_STYLE_EVENT.
 */

import { el } from './util.js';
import { t } from './i18n.js';
import { NESTED } from './nested-opens-primitive.js';

const KEY = 'nested-style';
const EVENT = 'nested-style';

/** Thinner than 1px is drawn 1px wide and fainter. */
export const NESTED_WIDTHS = Object.freeze([0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4]);

const HEX = /^#[0-9a-f]{6}$/i;

/** The defaults: NESTED's own. */
function defaults() {
  return Object.fromEntries(NESTED.map((l) => [l.id, { color: l.color, width: l.width }]));
}

/** What a stored style comes to: anything missing or out of range falls back to the default. */
export function cleanNestedStyle(raw) {
  const out = defaults();
  if (!raw || typeof raw !== 'object') return out;
  for (const id of Object.keys(out)) {
    const x = raw[id];
    if (!x || typeof x !== 'object') continue;
    if (typeof x.color === 'string' && HEX.test(x.color)) out[id].color = x.color.toLowerCase();
    if (NESTED_WIDTHS.includes(x.width)) out[id].width = x.width;
  }
  return out;
}

export function loadNestedStyle() {
  try {
    return cleanNestedStyle(JSON.parse(localStorage.getItem(KEY) || 'null'));
  } catch {
    return defaults();
  }
}

function save(style) {
  try {
    localStorage.setItem(KEY, JSON.stringify(style));
  } catch {
    /* full or unavailable: the change holds for this window only */
  }
  window.dispatchEvent(new CustomEvent(EVENT));
}

/** Calls `cb` on a change from this window or another; returns how to stop. */
export function onNestedStyle(cb) {
  const local = () => cb();
  const other = (e) => e.key === KEY && cb();
  window.addEventListener(EVENT, local);
  window.addEventListener('storage', other);
  return () => {
    window.removeEventListener(EVENT, local);
    window.removeEventListener('storage', other);
  };
}

/**
 * A colour and a thickness for each level, and a way back to the defaults.
 * Each change is saved at once. `cls` prefixes the class names, so that the
 * cards and the replay can style it their own way.
 */
export function nestedStyleEditor(cls) {
  const root = el(`div.${cls}`);
  const render = () => {
    const style = loadNestedStyle();
    const rows = NESTED.map((level) => {
      const set = (patch) => {
        const next = loadNestedStyle();
        Object.assign(next[level.id], patch);
        save(next);
      };
      const color = el('input', {
        type: 'color',
        value: style[level.id].color,
        title: t('{id} 線的顏色', { id: level.id }),
        // While the picker is dragged, then once more when it closes.
        oninput: (e) => set({ color: e.target.value }),
      });
      const width = el(
        'select',
        { title: t('{id} 線的粗細', { id: level.id }), onchange: (e) => set({ width: Number(e.target.value) }) },
        NESTED_WIDTHS.map((w) => el('option', { value: String(w), text: `${w} px`, selected: w === style[level.id].width }))
      );
      return el(`div.${cls}-row`, {}, el('span', { text: level.id }), color, width);
    });
    const reset = el('button', {
      type: 'button',
      text: t('恢復預設顏色和粗細'),
      onclick: () => {
        save(defaults());
        render();
      },
    });
    root.replaceChildren(...rows, reset);
  };
  render();
  return root;
}
