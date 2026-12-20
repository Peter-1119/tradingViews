/**
 * The order column: a plan before a trade, the position during one. It holds
 * the draft and shows the desk; every rule is desk.js's.
 */

import { el } from '../util.js';
import { t } from '../i18n.js';
import { FEES, MAX_LOSSES, RISKS, sizeOf } from './desk.js';

const COLORS = { entry: '#4f8ff7', stop: '#ed5465', take: '#22c37a' };
/** Where a fresh draft's prices start, as shares of price: to be dragged to where they belong. */
const STOP_AWAY = 0.005;
const TAKE_AWAY = 0.01;
const LIMIT_AWAY = 0.002;

export const money = (n) =>
  `${n < 0 ? '−' : ''}${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const inR = (r) => `${r >= 0 ? '+' : '−'}${Math.abs(r).toFixed(2)}R`;
const plain = (price) => (price ? String(Number(price.toPrecision(7))) : '');

export class Ticket {
  /**
   * @param {{settings: object, onChange: () => void, onPlace: () => void, onCancel: () => void,
   *          onClose: (fraction: number) => void, onAmend: (patch: object) => void, onRisk: () => void}} on
   *        `settings.risk` is edited in place
   */
  constructor(on) {
    this.on = on;
    this.desk = null;
    this.last = 0;
    /** {side, type, limit, stop, take, touched} once a side is chosen. */
    this.draft = null;
    const btn = (label, onclick, cls = '') => el(`button.rp-btn${cls}`, { type: 'button', text: label, onclick });
    const field = (id, label) => {
      const input = el('input.rp-input', { type: 'text', inputmode: 'decimal', spellcheck: 'false' });
      input.addEventListener('change', () => this.set(id, Number(input.value) || 0));
      input.addEventListener('keydown', (e) => e.key === 'Enter' && input.blur());
      this[id] = input;
      return el('label.rp-field', {}, el('span', { text: label }), input);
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
    this.prices = el('div', {}, this.limitRow, field('stop', t('止損')), field('take', t('止盈（可留空）')));

    this.risk = el('select.rp-input', {}, RISKS.map((r) => el('option', { value: r, text: `${r * 100}%` })));
    this.risk.value = on.settings.risk;
    this.risk.addEventListener('change', () => {
      on.settings.risk = Number(this.risk.value);
      on.onRisk();
    });
    this.reason = el('input.rp-input', { type: 'text', maxlength: '80', list: 'rp-reasons', placeholder: t('例：跌回 1 小時支撐下面') });
    this.reason.addEventListener('keydown', (e) => e.key === 'Enter' && this.reason.blur());
    this.reason.addEventListener('input', () => this.say(''));
    this.reasons = el('datalist', { id: 'rp-reasons' });
    this.plan = el(
      'div',
      {},
      el('label.rp-field', {}, el('span', { text: t('這筆最多虧') }), this.risk),
      el('label.rp-field.rp-field--tall', {}, el('span', { text: t('看到什麼就代表我錯了') }), this.reason, this.reasons)
    );

    this.info = el('div.rp-ticket__rows');
    this.placeBtn = btn(t('下單'), () => on.onPlace(), '.rp-btn--primary');
    this.dropBtn = btn(t('取消'), () => (this.desk.order ? on.onCancel() : this.clear()));
    this.draftBtns = el('div.rp-pair', {}, this.dropBtn, this.placeBtn);
    this.evenBtn = btn(t('止損移到成本'), () => on.onAmend({ stop: this.breakEven() }));
    this.evenBtn.title = t('移到含手續費不賠的價格');
    this.heldBtns = el(
      'div',
      {},
      el('div.rp-pair', {}, btn(t('平一半'), () => on.onClose(0.5)), btn(t('全部平倉'), () => on.onClose(1), '.rp-btn--primary')),
      el('div.rp-pair', {}, this.evenBtn)
    );
    this.error = el('p.rp-note', { role: 'status' });
    this.root = el('aside.rp-ticket', {}, this.head, this.note, this.sides, this.types, this.prices, this.plan, this.info, this.draftBtns, this.heldBtns, this.error);
  }

  /** A new question's desk; `reasons` are offered from earlier trades. */
  load(desk, reasons) {
    this.desk = desk;
    this.draft = null;
    this.reason.value = '';
    this.reasons.replaceChildren(...reasons.map((value) => el('option', { value })));
    this.say('');
  }

  say(message) {
    this.error.textContent = message || '';
  }

  clear() {
    this.draft = null;
    this.say('');
    this.on.onChange();
  }

  choose(side) {
    this.draft = { side, type: this.draft ? this.draft.type : 'market', touched: false };
    this.suggest();
    this.say('');
    this.on.onChange();
  }

  setType(type) {
    this.draft.type = type;
    this.draft.touched = false;
    this.suggest();
    this.on.onChange();
  }

  suggest() {
    const d = this.draft;
    d.limit = this.last * (1 - d.side * LIMIT_AWAY);
    const entry = d.type === 'limit' ? d.limit : this.last;
    d.stop = entry * (1 - d.side * STOP_AWAY);
    d.take = entry * (1 + d.side * TAKE_AWAY);
  }

  /** A price typed or dragged: the draft's own, or a change to what is on the desk. */
  set(id, price) {
    if (!this.desk.flat) this.on.onAmend({ [id]: price });
    else if (this.draft) {
      this.draft[id] = price;
      this.draft.touched = true;
      this.on.onChange();
    }
  }

  /** The draft as desk.js takes it. */
  get planned() {
    return { ...this.draft, risk: this.on.settings.risk, reason: this.reason.value };
  }

  /** The exit that pays back both fees. */
  breakEven() {
    const { entry, side, plan } = this.desk.position;
    return side > 0 ? (entry * (1 + plan.feeIn)) / (1 - FEES.taker) : (entry * (1 - plan.feeIn)) / (1 + FEES.taker);
  }

  /** @param {{last: number, note: string, off: boolean}} now  `off`: no trading any more on this question */
  render({ last, note, off }) {
    this.last = last;
    const { position: p, order: o } = this.desk;
    if (this.draft && !this.draft.touched) this.suggest();
    const shown = off ? null : p || o || this.draft;
    const planning = !off && !p && !o;

    const open = p && !p.practice ? this.desk.openResult(last).net : 0;
    this.rows(this.head, [
      [t('練習資金'), `${money(this.desk.equity + open)} U`],
      [t('這一題虧損次數'), `${this.desk.losses} / ${MAX_LOSSES}`],
    ]);
    this.note.textContent = note;
    this.sides.hidden = !planning;
    this.types.hidden = this.plan.hidden = !planning || !this.draft;
    this.prices.hidden = !shown;
    this.limitRow.hidden = !shown || !!p || shown.type !== 'limit';
    this.draftBtns.hidden = !shown || !!p;
    this.placeBtn.hidden = !!o;
    this.heldBtns.hidden = !p;
    this.long.disabled = this.short.disabled = this.desk.locked;
    if (p) this.evenBtn.disabled = (last - this.breakEven()) * p.side <= 0 || (this.breakEven() - p.stop) * p.side <= 0;

    const on = (node, active) => node.classList.toggle('is-active', !!active);
    on(this.long, shown && shown.side > 0);
    on(this.short, shown && shown.side < 0);
    on(this.market, shown && shown.type === 'market');
    on(this.resting, shown && shown.type === 'limit');
    if (shown) {
      for (const id of ['limit', 'stop', 'take']) {
        if (document.activeElement !== this[id]) this[id].value = plain(shown[id]);
      }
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
    if (!(plan.stop > 0)) return [];
    const s = sizeOf(plan, last, this.desk.equity);
    const list = [
      [t('部位價值'), `${money(s.notional)} U · ${s.leverage.toFixed(1)}x`],
      [t('打到止損'), `${money(-s.loss)} U`, 'is-down'],
    ];
    if (s.ratio !== null) list.push([t('打到止盈'), `${money(s.reward)} U · ${inR(s.ratio)}`, s.reward > 0 ? 'is-up' : 'is-down']);
    if (s.capped) list.push([t('止損太近'), t('已用到 20 倍上限')]);
    if (o) list.push([t('狀態'), t('等待成交')]);
    return list;
  }

  /** The lines to draw for what is planned, working or open. */
  lines(last) {
    const { position: p, order: o } = this.desk;
    const x = p || o || this.draft;
    if (!x) return [];
    const dash = p ? null : [6, 4];
    const entry = p ? p.entry : x.type === 'limit' ? x.limit : last;
    const away = (price) => `${price >= entry ? '+' : '−'}${((Math.abs(price - entry) / entry) * 100).toFixed(2)}%`;
    const out = [];
    if (p) out.push({ id: 'entry', price: entry, color: COLORS.entry, label: p.side > 0 ? t('做多') : t('做空') });
    else if (x.type === 'limit') out.push({ id: 'limit', price: entry, color: COLORS.entry, label: t('限價'), drag: true, dash });
    if (x.stop > 0) out.push({ id: 'stop', price: x.stop, color: COLORS.stop, label: `${t('止損')} ${away(x.stop)}`, drag: true, dash });
    if (x.take > 0) out.push({ id: 'take', price: x.take, color: COLORS.take, label: `${t('止盈')} ${away(x.take)}`, drag: true, dash });
    return out;
  }
}
