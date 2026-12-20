/**
 * The page before a question: which symbols (and their history, downloaded
 * once), where to start, and what to hide.
 */

import { el } from '../util.js';
import { t } from '../i18n.js';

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
   * @param {{settings: object, onStart: (code: string) => void, onChange: () => void, onReport: () => void}} options
   *        `settings` is edited in place: {symbols, start, hidePrice}
   */
  constructor({ settings, onStart, onChange, onReport }) {
    this.settings = settings;
    this.onChange = onChange;
    /** @type {{symbol: string, range: {from: number, to: number}|null, downloading: boolean}[]} */
    this.sources = [];
    /** symbol -> {done, total} */
    this.progress = new Map();
    this.errors = new Map();

    this.list = el('div.rp-symbols');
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
    const hide = el('input', { type: 'checkbox' });
    hide.checked = settings.hidePrice;
    hide.addEventListener('change', () => {
      settings.hidePrice = hide.checked;
      onChange();
    });
    this.startBtn = el('button.rp-btn.rp-btn--primary', { type: 'button', text: t('隨機抽一題'), onclick: () => onStart('') });

    this.root = el(
      'div.rp-setup',
      {},
      el(
        'div.rp-setup__card',
        {},
        el('h1', { text: t('K 棒復盤') }),
        el('p.rp-dim', { text: t('隨機抽一段歷史，一根一根往前走。幣種和日期會先藏起來，幾點、星期幾和開盤時段照樣看得到。') }),
        el('h2', { text: t('從哪些幣種抽') }),
        this.list,
        el('h2', { text: t('從哪個時間開始') }),
        start,
        el('label.rp-check', {}, hide, t('把價格換算成從 1000 開始（避免看價格認出行情）')),
        el('div.rp-setup__go', {}, this.startBtn, el('span.rp-dim', { text: t('或輸入題號重練：') }), this.code, el('button.rp-btn', { type: 'button', text: t('開始'), onclick: () => onStart(this.code.value) }), el('span.rp-gap'), el('button.rp-btn', { type: 'button', text: t('成績'), onclick: onReport })),
        this.note
      )
    );
    this.offProgress = api().onProgress(({ symbol, done, total }) => {
      this.progress.set(symbol, { done, total });
      this.render();
    });
  }

  /** The symbols ticked that have history to draw from. */
  chosen() {
    return this.sources.filter((s) => s.range && this.settings.symbols.includes(s.symbol));
  }

  say(text) {
    this.note.textContent = text || '';
  }

  async refresh() {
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

  render() {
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
