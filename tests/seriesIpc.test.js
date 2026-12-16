'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const fakeElectron = {
  app: { getPath: () => '', getVersion: () => '0.0.0-test' },
  BrowserWindow: class FakeBrowserWindow {},
  Menu: { buildFromTemplate: () => ({ popup() {} }) },
  nativeTheme: { shouldUseDarkColors: false },
  shell: { openExternal: async () => {}, openPath: async () => '' },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showMessageBox: async () => ({}) },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  clipboard: { writeText() {} },
  WebContentsView: class FakeWebContentsView {},
  session: {
    fromPartition() {
      return {
        setProxy: async () => {},
        setUserAgent() {},
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
        on() {},
        cookies: { get: async () => [], set: async () => {}, flush() {} },
      };
    },
  },
};
const originalLoad = Module._load;
Module._load = function loadWithFakeElectron(request, parent, isMain) {
  if (request === 'electron') return fakeElectron;
  return originalLoad.call(this, request, parent, isMain);
};
let registerIpc;
try {
  ({ registerIpc } = require('../src/main/ipc'));
} finally {
  Module._load = originalLoad;
}
const { normalizeState } = require('../src/main/lib/validation');
const { IPC_CONTRACTS, validateIpcArgs } = require('../src/main/lib/ipcContract');

const TRUSTED_EVENT = { senderFrame: { url: 'file:///C:/MuseDeck/src/renderer/index.html' } };

function createHarness(state) {
  const handlers = new Map();
  const persisted = [];
  const ctx = {
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    app: { getPath: () => '' },
    logger: { info() {}, warn() {}, error() {} },
    windows: {
      has: () => false,
      isLive: () => false,
      liveCount: 0,
      isEmbeddedMode: () => true,
      listOpen: () => ({}),
      updateTitle() {},
      refreshFingerprint() {},
      refreshAllFingerprints() {},
      applyProxy: async () => {},
      removeAccount: async () => {},
      isOpening: () => false,
    },
    state: normalizeState(state),
    persist: (reason) => persisted.push(reason),
    broadcast() {},
    updater: null,
    quota: null,
    group: null,
    paths: { dataDir: '' },
    dashboard: () => null,
    applySettings() {},
    openAccountById: async () => ({}),
    getChatHistory: () => ({}),
    applyChatHistory: (patch) => patch,
    mergeChatHistory: (history) => ({ history, changed: true, revision: 1 }),
    pruneChatHistory() {},
  };
  registerIpc(ctx);
  const invoke = async (channel, ...args) => handlers.get(channel)(TRUSTED_EVENT, ...validateIpcArgs(channel, args));
  return { ctx, invoke, persisted, channels: [...handlers.keys()] };
}

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-series-ipc-'));
  fs.writeFileSync(path.join(dir, 'short-drama.json'), JSON.stringify({
    project_id: 'SD-IPC0001', title: 'IPC 测试', format: { aspect_ratio: '9:16', episode_count: 1, target_seconds_per_episode: 60 },
  }));
  const ep = path.join(dir, '剧集', 'EP001');
  fs.mkdirSync(ep, { recursive: true });
  for (const name of ['剧本.md', '视觉设定.md', '分镜.md', '图片提示词.md', '视频提示词.md']) {
    fs.writeFileSync(path.join(ep, name), `# ${name}\n`);
  }
  fs.writeFileSync(path.join(ep, '分镜.md'), '# EP001 分镜\n\n## SHOT-EP001-001 · 开场\n');
  fs.writeFileSync(path.join(ep, '视觉设定.md'), '# EP001\n\n## 人物\n- ID：CHR-001\n');
  return dir;
}

test('IPC 契约包含全部系列通道且与实现一致', () => {
  const { channels } = createHarness({});
  assert.deepEqual([...channels].sort(), Object.keys(IPC_CONTRACTS).sort());
  assert.ok(channels.includes('series:catalog'));
  assert.ok(channels.includes('series:add'));
  assert.ok(channels.includes('series:open-toonflow'));
});

test('全系列 IPC 端到端：登记→任务卡→闸门→审片→inbox/outbox 归档→安装岗位卡→移除', async () => {
  const projectDir = makeProject();
  const { ctx, invoke, persisted } = createHarness({});
  const catalog = await invoke('series:catalog');
  assert.equal(catalog.ok, true, catalog.error);
  assert.equal(catalog.data.tracks.length, 3);
  assert.equal(catalog.data.roles.length, 12);

  const added = await invoke('series:add', { projectDir, trackId: 'motion_comic' });
  assert.equal(added.ok, true, added.error);
  assert.equal(added.data.entry.id, 'SD-IPC0001');
  assert.equal(added.data.entry.activeEpisode, 'EP001');
  assert.equal(added.data.project.sidecar.trackId, 'motion_comic');
  assert.ok(fs.existsSync(path.join(projectDir, '.musedeck', 'state.json')));

  const list = await invoke('series:list');
  assert.equal(list.data.length, 1);
  assert.equal(list.data[0].project.episodes[0].shots[0].id, 'SHOT-EP001-001');

  const card = await invoke('series:task-card', {
    id: 'SD-IPC0001',
    roleKey: 'frame',
    episode: 'EP001',
    shotIds: ['SHOT-EP001-001'],
    task: '出首帧候选',
    compact: true,
  });
  assert.equal(card.ok, true, card.error);
  assert.ok(card.data.length <= 3200);
  assert.ok(card.data.text.includes('SHOT-EP001-001'));
  const badCard = await invoke('series:task-card', { id: 'SD-IPC0001', roleKey: 'frame', shotIds: ['SHOT-EP001-404'] });
  assert.equal(badCard.ok, false);
  assert.match(badCard.error, /不在/);

  const gate = await invoke('series:set-gate', { id: 'SD-IPC0001', gate: 'previs', status: 'approved', note: '关键镜预演通过' });
  assert.equal(gate.ok, true, gate.error);
  const badGate = await invoke('series:set-gate', { id: 'SD-IPC0001', gate: 'script', status: 'approved' });
  assert.equal(badGate.ok, false);

  const review = await invoke('series:review-add', { id: 'SD-IPC0001', episode: 'EP001', shotId: 'SHOT-EP001-001', verdict: 'pass', roleKey: 'review', note: '首帧通过' });
  assert.equal(review.ok, true, review.error);
  const badReview = await invoke('series:review-add', { id: 'SD-IPC0001', episode: 'EP001', shotId: 'SHOT-EP001-404', verdict: 'pass', note: 'x' });
  assert.equal(badReview.ok, false);

  const inbox = await invoke('series:inbox-task-card', { id: 'SD-IPC0001', roleKey: 'frame', episode: 'EP001', text: card.data.text });
  assert.equal(inbox.ok, true, inbox.error);
  assert.match(inbox.data.file, /^task-EP001-frame/);
  const customInbox = await invoke('series:inbox-write', { id: 'SD-IPC0001', name: 'EP001_预演单.md', content: '# 预演单' });
  assert.equal(customInbox.ok, true, customInbox.error);

  const outbox = path.join(projectDir, 'exchange', 'toonflow', 'outbox');
  fs.mkdirSync(outbox, { recursive: true });
  fs.writeFileSync(path.join(outbox, 'SHOT-EP001-001_start.png'), Buffer.from('png'));
  const attach = await invoke('series:attach', { id: 'SD-IPC0001', file: 'SHOT-EP001-001_start.png', targetType: 'shot', targetId: 'SHOT-EP001-001', note: '首帧' });
  assert.equal(attach.ok, true, attach.error);
  assert.equal(attach.data.attachment.targetId, 'SHOT-EP001-001');
  const badAttach = await invoke('series:attach', { id: 'SD-IPC0001', file: 'SHOT-EP001-001_start.png', targetType: 'shot', targetId: 'SHOT-EP001-404' });
  assert.equal(badAttach.ok, false);

  const take = await invoke('series:select-take', { id: 'SD-IPC0001', episode: 'EP001', shotId: 'SHOT-EP001-001', file: 'SHOT-EP001-001_start.png' });
  assert.equal(take.ok, true, take.error);
  const detail = await invoke('series:list');
  assert.equal(detail.data[0].project.sidecar.selections.length, 1);
  assert.equal(detail.data[0].project.sidecar.reviews.length, 1);
  assert.equal(detail.data[0].project.sidecar.gates.previs.status, 'approved');
  assert.equal(detail.data[0].project.exchange.pending.length, 0);

  const installed = await invoke('series:install-roles', { all: true });
  assert.equal(installed.ok, true, installed.error);
  assert.equal(installed.data.installed.length, 12);
  assert.ok(installed.data.installed.every((skill) => skill.group === '全系列' && skill.roleKey));
  const installedAgain = await invoke('series:install-roles', { all: true });
  assert.equal(installedAgain.data.installed.length, 0);
  assert.equal(installedAgain.data.skipped.length, 12);
  assert.equal(ctx.state.skills.length, 12);

  const settings = await invoke('settings:update', { toonflowPath: 'C:\\Toonflow\\startupLauncher.exe' });
  assert.equal(settings.ok, true, settings.error);
  assert.equal(ctx.state.settings.toonflowPath, 'C:\\Toonflow\\startupLauncher.exe');

  const updated = await invoke('series:update', { id: 'SD-IPC0001', patch: { trackId: 'explainer', activeEpisode: 'EP001' } });
  assert.equal(updated.ok, true, updated.error);
  assert.equal(ctx.state.series[0].trackId, 'explainer');
  assert.equal(updated.data.project.sidecar.trackId, 'explainer');
  const badEpisode = await invoke('series:update', { id: 'SD-IPC0001', patch: { activeEpisode: 'EP999' } });
  assert.equal(badEpisode.ok, false);
  assert.equal(ctx.state.series[0].activeEpisode, 'EP001');

  const removed = await invoke('series:remove', 'SD-IPC0001');
  assert.equal(removed.ok, true);
  assert.equal(ctx.state.series.length, 0);
  assert.ok(fs.existsSync(projectDir), '移除登记不删除项目文件');
  assert.ok(persisted.includes('series-added'));
  assert.ok(persisted.includes('series-removed'));
});

test('登记损坏 sidecar 的项目会被拒绝，不修改项目也不写入系列索引', async () => {
  const projectDir = makeProject();
  fs.mkdirSync(path.join(projectDir, '.musedeck'), { recursive: true });
  const sidecarFile = path.join(projectDir, '.musedeck', 'state.json');
  fs.writeFileSync(sidecarFile, '{ broken json', 'utf8');
  const { ctx, invoke } = createHarness({});
  const added = await invoke('series:add', { projectDir, trackId: 'motion_comic' });
  assert.equal(added.ok, false);
  assert.match(added.error, /解析失败/);
  assert.equal(ctx.state.series.length, 0);
  assert.equal(fs.readFileSync(sidecarFile, 'utf8'), '{ broken json', '损坏的 sidecar 不得被覆盖');
});

test('任务卡与闸门在未登记系列上会报错；添加不存在的目录会被拒绝', async () => {
  const { invoke } = createHarness({});
  const missing = await invoke('series:add', { projectDir: path.join(os.tmpdir(), 'musedeck-no-such-dir-xyz'), trackId: 'motion_comic' });
  assert.equal(missing.ok, false);
  const badTrack = await invoke('series:add', { projectDir: makeProject(), trackId: 'nope' });
  assert.equal(badTrack.ok, false);
  const card = await invoke('series:task-card', { id: 'SD-404', roleKey: 'writer', task: 'x' });
  assert.equal(card.ok, false);
  assert.match(card.error, /系列不存在/);
});
