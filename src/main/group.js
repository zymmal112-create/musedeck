'use strict';

const MAX_MEMBERS = 12;
const MAX_PROMPT = 4000;
const DEFAULT_TIMEOUT_MS = 150 * 1000;
const OPEN_TIMEOUT_MS = 30 * 1000;
const COMPOSER_TIMEOUT_MS = 20 * 1000;

const COMPOSER_SELECTORS = [
  'textarea[data-hatch-composer-prehydration-input="true"]',
  'textarea[aria-label="消息"]',
  'textarea[aria-label*="Message" i]',
  'textarea[placeholder*="消息"]',
  'textarea[placeholder*="Message" i]',
  'textarea[placeholder*="Ask" i]',
  'textarea',
  '[contenteditable="true"][role="textbox"]',
  '[contenteditable="true"]',
  '[role="textbox"]',
];

const SEND_SELECTORS = [
  'button[aria-label*="发送"]',
  'button[title*="发送"]',
  'button[aria-label*="Send" i]',
  'button[title*="Send" i]',
  'button[data-testid*="send" i]',
  'button[type="submit"]',
];

// Only explicit stop buttons count as "still generating": muse marks
// loading containers aria-busy, which false-positives for the whole turn.
const STOP_SELECTORS = [
  'button[aria-label*="停止"]',
  'button[title*="停止"]',
  'button[aria-label*="Stop" i]',
  'button[data-testid*="stop" i]',
];

const ASSISTANT_SELECTORS = [
  '[data-message-author-role="assistant"]',
  '[data-testid*="assistant" i]',
  '[data-role="assistant"]',
  '[data-author-role="assistant"]',
];

const MESSAGE_LIST_SELECTORS = [
  '[data-testid="message-list"]',
  '[data-testid*="chat-messages" i]',
  '[data-testid*="message-list" i]',
  '[role="log"]',
];

function clampPrompt(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\u0000/g, '').trim().slice(0, MAX_PROMPT);
}

function jsString(value) {
  return JSON.stringify(value).replace(/[<>\u2028\u2029]/g, (char) => (
    `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  ));
}

function buildInjectionScript(prompt) {
  return `(() => {
  const prompt = ${jsString(prompt)};
  const composerSelectors = ${jsString(COMPOSER_SELECTORS)};
  const sendSelectors = ${jsString(SEND_SELECTORS)};
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 24 || rect.height < 12) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) !== 0;
  };
  const find = (selectors, extra) => {
    for (const selector of selectors) {
      let nodes = [];
      try { nodes = Array.from(document.querySelectorAll(selector)); } catch { continue; }
      const hit = nodes.filter((node) => visible(node) && (!extra || extra(node))).pop();
      if (hit) return hit;
    }
    return null;
  };
  const composer = find(composerSelectors, (node) => !node.disabled && !node.readOnly);
  if (!composer) return { ok: false, reason: 'composer-missing' };
  try { composer.scrollIntoView({ block: 'center' }); } catch {}
  composer.focus();
  const tag = composer.tagName;
  if (tag === 'TEXTAREA' || tag === 'INPUT') {
    const proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(composer, prompt); else composer.value = prompt;
    composer.dispatchEvent(new Event('input', { bubbles: true }));
    composer.dispatchEvent(new Event('change', { bubbles: true }));
  } else {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(composer);
    selection.removeAllRanges();
    selection.addRange(range);
    let inserted = false;
    try { inserted = document.execCommand('insertText', false, prompt); } catch {}
    if (!inserted || !(composer.innerText || '').trim()) {
      composer.textContent = prompt;
    }
    try {
      composer.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: prompt,
      }));
    } catch {
      composer.dispatchEvent(new Event('input', { bubbles: true }));
    }
    composer.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return new Promise((resolve) => {
    const readValue = () => (tag === 'TEXTAREA' || tag === 'INPUT' ? composer.value : (composer.innerText || ''));
    const pressEnter = () => {
      for (const type of ['keydown', 'keypress', 'keyup']) {
        composer.dispatchEvent(new KeyboardEvent(type, {
          key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
          bubbles: true, cancelable: true,
        }));
      }
    };
    setTimeout(() => {
      const send = find(sendSelectors, (node) => !node.disabled && node.getAttribute('aria-disabled') !== 'true');
      let clicked = false;
      if (send) {
        try { send.click(); clicked = true; } catch {}
      }
      if (!clicked) pressEnter();
      setTimeout(() => {
        // A click that missed (overlay, moved button) leaves the prompt
        // sitting in the composer; retry once with Enter before giving up.
        if (readValue().trim() === prompt.trim() && prompt.trim()) {
          pressEnter();
          setTimeout(() => {
            const value = readValue();
            resolve({
              ok: true,
              clicked,
              cleared: !value || value.trim().length === 0 || value.trim() !== prompt.trim(),
              composer: tag,
            });
          }, 700);
          return;
        }
        const value = readValue();
        resolve({
          ok: true,
          clicked,
          cleared: !value || value.trim().length === 0 || value.trim() !== prompt.trim(),
          composer: tag,
        });
      }, 700);
    }, 220);
  });
})()`;
}

function buildComposerProbeScript() {
  return `(() => {
  const selectors = ${jsString(COMPOSER_SELECTORS)};
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 24 || rect.height < 12) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) !== 0;
  };
  for (const selector of selectors) {
    let nodes = [];
    try { nodes = Array.from(document.querySelectorAll(selector)); } catch { continue; }
    if (nodes.some((node) => visible(node) && !node.disabled && !node.readOnly)) {
      return { ready: true, url: location.href };
    }
  }
  return { ready: false, url: location.href, title: document.title };
})()`;
}

function buildFocusComposerScript() {
  return `(() => {
  const selectors = ${jsString(COMPOSER_SELECTORS)};
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 24 || rect.height < 12) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) !== 0;
  };
  const find = (selectors, extra) => {
    for (const selector of selectors) {
      let nodes = [];
      try { nodes = Array.from(document.querySelectorAll(selector)); } catch { continue; }
      const hit = nodes.filter((node) => visible(node) && (!extra || extra(node))).pop();
      if (hit) return hit;
    }
    return null;
  };
  const composer = find(selectors, (node) => !node.disabled && !node.readOnly);
  if (!composer) return { ok: false };
  try { composer.scrollIntoView({ block: 'center' }); } catch {}
  composer.focus();
  const tag = composer.tagName;
  try {
    if (tag === 'TEXTAREA' || tag === 'INPUT') {
      const proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(composer, ''); else composer.value = '';
      composer.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(composer);
      selection.removeAllRanges();
      selection.addRange(range);
      try { document.execCommand('delete', false, null); } catch {}
      if ((composer.innerText || '').trim()) composer.textContent = '';
      composer.dispatchEvent(new Event('input', { bubbles: true }));
    }
  } catch {}
  return { ok: true, tag };
})()`;
}

function buildComposerValueScript() {
  return `(() => {
  const selectors = ${jsString(COMPOSER_SELECTORS)};
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 24 || rect.height < 12) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) !== 0;
  };
  for (const selector of selectors) {
    let nodes = [];
    try { nodes = Array.from(document.querySelectorAll(selector)); } catch { continue; }
    const hit = nodes.filter((node) => visible(node) && !node.disabled && !node.readOnly).pop();
    if (hit) {
      return hit.tagName === 'TEXTAREA' || hit.tagName === 'INPUT'
        ? String(hit.value || '')
        : String(hit.innerText || hit.textContent || '');
    }
  }
  return '';
})()`;
}

function buildSendButtonRectScript() {
  return `(() => {
  const selectors = ${jsString(SEND_SELECTORS)};
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) !== 0;
  };
  for (const selector of selectors) {
    let nodes = [];
    try { nodes = Array.from(document.querySelectorAll(selector)); } catch { continue; }
    const hit = nodes.filter((node) => visible(node) && !node.disabled && node.getAttribute('aria-disabled') !== 'true').pop();
    if (hit) {
      const rect = hit.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }
  }
  return { x: null, y: null };
})()`;
}

// Splits text into typing chunks with human-ish pauses. Short prompts are
// typed in small bursts; long prompts use larger chunks so total typing
// time stays within a few seconds.
function planTyping(text) {
  const value = String(text || '');
  if (!value) return [];
  const rand = (min, max) => min + Math.random() * (max - min);
  const tier = value.length <= 300
    ? { min: 1, max: 4, dMin: 15, dMax: 45 }
    : value.length <= 1500
      ? { min: 4, max: 10, dMin: 6, dMax: 18 }
      : { fixed: 20, dMin: 3, dMax: 8 };
  const chunks = [];
  let index = 0;
  while (index < value.length) {
    const size = tier.fixed || Math.floor(rand(tier.min, tier.max + 1));
    chunks.push({ text: value.slice(index, index + size), delayMs: Math.round(rand(tier.dMin, tier.dMax)) });
    index += size;
  }
  return chunks;
}

function buildCollectScript() {
  return `(() => {
  const assistantSelectors = ${jsString(ASSISTANT_SELECTORS)};
  const stopSelectors = ${jsString(STOP_SELECTORS)};
  const listSelectors = ${jsString(MESSAGE_LIST_SELECTORS)};
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 4) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  };
  const seen = new Set();
  const messages = [];
  for (const selector of assistantSelectors) {
    let nodes = [];
    try { nodes = Array.from(document.querySelectorAll(selector)); } catch { continue; }
    for (const node of nodes) {
      if (seen.has(node)) continue;
      seen.add(node);
      const text = (node.innerText || '').trim();
      if (text) messages.push(text);
    }
  }
  // muse (hatch) has no author-role attributes. History bubbles carry
  // sr-only label spans ("Assistant message：<full text>" / "User
  // message：..."), but live-appended bubbles do not: user bubbles carry
  // only a "You:" sr-only span and assistant bubbles are plain visible
  // prose, all as direct children of the role=log thread container
  // (interleaved with date separators). Walk the log children in order
  // and classify each wrapper; that yields the true last assistant text
  // in both shapes. Fall back to document-wide labels when no log rows
  // classify as assistant messages.
  const stripLabel = (text) => text.replace(/^(?:助手消息|Assistant message)[:：]\\s*/, '');
  const labelBodies = (labels) => labels
    .map((text) => {
      const match = text.match(/^(?:助手消息|Assistant message)[:：]\\s*/);
      return match ? text.slice(match[0].length) : null;
    })
    .filter((body) => body && body.trim());
  const isUserLabel = (text) => /^(You|User message|用户消息)[:：]?\\s*$/.test(text.trim())
    || /^(User message|用户消息)[:：]\\s*/.test(text);
  const logEl = document.querySelector('[role="log"]');
  const logMessages = [];
  let lastUserChildIndex = -1;
  let lastAssistantChildIndex = -1;
  if (logEl) {
    const children = Array.from(logEl.children);
    for (let childIndex = 0; childIndex < children.length; childIndex += 1) {
      const child = children[childIndex];
      const cls = String(child.className || '');
      if (cls.includes('text-center')) continue;
      const labels = Array.from(child.querySelectorAll('span.sr-only, [class*="sr-only"]'))
        .map((node) => node.textContent || '');
      const bodies = labelBodies(labels);
      if (bodies.length) {
        for (const body of bodies) logMessages.push(body);
        lastAssistantChildIndex = childIndex;
        continue;
      }
      if (labels.some(isUserLabel)) {
        lastUserChildIndex = childIndex;
        continue;
      }
      const text = (child.innerText || '').trim();
      if (!text) continue;
      if (text.length < 32 && /^(\\d{1,2}:\\d{2}|[A-Z][a-z]{2,8} \\d{1,2}|\\d{4}年)/.test(text)) continue;
      const cleaned = stripLabel(text).trim();
      if (cleaned) {
        logMessages.push(cleaned);
        lastAssistantChildIndex = childIndex;
      }
    }
  }
  // A reply only counts when its wrapper sits after the latest user
  // wrapper in the thread; otherwise a still-loading thread's greeting
  // (rendered after the baseline snapshot) masquerades as the reply.
  const afterUser = logMessages.length ? lastAssistantChildIndex > lastUserChildIndex : true;
  if (logMessages.length) {
    messages.length = 0;
    for (const text of logMessages) messages.push(text);
  } else {
    const labeled = labelBodies(
      Array.from(document.querySelectorAll('span.sr-only, [class*="sr-only"]'))
        .map((node) => node.textContent || ''),
    );
    if (labeled.length) {
      messages.length = 0;
      for (const text of labeled) messages.push(text);
    }
  }
  let stop = false;
  for (const selector of stopSelectors) {
    let nodes = [];
    try { nodes = Array.from(document.querySelectorAll(selector)); } catch { continue; }
    if (nodes.some((node) => visible(node) && !node.disabled)) { stop = true; break; }
  }
  let listText = '';
  for (const selector of listSelectors) {
    let node = null;
    try { node = document.querySelector(selector); } catch {}
    if (node) { listText = (node.innerText || '').slice(-4000); break; }
  }
  return {
    count: messages.length,
    last: messages.length ? messages[messages.length - 1] : '',
    afterUser,
    stop,
    listText,
    url: location.href,
    title: document.title,
  };
})()`;
}

// executeJavaScript can hang indefinitely on a page that never got to
// render (hidden-from-start views); never let one probe stall a turn.
function execWithTimeout(wc, script, timeoutMs = 8000) {
  return Promise.race([
    wc.executeJavaScript(script, true),
    new Promise((_, reject) => setTimeout(() => reject(new Error('页面脚本执行超时')), timeoutMs)),
  ]);
}

function createGroupManager({ windows, getAccount, ensureOpen, onProgress, logger }) {
  function progress(payload) {
    try {
      if (onProgress) onProgress(payload);
    } catch {
      // renderer may be reloading
    }
  }

  // Serialize composer-driving operations per account. The renderer normally
  // sends sequentially, but switching/clearing a conversation mid-turn resets
  // its busy flag while the backend turn is still running on the same page;
  // without this queue a second send would interleave typing and reply
  // collection on the same webContents.
  const accountQueues = new Map();
  function enqueueAccountTask(id, task) {
    const previous = accountQueues.get(id) || Promise.resolve();
    const run = previous.catch(() => {}).then(task);
    accountQueues.set(id, run);
    const cleanup = () => {
      if (accountQueues.get(id) === run) accountQueues.delete(id);
    };
    run.then(cleanup, cleanup);
    return run;
  }

  async function waitForComposer(id, { timeoutMs = COMPOSER_TIMEOUT_MS } = {}) {
    const started = Date.now();
    let lastProbe = null;
    while (Date.now() - started < timeoutMs) {
      const wc = windows.getWebContents(id);
      if (wc && !wc.isDestroyed()) {
        try {
          const probe = await execWithTimeout(wc, buildComposerProbeScript(), 8000);
          if (probe) lastProbe = probe;
          if (probe && probe.ready) return probe;
        } catch {
          // page may be navigating / not rendered yet
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
    return lastProbe;
  }

  async function waitForOpen(id, { timeoutMs = OPEN_TIMEOUT_MS } = {}) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const wc = windows.getWebContents(id);
      if (wc && !wc.isDestroyed()) {
        const url = wc.getURL();
        if (/^https:\/\/([a-z0-9-]+\.)*muse\.ai\//i.test(url)) return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return false;
  }

  async function prepareAccount(id) {
    const account = getAccount(id);
    if (!account) throw new Error('账号不存在或已被删除');
    if (!windows.isLive(id)) await ensureOpen(id);
    if (!(await waitForOpen(id))) {
      return { account, error: '页面没有加载到 muse.ai，请检查网络或代理' };
    }
    // A page that loaded while hidden never renders (0x0 rects); make
    // sure it is actually laid out before probing for the composer.
    // ensureRendered is a no-op (null token) when already rendered.
    let renderToken = null;
    if (typeof windows.ensureRendered === 'function') {
      try { renderToken = await windows.ensureRendered(id); } catch { renderToken = null; }
    }
    return { account, renderToken };
  }

  // Trusted-input send path: focus the composer, type via CDP
  // Input.insertText in human-timed chunks, then dispatch real mouse
  // events at the send button. A successful send clears the composer;
  // when the prompt is still sitting there after a click (and a trusted
  // Enter retry), nothing was sent, so returning false lets callers fall
  // back to script injection without risking a duplicate message.
  async function typeAndSendViaCdp(wc, prompt) {
    if (!wc || wc.isDestroyed()) return false;
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    } catch {
      return false;
    }
    const dbg = wc.debugger;
    // A hung renderer never answers CDP commands: bound every command
    // (and the whole typing loop) so a stuck page falls back to the
    // script path instead of hanging the turn forever.
    const sendCmd = (method, params) => Promise.race([
      dbg.sendCommand(method, params),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`CDP 命令超时 ${method}`)), 10000)),
    ]);
    const deadline = Date.now() + 20000;
    const focus = await execWithTimeout(wc, buildFocusComposerScript(), 8000).catch(() => null);
    if (!focus || !focus.ok) return false;

    for (const chunk of planTyping(prompt)) {
      if (wc.isDestroyed()) return false;
      if (Date.now() > deadline) throw new Error('CDP 输入超时');
      if (chunk.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, chunk.delayMs));
      await sendCmd('Input.insertText', { text: chunk.text });
    }
    await new Promise((resolve) => setTimeout(resolve, 200 + Math.random() * 250));

    const value = await execWithTimeout(wc, buildComposerValueScript(), 8000).catch(() => null);
    if (typeof value !== 'string' || !value.trim()) return false;

    const rect = await execWithTimeout(wc, buildSendButtonRectScript(), 8000).catch(() => null);
    if (rect && Number.isFinite(rect.x) && Number.isFinite(rect.y)) {
      const startX = rect.x - 42 - Math.random() * 30;
      const startY = rect.y - 8 - Math.random() * 8;
      for (let step = 1; step <= 3; step += 1) {
        const t = step / 3;
        await sendCmd('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: startX + (rect.x - startX) * t,
          y: startY + (rect.y - startY) * t,
          button: 'none',
        });
        await new Promise((resolve) => setTimeout(resolve, 25 + Math.random() * 35));
      }
      let pressed = false;
      try {
        await sendCmd('Input.dispatchMouseEvent', {
          type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1,
        });
        pressed = true;
        await new Promise((resolve) => setTimeout(resolve, 60 + Math.random() * 50));
        await sendCmd('Input.dispatchMouseEvent', {
          type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1,
        });
      } catch {
        if (!pressed) throw new Error('鼠标点击失败');
      }
      await new Promise((resolve) => setTimeout(resolve, 700));
      const afterClick = await execWithTimeout(wc, buildComposerValueScript(), 8000).catch(() => null);
      if (typeof afterClick === 'string' && !afterClick.trim()) return true;
      if (typeof afterClick !== 'string') return true;
      // Click missed: fall through to the trusted Enter retry below.
    } else {
      // No visible send button: trusted Enter key as the send gesture.
    }
    await sendCmd('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
    });
    await sendCmd('Input.dispatchKeyEvent', {
      type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
    });
    await new Promise((resolve) => setTimeout(resolve, 700));
    const afterEnter = await execWithTimeout(wc, buildComposerValueScript(), 8000).catch(() => null);
    if (typeof afterEnter !== 'string') return true;
    return !afterEnter.trim();
  }

  async function sendPromptViaAnyPath(wc, prompt) {
    try {
      if (await typeAndSendViaCdp(wc, prompt)) return { ok: true, clicked: true, via: 'cdp' };
    } catch {
      // fall through to the script injection path (nothing was sent yet)
    }
    const injected = await execWithTimeout(wc, buildInjectionScript(prompt), 12000);
    if (!injected || !injected.ok) {
      return { ok: false, reason: injected && injected.reason };
    }
    if (injected.cleared === false) {
      return { ok: false, reason: 'send-not-confirmed' };
    }
    return { ok: true, clicked: Boolean(injected.clicked), via: 'script' };
  }

  async function runMember(account, prompt, timeoutMs) {
    const id = account.id;
    const wc = windows.getWebContents(id);
    if (!wc || wc.isDestroyed()) return { id, name: account.name, ok: false, error: '账号窗口已关闭' };

    const probe = await waitForComposer(id);
    if (!probe || !probe.ready) {
      const where = probe && probe.url ? `（页面：${probe.url}）` : '';
      return { id, name: account.name, ok: false, error: `没有找到输入框${where}，请确认已登录且停留在 muse.ai 对话页` };
    }

    let baseline = { count: 0, listText: '' };
    await new Promise((resolve) => setTimeout(resolve, 500));
    try {
      const snapshot = await execWithTimeout(wc, buildCollectScript(), 8000);
      if (snapshot) baseline = snapshot;
    } catch {
      // baseline is optional
    }

    let sent = null;
    try {
      sent = await sendPromptViaAnyPath(wc, prompt);
    } catch (err) {
      return { id, name: account.name, ok: false, error: `输入问题失败：${err.message}` };
    }
    if (!sent || !sent.ok) {
      return {
        id,
        name: account.name,
        ok: false,
        error: sent && sent.reason === 'composer-missing'
          ? '没有找到输入框，请确认已登录'
          : sent && sent.reason === 'send-not-confirmed'
            ? '消息没能发出去（仍留在输入框未发送），请重试'
            : '无法把问题写入输入框',
      };
    }

    progress({ phase: 'sent', id, name: account.name });
    const started = Date.now();
    let lastText = '';
    let lastChange = Date.now();
    let stable = 0;
    let count = baseline.count;
    let listText = baseline.listText || '';

    while (Date.now() - started < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const current = windows.getWebContents(id);
      if (!current || current.isDestroyed()) {
        return { id, name: account.name, ok: false, error: '账号窗口在等待回复时关闭了' };
      }
      let snapshot = null;
      try {
        snapshot = await execWithTimeout(current, buildCollectScript(), 8000);
      } catch {
        continue;
      }
      if (!snapshot) continue;
      const countGrew = snapshot.count > baseline.count;
      const textChanged = Boolean(snapshot.last) && snapshot.last !== (baseline.last || '');
      if (countGrew) count = snapshot.count;
      const candidate = (countGrew || textChanged) && snapshot.afterUser !== false ? snapshot.last : '';
      if (candidate && candidate !== lastText) {
        lastText = candidate;
        lastChange = Date.now();
        stable = 0;
        progress({ phase: 'streaming', id, name: account.name, chars: lastText.length });
      } else if (lastText) {
        if (Date.now() - lastChange > 2600) stable += 1;
      }
      if (snapshot.listText) listText = snapshot.listText;
      const noReplyYet = !lastText && snapshot.count <= baseline.count;
      if ((stable >= 2 && !snapshot.stop) || stable >= 4) {
        break;
      }
      // A freshly logged-in or woken agent can take well over 35s to start
      // its first reply (cold boot); only give up when nothing has
      // appeared for 90s and nothing is generating.
      if (noReplyYet && Date.now() - started > 90000 && !snapshot.stop) {
        break;
      }
    }

    if (lastText) {
      return { id, name: account.name, ok: true, text: lastText, count };
    }
    const fallback = (listText || '').trim();
    const baselineText = (baseline.listText || '').trim();
    const requiredGrowth = Math.min(40, prompt.trim().length) + 8;
    if (fallback && fallback.length > baselineText.length + requiredGrowth) {
      return {
        id,
        name: account.name,
        ok: true,
        text: fallback,
        count,
        estimated: true,
      };
    }
    return {
      id,
      name: account.name,
      ok: false,
      error: '等待超时，没有识别到回复（可能页面结构已变化或账号未登录）',
    };
  }

  async function turn({ id, prompt, timeoutMs } = {}) {
    return enqueueAccountTask(id, async () => {
      const prepared = await prepareAccount(id);
      const { account, error, renderToken } = prepared;
      if (error) return { id, name: account.name, ok: false, error };
      try {
        const cleanPrompt = clampPrompt(prompt);
        if (!cleanPrompt) return { id, name: account.name, ok: false, error: '本轮提示词为空' };
        const wait = Math.min(5 * 60 * 1000, Math.max(30 * 1000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
        return await runMember(account, cleanPrompt, wait);
      } finally {
        if (renderToken && typeof windows.restoreAfterAutomation === 'function') {
          try { windows.restoreAfterAutomation(renderToken); } catch { /* ignore */ }
        }
      }
    });
  }

  return { turn };
}

module.exports = {
  createGroupManager,
  buildInjectionScript,
  buildComposerProbeScript,
  buildFocusComposerScript,
  buildComposerValueScript,
  buildSendButtonRectScript,
  buildCollectScript,
  planTyping,
  clampPrompt,
  MAX_MEMBERS,
  MAX_PROMPT,
};
