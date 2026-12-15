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
  isMusePageUrl,
  waitForSendConfirmed,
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

test('注入脚本只派发一次发送手势，点击后不再自动追加 Enter', () => {
  const script = buildInjectionScript('你好');
  assert.doesNotThrow(() => new vm.Script(script));
  assert.ok(script.includes('if (!clicked) pressEnter();'));
  assert.equal((script.match(/pressEnter\(\);/g) || []).length, 1);
});

test('输入框探测脚本包含 muse hatch 输入框选择器', () => {
  const script = buildComposerProbeScript();
  assert.doesNotThrow(() => new vm.Script(script));
  assert.ok(script.includes('data-hatch-composer-prehydration-input'));
});

function collectFallback(labels) {
  const labelNodes = labels.map((text) => ({ textContent: text }));
  const document = {
    title: 'Muse',
    querySelectorAll(selector) {
      if (String(selector).includes('sr-only')) return labelNodes;
      return [];
    },
    querySelector() {
      return null;
    },
  };
  return vm.runInNewContext(buildCollectScript(), {
    document,
    location: { href: 'https://muse.ai/chat' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
  });
}

test('回退读取 sr-only 标签时仍要求助手消息位于最新用户消息之后', () => {
  const staleGreeting = collectFallback(['助手消息：旧开场白', 'You:']);
  assert.equal(staleGreeting.count, 1);
  assert.equal(staleGreeting.last, '旧开场白');
  assert.equal(staleGreeting.afterUser, false);

  const newReply = collectFallback(['You:', '助手消息：新回复']);
  assert.equal(newReply.last, '新回复');
  assert.equal(newReply.afterUser, true);
});

test('非 muse.ai 页面会被 URL 校验和发送脚本拒绝', () => {
  assert.equal(isMusePageUrl('https://muse.ai/chat'), true);
  assert.equal(isMusePageUrl('https://app.muse.ai/chat'), true);
  assert.equal(isMusePageUrl('http://muse.ai/chat'), false);
  assert.equal(isMusePageUrl('https://muse.ai.evil.example/'), false);
  assert.equal(isMusePageUrl('not a url'), false);

  for (const script of [buildInjectionScript('你好'), buildFocusComposerScript()]) {
    const result = vm.runInNewContext(script, { location: { href: 'https://example.com/' } });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'not-muse');
  }
});

function collectStructured({ assistantOrder, userOrder }) {
  const makeNode = (order, text) => ({
    order,
    innerText: text,
    compareDocumentPosition(other) {
      return other.order > this.order ? 4 : 2;
    },
  });
  const assistant = makeNode(assistantOrder, '结构化助手回复');
  const user = userOrder === null ? null : makeNode(userOrder, '用户消息');
  const document = {
    title: 'Muse',
    querySelectorAll(selector) {
      const value = String(selector);
      if (value.includes('assistant')) return [assistant];
      if (value.includes('user-message') || value.includes('"user"')) return user ? [user] : [];
      return [];
    },
    querySelector() {
      return null;
    },
  };
  return vm.runInNewContext(buildCollectScript(), {
    document,
    location: { href: 'https://muse.ai/chat' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
  });
}

test('只有结构化选择器时，助手消息仍须位于用户消息之后；无法判断顺序则不认领回复', () => {
  const afterUser = collectStructured({ assistantOrder: 2, userOrder: 1 });
  assert.equal(afterUser.count, 1);
  assert.equal(afterUser.last, '结构化助手回复');
  assert.equal(afterUser.afterUser, true);

  assert.equal(collectStructured({ assistantOrder: 1, userOrder: 2 }).afterUser, false);
  assert.equal(collectStructured({ assistantOrder: 2, userOrder: null }).afterUser, false);
});

test('发送确认只在输入框清空或内容变化时返回真', async () => {
  const cleared = {
    isDestroyed: () => false,
    executeJavaScript: async () => '',
  };
  assert.equal(await waitForSendConfirmed(cleared, '你好', 100), true);

  const stuck = {
    isDestroyed: () => false,
    executeJavaScript: async () => '你好',
  };
  assert.equal(await waitForSendConfirmed(stuck, '你好', 10), false);
});
