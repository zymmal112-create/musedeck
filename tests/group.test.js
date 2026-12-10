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
