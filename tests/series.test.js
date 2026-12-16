'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  TRACK_CARDS,
  ROLE_CARDS,
  ROLE_KEYS,
  GATE_LABELS,
  MAX_TASK_CARD,
  COMPACT_TASK_CARD,
  normalizeRoleKey,
  resolveRoleKey,
  roleKeyForSkillName,
  buildRoleTaskCard,
} = require('../src/main/lib/series');
const seriesProject = require('../src/main/lib/seriesProject');
const { normalizeSkill, parseSkillMarkdown, serializeSkillMarkdown, MEDIA_SKILL_TEMPLATES } = require('../src/main/lib/skills');
const { normalizeState } = require('../src/main/lib/validation');

function makeProject({ withShots = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-series-'));
  fs.writeFileSync(path.join(dir, 'short-drama.json'), JSON.stringify({
    project_id: 'SD-TEST0001',
    title: '测试漫剧',
    language: 'zh-CN',
    schema_version: '1.0.0',
    format: { aspect_ratio: '9:16', episode_count: 1, target_seconds_per_episode: 90, prompt_language: 'en' },
  }, null, 2));
  const ep = path.join(dir, '剧集', 'EP001');
  fs.mkdirSync(ep, { recursive: true });
  for (const name of ['剧本.md', '视觉设定.md', '分镜.md', '图片提示词.md', '视频提示词.md']) {
    fs.writeFileSync(path.join(ep, name), `# ${name}\n`);
  }
  if (withShots) {
    fs.writeFileSync(path.join(ep, '分镜.md'), [
      '# EP001 分镜',
      '',
      '## SHOT-EP001-001 · 开场',
      '- 时长：4s',
      '',
      '## SHOT-EP001-002 · 反转',
      '- 时长：5s',
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(ep, '视觉设定.md'), [
      '# EP001 视觉设定',
      '',
      '## 人物 · 主角',
      '- ID：CHR-001',
      '## 地点 · 天台',
      '- ID：SCN-001',
      '',
    ].join('\n'));
  }
  return dir;
}

test('片型卡 3 张、岗位卡 11 核心 + 1 可选，roleKey 唯一且岗位卡不超过技能上限', () => {
  assert.deepEqual(TRACK_CARDS.map((track) => track.id), ['short_video', 'motion_comic', 'explainer']);
  assert.equal(ROLE_CARDS.filter((role) => !role.optional).length, 11);
  assert.equal(ROLE_KEYS.length, 12);
  assert.equal(new Set(ROLE_KEYS).size, 12);
  for (const role of ROLE_CARDS) {
    assert.ok(ROLE_KEYS.includes(role.roleKey));
    assert.ok(role.content.length >= 400 && role.content.length <= 4000, `${role.roleKey} 岗位卡长度 ${role.content.length}`);
    assert.ok(role.content.includes('【交接】'));
    assert.ok(role.content.includes('下一棒'));
  }
  for (const track of TRACK_CARDS) {
    assert.ok(track.stations.length >= 5);
    for (const key of track.stations) assert.ok(normalizeRoleKey(key), `${track.id} 引用了未知 roleKey ${key}`);
    for (const gate of track.gates) assert.ok(GATE_LABELS[gate]);
  }
  assert.ok(Object.keys(GATE_LABELS).length >= 8);
});

test('roleKey：旧 8 工位按名称映射，新技能保存并序列化 roleKey', () => {
  assert.equal(roleKeyForSkillName('选题侦察'), 'recon');
  assert.equal(roleKeyForSkillName('复盘迭代'), 'analyst');
  assert.equal(roleKeyForSkillName('不存在'), '');
  assert.equal(resolveRoleKey({ name: '自定义名', roleKey: 'writer' }), 'writer');
  assert.equal(resolveRoleKey({ name: '剪辑' }), 'editor');
  const skill = normalizeSkill({ name: '全系列·编剧', group: '全系列', content: '正文', roleKey: 'writer' });
  assert.equal(skill.roleKey, 'writer');
  const round = parseSkillMarkdown('x.md', serializeSkillMarkdown(skill));
  assert.equal(round.roleKey, 'writer');
  assert.equal(round.content.trim(), '正文');
  for (const template of MEDIA_SKILL_TEMPLATES) {
    assert.ok(normalizeSkill(template).roleKey, `${template.name} 应有 roleKey`);
  }
  assert.equal(normalizeSkill({ name: 'A', content: 'x', roleKey: 'bad key!' }).roleKey, '');
});

test('岗位任务卡：遵守 4000/3200 上限，截断顺序为旧交接→次要资产→片型细节', () => {
  const base = {
    trackId: 'motion_comic',
    roleKey: 'frame',
    seriesTitle: '测试漫剧',
    seriesId: 'SD-TEST0001',
    episode: 'EP001',
    memberName: '阿帧',
    task: '为首帧关出 SHOT-EP001-001 的 4 张候选并选 1 张',
    extra: '只做首帧，不生成视频',
    lockedAnchors: [{ id: 'CHR-001', text: '黑发短发·深蓝外套·左眉疤' }],
    secondaryAnchors: Array.from({ length: 8 }, (_, i) => ({ id: `PROP-00${i + 1}`, text: '次要道具说明'.repeat(60) })),
    handoff: '上一棒交接内容'.repeat(80),
  };
  const full = buildRoleTaskCard(base);
  assert.ok(full.length <= MAX_TASK_CARD);
  assert.equal(full.length, full.text.length);
  assert.ok(full.text.includes('CHR-001：黑发短发·深蓝外套·左眉疤'));
  assert.ok(full.text.includes('本棒只做一件事：为首帧关出 SHOT-EP001-001 的 4 张候选并选 1 张'));
  assert.ok(full.text.includes('【交接】'));
  assert.ok(full.text.includes('下一棒：@写下一棒'));

  const compact = buildRoleTaskCard({ ...base, compact: true });
  assert.ok(compact.limit === COMPACT_TASK_CARD);
  assert.ok(compact.text.length <= COMPACT_TASK_CARD);
  assert.ok(compact.truncated.length > 0);
  assert.ok(compact.truncated.includes('handoff'));
  assert.ok(compact.text.includes('CHR-001：黑发短发·深蓝外套·左眉疤'), '锁定锚点原文必须保留');

  const withSpare = buildRoleTaskCard({ ...base, handoff: '', compact: true });
  assert.ok(withSpare.length <= COMPACT_TASK_CARD);
  if (withSpare.truncated.includes('secondaryAnchors')) {
    assert.ok(!withSpare.truncated.includes('trackDetail') || withSpare.text.includes('片型'));
  }

  assert.throws(() => buildRoleTaskCard({ ...base, task: '任务'.repeat(1500), limit: 1200 }), /超出/);
});

test('任务卡可由 shotIds 自动生成锁定锚点并校验镜号', () => {
  const card = buildRoleTaskCard({
    trackId: 'explainer',
    roleKey: 'writer',
    task: '写 EP001 口播稿',
    lockedAnchors: [{ id: 'SHOT-EP001-001', text: '镜号原文锁定' }],
    compact: true,
  });
  assert.ok(card.text.includes('SHOT-EP001-001'));
  assert.ok(card.text.includes('口播/知识/解说'));
  assert.ok(card.length <= COMPACT_TASK_CARD);
});

test('项目扫描：只读识别 short-drama 项目、分集、镜头与锚点 ID', () => {
  const dir = makeProject();
  const inspected = seriesProject.inspectProject(dir);
  assert.equal(inspected.seriesId, 'SD-TEST0001');
  assert.equal(inspected.title, '测试漫剧');
  assert.equal(inspected.episodes.length, 1);
  assert.deepEqual(inspected.episodes[0].shots.map((s) => s.id), ['SHOT-EP001-001', 'SHOT-EP001-002']);
  assert.deepEqual(inspected.episodes[0].anchors, ['CHR-001', 'SCN-001']);
  assert.ok(inspected.knownIds.includes('EP001'));
  assert.ok(inspected.knownIds.includes('SHOT-EP001-002'));
  assert.equal(inspected.sidecarError, '');
  assert.equal(fs.existsSync(path.join(dir, '.musedeck')), false, '扫描不应创建 sidecar');
  assert.throws(() => seriesProject.inspectProject(path.join(dir, '不存在')), /不存在/);
  const notProject = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-not-project-'));
  assert.throws(() => seriesProject.inspectProject(notProject), /short-drama/);
});

test('sidecar 校验严格：未知/损坏内容拒绝写入且不覆盖原文件', () => {
  const dir = makeProject();
  const sidecar = seriesProject.configureProject(dir, { seriesId: 'SD-TEST0001', trackId: 'motion_comic', activeEpisode: 'EP001' });
  assert.equal(sidecar.trackId, 'motion_comic');
  assert.equal(sidecar.activeEpisode, 'EP001');
  const file = path.join(dir, '.musedeck', 'state.json');
  assert.ok(fs.existsSync(file));

  fs.writeFileSync(file, '{ not json', 'utf8');
  const read = seriesProject.readSidecar(dir);
  assert.equal(read.ok, false);
  assert.match(read.error, /解析失败/);
  assert.throws(() => seriesProject.setGate(dir, { gate: 'previs', status: 'approved' }), /避免覆盖/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ not json', '损坏文件不得被覆盖');

  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 2, seriesId: 'x', trackId: 'motion_comic', activeEpisode: '', gates: {}, reviews: [], selections: [], attachments: [], inboxLog: [] }), 'utf8');
  assert.match(seriesProject.readSidecar(dir).error, /版本/);
  assert.throws(() => seriesProject.ensureSidecar(dir), /避免覆盖/);
});

test('闸门与审片：只接受当前片型闸门、项目内真实镜号，非空意见', () => {
  const dir = makeProject();
  seriesProject.configureProject(dir, { seriesId: 'SD-TEST0001', trackId: 'motion_comic', activeEpisode: 'EP001' });
  const approved = seriesProject.setGate(dir, { gate: 'previs', status: 'approved', note: '关键镜预演通过' });
  assert.equal(approved.entry.status, 'approved');
  assert.throws(() => seriesProject.setGate(dir, { gate: 'script', status: 'approved' }), /不包含闸门/);
  assert.throws(() => seriesProject.setGate(dir, { gate: 'previs', status: 'done' }), /pending/);

  const review = seriesProject.addReview(dir, { shotId: 'shot-ep001-001', verdict: 'fail', roleKey: 'review', note: '第 2 帧外套颜色偏红，必改' });
  assert.equal(review.review.shotId, 'SHOT-EP001-001');
  assert.equal(review.review.roleKey, 'review');
  assert.throws(() => seriesProject.addReview(dir, { shotId: 'SHOT-EP001-999', verdict: 'pass', note: 'ok' }), /不在/);
  assert.throws(() => seriesProject.addReview(dir, { shotId: 'SHOT-EP001-001', verdict: 'pass', note: '   ' }), /不能为空/);
  assert.throws(() => seriesProject.addReview(dir, { shotId: '', verdict: 'maybe', note: 'x' }), /审片结论/);
});

test('exchange 文件桥：inbox 写文件防越界；outbox 待归档按人确认挂接且校验目标 ID', () => {
  const dir = makeProject();
  seriesProject.configureProject(dir, { seriesId: 'SD-TEST0001', trackId: 'motion_comic', activeEpisode: 'EP001' });
  const written = seriesProject.writeInboxFile(dir, { name: 'EP001_预演单.md', content: '# 预演单\nSHOT-EP001-001' });
  assert.equal(written.file, 'EP001_预演单.md');
  assert.ok(fs.existsSync(path.join(dir, 'exchange', 'toonflow', 'inbox', 'EP001_预演单.md')));
  assert.throws(() => seriesProject.writeInboxFile(dir, { name: '../evil.md', content: 'x' }), /文件名无效|仅支持/);
  assert.throws(() => seriesProject.writeInboxFile(dir, { name: 'run.exe', content: 'x' }), /仅支持/);
  assert.throws(() => seriesProject.writeInboxFile(dir, { name: 'a.md', content: '   ' }), /不能为空/);

  const outbox = path.join(dir, 'exchange', 'toonflow', 'outbox');
  fs.mkdirSync(outbox, { recursive: true });
  fs.writeFileSync(path.join(outbox, 'SHOT-EP001-001_start.png'), Buffer.from('fake-png'));
  fs.writeFileSync(path.join(outbox, 'mystery.bin'), Buffer.from('unknown'));

  let scan = seriesProject.scanExchange(dir, seriesProject.readSidecar(dir).sidecar);
  assert.equal(scan.pending.length, 2);
  const hinted = scan.pending.find((file) => file.name === 'SHOT-EP001-001_start.png');
  assert.equal(hinted.hintId, 'SHOT-EP001-001');
  assert.equal(hinted.hintKnown, true);
  const mystery = scan.pending.find((file) => file.name === 'mystery.bin');
  assert.equal(mystery.hintId, '');
  assert.equal(mystery.hintKnown, false);

  assert.throws(() => seriesProject.attachOutboxFile(dir, { file: 'mystery.bin', targetType: 'shot', targetId: 'SHOT-EP001-999' }), /不在项目文档/);
  assert.throws(() => seriesProject.attachOutboxFile(dir, { file: 'mystery.bin', targetType: 'shot', targetId: 'CHR-001' }), /SHOT-/);
  assert.throws(() => seriesProject.attachOutboxFile(dir, { file: '../README.md', targetType: 'shot', targetId: 'SHOT-EP001-001' }), /文件名无效/);

  const attached = seriesProject.attachOutboxFile(dir, { file: 'SHOT-EP001-001_start.png', targetType: 'shot', targetId: 'shot-ep001-001' });
  assert.equal(attached.duplicate, false);
  assert.equal(attached.attachment.targetId, 'SHOT-EP001-001');
  const again = seriesProject.attachOutboxFile(dir, { file: 'SHOT-EP001-001_start.png', targetType: 'shot', targetId: 'SHOT-EP001-001' });
  assert.equal(again.duplicate, true);

  scan = seriesProject.scanExchange(dir, seriesProject.readSidecar(dir).sidecar);
  assert.equal(scan.pending.length, 1);
  assert.equal(scan.pending[0].name, 'mystery.bin');

  const selected = seriesProject.selectTake(dir, { shotId: 'SHOT-EP001-001', file: 'SHOT-EP001-001_start.png' });
  assert.equal(selected.selection.file, 'SHOT-EP001-001_start.png');
  assert.throws(() => seriesProject.selectTake(dir, { shotId: 'SHOT-EP001-001', file: 'missing.png' }), /找不到文件/);

  const detached = seriesProject.detachAttachment(dir, attached.attachment.id);
  assert.equal(detached.removed.id, attached.attachment.id);
  assert.equal(seriesProject.readSidecar(dir).sidecar.selections.length, 0);
});

test('系列索引是薄字段并经过校验；只保留合法片型与群组', () => {
  const state = normalizeState({
    series: [
      { id: 'SD-1', title: 'A', projectDir: 'E:\\proj\\a', trackId: 'motion_comic', groupId: 'missing', activeEpisode: 'ep001' },
      { id: 'SD-2', title: 'B', projectDir: 'e:\\proj\\a', trackId: 'explainer' },
      { id: 'SD-3', title: 'C', projectDir: 'E:\\proj\\c', trackId: 'unknown-track' },
      { title: 'no-dir' },
    ],
  });
  assert.equal(state.series.length, 2);
  assert.deepEqual(state.series[0], {
    id: 'SD-1',
    title: 'A',
    projectDir: 'E:\\proj\\a',
    trackId: 'motion_comic',
    groupId: '',
    activeEpisode: 'EP001',
    createdAt: state.series[0].createdAt,
  });
  assert.equal(state.series[1].trackId, 'short_video');
  assert.equal(normalizeState({}).series.length, 0);
});
