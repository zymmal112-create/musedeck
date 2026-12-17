'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openAiEndpoint, extractOpenAiText, friendlyError, statusError, opencodeApiBase, extractAssistantText, executeAgentTurn } = require('../src/main/lib/agentProvider');

test('OpenAI兼容地址补全 completions 路径且不重复拼接', () => {
  assert.equal(openAiEndpoint('https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(openAiEndpoint('https://api.deepseek.com/v1/'), 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(openAiEndpoint('https://x.test/v1/chat/completions'), 'https://x.test/v1/chat/completions');
});

test('提取 OpenAI 文本回复的多种形态', () => {
  assert.equal(extractOpenAiText({ choices: [{ message: { content: '你好' } }] }), '你好');
  assert.equal(extractOpenAiText({ choices: [{ message: { content: [{ type: 'text', text: '甲' }, { type: 'text', text: '乙' }] } }] }), '甲乙');
  assert.equal(extractOpenAiText({ choices: [] }), '');
  assert.equal(extractOpenAiText(null), '');
});

test('连接类错误转成可读提示', () => {
  assert.ok(friendlyError(new Error('fetch failed')).includes('连接失败'));
  assert.ok(friendlyError(Object.assign(new Error('boom'), { cause: { code: 'ECONNREFUSED' } })).includes('连接失败'));
  assert.equal(friendlyError(new Error('接口返回 401')), '接口返回 401');
});

test('状态错误提示区分限流与密钥问题', () => {
  assert.ok(statusError('接口', 429).message.includes('限流'));
  assert.ok(statusError('接口', 401).message.includes('密钥'));
  assert.ok(statusError('接口', 404).message.includes('地址或模型名'));
});

test('OpenCode v2 地址规范化与助手文本提取', () => {
  assert.equal(opencodeApiBase('http://127.0.0.1:4096'), 'http://127.0.0.1:4096/api');
  assert.equal(opencodeApiBase('http://127.0.0.1:4096/api/'), 'http://127.0.0.1:4096/api');
  assert.equal(opencodeApiBase('http://127.0.0.1:4096/api/session'), 'http://127.0.0.1:4096/api');
  const text = extractAssistantText([
    { type: 'user', text: 'hi' },
    { type: 'assistant', time: { created: 2 }, finish: 'stop', content: [{ type: 'text', text: '第一段' }, { type: 'tool', text: '不应出现' }, { type: 'text', text: '第二段' }] },
    { type: 'assistant', time: { created: 1 }, finish: 'stop', content: [{ type: 'text', text: '旧回复' }] },
  ]);
  assert.equal(text, '第一段第二段');
});

test('executeAgentTurn 把完整工具结果与指南送进 OpenAI 与 Webhook 请求', async () => {
  const originalFetch = global.fetch;
  const requests = [];
  try {
    global.fetch = async (url, init) => {
      requests.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ choices: [{ message: { content: '好的' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const out = await executeAgentTurn({
      agent: { id: 'a1', name: 'Muse', kind: 'openai', baseUrl: 'http://127.0.0.1:1/v1', model: 'm' },
      userMessage: '请根据结果继续',
      toolGuide: 'GUIDE-MARKER',
      toolResult: 'RESULT-MARKER 节点 n1 已创建',
    });
    assert.equal(out.ok, true);
    assert.equal(out.text, '好的');
    const body = requests[0].body;
    assert.ok(body.messages[0].content.includes('GUIDE-MARKER'));
    const last = body.messages[body.messages.length - 1];
    assert.equal(last.role, 'user');
    assert.ok(last.content.includes('请根据结果继续'));
    assert.ok(last.content.includes('【Toonflow 工具执行结果】'));
    assert.ok(last.content.includes('RESULT-MARKER 节点 n1 已创建'));

    requests.length = 0;
    global.fetch = async (url, init) => {
      requests.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ text: '收到' }), { status: 200 });
    };
    const hook = await executeAgentTurn({
      agent: { id: 'a2', name: 'Hook', kind: 'webhook', baseUrl: 'http://127.0.0.1:1/hook' },
      userMessage: '请根据结果继续',
      toolGuide: 'GUIDE-MARKER',
      toolResult: 'RESULT-MARKER',
    });
    assert.equal(hook.ok, true);
    assert.equal(hook.text, '收到');
    assert.ok(requests[0].body.prompt.includes('GUIDE-MARKER'));
    assert.ok(requests[0].body.prompt.includes('RESULT-MARKER'));
    assert.equal(requests[0].body.toolResult, 'RESULT-MARKER');
  } finally {
    global.fetch = originalFetch;
  }
});
