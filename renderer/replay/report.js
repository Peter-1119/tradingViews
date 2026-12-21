/**
 * How the practice is going: results in R, how closing early compares with the
 * plan, and which session the trades come from. Trades are named by question
 * code, never by symbol or date, so it can be opened in the middle of one.
 */

import { el } from '../util.js';
import { t } from '../i18n.js';
import { summarize } from './record.js';
import { inR, money } from './ticket.js';

const WHY = { sl: t('止損'), tp: t('止盈'), manual: t('手動'), end: t('播完') };
const SESSIONS = [
  ['newyork', t('美股盤中')],
  ['london', t('倫敦盤中')],
  ['asia', t('東京盤中')],
  ['', t('其他時間')],
];
/** Trades listed, newest first, and how few say nothing yet. */
const SHOWN = 200;
const FEW = 30;
/** "TP1 → stop" for a trade that left in parts. */
const exitOf = (x) => {
  const why = WHY[x.why] || x.why;
  if (!x.hits || x.takes.length < 2) return why;
  return x.why === 'tp' ? `TP${x.hits}` : `TP${x.hits} → ${why}`;
};
const percent = (x) => `${(x * 100).toFixed(1)}%`;

function table(heads, rows) {
  const cell = (c) => (c instanceof Node ? el('td', {}, c) : el('td', { text: c }));
  return el(
    'table.rp-table',
    {},
    el('thead', {}, el('tr', {}, heads.map((text) => el('th', { text })))),
    el('tbody', {}, rows.map((r) => el('tr', {}, r.map(cell))))
  );
}

/**
 * The balance, and starting over with another. That wipes the record, so with
 * trades in it the first press only arms the button.
 */
export function capitalRow(record, onReset) {
  const { capital, equity, trades } = record.data;
  const amount = el('input.rp-input', { type: 'number', min: '10', step: '100', value: String(capital) });
  let armed = !trades.length;
  const button = el('button.rp-btn', {
    type: 'button',
    text: t('改本金，重新開始'),
    onclick: () => {
      if (!(Number(amount.value) >= 10)) return;
      if (armed) {
        onReset(Number(amount.value));
        return;
      }
      armed = true;
      button.textContent = t('確定清掉全部紀錄？');
    },
  });
  return el('div.rp-capital', {}, el('span', { text: t('現在 {equity} U', { equity: money(equity) }) }), el('span.rp-dim', { text: t('本金（U）') }), amount, button);
}

export class Report {
  /** @param {{record: import('./record.js').Record, onReplay: (code: string) => void, onReset: (capital: number) => void,
   *          journal: {count: () => Promise<number>, open: () => void}}} on */
  constructor(on) {
    this.on = on;
    this.body = el('div.rp-report__card');
    this.root = el('div.rp-report', { hidden: true }, this.body);
    this.root.addEventListener('mousedown', (e) => e.target === this.root && this.close());
  }

  get open() {
    return !this.root.hidden;
  }

  close() {
    this.root.hidden = true;
  }

  show() {
    const { capital, trades } = this.on.record.data;
    const s = summarize(trades, capital);
    this.body.replaceChildren(
      el(
        'div.rp-report__head',
        {},
        el('h1', { text: t('練習成績') }),
        el('span.rp-gap'),
        el('button.rp-btn', { type: 'button', text: t('關閉'), onclick: () => this.close() })
      ),
      el('p.rp-dim', { text: t('R 是這筆一開始願意虧的金額：+2R 就是賺到它的兩倍。重練過的題目、往回看過再下的單都不列入。') }),
      this.tiles(s),
      s.count && s.count < FEW ? el('p.rp-dim', { text: t('不到 30 筆，勝率和平均都還很可能只是運氣。') }) : '',
      el('h2', { text: t('提早平倉') }),
      el('p', {
        text: s.early.count
          ? t('{n} 筆手動平倉：實際 {actual}，照原本的止損止盈會是 {plan}。', { n: s.early.count, actual: inR(s.early.r), plan: inR(s.early.planR) })
          : t('還沒有可以比較的單。手動平倉後繼續播放，碰到原本的止損或止盈時會記下來。'),
      }),
      this.pending(s.early.pending),
      ...this.scaled(s),
      el('h2', { text: t('進場時段') }),
      s.count ? this.sessions(s) : el('p.rp-dim', { text: t('還沒有交易') }),
      el('h2', { text: t('交易紀錄') }),
      this.trades(trades),
      el('h2', { text: t('復盤紀錄') }),
      this.journal(),
      el('h2', { text: t('練習資金') }),
      capitalRow(this.on.record, (amount) => {
        this.on.onReset(amount);
        this.show();
      })
    );
    this.root.hidden = false;
  }

  /** Where the journal is, and how much is in it. */
  journal() {
    const { journal } = this.on;
    const text = el('span.rp-dim', { text: t('每一題的畫線、價格碰到線的經過和交易理由，換題時存成檔案，可以拿去寫程式分析。') });
    const row = el('div.rp-capital', {}, text, el('button.rp-btn', { type: 'button', text: t('打開資料夾'), onclick: () => journal.open() }));
    journal.count().then((n) => (text.textContent = `${t('已經記了 {n} 題。', { n })}${text.textContent}`), () => {});
    return row;
  }

  tiles(s) {
    const { capital, equity } = this.on.record.data;
    const some = (text) => (s.count ? text : '—');
    const tile = (label, value, cls = '') => el('div.rp-tile', {}, el('span.rp-dim', { text: label }), el('b', { text: value, class: cls }));
    return el(
      'div.rp-tiles',
      {},
      tile(t('練習資金'), `${money(equity)} U`, some(equity >= capital ? 'is-up' : 'is-down')),
      tile(t('交易數'), String(s.count)),
      tile(t('勝率'), some(percent(s.winRate))),
      tile(t('平均每筆'), some(inR(s.avgR))),
      tile(t('總和'), some(inR(s.totalR))),
      tile(t('獲利因子'), some(s.profitFactor === Infinity ? '∞' : s.profitFactor.toFixed(2))),
      tile(t('最大回撤'), percent(s.drawdown))
    );
  }

  /** How many trades are left out because the question was not played far enough. */
  pending(n) {
    return n ? el('p.rp-dim', { text: t('另有 {n} 筆沒有播到見分曉，沒算進去。出場後多播一段再換題，比較才準。', { n }) }) : '';
  }

  /** Leaving in parts against leaving whole at one of the same targets. */
  scaled(s) {
    const groups = Object.entries(s.scaled);
    if (!groups.length) return [];
    return [
      el('h2', { text: t('分批止盈') }),
      el('p.rp-dim', { text: t('同樣的進場和止損，如果全部在同一個止盈出場會怎樣。都照下單時的計畫算，不含手動調整。') }),
      ...groups.flatMap(([n, { count, pending, ways }]) => {
        const names = [t('分 {n} 批', { n }), ...ways.slice(1).map((_, i) => t('全部在 TP{n}', { n: i + 1 }))];
        const best = Math.max(...ways.map((w) => w.r));
        const rows = ways.map((w, i) => [
          names[i],
          el('b', { text: inR(w.r), class: w.r === best && w.r > 0 ? 'is-up' : '' }),
          inR(w.r / count),
          percent(w.wins / count),
        ]);
        return [count ? table([t('{n} 筆', { n: count }), t('總和'), t('平均每筆'), t('賺錢的比例')], rows) : '', this.pending(pending)];
      }),
    ];
  }

  sessions(s) {
    const rows = SESSIONS.filter(([id]) => s.sessions[id]).map(([id, name]) => {
      const x = s.sessions[id];
      return [name, String(x.count), percent(x.wins / x.count), inR(x.r / x.count)];
    });
    return table([t('時段'), t('筆數'), t('勝率'), t('平均每筆')], rows);
  }

  trades(list) {
    const rows = list
      .slice(-SHOWN)
      .reverse()
      .map((x) => [
        el('button.rp-link', { type: 'button', text: x.code, title: t('重練這一題'), onclick: () => this.on.onReplay(x.code) }),
        x.side > 0 ? t('做多') : t('做空'),
        money(x.size * x.entry),
        el('b', { text: inR(x.r), class: x.net > 0 ? 'is-up' : 'is-down' }),
        money(x.net),
        exitOf(x),
        `${inR(x.best)} / ${inR(x.worst)}`,
        Number.isFinite(x.planR) ? inR(x.planR) : '—',
      ]);
    return table([t('題號'), t('方向'), t('倉位金額（U）'), t('結果'), 'U', t('出場'), t('最好／最差'), t('照原計畫')], rows);
  }
}
