'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeSkill,
  normalizeSkills,
  renderSkillContent,
  composeSkillPrompt,
  parseSkillMarkdown,
  serializeSkillMarkdown,
  parseGitHubSource,
  isAllowedSkillUrl,
  MEDIA_SKILL_TEMPLATES,
  buildRepoSearchUrl,
  MAX_SKILL_CONTENT,
  MAX_PROMPT,
} = require('../src/main/lib/skills');

test('技能会去掉控制字符并限制长度', () => {
  const skill = normalizeSkill({
    name: '  编剧\u0000 顾问  ',
    description: 'a'.repeat(300),
    content: `第一行\u0000\n第二行\n${'字'.repeat(MAX_SKILL_CONTENT + 50)}`,
  });
  assert.equal(skill.name, '编剧 顾问');
  assert.equal(skill.description.length, 160);
  assert.equal(skill.content.includes('\u0000'), false);
  assert.equal(skill.content.length, MAX_SKILL_CONTENT);
  assert.ok(skill.id);
});

test('技能来源字段会被保留并截断', () => {
  const source = `https://raw.githubusercontent.com/o/r/main/${'a'.repeat(600)}.md`;
  const skill = normalizeSkill({ name: 'A', content: 'x', source });
  assert.equal(skill.source.length, 512);
  assert.ok(skill.source.startsWith('https://raw.githubusercontent.com/'));
  assert.equal(normalizeSkill({ name: 'B', content: 'y' }).source, '');
});

test('技能变量会被替换，未知变量保持原样', () => {
  const text = renderSkillContent('主题：{{topic}} / {{ account }} / {{date}} / {{unknown}}', {
    topic: '开场钩子',
    account: '主力号',
    date: '2026-12-09',
  });
  assert.equal(text, '主题：开场钩子 / 主力号 / 2026-12-09 / {{unknown}}');
});

test('组合提示词把技能放在问题前面，并限制在 4000 字内', () => {
  const prompt = '请给出三个标题';
  const combined = composeSkillPrompt({
    skill: { content: '你是一位编剧顾问。' },
    prompt,
    accountName: '主力号',
  });
  assert.ok(combined.startsWith('你是一位编剧顾问。'));
  assert.ok(combined.endsWith(prompt));

  const huge = composeSkillPrompt({
    skill: { content: '技'.repeat(5000) },
    prompt: '问'.repeat(3990),
  });
  assert.ok(huge.length <= MAX_PROMPT);
  assert.ok(huge.endsWith('问'.repeat(3990)));
});

test('Markdown 技能可以解析、序列化并往返', () => {
  const source = [
    '---',
    'name: 圆桌主持人',
    'description: 控制讨论节奏',
    '---',
    '',
    '你是主持人，请总结分歧。',
    '',
  ].join('\n');
  const skill = parseSkillMarkdown('whatever.md', source);
  assert.equal(skill.name, '圆桌主持人');
  assert.equal(skill.description, '控制讨论节奏');
  assert.equal(skill.content.trim(), '你是主持人，请总结分歧。');
  const serialized = serializeSkillMarkdown(skill);
  const again = parseSkillMarkdown('again.md', serialized);
  assert.equal(again.name, skill.name);
  assert.equal(again.content.trim(), skill.content.trim());
});

test('技能分组会保留，缺失时为空', () => {
  assert.equal(normalizeSkill({ name: 'A', content: 'x', group: '自媒体' }).group, '自媒体');
  assert.equal(normalizeSkill({ name: 'A', content: 'x' }).group, '');
});

test('自媒体技能包模板完整且可规范化', () => {
  assert.equal(MEDIA_SKILL_TEMPLATES.length, 7);
  assert.equal(new Set(MEDIA_SKILL_TEMPLATES.map((item) => item.name)).size, 7);
  for (const template of MEDIA_SKILL_TEMPLATES) {
    const skill = normalizeSkill(template);
    assert.equal(skill.group, '自媒体');
    assert.ok(skill.content.length > 100);
    assert.ok(skill.content.includes('输出'));
  }
});

test('仓库搜索地址编码关键词并拒绝空查询', () => {
  const url = buildRepoSearchUrl('短视频 脚本');
  assert.ok(url.startsWith('https://api.github.com/search/repositories?q='));
  assert.ok(url.includes(encodeURIComponent('短视频 脚本')));
  assert.equal(buildRepoSearchUrl('   '), '');
});

test('没有 front matter 时使用文件名', () => {
  const skill = parseSkillMarkdown('翻译.md', '把下面的内容翻译成英文。');
  assert.equal(skill.name, '翻译');
  assert.equal(skill.content, '把下面的内容翻译成英文。');
});

test('技能保留创建与更新时间，缺失时使用当前时间', () => {
  const existing = normalizeSkill({
    id: 'x',
    name: 'A',
    content: 'a',
    createdAt: '2026-01-02T03:04:05.000Z',
    updatedAt: '2026-02-03T04:05:06.000Z',
  });
  assert.equal(existing.createdAt, '2026-01-02T03:04:05.000Z');
  assert.equal(existing.updatedAt, '2026-02-03T04:05:06.000Z');

  const fresh = normalizeSkill({ name: 'B', content: 'b' }, { now: '2026-12-10T00:00:00.000Z' });
  assert.equal(fresh.createdAt, '2026-12-10T00:00:00.000Z');
  assert.equal(fresh.updatedAt, '2026-12-10T00:00:00.000Z');
});

test('GitHub 来源解析支持仓库简写、链接与单文件', () => {
  assert.deepEqual(parseGitHubSource('owner/repo', 'skills'), {
    type: 'dir', owner: 'owner', repo: 'repo', ref: '', path: 'skills',
  });
  assert.deepEqual(parseGitHubSource('https://github.com/o/r/tree/main/skills/extra'), {
    type: 'dir', owner: 'o', repo: 'r', ref: 'main', path: 'skills/extra',
  });
  assert.deepEqual(parseGitHubSource('https://github.com/o/r/blob/main/skills/a.md'), {
    type: 'raw', url: 'https://raw.githubusercontent.com/o/r/main/skills/a.md',
  });
  const raw = parseGitHubSource('https://raw.githubusercontent.com/o/r/main/skills/a.md');
  assert.equal(raw.type, 'raw');
  assert.equal(parseGitHubSource(''), null);
  assert.equal(parseGitHubSource('onlyone'), null);
  assert.equal(parseGitHubSource('https://example.com/o/r'), null);
});

test('在线技能只允许 HTTPS 的 GitHub 域名', () => {
  assert.equal(isAllowedSkillUrl('https://raw.githubusercontent.com/o/r/main/a.md'), true);
  assert.equal(isAllowedSkillUrl('https://github.com/o/r'), true);
  assert.equal(isAllowedSkillUrl('http://raw.githubusercontent.com/o/r/main/a.md'), false);
  assert.equal(isAllowedSkillUrl('https://evil.example.com/a.md'), false);
  assert.equal(isAllowedSkillUrl('not a url'), false);
});

test('技能列表去重并跳过无效项', () => {
  const list = normalizeSkills([
    { id: 'a', name: 'A', content: 'a' },
    { id: 'a', name: 'A2', content: 'b' },
    null,
    { name: 'C', content: 'c' },
  ]);
  assert.equal(list.length, 3);
  assert.equal(new Set(list.map((item) => item.id)).size, 3);
});
