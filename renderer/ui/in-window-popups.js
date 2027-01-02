/**
 * Dropdown lists, colour pickers and tooltips drawn inside the window.
 *
 * A <select>'s list and a `title` tooltip are separate operating-system
 * popups. On Windows they open below an always-on-top window, so on a card
 * (and under any card overlapping another window) the list of a <select>
 * opens behind the card and cannot be clicked, and tooltips never show.
 *
 * The colour dialog of an <input type="color"> has the same trouble.
 *
 * This draws all three in the page instead. The <select> stays the real control:
 * its value, its `input` and `change` events and its keyboard stepping are
 * unchanged, only the list it opens is ours. A tooltip reads the same
 * `title` as before, moved aside while shown so the native one stays away.
 * A colour input gets a swatch grid and a hex field, and fires the same
 * `input` and `change` events as the native dialog.
 */

const STYLE = `
.iwp-list {
  position: fixed;
  z-index: 2147483000;
  overflow-y: auto;
  padding: 3px;
  border-radius: 6px;
  background: #0b0f17;
  border: 1px solid rgba(148, 163, 184, 0.35);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.5);
  font: 12px/1.35 system-ui, 'Segoe UI', 'Microsoft JhengHei', sans-serif;
  color: #cbd5e1;
  -webkit-app-region: no-drag;
  user-select: none;
}
.iwp-item {
  padding: 3px 8px;
  border-radius: 4px;
  white-space: nowrap;
  cursor: pointer;
}
.iwp-item.is-active { background: #1f2937; color: #f1f5f9; }
.iwp-item.is-selected { color: #60a5fa; }
.iwp-item.is-disabled { color: #475569; cursor: default; }
.iwp-group { padding: 4px 8px 2px; color: #64748b; font-size: 11px; }
.iwp-tip {
  position: fixed;
  z-index: 2147483001;
  max-width: min(280px, calc(100vw - 8px));
  padding: 4px 7px;
  border-radius: 5px;
  background: rgba(15, 23, 42, 0.97);
  border: 1px solid rgba(148, 163, 184, 0.35);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
  color: #e2e8f0;
  font: 11.5px/1.4 system-ui, 'Segoe UI', 'Microsoft JhengHei', sans-serif;
  white-space: pre-line;
  overflow-wrap: anywhere;
  pointer-events: none;
}
.iwp-color {
  position: fixed;
  z-index: 2147483000;
  display: grid;
  gap: 6px;
  padding: 7px;
  border-radius: 7px;
  background: #0b0f17;
  border: 1px solid rgba(148, 163, 184, 0.35);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.5);
  -webkit-app-region: no-drag;
}
.iwp-swatches { display: grid; grid-template-columns: repeat(8, 18px); gap: 4px; }
.iwp-swatch {
  width: 18px; height: 18px; padding: 0;
  border: 1px solid rgba(148, 163, 184, 0.35);
  border-radius: 4px;
  cursor: pointer;
}
.iwp-swatch:hover { outline: 1px solid #f1f5f9; outline-offset: 1px; }
.iwp-swatch.is-selected { outline: 2px solid #f1f5f9; outline-offset: 1px; }
.iwp-hex { display: flex; align-items: center; gap: 6px; }
.iwp-hex span { width: 18px; height: 18px; border-radius: 4px; border: 1px solid rgba(148, 163, 184, 0.35); }
.iwp-hex input {
  width: 84px; height: 20px; padding: 0 5px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  border-radius: 4px;
  background: #111827; color: #e2e8f0;
  font: 12px ui-monospace, Consolas, monospace;
}
.iwp-hex input.is-bad { border-color: #ef4444; }
`;

const SWATCHES = [
  '#ffffff', '#e5e7eb', '#9ca3af', '#64748b', '#ef4444', '#f97316', '#ff8a00', '#f59e0b',
  '#facc15', '#a3e635', '#22c55e', '#10b981', '#14b8a6', '#22d3ee', '#38bdf8', '#2f7bff',
  '#3b82f6', '#6366f1', '#8b5cf6', '#a855f7', '#d946ef', '#ec4899', '#f43f5e', '#fb7185',
];

const TIP_DELAY_MS = 450;
const MARGIN = 4;

/** Place a fixed box next to an anchor rect, kept inside the viewport. */
function place(box, anchor, { gap = 2, minWidth = 0 } = {}) {
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  box.style.maxHeight = '';
  box.style.minWidth = minWidth ? `${Math.min(minWidth, vw - 2 * MARGIN)}px` : '';
  box.style.left = '0px';
  box.style.top = '0px';
  const below = vh - anchor.bottom - gap - MARGIN;
  const above = anchor.top - gap - MARGIN;
  let h = box.offsetHeight;
  const down = h <= below || below >= above;
  const room = Math.max(40, down ? below : above);
  if (h > room) {
    box.style.maxHeight = `${room}px`;
    h = room;
  }
  let top = down ? anchor.bottom + gap : anchor.top - gap - h;
  top = Math.max(MARGIN, Math.min(top, vh - MARGIN - h));
  const w = box.offsetWidth;
  let left = Math.max(MARGIN, Math.min(anchor.left, vw - MARGIN - w));
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;
  // A transformed ancestor makes `fixed` relative to it: correct by the miss.
  const got = box.getBoundingClientRect();
  if (Math.abs(got.left - left) > 0.5 || Math.abs(got.top - top) > 0.5) {
    box.style.left = `${2 * left - got.left}px`;
    box.style.top = `${2 * top - got.top}px`;
  }
}

/* ---------------------------------------------------------------- selects */

let open = null; // { select, list, items, active }

function closeList() {
  if (!open) return;
  open.list.remove();
  open = null;
}

function choose(select, option) {
  if (!option || option.disabled) return;
  closeList();
  select.focus({ preventScroll: true });
  if (select.value === option.value && option.selected) return;
  option.selected = true;
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function setActive(i) {
  if (!open) return;
  const items = open.items;
  if (!items.length) return;
  i = Math.max(0, Math.min(items.length - 1, i));
  open.items[open.active]?.el.classList.remove('is-active');
  open.active = i;
  items[i].el.classList.add('is-active');
  items[i].el.scrollIntoView({ block: 'nearest' });
}

function openList(select) {
  closeList();
  const list = document.createElement('div');
  list.className = 'iwp-list';
  list.setAttribute('role', 'listbox');
  const items = [];
  const addOption = (option) => {
    if (option.hidden) return;
    const item = document.createElement('div');
    item.className = 'iwp-item';
    item.setAttribute('role', 'option');
    item.textContent = option.label || option.text;
    if (option.disabled) item.classList.add('is-disabled');
    if (option.selected) item.classList.add('is-selected');
    item.addEventListener('mousedown', (e) => e.preventDefault());
    item.addEventListener('click', () => choose(select, option));
    if (!option.disabled) {
      const index = items.length;
      item.addEventListener('mousemove', () => open && open.active !== index && setActive(index));
      items.push({ el: item, option });
    }
    list.append(item);
  };
  for (const child of select.children) {
    if (child.tagName === 'OPTGROUP') {
      const head = document.createElement('div');
      head.className = 'iwp-group';
      head.textContent = child.label;
      list.append(head);
      for (const option of child.children) addOption(option);
    } else if (child.tagName === 'OPTION') addOption(child);
  }
  // Inside the select's own parent, so a menu that closes on clicks outside
  // itself counts a click in the list as inside.
  (select.parentElement || document.body).append(list);
  const anchor = select.getBoundingClientRect();
  place(list, anchor, { minWidth: anchor.width });
  open = { select, list, items, active: -1 };
  const current = items.findIndex((x) => x.option.selected);
  setActive(current < 0 ? 0 : current);
}

function selectFor(target) {
  const select = target?.closest?.('select');
  if (!select || select.disabled || select.multiple || select.size > 1) return null;
  return select;
}

function onMouseDown(e) {
  if (picker && !picker.box.contains(e.target) && !picker.input.contains(e.target)) finishPicker();
  if (open && open.list.contains(e.target)) return;
  const select = e.button === 0 ? selectFor(e.target) : null;
  if (!select) {
    closeList();
    return;
  }
  e.preventDefault();
  if (open && open.select === select) {
    closeList();
    return;
  }
  select.focus({ preventScroll: true });
  openList(select);
}

/** Close the picker, telling listeners of a colour typed in but not entered. */
function finishPicker() {
  if (!picker) return;
  const { input, start } = picker;
  closePicker();
  if (input.value.toLowerCase() !== start) input.dispatchEvent(new Event('change', { bubbles: true }));
}

function onKeyDown(e) {
  if (picker && e.key === 'Escape') {
    e.preventDefault();
    e.stopImmediatePropagation();
    const input = picker.input;
    finishPicker();
    input.focus({ preventScroll: true });
    return;
  }
  if (open) {
    const stop = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    if (e.key === 'ArrowDown') (stop(), setActive(open.active + 1));
    else if (e.key === 'ArrowUp') (stop(), setActive(open.active - 1));
    else if (e.key === 'Home') (stop(), setActive(0));
    else if (e.key === 'End') (stop(), setActive(open.items.length - 1));
    else if (e.key === 'Enter' || e.key === ' ') (stop(), choose(open.select, open.items[open.active]?.option));
    else if (e.key === 'Escape') (stop(), closeList());
    else if (e.key === 'Tab') closeList();
    return;
  }
  const select = selectFor(e.target);
  if (!select || e.target !== select) return;
  if (e.key === ' ' || e.key === 'Enter' || e.key === 'F4' || (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp'))) {
    e.preventDefault();
    e.stopImmediatePropagation();
    openList(select);
  }
}

/* ----------------------------------------------------------------- colours */

let picker = null; // { input, box }

function closePicker() {
  if (!picker) return;
  picker.box.remove();
  picker = null;
}

const HEX = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i;
function normalHex(text) {
  const m = HEX.exec(text.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return `#${h.toLowerCase()}`;
}

function setColour(input, hex, { commit }) {
  if (input.value.toLowerCase() !== hex) {
    input.value = hex;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  if (commit) input.dispatchEvent(new Event('change', { bubbles: true }));
}

function openPicker(input) {
  closePicker();
  closeList();
  const box = document.createElement('div');
  box.className = 'iwp-color';
  const current = input.value.toLowerCase();
  const grid = document.createElement('div');
  grid.className = 'iwp-swatches';
  for (const hex of SWATCHES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'iwp-swatch';
    b.style.background = hex;
    b.title = hex;
    if (hex === current) b.classList.add('is-selected');
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      setColour(input, hex, { commit: true });
      closePicker();
      input.focus({ preventScroll: true });
    });
    grid.append(b);
  }
  const row = document.createElement('div');
  row.className = 'iwp-hex';
  const chip = document.createElement('span');
  chip.style.background = current;
  const field = document.createElement('input');
  field.type = 'text';
  field.value = current;
  field.spellcheck = false;
  field.maxLength = 7;
  field.addEventListener('input', () => {
    const hex = normalHex(field.value);
    field.classList.toggle('is-bad', !hex);
    if (!hex) return;
    chip.style.background = hex;
    setColour(input, hex, { commit: false });
  });
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const hex = normalHex(field.value);
      if (hex) setColour(input, hex, { commit: true });
      closePicker();
      input.focus({ preventScroll: true });
    }
  });
  row.append(chip, field);
  box.append(grid, row);
  (input.parentElement || document.body).append(box);
  place(box, input.getBoundingClientRect(), { gap: 3 });
  picker = { input, box, start: current };
  field.focus({ preventScroll: true });
  field.select();
}

function colourFor(target) {
  const input = target?.closest?.('input[type="color"]');
  return input && !input.disabled ? input : null;
}

function onColourClick(e) {
  const input = colourFor(e.target);
  if (!input) return;
  e.preventDefault();
  if (picker && picker.input === input) return closePicker();
  openPicker(input);
}

/* --------------------------------------------------------------- tooltips */

let tip = null; // the tooltip element
let hovered = null; // the element whose title is moved aside
let timer = 0;
let watcher = null;

function restoreTitle() {
  if (!hovered) return;
  watcher?.disconnect();
  if (!hovered.hasAttribute('title') && hovered.dataset.iwpTitle != null) hovered.setAttribute('title', hovered.dataset.iwpTitle);
  delete hovered.dataset.iwpTitle;
  hovered = null;
}

function hideTip() {
  clearTimeout(timer);
  tip?.remove();
  tip = null;
  restoreTitle();
}

function showTip() {
  if (!hovered || !hovered.isConnected) return hideTip();
  const text = hovered.dataset.iwpTitle;
  if (!text) return;
  tip ||= Object.assign(document.createElement('div'), { className: 'iwp-tip' });
  tip.setAttribute('role', 'tooltip');
  tip.textContent = text;
  document.body.append(tip);
  place(tip, hovered.getBoundingClientRect(), { gap: 6 });
}

/** Take the title off so the native tooltip does not show; keep it readable. */
function takeTitle(el) {
  el.dataset.iwpTitle = el.getAttribute('title');
  el.removeAttribute('title');
}

function onMouseOver(e) {
  if (open && open.list.contains(e.target)) return;
  const el = e.target?.closest?.('[title], [data-iwp-title]');
  if (el === hovered) return;
  hideTip();
  if (!el || !el.getAttribute('title')) return;
  hovered = el;
  takeTitle(el);
  // A title set again while hovered (live text) replaces the one shown.
  watcher ||= new MutationObserver(() => {
    if (!hovered || !hovered.hasAttribute('title')) return;
    takeTitle(hovered);
    if (tip) showTip();
  });
  watcher.observe(el, { attributes: true, attributeFilter: ['title'] });
  timer = setTimeout(showTip, TIP_DELAY_MS);
}

function onMouseOut(e) {
  if (!hovered) return;
  if (e.relatedTarget && hovered.contains(e.relatedTarget)) return;
  hideTip();
}

/* ---------------------------------------------------------------- install */

export function installInWindowPopups() {
  if (window.__inWindowPopups) return;
  window.__inWindowPopups = true;
  const style = document.createElement('style');
  style.textContent = STYLE;
  document.head.append(style);
  window.addEventListener('mousedown', onMouseDown, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('click', onColourClick, true);
  window.addEventListener('mouseover', onMouseOver, true);
  window.addEventListener('mouseout', onMouseOut, true);
  const dismiss = () => {
    finishPicker();
    closeList();
    hideTip();
  };
  window.addEventListener('blur', dismiss);
  window.addEventListener('resize', dismiss);
  const inside = (e) => (open && open.list.contains(e.target)) || (picker && picker.box.contains(e.target));
  window.addEventListener('wheel', (e) => inside(e) || dismiss(), { capture: true, passive: true });
  window.addEventListener('scroll', (e) => inside(e) || dismiss(), true);
  window.addEventListener('pointerdown', hideTip, true);
  window.addEventListener('keydown', () => tip && hideTip(), true);
  document.documentElement.addEventListener('mouseleave', hideTip);
}
