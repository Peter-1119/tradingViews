/**
 * The replay window: the setup page, and the player around one or two charts.
 *
 * tape.js holds the data and the cursor, question.js picks the stretch,
 * clock.js words the time and panel.js draws; desk.js has the trading rules and
 * the open trade, record.js the results, ticket.js and report.js show them;
 * drawings.js has the lines and boxes, drawing-layer.js the mouse on them;
 * history.js has what Ctrl+Z takes back; journal.js what is kept of each question.
 */

import { el } from '../util.js';
import { t } from '../i18n.js';
import { Tape, disguiseOf, scaled, joined, STEP } from './tape.js';
import { pick, encode, decode, daysBetween, LOOKBACK, AHEAD } from './question.js';
import { hiddenDates, realDate, marketsOpen, newYorkTime, sessionAt } from './clock.js';
import { Panel, INTERVALS } from './panel.js';
import { Setup } from './setup.js';
import { Desk } from './desk.js';
import { Record } from './record.js';
import { Ticket, inR, money } from './ticket.js';
import { Report, capitalRow } from './report.js';
import { OpensMenu, HtfMenu, NestedMenu } from './opens-menu.js';
import { OPEN_DEFAULT } from '../sessions.js';
import { Drawings } from './drawings.js';
import { History } from './history.js';
import { Journal } from './journal.js';
import { icon } from '../ui/toolbar.js';
import { installInWindowPopups } from '../ui/in-window-popups.js';
installInWindowPopups();

const DAY = 86400;
/** Older history fetched at a time, as the charts are scrolled back to it. */
const OLDER = 360 * DAY;
/** Candles a second while playing. */
const SPEEDS = [0.5, 1, 2, 4, 8];
const DEFAULTS = {
  symbols: ['BTCUSDT', 'ETHUSDT'],
  start: 'any',
  /** Days questions may start on, 'YYYY-MM-DD'; '' for no limit. */
  from: '',
  to: '',
  hidePrice: true,
  showDate: true,
  intervals: ['5m', '1h'],
  two: true,
  speed: 1,
  /** Value of a position, in U; or its size in coins, with `unit` 'coin'. */
  amount: 1000,
  qty: 0.1,
  unit: 'U',
  /** Market or limit, as last chosen. */
  orderType: 'market',
  /** Parts to leave in, the share of each but the last in %, and the stop to break-even after TP1. */
  takes: { count: 1, shares: { 2: [50], 3: [40, 30] }, even: false },
  ticket: true,
  layers: { volume: true, rsi: false, macd: false, boll: false, opens: true, levels: true, openAnchor: 'utc', openSet: [...OPEN_DEFAULT], htf: false, htfInterval: '4h', nested: false, nestedMode: 'full' },
};
const LAYERS = [
  ['volume', t('成交量')],
  ['rsi', 'RSI'],
  ['macd', 'MACD'],
  ['boll', t('布林')],
  ['opens', t('開盤線'), t('亞洲、倫敦、美股的開盤時間')],
  ['levels', t('開盤價'), t('日開、週開、月開的價位；按右鍵或 ▾ 選要畫哪幾條')],
  ['nested', t('逐級開盤線'), t('每個 1H 開盤畫到它所在的 4H 收盤，4H 開盤畫到日 K 收盤，日開畫到週 K 收盤；按右鍵或 ▾ 選線條畫到哪裡')],
  ['htf', t('大週期疊圖'), t('把大週期 K 棒疊在小週期圖上，還沒收的那根會跟著長；按右鍵或 ▾ 選 1H、4H、1D')],
];
/** Tool, its key, its name. */
const TOOLS = [
  ['cursor', 'Esc', t('游標')],
  ['level', 'H', t('水平線')],
  ['trend', 'T', t('趨勢線')],
  ['rect', 'R', t('矩形')],
  ['fib', 'F', t('斐波那契')],
];

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem('replay')) || {};
    return { ...DEFAULTS, ...saved, layers: { ...DEFAULTS.layers, ...saved.layers }, takes: { ...structuredClone(DEFAULTS.takes), ...saved.takes } };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

class Replay {
  constructor(root, prefs) {
    this.prefs = prefs;
    this.settings = loadSettings();
    /** {symbol, start, code, raw, scale, oldest, revealed, seen, trades}; `scale`: the disguise, or null; `seen`: played before. */
    this.question = null;
    this.tape = null;
    this.timer = null;
    /** The panel the keys act on. */
    this.active = 0;

    this.record = new Record(localStorage);
    this.desk = null;
    this.history = new History();
    /** What is kept of the question being played (journal.js). */
    this.journal = null;
    /** An order line is being dragged: a step to undo is kept for it already. */
    this.dragging = false;
    /** The field with something typed in it and not yet entered. */
    this.typing = null;
    this.ticket = new Ticket({
      settings: this.settings,
      onChange: () => this.refresh(),
      onSetting: () => {
        this.save();
        this.refresh();
      },
      onPlace: () => this.place(),
      onKeep: () => this.keepOrder(),
      onCancel: () => {
        this.keepOrder();
        this.desk.cancel();
        this.refresh();
      },
      onClose: (fraction) => this.closeTrade(fraction),
      onAmend: (patch) => this.amend(patch),
    });
    this.report = new Report({
      record: this.record,
      onReplay: (code) => {
        this.report.close();
        this.start(code);
      },
      onReset: (capital) => this.resetRecord(capital),
      journal: {
        count: () => window.stockcard.replay.journalCount(),
        open: () => window.stockcard.replay.openJournalFolder(),
      },
    });

    this.setup = new Setup({
      settings: this.settings,
      onChange: () => this.save(),
      onStart: (code, options) => this.start(code, options),
      onReport: () => this.report.show(),
      capital: () => capitalRow(this.record, (capital) => this.resetRecord(capital)),
    });
    this.titleEl = el('span.rp-title');
    this.clockEl = el('span.rp-clock');
    this.playedEl = el('span.rp-dim');
    const button = (text, title, onclick, cls = '') => el(`button.rp-btn${cls}`, { type: 'button', text, title, onclick });
    this.playBtn = button('▶', t('播放／暫停（空白鍵）'), () => this.toggle(), '.rp-btn--primary');
    this.revealBtn = button(t('揭曉'), t('顯示幣種、日期和真實價格'), () => this.reveal());
    this.dateBtn = button(t('日期'), t('顯示真實日期；關掉就只算第幾天'), () => this.setDated(!this.settings.showDate));
    this.twoBtn = button(t('雙圖'), t('同時看兩個週期'), () => this.setTwo(!this.settings.two));
    this.ticketBtn = button(t('下單'), t('顯示或收起下單欄'), () => {
      this.settings.ticket = !this.settings.ticket;
      this.save();
      this.refresh();
    });
    this.speedEl = el('select.rp-input', { title: t('播放速度') }, SPEEDS.map((s) => el('option', { value: s, text: t('每秒 {n} 根', { n: s }) })));
    this.speedEl.value = this.settings.speed;
    this.speedEl.addEventListener('change', () => {
      this.settings.speed = Number(this.speedEl.value);
      this.save();
      this.speedEl.blur();
      if (this.timer) this.play();
    });
    this.layerBtns = LAYERS.map(([id, text, title = '']) => {
      const b = button(text, title, () => {
        const { layers } = this.settings;
        layers[id] = !layers[id];
        // Back on with nothing picked: the usual ones rather than nothing.
        if (id === 'levels' && !layers.openSet.length) layers.openSet = [...OPEN_DEFAULT];
        this.save();
        this.applyLayers();
      });
      b.dataset.id = id;
      return b;
    });
    this.opensMenu = new OpensMenu({
      layers: this.settings.layers,
      now: () => this.tape.now * 1000,
      onChange: () => {
        this.save();
        this.applyLayers();
      },
    });
    this.htfMenu = new HtfMenu({
      layers: this.settings.layers,
      onChange: () => {
        this.save();
        this.applyLayers();
      },
    });
    this.nestedMenu = new NestedMenu({
      layers: this.settings.layers,
      onChange: () => {
        this.save();
        this.applyLayers();
      },
    });
    /** Layer button -> its menu, shown beside it and opened by a right-click too. */
    const menus = { levels: this.opensMenu, htf: this.htfMenu, nested: this.nestedMenu };
    for (const b of this.layerBtns) {
      const menu = menus[b.dataset.id];
      if (!menu) continue;
      b.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        menu.toggle();
      });
    }
    const layerRow = this.layerBtns.flatMap((b) => (menus[b.dataset.id] ? [b, menus[b.dataset.id].root] : [b]));
    this.drawings = new Drawings(() => this.drawDrawings(), this.history);
    this.toolBtns = TOOLS.map(([id, key, name]) =>
      el('button.rp-tool', { type: 'button', title: `${name} (${key})`, html: icon(id), dataset: { id }, onclick: () => this.drawings.setTool(id) })
    );
    this.undoBtn = el('button.rp-tool', { type: 'button', title: t('復原 (Ctrl+Z)'), text: '↶', onclick: () => this.undo() });
    this.clearBtn = el('button.rp-tool', { type: 'button', title: t('刪除全部繪圖（可以復原）'), text: '✕', onclick: () => this.drawings.clear() });
    this.charts = el('div.rp-charts');
    this.player = el(
      'div.rp-player',
      {},
      el('header.rp-head', {}, this.titleEl, this.clockEl, el('span.rp-gap'), this.dateBtn, layerRow, this.twoBtn, this.ticketBtn),
      el('div.rp-main', {}, el('div.rp-tools', {}, this.toolBtns, el('hr'), this.undoBtn, this.clearBtn), this.charts, this.ticket.root),
      el(
        'footer.rp-foot',
        {},
        button('⏮', t('回到這一題的開頭'), () => this.restart()),
        button('◀', t('退一根（←）'), () => this.move(-1)),
        this.playBtn,
        button('▶|', t('走一根（→）；Shift+→ 走一根 5 分'), () => this.move(1)),
        this.speedEl,
        this.playedEl,
        el('span.rp-gap'),
        button(t('成績'), t('練習成績和交易紀錄'), () => {
          this.pause();
          this.report.show();
        }),
        this.revealBtn,
        button(t('下一題'), t('同樣的條件再抽一題（N）'), () => this.start('')),
        button(t('設定'), t('回到選題頁'), () => this.showSetup())
      )
    );
    root.append(this.setup.root, this.player, this.report.root);
    this.panels = [];
    window.addEventListener('keydown', (e) => this.onKey(e));
    // So that Space plays rather than pressing the last button again.
    root.addEventListener('click', (e) => {
      const pressed = e.target.closest('button');
      if (pressed) pressed.blur();
    });
    // The keys belong to the charts again once a choice is made or a chart is
    // pressed; drawing stops the press from taking the focus by itself.
    this.player.addEventListener('change', (e) => {
      if (e.target.matches('select, [type=checkbox]')) e.target.blur();
    });
    this.charts.addEventListener('mousedown', (e) => e.target.tagName !== 'SELECT' && document.activeElement.blur(), true);
    this.player.addEventListener('input', (e) => (this.typing = e.target));
    this.player.addEventListener('focusout', () => (this.typing = null));
    // Closing the window is no way out of a losing trade: it is settled where it stands.
    window.addEventListener('pagehide', () => {
      if (this.desk) this.settle(this.desk.close(this.tape.price, this.tape.now));
      this.saveJournal();
    });
    this.showSetup();
  }

  save() {
    localStorage.setItem('replay', JSON.stringify(this.settings));
  }

  async showSetup() {
    if (this.busy()) return;
    this.pause();
    this.saveJournal();
    this.player.hidden = true;
    this.setup.root.hidden = false;
    this.setup.say('');
    await this.setup.refresh();
  }

  /* --------------------------------------------------------- a question */

  /** Start the question `code` names, or a random one for ''. `chosen`: its moment was picked by hand, so it is practice. */
  async start(code, { chosen = false } = {}) {
    if (this.busy()) return false;
    this.pause();
    this.saveJournal();
    const symbols = this.setup.sources.map((s) => s.symbol);
    const { start, from: first, to: last } = this.settings;
    const sources = this.setup.chosen();
    const question = code ? decode(code, symbols) : pick(sources, { start, ...daysBetween(first, last) });
    const fail = async (text) => {
      await this.showSetup();
      this.setup.say(text);
    };
    if (!question) return fail(code ? t('沒有這個題號') : sources.length ? t('這段日期裡沒有可以抽的題目，換長一點或晚一點的區間') : t('先下載至少一個幣種的歷史'));
    const source = this.setup.sources.find((s) => s.symbol === question.symbol);
    if (!source.range || question.start <= source.range.from || question.start >= source.range.to) {
      return fail(t('這個題號需要的歷史還沒有下載'));
    }
    // From a UTC midnight, so the oldest candle of every interval is whole.
    const from = Math.floor((question.start - LOOKBACK) / DAY) * DAY;
    const to = Math.min(source.range.to, question.start + AHEAD);
    const raw = await window.stockcard.replay.bars(question.symbol, Math.max(from, source.range.from), to);
    if (!raw.length) return fail(t('讀不到這一題的資料'));
    const name = encode(question, symbols);
    const scale = this.settings.hidePrice ? disguiseOf(raw, question.start) : null;
    this.question = { ...question, code: name, raw, scale, oldest: source.range.from, revealed: false, seen: this.record.play(name) || chosen, chosen, trades: [] };
    this.desk = new Desk(this.record.equity);
    this.ticket.load(this.desk);
    this.tape = new Tape(scale ? scaled(raw, scale) : raw, question.start);
    this.journal = new Journal({ code: name, symbol: question.symbol, start: question.start });
    this.history.clear();
    this.drawings = new Drawings(() => this.drawDrawings(), this.history);
    this.setup.root.hidden = true;
    this.player.hidden = false;
    this.buildPanels();
    this.refresh();
    return true;
  }

  /** More history in front of what the tape holds. False when there is none. */
  older() {
    this.fetching ||= this.fetchOlder().finally(() => (this.fetching = null));
    return this.fetching;
  }

  async fetchOlder() {
    const { question: q, tape } = this;
    const end = tape.oldest;
    const from = Math.max(q.oldest, Math.floor((end - OLDER) / DAY) * DAY);
    if (from >= end - STEP) return false;
    const raw = await window.stockcard.replay.bars(q.symbol, from, end - STEP);
    // Another question may have come up; or the answer, with a new tape.
    if (this.question !== q || !raw.length) return false;
    q.raw = joined(raw, q.raw);
    const moved = this.tape.prepend(q.scale && !q.revealed ? scaled(raw, q.scale) : raw);
    for (const p of this.panels) p.drawn += moved;
    return true;
  }

  reveal() {
    const q = this.question;
    if (!q || q.revealed || this.busy()) return;
    this.pause();
    // What is left on the desk is in the disguised prices.
    this.desk.forget();
    this.ticket.draft = null;
    q.revealed = true;
    const shown = this.tape.price;
    this.tape = new Tape(q.raw, q.start, this.tape.cursor);
    this.drawings.scale(this.tape.price / shown);
    this.observe();
    this.buildPanels();
    this.refresh();
  }

  /* ------------------------------------------------------------ journal */

  /** What takes a price as shown to the real one. */
  get realFactor() {
    const q = this.question;
    return q.revealed || !q.scale ? 1 : 1 / q.scale.price;
  }

  observe() {
    if (this.journal) this.journal.observe(this.drawings.list, this.tape.now, this.realFactor);
  }

  /** Keep what was done on the question, once, as it is left. */
  saveJournal() {
    const { journal, question: q, tape } = this;
    if (!journal) return;
    this.observe();
    this.journal = null;
    const entry = journal.entry({
      raw: q.raw,
      end: tape.reached,
      seconds: INTERVALS,
      extra: {
        revealed: q.revealed,
        seen: q.seen,
        chosen: q.chosen,
        peeked: tape.peeked,
        disguised: !!q.scale,
        dated: this.settings.showDate,
        intervals: this.settings.intervals.slice(0, this.settings.two ? 2 : 1),
        layers: this.settings.layers,
      },
    });
    if (entry) window.stockcard.replay.saveJournal(entry).catch(() => {});
  }

  /* ------------------------------------------------------------ trading */

  /** A new practice account of `capital`. */
  resetRecord(capital) {
    this.record.reset(capital);
    if (this.desk) {
      this.desk.equity = capital;
      this.refresh();
    }
    this.setup.refresh();
  }

  /** True, and says so, while a trade is open: it has to be finished first. */
  busy() {
    if (!this.desk || !this.desk.position) return false;
    this.pause();
    this.settings.ticket = true;
    this.refresh();
    this.ticket.say(t('還有部位，先平倉'));
    return true;
  }

  /** The order can come back to how it is now, until a candle goes by. */
  keepOrder() {
    this.history.push(this.orderNow(), true);
  }

  orderNow() {
    const desk = this.desk.mark();
    const plan = this.ticket.mark();
    return () => {
      desk();
      plan();
      this.save();
    };
  }

  /** One step back, on the drawings or the order; a line half drawn goes first. */
  undo() {
    if (this.drawings.draft) this.drawings.setDraft(null);
    else if (this.history.undo()) this.ticket.say('');
    this.refresh();
  }

  place() {
    const { tape } = this;
    const back = this.orderNow();
    const practice = this.question.seen || tape.peeked;
    const error = this.desk.place({ ...this.ticket.planned, practice, session: sessionAt(tape.now) }, tape.price, tape.now);
    if (!error) {
      this.history.push(back, true);
      tape.hold();
      this.ticket.draft = null;
    }
    this.refresh();
    this.ticket.say(error);
  }

  amend(patch) {
    const back = this.orderNow();
    const error = this.desk.amend(patch, this.tape.price);
    if (!error) this.history.push(back, true);
    this.refresh();
    this.ticket.say(error);
  }

  closeTrade(fraction) {
    this.pause();
    this.keepOrder();
    this.settle(this.desk.close(this.tape.price, this.tape.now, { fraction }));
    this.refresh();
  }

  /** Keep a finished trade. */
  settle(trade) {
    if (!trade) return;
    this.history.dropOrders();
    trade.code = this.question.code;
    if (this.journal) this.journal.trade(trade, this.realFactor);
    this.question.trades.push(trade);
    if (!trade.practice) this.record.add(trade);
    this.ticket.say(t('出場：{r}（{u} U）', { r: inR(trade.r), u: money(trade.net) }));
  }

  /** One 5m bar for the desk. True when something happened that wants a look. */
  onBar(bar) {
    const waiting = !this.desk.flat;
    const { filled, hit, trade, settled } = this.desk.onBar(bar);
    // With anything on the desk, time only runs forward.
    if (waiting) {
      this.tape.hold();
      this.history.dropOrders();
    }
    if (settled.length) this.record.save();
    if (filled) this.ticket.say(t('限價單成交了'));
    if (hit) this.ticket.say(t('到 TP{n}，出場一部分', { n: this.desk.position.hits }));
    this.settle(trade);
    return filled || hit || !!trade;
  }

  onDrag(id, price, done) {
    // A draft follows the mouse; a live stop or target moves once, where it is dropped.
    if (done || this.desk.flat) this.ticket.set(id, price, !this.dragging);
    else this.drawOrders({ id, price });
    this.dragging = !done;
  }

  drawOrders(moved = null) {
    const { question: q, tape } = this;
    const lines = q.revealed ? [] : this.ticket.lines(tape.price);
    const shown = moved ? lines.map((x) => (x.id === moved.id ? { ...x, price: moved.price } : x)) : lines;
    for (const p of this.panels) {
      p.orders.set(shown);
      p.orders.mark(q.trades, this.desk.position, p.seconds, tape.now);
    }
  }

  drawDrawings() {
    this.observe();
    for (const p of this.panels) if (p.chart) p.drawing.render();
    this.markTools();
  }

  markTools() {
    for (const b of this.toolBtns) b.classList.toggle('is-active', b.dataset.id === this.drawings.tool);
    this.undoBtn.disabled = !this.history.steps.length && !this.drawings.draft;
    this.clearBtn.disabled = !this.drawings.list.length;
  }

  /* ------------------------------------------------------------- charts */

  buildPanels() {
    for (const p of this.panels) p.destroy();
    const count = this.settings.two ? 2 : 1;
    this.panels = Array.from({ length: count }, (_, i) => {
      const panel = new Panel({
        interval: this.settings.intervals[i],
        upDownColor: this.prefs.upDownColor,
        timezone: this.prefs.timezone,
        onInterval: (interval) => {
          this.settings.intervals[i] = interval;
          this.focus(i);
          this.save();
          this.drawOrders();
        },
        onFocus: () => this.focus(i),
        onDrag: (id, price, done) => this.onDrag(id, price, done),
        onOlder: () => this.older(),
      });
      this.charts.append(panel.root);
      return panel;
    });
    this.focus(Math.min(this.active, count - 1));
    // Loaded once on the page: a chart measures its box when it is made.
    for (const p of this.panels) p.load(this.tape, this.formatters(), this.settings.layers, this.drawings);
    this.twoBtn.classList.toggle('is-active', this.settings.two);
    this.dateBtn.classList.toggle('is-active', this.dated);
    this.dateBtn.disabled = this.question.revealed;
    this.markLayers();
    this.markTools();
  }

  /** Is the date to be seen: by choice, or with the answer? */
  get dated() {
    return this.question.revealed || this.settings.showDate;
  }

  /** Null for the chart's own dates, or the days counted from the start. */
  formatters() {
    return this.dated ? null : hiddenDates(this.question.start, this.prefs.timezone);
  }

  focus(index) {
    this.active = index;
    this.panels.forEach((p, i) => p.root.classList.toggle('is-focused', i === index && this.panels.length > 1));
  }

  setTwo(two) {
    this.settings.two = two;
    this.save();
    this.buildPanels();
    this.refresh();
  }

  setDated(dated) {
    this.settings.showDate = dated;
    this.save();
    this.buildPanels();
    this.refresh();
  }

  applyLayers() {
    for (const p of this.panels) p.setLayers(this.settings.layers);
    this.markLayers();
  }

  markLayers() {
    for (const b of this.layerBtns) b.classList.toggle('is-active', this.settings.layers[b.dataset.id]);
  }

  /* ------------------------------------------------------------ playing */

  /** One candle of the focused chart's interval, or of `sec`. */
  move(direction, sec = this.panels[this.active].seconds) {
    if (!this.tape) return;
    this.ticket.say('');
    if (direction > 0) {
      let event = false;
      this.tape.step(sec, (bar) => (event = this.onBar(bar)));
      if (event) this.pause();
      if (this.tape.ended) {
        this.settle(this.desk.end(this.tape.price, this.tape.now));
        this.record.save();
      }
    } else {
      this.pause();
      this.tape.back(sec);
    }
    for (const p of this.panels) p.sync();
    if (this.tape.ended) this.pause();
    this.refresh();
  }

  restart() {
    if (!this.tape) return;
    this.pause();
    this.tape.restart();
    for (const p of this.panels) p.sync();
    this.refresh();
  }

  play() {
    this.pause();
    if (this.tape.ended) return;
    this.timer = setInterval(() => this.move(1), 1000 / this.settings.speed);
    this.playBtn.textContent = '❚❚';
  }

  pause() {
    clearInterval(this.timer);
    this.timer = null;
    this.playBtn.textContent = '▶';
  }

  toggle() {
    if (this.timer) this.pause();
    else if (this.tape) this.play();
  }

  refresh() {
    const { question: q, tape } = this;
    this.titleEl.textContent = q.revealed ? q.symbol : t('題號 {code}', { code: q.code });
    const open = marketsOpen(tape.now);
    const parts = [
      this.dated ? realDate(tape.now, this.prefs.timezone) : hiddenDates(q.start, this.prefs.timezone).crosshair(tape.now),
      t('紐約 {time}', { time: newYorkTime(tape.now) }),
      open.length ? t('{markets}盤中', { markets: open.join(' + ') }) : t('主要股市休市'),
    ];
    this.clockEl.textContent = parts.join(' · ');
    const hours = (tape.played * STEP) / 3600;
    this.playedEl.textContent = tape.ended ? t('這一題播完了') : t('已走 {hours} 小時', { hours: hours.toFixed(1) });
    this.revealBtn.disabled = q.revealed;
    this.ticketBtn.classList.toggle('is-active', this.settings.ticket);
    this.ticket.root.hidden = !this.settings.ticket;
    let note = '';
    if (q.revealed) note = t('已經揭曉，不能再下單');
    else if (q.chosen) note = t('自己選的時間，不列入成績');
    else if (q.seen) note = t('這一題看過了，不列入成績');
    else if (tape.peeked) note = t('後面的 K 棒已經看過，現在下的單不列入成績');
    this.ticket.render({ last: tape.price, off: q.revealed || tape.ended, note });
    this.drawOrders();
    this.markTools();
  }

  onKey(e) {
    if (this.report.open) {
      if (e.code === 'Escape') this.report.close();
      return;
    }
    if (this.player.hidden) return;
    // In a half-typed field it is the field's own.
    if (e.ctrlKey && !e.shiftKey && e.code === 'KeyZ' && !this.typing) {
      e.preventDefault();
      // A field with the focus would not show what it goes back to.
      document.activeElement.blur();
      this.undo();
      return;
    }
    if (/^(INPUT|SELECT)$/.test(e.target.tagName)) return;
    if (e.ctrlKey || e.metaKey) return;
    const tool = { KeyH: 'level', KeyT: 'trend', KeyR: 'rect', KeyF: 'fib' }[e.code];
    const ids = Object.keys(INTERVALS);
    const digit = /^Digit([1-9])$/.exec(e.code);
    if (e.code === 'Space') this.toggle();
    else if (e.code === 'ArrowRight') this.move(1, e.shiftKey ? STEP : undefined);
    else if (e.code === 'ArrowLeft') this.move(-1, e.shiftKey ? STEP : undefined);
    else if (e.altKey && e.code === 'KeyR') this.panels.forEach((p) => p.resetView());
    else if (!e.altKey && tool) {
      if (!e.repeat) this.drawings.setTool(tool);
    } else if (e.code === 'Escape') {
      if (this.drawings.tool !== 'cursor') this.drawings.setTool('cursor');
      for (const p of this.panels) p.drawing.clearMeasure();
    } else if (!e.altKey && e.code === 'KeyN' && !e.repeat) this.start('');
    else if (!e.altKey && digit && ids[digit[1] - 1]) this.panels[this.active].setInterval(ids[digit[1] - 1]);
    else return;
    e.preventDefault();
  }
}

document.title = t('K 棒復盤');
const prefs = (await window.stockcard.getPrefs()) || {};
const app = new Replay(document.getElementById('root'), prefs);
export { app };
