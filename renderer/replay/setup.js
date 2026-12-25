/**
 * The page before a question: which symbols (and their history, downloaded
 * once), where to start, and what to hide.
 */

import { el } from '../util.js';
import { t } from '../i18n.js';
import { AHEAD, MIN_LOOKBACK, encode, momentOf } from './question.js';

const api = () => window.stockcard.replay;

const STARTS = [
  ['any', t('任何時間')],
  ['asia', t('亞洲開盤前 30 分（台灣 07:30）')],
  ['london', t('倫敦開盤前 30 分')],
  ['newyork', t('美股開盤前 30 分')],
];

const month = (sec) => new Date(sec * 1000).toISOString().slice(0, 7).replace('-', '/');

export class Setup {
  /**
   * @param {{settings: object, onStart: (code: string, options?: {chosen: boolean}) => void, onChange: () => void,
   *          onReport: () => void, capital: () => HTMLElement}} options
   *        `settings` is edited in place: {symbols, start, from, to, hidePrice, at, atSymbol}
   */
  constructor({ settings, onStart, onChange, onReport, capital }) {
    this.settings = settings;
    this.onChange = onChange;
    /** @type {{symbol: string, range: {from: number, to: number}|null, downloading: boolean}[]} */
    this.sources = [];
    /** symbol -> {done, total} */
    this.progress = new Map();
    this.errors = new Map();

    this.list = el('div.rp-symbols');
    this.capital = capital;
    this.capitalBox = el('div');
    this.note = el('p.rp-note');
    this.code = el('input.rp-input', { type: 'text', maxlength: '7', placeholder: t('題號'), spellcheck: 'false' });
    this.code.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') onStart(this.code.value);
    });
    const start = el('select.rp-input', {}, STARTS.map(([value, text]) => el('option', { value, text })));
    start.value = settings.start;
    start.addEventListener('change', () => {
      settings.start = start.value;
      onChange();
    });
    const day = (id, title) => {
      const input = el('input.rp-input', { type: 'date', title });
      input.addEventListener('click', () => input.showPicker());
      input.addEventListener('change', () => this.setDays({ [id]: input.value }));
      return input;
    };
    this.from = day('from', t('最早從這天開始'));
    this.to = day('to', t('最晚從這天開始'));
    this.years = el('div.rp-years');
    const hide = el('input', { type: 'checkbox' });
    hide.checked = settings.hidePrice;
    hide.addEventListener('change', () => {
      settings.hidePrice = hide.checked;
      onChange();
    });
    this.startBtn = el('button.rp-btn.rp-btn--primary', { type: 'button', text: t('隨機抽一題'), onclick: () => onStart('') });

    // A moment of one's own choosing, on the computer's clock.
    this.onStart = onStart;
    this.atSymbol = el('select.rp-input');
    this.atSymbol.addEventListener('change', () => {
      settings.atSymbol = this.atSymbol.value;
      onChange();
    });
    this.at = el('input.rp-input.rp-at', { type: 'datetime-local', step: '300', value: settings.at || '', title: t('電腦的時間') });
    this.at.addEventListener('click', () => this.at.showPicker());
    this.at.addEventListener('change', () => {
      settings.at = this.at.value;
      onChange();
    });
    this.at.addEventListener('keydown', (e) => e.key === 'Enter' && this.startAt());
    this.atBtn = el('button.rp-btn', { type: 'button', text: t('從這個時間開始'), onclick: () => this.startAt() });

    this.root = el(
      'div.rp-setup',
      {},
      el(
        'div.rp-setup__card',
        {},
        el('h1', { text: t('K 棒復盤') }),
        el('p.rp-dim', { text: t('隨機抽一段歷史，一根一根往前走。幣種會先藏起來，日期可以在圖表上方開關。') }),
        el('h2', { text: t('從哪些幣種抽') }),
        this.list,
        el('h2', { text: t('練習資金') }),
        this.capitalBox,
        el('h2', { text: t('從哪段日期抽') }),
        this.years,
        el('div.rp-capital', {}, this.from, el('span.rp-dim', { text: t('到') }), this.to),
        el('h2', { text: t('從哪個時間開始') }),
        start,
        el('label.rp-check', {}, hide, t('把價格換算成從 1000 開始（避免看價格認出行情）')),
        el('h2', { text: t('或指定日期時間') }),
        el('div.rp-capital', {}, this.atSymbol, this.at, this.atBtn),
        el('p.rp-dim', { text: t('圖表會停在這個時間，從下一根開始播。日期是自己選的，下的單不列入成績。') }),
        el('div.rp-setup__go', {}, this.startBtn, el('span.rp-dim', { text: t('或輸入題號重練：') }), this.code, el('button.rp-btn', { type: 'button', text: t('開始'), onclick: () => onStart(this.code.value) }), el('span.rp-gap'), el('button.rp-btn', { type: 'button', text: t('成績'), onclick: onReport })),
        this.note
      )
    );
    this.offProgress = api().onProgress(({ symbol, done, total }) => {
      this.progress.set(symbol, { done, total });
      this.render();
    });
  }

  /** Start at the moment typed, if there is history around it. */
  startAt() {
    const source = this.sources.find((s) => s.symbol === this.atSymbol.value);
    const start = momentOf(this.at.value);
    if (!source || !source.range) return this.say(t('先下載這個幣種的歷史'));
    if (start === null) return this.say(t('先選日期和時間'));
    // A day before it at least, so that there is a chart to look at.
    if (start < source.range.from + 86400 || start >= source.range.to) {
      return this.say(t('{symbol} 的資料從 {from} 到 {to}', { symbol: source.symbol.replace(/USDT$/, ''), from: month(source.range.from + 86400), to: month(source.range.to) }));
    }
    const code = encode({ symbol: source.symbol, start }, this.sources.map((s) => s.symbol));
    this.onStart(code, { chosen: true });
  }

  /** The symbols ticked that have history to draw from. */
  chosen() {
    return this.sources.filter((s) => s.range && this.settings.symbols.includes(s.symbol));
  }

  say(text) {
    this.note.textContent = text || '';
  }

  async refresh() {
    this.capitalBox.replaceChildren(this.capital());
    this.sources = await api().status();
    this.render();
  }

  async download(symbol) {
    this.errors.delete(symbol);
    const source = this.sources.find((s) => s.symbol === symbol);
    if (source) source.downloading = true;
    if (!this.settings.symbols.includes(symbol)) {
      this.settings.symbols.push(symbol);
      this.onChange();
    }
    this.render();
    const res = await api().download(symbol);
    if (!res.ok && !res.cancelled) this.errors.set(symbol, res.error);
    this.progress.delete(symbol);
    await this.refresh();
  }

  /** Limit the days; an end before the start moves along with it. */
  setDays(days) {
    const { settings } = this;
    Object.assign(settings, days);
    if (settings.from && settings.to && settings.from > settings.to) {
      if (days.to === undefined) settings.to = settings.from;
      else settings.from = settings.to;
    }
    this.onChange();
    this.say('');
    this.renderDays();
  }

  /** The calendar's limits, and a button for every year there is something to draw from. */
  renderDays() {
    const { settings } = this;
    const held = this.sources.filter((s) => s.range);
    const date = (sec) => {
      const d = new Date(sec * 1000);
      return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
    };
    const first = held.length ? date(Math.min(...held.map((s) => s.range.from)) + MIN_LOOKBACK) : '';
    const last = held.length ? date(Math.max(...held.map((s) => s.range.to)) - AHEAD) : '';
    for (const input of [this.from, this.to]) {
      input.min = first;
      input.max = last;
      input.disabled = !held.length;
    }
    this.from.value = settings.from;
    this.to.value = settings.to;
    const chip = (text, from, to) =>
      el('button.rp-btn', { type: 'button', text, class: settings.from === from && settings.to === to ? 'is-active' : '', onclick: () => this.setDays({ from, to }) });
    const years = [];
    for (let y = Number(first.slice(0, 4)); held.length && y <= Number(last.slice(0, 4)); y++) years.push(chip(String(y), `${y}-01-01`, `${y}-12-31`));
    this.years.replaceChildren(chip(t('全部'), '', ''), ...years);
  }

  render() {
    this.renderDays();
    const held = this.sources.filter((s) => s.range);
    const wanted = this.settings.atSymbol || this.atSymbol.value;
    this.atSymbol.replaceChildren(...held.map((s) => el('option', { value: s.symbol, text: s.symbol.replace(/USDT$/, '') })));
    if (held.some((s) => s.symbol === wanted)) this.atSymbol.value = wanted;
    this.atSymbol.disabled = this.at.disabled = this.atBtn.disabled = !held.length;
    this.startBtn.disabled = !this.chosen().length;
    this.list.replaceChildren(...this.sources.map((s) => this.row(s)));
  }

  row(s) {
    const check = el('input', { type: 'checkbox' });
    check.checked = !!s.range && this.settings.symbols.includes(s.symbol);
    check.disabled = !s.range;
    check.addEventListener('change', () => {
      this.settings.symbols = this.settings.symbols.filter((x) => x !== s.symbol);
      if (check.checked) this.settings.symbols.push(s.symbol);
      this.onChange();
      this.render();
    });
    const p = this.progress.get(s.symbol);
    const error = this.errors.get(s.symbol);
    const state = s.downloading
      ? p
        ? t('下載中 {done} / {total} 個月', p)
        : t('下載中…')
      : error
        ? t('下載失敗：{error}（再按一次會從中斷處繼續）', { error })
        : s.range
          ? `${month(s.range.from)} – ${month(s.range.to)}`
          : t('還沒有資料（約 50 MB）');
    const button = s.downloading
      ? el('button.rp-btn', { type: 'button', text: t('停止'), onclick: () => api().cancel(s.symbol) })
      : el('button.rp-btn', { type: 'button', text: s.range ? t('更新') : t('下載'), onclick: () => this.download(s.symbol) });
    return el('div.rp-symbol', {}, el('label.rp-check', {}, check, s.symbol.replace(/USDT$/, '')), el('span.rp-symbol__state', { class: error ? 'is-down' : '', text: state }), button);
  }
}
