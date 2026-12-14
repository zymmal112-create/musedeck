'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {
  planTyping,
  buildFocusComposerScript,
  buildComposerValueScript,
  buildSendButtonRectScript,
  buildInjectionScript,
  buildCollectScript,
  buildComposerProbeScript,
} = require('../src/main/group');

test('打字计划分片拼回原文且延迟有上界', () => {
  for (const text of ['短问题', '字'.repeat(500), 'long prompt '.repeat(200)]) {
    const chunks = planTyping(text);
    assert.ok(chunks.length >= 1);
    assert.equal(chunks.map((chunk) => chunk.text).join(''), text);
    assert.ok(chunks.every((chunk) => chunk.delayMs >= 0 && chunk.delayMs <= 45));
    assert.ok(chunks.every((chunk) => chunk.text.length > 0));
  }
  assert.deepEqual(planTyping(''), []);
});

test('CDP 输入相关脚本可解析且包含选择器', () => {
  for (const script of [buildFocusComposerScript(), buildComposerValueScript(), buildSendButtonRectScript(), buildInjectionScript('你好')]) {
    assert.doesNotThrow(() => new vm.Script(script));
  }
  assert.ok(buildSendButtonRectScript().includes('发送'));
});

test('收集脚本可解析、读取 muse sr-only 消息标签且不把 aria-busy 当停止', () => {
  const script = buildCollectScript();
  assert.doesNotThrow(() => new vm.Script(script));
  assert.ok(script.includes('sr-only'));
  assert.ok(script.includes('助手消息'));
  assert.ok(script.includes('afterUser'));
  assert.ok(!script.includes('aria-busy'));
});

test('注入脚本在点击未生效时用 Enter 重试', () => {
  const script = buildInjectionScript('你好');
  assert.doesNotThrow(() => new vm.Script(script));
  assert.ok(script.includes('pressEnter'));
});

test('输入框探测脚本包含 muse hatch 输入框选择器', () => {
  const script = buildComposerProbeScript();
  assert.doesNotThrow(() => new vm.Script(script));
  assert.ok(script.includes('data-hatch-composer-prehydration-input'));
});
