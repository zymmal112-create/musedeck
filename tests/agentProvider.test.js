'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openAiEndpoint, extractOpenAiText, friendlyError, statusError } = require('../src/main/lib/agentProvider');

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
