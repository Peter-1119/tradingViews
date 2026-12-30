/**
 * Settings → 交易: environment, API key, leverage, and the account's state.
 *
 * 模擬（本機） is the paper account: no key, a starting balance the user
 * picks, fee rates, a reset, and the journal of every closed position.
 *
 * The secret is write-only from here. Once saved it is encrypted by the main
 * process and this section only ever shows the key's last four characters.
 * Going live takes a deliberate, separate confirmation; the default is the
 * Binance demo exchange, where nothing is real money.
 */

import { el } from '../util.js';
import { t } from '../i18n.js';

const api = () => window.stockcard.trading;

const fmt = (n) => (Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—');
/** A rate as a percentage for an input: 0.0005 -> "0.05". */
const pct = (r) => String(Math.round(r * 1e6) / 1e4);

const row = (label, ...children) =>
  el('div.sc-row', {}, el('div.sc-row__label', { text: label }), el('div.sc-row__control', {}, ...children));

const LINKS = {
  testnet: 'https://demo.binance.com/',
  live: 'https://www.binance.com/zh-TC/my/settings/api-management',
};

export class TradeSettings {
  constructor() {
    this.status = null;
    this.pendingLive = false;

    const ENV_LABELS = { paper: t('模擬（本機）'), testnet: t('測試網'), live: t('正式（真實資金）') };
    const ENV_TIPS = {
      paper: t('本機模擬帳戶：自訂初始資金，用幣安即時行情撮合，計入手續費、滑價、資金費率。不需要 API Key'),
      testnet: t('幣安 Demo Trading：需要測試網 API Key，資金由幣安提供'),
      live: t('用你的幣安帳戶真實下單'),
    };
    this.envBtns = new Map(
      ['paper', 'testnet', 'live'].map((env) => [
        env,
        el('button.sc-seg__btn', {
          type: 'button',
          text: ENV_LABELS[env],
          title: ENV_TIPS[env],
          onclick: () => this.chooseEnv(env),
        }),
      ])
    );

    // ---- paper account ----
    this.capitalInput = el('input.sc-search__input.ts-num', { type: 'text', inputmode: 'decimal', placeholder: '10000', autocomplete: 'off' });
    this.resetBtn = el('button.sc-btn', { type: 'button', text: t('用這個金額重新開始…'), onclick: () => this.askReset() });
    this.resetGo = el('button.sc-btn.ts-danger', { type: 'button', text: t('確定重設'), onclick: () => this.doReset() });
    this.resetText = el('div');
    this.resetBox = el(
      'div.ts-warn',
      { hidden: true },
      this.resetText,
      el('div.ts-actions', {}, this.resetGo, el('button.sc-btn', { type: 'button', text: t('取消'), onclick: () => this.cancelReset() }))
    );
    this.makerInput = el('input.sc-search__input.ts-num', { type: 'text', inputmode: 'decimal', autocomplete: 'off' });
    this.takerInput = el('input.sc-search__input.ts-num', { type: 'text', inputmode: 'decimal', autocomplete: 'off' });
    this.feeBtn = el('button.sc-btn', { type: 'button', text: t('套用'), onclick: () => this.saveFees() });
    this.journalBtn = el('button.sc-btn.ts-primary', { type: 'button', text: t('交易紀錄與績效'), onclick: () => api().openJournal() });
    this.paperRows = el(
      'div.ts-paper',
      { hidden: true },
      row(t('初始資金'), el('div.ts-inline', {}, this.capitalInput, el('span.ts-unit', { text: 'USDT' }), this.resetBtn), this.resetBox),
      row(
        t('手續費'),
        el(
          'div.ts-inline',
          {},
          el('span.ts-unit', { text: 'Maker' }),
          this.makerInput,
          el('span.ts-unit', { text: '%　Taker' }),
          this.takerInput,
          el('span.ts-unit', { text: '%' }),
          this.feeBtn
        ),
        el('div.ts-help', { text: t('預設是幣安一般用戶的 0.02% / 0.05%。限價掛單成交算 Maker，市價、止盈止損、穿價的限價算 Taker。') })
      ),
      row(
        t('紀錄'),
        this.journalBtn,
        el('div.ts-help', {
          text: t('市價單與止盈止損吃真實掛單簿（含滑價）；限價單要價格穿過才成交；資金費率按幣安實際費率結算；全倉維持保證金不足會強平。程式關閉期間會在下次開啟時用 1 分 K 補算。'),
        })
      )
    );

    this.liveConfirm = el('input', { type: 'checkbox' });
    this.liveConfirm.addEventListener('change', () => this.render());
    this.liveGo = el('button.sc-btn.ts-danger', { type: 'button', text: t('切換到正式環境'), onclick: () => this.goLive() });
    this.liveBox = el(
      'div.ts-warn',
      { hidden: true },
      el('div', { text: t('正式環境會用你的真實資金下單。槓桿交易可能在短時間內虧損全部保證金。') }),
      el('label.ts-check', {}, this.liveConfirm, el('span', { text: t('我了解，並自行承擔交易風險') })),
      el('div.ts-actions', {}, this.liveGo, el('button.sc-btn', { type: 'button', text: t('取消'), onclick: () => this.cancelLive() }))
    );

    this.dot = el('span.ts-dot');
    this.statusText = el('span');
    this.retryBtn = el('button.sc-btn', { type: 'button', text: t('重新連線'), onclick: () => this.run(() => api().test()) });
    this.statusRow = el('div.ts-status', {}, this.dot, this.statusText, this.retryBtn);

    this.keyInput = el('input.sc-search__input', { type: 'text', placeholder: 'API Key', autocomplete: 'off', spellcheck: 'false' });
    // Two ways to finish, matching the two kinds of key Binance issues.
    this.fileBtn = el('button.sc-btn', {
      type: 'button',
      text: t('選擇私鑰檔案…'),
      title: t('Self-generated（Ed25519 或 RSA）：選你產生的私鑰 .pem 檔'),
      onclick: () => this.saveKeyFile(),
    });
    this.secretInput = el('input.sc-search__input', { type: 'password', placeholder: t('Secret Key（System generated 才需要）'), autocomplete: 'off' });
    this.saveBtn = el('button.sc-btn', { type: 'button', text: t('儲存並連線'), onclick: () => this.saveKeys() });
    this.keyForm = el(
      'div.ts-form',
      {},
      this.keyInput,
      el('div.ts-help', { text: t('Self-generated：填 API Key，再選私鑰檔案') }),
      el('div.ts-actions', {}, this.fileBtn),
      el('div.ts-help', { text: t('System generated：填 API Key 和 Secret Key') }),
      this.secretInput,
      el('div.ts-actions', {}, this.saveBtn)
    );
    this.keyTail = el('span');
    this.keyType = el('span');
    this.keySaved = el(
      'div.ts-saved',
      { hidden: true },
      el('span', {}, t('已設定 API Key ····'), this.keyTail, this.keyType),
      el('button.sc-btn', { type: 'button', text: t('移除'), onclick: () => this.removeKeys() })
    );
    this.helpLink = el('a.ts-link', { href: '#', onclick: (e) => this.openHelp(e) });
    this.help = el(
      'div.ts-help',
      {},
      el('div', { text: t('建立 API Key 時只勾「讀取」與「合約交易」，不要開啟提現，並建議綁定 IP。金鑰以 Windows 加密保存在本機，不會顯示或上傳。') }),
      this.helpLink
    );

    this.levRow = el('div.ts-help', {
      text: t('每個幣種各自設定：在下單票標題的「全倉 Nx」調整，直接存在你的幣安帳戶（網頁、手機看到的都一樣）。保證金模式為全倉、單向持倉。'),
    });

    this.oneWayBtn = el('button.sc-btn', { type: 'button', text: t('切換為單向持倉'), onclick: () => this.run(() => api().setOneWay()) });
    this.oneWayBox = el(
      'div.ts-warn',
      { hidden: true },
      el('div', { text: t('帳戶目前是「雙向持倉」。這裡的下單介面使用單向持倉（需在沒有倉位與掛單時切換）。') }),
      el('div.ts-actions', {}, this.oneWayBtn)
    );

    // ---- TP/SL: what they watch, and Binance's price protection ----
    const TRIGGER_LABELS = { CONTRACT_PRICE: t('最新價格'), MARK_PRICE: t('標記價格') };
    const TRIGGER_TIPS = {
      CONTRACT_PRICE: t('K 線上看到的成交價，跟幣安 App 的預設一樣。碰到就觸發，插針也算'),
      MARK_PRICE: t('幣安算的參考價（強平也看它），比較平滑，插針時下得比較淺，比較不容易被掃到，但觸發會晚一點'),
    };
    this.triggerBtns = new Map(
      ['CONTRACT_PRICE', 'MARK_PRICE'].map((id) => [
        id,
        el('button.sc-seg__btn', {
          type: 'button',
          text: TRIGGER_LABELS[id],
          title: TRIGGER_TIPS[id],
          onclick: () => this.run(() => api().setStopOptions({ trigger: id })),
        }),
      ])
    );
    this.protectInput = el('input', { type: 'checkbox' });
    this.protectInput.addEventListener('change', () => this.run(() => api().setStopOptions({ priceProtect: this.protectInput.checked })));
    this.stopRow = row(
      t('止盈止損'),
      el('div.ts-inline', {}, el('span.ts-unit', { text: t('觸發依據') }), el('div.sc-seg', {}, [...this.triggerBtns.values()])),
      el('label.ts-check', {}, this.protectInput, el('span', { text: t('價格保護') })),
      el('div.ts-help', {
        text: t(
          '價格保護：最新價格和標記價格差太多時（依幣種 3%～50%，多數 15%），止盈止損不會觸發。可以避免在離譜的插針價成交，但極端行情時止損可能不動。只影響之後新掛的止盈止損。'
        ),
      }),
      el('div.ts-help', {
        text: t('限價單帶止損、而且還沒有倉位時，止損會跟限價單一起掛到幣安，關掉 TapeCard 也有效。止盈等成交後才掛，TapeCard 要開著（沒開的話，下次打開會補上）。'),
      })
    );

    this.error = el('div.ts-error', { hidden: true });

    this.keyRow = row('API Key', this.keySaved, this.keyForm, this.help);
    this.levRowEl = row(t('槓桿'), this.levRow);

    this.root = el(
      'div.ts',
      {},
      el('div.sc-divider', { text: t('交易・幣安 U 本位永續') }),
      row(t('環境'), el('div.sc-seg', {}, [...this.envBtns.values()]), this.liveBox),
      this.statusRow,
      this.paperRows,
      this.keyRow,
      this.levRowEl,
      this.stopRow,
      this.oneWayBox,
      this.error
    );

    // Typing a key must not trigger card shortcuts.
    this.root.addEventListener('keydown', (e) => e.stopPropagation());
    this.off = api().onStatus((s) => this.apply(s));
    this.load();
  }

  async load() {
    const res = await api().status();
    if (res.ok) this.apply(res.data);
  }

  apply(status) {
    this.status = status;
    this.render();
  }

  async run(fn) {
    this.error.hidden = true;
    const res = await fn();
    if (res && res.ok) this.apply(res.data);
    else if (res) {
      this.error.hidden = false;
      this.error.textContent = res.error;
    }
    return res;
  }

  render() {
    const s = this.status;
    if (!s) return;
    const env = this.pendingLive ? 'live' : s.env;
    for (const [id, btn] of this.envBtns) btn.classList.toggle('is-active', id === env);
    this.envBtns.get('live').classList.toggle('ts-live', env === 'live');
    this.liveBox.hidden = !this.pendingLive;
    this.liveGo.disabled = !this.liveConfirm.checked;

    const paper = s.env === 'paper' && !this.pendingLive;
    this.paperRows.hidden = !paper;
    this.keyRow.hidden = paper;
    this.levRowEl.hidden = paper;
    if (paper && s.paper) {
      // Fill the fields once per change from outside, never under the user's typing.
      const sig = `${s.paper.capital}|${s.paper.settings.makerFee}|${s.paper.settings.takerFee}`;
      if (sig !== this.paperSig) {
        this.paperSig = sig;
        this.capitalInput.value = String(s.paper.capital);
        this.makerInput.value = pct(s.paper.settings.makerFee);
        this.takerInput.value = pct(s.paper.settings.takerFee);
      }
    }

    const key = s.keys[s.env];
    this.keySaved.hidden = !key.configured;
    this.keyForm.hidden = key.configured;
    this.keyTail.textContent = key.keyTail;
    this.keyType.textContent = key.type ? `（${{ hmac: 'HMAC', ed25519: 'Ed25519', rsa: 'RSA' }[key.type] || key.type}）` : '';
    this.helpLink.textContent = s.env === 'testnet' ? t('到幣安模擬交易（Demo Trading）建立測試用 API Key →') : t('到幣安 API 管理建立 API Key →');
    this.help.hidden = key.configured;

    let text = '';
    let tone = 'off';
    if (paper) {
      tone = 'ok';
      const p = s.paper;
      text = p
        ? t('模擬帳戶 · 資金 {wallet} USDT · 損益 {net}（{ret}%）', {
            wallet: fmt(p.wallet),
            net: `${p.net >= 0 ? '+' : ''}${fmt(p.net)}`,
            ret: `${p.returnPct >= 0 ? '+' : ''}${p.returnPct.toFixed(2)}`,
          })
        : t('模擬帳戶');
    } else if (!key.configured) text = t('尚未設定 API Key');
    else if (s.env === 'live' && !s.liveConfirmed) text = t('正式環境尚未確認');
    else if (s.connection === 'ready') {
      tone = 'ok';
      const a = s.account;
      text = t('已連線{net} · 可用 {avail} USDT', {
        net: s.env === 'testnet' ? t('（測試網）') : '',
        avail: a ? fmt(a.availableBalance) : '—',
      });
      if (s.stream !== 'live') text += t(' · 即時推送連線中');
    } else if (s.connection === 'connecting') {
      tone = 'wait';
      text = t('連線中…');
    } else if (s.connection === 'error') {
      tone = 'err';
      text = s.error || t('連線失敗');
    } else text = t('尚未連線（打開永續合約卡片時自動連線）');
    this.dot.className = `ts-dot is-${tone}`;
    this.statusText.textContent = text;
    this.retryBtn.hidden = !key.configured || paper;

    for (const [id, btn] of this.triggerBtns) btn.classList.toggle('is-active', id === s.stopTrigger);
    this.protectInput.checked = s.priceProtect === true;
    // The paper account fills TP/SL on the mark, and has no price protection.
    this.stopRow.hidden = paper;


    this.oneWayBox.hidden = paper || s.oneWay !== false;
  }

  chooseEnv(env) {
    if (!this.status) return;
    if (env === 'live' && !(this.status.env === 'live' && this.status.liveConfirmed)) {
      this.pendingLive = true;
      this.liveConfirm.checked = false;
      this.render();
      return;
    }
    this.pendingLive = false;
    if (env !== this.status.env) this.run(() => api().setEnv(env));
    else this.render();
  }

  async goLive() {
    if (!this.liveConfirm.checked) return;
    this.pendingLive = false;
    await this.run(() => api().setEnv('live', true));
  }

  cancelLive() {
    this.pendingLive = false;
    this.render();
  }

  /** Self-generated: the main process opens the file dialog and reads the key. */
  async saveKeyFile() {
    const env = this.status.env;
    this.fileBtn.disabled = true;
    this.fileBtn.textContent = t('驗證中…');
    const res = await api().setKeyFile(env, this.keyInput.value);
    this.fileBtn.disabled = false;
    this.fileBtn.textContent = t('選擇私鑰檔案…');
    // Closing the dialog is not an error, and not a status either.
    if (res && res.ok && res.data && res.data.canceled) return;
    await this.run(async () => res);
    if (res && res.ok) this.keyInput.value = '';
  }

  async saveKeys() {
    const env = this.status.env;
    this.saveBtn.disabled = true;
    this.saveBtn.textContent = t('驗證中…');
    const res = await this.run(() => api().setKeys(env, this.keyInput.value, this.secretInput.value));
    this.saveBtn.disabled = false;
    this.saveBtn.textContent = t('儲存並連線');
    if (res && res.ok) {
      // Never leave a secret sitting in a DOM input.
      this.keyInput.value = '';
      this.secretInput.value = '';
    }
  }

  askReset() {
    const cap = Number(this.capitalInput.value.replace(/,/g, ''));
    if (!(cap >= 10)) {
      this.error.hidden = false;
      this.error.textContent = t('初始資金至少 10 USDT');
      return;
    }
    this.error.hidden = true;
    this.resetText.textContent = t('重設會平掉所有模擬倉位、取消掛單、清空紀錄，以 {cap} USDT 重新開始。舊的紀錄會另存一份備份檔。', {
      cap: fmt(cap),
    });
    this.resetBox.hidden = false;
  }

  cancelReset() {
    this.resetBox.hidden = true;
  }

  async doReset() {
    const cap = Number(this.capitalInput.value.replace(/,/g, ''));
    this.resetBox.hidden = true;
    this.paperSig = null;
    await this.run(() => api().paperReset(cap, Number(this.makerInput.value) / 100, Number(this.takerInput.value) / 100));
  }

  async saveFees() {
    const maker = Number(this.makerInput.value) / 100;
    const taker = Number(this.takerInput.value) / 100;
    if (!(maker >= 0 && maker < 0.01 && taker >= 0 && taker < 0.01)) {
      this.error.hidden = false;
      this.error.textContent = t('手續費要在 0% 到 1% 之間');
      return;
    }
    this.paperSig = null;
    await this.run(() => api().paperFees(maker, taker));
  }

  removeKeys() {
    this.run(() => api().clearKeys(this.status.env));
  }


  openHelp(event) {
    event.preventDefault();
    window.stockcard.openExternal(LINKS[this.status ? this.status.env : 'testnet']);
  }

  destroy() {
    if (this.off) this.off();
  }
}
