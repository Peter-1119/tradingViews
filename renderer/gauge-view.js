/**
 * The depth and liquidation gauge panel (gauge.js reads; this draws).
 *
 * One line in the corner -- how the book looks and what the liquidations are
 * doing, in a word each -- and the figures under it on hover, or kept open
 * with a click. Every figure is on the coin-free scale gauge.js explains:
 * minutes of usual flow for depth, the coin's own rank for liquidations.
 */

import { el } from './util.js';
import { t } from './i18n.js';

const DEPTH_LEVEL = {
  thin: () => t('很薄'),
  lean: () => t('偏薄'),
  normal: () => t('正常'),
  thick: () => t('很厚'),
};
const LIQ_LEVEL = {
  none: () => t('沒有'),
  normal: () => t('平常'),
  raised: () => t('偏大'),
  large: () => t('很大'),
  extreme: () => t('極端'),
};
/** The head line's word for the book, and its state for colour. */
const DEPTH_WORD = {
  ok: [() => t('正常'), 'calm'],
  askThin: [() => t('上方薄'), 'warn'],
  bidThin: [() => t('下方薄'), 'warn'],
  bothThin: [() => t('兩邊薄'), 'warn'],
  unknown: [() => t('讀取中'), 'na'],
};
const DEPTH_SENTENCE = {
  ok: () => t('兩邊深度正常，不容易被少量單推動。'),
  askThin: () => t('上方賣單薄：不多的買盤就能把價格推上去，空單容易被軋。'),
  bidThin: () => t('下方買單薄：不多的賣盤就能把價格砸下去，多單容易被掃。'),
  bothThin: () => t('兩邊都薄：容易上下插針。槓桿放小，或先不做。'),
  unknown: () => t('掛單簿還在同步。'),
};
const LIQ_WORD = {
  quiet: [() => t('平靜'), 'calm'],
  some: [() => t('有一些'), 'calm'],
  short_burning: [() => t('空單爆倉中'), 'hot'],
  short_cooling: [() => t('空單爆倉放緩'), 'warn'],
  short_faded: [() => t('空單爆倉退潮'), 'cool'],
  long_burning: [() => t('多單爆倉中'), 'hot'],
  long_cooling: [() => t('多單爆倉放緩'), 'warn'],
  long_faded: [() => t('多單爆倉退潮'), 'cool'],
};

function usd(v) {
  if (!(v > 0)) return '$0';
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(v >= 1e7 ? 1 : 2)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
}

function minutes(m) {
  if (!Number.isFinite(m)) return '—';
  return m < 10 ? m.toFixed(1) : m.toFixed(0);
}

function clock(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function liqSentence(verdict, side) {
  const burst = side && side.burst;
  const share = burst && burst.peakUsd > 0 ? `${Math.round((burst.recentUsd / 2 / burst.peakUsd) * 100)}%` : '';
  switch (verdict) {
    case 'quiet':
      return t('強平很少，沒有被迫買賣在推價格。');
    case 'some':
      return t('有一些強平，比平常多，但還不是一波。');
    case 'short_burning':
      return t('空單還在一層層被強平（強迫買單持續），這時去空容易一起被軋。先別追空。');
    case 'short_cooling':
      return t('空單強平放緩，但還沒停。');
    case 'short_faded':
      return t('空單強平只剩高峰的 {p}：被迫買盤可能用完了。要空也要等轉弱 K 線收盤確認。', { p: share });
    case 'long_burning':
      return t('多單還在一層層被強平（強迫賣單持續），這時去接容易一起被砸。先別接刀。');
    case 'long_cooling':
      return t('多單強平放緩，但還沒停。');
    case 'long_faded':
      return t('多單強平只剩高峰的 {p}：被迫賣盤可能用完了。要做多也要等止跌 K 線收盤確認。', { p: share });
    default:
      return '';
  }
}

function chip(word, state) {
  return el('span.card__gauge-chip', { dataset: { state }, text: word });
}

export class GaugePanel {
  constructor() {
    this.open = false;
    this.summary = el('span.card__gauge-summary', { text: t('深度與強平載入中…') });
    this.head = el(
      'div.card__gauge-head',
      { title: t('深度與強平：換算成每個幣都能比的刻度。點一下固定展開') },
      el('span.card__gauge-title', { text: t('深度/強平') }),
      this.summary
    );
    this.rows = el('div.card__gauge-rows');
    this.root = el('div.card__gauge', { hidden: true }, this.head, this.rows);
    this.head.addEventListener('click', () => {
      this.open = !this.open;
      this.root.classList.toggle('is-open', this.open);
    });
  }

  show(on) {
    this.root.hidden = !on;
  }

  /** Sits lower while the checklist line is above it. */
  setBelowChecklist(below) {
    this.root.classList.toggle('is-low', below);
  }

  message(text) {
    this.summary.textContent = text;
    this.rows.replaceChildren();
  }

  /**
   * @param {{
   *   book: {market, symbol}|null, depth: object|null (gauge.readDepth),
   *   liq: object|null (gauge.readLiquidations),
   * }} s
   */
  render(s) {
    const head = [];
    const rows = [];
    if (s.book) {
      const verdict = s.depth ? s.depth.verdict : 'unknown';
      const [word, state] = DEPTH_WORD[verdict];
      head.push(el('span.card__gauge-label', { text: t('深度') }), chip(word(), state));
      rows.push(this.depthRows(s.book, s.depth));
    }
    if (s.liq) {
      const [word, state] = LIQ_WORD[s.liq.verdict] || LIQ_WORD.quiet;
      head.push(el('span.card__gauge-label', { text: t('強平') }), chip(word(), state));
      rows.push(this.liqRows(s.liq));
    }
    if (!head.length) {
      this.message(t('沒有對應的市場'));
      return;
    }
    rows.push(el('div.card__gauge-stamp', { text: t('不是買賣訊號，是幫你判斷「現在容不容易被推、被軋」') }));
    this.summary.replaceChildren(...head);
    this.rows.replaceChildren(...rows.flat());
  }

  depthRows(book, d) {
    const where = book.market === 'spot' ? t('現貨掛單 ±1%') : t('永續掛單 ±1%');
    const out = [el('div.card__gauge-group', { text: where })];
    if (!d) {
      out.push(el('div.card__gauge-note', { text: DEPTH_SENTENCE.unknown() }));
      return out;
    }
    const side = (label, s, flowWord) => {
      const own =
        s.own != null && Math.abs(s.own) >= 0.3
          ? t('，比最近 1 小時 {d}', { d: `${s.own > 0 ? '+' : ''}${Math.round(s.own * 100)}%` })
          : '';
      return el(
        'div.card__gauge-row',
        {
          dataset: { level: s.level || 'na' },
          title: t('這一側 1% 內的掛單，要平常 {f} 幾分鐘才吃得完。真的拉盤時成交量是平常的好幾倍，所以這是用來比較，不是預測。', {
            f: flowWord,
          }),
        },
        el('span.card__gauge-name', { text: label }),
        el('span.card__gauge-val', { text: usd(s.usd) }),
        el('span.card__gauge-text', {
          text: t('≈ {m} 分鐘的{f}{o}', { m: minutes(s.minutes), f: flowWord, o: own }),
        }),
        el('span.card__gauge-level', { text: s.level ? DEPTH_LEVEL[s.level]() : '—' })
      );
    };
    out.push(side(t('上方賣單'), d.ask, t('主動買量')));
    out.push(side(t('下方買單'), d.bid, t('主動賣量')));
    if (Number.isFinite(d.ratio)) {
      const lean = d.heavier === 'bid' ? t('買單比較厚') : d.heavier === 'ask' ? t('賣單比較厚') : t('兩邊差不多');
      out.push(
        el(
          'div.card__gauge-row',
          { dataset: { level: 'na' }, title: t('1% 內買單金額 ÷ 賣單金額。大於 1.5 或小於 0.67 才算一邊比較厚；掛單可以隨時撤，只能當參考') },
          el('span.card__gauge-name', { text: t('買／賣') }),
          el('span.card__gauge-val', { text: d.ratio.toFixed(2) }),
          el('span.card__gauge-text', { text: lean }),
          el('span.card__gauge-level')
        )
      );
    }
    if (d.partial != null) {
      out.push(
        el('div.card__gauge-note', {
          text: t('掛單簿目前只看得到 ±{p}，1% 的數字偏小，等幾分鐘會補齊。', { p: `${(d.partial * 100).toFixed(2)}%` }),
        })
      );
    }
    out.push(el('div.card__gauge-note', { text: DEPTH_SENTENCE[d.verdict]() }));
    if (d.small) {
      out.push(
        el('div.card__gauge-note', {
          dataset: { tone: 'warn' },
          text: t('不過金額很小：1% 內只有 {u}，一個大戶花這點錢就能推動 1%，容易被控盤。', {
            u: usd(Math.min(d.bid.usd, d.ask.usd)),
          }),
        })
      );
    }
    return out;
  }

  liqRows(r) {
    const out = [el('div.card__gauge-group', { text: t('強平 · 最近 5 分鐘（Binance、Bybit、OKX）') })];
    const side = (label, s) => {
      const rank = s.by === 'rank' && s.pct != null ? t('（前 {p}）', { p: `${Math.max(1, Math.round((1 - s.pct) * 100))}%` }) : '';
      const share = Number.isFinite(s.share) && s.sum5 > 0 ? t('平常 5 分鐘量的 {p}', { p: `${(s.share * 100).toFixed(1)}%` }) : '';
      return el(
        'div.card__gauge-row',
        { dataset: { level: s.level } },
        el('span.card__gauge-name', { text: label }),
        el('span.card__gauge-val', { text: usd(s.sum5) }),
        el('span.card__gauge-text', { text: share }),
        el('span.card__gauge-level', { text: `${LIQ_LEVEL[s.level]()}${rank}` })
      );
    };
    out.push(side(t('空單被爆（強迫買）'), r.short));
    out.push(side(t('多單被爆（強迫賣）'), r.long));
    const lead = r.verdict.startsWith('short') ? r.short : r.verdict.startsWith('long') ? r.long : null;
    if (lead && lead.burst) {
      out.push(
        el('div.card__gauge-note', {
          text: t('這一波高峰 {time}，最大一分鐘 {u}；最近 1 分鐘 {l}。', {
            time: clock(lead.burst.peakAt),
            u: usd(lead.burst.peakUsd),
            l: usd(lead.burst.lastUsd),
          }),
        })
      );
    }
    out.push(el('div.card__gauge-note', { text: liqSentence(r.verdict, lead) }));
    out.push(
      el('div.card__gauge-basis', {
        text:
          r.ranked >= 30
            ? t('「很大」是跟這個幣自己記錄過的 {n} 段 5 分鐘比（前 5%）。Binance 每秒只送一筆，大行情時會少算。', { n: r.ranked })
            : t('記錄還不夠，先用「佔平常 5 分鐘成交量的比例」判斷：1% 偏大、3% 很大、8% 極端。'),
      })
    );
    return out;
  }
}
