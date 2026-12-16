'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { POLICY, shouldStopAfter, isGenerationStage } = require('../src/renderer/pipeline-policy');

test('暂停期间链路停在 kk，不自动排 aa/ff/gg', () => {
  assert.equal(shouldStopAfter('标题钩子'), true);
  assert.equal(shouldStopAfter('文案润色'), false);
  assert.equal(shouldStopAfter('剪辑'), false);
  assert.equal(isGenerationStage('剪辑'), true);
  assert.equal(isGenerationStage('标题钩子'), false);
});

test('恢复出片后才允许 kk 交给 aa', () => {
  const resumed = { ...POLICY, paused: false };
  assert.equal(shouldStopAfter('标题钩子', resumed), false);
  assert.equal(isGenerationStage('剪辑', resumed), true);
});
