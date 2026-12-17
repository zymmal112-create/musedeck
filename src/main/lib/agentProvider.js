'use strict';

const { buildTurnPrompt, buildSystemText } = require('./chatroom');

function trimSlash(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function friendlyError(err) {
  const message = String((err && err.message) || err || '调用失败');
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|aborted/i.test(message)
    || (err && err.cause && ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT'].includes(err.cause.code))) {
    return '连接失败（服务未启动或地址不正确）';
  }
  if (/abort|timeout|timed out/i.test(message)) return '等待超时，没有收到回复';
  return message;
}

function statusError(label, status, detail = '') {
  const suffix = detail ? `：${detail}` : '';
  if (status === 401 || status === 403) return new Error(`${label}返回 ${status}（密钥无效或无权限）${suffix}`);
  if (status === 429) return new Error(`${label}限流（429），请稍后重试或检查额度与密钥${suffix}`);
  if (status === 404) return new Error(`${label}返回 404（地址或模型名不对）${suffix}`);
  return new Error(`${label}返回 ${status}${suffix}`);
}

async function throwForStatus(label, res) {
  let detail = '';
  try {
    const raw = await res.text();
    if (raw) {
      try {
        const data = JSON.parse(raw);
        const message = data && data.error && data.error.message || data && data.message || data && data.detail || '';
        detail = String(message || raw).replace(/\s+/g, ' ').trim().slice(0, 180);
      } catch {
        detail = raw.replace(/\s+/g, ' ').trim().slice(0, 180);
      }
    }
  } catch {
    // ignore body read failures
  }
  throw statusError(label, res.status, detail);
}

function openAiEndpoint(baseUrl) {
  const base = trimSlash(baseUrl);
  if (base.endsWith('/chat/completions')) return base;
  return `${base}/chat/completions`;
}

function extractOpenAiText(data) {
  const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
  const content = choice && choice.message ? choice.message.content : '';
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part;
      return part && typeof part.text === 'string' ? part.text : '';
    }).join('').trim();
  }
  return '';
}

async function executeOpenAi(agent, messages, timeoutMs) {
  const headers = { 'Content-Type': 'application/json' };
  if (agent.apiKey) headers.Authorization = `Bearer ${agent.apiKey}`;
  const res = await fetch(openAiEndpoint(agent.baseUrl), {
    method: 'POST',
    headers,
    body: JSON.stringify({ model: agent.model, messages, stream: false }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) await throwForStatus('接口', res);
  const text = extractOpenAiText(await res.json().catch(() => null));
  if (!text) throw new Error('接口没有返回内容');
  return text;
}

function opencodeApiBase(baseUrl) {
  const base = trimSlash(baseUrl || 'http://127.0.0.1:4096');
  if (base.endsWith('/api/session')) return base.slice(0, -'/session'.length);
  if (base.endsWith('/api')) return base;
  return `${base}/api`;
}

function extractAssistantText(items) {
  const list = Array.isArray(items) ? items.filter((item) => item && item.type === 'assistant') : [];
  if (!list.length) return '';
  const latest = list.reduce((best, item) => {
    const t = Number(item.time && item.time.created) || 0;
    const bt = Number(best.time && best.time.created) || 0;
    return t >= bt ? item : best;
  }, list[0]);
  const parts = Array.isArray(latest.content) ? latest.content : [];
  return parts
    .map((part) => {
      if (!part) return '';
      if (typeof part === 'string') return part;
      if (part.type === 'text' && typeof part.text === 'string') return part.text;
      return '';
    })
    .join('')
    .trim();
}

async function executeOpencode(agent, bundledPrompt, timeoutMs) {
  const base = trimSlash(agent.baseUrl || 'http://127.0.0.1:4096');
  const headers = { 'Content-Type': 'application/json' };
  if (agent.apiKey) {
    headers.Authorization = `Basic ${Buffer.from(`opencode:${agent.apiKey}`).toString('base64')}`;
  }
  const apiBase = opencodeApiBase(base);
  const createRes = await fetch(`${apiBase}/session`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ title: 'MuseDeck' }),
    signal: AbortSignal.timeout(15000),
  });
  if (createRes.status === 404 || createRes.status === 405) {
    // Legacy v1 server: POST /session then synchronous /session/:id/message.
    const legacyCreate = await fetch(`${base}/session`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'MuseDeck' }),
      signal: AbortSignal.timeout(15000),
    }).catch((err) => { throw err; });
    if (!legacyCreate.ok) await throwForStatus('OpenCode 创建会话', legacyCreate);
    const legacySession = await legacyCreate.json().catch(() => null);
    const legacyId = legacySession && (legacySession.id || (legacySession.data && legacySession.data.id));
    if (!legacyId) throw new Error('OpenCode 没有返回会话编号');
    const legacyRes = await fetch(`${base}/session/${legacyId}/message`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ parts: [{ type: 'text', text: bundledPrompt }] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!legacyRes.ok) await throwForStatus('OpenCode', legacyRes);
    const legacyData = await legacyRes.json().catch(() => null);
    const payload = legacyData && legacyData.data ? legacyData.data : legacyData;
    const parts = payload && Array.isArray(payload.parts) ? payload.parts : [];
    const text = parts
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n')
      .trim();
    if (!text) throw new Error('OpenCode 没有返回文本内容');
    return text;
  }
  if (!createRes.ok) await throwForStatus('OpenCode 创建会话', createRes);
  const sessionBody = await createRes.json().catch(() => null);
  const session = sessionBody && sessionBody.data ? sessionBody.data : sessionBody;
  const sessionId = session && session.id;
  if (!sessionId) throw new Error('OpenCode 没有返回会话编号');
  const promptRes = await fetch(`${apiBase}/session/${sessionId}/prompt`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text: bundledPrompt }),
    signal: AbortSignal.timeout(30000),
  });
  if (!promptRes.ok) await throwForStatus('OpenCode', promptRes);
  // v2 prompt is async enqueue; poll the message list until the assistant
  // turn finishes (finish marker present) or the deadline passes.
  const deadline = Date.now() + timeoutMs;
  let rememberedError = '';
  while (Date.now() < deadline) {
    let listBody = null;
    try {
      const listRes = await fetch(`${apiBase}/session/${sessionId}/message`, {
        headers,
        signal: AbortSignal.timeout(10000),
      });
      if (listRes.ok) listBody = await listRes.json().catch(() => null);
    } catch {
      // transient poll failures: keep waiting until deadline
    }
    const items = listBody && Array.isArray(listBody.data) ? listBody.data : [];
    const assistants = items.filter((item) => item && item.type === 'assistant');
    if (assistants.length) {
      const latest = assistants.reduce((best, item) => {
        const t = Number(item.time && item.time.created) || 0;
        const bt = Number(best.time && best.time.created) || 0;
        return t >= bt ? item : best;
      }, assistants[0]);
      if (latest.error) {
        const message = latest.error.message || latest.error.type || 'OpenCode 执行失败';
        throw new Error(String(message).slice(0, 300));
      }
      if (latest.finish != null) {
        const text = extractAssistantText(items);
        if (!text) throw new Error('OpenCode 没有返回文本内容');
        return text;
      }
    }
    const idleError = items.find((item) => item && item.type === 'idle' && item.error);
    if (idleError && idleError.error && idleError.error.message) rememberedError = String(idleError.error.message);
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  if (rememberedError) throw new Error(rememberedError.slice(0, 300));
  throw new Error('等待超时，没有收到回复');
}

async function executeWebhook(agent, payload, timeoutMs) {
  const headers = { 'Content-Type': 'application/json' };
  if (agent.apiKey) headers.Authorization = `Bearer ${agent.apiKey}`;
  const res = await fetch(trimSlash(agent.baseUrl), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) await throwForStatus('Webhook', res);
  const rawText = await res.text();
  try {
    const data = JSON.parse(rawText);
    const text = [data && data.text, data && data.content, data && data.reply, data && data.output]
      .find((value) => typeof value === 'string' && value.trim());
    if (text) return text.trim();
    throw new Error('Webhook 没有返回文本字段（text/content/reply/output）');
  } catch (err) {
    if (err instanceof SyntaxError) {
      if (rawText.trim()) return rawText.trim();
      throw new Error('Webhook 返回为空');
    }
    throw err;
  }
}

// Executes one agent turn and returns a browser-turn-shaped result:
// { ok: true, text } or { ok: false, error }.
async function executeAgentTurn({
  agent,
  skill,
  mode = 'chat',
  topic = '',
  notice = '',
  userMessage = '',
  transcript = [],
  round = 1,
  rounds = 1,
  single = false,
  timeoutMs = 180000,
  toolGuide = '',
  toolResult = '',
} = {}) {
  if (!agent) return { ok: false, error: 'Agent 不存在或已被删除' };
  if (!String(agent.baseUrl || '').trim()) return { ok: false, error: 'Agent 未配置连接地址' };
  const member = { id: agent.id, name: agent.name };
  const basePrompt = buildTurnPrompt({
    mode, topic, notice, userMessage, member, skill, transcript, round, rounds, single,
  });
  const resultText = typeof toolResult === 'string' ? toolResult.trim() : '';
  const resultBlock = resultText ? `【Toonflow 工具执行结果】\n${resultText}` : '';
  const bundledPrompt = [basePrompt, resultBlock, toolGuide].filter(Boolean).join('\n\n');
  try {
    let text = '';
    if (agent.kind === 'opencode') {
      const wait = Math.min(600000, Math.max(300000, Number(timeoutMs) || 180000));
      text = await executeOpencode(agent, bundledPrompt, wait);
    } else if (agent.kind === 'webhook') {
      const wait = Math.min(300000, Math.max(30000, Number(timeoutMs) || 180000));
      text = await executeWebhook(agent, {
        prompt: bundledPrompt,
        topic,
        userMessage,
        messages: transcript,
        toolResult: resultText,
        skill: skill ? { name: skill.name, content: skill.content } : null,
        member: agent.name,
      }, wait);
    } else {
      const system = [buildSystemText({ mode, topic, notice, member, skill, round, rounds, single }), toolGuide]
        .filter(Boolean)
        .join('\n\n');
      const messages = [];
      if (system) messages.push({ role: 'system', content: system });
      for (const item of Array.isArray(transcript) ? transcript.slice(-80) : []) {
        if (!item || !item.text) continue;
        if (item.role === 'user') messages.push({ role: 'user', content: String(item.text) });
        else if (item.role === 'member') messages.push({ role: 'assistant', content: `【${item.name || '成员'}】${item.text}` });
      }
      const latest = [userMessage || '请基于上面的讨论继续你的发言。', resultBlock]
        .filter(Boolean)
        .join('\n\n');
      messages.push({ role: 'user', content: latest });
      const wait = Math.min(300000, Math.max(30000, Number(timeoutMs) || 180000));
      text = await executeOpenAi(agent, messages, wait);
    }
    return { ok: Boolean(text), text, error: text ? '' : '没有收到回复' };
  } catch (err) {
    return { ok: false, error: friendlyError(err) };
  }
}

module.exports = {
  executeAgentTurn,
  statusError,
  throwForStatus,
  opencodeApiBase,
  extractAssistantText,
  openAiEndpoint,
  extractOpenAiText,
  friendlyError,
};
