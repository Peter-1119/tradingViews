/**
 * One REST request to an exchange, with a time limit and a failure that says
 * what went wrong. Every failure is an Error with a `kind` the main process
 * logs by:
 *
 *   timeout       no answer within the limit
 *   network       no connection (DNS, reset, offline)
 *   rate-limit    429: too many requests, back off
 *   banned        418: the exchange has blocked this IP for a while
 *   server        5xx: the exchange's side
 *   http          another 4xx: the request itself (a symbol it does not list...)
 *   bad-response  an answer that is not JSON
 *
 * The message names the exchange and the path (never the query string) and
 * is shown on the card as it is, so it is in the interface language.
 */

import { t } from '../i18n.js';

export function feedError(kind, message, extra = {}) {
  const err = new Error(message);
  err.kind = kind;
  Object.assign(err, extra);
  return err;
}

/**
 * A main-process answer, {ok, data} or {ok: false, error, kind, status}, back
 * to the data or a thrown Error with its kind. Done on this side of the
 * preload bridge, which would strip `kind` from a thrown Error.
 */
export function unwrap(res) {
  if (res && res.ok === true) return res.data;
  throw feedError((res && res.kind) || 'unknown', (res && res.error) || 'request failed', res && res.status ? { status: res.status } : {});
}

export async function fetchJson(url, { venue, timeoutMs = 15000, init = {} } = {}) {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const seconds = Math.round(timeoutMs / 1000);
  try {
    let res;
    try {
      res = await fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw feedError('timeout', t('{venue} 請求逾時（{s} 秒沒有回應）：{path}', { venue, s: seconds, path }), { venue, path });
      }
      throw feedError('network', t('無法連線到 {venue}：{path}（{error}）', { venue, path, error: (err && err.message) || String(err) }), {
        venue,
        path,
      });
    }
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).slice(0, 160);
      const status = res.status;
      const extra = { venue, path, status };
      if (status === 429) throw feedError('rate-limit', t('{venue} 請求太頻繁，暫時被限制（429）：{path}', { venue, path }), extra);
      if (status === 418) throw feedError('banned', t('{venue} 暫時封鎖了這個 IP（418），請稍後再試：{path}', { venue, path }), extra);
      if (status >= 500) throw feedError('server', t('{venue} 伺服器錯誤（{status}）：{path}', { venue, status, path }), extra);
      throw feedError('http', t('{venue} 回應錯誤（{status}）：{path} {body}', { venue, status, path, body }), extra);
    }
    try {
      return await res.json();
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw feedError('timeout', t('{venue} 請求逾時（{s} 秒沒有回應）：{path}', { venue, s: seconds, path }), { venue, path });
      }
      throw feedError('bad-response', t('{venue} 回傳的資料無法解析：{path}', { venue, path }), { venue, path });
    }
  } finally {
    clearTimeout(timer);
  }
}
