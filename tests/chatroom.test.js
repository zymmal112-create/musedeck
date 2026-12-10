'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildTurnPrompt,
  formatTranscript,
  estimateTurns,
  rolePreset,
  MAX_TURN_PROMPT,
} = require('../src/main/lib/chatroom');

test('会话记录忽略系统消息并压缩空白', () => {
  const text = formatTranscript([
    { role: 'system', text: '系统提示' },
    { role: 'user', text: ' 你好\n世界 ' },
    { role: 'member', name: '编剧', text: '第一行\n\n第二行' },
  ]);
  assert.doesNotMatch(text, /系统提示/);
  assert.match(text, /【我】你好 世界/);
  assert.match(text, /【编剧】第一行 第二行/);
});

test('圆桌提示词包含议题、角色、轮次和已有讨论', () => {
  const prompt = buildTurnPrompt({
    mode: 'roundtable',
    topic: '短剧前三集怎么留钩子',
    round: 2,
    rounds: 3,
    member: { name: '审稿号' },
    skill: { name: '严格审稿人', content: '你是一位严格的审稿人。' },
    transcript: [
      { role: 'member', name: '编剧号', text: '第一集结尾要有一个反转。' },
    ],
  });
  assert.ok(prompt.includes('短剧前三集怎么留钩子'));
  assert.ok(prompt.includes('第 2 / 3 轮'));
  assert.ok(prompt.includes('严格审稿人'));
  assert.ok(prompt.includes('【编剧号】第一集结尾要有一个反转。'));
  assert.ok(prompt.length <= MAX_TURN_PROMPT);
});

test('群聊提示词包含最新消息，超长记录保留尾部', () => {
  const transcript = Array.from({ length: 40 }, (_, index) => ({
    role: 'member',
    name: `成员${index}`,
    text: `${index === 39 ? '最新观点' : `旧内容${index}`}${'补充'.repeat(60)}`,
  }));
  const prompt = buildTurnPrompt({
    mode: 'chat',
    member: { name: '主力号' },
    userMessage: '请总结大家的共识',
    transcript,
  });
  assert.ok(prompt.includes('请总结大家的共识'));
  assert.ok(prompt.includes('最新观点'));
  assert.ok(prompt.length <= MAX_TURN_PROMPT);
});

test('角色预设齐全且未知角色返回空', () => {
  for (const key of ['host', 'planner', 'writer', 'reviewer', 'summarizer']) {
    const preset = rolePreset(key);
    assert.ok(preset && preset.name && preset.prompt.length > 10);
  }
  assert.equal(rolePreset('nope'), null);
  assert.equal(rolePreset(''), null);
});

test('协作流水线按位置给出不同指令', () => {
  const base = {
    mode: 'collab',
    topic: '写一份产品发布文案',
    member: { name: '成员A' },
    skill: rolePreset('planner'),
    transcript: [{ role: 'member', name: '上一位', text: '已完成的大纲要点' }],
  };
  const first = buildTurnPrompt({ ...base, round: 1, rounds: 4 });
  assert.ok(first.includes('协作流水线'));
  assert.ok(first.includes('第 1 / 4 位'));
  assert.ok(first.includes('策划'));
  assert.ok(first.includes('整体方案大纲'));
  const middle = buildTurnPrompt({ ...base, round: 2, rounds: 4 });
  assert.ok(middle.includes('完成你负责的这一段'));
  assert.ok(middle.includes('已完成的大纲要点'));
  const last = buildTurnPrompt({ ...base, round: 4, rounds: 4, skill: rolePreset('summarizer') });
  assert.ok(last.includes('最终整合'));
  assert.ok(last.includes('总结员'));
  assert.ok(last.length <= MAX_TURN_PROMPT);
});

test('轮次估算按人数乘以轮数', () => {
  assert.equal(estimateTurns(4, 3), 12);
  assert.equal(estimateTurns([], 3), 0);
  assert.equal(estimateTurns(2, 99), 10);
});
