'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ACCOUNT_PROMPT_MAX,
  TOONFLOW_GUIDE_FULL,
  TOONFLOW_GUIDE_COMPACT,
  composeAccountDrivePrompt,
  summarizeMediaReadiness,
} = require('../src/main/lib/toonflowGuide');
const { MAX_PROMPT } = require('../src/main/group');

test('完整指南覆盖组合工具、人物一致性与长视频规则', () => {
  for (const marker of [
    'museStatus', 'addMediaNode', 'importMuseMedia', 'generateNode', 'approved:true',
    '```toonflow', '12 轮', '24 个', '{{ref N}}', '三视图', '#B8232E',
    '五要素', 'J-Cut', 'arrangeCanvas', 'node:setPrompt', 'museImport',
    // 抖音教程 + GitHub 调研补充的能力边界、8 维清单、首尾帧与故障排查
    'RGB(235-245,175-195,185-205)', '≥228 字', '8 项强制细节清单', '首尾帧', '插值',
    '无原生配音', '滚动 24 小时', '单批最多 6 条', '无法生成', '登录与安全',
    '1/3/5/7/9 秒抽帧', '避免', 'Format lock', '关键帧驱动',
    'apimodels/muse-video-prompts', 'hoodini/ai-agents-skills', 'fuhanhao/AI_Time',
  ]) {
    assert.ok(TOONFLOW_GUIDE_FULL.includes(marker), `完整指南缺少：${marker}`);
  }
});

test('精简指南保持短小且覆盖浏览器账号必须知道的规则', () => {
  assert.ok(TOONFLOW_GUIDE_COMPACT.length <= 2200, `精简指南过长：${TOONFLOW_GUIDE_COMPACT.length}`);
  for (const marker of [
    'museStatus', 'addMediaNode', 'importMuseMedia', 'connectNodes', 'generateNode', 'approved',
    '{{ref N}}', '三视图', 'arrangeCanvas',
    'RGB(235-245,175-195,185-205)', '≥228字', '首尾帧', '无原生配音', '抽帧', '一批≤6段',
  ]) {
    assert.ok(TOONFLOW_GUIDE_COMPACT.includes(marker), `精简指南缺少：${marker}`);
  }
  assert.equal(ACCOUNT_PROMPT_MAX, MAX_PROMPT);
});

test('账号提示词在 6000 字内同时保留任务卡首尾、完整工具结果与指南', () => {
  const basePrompt = `【任务卡头部】\n${'背景资料。'.repeat(900)}\n【必须执行的收尾指令】`;
  const toolResult = `- museStatus 成功：${'{"nodes":[]}'.repeat(400)}`;
  const out = composeAccountDrivePrompt(basePrompt, {
    guide: TOONFLOW_GUIDE_COMPACT,
    toolResult,
  });
  assert.ok(out.length <= ACCOUNT_PROMPT_MAX, `超长：${out.length}`);
  assert.ok(out.includes(TOONFLOW_GUIDE_COMPACT), '指南必须完整保留');
  assert.ok(out.includes('【Toonflow 工具执行结果】'));
  assert.ok(out.includes('【任务卡头部】'));
  assert.ok(out.includes('【必须执行的收尾指令】'));
  assert.ok(out.includes('- museStatus 成功：'));
});

test('没有工具结果时保留完整任务卡，短任务卡不与指南互相截断', () => {
  const basePrompt = '【任务卡】请按技能完成本棒。';
  const out = composeAccountDrivePrompt(basePrompt, { guide: TOONFLOW_GUIDE_COMPACT });
  assert.ok(out.includes(basePrompt));
  assert.ok(out.includes(TOONFLOW_GUIDE_COMPACT));
  assert.ok(out.length <= ACCOUNT_PROMPT_MAX);
  assert.equal(composeAccountDrivePrompt(basePrompt, {}), basePrompt);
});

test('媒体供应商就绪判断：未配置时走 Muse 出图+导入，Toonflow 账号/第三方供应商直连生成', () => {
  const empty = summarizeMediaReadiness({ toonflowProvider: null }, { result: [] });
  assert.equal(empty.ready, false);
  assert.equal(empty.source, 'none');
  assert.match(empty.hint, /Toonflow 侧未配置媒体供应商/);
  assert.match(empty.hint, /importMuseMedia/);
  assert.equal(empty.museImport.ready, true);
  assert.equal(empty.museImport.tool, 'importMuseMedia');

  const account = summarizeMediaReadiness({ toonflowProvider: { id: 'u1' } }, { result: [] });
  assert.equal(account.ready, true);
  assert.equal(account.source, 'toonflow');
  assert.equal(account.museImport.ready, true);

  const custom = summarizeMediaReadiness({ toonflowProvider: null }, {
    result: [{ id: 'acme', label: 'Acme', models: [{ modelId: 'img-1' }] }],
  });
  assert.equal(custom.ready, true);
  assert.equal(custom.source, 'custom');
  assert.ok(custom.providers[0].includes('Acme'));

  const broken = summarizeMediaReadiness({ toonflowProvider: null }, {
    result: [{ id: 'acme', label: 'Acme', models: [], loadError: '坏文件' }],
  });
  assert.equal(broken.ready, false);
  assert.match(broken.hint, /已安装但没有可用模型/);
  assert.match(broken.hint, /importMuseMedia/);
  assert.equal(broken.museImport.ready, true);
});
