'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { POLICY, shouldStopAfter, isGenerationStage, missingSections } = require('../src/renderer/pipeline-policy');

test('暂停期间链路停在 kk，aa 只出方案也不交给 ff', () => {
  assert.equal(shouldStopAfter('标题钩子'), true);
  assert.equal(shouldStopAfter('剪辑'), true);
  assert.equal(shouldStopAfter('文案润色'), false);
  assert.equal(isGenerationStage('剪辑'), true);
  assert.equal(isGenerationStage('标题钩子'), false);
});

test('恢复出片后 kk 交 aa，aa 出片后才交 ff', () => {
  const resumed = { ...POLICY, paused: false };
  assert.equal(shouldStopAfter('标题钩子', resumed), false);
  assert.equal(shouldStopAfter('剪辑', resumed), false);
  assert.equal(isGenerationStage('剪辑', resumed), true);
});

test('前期固定输出缺段会被拦下补完', () => {
  assert.deepEqual(missingSections('脚本创作', '逐镜提示词：雨夜站台；首帧提示词：雨夜站台'), ['负面约束']);
  assert.deepEqual(missingSections('脚本创作', '逐镜提示词：雨夜站台；首帧提示词：雨夜站台；负面约束：无畸形'), []);
  assert.deepEqual(missingSections('爆款拆解', '结构判定：G2日常BUG'), []);
  assert.deepEqual(missingSections('爆款拆解', '结构判定：G1-G5'), ['G编号+名称结构判定']);
  assert.deepEqual(missingSections('爆款拆解', 'G1冷暗定锚→G2掀盖爆发→G3蒸汽涌出'), ['G编号+名称结构判定']);
  assert.deepEqual(missingSections('爆款拆解', 'G骨架：冷暗定锚'), ['G编号+名称结构判定']);
  assert.deepEqual(missingSections('文案润色', '定稿台词：凌晨四点；字幕排版：每行8字'), ['字幕安全区']);
  assert.deepEqual(missingSections('文案润色', '定稿台词：凌晨四点；字幕排版：每行8字，避开底部20%'), []);
  assert.deepEqual(missingSections('标题钩子', 'Top1：蒸汽先笑了'), ['封面字', '三处同一承诺']);
  assert.deepEqual(missingSections('标题钩子', 'Top1：蒸汽先笑了；封面大字：街没醒；三处同一承诺：一致'), []);
  assert.deepEqual(missingSections('选题侦察', ''), []);
  assert.deepEqual(missingSections('剪辑', ''), []);
});

test('渲染层通过策略对象调用固定输出检查', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
  assert.match(source, /pipelinePolicy\.missingSections\(/);
  assert.doesNotMatch(source, /(^|[^.\w])missingSections\(/m);
});

test('aa 方案阶段的停链提示写明未生成、等待开始生成', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
  assert.match(source, /《制作方案》已出/);
  assert.match(source, /尚未生成任何图片\/视频\/配音/);
  assert.match(source, /回复“开始生成”后，aa 才出片/);
});
