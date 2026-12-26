/**
 * The drawing-tool rail (spec: card UI).
 *
 * A vertical strip of icons down the left of the chart. It exists because
 * modifier keys ran out: Ctrl magnets and Shift measures, which leaves one
 * spare, and every tool after that needs somewhere to live. Selecting a tool
 * puts the card into that mode; the gesture shortcuts keep working in any mode,
 * the same split TradingView uses.
 *
 * Reveal follows the *same* rule as the title bar -- fade in while the card is
 * hovered -- rather than a second rule like "hover the left edge". One card
 * this small should not teach two ways to summon its chrome, and at 45% opacity
 * the outer 20px is the least forgiving target on it.
 *
 * The rail overlays the chart instead of taking layout width, so it costs zero
 * pixels when idle and the chart never reflows as it appears.
 *
 * Drawing tools sit on the rail one click away; they are armed and used over
 * and over. The display layers -- some twenty of them -- are grouped by what
 * they show (CATEGORIES): each group is one rail button that opens a panel
 * listing its layers by name, lit when any of them is on. A layer with
 * options opens its menu from there, with a way back to the group.
 */

import { el } from '../util.js';
import { anchorLabel } from '../sessions.js';
import { t } from '../i18n.js';
import { FIB_CHOICES } from '../fib-primitive.js';
import { nestedStyleEditor } from '../nested-style.js';

/** 14x14 viewBox, 1.5px stroke -- legible at the size the card can spare. */
const ICONS = {
  cursor: '<path d="M3 2l8 5-3.2 1.1L6.6 11.5z"/>',
  level: '<path d="M1.5 7h11"/><circle cx="4.5" cy="7" r="1.6"/>',
  // A segment with its two ends: the trend line.
  trend: '<path d="M3 11l8-8"/><circle cx="2.6" cy="11.4" r="1.4"/><circle cx="11.4" cy="2.6" r="1.4"/>',
  // A bell: the price alert.
  alert: '<path d="M4 9.5V6.5a3 3 0 0 1 6 0v3l1.2 1.5H2.8z"/><path d="M5.8 12.3a1.3 1.3 0 0 0 2.4 0"/>',
  measure: '<path d="M2 12V4h8"/><path d="M2 12l9-9"/><path d="M6.5 7.5l1.6 1.6"/>',
  fib: '<path d="M1.5 2.5h11"/><path d="M1.5 5.5h11"/><path d="M1.5 8.5h11"/><path d="M1.5 11.5h11"/>',
  rect: '<rect x="2" y="3.5" width="10" height="7" rx="0.5"/>',
  // Two edges and the profile between them: a volume profile over a chosen span.
  vrange: '<path d="M1.5 1.5v11" stroke-dasharray="1.6 1.4"/><path d="M12.5 1.5v11" stroke-dasharray="1.6 1.4"/>'
    + '<path d="M3.5 4h4"/><path d="M3.5 6.5h7"/><path d="M3.5 9h5"/><path d="M3.5 11.5h2.5"/>',
  // A dashed selection box with a cross in it: box-select to delete.
  select: '<rect x="1.5" y="1.5" width="11" height="11" rx="0.5" stroke-dasharray="2 1.6" stroke-width="1.2"/>'
    + '<path d="M5 5l4 4M9 5l-4 4"/>',
  // A sheet with an arrow out and in: the drawings to and from a file.
  drawio: '<path d="M8.5 1.5H3.5v11h7V3.5z"/><path d="M8.5 1.5v2h2"/><path d="M7 6v4.5"/><path d="M5.3 8.8L7 10.5l1.7-1.7"/>',
  // An eye with a slash: hide the drawings (lit while they are hidden).
  drawings: '<path d="M1.5 7s2-3.8 5.5-3.8S12.5 7 12.5 7 10.5 10.8 7 10.8 1.5 7 1.5 7z"/>'
    + '<circle cx="7" cy="7" r="1.6"/><path d="M2.5 12l9-10"/>',
  // Back to the start, then play: the bar replay.
  replay: '<path d="M2 2.5v9"/><path d="M5 2.8l7 4.2-7 4.2z"/>',
  vp: '<path d="M12.5 2.5h-5"/><path d="M12.5 5h-9"/><path d="M12.5 7.5h-11"/><path d="M12.5 10h-7"/><path d="M12.5 12.5h-4"/>',
  htf: '<rect x="1.5" y="4" width="4.5" height="6" rx="1"/><path d="M3.75 1.5v2.5M3.75 10v2.5"/>'
    + '<rect x="8" y="5.5" width="4.5" height="5" rx="1"/><path d="M10.25 3v2.5M10.25 10.5v2"/>',
  // Three rays to the right edge, starting later as the period gets shorter:
  // month, week, day.
  opens: '<path d="M1.5 3.5h11"/><path d="M1.5 2v3"/><path d="M5 7h7.5"/><path d="M5 5.5v3"/>'
    + '<path d="M8.5 10.5h4"/><path d="M8.5 9v3"/>',
  // Steps of lines, each ending where the longer one above it goes on.
  nested: '<path d="M1.5 3h4"/><path d="M5.5 6.5h4" stroke-width="1.6"/><path d="M9.5 10.5h3" stroke-width="2"/>'
    + '<path d="M1.5 6.5h2M1.5 10.5h6" stroke-dasharray="1 1.4"/>',
  // A high and a low, dashed, with the range between them.
  hilo: '<path d="M1.5 2.5h11" stroke-dasharray="2 1.6"/><path d="M1.5 11.5h11" stroke-dasharray="2 1.6"/>'
    + '<path d="M7 4.5v5"/><path d="M5.5 6l1.5-1.5L8.5 6"/>',
  // Vertical bars from a baseline -- the volume pane itself, and unlike the
  // horizontal bars of the volume *profile* above.
  volume: '<path d="M1.5 12.5h11"/><path d="M3.5 10.5V8" stroke-width="2.2"/>'
    + '<path d="M7 10.5V3.5" stroke-width="2.2"/><path d="M10.5 10.5V6" stroke-width="2.2"/>',
  // The letters: no glyph says "open interest", and traders read OI at a glance.
  // A candle split down the middle, rows of selling left and buying right.
  footprint: '<path d="M7 1.5v11"/><path d="M6 3.5H3.5"/><path d="M8 3.5h2"/><path d="M6 6H2"/>'
    + '<path d="M8 6h4.5"/><path d="M6 8.5H4"/><path d="M8 8.5h3"/><path d="M6 11H5"/><path d="M8 11h1.5"/>',
  // Two resting walls, a thick one and a thinner one, against the price.
  walls: '<path d="M1.5 4h7" stroke-width="2.6"/><path d="M5.5 10h7" stroke-width="2.6"/>'
    + '<path d="M1.5 7h11" stroke-width="0.8" stroke-dasharray="1.5 1.5"/>',
  // A down and an up triangle: positions forced out, longs pushing down, shorts up.
  liq: '<path d="M2 3.5h4.6L4.3 7.6z" fill="currentColor" stroke-width="1"/>'
    + '<path d="M7.4 10.5H12L9.7 6.4z" fill="currentColor" stroke-width="1"/>'
    + '<path d="M1.5 12.5h11" stroke-width="0.8" stroke-dasharray="1.5 1.5"/>',
  // Bubbles of two sizes: big orders.
  flow: '<circle cx="4.6" cy="9.2" r="2.6"/><circle cx="9.6" cy="5" r="3.4"/>',
  // A middle line between two bands that widen and narrow with it.
  boll: '<path d="M1.5 4.5c3-2.5 5-2.5 7 0s3 1.5 4-.5" stroke-width="1"/>'
    + '<path d="M1.5 9.5c3 2.5 5 2.5 7 0s3-1.5 4 .5" stroke-width="1"/>'
    + '<path d="M1.5 7c3-1 5-1 7 0s3 .5 4 0" stroke-width="1.4"/>',
  // A line between its two bounds, 70 and 30.
  rsi: '<path d="M1.5 4h11" stroke-width="1" stroke-dasharray="1.5 1.5"/><path d="M1.5 10h11" stroke-width="1" stroke-dasharray="1.5 1.5"/>'
    + '<path d="M1.5 9l2.5-5.5 3 6.5 2.5-5 3 2.5"/>',
  // A histogram about its zero line, and the line over it.
  macd: '<path d="M1.5 8h11" stroke-width="0.8"/><path d="M3.5 8V6M6 8V4.5M8.5 8v2M11 8v3.5" stroke-width="1.8"/>'
    + '<path d="M1.5 5.5c2.5-3 5-3 7 0s3 3 4 2" stroke-width="1"/>',
  // A staircase climbing and falling back: the running sum of buy minus sell.
  // Bars either side of a zero line: a premium, above or below.
  cb: '<path d="M1.5 7h11" stroke-width="0.8" stroke-dasharray="1.5 1.5"/>'
    + '<path d="M3 6.4V4.2M5.6 6.4V2.4M8.4 7.6v2.4M11 6.4V5" stroke-width="1.7"/>',
  // A gauge's arc and needle: how thin the book is, how hot the liquidations run.
  gauge: '<path d="M2 10.5a5 5 0 0 1 10 0" stroke-width="1.3"/><path d="M7 10.5l2.6-3.4" stroke-width="1.5"/>'
    + '<circle cx="7" cy="10.5" r="1" fill="currentColor"/>',
  // A list with ticks: the condition checklist.
  check: '<path d="M1.8 3.5l1.2 1.2 2-2.2"/><path d="M7 3.5h5.5"/><path d="M1.8 7.5l1.2 1.2 2-2.2"/><path d="M7 7.5h5.5"/>'
    + '<path d="M2.2 11.5h2.4"/><path d="M7 11.5h5.5"/>',
  cvd: '<path d="M1.5 8h11" stroke-width="0.8" stroke-dasharray="1.5 1.5"/>'
    + '<path d="M1.5 10.5h2v-2h2v-3h2v-2h2v3h2v-1.5h1.5" stroke-width="1.2"/>',
  // Two lines either side of the dotted 1.0 where longs and shorts balance.
  ls: '<path d="M1.5 7h11" stroke-width="0.8" stroke-dasharray="1.5 1.5"/>'
    + '<path d="M1.5 4.5c2.5 0 3 -2 5.5 -1.5s3 2 5.5 1.5" stroke-width="1.2"/>'
    + '<path d="M1.5 11c2.5 0 3.5 -1.5 5.5 -2s3.5 0.5 5.5 -0.5" stroke-width="1.2"/>',
  oi: '<text x="7" y="10.2" text-anchor="middle" font-size="7.5" font-weight="700" letter-spacing="-0.2"'
    + ' font-family="Segoe UI, sans-serif" fill="currentColor" stroke="none">OI</text>',
};

/** The group buttons' icons. */
const CATEGORY_ICONS = {
  // Price levels: lines across, one marked.
  levels: '<path d="M1.5 3h11"/><path d="M1.5 7h7.5"/><path d="M1.5 11h11"/><circle cx="11" cy="7" r="1.5"/>',
  // Indicators: a line wandering between bounds.
  indicators: '<path d="M1.5 2.5h11" stroke-width="0.8" stroke-dasharray="1.5 1.5"/>'
    + '<path d="M1.5 11.5h11" stroke-width="0.8" stroke-dasharray="1.5 1.5"/>'
    + '<path d="M1.5 9c2-4.5 3.5-4.5 5.5-1s3.5 2.5 5.5-2.5" stroke-width="1.3"/>',
  // Volume and order flow: bars of different heights.
  orderflow: '<path d="M2.5 12.5V8M5.5 12.5V3.5M8.5 12.5V9.5M11.5 12.5V6" stroke-width="2"/>',
  // Positioning: a stack of coins.
  positions: '<ellipse cx="7" cy="3.8" rx="4.8" ry="1.8"/><path d="M2.2 3.8v3c0 1 2.1 1.8 4.8 1.8s4.8-.8 4.8-1.8v-3"/>'
    + '<path d="M2.2 6.8v3c0 1 2.1 1.8 4.8 1.8s4.8-.8 4.8-1.8v-3"/>',
};

/**
 * The display layers by what they show. Every tool with a `cat` is listed in
 * its group's panel instead of on the rail, in the order of `tools`.
 */
export const CATEGORIES = [
  {
    id: 'levels',
    label: t('價位與結構'),
    hint: t('價位與結構：成交量分布、大週期疊圖、逐級開盤線、開盤價、高低點'),
    tools: ['vp', 'htf', 'nested', 'opens', 'hilo'],
  },
  { id: 'indicators', label: t('技術指標'), hint: t('技術指標：布林通道、RSI、MACD'), tools: ['boll', 'rsi', 'macd'] },
  {
    id: 'orderflow',
    label: t('量能與買賣力道'),
    hint: t('量能與買賣力道：成交量、CVD、足跡圖、大單與倉位判讀、掛單牆、Coinbase 溢價'),
    tools: ['volume', 'cvd', 'footprint', 'flow', 'walls', 'cb'],
  },
  {
    id: 'positions',
    label: t('籌碼與衍生品'),
    hint: t('籌碼與衍生品：未平倉量、多空比、清算、深度與強平、條件檢查'),
    tools: ['oi', 'ls', 'liq', 'gauge', 'check'],
  },
];

/**
 * How far the nested opens still in play reach: shared with the bar replay's
 * menu, so that the two offer the same choices.
 */
export const NESTED_MENU = Object.freeze([
  { heading: t('還沒收的線畫到哪裡') },
  { value: 'mode:full', group: 'mode', label: t('畫到上一級收盤（整段）'), title: t('1H 開盤直接畫到 4H 收盤，看得到整段範圍') },
  { value: 'mode:live', group: 'mode', label: t('只畫到現在（隨時間延伸）'), title: t('線只畫到目前這根 K 棒，隨時間往右長，不擋住右邊的空白和繪圖') },
  { heading: t('顏色和粗細（所有卡片和復盤共用）') },
  // Built in place, with the class names of the menu it is in.
  { custom: (cls) => nestedStyleEditor(cls) },
]);

export const TOOLS = [
  { id: 'cursor', label: t('游標'), hint: t('游標(雙擊加水平線、Shift 拖曳量測)') },
  { id: 'level', label: t('水平線'), hint: t('水平支撐壓力線:點一下放線') },
  { id: 'trend', label: t('趨勢線'), hint: t('趨勢線（兩點連線）：拖曳畫出，或點兩下各點一個端點。拖端點調整、拖線移動、雙擊刪除') },
  { id: 'alert', label: t('價格提醒'), hint: t('價格／成交量提醒：點在 K 線上設價格，點在成交量柱上設成交量（或滑鼠在圖上按 Alt+A）。到達時通知一次，卡片隱藏時也會提醒') },
  { id: 'measure', label: t('量測'), hint: t('量測區間:直接拖曳') },
  {
    id: 'fib',
    label: t('斐波那契'),
    hint: t('斐波那契回撤：拖曳畫出波段（從起點拖到終點）。按右鍵選要顯示哪些比例，包括往上往下的延伸'),
    // A drawing tool first: a click arms it, a right-click opens its options.
    contextMenu: true,
    menu: [
      { heading: t('0 和 1 之間（回撤）') },
      { chips: FIB_CHOICES.retrace, group: 'lv' },
      { heading: t('0 之外（終點再過去）') },
      { chips: FIB_CHOICES.beyondEnd, group: 'lv' },
      { heading: t('1 之外（起點再過去）') },
      { chips: FIB_CHOICES.beyondStart, group: 'lv' },
      { value: 'reset', label: t('恢復預設') },
    ],
  },
  { id: 'rect', label: t('矩形'), hint: t('矩形區間:拖曳畫出。拖邊框移動、拖角調整、雙擊內部刪除') },
  {
    id: 'vp',
    cat: 'levels',
    label: t('成交量分布'),
    hint: t('成交量分布(點一下選模式)'),
    // Not a drawing mode -- a display layer with several variants, so it opens
    // a menu instead of arming a tool. It lights up while any variant is on.
    toggle: true,
    menu: [
      { value: 'off', label: t('關閉') },
      { value: 'session4h', label: t('每 4H 分段') },
      { value: 'visible', label: t('可見範圍') },
      { value: 'day', label: t('本日 (UTC)') },
      // Row height, for these and for the range profiles alike.
      { heading: t('精細度') },
      { value: 'detail:coarse', group: 'detail', label: t('粗　10px') },
      { value: 'detail:normal', group: 'detail', label: t('標準　6px') },
      { value: 'detail:fine', group: 'detail', label: t('細　4px') },
      { value: 'detail:ultra', group: 'detail', label: t('極細　2px') },
    ],
  },
  {
    id: 'vrange',
    label: t('區間成交量分布'),
    hint: t('區間成交量分布：在圖上左右拖曳，選出要看的時間範圍（x1 到 x2）。拖到最新 K 棒就是「至今」，會持續更新。拖左右邊線調整、拖上方標籤移動、雙擊邊線或標籤刪除'),
  },
  {
    id: 'drawings',
    label: t('隱藏繪圖'),
    hint: t('隱藏 / 顯示畫的線和圖形（Alt+H）：水平線、趨勢線、斐波那契、矩形、區間成交量分布。只是藏起來，不會刪除，再按一次就回來。隱藏時拿起畫圖工具或新增水平線，會自動顯示'),
    toggle: true,
  },
  {
    id: 'select',
    label: t('框選刪除'),
    hint: t('框選刪除：拖曳一個框，框到的水平線、趨勢線、矩形、斐波那契、區間成交量分布會一起刪除（Ctrl+Z 復原）。按 Esc 放下工具'),
  },
  {
    id: 'drawio',
    label: t('繪圖管理'),
    hint: t('繪圖管理：刪除這個幣種的全部繪圖、匯出成 JSON 檔、從檔案載入（合併或覆蓋），在另一台電腦畫的線可以帶過來'),
    menu: [
      { heading: t('刪除') },
      { value: 'select', label: t('框選刪除…') },
      { value: 'clear', label: t('刪除這個幣種的全部繪圖') },
      { heading: t('匯出成檔案') },
      { value: 'export:symbol', label: t('匯出這個幣種') },
      { value: 'export:all', label: t('匯出所有幣種') },
      { heading: t('從檔案載入') },
      { value: 'import:merge', label: t('載入（合併）：保留原本的線，加上檔案裡的') },
      { value: 'import:replace', label: t('載入（覆蓋）：刪除原本的線，只留檔案裡的') },
    ],
  },
  { id: 'replay', label: t('K 棒復盤'), hint: t('K 棒復盤（F2）：隨機抽一段歷史，一根一根往前走，可以練習下單') },
  {
    id: 'htf',
    cat: 'levels',
    label: t('大週期疊圖'),
    hint: t('把最近 50 根大週期 K 棒（1H / 4H / 1D / 1W）疊在小週期圖上，未收盤的那根會跟著跳（點一下選週期）。只在比它小的週期顯示'),
    toggle: true,
    menu: [
      { value: 'off', label: t('關閉') },
      { value: '1h', label: '1H' },
      { value: '4h', label: '4H' },
      { value: '1d', label: '1D' },
      { value: '1w', label: t('1W（7 天）') },
    ],
  },
  {
    id: 'nested',
    cat: 'levels',
    label: t('逐級開盤線'),
    hint: t('逐級開盤線：每個 1H 開盤畫到它所在的 4H 收盤，4H 開盤畫到日 K 收盤，日開畫到週 K 收盤，顏色分級；只畫比圖表週期大的。按右鍵選線條畫到哪裡'),
    toggle: true,
    // A click switches the lines; a right-click picks how far the ones still
    // in play reach.
    contextMenu: true,
    menu: NESTED_MENU,
  },
  {
    id: 'opens',
    cat: 'levels',
    label: t('開盤價'),
    hint: t('開盤價：點一下開關，按右鍵選要畫哪幾條（最近 7 天的日開、4 週的週開、3 個月的月開，可多選）和分界時區'),
    toggle: true,
    // A click switches the layer; a right-click opens the choices below, so
    // turning it off and on again never costs a trip through the menu.
    contextMenu: true,
    // Also where the day starts for the highs and lows below.
    // Labels are functions: the local time of each changes with daylight saving.
    // The chips pick the opens one by one; they tick on their own, apart from
    // the boundary above them.
    menu: [
      { value: 'off', label: t('關閉') },
      ...['utc', 'ny', 'nyse', 'london', 'lse'].map((value) => ({ value, label: (at) => anchorLabel(value, at) })),
      { heading: t('日開（最近 7 天）') },
      {
        group: 'o',
        chips: [
          { value: 'D0', label: t('今日') },
          { value: 'D1', label: t('昨日') },
          ...[2, 3, 4, 5, 6].map((n) => ({ value: `D${n}`, label: t('前{n}', { n }), title: t('{n} 天前開', { n }) })),
        ],
      },
      { heading: t('週開（最近 4 週）') },
      {
        group: 'o',
        chips: [
          { value: 'W0', label: t('本週') },
          { value: 'W1', label: t('前週') },
          ...[2, 3].map((n) => ({ value: `W${n}`, label: t('前{n}', { n }), title: t('{n} 週前開', { n }) })),
        ],
      },
      { heading: t('月開（最近 3 個月）') },
      {
        group: 'o',
        chips: [
          { value: 'M0', label: t('本月') },
          { value: 'M1', label: t('前月') },
          { value: 'M2', label: t('前{n}', { n: 2 }), title: t('{n} 個月前開', { n: 2 }) },
        ],
      },
      { value: 'reset', label: t('恢復預設（日開、週開、月開）') },
    ],
  },
  {
    id: 'hilo',
    cat: 'levels',
    label: t('高低點'),
    hint: t('日 / 週 / 月的高低點（分界時區跟開盤價相同）'),
    toggle: true,
    menu: [
      { value: 'off', label: t('關閉') },
      { value: 'prev', label: t('前一期（前日／週／月）') },
      { value: 'current', label: t('本期至今') },
      { value: 'both', label: t('兩者') },
    ],
  },
  {
    id: 'volume',
    cat: 'orderflow',
    label: t('成交量'),
    hint: t('成交量：主動買／賣拆分或跟 K 棒同色、疊在 K 線圖底部或獨立副圖，與縮量標示'),
    toggle: true,
    menu: [
      { value: 'off', label: t('關閉') },
      { value: 'on', label: t('顯示成交量') },
      { heading: t('顏色') },
      { value: 'col:split', group: 'col', label: t('主動買／賣拆分') },
      { value: 'col:candle', group: 'col', label: t('跟 K 棒同色') },
      { heading: t('位置') },
      { value: 'lay:overlay', group: 'lay', label: t('疊在 K 線圖底部') },
      { value: 'lay:pane', group: 'lay', label: t('獨立副圖') },
      { heading: t('縮量門檻 PR ≤') },
      { value: 'sq:off', group: 'sq', label: t('不標示') },
      { value: 'sq:2', group: 'sq', label: '2%' },
      { value: 'sq:3', group: 'sq', label: '3%' },
      { value: 'sq:5', group: 'sq', label: '5%' },
      { value: 'sq:10', group: 'sq', label: '10%' },
      { heading: t('分布記憶長度') },
      { value: 'mem:500', group: 'mem', label: t('約 500 根') },
      { value: 'mem:1000', group: 'mem', label: t('約 1000 根') },
      { value: 'mem:2000', group: 'mem', label: t('約 2000 根') },
    ],
  },
  {
    id: 'footprint',
    cat: 'orderflow',
    label: t('足跡圖'),
    hint: t('足跡圖：每根 K 棒裡各價位的主動賣（左）和主動買（右）。K 棒夠寬時顯示數字，底下是 Delta（買 − 賣）'),
    toggle: true,
    menu: [
      { value: 'off', label: t('關閉') },
      { value: 'on', label: t('顯示足跡圖') },
      { value: 'focus', group: 'act', label: t('放大到最近 30 根') },
      { heading: t('失衡倍數（斜對角）') },
      { value: 'ratio:2', group: 'ratio', label: t('2 倍') },
      { value: 'ratio:3', group: 'ratio', label: t('3 倍') },
      { value: 'ratio:4', group: 'ratio', label: t('4 倍') },
    ],
  },
  // Hidden on spot cards: there is no open interest to show.
  { id: 'oi', cat: 'positions', label: t('未平倉量'), hint: t('未平倉量 (OI) 副圖，約每 3 秒更新'), toggle: true },
  // Hidden on spot cards too: the exchange keeps these for perpetuals only.
  {
    id: 'ls',
    cat: 'positions',
    label: t('多空比'),
    hint: t('多空比副圖（幣安公開數據，每 5 分鐘更新，最多 30 天）：做多占比與散戶的 7 天基準帶，底部柱子是價格解釋不了的散戶偏多／偏空'),
    toggle: true,
    menu: [
      { value: 'off', label: t('關閉') },
      { value: 'on', label: t('顯示多空比') },
      { heading: t('顯示哪些線') },
      { value: 'which:both', group: 'which', label: t('散戶與大戶') },
      { value: 'which:accounts', group: 'which', label: t('散戶帳戶多空比') },
      { value: 'which:top', group: 'which', label: t('大戶持倉多空比') },
      { heading: t('單位') },
      { value: 'unit:pct', group: 'unit', label: t('做多占比 %，含 7 天基準與價格調整') },
      { value: 'unit:ratio', group: 'unit', label: t('多空比（原始比值）') },
    ],
  },
  {
    id: 'boll',
    cat: 'indicators',
    label: t('布林通道'),
    hint: t('布林通道（疊在 K 線上）：中線是收盤價的簡單均線，上下軌是中線加減幾倍標準差，算法與 TradingView 相同，即時更新'),
    toggle: true,
    menu: [
      { value: 'off', label: t('關閉') },
      { value: 'on', label: t('顯示布林通道') },
      { heading: t('長度') },
      { value: 'len:10', group: 'len', label: '10' },
      { value: 'len:20', group: 'len', label: '20' },
      { value: 'len:50', group: 'len', label: '50' },
      { heading: t('標準差倍數') },
      { value: 'mult:1.5', group: 'mult', label: '1.5' },
      { value: 'mult:2', group: 'mult', label: '2' },
      { value: 'mult:2.5', group: 'mult', label: '2.5' },
      { value: 'mult:3', group: 'mult', label: '3' },
    ],
  },
  {
    id: 'rsi',
    cat: 'indicators',
    label: 'RSI',
    hint: t('RSI 副圖（Wilder 平滑，與 TradingView 相同）：70 以上偏熱、30 以下偏冷，即時更新'),
    toggle: true,
    menu: [
      { value: 'off', label: t('關閉') },
      { value: 'on', label: t('顯示 RSI') },
      { heading: t('RSI 長度') },
      { value: 'len:7', group: 'len', label: '7' },
      { value: 'len:14', group: 'len', label: '14' },
      { value: 'len:21', group: 'len', label: '21' },
    ],
  },
  {
    id: 'flow',
    cat: 'orderflow',
    label: t('大單與倉位判讀'),
    hint: t('大單：同一毫秒的主動成交合併成一張單，依該幣種自己的排名標出最大的那些（泡泡，綠買紅賣）。倉位判讀（永續）：用主動淨量與 OI 變化判斷新多、新空、空補、多平'),
    toggle: true,
    menu: [
      { value: 'off', label: t('關閉') },
      { value: 'sweeps', label: t('大單') },
      { value: 'read', label: t('倉位判讀') },
      { value: 'both', label: t('兩者') },
      { heading: t('大單門檻（該幣種的前幾 %）') },
      { value: 'top:0.5', group: 'top', label: t('前 0.5%') },
      { value: 'top:0.2', group: 'top', label: t('前 0.2%') },
      { value: 'top:0.1', group: 'top', label: t('前 0.1%') },
      { value: 'top:0.05', group: 'top', label: t('前 0.05%') },
      { value: 'top:0.02', group: 'top', label: t('前 0.02%') },
      { value: 'top:0.01', group: 'top', label: t('前 0.01%') },
      { heading: t('判讀門檻（ΔOI 是中位數的幾倍）') },
      { value: 'sens:2', group: 'sens', label: t('2 倍') },
      { value: 'sens:3', group: 'sens', label: t('3 倍') },
      { value: 'sens:5', group: 'sens', label: t('5 倍') },
    ],
  },
  {
    id: 'liq',
    cat: 'positions',
    label: t('清算'),
    hint: t('清算：▼ 多單被強平（被迫賣出）、▲ 空單被強平（被迫買進），Binance、Bybit、OKX 一起記錄。右側是估計的清算區：還沒被清掉的槓桿大概會在哪裡爆，標出上下最大的一塊'),
    toggle: true,
    menu: [
      { value: 'off', label: t('關閉') },
      { value: 'both', label: t('實際清算＋估計清算區') },
      { value: 'real', label: t('只看實際清算') },
      { value: 'map', label: t('只看估計清算區') },
      { heading: t('標出哪些 K 棒（該幣種清算最多的）') },
      { value: 'top:10', group: 'top', label: t('前 10%') },
      { value: 'top:5', group: 'top', label: t('前 5%') },
      { value: 'top:2', group: 'top', label: t('前 2%') },
      { heading: t('估計清算區的算法') },
      { value: 'model:net', group: 'model', label: t('保守：幣安 30 天，扣掉已平倉的') },
      { value: 'model:cg', group: 'model', label: t('Coinglass 相容：三家交易所 7 天，不扣平倉') },
      { heading: t('估計清算區標示') },
      { value: 'detail:many', group: 'detail', label: t('主要價位都標（每邊最多 8 個）') },
      { value: 'detail:few', group: 'detail', label: t('只標每邊最近的一大塊') },
      { heading: t('突破估計清算區時通知') },
      { value: 'alert:on', group: 'alert', label: t('開啟（同一波合併成一則）') },
      { value: 'alert:off', group: 'alert', label: t('關閉') },
    ],
  },
  {
    id: 'walls',
    cat: 'orderflow',
    label: t('掛單牆'),
    hint: t('掛單牆：掛單簿裡比附近價位大很多的掛單，畫成價位線（綠買紅賣）。消失時標記：✕ 價格沒到就撤單，● 被成交吃掉'),
    toggle: true,
    menu: [
      { value: 'off', label: t('關閉') },
      { value: 'own', label: t('本市場的掛單簿') },
      { value: 'both', label: t('現貨＋永續') },
      { heading: t('門檻（比附近價位大幾倍）') },
      { value: 'sens:5', group: 'sens', label: t('5 倍') },
      { value: 'sens:10', group: 'sens', label: t('10 倍') },
      { value: 'sens:20', group: 'sens', label: t('20 倍') },
    ],
  },
  {
    id: 'gauge',
    cat: 'positions',
    label: t('深度與強平'),
    hint: t('深度與強平：1% 內的掛單換算成「要平常幾分鐘的主動買賣量才吃得完」，強平跟這個幣自己的紀錄比大小，並看一波強平是還在燒還是退了。每個幣都用同一把尺'),
    toggle: true,
  },
  {
    id: 'check',
    cat: 'positions',
    label: t('條件檢查'),
    hint: t('條件檢查：清算區反應、開平倉、現貨、Coinbase 溢價、散戶和大戶、爆量、資金費率、時段、趨勢，各自看漲、中性或看跌（5 分 K）。不是買賣訊號'),
    toggle: true,
  },
  { id: 'macd', cat: 'indicators', label: 'MACD', hint: t('MACD 副圖 (12, 26, 9)：快慢線與柱狀圖，即時更新'), toggle: true },
  {
    id: 'cvd',
    cat: 'orderflow',
    label: 'CVD',
    hint: t('CVD 副圖：主動買入減主動賣出的累加（USDT），看買賣力道是否跟著價格走，即時更新'),
    toggle: true,
    menu: [
      { value: 'off', label: t('關閉') },
      { value: 'on', label: t('顯示 CVD') },
      { heading: t('從哪裡開始累加') },
      { value: 'anchor:none', group: 'anchor', label: t('從載入的第一根 K 棒') },
      { value: 'anchor:day', group: 'anchor', label: t('每天 0 點歸零（UTC，台灣 08:00）') },
    ],
  },
  {
    id: 'cb',
    cat: 'orderflow',
    label: t('Coinbase 溢價'),
    hint: t('Coinbase 副圖：美國現貨有沒有在買。柱子是 Coinbase 美元價比 Binance 現貨高（綠）或低（紅）多少，已扣掉 USDT 對美元的偏差；藍線是 Coinbase 主動買減主動賣的累加（CVD）'),
    toggle: true,
    menu: [
      { value: 'off', label: t('關閉') },
      { value: 'both', label: t('溢價＋Coinbase CVD') },
      { value: 'premium', label: t('只看溢價') },
      { value: 'cvd', label: t('只看 Coinbase CVD') },
    ],
  },
];

export function icon(name) {
  return `<svg viewBox="0 0 14 14" width="14" height="14" fill="none"
    stroke="currentColor" stroke-width="1.5" stroke-linecap="round"
    stroke-linejoin="round">${ICONS[name] || CATEGORY_ICONS[name] || ''}</svg>`;
}

/** The choices of opens, for the replay to offer the same. */
export const OPENS_MENU = TOOLS.find((tool) => tool.id === 'opens').menu;

export class Toolbar {
  /**
   * @param {{active?: string, onSelect: (id: string) => void}} options
   */
  constructor({ active = 'cursor', onSelect }) {
    this.active = active;
    this.onSelect = onSelect;
    /** Tool id -> its rail button, or its row in a group's panel. */
    this.buttons = new Map();
    /** Menu id (a tool's, or a group's panel) -> {root, items, refresh}. */
    this.menus = new Map();
    /** Group id -> its rail button. */
    this.groups = new Map();
    this.openMenuId = null;
    const direct = TOOLS.filter((tool) => !tool.cat).map((tool) => {
      const button = el('button.card__rail-btn', {
        type: 'button',
        title: tool.hint,
        html: icon(tool.id),
        class: tool.id === active ? 'is-active' : '',
        onclick: () => (tool.menu && !tool.contextMenu ? this.toggleMenu(tool.id) : onSelect(tool.id)),
        // Kept from the window's own right-click, which opens the settings panel.
        oncontextmenu: tool.contextMenu
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
              this.toggleMenu(tool.id);
            }
          : null,
      });
      this.buttons.set(tool.id, button);
      if (tool.menu) this.menus.set(tool.id, this.buildMenu(tool));
      return button;
    });
    // Groups and tools share the menu map, so a group's id must not be a tool's.
    const groups = CATEGORIES.map((cat) => {
      if (TOOLS.some((tool) => tool.id === cat.id)) throw new Error(`toolbar group id ${cat.id} is also a tool id`);
      const button = el('button.card__rail-btn.card__rail-group', {
        type: 'button',
        title: cat.hint,
        html: icon(cat.id),
        onclick: () => this.toggleMenu(cat.id),
      });
      this.groups.set(cat.id, button);
      this.menus.set(cat.id, this.buildGroup(cat));
      for (const tool of TOOLS) if (tool.cat === cat.id && tool.menu) this.menus.set(tool.id, this.buildMenu(tool, cat));
      return button;
    });
    this.root = el('div.card__rail', {}, [...direct, el('div.card__rail-sep'), ...groups]);
    for (const menu of this.menus.values()) this.root.append(menu.root);

    // Any press outside an open menu closes it. Capture phase, so a click on
    // the chart dismisses the menu before the chart acts on it.
    this.onOutside = (event) => {
      if (!this.openMenuId) return;
      const menu = this.menus.get(this.openMenuId);
      const button = this.anchorOf(this.openMenuId);
      if (menu.root.contains(event.target) || button.contains(event.target)) return;
      this.closeMenu();
    };
    window.addEventListener('mousedown', this.onOutside, true);
    // Must be set up front: the "keep an armed tool visible" rule keys off
    // `data-tool`, and an *absent* attribute matches :not([data-tool='cursor']),
    // which pinned the whole rail visible before a tool was ever chosen.
    this.root.dataset.tool = active;
  }

  /* ------------------------------------------------------------- menus */

  /**
   * A group's panel: its layers by name, each lit while on. A layer with
   * options opens its menu (in the panel's place); one without toggles where
   * it is, and the panel stays open for the next.
   */
  buildGroup(cat) {
    const listed = TOOLS.filter((tool) => tool.cat === cat.id);
    if (listed.length !== cat.tools.length || listed.some((tool) => !cat.tools.includes(tool.id))) {
      throw new Error(`toolbar group ${cat.id}: its tools list and the tools tagged with it differ`);
    }
    const rows = cat.tools.map((id) => TOOLS.find((tool) => tool.id === id)).map((tool) => {
      const row = el(
        'button.card__rail-group-item',
        {
          type: 'button',
          title: tool.hint,
          // A layer whose menu is on the right button toggles on a click and
          // stays in the panel, like a layer without options.
          onclick: () => (tool.menu && !tool.contextMenu ? this.toggleMenu(tool.id) : this.onSelect(tool.id)),
          oncontextmenu: tool.contextMenu
            ? (event) => {
                event.preventDefault();
                event.stopPropagation();
                this.toggleMenu(tool.id);
              }
            : null,
        },
        el('span.card__rail-group-icon', { html: icon(tool.id) }),
        el('span.card__rail-group-label', { text: tool.label }),
        el('span.card__rail-group-more', {
          text: tool.menu ? (tool.contextMenu ? '⋯' : '›') : '',
          title: tool.contextMenu ? t('選項（或在這一列按右鍵）') : null,
          // The dots open the options too, for whoever does not think of the right button.
          onclick: tool.contextMenu
            ? (event) => {
                event.stopPropagation();
                this.toggleMenu(tool.id);
              }
            : null,
        })
      );
      this.buttons.set(tool.id, row);
      return row;
    });
    const root = el('div.card__rail-menu.card__rail-panel', { hidden: true }, [
      el('div.card__rail-panel-title', { text: cat.label }),
      ...rows,
    ]);
    return { root, items: new Map(), refresh: () => {} };
  }

  /** A tool's options; `cat` is the group it was opened from, for a way back. */
  buildMenu(tool, cat = null) {
    const items = new Map();
    const back = cat
      ? [
          el('button.card__rail-menu-back', {
            type: 'button',
            text: `‹ ${cat.label}`,
            onclick: () => this.toggleMenu(cat.id),
          }),
          el('div.card__rail-panel-title', { text: tool.label }),
        ]
      : [];
    const root = el(
      'div.card__rail-menu',
      { hidden: true },
      back.concat(tool.menu.map((option) => {
        if (option.heading) return el('div.card__rail-menu-heading', { text: option.heading });
        if (option.custom) return option.custom('card__rail-menu-style');
        // Several to switch on and off at once: a row of chips that keeps the
        // menu open, values `${group}:${chip}`.
        if (option.chips) {
          return el(
            'div.card__rail-menu-chips',
            {},
            option.chips.map((chip) => {
              // A plain string is its own label; {value, label, title} names it.
              const key = typeof chip === 'string' ? chip : chip.value;
              const value = `${option.group}:${key}`;
              const item = el('button.card__rail-menu-chip', {
                type: 'button',
                text: typeof chip === 'string' ? chip.replace('-', '\u2212') : chip.label,
                title: typeof chip === 'string' ? null : chip.title,
                onclick: () => this.onSelect(tool.id, value),
              });
              item.dataset.group = option.group;
              items.set(value, item);
              return item;
            })
          );
        }
        const item = el('button.card__rail-menu-item', {
          type: 'button',
          text: typeof option.label === 'function' ? option.label() : option.label,
          title: option.title || null,
          onclick: () => {
            this.closeMenu();
            this.onSelect(tool.id, option.value);
          },
        });
        item.dataset.group = option.group || '';
        items.set(option.value, item);
        return item;
      }))
    );
    const refresh = () => {
      for (const option of tool.menu) {
        if (option.heading || option.custom) continue;
        if (typeof option.label === 'function') items.get(option.value).textContent = option.label();
      }
    };
    return { root, items, refresh };
  }

  toggleMenu(id) {
    if (this.openMenuId === id) {
      this.closeMenu();
      return;
    }
    this.closeMenu();
    const menu = this.menus.get(id);
    const button = this.anchorOf(id);
    menu.refresh();
    menu.root.hidden = false;
    this.openMenuId = id;
    this.root.classList.add('is-menu-open');

    // Level with its button, but clamped inside the chart: on a 220px card the
    // lower rail buttons sit close enough to the bottom that an unclamped menu
    // would be cut off by the card's clip.
    const chart = this.root.parentElement;
    const railTop = this.root.offsetTop;
    // A menu taller than the chart (the opens, on a small card) scrolls
    // rather than running off the bottom, where nothing below could be reached.
    if (chart) menu.root.style.maxHeight = `${Math.max(80, chart.clientHeight - 8)}px`;
    const room = (chart ? chart.clientHeight : 0) - railTop - menu.root.offsetHeight - 4;
    menu.root.style.top = `${Math.max(-railTop + 4, Math.min(button.offsetTop, room))}px`;
  }

  /** The rail button a menu opens from: the tool's own, or its group's. */
  anchorOf(id) {
    if (this.groups.has(id)) return this.groups.get(id);
    const tool = TOOLS.find((x) => x.id === id);
    return tool && tool.cat ? this.groups.get(tool.cat) : this.buttons.get(id);
  }

  /** A group lights up while any of its (shown) layers is on, and hides when all are hidden. */
  refreshGroup(cat) {
    const group = this.groups.get(cat);
    if (!group) return;
    const rows = TOOLS.filter((x) => x.cat === cat).map((x) => this.buttons.get(x.id));
    group.classList.toggle('is-on', rows.some((row) => !row.hidden && row.classList.contains('is-on')));
    group.hidden = rows.every((row) => row.hidden);
  }

  closeMenu() {
    if (!this.openMenuId) return;
    this.menus.get(this.openMenuId).root.hidden = true;
    this.openMenuId = null;
    this.root.classList.remove('is-menu-open');
  }

  /**
   * Tick the current option; light the rail button unless it is 'off'. A
   * named group (a second set of choices in the same menu) ticks on its own
   * and does not light the button.
   */
  setMenuValue(id, value, group = '') {
    const menu = this.menus.get(id);
    if (!menu) return;
    for (const [key, item] of menu.items) {
      if (item.dataset.group === group) item.classList.toggle('is-current', key === value);
    }
    if (!group) this.setToggled(id, value && value !== 'off');
  }

  /** Tick every chip of a group that is in `values` (its chip names, without the group). */
  setMenuChecks(id, group, values) {
    const menu = this.menus.get(id);
    if (!menu) return;
    const on = new Set(values.map((v) => `${group}:${v}`));
    for (const [key, item] of menu.items) {
      if (item.dataset.group === group) item.classList.toggle('is-current', on.has(key));
    }
  }

  /**
   * Fit the rail to the chart's height: as many rows as fit below its top
   * offset with room left for the time axis, then a new column. Re-run on
   * every resize of the card.
   */
  fitTo(container) {
    const ROW = 24; // 22px button + 2px gap
    const CHROME = 8; // rail padding and border
    const RESERVED = 64; // offset from the top, time axis at the bottom
    const apply = () => {
      const room = container.clientHeight - RESERVED - CHROME + 2;
      this.root.style.setProperty('--rail-rows', String(Math.max(3, Math.floor(room / ROW))));
    };
    this.resizeObserver = new ResizeObserver(apply);
    this.resizeObserver.observe(container);
    apply();
  }

  destroy() {
    window.removeEventListener('mousedown', this.onOutside, true);
    if (this.resizeObserver) this.resizeObserver.disconnect();
  }

  /**
   * Toggle-style entries light up independently of the armed drawing tool, so
   * a display layer can be on while the cursor is still the active tool.
   */
  setToggled(id, on) {
    const button = this.buttons.get(id);
    if (button) button.classList.toggle('is-on', !!on);
    const tool = TOOLS.find((x) => x.id === id);
    if (tool && tool.cat) this.refreshGroup(tool.cat);
  }

  /** Take a button off the rail, e.g. OI on a spot card. */
  setHidden(id, hidden) {
    const button = this.buttons.get(id);
    if (button) button.hidden = !!hidden;
    const tool = TOOLS.find((x) => x.id === id);
    if (tool && tool.cat) this.refreshGroup(tool.cat);
  }

  setActive(id) {
    this.active = id;
    for (const [key, button] of this.buttons) {
      const tool = TOOLS.find((t) => t.id === key);
      if (tool && tool.toggle) continue;
      button.classList.toggle('is-active', key === id);
    }
    // Lets the card style itself while a tool is armed (cursor, and keeping the
    // rail's active icon visible after the rest have faded out).
    this.root.dataset.tool = id;
  }
}
