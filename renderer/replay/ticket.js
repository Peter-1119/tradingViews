/**
 * The order column: a plan before a trade, the position during one. It holds
 * the draft and shows the desk; every rule is desk.js's.
 */

import { el } from '../util.js';
import { t } from '../i18n.js';
import { breakEven, MAX_TAKES, sizeOf } from './desk.js';

const COLORS = { entry: '#4f8ff7', stop: '#ed5465', take: '#22c37a' };
/** Where a fresh draft's prices start, as shares of price: to be dragged to where they belong. */
const STOP_AWAY = 0.005;
const TAKES_AWAY = { 1: [0.01], 2: [0.005, 0.01], 3: [0.005, 0.01, 0.015] };
const LIMIT_AWAY = 0.002;

export const money = (n) =>
  `${n < 0 ? '−' : ''}${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const inR = (r) => `${r >= 0 ? '+' : '−'}${Math.abs(r).toFixed(2)}R`;
const plain = (price) => (price ? String(Number(price.toPrecision(7))) : '');

export class Ticket {
  /**
   * @param {{settings: object, onChange: () => void, onPlace: () => void, onCancel: () => void,
   *          onClose: (fraction: number) => void, onAmend: (patch: object) => void, onSetting: () => void, onKeep: () => void}} on
   *        `settings.amount`, `qty`, `unit`, `takes` and `orderType` are edited in place; `onKeep` comes before each change to the plan
   */
  constructor(on) {
    this.on = on;
    this.desk = null;
    this.last = 0;
    /** {side, type, limit, stop, takes: [price], touched} once a side is chosen. */
    this.draft = null;
    const btn = (label, onclick, cls = '') => el(`button.rp-btn${cls}`, { type: 'button', text: label, onclick });
    const number = (onValue, cls = '') => {
      const input = el(`input.rp-input${cls}`, { type: 'text', inputmode: 'decimal', spellcheck: 'false' });
      input.addEventListener('change', () => onValue(Number(input.value) || 0));
      input.addEventListener('keydown', (e) => e.key === 'Enter' && input.blur());
      return input;
    };
    const field = (id, label) => {
      this[id] = number((value) => this.set(id, value));
      return el('label.rp-field', {}, el('span', { text: label }), this[id]);
    };

    this.head = el('div.rp-ticket__rows');
    this.note = el('p.rp-dim');
    this.long = btn(t('做多'), () => this.choose(1), '.rp-long');
    this.short = btn(t('做空'), () => this.choose(-1), '.rp-short');
    this.sides = el('div.rp-pair', {}, this.long, this.short);
    this.market = btn(t('市價'), () => this.setType('market'));
    this.resting = btn(t('限價'), () => this.setType('limit'));
    this.types = el('div.rp-pair', {}, this.market, this.resting);
    this.limitRow = field('limit', t('進場價'));
    /** One per target: its price, and the share of the position that leaves there. */
    this.takeRows = Array.from({ length: MAX_TAKES }, (_, i) => {
      const name = el('span');
      const share = number((value) => this.setShare(i, value), '.rp-share');
      share.title = t('這一批出場的比例（%），最後一批是剩下的全部');
      const price = number((value) => this.set(`take${i}`, value));
      return { name, share, price, root: el('div.rp-field', {}, name, share, price) };
    });
    this.prices = el('div', {}, this.limitRow, field('stop', t('止損')), this.takeRows.map((row) => row.root));

    const { takes } = on.settings;
    this.count = el('select.rp-input', {}, [1, 2, 3].map((n) => el('option', { value: n, text: n === 1 ? t('一次出完') : t('分 {n} 批', { n }) })));
    this.count.value = takes.count;
    this.count.addEventListener('change', () => {
      on.onKeep();
      takes.count = Number(this.count.value);
      this.draft.touched = false;
      on.onSetting();
    });
    this.even = el('input', { type: 'checkbox' });
    this.even.checked = takes.even;
    this.even.addEventListener('change', () => {
      on.onKeep();
      takes.even = this.even.checked;
      on.onSetting();
    });
    this.evenRow = el('label.rp-check', {}, this.even, t('到 TP1 後，止損移到成本'));

    // The size in U, or in coins; each is kept as typed, and the other worked out from the entry.
    this.amount = number((value) => {
      on.onKeep();
      if (this.coins) on.settings.qty = value;
      else on.settings.amount = value;
      on.onSetting();
    });
    this.unit = el('select.rp-input.rp-share.rp-unit', { title: t('用 U 或幣的數量下單；價格偽裝時，數量是用換算後的價格算的') }, [
      el('option', { value: 'U', text: 'U' }),
      el('option', { value: 'coin', text: t('顆') }),
    ]);
    this.unit.value = this.coins ? 'coin' : 'U';
    this.unit.addEventListener('change', () => {
      on.onKeep();
      on.settings.unit = this.unit.value;
      on.onSetting();
    });
    this.plan = el(
      'div',
      {},
      el('label.rp-field', {}, el('span', { text: t('倉位') }), this.unit, this.amount),
      el('label.rp-field', {}, el('span', { text: t('止盈方式') }), this.count),
      this.evenRow
    );

    /** Why: kept with the trade, its #words as tags (journal.js). */
    this.why = el('textarea.rp-input.rp-why', { rows: 2, spellcheck: 'false', placeholder: t('理由，可以加 #標籤，例如：#回踩 日開有守') });
    this.why.addEventListener('change', () => {
      const p = this.desk.position || this.desk.order;
      if (p) p.note = this.why.value.trim();
    });
    this.info = el('div.rp-ticket__rows');
    this.placeBtn = btn(t('下單'), () => on.onPlace(), '.rp-btn--primary');
    this.dropBtn = btn(t('取消'), () => (this.desk.order ? on.onCancel() : this.clear()));
    this.draftBtns = el('div.rp-pair', {}, this.dropBtn, this.placeBtn);
    this.evenBtn = btn(t('止損移到成本'), () => on.onAmend({ stop: breakEven(this.desk.position) }));
    this.evenBtn.title = t('移到含手續費不賠的價格');
    this.heldBtns = el(
      'div',
      {},
      el('div.rp-pair', {}, btn(t('平一半'), () => on.onClose(0.5)), btn(t('全部平倉'), () => on.onClose(1), '.rp-btn--primary')),
      el('div.rp-pair', {}, this.evenBtn)
    );
    this.error = el('p.rp-note', { role: 'status' });
    this.root = el('aside.rp-ticket', {}, this.head, this.note, this.sides, this.types, this.prices, this.plan, this.why, this.info, this.error, this.draftBtns, this.heldBtns);
  }

  /** A new question's desk. */
  load(desk) {
    this.desk = desk;
    this.draft = null;
    this.say('');
  }

  /** Is the size given in coins? */
  get coins() {
    return this.on.settings.unit === 'coin';
  }

  /** The way back to the plan as it is now. */
  mark() {
    const { settings } = this.on;
    const { draft, amount, qty, unit, takes } = structuredClone({ draft: this.draft, amount: settings.amount, qty: settings.qty, unit: settings.unit, takes: settings.takes });
    return () => {
      this.draft = draft;
      Object.assign(settings, { amount, qty, unit });
      this.unit.value = this.coins ? 'coin' : 'U';
      Object.assign(settings.takes, takes);
      this.count.value = takes.count;
      this.even.checked = takes.even;
    };
  }

  say(message) {
    this.error.textContent = message || '';
  }

  clear() {
    this.on.onKeep();
    this.draft = null;
    this.say('');
    this.on.onChange();
  }

  choose(side) {
    this.on.onKeep();
    const type = this.draft ? this.draft.type : this.on.settings.orderType === 'limit' ? 'limit' : 'market';
    this.draft = { side, type, touched: false, since: this.draft ? this.draft.since : Date.now() };
    this.suggest();
    this.say('');
    this.on.onChange();
  }

  /** Kept for the next order too: most people use the one kind. */
  setType(type) {
    this.on.onKeep();
    this.draft.type = type;
    this.draft.touched = false;
    this.suggest();
    this.on.settings.orderType = type;
    this.on.onSetting();
  }

  suggest() {
    const d = this.draft;
    d.limit = this.last * (1 - d.side * LIMIT_AWAY);
    const entry = d.type === 'limit' ? d.limit : this.last;
    d.stop = entry * (1 - d.side * STOP_AWAY);
    d.takes = TAKES_AWAY[this.on.settings.takes.count].map((away) => entry * (1 + d.side * away));
  }

  /**
   * A price typed or dragged: the draft's own, or a change to what is on the
   * desk. `id` is 'limit', 'stop' or 'take0' to 'take2'.
   * `keep`: false while a drag goes on, which is one step to undo.
   */
  set(id, price, keep = true) {
    const n = id.startsWith('take') ? Number(id.slice(4)) : -1;
    if (!this.desk.flat) {
      const { takes } = this.desk.position || this.desk.order;
      this.on.onAmend(n < 0 ? { [id]: price } : { takes: takes.map((x, i) => (i === n ? { ...x, price: price || null } : x)) });
    } else if (this.draft) {
      if (keep) this.on.onKeep();
      if (n < 0) this.draft[id] = price;
      else this.draft.takes[n] = price;
      this.draft.touched = true;
      this.on.onChange();
    }
  }

  setShare(n, percent) {
    this.on.onKeep();
    const { count, shares } = this.on.settings.takes;
    shares[count][n] = percent;
    this.on.onSetting();
  }

  /** The draft as desk.js takes it. */
  get planned() {
    const { count, shares, even } = this.on.settings.takes;
    const given = (shares[count] || []).map((x) => x / 100);
    // The last is what the others leave, to the whole percent.
    const rest = Math.round((1 - given.reduce((sum, x) => sum + x, 0)) * 100) / 100;
    const takes = this.draft.takes.map((price, i) => ({ price: price || null, share: i < count - 1 ? given[i] : rest }));
    const thinkSec = Math.round((Date.now() - this.draft.since) / 1000);
    const entry = this.draft.type === 'limit' ? this.draft.limit : this.last;
    const amount = this.coins ? this.on.settings.qty * entry : this.on.settings.amount;
    return { ...this.draft, takes, even: even && count > 1, amount, note: this.why.value.trim(), thinkSec };
  }

  /** @param {{last: number, note: string, off: boolean}} now  `off`: no trading any more on this question */
  render({ last, note, off }) {
    this.last = last;
    const { position: p, order: o } = this.desk;
    if (this.draft && !this.draft.touched) this.suggest();
    const shown = off ? null : p || o || (this.draft && this.planned);
    const planning = !off && !p && !o;

    const open = p && !p.practice ? this.desk.openResult(last).net : 0;
    this.rows(this.head, [[t('練習資金'), `${money(this.desk.equity + open)} U`]]);
    this.note.textContent = note;
    this.sides.hidden = !planning;
    this.types.hidden = this.plan.hidden = !planning || !this.draft;
    this.prices.hidden = !shown;
    this.limitRow.hidden = !shown || !!p || shown.type !== 'limit';
    this.draftBtns.hidden = !shown || !!p;
    this.placeBtn.hidden = !!o;
    this.heldBtns.hidden = !p;
    if (p) this.evenBtn.disabled = (last - breakEven(p)) * p.side <= 0 || (breakEven(p) - p.stop) * p.side <= 0;
    this.evenRow.hidden = this.on.settings.takes.count < 2;
    this.why.hidden = !shown;
    // Empty for each new plan; what a working order or a position has, otherwise.
    const held = p || o;
    if (document.activeElement !== this.why && (held || !this.draft)) this.why.value = held ? held.note || '' : '';
    if (document.activeElement !== this.amount) this.amount.value = plain(this.coins ? this.on.settings.qty : this.on.settings.amount);

    const on = (node, active) => node.classList.toggle('is-active', !!active);
    on(this.long, shown && shown.side > 0);
    on(this.short, shown && shown.side < 0);
    on(this.market, shown && shown.type === 'market');
    on(this.resting, shown && shown.type === 'limit');
    if (shown) {
      const fill = (input, value) => {
        if (document.activeElement !== input) input.value = value;
      };
      fill(this.limit, plain(shown.limit));
      fill(this.stop, plain(shown.stop));
      this.takeRows.forEach((row, i) => {
        const x = shown.takes[i];
        row.root.hidden = !x;
        if (!x) return;
        const single = shown.takes.length === 1;
        const gone = !!p && i < p.hits;
        row.name.textContent = single ? t('止盈（可留空）') : gone ? `TP${i + 1} ✓` : `TP${i + 1}`;
        row.share.hidden = single;
        row.share.disabled = !planning || i === shown.takes.length - 1;
        row.price.disabled = gone;
        fill(row.share, `${Math.round(x.share * 100)}`);
        fill(row.price, plain(x.price));
      });
    }
    this.rows(this.info, shown ? this.figures(p, o, last) : []);
  }

  rows(box, list) {
    box.replaceChildren(...list.map(([label, value, cls]) => el('div', {}, el('span.rp-dim', { text: label }), el('b', { text: value, class: cls || '' }))));
  }

  figures(p, o, last) {
    if (p) {
      const { net, r } = this.desk.openResult(last);
      return [
        [p.side > 0 ? t('做多') : t('做空'), plain(p.entry)],
        [t('現在平倉'), `${money(net)} U · ${inR(r)}`, net >= 0 ? 'is-up' : 'is-down'],
        [t('剩餘部位'), `${Math.round((p.qty / p.size) * 100)}%`],
      ];
    }
    const plan = o || this.planned;
    if (!(plan.stop > 0 && plan.amount > 0)) return [];
    const s = sizeOf(plan, last);
    const list = [[t('倉位'), this.coins ? t('約 {u} U', { u: money(plan.amount) }) : t('約 {n} 顆', { n: plain(s.qty) })]];
    list.push([t('打到止損'), `${money(-s.loss)} U · ${((s.loss / this.desk.equity) * 100).toFixed(1)}%`, 'is-down']);
    if (s.ratio !== null) list.push([t('全部打到止盈'), `${money(s.reward)} U · ${inR(s.ratio)}`, s.reward > 0 ? 'is-up' : 'is-down']);
    if (o) list.push([t('狀態'), t('等待成交')]);
    return list;
  }

  /** The lines to draw for what is planned, working or open. */
  lines(last) {
    const { position: p, order: o } = this.desk;
    const x = p || o || (this.draft && this.planned);
    if (!x) return [];
    const dash = p ? null : [6, 4];
    const entry = p ? p.entry : x.type === 'limit' ? x.limit : last;
    const away = (price) => `${price >= entry ? '+' : '−'}${((Math.abs(price - entry) / entry) * 100).toFixed(2)}%`;
    const out = [];
    if (p) out.push({ id: 'entry', price: entry, color: COLORS.entry, label: p.side > 0 ? t('做多') : t('做空') });
    else if (x.type === 'limit') out.push({ id: 'limit', price: entry, color: COLORS.entry, label: t('限價'), drag: true, dash });
    if (x.stop > 0) out.push({ id: 'stop', price: x.stop, color: COLORS.stop, label: `${t('止損')} ${away(x.stop)}`, drag: true, dash });
    x.takes.forEach(({ price, share }, i) => {
      if (!(price > 0) || (p && i < p.hits)) return;
      const label = x.takes.length === 1 ? `${t('止盈')} ${away(price)}` : `TP${i + 1} ${away(price)} · ${Math.round(share * 100)}%`;
      out.push({ id: `take${i}`, price, color: COLORS.take, label, drag: true, dash });
    });
    return out;
  }
}
