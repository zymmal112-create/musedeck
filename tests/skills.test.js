'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeSkill,
  normalizeSkills,
  renderSkillContent,
  parseSkillMarkdown,
  serializeSkillMarkdown,
  parseGitHubSource,
  isAllowedSkillUrl,
  MEDIA_SKILL_TEMPLATES,
  syncMediaSkillPack,
  buildRepoSearchUrl,
  MAX_SKILL_CONTENT,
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
  assert.equal(skill.contentTruncated, true);
  assert.ok(skill.id);
});

test('未超限技能不带截断标记，缩短重存后标记清除', () => {
  assert.equal(normalizeSkill({ name: 'A', content: 'x'.repeat(MAX_SKILL_CONTENT) }).contentTruncated, undefined);
  const shortened = normalizeSkill({ name: 'A', content: '短', contentTruncated: true });
  assert.equal(shortened.contentTruncated, undefined);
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

test('自媒体技能模板更新会同步到旧副本并清掉安装指纹', () => {
  const template = MEDIA_SKILL_TEMPLATES.find((item) => item.name === '爆款拆解');
  const state = {
    accounts: [
      { id: 'a1', skillId: 's1', skillSync: { hash: 'old' } },
      { id: 'a2', skillId: 'other', skillSync: { hash: 'keep' } },
    ],
    agents: [{ id: 'g1', skillId: 's1', skillSync: { hash: 'old' } }],
    skills: [
      { id: 's1', name: template.name, description: template.description, group: '自媒体', content: '旧内容', source: '' },
      { id: 's2', name: '自定义', description: '我的技能', group: '自媒体', content: '自定义内容' },
    ],
  };
  const upgraded = syncMediaSkillPack(state);
  assert.equal(upgraded.length, 1);
  assert.equal(state.skills[0].content, template.content);
  assert.equal(state.skills[0].source, template.source);
  assert.equal(state.accounts[0].skillSync, undefined);
  assert.deepEqual(state.accounts[1].skillSync, { hash: 'keep' });
  assert.equal(state.agents[0].skillSync, undefined);
  assert.equal(state.skills[1].content, '自定义内容');
});

test('用户改过描述的同名技能不会被自动覆盖', () => {
  const template = MEDIA_SKILL_TEMPLATES.find((item) => item.name === '爆款拆解');
  const state = {
    accounts: [{ id: 'a1', skillId: 's1', skillSync: { hash: 'old' } }],
    skills: [{ id: 's1', name: template.name, description: '用户改过的描述', group: '自媒体', content: '用户内容' }],
  };
  const upgraded = syncMediaSkillPack(state);
  assert.equal(upgraded.length, 0);
  assert.equal(state.skills[0].content, '用户内容');
  assert.deepEqual(state.accounts[0].skillSync, { hash: 'old' });
});

test('应用启动与技能包按钮都会同步模板更新', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const indexSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.js'), 'utf8');
  const ipcSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'ipc.js'), 'utf8');
  assert.match(indexSource, /syncMediaSkillPack\(state\)/);
  assert.match(ipcSource, /syncMediaSkillPack\(ctx\.state\)/);
});

test('自媒体技能包模板完整且可规范化', () => {
  assert.equal(MEDIA_SKILL_TEMPLATES.length, 8);
  assert.equal(new Set(MEDIA_SKILL_TEMPLATES.map((item) => item.name)).size, 8);
  for (const template of MEDIA_SKILL_TEMPLATES) {
    const skill = normalizeSkill(template);
    assert.equal(skill.group, '自媒体');
    assert.ok(skill.content.length > 900, `${skill.name} 内容过短，仍是简版`);
    assert.ok(skill.content.length < 1800, `${skill.name} 内容过长，会拖慢安装与接力`);
    assert.ok(skill.content.includes('输出'));
    assert.ok(skill.content.includes('【交接】'), `${skill.name} 缺少交接块`);
    assert.ok(skill.content.includes('被@即新开工'), `${skill.name} 缺少防已处理规则`);
    assert.match(skill.source, /^https:\/\/github\.com\//, `${skill.name} 未标注 GitHub 专业来源`);
    assert.ok(skill.content.includes('方法来源'), `${skill.name} 未标注方法来源`);
    assert.doesNotMatch(skill.content, /必须重生成|反复重生成|无限重生成/);
  }
  const editing = MEDIA_SKILL_TEMPLATES.find((item) => item.name === '剪辑');
  assert.match(editing.content, /暂停出片/);
  assert.match(editing.content, /整条作废/);
  assert.match(editing.content, /不换轨/);
  assert.match(editing.content, /Muse/);
  assert.doesNotMatch(editing.content, /最多重生成一次/);
});

test('技能内置爆款结构与提示词方法库，防止退回简版', () => {
  const byName = new Map(MEDIA_SKILL_TEMPLATES.map((item) => [item.name, item.content]));
  assert.match(byName.get('选题侦察'), /10秒可拍性/);
  assert.match(byName.get('爆款拆解'), /G1奇观揭露/);
  assert.match(byName.get('爆款拆解'), /G5产品解构/);
  assert.match(byName.get('爆款拆解'), /提示词骨架/);
  assert.match(byName.get('脚本创作'), /每镜提示词七要素/);
  assert.match(byName.get('脚本创作'), /首帧铁律/);
  assert.match(byName.get('脚本创作'), /负面约束/);
  assert.match(byName.get('文案润色'), /底部20%安全区/);
  assert.match(byName.get('标题钩子'), /三处同一承诺/);
  assert.match(byName.get('剪辑'), /八项硬验收/);
  assert.match(byName.get('剪辑'), /图生视频只写运动/);
  assert.match(byName.get('剪辑'), /负面词固定/);
  assert.match(byName.get('发布运营'), /720×1280起/);
  assert.match(byName.get('复盘迭代'), /G1-G5/);
});

test('八个工位都配了镜头、运镜与审片关', () => {
  const byName = new Map(MEDIA_SKILL_TEMPLATES.map((item) => [item.name, item.content]));
  assert.match(byName.get('选题侦察'), /镜头可拍性/);
  assert.match(byName.get('爆款拆解'), /运镜铁律/);
  assert.match(byName.get('脚本创作'), /镜头卡/);
  assert.match(byName.get('脚本创作'), /连续性八查/);
  assert.match(byName.get('文案润色'), /字幕与口型/);
  assert.match(byName.get('标题钩子'), /封面构图/);
  assert.match(byName.get('剪辑'), /首帧关/);
  assert.match(byName.get('剪辑'), /单镜关/);
  assert.match(byName.get('剪辑'), /成片关/);
  assert.match(byName.get('发布运营'), /成片关/);
  assert.match(byName.get('发布运营'), /待成片/);
  assert.match(byName.get('复盘迭代'), /镜头层归因/);
});

test('自媒体技能包是写死下一棒的视频全流程，带类型路由与防空转', () => {
  const byName = new Map(MEDIA_SKILL_TEMPLATES.map((item) => [item.name, item.content]));
  const nextBySkill = {
    '选题侦察': '@ss',
    '爆款拆解': '@dd',
    '脚本创作': '@jj',
    '文案润色': '@kk',
    '标题钩子': '@aa',
    '剪辑': '@ff',
    '发布运营': '@gg',
    '复盘迭代': '@hh',
  };
  for (const [name, next] of Object.entries(nextBySkill)) {
    const content = byName.get(name);
    assert.ok(content.includes(next), `${name} 应写死交接给 ${next}`);
    assert.ok(content.includes('被@即新开工'), `${name} 应有防已处理完毕空转规则`);
    assert.ok(content.includes('【交接】'), `${name} 应输出交接卡`);
  }
  assert.match(byName.get('选题侦察'), /口播金句/);
  assert.match(byName.get('选题侦察'), /剧情反转/);
  assert.match(byName.get('选题侦察'), /图文故事/);
  assert.match(byName.get('脚本创作'), /分镜台词表/);
  assert.match(byName.get('脚本创作'), /35-45字/);
  assert.match(byName.get('文案润色'), /定稿台词（逐行锁定版/);
  assert.match(byName.get('标题钩子'), /Top1/);
  assert.match(byName.get('标题钩子'), /暂停出片/);
  assert.match(byName.get('剪辑'), /完整10秒/);
  assert.match(byName.get('剪辑'), /第X段/);
  assert.match(byName.get('发布运营'), /不重拟标题/);
  assert.match(byName.get('复盘迭代'), /待回填清单/);
  assert.match(byName.get('复盘迭代'), /未验证/);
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
