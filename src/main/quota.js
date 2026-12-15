'use strict';

const { extractQuotaFromJson, quotaFromDom, normalizeQuota } = require('./lib/quota');

const DOM_SCAN_TIMEOUT_MS = 8000;
const SCAN_THROTTLE_MS = 60 * 1000;
const CAPTURE_WINDOW_MS = 10 * 1000;
const CAPTURE_LIMIT = 12;

const DOM_SCAN_JS = `(() => {
  try {
    const bodyText = (document.body && document.body.innerText) || '';
    const lines = bodyText
      .split(/[\\n\\r]+/)
      .map((line) => line.replace(/\\s+/g, ' ').trim())
      .filter((line) => line && line.length <= 240)
      .filter((line) => /额度|用量|已用|剩余|配额|积分|点数|credits?|usage|quota|allowance|balance|remaining|used|exhaust|out of/i.test(line))
      .slice(0, 60);
    const progress = [];
    const visible = (el) => {
      if (!el || !el.isConnected) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 4) return false;
      const style = getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };
    const nodes = document.querySelectorAll('[role="progressbar"], progress, meter, [aria-valuenow]');
    for (const node of Array.from(nodes).slice(0, 20)) {
      if (!visible(node)) continue;
      const nowValue = node.getAttribute('aria-valuenow') ?? node.getAttribute('value') ?? node.getAttribute('data-value');
      const maxValue = node.getAttribute('aria-valuemax') ?? node.getAttribute('max') ?? '100';
      const label = (
        node.getAttribute('aria-label') ||
        node.getAttribute('title') ||
        (node.closest && node.closest('div') ? node.closest('div').innerText : '') ||
        ''
      ).replace(/\\s+/g, ' ').trim().slice(0, 140);
      if (nowValue !== null && nowValue !== '' && /额度|用量|已用|剩余|配额|积分|点数|credits?|usage|quota|allowance|balance|remaining|used/i.test(label)) {
        progress.push({ now: nowValue, max: maxValue, label });
      }
    }
    const emailMatch = bodyText.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/i);
    return {
      lines,
      progress,
      email: emailMatch ? emailMatch[0] : '',
      url: location.href,
      loggedOut: /\\/(login|signin|sign-in|auth)(\\/|$)/i.test(location.pathname),
    };
  } catch (err) {
    return { lines: [], progress: [], error: String(err && err.message ? err.message : err) };
  }
})()`;

function createQuotaManager({ windows, getAccount, onChange, logger }) {
  const watching = new WeakSet();
  const loading = new Map();
  const lastCapture = new WeakMap();
  const captureCounts = new WeakMap();
  const lastScan = new Map();
  const inFlight = new Map();
  const scanTimers = new Map();

  function applyQuota(account, quota, { persist = true } = {}) {
    const normalized = normalizeQuota(quota);
    if (normalized.percent === null && !normalized.status && !normalized.label) return null;
    const previous = account.quota || {};
    const changed = previous.percent !== normalized.percent
      || previous.status !== normalized.status
      || previous.label !== normalized.label
      || previous.plan !== normalized.plan;
    account.quota = normalized;
    if (onChange) {
      try {
        onChange(account, normalized, { changed, persist });
      } catch (err) {
        logger.warn('保存额度信息失败', { id: account.id, error: err.message });
      }
    }
    return normalized;
  }

  function watch(account, wc) {
    if (!wc || wc.isDestroyed() || watching.has(wc)) return;
    if (!account) return;
    watching.add(wc);

    const accountId = account.id;
    const responses = new Map();
    let attached = false;

    try {
      // The fingerprint layer may have attached first; sharing is fine.
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
      attached = true;
    } catch (err) {
      logger.info('额度监听未启用（调试器不可用）', { id: accountId, error: err.message });
      return;
    }

    const detach = () => {
      try {
        if (wc.debugger.isAttached()) wc.debugger.detach();
      } catch {
        // webContents already gone
      }
    };

    const onMessage = (_event, method, params) => {
      if (method === 'Network.responseReceived') {
        const response = params && params.response;
        if (!response) return;
        if (response.status >= 400) return;
        if (!/^https:\/\/([a-z0-9-]+\.)*muse\.ai\//i.test(response.url || '')) return;
        if (responses.size > 80) responses.delete(responses.keys().next().value);
        responses.set(params.requestId, {
          url: response.url,
          mimeType: response.mimeType || '',
          headers: response.headers || {},
        });
        return;
      }
      if (method !== 'Network.loadingFinished') return;
      const meta = responses.get(params.requestId);
      if (!meta) return;
      responses.delete(params.requestId);
      const isJson = /json/i.test(meta.mimeType) || /\.json(\?|$)/i.test(meta.url);
      if (!isJson) return;
      const contentLength = Number(meta.headers['content-length'] || meta.headers['Content-Length'] || 0);
      if (contentLength > 600 * 1024) return;

      const now = Date.now();
      const windowStart = lastCapture.get(wc) || 0;
      if (now - windowStart > CAPTURE_WINDOW_MS) {
        lastCapture.set(wc, now);
        captureCounts.set(wc, 0);
      }
      const count = captureCounts.get(wc) || 0;
      if (count >= CAPTURE_LIMIT) return;
      captureCounts.set(wc, count + 1);

      loading.set(params.requestId, true);
      wc.debugger.sendCommand('Network.getResponseBody', { requestId: params.requestId })
        .then(({ body, base64Encoded }) => {
          if (!body || body.length > 600 * 1024) return;
          const text = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : String(body);
          if (!text || (text[0] !== '{' && text[0] !== '[')) return;
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            return;
          }
          const quota = extractQuotaFromJson(json);
          if (!quota) return;
          const current = getAccount(accountId);
          if (!current) return;
          applyQuota(current, quota);
        })
        .catch(() => {})
        .finally(() => loading.delete(params.requestId));
    };

    try {
      wc.debugger.on('message', onMessage);
      wc.debugger.sendCommand('Network.enable').catch((err) => {
        logger.info('额度监听 Network 启用失败', { id: accountId, error: err.message });
      });
      wc.once('destroyed', () => {
        try {
          wc.debugger.removeListener('message', onMessage);
        } catch {
          // ignore
        }
        detach();
      });
    } catch (err) {
      logger.warn('额度监听初始化失败', { id: accountId, error: err.message });
      if (attached) detach();
    }
  }

  async function scan(accountId, { force = false } = {}) {
    const account = getAccount(accountId);
    if (!account) throw new Error('账号不存在或已被删除');
    const wc = windows.getWebContents(accountId);
    if (!wc || wc.isDestroyed()) throw new Error('账号未打开或已休眠，请先打开该账号');
    const now = Date.now();
    const last = lastScan.get(accountId) || 0;
    if (!force && now - last < SCAN_THROTTLE_MS) {
      return account.quota || null;
    }
    lastScan.set(accountId, now);

    const raw = await Promise.race([
      wc.executeJavaScript(DOM_SCAN_JS, true),
      new Promise((resolve) => setTimeout(() => resolve(null), DOM_SCAN_TIMEOUT_MS)),
    ]);
    if (!raw || raw.error) {
      throw new Error(raw && raw.error ? raw.error : '读取页面超时');
    }
    const quota = quotaFromDom(raw);
    if (!quota) {
      const previous = account.quota;
      if (previous && previous.percent !== null) return previous;
      throw new Error('页面上没有识别到额度信息，可能尚未登录或页面结构已变化');
    }
    return applyQuota(account, quota);
  }

  async function refresh(accountId, options = {}) {
    if (inFlight.has(accountId)) return inFlight.get(accountId);
    const promise = scan(accountId, options)
      .catch((err) => {
        logger.warn('读取额度失败', { id: accountId, error: err.message });
        throw err;
      })
      .finally(() => inFlight.delete(accountId));
    inFlight.set(accountId, promise);
    return promise;
  }

  async function refreshAll() {
    const ids = Object.keys(windows.listOpen()).filter((id) => windows.isLive(id));
    const results = await Promise.allSettled(ids.map((id) => refresh(id)));
    return results.map((result, index) => ({
      id: ids[index],
      ok: result.status === 'fulfilled',
      quota: result.status === 'fulfilled' ? result.value : null,
      error: result.status === 'rejected' ? result.reason.message : '',
    }));
  }

  /**
   * Schedules a light DOM scan after a page load. Network capture usually wins
   * first; this is the fallback for pages that render quota without a JSON call.
   */
  function scheduleRefresh(accountId, delay = 6000) {
    if (!accountId || scanTimers.has(accountId)) return;
    const timer = setTimeout(() => {
      scanTimers.delete(accountId);
      refresh(accountId).catch(() => {});
    }, delay);
    timer.unref?.();
    scanTimers.set(accountId, timer);
  }

  function forget(accountId) {
    lastScan.delete(accountId);
    const timer = scanTimers.get(accountId);
    if (timer) clearTimeout(timer);
    scanTimers.delete(accountId);
  }

  function stop() {
    for (const timer of scanTimers.values()) clearTimeout(timer);
    scanTimers.clear();
  }

  return {
    watch,
    refresh,
    refreshAll,
    scheduleRefresh,
    forget,
    stop,
  };
}

module.exports = { createQuotaManager, DOM_SCAN_JS };
