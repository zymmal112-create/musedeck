'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { mediaUrlFor } = require('./lib/mediaProtocol');
const { hasHandoff } = require('./lib/chatroom');

const MAX_MEMBERS = 12;
// Routine turns are compact (~1.5k chars); the larger ceiling only covers the
// one-time skill install message + first task card.
const MAX_PROMPT = 6000;
const MAX_MEDIA_BYTES = 48 * 1024 * 1024;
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

// Reference attachments live in the composer chrome. Muse keeps a removed
// attachment's node in the DOM while its exit animation plays (and sometimes
// leaves a height:0 wrapper behind), so probes only count chips that are
// still genuinely visible.
const ATTACHMENT_INPUT_SELECTORS = [
  '[data-hatch-composer-chrome] input[type="file"]',
  'input[type="file"]',
];

const ATTACHMENT_REMOVE_SELECTORS = [
  'button[aria-label="移除附件"]',
  'button[aria-label*="Remove attachment" i]',
  'button[title*="移除附件"]',
  'button[aria-label*="移除附件"]',
  'button[aria-label*="移除文件"]',
];

const ASSISTANT_SELECTORS = [
  '[data-message-author-role="assistant"]',
  '[data-testid*="assistant" i]',
  '[data-role="assistant"]',
  '[data-author-role="assistant"]',
];

const USER_SELECTORS = [
  '[data-message-author-role="user"]',
  '[data-testid*="user-message" i]',
  '[data-role="user"]',
  '[data-author-role="user"]',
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

function isMusePageUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return false;
    return url.hostname === 'muse.ai' || url.hostname.endsWith('.muse.ai');
  } catch {
    return false;
  }
}

function jsString(value) {
  return JSON.stringify(value).replace(/[<>\u2028\u2029]/g, (char) => (
    `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  ));
}

function buildInjectionScript(prompt) {
  return `(() => {
  if (!/^https:\\/\\/([a-z0-9-]+\\.)*muse\\.ai(?:\\/|$)/i.test(location.href)) {
    return { ok: false, reason: 'not-muse' };
  }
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
        // Only one send gesture is ever dispatched. If the composer has not
        // cleared, report that instead of pressing Enter a second time:
        // dispatch cannot be cancelled, so a retry could duplicate the message.
        const value = readValue();
        resolve({
          ok: true,
          clicked,
          cleared: !value || value.trim().length === 0 || value.trim() !== prompt.trim(),
          composer: tag,
        });
      }, 1500);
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
  if (!/^https:\\/\\/([a-z0-9-]+\\.)*muse\\.ai(?:\\/|$)/i.test(location.href)) {
    return { ok: false, reason: 'not-muse' };
  }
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

function buildAttachStateScript() {
  return `(() => {
  if (!/^https:\\/\\/([a-z0-9-]+\\.)*muse\\.ai(?:\\/|$)/i.test(location.href)) {
    return { ok: false, reason: 'not-muse', url: location.href, count: 0, items: [], names: [], hasInput: false };
  }
  const removeSelectors = ${jsString(ATTACHMENT_REMOVE_SELECTORS)};
  const inputSelectors = ${jsString(ATTACHMENT_INPUT_SELECTORS)};
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    let node = el;
    while (node && node.nodeType === 1) {
      if (node === document.documentElement) break;
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      if (Number(style.opacity) === 0) return false;
      if (node.style && (node.style.height === '0px' || node.style.maxHeight === '0px')) return false;
      if (node !== el && (style.overflow === 'hidden' || style.overflow === 'clip'
        || style.overflowY === 'hidden' || style.overflowY === 'clip')) {
        const box = node.getBoundingClientRect();
        if (box.height < 2 || box.width < 2) return false;
      }
      node = node.parentElement;
    }
    const rect = el.getBoundingClientRect();
    return rect.width >= 4 && rect.height >= 4;
  };
  const buttons = [];
  const seen = new Set();
  for (const selector of removeSelectors) {
    let nodes = [];
    try { nodes = Array.from(document.querySelectorAll(selector)); } catch { continue; }
    for (const node of nodes) {
      if (seen.has(node)) continue;
      if (!visible(node)) continue;
      seen.add(node);
      buttons.push(node);
    }
  }
  const describe = (btn) => {
    let name = '';
    let kind = 'file';
    let node = btn.parentElement;
    for (let depth = 0; depth < 5 && node && node !== document.body; depth += 1) {
      const img = typeof node.querySelector === 'function' ? node.querySelector('img[alt]') : null;
      if (img && img.getAttribute('alt')) {
        name = img.getAttribute('alt');
        kind = 'image';
        break;
      }
      const video = typeof node.querySelector === 'function' ? node.querySelector('video') : null;
      if (video) kind = 'video';
      const text = String(node.innerText || '').replace(/\\s+/g, ' ').trim();
      if (text && text.length <= 160) {
        name = text;
        if (/\\.(mp4|mov|webm|mkv|m4v|avi)(\\s|$)/i.test(text)) kind = 'video';
        else if (/\\.(png|jpe?g|webp|gif|bmp|avif)(\\s|$)/i.test(text)) kind = 'image';
        break;
      }
      node = node.parentElement;
    }
    try { btn.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch {}
    const rect = btn.getBoundingClientRect();
    return {
      name: String(name || '').slice(0, 160),
      kind,
      x: Math.round((rect.left + rect.width / 2) * 100) / 100,
      y: Math.round((rect.top + rect.height / 2) * 100) / 100,
    };
  };
  const items = buttons.map(describe);
  let hasInput = false;
  for (const selector of inputSelectors) {
    let nodes = [];
    try { nodes = Array.from(document.querySelectorAll(selector)); } catch { continue; }
    if (nodes.some((node) => !node.disabled)) { hasInput = true; break; }
  }
  return {
    ok: true,
    url: location.href,
    count: items.length,
    items,
    names: items.map((item) => item.name).filter(Boolean),
    hasInput,
  };
})()`;
}

function buildStopScript() {
  return `(() => {
  if (!/^https:\\/\\/([a-z0-9-]+\\.)*muse\\.ai(?:\\/|$)/i.test(location.href)) {
    return { clicked: false, reason: 'not-muse' };
  }
  const selectors = ${jsString(['button[data-testid="hatch-composer-stop-button"]', ...STOP_SELECTORS])};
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
    const hit = nodes.filter((node) => visible(node) && !node.disabled).pop();
    if (hit) {
      try { hit.click(); } catch {}
      return { clicked: true };
    }
  }
  return { clicked: false };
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
  const userSelectors = ${jsString(USER_SELECTORS)};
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
  let lastStructuredAssistant = null;
  let lastAssistantNode = null;
  const assistantTail = [];
  let tailSeq = 0;
  let usedStructuredAssistant = false;
  const documentOrderAfter = (node, reference) => {
    if (!node || !reference) return true;
    try { return Boolean(reference.compareDocumentPosition(node) & 4); } catch { return true; }
  };
  for (const selector of assistantSelectors) {
    let nodes = [];
    try { nodes = Array.from(document.querySelectorAll(selector)); } catch { continue; }
    for (const node of nodes) {
      if (seen.has(node)) continue;
      seen.add(node);
      const text = (node.innerText || '').trim();
      if (text) {
        messages.push(text);
        if (documentOrderAfter(node, lastStructuredAssistant)) {
          lastStructuredAssistant = node;
          lastAssistantNode = node;
        }
        assistantTail.push({ seq: tailSeq++, node, text });
        usedStructuredAssistant = true;
      }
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
  const isUserLabel = (text) => /^(You|User message|用户消息|你|您)[:：]?\\s*$/.test(text.trim())
    || /^(User message|用户消息|你|您)[:：]\\s*/.test(text);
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
        lastAssistantNode = child;
        assistantTail.push({ seq: childIndex, node: child, text: bodies[bodies.length - 1] });
        continue;
      }
      if (labels.some(isUserLabel)) {
        lastUserChildIndex = childIndex;
        continue;
      }
      const text = (child.innerText || '').trim();
      if (!text) {
        // A generated video often lands in its own bubble that holds only a
        // poster <img> (blob:) and no text. Keep the node in the reply tail so
        // the artifact is captured; otherwise the next station reports the
        // video as missing.
        let hasMedia = false;
        try {
          hasMedia = Boolean(
            (typeof child.querySelectorAll === 'function')
            && (child.querySelectorAll('video').length || child.querySelectorAll('img').length),
          );
        } catch {}
        if (hasMedia) assistantTail.push({ seq: childIndex, node: child, text: '' });
        continue;
      }
      if (text.length < 32 && /^(\\d{1,2}:\\d{2}|[A-Z][a-z]{2,8} \\d{1,2}|\\d{4}年)/.test(text)) continue;
      const cleaned = stripLabel(text).trim();
      if (cleaned) {
        // Muse splits a video reply into short bubbles ("成片：本次新生成…",
        // "视频时长：0:10", final report). They are all part of the reply;
        // dropping short rows lost the video caption and its poster.
        logMessages.push(cleaned);
        lastAssistantChildIndex = childIndex;
        lastAssistantNode = child;
        assistantTail.push({ seq: childIndex, node: child, text: cleaned });
      }
    }
  }
  // A reply only counts when its wrapper sits after the latest user
  // wrapper in the thread; otherwise a still-loading thread's greeting
  // (rendered after the baseline snapshot) masquerades as the reply.
  let afterUser = logMessages.length ? lastAssistantChildIndex > lastUserChildIndex : true;
  let labeledFound = false;
  if (logMessages.length) {
    messages.length = 0;
    for (const text of logMessages) messages.push(text);
  } else {
    // The role=log walk was not available (or its children were not
    // classifiable). Fall back to the sr-only labels, but keep the same
    // "must come after the latest user message" guard by comparing label
    // positions in document order.
    const labelNodes = Array.from(document.querySelectorAll('span.sr-only, [class*="sr-only"]'));
    const labeled = [];
    let lastAssistantLabelIndex = -1;
    let lastUserLabelIndex = -1;
    for (let index = 0; index < labelNodes.length; index += 1) {
      const text = labelNodes[index].textContent || '';
      const bodies = labelBodies([text]);
      if (bodies.length) {
        for (const body of bodies) labeled.push(body);
        lastAssistantLabelIndex = index;
      } else if (isUserLabel(text)) {
        lastUserLabelIndex = index;
      }
    }
    if (labeled.length) {
      labeledFound = true;
      messages.length = 0;
      for (const text of labeled) messages.push(text);
      afterUser = lastAssistantLabelIndex > lastUserLabelIndex;
    }
  }
  if (!logMessages.length && !labeledFound && usedStructuredAssistant) {
    let lastStructuredUser = null;
    for (const selector of userSelectors) {
      let nodes = [];
      try { nodes = Array.from(document.querySelectorAll(selector)); } catch { continue; }
      for (const node of nodes) {
        if (documentOrderAfter(node, lastStructuredUser)) lastStructuredUser = node;
      }
    }
    afterUser = Boolean(
      lastStructuredUser
      && lastStructuredAssistant
      && documentOrderAfter(lastStructuredAssistant, lastStructuredUser),
    );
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
  // Media attached to the reply (generated video/image artifacts): the
  // dashboard only shows text, so surface kind/duration/size plus a small
  // poster thumbnail. Blob media is thumbnailed via canvas; remote files
  // keep their http(s) src so the card can open them.
  const extractMedia = (roots) => {
    const out = [];
    const rootList = (Array.isArray(roots) ? roots : [roots]).filter((r) => r && typeof r.querySelectorAll === 'function');
    if (!rootList.length) return out;
    const push = (item) => { if (out.length < 3) out.push(item); };
    const readDuration = (text) => {
      const m = String(text || '').match(/(?:视频时长|Video duration|时长)[：:]\\s*(\\d{1,2}):(\\d{2})/);
      if (m) {
        const d = Number(m[1]) * 60 + Number(m[2]);
        if (d > 0 && d <= 600) return d;
      }
      return 0;
    };
    // Real Muse video cards render as [data-hatch-video-wrapper] (role=button)
    // with aria-label filename, a sr-only/badge duration and, once the
    // gateway resolves the file, data-hatch-video-src (blob: or https:) and
    // data-hatch-video-poster. When the file is still loading or missing the
    // src attribute is absent, so the wrapper itself must produce the item.
    const reactVideoSources = (el) => {
      const found = [];
      const seen = new Set();
      let visited = 0;
      const add = (value, key) => {
        if (typeof value !== 'string' || !value || value.length > 4096) return;
        if (/^data:|^javascript:/i.test(value)) return;
        if (key && /poster|thumb|image|avatar|icon|preview/i.test(key)) return;
        // Skip aria labels, bare filenames and prose: every real candidate is
        // a URL/path (contains "/") without whitespace.
        if (/\\s/.test(value) || value.indexOf('/') === -1) return;
        const isVideoExt = /\\.(mp4|webm|mov|m4v)(\\?|#|$)/i.test(value);
        const isVideoApi = /\\/api\\/(video-proxy|session\\/fileserver-read|videos?\\/)/i.test(value);
        const isPath = /^sandbox:\\/\\//i.test(value) || /^\\/?workspace\\//i.test(value);
        const isBlob = /^blob:/i.test(value);
        const isHttp = /^https?:\\/\\//i.test(value);
        if (!(isVideoExt || isVideoApi || isPath || isBlob || (isHttp && isVideoApi))) return;
        if (isHttp && !isVideoExt && !isVideoApi) return;
        if (found.indexOf(value) === -1) found.push(value);
      };
      const visit = (value, depth, keyHint) => {
        if (value === null || value === undefined || depth > 5 || visited > 400 || found.length >= 8) return;
        if (typeof value === 'string') { add(value, keyHint); return; }
        if (typeof value !== 'object') return;
        if (seen.has(value)) return;
        seen.add(value);
        visited += 1;
        let keys = [];
        try { keys = Object.keys(value); } catch { return; }
        for (const key of keys) {
          if (key === 'return' || key === 'alternate' || key === 'stateNode' || key === '_owner'
            || key === 'ownerDocument' || key === 'owner' || key === 'children'
            || key === 'child' || key === 'sibling') continue;
          let child;
          try { child = value[key]; } catch { continue; }
          if (typeof child === 'string') add(child, key);
          else if (child && typeof child === 'object') visit(child, depth + 1, key);
          if (found.length >= 8) return;
        }
      };
      let node = el;
      for (let up = 0; node && up < 6 && found.length < 8; up += 1) {
        let keys = [];
        try { keys = Object.keys(node); } catch { break; }
        for (const key of keys) {
          if (!/^__react(Fiber|Props|InternalInstance)\\$/.test(key)) continue;
          let value = null;
          try { value = node[key]; } catch { continue; }
          if (key.indexOf('__reactProps') === 0) {
            visit(value, 0, 'props');
          } else {
            let fiber = value;
            for (let hops = 0; fiber && hops < 25 && found.length < 8; hops += 1) {
              try {
                visit(fiber.memoizedProps, 0, 'fiber');
                fiber = fiber.return;
              } catch { break; }
            }
          }
        }
        node = node.parentElement || null;
      }
      return found;
    };
    const canvasThumb = (sourceEl, sw, sh) => {
      try {
        if (!sw || !sh || typeof document.createElement !== 'function') return '';
        const w = Math.min(320, sw);
        const h = Math.max(1, Math.round(w * sh / sw));
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (!ctx) return '';
        ctx.drawImage(sourceEl, 0, 0, w, h);
        return c.toDataURL('image/jpeg', 0.7);
      } catch { return ''; }
    };
    for (const root of rootList) {
      try {
        let wrappers = [];
        try { wrappers = Array.from(root.querySelectorAll('[data-hatch-video-wrapper]')); } catch {}
        try {
          if (root && typeof root.matches === 'function' && root.matches('[data-hatch-video-wrapper]')) {
            wrappers.unshift(root);
          }
        } catch {}
        for (const wrapper of wrappers.slice(0, 3)) {
          if (out.length >= 3) break;
          const attr = (name) => {
            try { return wrapper.getAttribute ? (wrapper.getAttribute(name) || '') : ''; } catch { return ''; }
          };
          const attrSrc = attr('data-hatch-video-src');
          const attrPoster = attr('data-hatch-video-poster');
          const ready = attr('data-hatch-video-ready') === 'true';
          const aria = attr('aria-label');
          const wrapperText = (wrapper.innerText || '') + ' ' + (wrapper.textContent || '');
          let duration = readDuration(wrapperText) || readDuration(lastText);
          if (!duration) {
            const badge = wrapperText.match(/(?:^|\\s)(\\d{1,2}):(\\d{2})(?:\\s|$)/);
            if (badge) {
              const d = Number(badge[1]) * 60 + Number(badge[2]);
              if (d > 0 && d <= 600) duration = d;
            }
          }
          const nameMatch = aria.replace(/^(?:打开动画视频|查看|Open video|Video player|视频播放器)\\s*/i, '').trim()
            .match(/([^\\s"'\\\\/]+\\.(?:mp4|webm|mov|m4v))(?=$|[?#\\s"'])/i);
          const filename = nameMatch ? nameMatch[1] : '';
          const candidates = reactVideoSources(wrapper);
          let poster = /^(https?:|data:image\\/)/i.test(attrPoster) ? attrPoster : '';
          let posterBlob = /^blob:/i.test(attrPoster) ? attrPoster : '';
          if (!poster && !posterBlob) {
            try {
              const img = wrapper.querySelector('img');
              if (img) {
                const isrc = img.currentSrc || img.src || '';
                if (/^https?:|^data:image\\//i.test(isrc)) poster = isrc;
                else if (/^blob:/i.test(isrc)) {
                  const thumb = canvasThumb(img, img.naturalWidth, img.naturalHeight);
                  if (thumb) poster = thumb;
                  posterBlob = isrc;
                }
              }
            } catch {}
          }
          const directBlob = /^blob:/i.test(attrSrc) ? attrSrc : '';
          const directSrc = /^https?:/i.test(attrSrc) ? attrSrc : '';
          const token = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
          let tagged = false;
          try {
            if (typeof wrapper.setAttribute === 'function') {
              wrapper.setAttribute('data-musedeck-video-cover', token);
              tagged = true;
            }
          } catch {}
          const item = {
            kind: 'video',
            duration: duration || 0,
            width: 0,
            height: 0,
            src: directSrc,
            blob: directBlob,
            poster: poster || posterBlob || '',
            filename: filename || '',
            sources: candidates.slice(0, 6),
            ready: ready || Boolean(directBlob || directSrc),
            coverToken: tagged ? token : '',
            museVideo: true,
          };
          if (posterBlob) item.coverBlob = posterBlob;
          if (!item.blob && !item.src) item.posterOnly = true;
          push(item);
        }
      } catch {}
      try {
        for (const video of Array.from(root.querySelectorAll('video'))) {
          let rawSrc = video.currentSrc || video.src || '';
          if (!rawSrc && typeof video.querySelector === 'function') {
            try {
              const source = video.querySelector('source[src]');
              if (source) rawSrc = source.src || source.getAttribute('src') || '';
            } catch {}
          }
          let posterAttr = '';
          try {
            const attr = video.poster || (typeof video.getAttribute === 'function' ? video.getAttribute('poster') : '') || '';
            if (/^(https?:|data:image\\/)/i.test(attr)) posterAttr = attr;
          } catch {}
          const videoSrc = /^https?:/i.test(rawSrc) ? rawSrc : '';
          const videoBlob = /^blob:/i.test(rawSrc) ? rawSrc : '';
          const duplicate = out.some((o) => o && ((videoSrc && o.src === videoSrc) || (videoBlob && o.blob === videoBlob)));
          if (duplicate) continue;
          const canvas = video.readyState >= 2 && video.videoWidth && video.videoHeight
            ? canvasThumb(video, video.videoWidth, video.videoHeight)
            : '';
          push({
            kind: 'video',
            duration: Number.isFinite(video.duration) ? Math.round(video.duration * 10) / 10 : 0,
            width: video.videoWidth || 0,
            height: video.videoHeight || 0,
            src: videoSrc,
            blob: videoBlob,
            poster: canvas || posterAttr,
          });
        }
      } catch {}
      if (out.length >= 3) break;
    }
    if (!out.length) {
      for (const root of rootList) {
        try {
          const imgs = Array.from(root.querySelectorAll('img')).filter((img) => {
            try {
              const r = img.getBoundingClientRect ? img.getBoundingClientRect() : { width: 0, height: 0 };
              return r.width * r.height >= 8000;
            } catch { return false; }
          });
          let lastImg = null;
          let lastItem = null;
          for (const img of imgs.slice(0, 3)) {
            const src = img.currentSrc || img.src || '';
            const thumb = /^https?:|^data:/i.test(src) ? src : canvasThumb(img, img.naturalWidth, img.naturalHeight);
            if (thumb) {
              const before = out.length;
              push({
                kind: 'image',
                src: /^https?:/i.test(src) || src.startsWith('data:image/') ? src : '',
                blob: src.startsWith('blob:') ? src : '',
                thumb,
              });
              if (out.length > before) {
                lastImg = img;
                lastItem = out[out.length - 1];
              }
            }
          }
          // A generated video usually mounts as a poster thumbnail with a
          // duration badge (or a "Video duration: m:ss" caption bubble);
          // relabel that thumbnail as the video it represents. The thumbnail
          // bytes are only the cover, never the video: keep them in
          // coverBlob/poster, mark posterOnly, and let persistence reveal the
          // real <video> source (click → blob:/https URL) and save the file.
          if (lastItem && lastItem.kind === 'image') {
            const text = root.innerText || '';
            const joinedText = String(lastText || '');
            const badge = text.match(/Video duration[：:]\\s*(\\d{1,2}):(\\d{2})/)
              || text.match(/视频时长[：:]\\s*(\\d{1,2}):(\\d{2})/)
              || text.match(/时长[：:]\\s*(\\d{1,2}):(\\d{2})/)
              || joinedText.match(/视频时长[：:]\\s*(\\d{1,2}):(\\d{2})/);
            if (badge) {
              const duration = Number(badge[1]) * 60 + Number(badge[2]);
              if (duration > 0 && duration <= 120) {
                const item = lastItem;
                const token = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
                let tagged = false;
                try {
                  if (lastImg && typeof lastImg.setAttribute === 'function') {
                    lastImg.setAttribute('data-musedeck-video-cover', token);
                    tagged = true;
                  }
                } catch {}
                item.coverBlob = item.blob || '';
                item.coverToken = tagged ? token : '';
                item.blob = '';
                item.src = '';
                item.kind = 'video';
                item.duration = duration;
                item.poster = item.thumb || '';
                item.posterOnly = true;
              }
            }
          }
        } catch {}
        if (out.length >= 3) break;
      }
    }
    try {
      for (const root of rootList) {
        for (const a of Array.from(root.querySelectorAll('a[href]'))) {
          const href = a.href || '';
          if (!/(\\.mp4|download|storage)/i.test(href)) continue;
          push({
            kind: 'file',
            name: (((a.innerText || '').trim() || href.split('/').pop() || '视频文件')).slice(0, 120),
            src: href,
          });
        }
        if (out.length >= 3) break;
      }
    } catch {}
    return out;
  };
  // A media reply is often split across bubbles: [artifact][report][short
  // handoff]. Collect text and media from every assistant bubble after the
  // latest user bubble and join their texts (capped), so reports attached
  // to a generated file are not lost behind the final handoff line.
  let mediaRoots = [];
  let lastText = messages.length ? messages[messages.length - 1] : '';
  if (logMessages.length) {
    const tail = assistantTail.filter((entry) => entry.seq > lastUserChildIndex);
    mediaRoots = tail.slice(-6).map((entry) => entry.node);
    if (tail.length >= 2) {
      const joined = tail.map((entry) => entry.text).filter(Boolean).join('\\n');
      if (joined.length > 1200) {
        lastText = joined.slice(0, 700) + '\\n…\\n' + joined.slice(-400);
      } else if (joined) {
        lastText = joined;
      }
    }
  } else {
    mediaRoots = assistantTail.slice(-6).map((entry) => entry.node);
  }
  if (!mediaRoots.length && lastAssistantNode) mediaRoots = [lastAssistantNode];
  let media = [];
  try { media = extractMedia(mediaRoots); } catch { media = []; }
  return {
    count: messages.length,
    last: lastText,
    afterUser,
    stop,
    listText,
    media,
    url: location.href,
    title: document.title,
  };
})()`;
}

// executeJavaScript can hang indefinitely on a page that never got to
// render (hidden-from-start views); never let one probe stall a turn.
function execWithTimeout(wc, script, timeoutMs = 8000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('页面脚本执行超时')), timeoutMs);
    timer.unref?.();
  });
  const run = Promise.resolve().then(() => wc.executeJavaScript(script, true));
  return Promise.race([run, timeout]).finally(() => clearTimeout(timer));
}

async function waitForSendConfirmed(wc, prompt, timeoutMs = 1500) {
  const expected = String(prompt || '').trim();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!wc || wc.isDestroyed()) return false;
    const value = await execWithTimeout(wc, buildComposerValueScript(), 4000).catch(() => null);
    if (typeof value !== 'string') return false;
    const current = value.trim();
    if (!current || current !== expected) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

function ensureDebugger(wc) {
  if (!wc || wc.isDestroyed()) return false;
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    return true;
  } catch {
    return false;
  }
}

function cdpSender(wc, timeoutMs = 10000) {
  const dbg = wc.debugger;
  return (method, params) => {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`CDP 命令超时 ${method}`)), timeoutMs);
      timer.unref?.();
    });
    const run = Promise.resolve().then(() => dbg.sendCommand(method, params));
    return Promise.race([run, timeout]).finally(() => clearTimeout(timer));
  };
}

// Click each visible attachment chip's remove button with real mouse events
// until none remain. Leftover nodes in Muse's exit-animation wrappers are
// filtered out by buildAttachStateScript, so they do not block this loop.
async function clearVisibleAttachmentsViaCdp(wc, sendCmd, { timeoutMs = 6000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let state = null;
  while (Date.now() < deadline) {
    state = await execWithTimeout(wc, buildAttachStateScript(), 6000).catch(() => null);
    if (!state || !state.ok) return { ok: false, reason: (state && state.reason) || 'probe-failed', count: 0 };
    if (state.count === 0) return { ok: true, count: 0 };
    const target = state.items[0];
    if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.y)) {
      return { ok: false, reason: 'no-target', count: state.count };
    }
    await sendCmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y, button: 'none' }).catch(() => {});
    await sendCmd('Input.dispatchMouseEvent', {
      type: 'mousePressed', x: target.x, y: target.y, button: 'left', clickCount: 1,
    }).catch(() => {});
    await sendCmd('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x: target.x, y: target.y, button: 'left', clickCount: 1,
    }).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  state = await execWithTimeout(wc, buildAttachStateScript(), 6000).catch(() => state);
  if (state && state.ok && state.count === 0) return { ok: true, count: 0 };
  return { ok: false, reason: 'attachments-stuck', count: state && state.ok ? state.count : -1 };
}

// Inject reference files into Muse's hidden composer file input via CDP
// DOM.setFileInputFiles, then wait until every file shows up as a visible
// attachment chip before any text is typed or sent.
async function attachFilesViaCdp(wc, files) {
  const list = (Array.isArray(files) ? files : []).filter((item) => typeof item === 'string' && item);
  if (!list.length) return { ok: true, count: 0 };
  if (!wc || wc.isDestroyed()) return { ok: false, reason: 'window-closed' };
  if (!ensureDebugger(wc)) return { ok: false, reason: 'cdp-unavailable' };
  if (!isMusePageUrl(wc.getURL())) return { ok: false, reason: 'not-muse' };
  const sendCmd = cdpSender(wc);
  const cleared = await clearVisibleAttachmentsViaCdp(wc, sendCmd, { timeoutMs: 6000 });
  if (!cleared.ok) return { ok: false, reason: cleared.reason, count: cleared.count };
  const state = await execWithTimeout(wc, buildAttachStateScript(), 6000).catch(() => null);
  if (!state || !state.ok) return { ok: false, reason: (state && state.reason) || 'probe-failed' };
  if (!state.hasInput) return { ok: false, reason: 'file-input-missing' };
  await sendCmd('DOM.enable').catch(() => {});
  let objectId = '';
  try {
    const evaluated = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
  const selectors = ${jsString(ATTACHMENT_INPUT_SELECTORS)};
  for (const selector of selectors) {
    let nodes = [];
    try { nodes = Array.from(document.querySelectorAll(selector)); } catch { continue; }
    const input = nodes.filter((node) => !node.disabled).pop();
    if (input) {
      try { input.value = ''; } catch {}
      return input;
    }
  }
  return null;
})()`,
      returnByValue: false,
    });
    objectId = evaluated && evaluated.result && evaluated.result.objectId ? evaluated.result.objectId : '';
  } catch {
    objectId = '';
  }
  if (!objectId) return { ok: false, reason: 'file-input-missing' };
  try {
    await sendCmd('DOM.setFileInputFiles', { files: list, objectId });
  } catch (err) {
    return { ok: false, reason: 'attach-failed', detail: err && err.message };
  }
  // React handles the change event asynchronously; wait until the visible
  // chip count matches the number of files requested.
  const deadline = Date.now() + 12000;
  let last = null;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    last = await execWithTimeout(wc, buildAttachStateScript(), 6000).catch(() => last);
    if (last && last.ok && last.count === list.length) {
      return { ok: true, count: last.count, names: last.names };
    }
    if (last && last.ok && last.count > list.length) break;
  }
  const got = last && last.ok ? last.count : -1;
  // Never leave unexpected chips behind for the next send.
  await clearVisibleAttachmentsViaCdp(wc, sendCmd, { timeoutMs: 4000 }).catch(() => {});
  return { ok: false, reason: 'attach-mismatch', count: got, expected: list.length };
}

function describeAttachFailure(result) {
  const reason = result && result.reason;
  if (reason === 'cdp-unavailable') return '无法附加参考素材：页面调试接口不可用，未发送消息';
  if (reason === 'file-input-missing') return 'Muse 页面没有找到附件上传入口，请确认已登录并停留在对话页';
  if (reason === 'attach-mismatch') {
    const got = result.count >= 0 ? result.count : '未知';
    return `参考素材附加未确认（已显示 ${got}/${result.expected} 个），未发送消息`;
  }
  if (reason === 'attachments-stuck') return 'Muse 输入框里还有旧附件未清理，请先在 Muse 页面手动移除后再试';
  if (reason === 'window-closed') return '账号窗口已关闭，未发送消息';
  if (reason === 'not-muse') return '账号页面已不在 muse.ai，未发送消息';
  return '附加参考素材失败，未发送消息';
}

function buildBlobDownloadScript(blobUrl, filename) {
  return `(() => {
  try {
    const a = document.createElement('a');
    a.href = ${jsString(blobUrl)};
    a.download = ${jsString(filename)};
    a.rel = 'noopener';
    a.style.display = 'none';
    (document.body || document.documentElement).appendChild(a);
    a.click();
    setTimeout(() => { try { a.remove(); } catch {} }, 600);
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: String((err && err.message) || err) };
  }
})()`;
}

function buildBlobFetchScript(blobUrl, maxBytes = MAX_MEDIA_BYTES) {
  return `(async () => {
  try {
    const res = await fetch(${jsString(blobUrl)});
    if (!res.ok) return { ok: false, reason: 'http-' + res.status };
    const declared = Number(res.headers.get('content-length') || 0);
    const limit = ${Number(maxBytes) || 0};
    if (limit > 0 && declared > limit) return { ok: false, reason: 'too-large' };
    const buffer = await res.arrayBuffer();
    if (limit > 0 && buffer.byteLength > limit) return { ok: false, reason: 'too-large' };
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return {
      ok: true,
      mime: res.headers.get('content-type') || '',
      size: bytes.length,
      base64: btoa(binary),
    };
  } catch (err) {
    return { ok: false, reason: String((err && err.message) || err) };
  }
})()`;
}

// Muse renders generated videos as a [data-hatch-video-wrapper] card. Once
// the page gateway resolves the file the wrapper carries data-hatch-video-src
// (blob: or https:) and data-hatch-video-poster; while it is still loading or
// the file is missing the attribute is absent. This script reads those
// attributes directly, clicks the tagged card to open the lightbox (which
// triggers another resolve attempt and mounts a <video>), waits for a new
// fetchable video src / resource entry, scans React props as a backup, and
// closes any player overlay. Path-only candidates (sandbox://, /workspace/…)
// are returned for diagnostics but are not fetchable from the page.
function buildRevealVideoScript(token, waitMs = 5000) {
  return `(async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const token = ${jsString(token || '')};
  const waitMs = ${Math.max(500, Number(waitMs) || 5000)};
  const abs = (value) => {
    if (!value) return '';
    if (/^(blob:|data:)/i.test(value)) return value;
    try { return new URL(value, location.href).href; } catch { return ''; }
  };
  const isFetchable = (value) => /^(blob:|https?:)/i.test(String(value || ''));
  const looksLikeVideo = (value) => {
    if (typeof value !== 'string' || !value || value.length > 4096) return false;
    if (/^data:|^javascript:/i.test(value)) return false;
    return /\\.(mp4|webm|mov|m4v)(\\?|#|$)/i.test(value)
      || /^sandbox:\\/\\//i.test(value)
      || /^\\/?workspace\\//i.test(value)
      || /^blob:/i.test(value)
      || /\\/api\\/(video-proxy|session\\/fileserver-read|videos?\\/)/i.test(value);
  };
  const readVideoSrcs = (root) => {
    const found = [];
    let nodes = [];
    try {
      const scope = root || document;
      nodes = Array.from(scope.querySelectorAll('video'));
    } catch {}
    for (const video of nodes) {
      let src = video.currentSrc || video.src || '';
      if (!src && typeof video.querySelector === 'function') {
        try {
          const source = video.querySelector('source[src]');
          if (source) src = source.src || source.getAttribute('src') || '';
        } catch {}
      }
      if (src) found.push(src);
    }
    return found;
  };
  const readAttrValues = (name) => {
    const found = [];
    try {
      const nodes = Array.from(document.querySelectorAll('[' + name + ']'));
      for (const node of nodes) {
        let value = '';
        try { value = node.getAttribute ? (node.getAttribute(name) || '') : ''; } catch {}
        if (value && found.indexOf(value) === -1) found.push(value);
      }
    } catch {}
    return found;
  };
  const resourceNames = () => {
    try {
      if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') return [];
      return performance.getEntriesByType('resource').map((entry) => entry && entry.name).filter(Boolean);
    } catch { return []; }
  };
  const beforeResources = new Set(resourceNames());
  const el = token && document.querySelector
    ? document.querySelector('[data-musedeck-video-cover="' + token + '"]')
    : null;
  const target = el || (document.querySelector ? document.querySelector('[data-hatch-video-wrapper]') : null);
  // Baseline before any click: unrelated page videos (e.g. Remy's animated
  // avatar blob) and older cards already in the DOM must never be reported as
  // the revealed video.
  const beforeVideoSrcs = new Set(readVideoSrcs().map(abs).filter(Boolean));
  const beforeAttrSrcs = new Set(readAttrValues('data-hatch-video-src').map(abs).filter(Boolean));
  let beforeWrappers = new Set();
  try {
    beforeWrappers = new Set(Array.from(document.querySelectorAll('[data-hatch-video-wrapper]')));
  } catch {}
  const fromReact = [];
  const seen = new Set();
  let visited = 0;
  const reactAdd = (value, key) => {
    if (typeof value !== 'string' || !value || value.length > 4096) return;
    if (/^data:|^javascript:/i.test(value)) return;
    if (key && /poster|thumb|image|avatar|icon|preview/i.test(key)) return;
    if (/\\s/.test(value) || value.indexOf('/') === -1) return;
    if (!looksLikeVideo(value)) return;
    if (/^https?:\\/\\//i.test(value) && !/\\.(mp4|webm|mov|m4v)(\\?|#|$)/i.test(value)
      && !/\\/api\\/(video-proxy|videos?\\/)/i.test(value)) return;
    if (fromReact.indexOf(value) === -1) fromReact.push(value);
  };
  const visit = (value, depth, keyHint) => {
    if (value === null || value === undefined || depth > 5 || visited > 500 || fromReact.length >= 6) return;
    if (typeof value === 'string') { reactAdd(value, keyHint); return; }
    if (typeof value !== 'object') return;
    if (seen.has(value)) return;
    seen.add(value);
    visited += 1;
    let keys = [];
    try { keys = Object.keys(value); } catch { return; }
    for (const key of keys) {
      if (key === 'return' || key === 'alternate' || key === 'stateNode' || key === '_owner'
        || key === 'ownerDocument' || key === 'owner' || key === 'children'
        || key === 'child' || key === 'sibling') continue;
      let child;
      try { child = value[key]; } catch { continue; }
      if (typeof child === 'string') reactAdd(child, key);
      else if (child && typeof child === 'object') visit(child, depth + 1, key);
      if (fromReact.length >= 6) return;
    }
  };
  if (target) {
    let node = target;
    for (let up = 0; node && up < 8; up += 1) {
      let keys = [];
      try { keys = Object.keys(node); } catch { break; }
      for (const key of keys) {
        if (!/^__react(Fiber|Props|InternalInstance)\\$/.test(key)) continue;
        let value = null;
        try { value = node[key]; } catch { continue; }
        if (key.indexOf('__reactProps') !== 0) {
          let fiber = value;
          for (let hops = 0; fiber && hops < 30 && fromReact.length < 6; hops += 1) {
            try {
              visit(fiber.memoizedProps, 0, 'fiber');
              fiber = fiber.return;
            } catch { break; }
          }
        } else {
          visit(value, 0, 'props');
        }
      }
      node = node.parentElement || null;
    }
  }
  const collect = () => {
    const all = [];
    const fetchable = [];
    const add = (raw, canFetch) => {
      if (!raw) return;
      const resolved = abs(raw);
      if (!resolved) return;
      if (all.indexOf(resolved) === -1) all.push(resolved);
      if (canFetch && fetchable.indexOf(resolved) === -1) fetchable.push(resolved);
    };
    const targetAttr = (name) => {
      try { return target && target.getAttribute ? (target.getAttribute(name) || '') : ''; } catch { return ''; }
    };
    // 1. The tagged card's own resolved source/video wins.
    const ownSrc = targetAttr('data-hatch-video-src');
    if (ownSrc) add(ownSrc, isFetchable(ownSrc));
    if (target) {
      for (const raw of readVideoSrcs(target)) add(raw, isFetchable(raw));
    }
    // 2. A source attribute that appeared after the click (lightbox wrapper).
    for (const raw of readAttrValues('data-hatch-video-src')) {
      const resolved = abs(raw);
      if (!resolved || resolved === abs(ownSrc)) continue;
      if (!beforeAttrSrcs.has(resolved) || !target) add(raw, isFetchable(raw));
    }
    // 3. Newly mounted videos (lightbox player) or videos inside a video dialog.
    for (const raw of readVideoSrcs()) {
      const resolved = abs(raw);
      if (!resolved) continue;
      if (!beforeVideoSrcs.has(resolved)) add(raw, isFetchable(raw));
    }
    try {
      const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
      for (const dialog of dialogs) {
        if (dialog && dialog.querySelector && dialog.querySelector('[data-hatch-video-wrapper]')) {
          for (const raw of readVideoSrcs(dialog)) add(raw, isFetchable(raw));
        }
      }
    } catch {}
    for (const name of resourceNames()) {
      if (!beforeResources.has(name) && looksLikeVideo(name)) add(name, isFetchable(name));
    }
    for (const raw of fromReact) add(raw, isFetchable(raw));
    return { all, fetchable };
  };
  let state = collect();
  let src = state.fetchable[0] || '';
  if (!src && target) {
    try { if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'center' }); } catch {}
    let clickable = target;
    try { if (typeof target.closest === 'function') clickable = target.closest('button, [role="button"], a') || target; } catch {}
    try {
      if (typeof clickable.click === 'function') clickable.click();
      else if (typeof clickable.dispatchEvent === 'function') clickable.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    } catch {}
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      state = collect();
      src = state.fetchable[0] || '';
      if (src) break;
      await sleep(150);
    }
  }
  // Close any player overlay opened by the click so the next turn can type.
  try {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
  } catch {}
  try {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
    for (const dialog of dialogs) {
      let buttons = [];
      try { buttons = Array.from(dialog.querySelectorAll('button')); } catch { continue; }
      const closer = buttons.find((btn) => {
        let label = '';
        try { label = String((btn.getAttribute && btn.getAttribute('aria-label')) || btn.innerText || '').trim(); } catch {}
        return /^(close|关闭|×|x)$/i.test(label);
      });
      if (closer && typeof closer.click === 'function') { closer.click(); break; }
    }
  } catch {}
  state = collect();
  src = state.fetchable[0] || '';
  const targetPoster = (() => {
    try { return target && target.getAttribute ? (target.getAttribute('data-hatch-video-poster') || '') : ''; } catch { return ''; }
  })();
  const posters = readAttrValues('data-hatch-video-poster');
  const poster = [targetPoster].concat(posters).find((value) => /^(blob:|https?:|data:image)/i.test(value)) || '';
  let ready = false;
  try {
    if (target && target.getAttribute && target.getAttribute('data-hatch-video-ready') === 'true') ready = true;
    const wrappers = Array.from(document.querySelectorAll('[data-hatch-video-wrapper]'));
    ready = ready || wrappers.some((node) => !beforeWrappers.has(node)
      && node.getAttribute && node.getAttribute('data-hatch-video-ready') === 'true');
  } catch {}
  return {
    ok: Boolean(src),
    src,
    poster,
    ready,
    fromReact: fromReact.length > 0,
    candidates: state.all.slice(0, 8),
  };
})()`;
}

function extForMime(mime, kind = 'video') {
  const base = String(mime || '').split(';')[0].trim().toLowerCase();
  if (base === 'video/mp4') return 'mp4';
  if (base === 'video/webm') return 'webm';
  if (base === 'video/quicktime') return 'mov';
  if (base === 'image/jpeg') return 'jpg';
  if (base === 'image/png') return 'png';
  if (base === 'image/webp') return 'webp';
  return kind === 'image' ? 'jpg' : 'mp4';
}

function hasDisplayableMedia(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.kind === 'file') return Boolean(item.src);
  if (item.kind === 'video' && (item.posterOnly || item.museVideo)) {
    // A real Muse video card is still useful evidence when its file is
    // missing: keep duration/filename so the dashboard can say "未捕获".
    return Boolean(item.src || item.thumb || item.poster || item.duration || item.filename);
  }
  return Boolean(item.src || item.thumb || item.poster);
}

function stripBlobFields(media) {
  return (Array.isArray(media) ? media : []).map((item) => {
    if (!item || typeof item !== 'object') return item;
    const copy = { ...item };
    delete copy.blob;
    delete copy.coverBlob;
    delete copy.coverToken;
    if (typeof copy.poster === 'string' && /^blob:/i.test(copy.poster)) delete copy.poster;
    if (typeof copy.thumb === 'string' && /^blob:/i.test(copy.thumb)) delete copy.thumb;
    return copy;
  }).filter(hasDisplayableMedia);
}

async function saveBlobViaDownload(wc, blobUrl, mediaDir, filename, logger) {
  let session = null;
  try { session = wc && wc.session; } catch { session = null; }
  if (!session || typeof session.on !== 'function' || typeof session.removeListener !== 'function') return '';
  const targetPath = path.join(mediaDir, filename);
  let settled = false;
  let timer = null;
  let downloadItem = null;
  let cleanup = () => {};
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const finish = (value) => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    cleanup();
    resolveDone(value);
  };
  const onWillDownload = (_event, item) => {
    if (downloadItem) return;
    let url = '';
    let suggested = '';
    try { url = String(item.getURL ? item.getURL() : ''); } catch { /* ignore */ }
    try { suggested = String(item.getFilename ? item.getFilename() : ''); } catch { /* ignore */ }
    if (url && blobUrl && url !== blobUrl) return;
    if (!url && suggested && suggested !== filename) return;
    downloadItem = item;
    try { item.setSavePath(targetPath); } catch { /* fallthrough to done */ }
    item.once('done', (_e, state) => {
      if (state === 'completed' && fs.existsSync(targetPath)) {
        finish(mediaUrlFor(filename));
      } else {
        try { fs.rmSync(targetPath, { force: true }); } catch { /* ignore */ }
        finish('');
      }
    });
  };
  cleanup = () => {
    try { session.removeListener('will-download', onWillDownload); } catch { /* ignore */ }
  };
  timer = setTimeout(() => finish(''), 8000);
  timer.unref?.();
  session.on('will-download', onWillDownload);
  let clicked = null;
  try {
    clicked = await execWithTimeout(wc, buildBlobDownloadScript(blobUrl, filename), 5000);
  } catch {
    clicked = null;
  }
  if (!clicked || !clicked.ok) {
    finish('');
    return '';
  }
  const saved = await done;
  if (!saved && logger && logger.warn) {
    logger.warn('Muse 视频下载转存失败，保留封面', { filename });
  }
  return saved;
}

// Fetch any blob:/http(s) URL from inside the Muse page (cookies + proxy are
// the page's own). Returns the raw bytes + content-type for the caller to
// validate before writing, so a cover image can never be saved as a video.
async function fetchMediaViaPage(wc, url) {
  let fetched = null;
  try {
    fetched = await execWithTimeout(wc, buildBlobFetchScript(url, MAX_MEDIA_BYTES), 20000);
  } catch {
    fetched = null;
  }
  if (!fetched || !fetched.ok || typeof fetched.base64 !== 'string' || !fetched.base64) {
    return { ok: false, buffer: null, mime: '' };
  }
  let buffer;
  try {
    buffer = Buffer.from(fetched.base64, 'base64');
  } catch {
    return { ok: false, buffer: null, mime: '' };
  }
  if (!buffer.length || buffer.length > MAX_MEDIA_BYTES) return { ok: false, buffer: null, mime: '' };
  return { ok: true, buffer, mime: String(fetched.mime || '') };
}

function mimeAcceptedForKind(mime, kind) {
  const base = String(mime || '').split(';')[0].trim().toLowerCase();
  if (!base) return true;
  if (kind === 'video') return /^(video\/|application\/octet-stream$)/.test(base);
  if (kind === 'image') return base.startsWith('image/');
  return true;
}

function writeMediaBuffer(buffer, mime, mediaDir, baseName, kind, logger) {
  const filename = `${baseName}.${extForMime(mime, kind)}`;
  try {
    fs.writeFileSync(path.join(mediaDir, filename), buffer);
  } catch (err) {
    if (logger && logger.warn) logger.warn('Muse 视频写入失败', { error: err && err.message });
    return '';
  }
  return mediaUrlFor(filename);
}

async function saveBlobViaFetch(wc, blobUrl, mediaDir, baseName, kind, logger) {
  const fetched = await fetchMediaViaPage(wc, blobUrl);
  if (!fetched.ok || !mimeAcceptedForKind(fetched.mime, kind)) return '';
  return writeMediaBuffer(fetched.buffer, fetched.mime, mediaDir, baseName, kind, logger);
}

// Fallback for revealed https video URLs that page-side fetch cannot read
// (cross-origin CDN without CORS): Electron's session.fetch uses the account
// partition (cookies + proxy), so the file still lands on disk.
async function saveVideoViaSessionFetch(wc, url, mediaDir, baseName, kind, logger) {
  let session = null;
  try { session = wc && wc.session; } catch { session = null; }
  if (!session || typeof session.fetch !== 'function') return '';
  let res;
  try {
    res = await session.fetch(url, { credentials: 'include' });
  } catch {
    return '';
  }
  if (!res || !res.ok) return '';
  const header = (name) => {
    try { return res.headers && typeof res.headers.get === 'function' ? (res.headers.get(name) || '') : ''; } catch { return ''; }
  };
  const declared = Number(header('content-length') || 0);
  if (declared > MAX_MEDIA_BYTES) return '';
  const mime = header('content-type');
  if (!mimeAcceptedForKind(mime, kind)) return '';
  let buffer;
  try {
    buffer = Buffer.from(await res.arrayBuffer());
  } catch {
    return '';
  }
  if (!buffer.length || buffer.length > MAX_MEDIA_BYTES) return '';
  return writeMediaBuffer(buffer, mime, mediaDir, baseName, kind, logger);
}

async function saveUrlAsMedia(wc, url, mediaDir, baseName, kind, logger, { allowDownload = false } = {}) {
  if (/^blob:/i.test(url)) {
    const fetched = await fetchMediaViaPage(wc, url);
    if (fetched.ok) {
      if (!mimeAcceptedForKind(fetched.mime, kind)) return '';
      return writeMediaBuffer(fetched.buffer, fetched.mime, mediaDir, baseName, kind, logger);
    }
    if (!allowDownload) return '';
    const fallbackExt = kind === 'image' ? 'jpg' : 'mp4';
    return saveBlobViaDownload(wc, url, mediaDir, `${baseName}.${fallbackExt}`, logger);
  }
  if (!/^https?:/i.test(url)) return '';
  const fetched = await fetchMediaViaPage(wc, url);
  if (fetched.ok) {
    if (!mimeAcceptedForKind(fetched.mime, kind)) return '';
    return writeMediaBuffer(fetched.buffer, fetched.mime, mediaDir, baseName, kind, logger);
  }
  return saveVideoViaSessionFetch(wc, url, mediaDir, baseName, kind, logger);
}

function buildMediaBaseName(accountId, index, stamp) {
  const safeAccount = String(accountId || 'acct').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'acct';
  return `m-${safeAccount}-${stamp}-${index}-${randomUUID().slice(0, 6)}`;
}

async function persistMediaItems({ wc, mediaDir, accountId = 'acct', media, logger, revealTimeoutMs = 8000 }) {
  const list = Array.isArray(media) ? media : [];
  if (!list.length) return media;
  if (!mediaDir) return stripBlobFields(list);
  let dirReady = false;
  const ensureDir = () => {
    if (dirReady) return true;
    try {
      fs.mkdirSync(mediaDir, { recursive: true });
      dirReady = true;
    } catch (err) {
      if (logger && logger.warn) logger.warn('创建媒体目录失败', { error: err && err.message });
    }
    return dirReady;
  };
  const clean = [];
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index];
    if (!item || typeof item !== 'object') continue;
    const copy = { ...item };
    delete copy.blob;
    delete copy.coverBlob;
    delete copy.coverToken;
    const stamp = Date.now().toString(36);
    const baseName = buildMediaBaseName(accountId, index, stamp);
    const directBlob = typeof item.blob === 'string' && /^blob:/i.test(item.blob) ? item.blob : '';
    const directSrc = typeof item.src === 'string' && /^https?:/i.test(item.src) ? item.src : '';
    // A real Muse video card resolves its file before persistence: the wrapper
    // carries data-hatch-video-src (blob:/https:) and extractMedia stores it in
    // blob/src. Save that directly; only fall back to click-to-reveal when the
    // source is still missing (loading, virtualized away, or deleted).
    if (item.kind === 'video' && (directBlob || directSrc)) {
      if (ensureDir() && wc && !wc.isDestroyed()) {
        const saved = await saveUrlAsMedia(wc, directBlob || directSrc, mediaDir, baseName, 'video', logger, { allowDownload: true });
        if (saved) {
          copy.src = saved;
          delete copy.posterOnly;
          const coverBlob = typeof item.coverBlob === 'string' && /^blob:/i.test(item.coverBlob) ? item.coverBlob : '';
          if (coverBlob) {
            const coverUrl = await saveUrlAsMedia(wc, coverBlob, mediaDir, `${baseName}-cover`, 'image', logger);
            if (coverUrl) copy.poster = coverUrl;
          }
        } else if (directSrc) {
          // Keep the remote URL as a playable fallback when download fails.
          copy.src = directSrc;
          delete copy.posterOnly;
        }
      } else if (directSrc) {
        copy.src = directSrc;
        delete copy.posterOnly;
      }
      if (copy.src) {
        clean.push(copy);
        continue;
      }
    }
    // Muse mounts a generated video as a poster <img> / wrapper card with a
    // duration caption; extractMedia keeps that image as the cover and marks
    // posterOnly. Here the cover is saved as an image and the real video
    // source is revealed (click) and saved as the playable video file.
    const posterOnly = item.kind === 'video' && !copy.src;
    if (posterOnly) {
      if (ensureDir() && wc && !wc.isDestroyed()) {
        let coverSaved = false;
        const coverBlob = typeof item.coverBlob === 'string' && /^blob:/i.test(item.coverBlob) ? item.coverBlob : '';
        if (coverBlob) {
          const coverUrl = await saveUrlAsMedia(wc, coverBlob, mediaDir, `${baseName}-cover`, 'image', logger);
          if (coverUrl) {
            copy.poster = coverUrl;
            coverSaved = true;
          }
        }
        const posterBlob = typeof item.poster === 'string' && /^blob:/i.test(item.poster) ? item.poster : '';
        if (!coverSaved && posterBlob) {
          const coverUrl = await saveUrlAsMedia(wc, posterBlob, mediaDir, `${baseName}-cover`, 'image', logger);
          if (coverUrl) {
            copy.poster = coverUrl;
            coverSaved = true;
          }
        }
        if (!copy.poster) copy.poster = item.poster || item.thumb || '';
        let revealed = null;
        try {
          revealed = await execWithTimeout(
            wc,
            buildRevealVideoScript(typeof item.coverToken === 'string' ? item.coverToken : '', revealTimeoutMs),
            Math.max(4000, Number(revealTimeoutMs || 8000) + 3000),
          );
        } catch {
          revealed = null;
        }
        const revealedSrc = revealed && revealed.ok && typeof revealed.src === 'string' ? revealed.src : '';
        let savedVideo = '';
        if (revealedSrc) {
          savedVideo = await saveUrlAsMedia(wc, revealedSrc, mediaDir, baseName, 'video', logger, { allowDownload: true });
        }
        if (!coverSaved && revealed && typeof revealed.poster === 'string' && /^blob:/i.test(revealed.poster)) {
          const coverUrl = await saveUrlAsMedia(wc, revealed.poster, mediaDir, `${baseName}-cover`, 'image', logger);
          if (coverUrl) copy.poster = coverUrl;
        }
        if (savedVideo) {
          copy.src = savedVideo;
          delete copy.posterOnly;
        } else {
          // Never leave a cover image in src: a black <video> is worse than
          // an honest cover card; posterOnly tells the UI the source is missing.
          copy.src = '';
          copy.posterOnly = true;
          if (logger && logger.warn) {
            const candidates = revealed && Array.isArray(revealed.candidates) ? revealed.candidates.slice(0, 4) : [];
            logger.warn('未能捕获 Muse 视频文件，保留封面', { index, revealed: Boolean(revealedSrc), candidates });
          }
        }
      } else {
        copy.src = '';
        copy.posterOnly = true;
        copy.poster = item.poster || item.thumb || '';
      }
      clean.push(copy);
      continue;
    }
    const blobUrl = typeof item.blob === 'string' && /^blob:/i.test(item.blob) ? item.blob : '';
    if (blobUrl && (item.kind === 'video' || item.kind === 'image')) {
      if (ensureDir() && wc && !wc.isDestroyed()) {
        // Page-side fetch is the safest path: it cannot navigate the Muse tab.
        // The download-manager path stays as a fallback when fetch fails.
        const fetched = await fetchMediaViaPage(wc, blobUrl);
        let savedUrl = '';
        if (fetched.ok) {
          if (mimeAcceptedForKind(fetched.mime, item.kind)) {
            savedUrl = writeMediaBuffer(fetched.buffer, fetched.mime, mediaDir, baseName, item.kind, logger);
          }
        } else {
          const fallbackExt = item.kind === 'image' ? 'jpg' : 'mp4';
          savedUrl = await saveBlobViaDownload(wc, blobUrl, mediaDir, `${baseName}.${fallbackExt}`, logger);
        }
        if (savedUrl) {
          copy.src = savedUrl;
        } else if (logger && logger.warn) {
          logger.warn('未能保存 Muse 媒体文件，保留封面', { kind: item.kind, index });
        }
      }
    }
    clean.push(copy);
  }
  return clean.filter(hasDisplayableMedia);
}

function createGroupManager({ windows, getAccount, ensureOpen, onProgress, logger, mediaDir = '' }) {
  async function finalizeMedia(id, media) {
    if (!Array.isArray(media) || !media.length) return media;
    if (!mediaDir) return stripBlobFields(media);
    let wc = null;
    try { wc = windows.getWebContents(id); } catch { wc = null; }
    try {
      const saved = await persistMediaItems({
        wc,
        mediaDir,
        accountId: id,
        media,
        logger,
      });
      const localCount = saved.filter((item) => item && /^musedeck-media:/i.test(item.src || '')).length;
      if (localCount) progress({ phase: 'media', id, count: localCount });
      return saved;
    } catch (err) {
      if (logger && logger.warn) logger.warn('媒体转存异常', { id, error: err && err.message });
      return stripBlobFields(media);
    }
  }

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
          if (probe) {
            lastProbe = probe;
            if (!isMusePageUrl(probe.url)) return probe;
            if (probe.ready) return probe;
          }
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
        if (isMusePageUrl(url)) return true;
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
  // events at the send button. Exactly one send gesture is dispatched (click
  // or Enter); after that a failed confirmation is reported as uncertain and
  // never retried through another path.
  async function typeAndSendViaCdp(wc, prompt) {
    if (!wc || wc.isDestroyed()) return false;
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    } catch {
      return false;
    }
    if (!isMusePageUrl(wc.getURL())) return false;
    const dbg = wc.debugger;
    // A hung renderer never answers CDP commands: bound every command
    // (and the whole typing loop) so a stuck page falls back to the
    // script path instead of hanging the turn forever.
    const sendCmd = (method, params) => {
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`CDP 命令超时 ${method}`)), 10000);
        timer.unref?.();
      });
      const run = Promise.resolve().then(() => dbg.sendCommand(method, params));
      return Promise.race([run, timeout]).finally(() => clearTimeout(timer));
    };
    // Once a send gesture (mouse press/release or Enter) is dispatched, a
    // timeout means its outcome is unknown: never fall back to the script
    // path, because that could send the message twice.
    const sendGestureCmd = async (method, params) => {
      try {
        return await sendCmd(method, params);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        error.uncertainSend = true;
        throw error;
      }
    };
    const deadline = Date.now() + 20000;
    const focus = await execWithTimeout(wc, buildFocusComposerScript(), 8000).catch(() => null);
    if (!focus || !focus.ok) return false;

    for (const chunk of planTyping(prompt)) {
      if (wc.isDestroyed()) return false;
      if (!isMusePageUrl(wc.getURL())) return false;
      if (Date.now() > deadline) throw new Error('CDP 输入超时');
      if (chunk.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, chunk.delayMs));
      await sendCmd('Input.insertText', { text: chunk.text });
    }
    await new Promise((resolve) => setTimeout(resolve, 200 + Math.random() * 250));

    const value = await execWithTimeout(wc, buildComposerValueScript(), 8000).catch(() => null);
    if (typeof value !== 'string' || !value.trim()) return false;
    if (!isMusePageUrl(wc.getURL())) return false;

    const rect = await execWithTimeout(wc, buildSendButtonRectScript(), 8000).catch(() => null);
    if (!isMusePageUrl(wc.getURL())) return false;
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
      if (!isMusePageUrl(wc.getURL())) return false;
      let pressed = false;
      try {
        await sendGestureCmd('Input.dispatchMouseEvent', {
          type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1,
        });
        pressed = true;
        await new Promise((resolve) => setTimeout(resolve, 60 + Math.random() * 50));
        await sendGestureCmd('Input.dispatchMouseEvent', {
          type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1,
        });
      } catch (err) {
        if (err && err.uncertainSend) throw err;
        if (!pressed) throw new Error('鼠标点击失败');
      }
      if (await waitForSendConfirmed(wc, prompt)) return true;
      const error = new Error('CDP 点击发送后未确认输入框清空');
      error.uncertainSend = true;
      throw error;
    }
    // No visible send button: trusted Enter key as the single send gesture.
    if (!isMusePageUrl(wc.getURL())) return false;
    await sendGestureCmd('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
    });
    await sendGestureCmd('Input.dispatchKeyEvent', {
      type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
    });
    if (await waitForSendConfirmed(wc, prompt)) return true;
    const error = new Error('CDP 回车发送后未确认输入框清空');
    error.uncertainSend = true;
    throw error;
  }

  async function sendPromptViaAnyPath(wc, prompt) {
    try {
      if (await typeAndSendViaCdp(wc, prompt)) return { ok: true, clicked: true, via: 'cdp' };
    } catch (err) {
      if (err && err.uncertainSend) return { ok: false, reason: 'send-uncertain' };
      // Only failures before any send gesture reach the script path.
    }
    let injected;
    try {
      injected = await execWithTimeout(wc, buildInjectionScript(prompt), 12000);
    } catch {
      // The script may have dispatched its click/Enter before the timeout or
      // context loss; do not try another path automatically.
      return { ok: false, reason: 'send-uncertain' };
    }
    if (!injected || !injected.ok) {
      return { ok: false, reason: injected && injected.reason };
    }
    if (injected.cleared === false) {
      return { ok: false, reason: 'send-uncertain' };
    }
    return { ok: true, clicked: Boolean(injected.clicked), via: 'script' };
  }

  // Muse models often write the handoff as a bare "下一棒：@ss" line without
  // the literal 【交接】 header. Both forms are a finished station; requiring
  // only the header made every reply look unfinished, which doubled every
  // turn and could interrupt a long video generation with a follow-up.
  async function runMember(account, prompt, timeoutMs, { onSent, expectHandoff = false, attachments = [] } = {}) {
    const id = account.id;
    const files = (Array.isArray(attachments) ? attachments : []).filter((item) => typeof item === 'string' && item);
    const wc = windows.getWebContents(id);
    if (!wc || wc.isDestroyed()) return { id, name: account.name, ok: false, error: '账号窗口已关闭' };

    const probe = await waitForComposer(id);
    if (!probe || !isMusePageUrl(probe.url)) {
      const where = probe && probe.url ? `（页面：${probe.url}）` : '';
      return { id, name: account.name, ok: false, error: `账号页面已不在 muse.ai${where}，未发送消息` };
    }
    if (!probe || !probe.ready) {
      const where = probe && probe.url ? `（页面：${probe.url}）` : '';
      return { id, name: account.name, ok: false, error: `没有找到输入框${where}，请确认已登录且停留在 muse.ai 对话页` };
    }

    let baseline = { count: 0, listText: '' };
    await new Promise((resolve) => setTimeout(resolve, 500));
    try {
      const snapshot = await execWithTimeout(wc, buildCollectScript(), 8000);
      if (snapshot) {
        if (!isMusePageUrl(snapshot.url)) {
          return { id, name: account.name, ok: false, error: '账号页面已离开 muse.ai，未发送消息' };
        }
        baseline = snapshot;
      }
    } catch {
      // baseline is optional
    }

    if (files.length) {
      const attached = await attachFilesViaCdp(wc, files);
      if (!attached.ok) {
        return { id, name: account.name, ok: false, error: describeAttachFailure(attached) };
      }
      progress({ phase: 'attached', id, name: account.name, count: attached.count });
    }

    let sent = null;
    try {
      sent = await sendPromptViaAnyPath(wc, prompt);
    } catch (err) {
      return {
        id,
        name: account.name,
        ok: false,
        error: `发送状态不确定（${err.message}），请先确认消息是否已发出再重试`,
      };
    }
    if (!sent || !sent.ok) {
      if (files.length && !wc.isDestroyed()) {
        try {
          if (ensureDebugger(wc)) await clearVisibleAttachmentsViaCdp(wc, cdpSender(wc), { timeoutMs: 2500 });
        } catch {
          // best effort cleanup only
        }
      }
      return {
        id,
        name: account.name,
        ok: false,
        error: sent && sent.reason === 'composer-missing'
          ? '没有找到输入框，请确认已登录'
          : sent && sent.reason === 'send-uncertain'
            ? '发送状态不确定（页面响应超时），请先确认消息是否已发出再重试'
            : sent && sent.reason === 'not-muse'
              ? '账号页面已不在 muse.ai，未发送消息'
              : '无法把问题写入输入框',
      };
    }

    progress({ phase: 'sent', id, name: account.name });
    if (typeof onSent === 'function') {
      try {
        await onSent();
      } catch (err) {
        if (logger && logger.warn) logger.warn('发送后回调执行失败', { id, error: err && err.message });
      }
    }
    // Muse normally empties the composer once the message is sent, but its
    // exit animation leaves stale nodes behind. Wait for visible chips to
    // clear and remove any that survive so the next turn starts clean.
    if (files.length && !wc.isDestroyed()) {
      const cleanDeadline = Date.now() + 3000;
      let state = null;
      while (Date.now() < cleanDeadline) {
        state = await execWithTimeout(wc, buildAttachStateScript(), 4000).catch(() => state);
        if (state && state.ok && state.count === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      if (state && state.ok && state.count > 0) {
        try {
          if (ensureDebugger(wc)) await clearVisibleAttachmentsViaCdp(wc, cdpSender(wc), { timeoutMs: 3000 });
        } catch {
          // best effort cleanup only
        }
      }
    }
    const started = Date.now();
    let lastText = '';
    let lastChange = Date.now();
    let stable = 0;
    let count = baseline.count;
    let listText = baseline.listText || '';
    let lastMedia = [];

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
      if (snapshot.url && !isMusePageUrl(snapshot.url)) {
        return { id, name: account.name, ok: false, error: '账号页面已离开 muse.ai，回复等待已终止' };
      }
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
        // Pipeline replies are only complete after the 【交接】 block. Muse
        // hides the stop button during web/tool work in some builds, so a
        // short quiet window used to capture the "I'll search now" preamble
        // and stall the chain at the second station. Wait much longer when
        // the handoff marker has not appeared yet.
        // A toonflow action block is also a complete station: MuseDeck will
        // execute it and send the results back, so don't wait out the long
        // handoff quiet window for it.
        const pendingToolCall = /```toonflow/i.test(lastText);
        const quietMs = expectHandoff && !hasHandoff(lastText) && !pendingToolCall ? 12000 : 2600;
        if (Date.now() - lastChange > quietMs) stable += 1;
      }
      if (snapshot.listText) listText = snapshot.listText;
      if (Array.isArray(snapshot.media) && snapshot.media.length) lastMedia = snapshot.media;
      const noReplyYet = !lastText && snapshot.count <= baseline.count;
      // While an explicit stop button is visible the turn is still running,
      // even if the text has been quiet for a while (video generation can
      // spend minutes with no new text). Only stop when the stop button is
      // gone; the caller's timeout remains the hard ceiling.
      if (stable >= 2 && !snapshot.stop) {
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
      const media = lastMedia.length ? await finalizeMedia(id, lastMedia) : lastMedia;
      return {
        id,
        name: account.name,
        ok: true,
        text: lastText,
        count,
        media,
        incomplete: Boolean(expectHandoff && !hasHandoff(lastText) && !/```toonflow/i.test(lastText)),
      };
    }
    const fallback = (listText || '').trim();
    const baselineText = (baseline.listText || '').trim();
    const requiredGrowth = Math.min(40, prompt.trim().length) + 8;
    if (fallback && fallback.length > baselineText.length + requiredGrowth) {
      const media = lastMedia.length ? await finalizeMedia(id, lastMedia) : lastMedia;
      return {
        id,
        name: account.name,
        ok: true,
        text: fallback,
        count,
        estimated: true,
        media,
      };
    }
    return {
      id,
      name: account.name,
      ok: false,
      error: '等待超时，没有识别到回复（可能页面结构已变化或账号未登录）',
    };
  }

  async function turn({ id, prompt, timeoutMs, onSent, expectHandoff = false, attachments = [] } = {}) {
    return enqueueAccountTask(id, async () => {
      const marked = typeof windows.beginAutomation === 'function' && typeof windows.endAutomation === 'function';
      if (marked) windows.beginAutomation(id);
      let renderToken = null;
      try {
        const prepared = await prepareAccount(id);
        const { account, error } = prepared;
        renderToken = prepared.renderToken;
        if (error) return { id, name: account.name, ok: false, error };
        const cleanPrompt = clampPrompt(prompt);
        if (!cleanPrompt) return { id, name: account.name, ok: false, error: '本轮提示词为空' };
        const wait = Math.min(35 * 60 * 1000, Math.max(30 * 1000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
        const files = (Array.isArray(attachments) ? attachments : []).filter((item) => typeof item === 'string' && item);
        return await runMember(account, cleanPrompt, wait, { onSent, expectHandoff, attachments: files });
      } finally {
        if (renderToken && typeof windows.restoreAfterAutomation === 'function') {
          try { windows.restoreAfterAutomation(renderToken); } catch { /* ignore */ }
        }
        if (marked) windows.endAutomation(id);
      }
    });
  }

  // Ask Muse to stop the reply currently being generated on an account page.
  // The waiting turn notices the stop button disappear and finishes with
  // whatever text has streamed so far.
  async function stop(id) {
    const wc = windows.getWebContents(id);
    if (!wc || wc.isDestroyed()) return { ok: false, reason: 'window-closed' };
    try {
      const result = await execWithTimeout(wc, buildStopScript(), 6000);
      if (result && result.clicked) return { ok: true };
      return { ok: false, reason: (result && result.reason) || 'no-stop-button' };
    } catch (err) {
      return { ok: false, reason: String((err && err.message) || err) };
    }
  }

  return { turn, stop };
}

module.exports = {
  createGroupManager,
  buildAttachStateScript,
  buildStopScript,
  attachFilesViaCdp,
  clearVisibleAttachmentsViaCdp,
  describeAttachFailure,
  buildInjectionScript,
  buildComposerProbeScript,
  buildFocusComposerScript,
  buildComposerValueScript,
  buildSendButtonRectScript,
  buildCollectScript,
  buildBlobDownloadScript,
  buildBlobFetchScript,
  buildRevealVideoScript,
  mimeAcceptedForKind,
  extForMime,
  persistMediaItems,
  planTyping,
  clampPrompt,
  isMusePageUrl,
  waitForSendConfirmed,
  MAX_MEMBERS,
  MAX_PROMPT,
};
