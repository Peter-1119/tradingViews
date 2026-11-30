/**
 * The checklist panel (checklist.js reads the tape; this draws it).
 *
 * One line in the corner under the funding readout -- per horizon (short,
 * mid, long), how many conditions are bullish and bearish -- and the rows,
 * grouped the same way, when the line is hovered or kept open with a click.
 * Each row's tooltip gives the rule it is read by, so the panel can be
 * checked rather than trusted.
 */

import { el } from './util.js';
import { t } from './i18n.js';
import { RULES, HORIZON_ORDER, fmt } from './checklist.js';

const NAMES = {
  liq: () => t('清算區反應'),
  flow: () => t('30 分鐘開平倉'),
  spot: () => t('現貨有沒有跟'),
  cb: () => t('Coinbase 溢價'),
  crowd: () => t('散戶多空比'),
  top: () => t('大戶持倉'),
  flush: () => t('爆量＋OI 急降'),
  funding: () => t('資金費率'),
  session: () => t('時段'),
  trend: () => t('1h／4h 趨勢'),
};

/** Each horizon's short label (the summary) and its heading (the rows). */
const HORIZON_LABEL = {
  short: () => t('短'),
  mid: () => t('中'),
  long: () => t('長'),
};
const HORIZON_HEADING = {
  short: () => t('短線 · 15 分鐘到 1 小時'),
  mid: () => t('中線 · 4 小時到 1 天'),
  long: () => t('長線 · 30 天'),
};

const R = RULES;
const HINTS = {
  liq: () =>
    t(
      '價格碰到估計清算區（上方空單、下方多單）。沒有加速（量沒有放大到同一時段平常量的 {v} 倍、OI 沒有降 {o}、也沒有收過 {c}）又收回來：反轉警訊。有加速：燃料還在，順勢。需要打開估計清算區。',
      {
        v: R.liqVolMult,
        o: fmt.pct(R.liqOiDrop),
        c: fmt.pct(R.liqThrough),
      }
    ),
  flow: () =>
    t(
      '最近 30 分鐘的 5 分 K，依價格方向和 OI 增減分成新多、空單回補、新空、多單平倉，以 OI 變化的金額計。最大的一類佔 {s} 以上才算數。新多看漲、新空看跌，回補和平倉是中性。',
      { s: fmt.pct(R.flowLead, 0) }
    ),
  spot: () =>
    t(
      '最近 1 小時合約和現貨的主動買賣淨額。現貨在買看漲、現貨在賣看跌。只有合約在買、現貨沒跟的上漲只顯示、不算看跌：兩年資料裡，它回吐的比例和一般的上漲差不多。'
    ),
  cb: () =>
    t('Coinbase 美元價格比 Binance 現貨高多少（扣掉 USDT 偏離），最近 15 分鐘平均。高於 {b} 看漲，低於 {s} 看跌。', {
      b: `+${R.cbBull}%`,
      s: `${R.cbBear}%`,
    }),
  crowd: () =>
    t(
      'Binance 散戶帳戶的做多比例，在最近 30 天裡的排名。最擠的 10% 看跌（反向），最少的 10% 看漲。這是一週的背景：之後 7 天的差別明顯，隔天的差別很小。'
    ),
  top: () => t('Binance 大戶持倉的做多比例，和 4 小時前比。增加 {m} 個百分點以上看漲，減少看跌。', { m: R.topMove }),
  flush: () =>
    t(
      '最近 3 根 5 分 K 裡，量是同一時段平常量的 {v} 倍以上、OI 同時降 {o} 以上：被迫出場。下跌時看漲（賣壓出清），上漲時看跌（空單軋完）。',
      { v: R.flushVolMult, o: fmt.pct(R.flushOiDrop) }
    ),
  funding: () =>
    t('換算成每 8 小時的資金費率。負的看漲（空方付錢、容易軋空），{h} 以上看跌。', { h: fmt.pct(R.fundingHigh, 2) }),
  session: () =>
    t(
      '週四（UTC）是歷年 BTC、ETH 都最弱的一天，看跌。台灣時間平日 21:00 之後是美股開盤時段，訊號最容易被翻轉，整體降一級看。'
    ),
  trend: () => t('價格和 1 小時、4 小時 K 的 20 根均線比。兩個都在上方看漲，都在下方看跌。'),
};

function price(p) {
  if (!Number.isFinite(p)) return '—';
  const digits = p >= 1000 ? 0 : p >= 10 ? 2 : 4;
  return p.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

/** One row's sentence from its key and facts. */
export function describe(row) {
  const f = row.facts || {};
  switch (row.key) {
    case 'noMap':
      return t('打開估計清算區後才有');
    case 'liqNone': {
      const above = (f.levels || []).find((l) => l.side === 'short');
      const below = (f.levels || []).find((l) => l.side === 'long');
      return t('還沒碰到 · 上 {a} · 下 {b}', {
        a: above ? price(above.price) : '—',
        b: below ? price(below.price) : '—',
      });
    }
    case 'liqAccel':
      return f.side === 'short'
        ? t('打到空單區 {p} 並加速：燃料還在', { p: price(f.level) })
        : t('打到多單區 {p} 並加速：可能續跌', { p: price(f.level) });
    case 'liqStall':
      return f.side === 'short'
        ? t('打到空單區 {p} 沒加速又收回：反轉警訊', { p: price(f.level) })
        : t('打到多單區 {p} 沒加速又收回：反轉警訊', { p: price(f.level) });
    case 'liqAt':
      return t('在清算區 {p} 附近，還沒表態', { p: price(f.level) });
    case 'noOi':
      return t('沒有 OI 資料');
    case 'flowMixed':
      return t('開平倉混雜');
    case 'flow_longOpen':
      return t('新多為主（{s}）', { s: fmt.pct(f.share, 0).slice(1) });
    case 'flow_shortOpen':
      return t('新空為主（{s}）', { s: fmt.pct(f.share, 0).slice(1) });
    case 'flow_shortCover':
      return t('空單回補為主（{s}），上漲較容易回吐', { s: fmt.pct(f.share, 0).slice(1) });
    case 'flow_longClose':
      return t('多單平倉為主（{s}）', { s: fmt.pct(f.share, 0).slice(1) });
    case 'noSpot':
      return t('沒有對應現貨');
    case 'spotBoth':
      return t('合約和現貨都在買 · 現貨 {s}', { s: fmt.usd(f.spot) });
    case 'spotAbsorb':
      return t('合約在賣，現貨在接 · 現貨 {s}', { s: fmt.usd(f.spot) });
    case 'spotBothSell':
      return t('合約和現貨都在賣 · 現貨 {s}', { s: fmt.usd(f.spot) });
    case 'spotSelling':
      return t('現貨在賣 · 現貨 {s}', { s: fmt.usd(f.spot) });
    case 'spotNotFollowing':
      return t('只有合約在買，現貨沒跟 · 合約 {p}', { p: fmt.usd(f.perp) });
    case 'spotFlat':
      return t('現貨持平');
    case 'noCb':
      return t('沒有 Coinbase 報價');
    case 'cbBid':
    case 'cbOffer':
    case 'cbFlat':
      return `${f.value >= 0 ? '+' : ''}${f.value.toFixed(3)}%`;
    case 'noCrowd':
      return t('沒有多空比資料');
    case 'crowdHigh':
      return t('做多 {n}，30 天最擠的 10%', { n: fmt.pct(f.now).slice(1) });
    case 'crowdLow':
      return t('做多 {n}，30 天最少的 10%', { n: fmt.pct(f.now).slice(1) });
    case 'crowdMid':
      return t('做多 {n}（30 天第 {r} 百分位）', { n: fmt.pct(f.now).slice(1), r: Math.round(f.rank * 100) });
    case 'noTop':
      return t('沒有大戶資料');
    case 'topAdding':
    case 'topCutting':
    case 'topFlat':
      return t('做多 {n}% · 4 小時 {c} 點', {
        n: f.now.toFixed(1),
        c: `${f.change >= 0 ? '+' : ''}${f.change.toFixed(1)}`,
      });
    case 'flushNone':
      return t('沒有');
    case 'flushDown':
      return t('下跌爆量 {m} 倍、OI {o}：賣壓出清', { m: f.mult.toFixed(1), o: fmt.pct(-f.drop) });
    case 'flushUp':
      return t('上漲爆量 {m} 倍、OI {o}：空單軋完', { m: f.mult.toFixed(1), o: fmt.pct(-f.drop) });
    case 'noFunding':
      return t('沒有資金費率');
    case 'fundingNeg':
    case 'fundingHot':
    case 'fundingFlat':
      return t('{v} / 8 小時', { v: fmt.pct(f.per8, 4) });
    case 'thursday':
      return f.usOpen ? t('週四（UTC）· 美股開盤時段') : t('週四（UTC），歷史上最弱的一天');
    case 'usOpen':
      return t('美股開盤時段：訊號降一級看');
    case 'weekend':
      return t('週末，流動性薄');
    case 'session':
      return t('一般時段');
    case 'noTrend':
      return t('資料不足');
    case 'trendUp':
    case 'trendDown':
    case 'trendMixed':
      return t('1h 均線 {a} · 4h 均線 {b}', { a: fmt.pct(f.h1), b: fmt.pct(f.h4) });
    default:
      return t('計算失敗');
  }
}

const MARK = { bull: '▲', bear: '▼', neutral: '●', na: '–' };

/**
 * One horizon in the summary line: its label, then ▲n and ▼n where there are
 * any, ● when every row read is neutral, – when none could be read.
 */
function horizonSummary(h, c) {
  const parts = [];
  if (c.bull) parts.push(el('span.card__check-count', { dataset: { state: 'bull' }, text: `▲${c.bull}` }));
  if (c.bear) parts.push(el('span.card__check-count', { dataset: { state: 'bear' }, text: `▼${c.bear}` }));
  if (!parts.length) {
    const state = c.neutral ? 'neutral' : 'na';
    parts.push(el('span.card__check-count', { dataset: { state }, text: MARK[state] }));
  }
  return el(
    'span.card__check-horizon',
    {
      title: t('{h}：看漲 {b} · 中性 {n} · 看跌 {s}', {
        h: HORIZON_HEADING[h](),
        b: c.bull,
        n: c.neutral,
        s: c.bear,
      }),
    },
    el('span.card__check-hlabel', { text: HORIZON_LABEL[h]() }),
    ...parts
  );
}

export class ChecklistPanel {
  constructor() {
    this.open = false;
    this.summary = el('span.card__check-summary', { text: t('條件檢查計算中…') });
    this.head = el(
      'div.card__check-head',
      { title: t('條件檢查（5 分 K），短、中、長線分開計：點一下固定展開') },
      el('span.card__check-title', { text: t('檢查') }),
      this.summary
    );
    this.rows = el('div.card__check-rows');
    this.root = el('div.card__check', { hidden: true }, this.head, this.rows);
    this.head.addEventListener('click', () => {
      this.open = !this.open;
      this.root.classList.toggle('is-open', this.open);
    });
  }

  show(on) {
    this.root.hidden = !on;
  }

  /** A message instead of results: loading, no perpetual, failed. */
  message(text) {
    this.summary.textContent = text;
    this.rows.replaceChildren();
  }

  /** @param {{rows, groups, warn}} result  checklist.evaluate */
  render(result, stamp) {
    const { groups, warn } = result;
    // replaceChildren prints a null as text: leave the missing ones out.
    const head = HORIZON_ORDER.map((h) => horizonSummary(h, groups[h]));
    if (warn) head.push(el('span.card__check-warn', { text: '⚠', title: t('美股開盤時段：訊號降一級看') }));
    this.summary.replaceChildren(...head);
    const rows = [];
    for (const h of HORIZON_ORDER) {
      const list = result.rows.filter((row) => row.horizon === h);
      if (!list.length) continue;
      rows.push(el('div.card__check-group', { text: HORIZON_HEADING[h]() }));
      for (const row of list) {
        rows.push(
          el(
            'div.card__check-row',
            { dataset: { state: row.state }, title: HINTS[row.id] ? HINTS[row.id]() : '' },
            el('span.card__check-mark', { text: MARK[row.state] || '–' }),
            el('span.card__check-name', { text: NAMES[row.id] ? NAMES[row.id]() : row.id }),
            el('span.card__check-text', { text: describe(row) })
          )
        );
      }
    }
    if (stamp) rows.push(el('div.card__check-stamp', { text: t('{time} 更新 · 不是買賣訊號', { time: stamp }) }));
    this.rows.replaceChildren(...rows);
  }
}
