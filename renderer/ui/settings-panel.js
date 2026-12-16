/**
 * Per-card settings panel (spec 4.3): market, symbol, interval, chart type,
 * opacity, volume sub-pane, always-on-top.
 *
 * Every control reports through `onPatch`, which the card turns into a store
 * write — the panel holds no state of its own beyond the DOM.
 */

import { el, clamp, INTERVAL_LABELS, CHART_TYPE_LABELS, MARKET_LABELS } from '../util.js';
import { SymbolSearch } from './symbol-search.js';
import { ShortcutInput } from './shortcut-input.js';
import { TradeSettings } from './trade-settings.js';
import { t } from '../i18n.js';

const UP_DOWN_LABELS = { greenUp: t('綠漲紅跌'), redUp: t('紅漲綠跌') };
/** Not translated: each language is named in itself. */
const LANGUAGE_LABELS = { 'zh-TW': '中文', en: 'English' }; // i18n-ignore
/**
 * 'auto' follows the machine, which is the friendly default. 'UTC' is there
 * because that is the exchange's own clock -- Binance daily candles open at
 * 00:00 UTC -- so it is the one zone where the bar boundaries line up.
 */
const TIMEZONE_VALUES = ['auto', 'Asia/Taipei', 'UTC'];
const TIMEZONE_LABELS = { auto: t('本機'), 'Asia/Taipei': t('台北'), UTC: 'UTC' };
const CLOCK_LABELS = { always: t('一直顯示'), hover: t('滑鼠移上才顯示'), off: t('關閉') };

function segmented(values, labels, current, onSelect) {
  const buttons = new Map();
  const root = el(
    'div.sc-seg',
    {},
    values.map((value) => {
      const button = el('button.sc-seg__btn', {
        type: 'button',
        text: labels[value] || value,
        class: value === current ? 'is-active' : '',
        onclick: () => onSelect(value),
      });
      buttons.set(value, button);
      return button;
    })
  );

  return {
    root,
    setValue(value) {
      for (const [key, button] of buttons) button.classList.toggle('is-active', key === value);
    },
  };
}

function slider({ min, max, step, value, format, onInput }) {
  const readout = el('span.sc-slider__value', { text: format(value) });
  const input = el('input.sc-slider__input', {
    type: 'range',
    min: String(min),
    max: String(max),
    step: String(step),
    value: String(value),
    oninput: () => {
      const next = Number(input.value);
      readout.textContent = format(next);
      onInput(next);
    },
  });
  return {
    root: el('div.sc-slider', {}, input, readout),
    setValue(next) {
      input.value = String(next);
      readout.textContent = format(next);
    },
  };
}

function toggle({ label, checked, onChange }) {
  const input = el('input', {
    type: 'checkbox',
    checked: checked ? true : null,
    onchange: () => onChange(input.checked),
  });
  const root = el('label.sc-toggle', {}, input, el('span.sc-toggle__track'), el('span', { text: label }));
  return {
    root,
    setValue(next) {
      input.checked = !!next;
    },
  };
}

/**
 * Which levels alert, per window: a grid of on/off chips. Low side first,
 * then high, the way the levels read on a price axis turned sideways.
 */
function alertGrid(levels, onChange) {
  const WINDOW_NAMES = ['4H', '24H', '72H'];
  const LEVELS = [5, 10, 20, 80, 90, 95];
  let current = levels;
  const chips = new Map();
  const root = el(
    'div.sc-alert-grid',
    {},
    WINDOW_NAMES.map((name) =>
      el(
        'div.sc-alert-grid__row',
        {},
        el('span.sc-alert-grid__label', { text: name }),
        LEVELS.map((level) => {
          const chip = el('button.sc-seg__btn.sc-alert-grid__chip', {
            type: 'button',
            text: `${level}`,
            title: t('{name} 碰到 {level}% 時提醒', { name, level }),
            onclick: () => {
              const list = current[name] || [];
              const next = list.includes(level) ? list.filter((l) => l !== level) : [...list, level];
              onChange({ ...current, [name]: next });
            },
          });
          chips.set(`${name}:${level}`, chip);
          return chip;
        })
      )
    )
  );
  const setValue = (next) => {
    current = next;
    for (const [key, chip] of chips) {
      const [name, level] = key.split(':');
      chip.classList.toggle('is-active', (next[name] || []).includes(Number(level)));
    }
  };
  setValue(levels);
  return { root, setValue };
}

function row(label, control) {
  return el('div.sc-row', {}, el('div.sc-row__label', { text: label }), el('div.sc-row__control', {}, control));
}

export class SettingsPanel {
  /**
   * @param {{
   *   card: object, provider: object, intervals: string[], chartTypes: string[],
   *   showWindowOpacity: boolean, onPatch: Function, onMarket: Function, onClose: Function
   * }} options
   *
   * `provider` only has to answer searchSymbols(); the card hands in one that
   * follows its current market, so search lists what the card can show.
   * A market change goes through `onMarket` rather than `onPatch`, because the
   * symbol may have to change with it (PEPEUSDT <-> 1000PEPEUSDT).
   */
  constructor({
    card,
    provider,
    prefs,
    intervals,
    chartTypes,
    showWindowOpacity,
    onPatch,
    onMarket,
    onPrefs,
    onShortcut,
    onClose,
  }) {
    this.card = card;
    this.onPatch = onPatch;

    this.symbolSearch = new SymbolSearch({
      provider,
      current: card.symbol,
      onPick: (symbol) => onPatch({ symbol }),
    });

    this.marketSeg = segmented(Object.keys(MARKET_LABELS), MARKET_LABELS, card.market, (market) =>
      onMarket(market)
    );

    this.anchorSeg = segmented(
      ['utc', 'ny', 'nyse', 'london', 'lse'],
      { utc: 'UTC', ny: t('紐約 0點'), nyse: t('美股開盤'), london: t('倫敦 0點'), lse: t('英股開盤') },
      card.levelAnchor,
      (levelAnchor) => onPatch({ levelAnchor })
    );
    // Which periods the highs and lows are drawn for; several may be on. The
    // opens are picked one by one from the rail (right-click 開盤價).
    this.periodChips = new Map();
    this.periodRow = el(
      'div.sc-seg',
      {},
      [['D', t('日')], ['W', t('週')], ['M', t('月')]].map(([period, text]) => {
        const chip = el('button.sc-seg__btn', {
          type: 'button',
          text,
          onclick: () => {
            const list = this.card.levelPeriods || [];
            const next = list.includes(period) ? list.filter((p) => p !== period) : [...list, period];
            onPatch({ levelPeriods: next });
          },
        });
        this.periodChips.set(period, chip);
        return chip;
      })
    );
    this.syncPeriods(card.levelPeriods);

    this.intervalSeg = segmented(intervals, INTERVAL_LABELS, card.interval, (interval) =>
      onPatch({ interval })
    );

    this.typeSeg = segmented(chartTypes, CHART_TYPE_LABELS, card.chartType, (chartType) =>
      onPatch({ chartType })
    );

    this.cardOpacity = slider({
      min: 10,
      max: 100,
      step: 5,
      value: Math.round(card.cardOpacity * 100),
      format: (v) => `${v}%`,
      onInput: (v) => onPatch({ cardOpacity: clamp(v / 100, 0.1, 1) }),
    });

    this.windowOpacity = slider({
      min: 20,
      max: 100,
      step: 5,
      value: Math.round(card.windowOpacity * 100),
      format: (v) => `${v}%`,
      onInput: (v) => onPatch({ windowOpacity: clamp(v / 100, 0.2, 1) }),
    });

    this.volumeToggle = toggle({
      label: t('顯示成交量副圖'),
      checked: card.showVolume,
      onChange: (showVolume) => onPatch({ showVolume }),
    });

    this.oiToggle = toggle({
      label: t('顯示未平倉量 (OI) 副圖 · 永續'),
      checked: card.showOI,
      onChange: (showOI) => onPatch({ showOI }),
    });

    this.onTopToggle = toggle({
      label: t('視窗置頂'),
      checked: card.alwaysOnTop,
      onChange: (alwaysOnTop) => onPatch({ alwaysOnTop }),
    });

    /* ---- global settings: shared by every card, edited from any of them ---- */

    this.upDownSeg = segmented(['greenUp', 'redUp'], UP_DOWN_LABELS, prefs.upDownColor, (value) =>
      onPrefs({ upDownColor: value })
    );

    // Each language names itself, so whoever cannot read the current one can
    // still find their own. Switching reloads the windows.
    this.languageSeg = segmented(['zh-TW', 'en'], LANGUAGE_LABELS, prefs.language || 'zh-TW', (value) =>
      onPrefs({ language: value })
    );

    this.timezoneSeg = segmented(TIMEZONE_VALUES, TIMEZONE_LABELS, prefs.timezone, (value) =>
      onPrefs({ timezone: value })
    );

    this.clockSeg = segmented(['always', 'hover', 'off'], CLOCK_LABELS, prefs.clock || 'always', (value) =>
      onPrefs({ clock: value })
    );

    this.startupToggle = toggle({
      label: t('開機自動啟動'),
      checked: prefs.launchAtStartup,
      onChange: (launchAtStartup) => onPrefs({ launchAtStartup }),
    });

    this.showAccel = new ShortcutInput({
      value: prefs.shortcuts.toggleShow,
      onChange: (accel) => onShortcut('toggleShow', accel),
    });

    this.alertLevels = alertGrid(prefs.alerts.levels, (levels) => onPrefs({ alerts: { levels } }));
    this.alertToast = toggle({
      label: t('Windows 通知（玩遊戲時會被專注輔助收進通知中心）'),
      checked: prefs.alerts.toast,
      onChange: (toast) => onPrefs({ alerts: { toast } }),
    });
    this.alertFlash = toggle({
      label: t('工作列閃爍（點一下卡片停止）'),
      checked: prefs.alerts.flash,
      onChange: (flash) => onPrefs({ alerts: { flash } }),
    });

    this.clickThroughAccel = new ShortcutInput({
      value: prefs.shortcuts.toggleClickThrough,
      onChange: (accel) => onShortcut('toggleClickThrough', accel),
    });

    this.trade = new TradeSettings();

    this.root = el(
      'div.sc-panel',
      { hidden: true },
      el(
        'div.sc-panel__head',
        {},
        el('span.sc-panel__title', { text: t('卡片設定') }),
        el('button.sc-icon-btn', {
          type: 'button',
          title: t('關閉設定'),
          text: '✕',
          onclick: () => onClose(),
        })
      ),
      el('div.sc-panel__body', {},
        row(t('市場'), this.marketSeg.root),
        row(t('交易對'), this.symbolSearch.root),
        row(t('週期'), this.intervalSeg.root),
        row(t('圖型'), this.typeSeg.root),
        row(t('開盤價／高低點的分界'), this.anchorSeg.root),
        row(t('高低點的週期'), this.periodRow),
        row(t('卡片透明度'), this.cardOpacity.root),
        showWindowOpacity ? row(t('整體透明度'), this.windowOpacity.root) : null,
        el(
          'div.sc-row.sc-row--stack',
          {},
          this.volumeToggle.root,
          this.oiToggle.root,
          showWindowOpacity ? this.onTopToggle.root : null
        ),
        el('div.sc-divider', { text: t('全域設定') }),
        row('語言 Language', this.languageSeg.root), // i18n-ignore
        row(t('漲跌顏色'), this.upDownSeg.root),
        row(t('時間顯示'), this.timezoneSeg.root),
        row(t('標題列時鐘'), this.clockSeg.root),
        row(t('位置提醒（常用清單）'), this.alertLevels.root),
        el('div.sc-row.sc-row--stack', {}, this.alertToast.root, this.alertFlash.root),
        row(t('顯示/隱藏全部卡片'), this.showAccel.root),
        row(t('切換滑鼠穿透'), this.clickThroughAccel.root),
        el('div.sc-row.sc-row--stack', {}, this.startupToggle.root),
        this.trade.root
      )
    );
  }

  /** Re-sync the global controls after a change made from another card or the tray. */
  updatePrefs(prefs) {
    this.upDownSeg.setValue(prefs.upDownColor);
    this.timezoneSeg.setValue(prefs.timezone);
    this.clockSeg.setValue(prefs.clock || 'always');
    this.languageSeg.setValue(prefs.language || 'zh-TW');
    this.alertLevels.setValue(prefs.alerts.levels);
    this.alertToast.setValue(prefs.alerts.toast);
    this.alertFlash.setValue(prefs.alerts.flash);
    this.startupToggle.setValue(prefs.launchAtStartup);
    this.showAccel.setValue(prefs.shortcuts.toggleShow);
    this.clickThroughAccel.setValue(prefs.shortcuts.toggleClickThrough);
  }

  get isOpen() {
    return !this.root.hidden;
  }

  open() {
    this.root.hidden = false;
    this.symbolSearch.focus();
  }

  close() {
    this.root.hidden = true;
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  syncPeriods(periods = []) {
    for (const [period, chip] of this.periodChips) chip.classList.toggle('is-active', periods.includes(period));
  }

  /** Re-sync every control after an external change to the card. */
  update(card) {
    this.card = card;
    if (document.activeElement !== this.symbolSearch.input) {
      this.symbolSearch.input.value = card.symbol;
    }
    this.marketSeg.setValue(card.market);
    this.anchorSeg.setValue(card.levelAnchor);
    this.syncPeriods(card.levelPeriods);
    this.intervalSeg.setValue(card.interval);
    this.typeSeg.setValue(card.chartType);
    this.cardOpacity.setValue(Math.round(card.cardOpacity * 100));
    this.windowOpacity.setValue(Math.round(card.windowOpacity * 100));
    this.volumeToggle.setValue(card.showVolume);
    this.oiToggle.setValue(card.showOI);
    this.onTopToggle.setValue(card.alwaysOnTop);
  }
}
