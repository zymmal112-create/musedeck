'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildInjectionScript,
  buildComposerProbeScript,
  buildCollectScript,
  clampPrompt,
  MAX_PROMPT,
} = require('../src/main/group');

test('clampPrompt 去空白、去控制字符并限制长度', () => {
  assert.equal(clampPrompt('  你好  '), '你好');
  assert.equal(clampPrompt('a\u0000b'), 'ab');
  assert.equal(clampPrompt(null), '');
  assert.equal(clampPrompt('x'.repeat(MAX_PROMPT + 50)).length, MAX_PROMPT);
});

test('注入脚本可以安全转义引号与换行并正常解析', () => {
  const prompt = '第一行 "引号" \\ 反斜杠\n第二行 </script>';
  const script = buildInjectionScript(prompt);
  assert.doesNotThrow(() => new Function(script));
  assert.match(script, /第一行/);
  assert.doesNotMatch(script, /<\/script>/);
});

test('页面探测与结果收集脚本可以解析', () => {
  assert.doesNotThrow(() => new Function(buildComposerProbeScript()));
  assert.doesNotThrow(() => new Function(buildCollectScript()));
});
