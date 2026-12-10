'use strict';

const MAX_MEMBERS = 8;
const MAX_PROMPT = 4000;
const DEFAULT_TIMEOUT_MS = 150 * 1000;
const OPEN_TIMEOUT_MS = 30 * 1000;
const COMPOSER_TIMEOUT_MS = 20 * 1000;

const COMPOSER_SELECTORS = [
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

const STOP_SELECTORS = [
  'button[aria-label*="停止"]',
  'button[title*="停止"]',
  'button[aria-label*="Stop" i]',
  'button[data-testid*="stop" i]',
  '[aria-busy="true"]',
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
    setTimeout(() => {
      const send = find(sendSelectors, (node) => !node.disabled && node.getAttribute('aria-disabled') !== 'true');
      let clicked = false;
      if (send) {
        try { send.click(); clicked = true; } catch {}
      }
      if (!clicked) {
        for (const type of ['keydown', 'keypress', 'keyup']) {
          composer.dispatchEvent(new KeyboardEvent(type, {
            key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
            bubbles: true, cancelable: true,
          }));
        }
      }
      setTimeout(() => {
        const value = tag === 'TEXTAREA' || tag === 'INPUT' ? composer.value : (composer.innerText || '');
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
    stop,
    listText,
    url: location.href,
    title: document.title,
  };
})()`;
}

function createGroupManager({ windows, getAccount, ensureOpen, onProgress, logger }) {
  function progress(payload) {
    try {
      if (onProgress) onProgress(payload);
    } catch {
      // renderer may be reloading
    }
  }

  async function waitForComposer(id, { timeoutMs = COMPOSER_TIMEOUT_MS } = {}) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const wc = windows.getWebContents(id);
      if (wc && !wc.isDestroyed()) {
        try {
          const probe = await wc.executeJavaScript(buildComposerProbeScript(), true);
          if (probe && probe.ready) return probe;
        } catch {
          // page may be navigating
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
    return null;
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
    return { account };
  }

  // Trusted-input send path: focus the composer, type via CDP
  // Input.insertText in human-timed chunks, then dispatch real mouse
  // events at the send button. Returns false (before anything was sent)
  // when the CDP path is unavailable so callers can fall back to the
  // script injection path. Once the mouse press is dispatched we never
  // fall back, to avoid sending the message twice.
  async function typeAndSendViaCdp(wc, prompt) {
    if (!wc || wc.isDestroyed()) return false;
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    } catch {
      return false;
    }
    const dbg = wc.debugger;
    const focus = await wc.executeJavaScript(buildFocusComposerScript(), true).catch(() => null);
    if (!focus || !focus.ok) return false;

    for (const chunk of planTyping(prompt)) {
      if (wc.isDestroyed()) return false;
      if (chunk.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, chunk.delayMs));
      await dbg.sendCommand('Input.insertText', { text: chunk.text });
    }
    await new Promise((resolve) => setTimeout(resolve, 200 + Math.random() * 250));

    const value = await wc.executeJavaScript(buildComposerValueScript(), true).catch(() => null);
    if (typeof value !== 'string' || !value.trim()) return false;

    const rect = await wc.executeJavaScript(buildSendButtonRectScript(), true).catch(() => null);
    if (rect && Number.isFinite(rect.x) && Number.isFinite(rect.y)) {
      const startX = rect.x - 42 - Math.random() * 30;
      const startY = rect.y - 8 - Math.random() * 8;
      for (let step = 1; step <= 3; step += 1) {
        const t = step / 3;
        await dbg.sendCommand('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: startX + (rect.x - startX) * t,
          y: startY + (rect.y - startY) * t,
          button: 'none',
        });
        await new Promise((resolve) => setTimeout(resolve, 25 + Math.random() * 35));
      }
      let pressed = false;
      try {
        await dbg.sendCommand('Input.dispatchMouseEvent', {
          type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1,
        });
        pressed = true;
        await new Promise((resolve) => setTimeout(resolve, 60 + Math.random() * 50));
        await dbg.sendCommand('Input.dispatchMouseEvent', {
          type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1,
        });
      } catch {
        if (!pressed) throw new Error('鼠标点击失败');
      }
      return true;
    }

    // No visible send button: trusted Enter key as the send gesture.
    await dbg.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
    });
    await dbg.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
    });
    return true;
  }

  async function sendPromptViaAnyPath(wc, prompt) {
    try {
      if (await typeAndSendViaCdp(wc, prompt)) return { ok: true, clicked: true, via: 'cdp' };
    } catch {
      // fall through to the script injection path (nothing was sent yet)
    }
    const injected = await wc.executeJavaScript(buildInjectionScript(prompt), true);
    if (!injected || !injected.ok) {
      return { ok: false, reason: injected && injected.reason };
    }
    return { ok: true, clicked: Boolean(injected.clicked), via: 'script' };
  }

  async function runMember(account, prompt, timeoutMs) {
    const id = account.id;
    const wc = windows.getWebContents(id);
    if (!wc || wc.isDestroyed()) return { id, name: account.name, ok: false, error: '账号窗口已关闭' };

    const probe = await waitForComposer(id);
    if (!probe) {
      return { id, name: account.name, ok: false, error: '没有找到输入框，请确认已登录且停留在 muse.ai 对话页' };
    }

    let baseline = { count: 0, listText: '' };
    await new Promise((resolve) => setTimeout(resolve, 500));
    try {
      const snapshot = await wc.executeJavaScript(buildCollectScript(), true);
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
        snapshot = await current.executeJavaScript(buildCollectScript(), true);
      } catch {
        continue;
      }
      if (!snapshot) continue;
      const countGrew = snapshot.count > baseline.count;
      const textChanged = Boolean(snapshot.last) && snapshot.last !== (baseline.last || '');
      if (countGrew) count = snapshot.count;
      const candidate = countGrew || textChanged ? snapshot.last : '';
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
      if (stable >= 2 && !snapshot.stop) {
        break;
      }
      if (noReplyYet && Date.now() - started > 35000 && !snapshot.stop) {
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

  async function broadcast({ ids, prompt, prompts, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const cleanPrompt = clampPrompt(prompt);
    if (!cleanPrompt) throw new Error('请输入要广播的问题');
    const members = Array.from(new Set(Array.isArray(ids) ? ids : []))
      .map((id) => getAccount(id))
      .filter(Boolean)
      .slice(0, MAX_MEMBERS);
    if (!members.length) throw new Error('请至少选择一个账号');
    const wait = Math.min(5 * 60 * 1000, Math.max(30 * 1000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
    const promptFor = (account) => clampPrompt((prompts && prompts[account.id]) || cleanPrompt);

    progress({ phase: 'start', total: members.length, prompt: cleanPrompt });
    const prepared = await Promise.all(members.map(async (account) => {
      progress({ phase: 'opening', id: account.id, name: account.name });
      try {
        if (!windows.isLive(account.id)) await ensureOpen(account.id);
        return { account };
      } catch (err) {
        progress({ phase: 'error', id: account.id, name: account.name, error: err.message });
        return { account, error: err.message };
      }
    }));

    const opened = await Promise.all(prepared.map(async (item) => {
      if (item.error) return item;
      const ready = await waitForOpen(item.account.id);
      if (!ready) {
        const error = '页面没有加载到 muse.ai，请检查网络或代理';
        progress({ phase: 'error', id: item.account.id, name: item.account.name, error });
        return { account: item.account, error };
      }
      return item;
    }));

    progress({ phase: 'sending', total: opened.length });
    const results = await Promise.all(opened.map(async ({ account, error }, index) => {
      if (error) return { id: account.id, name: account.name, ok: false, error };
      // Stagger member starts so accounts do not act in lockstep from the
      // same machine (borrowed from wake-task scheduling in multi-account
      // managers); members still run in parallel once started.
      const staggerMs = index === 0 ? 0 : Math.min(15000, index * 900 + Math.random() * 900);
      if (staggerMs > 0) await new Promise((resolve) => setTimeout(resolve, staggerMs));
      const result = await runMember(account, promptFor(account), wait);
      progress({ phase: result.ok ? 'done' : 'error', id: account.id, name: account.name, error: result.error || '' });
      return result;
    }));

    progress({ phase: 'finished', total: results.length });
    return { prompt: cleanPrompt, results };
  }

  async function send({ id, prompt } = {}) {
    const { account, error } = await prepareAccount(id);
    if (error) return { id, name: account.name, ok: false, error };
    const cleanPrompt = clampPrompt(prompt);
    if (!cleanPrompt) return { id, name: account.name, ok: false, error: '没有可发送的内容' };
    const probe = await waitForComposer(id);
    if (!probe) {
      return { id, name: account.name, ok: false, error: '没有找到输入框，请确认已登录且停留在 muse.ai 对话页' };
    }
    const wc = windows.getWebContents(id);
    if (!wc || wc.isDestroyed()) return { id, name: account.name, ok: false, error: '账号页面已关闭' };
    let sent = null;
    try {
      sent = await sendPromptViaAnyPath(wc, cleanPrompt);
    } catch (err) {
      return { id, name: account.name, ok: false, error: `发送失败：${err.message}` };
    }
    if (!sent || !sent.ok) {
      return { id, name: account.name, ok: false, error: '无法把内容写入输入框' };
    }
    progress({ phase: 'sent', id, name: account.name });
    return { id, name: account.name, ok: true, clicked: Boolean(sent.clicked) };
  }

  async function turn({ id, prompt, timeoutMs } = {}) {
    const { account, error } = await prepareAccount(id);
    if (error) return { id, name: account.name, ok: false, error };
    const cleanPrompt = clampPrompt(prompt);
    if (!cleanPrompt) return { id, name: account.name, ok: false, error: '本轮提示词为空' };
    const wait = Math.min(5 * 60 * 1000, Math.max(30 * 1000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
    return runMember(account, cleanPrompt, wait);
  }

  return { broadcast, send, turn };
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
