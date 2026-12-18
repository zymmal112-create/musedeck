'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

// Stub 'electron' before loading ipc.js (see windows.test.js).
const fakeElectron = {
  app: { getPath: () => '', getVersion: () => '0.0.0-test' },
  BrowserWindow: class FakeBrowserWindow {},
  Menu: { buildFromTemplate: () => ({ popup() {} }) },
  nativeTheme: { shouldUseDarkColors: false },
  shell: { openExternal: async () => {} },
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
const { CanvasStore, emptyCanvas } = require('../src/main/lib/canvas');
const { resolveMediaFile, mediaFilenameFromUrl } = require('../src/main/lib/mediaProtocol');
const { IPC_CONTRACTS, validateIpcArgs } = require('../src/main/lib/ipcContract');

const TRUSTED_EVENT = { senderFrame: { url: 'file:///C:/MuseDeck/src/renderer/index.html' } };

function createHarness(state, overrides = {}) {
  const handlers = new Map();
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
      ...(overrides.windows || {}),
    },
    state,
    persist: overrides.persist || (() => {}),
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
    ...(overrides.ctx || {}),
  };
  registerIpc(ctx);
  return {
    channels: [...handlers.keys()],
    invoke: (channel, ...args) => handlers.get(channel)(TRUSTED_EVENT, ...args),
  };
}

test('account:update 不会删除解密失败后保留的代理密文，也不向渲染层回传密码', async () => {
  const state = normalizeState({
    accounts: [{
      name: '甲',
      proxy: { mode: 'http', host: '127.0.0.1', port: 8080, username: 'user', passwordEnc: 'ciphertext' },
    }],
  });
  const account = state.accounts[0];
  const { invoke } = createHarness(state);

  const kept = await invoke('account:update', account.id, {
    name: '乙',
    proxy: { mode: 'http', host: '127.0.0.1', port: 8080, username: 'user' },
  });
  assert.equal(kept.ok, true);
  assert.equal(state.accounts[0].proxy.passwordEnc, 'ciphertext');
  assert.equal(state.accounts[0].proxy.password, '');
  assert.equal(kept.data.proxy.password, '');
  assert.equal('passwordEnc' in kept.data.proxy, false);
  assert.equal(kept.data.proxy.hasPassword, true);

  const blocked = await invoke('account:update', account.id, {
    proxy: { mode: 'http', host: '10.0.0.2', port: 8080, username: 'user' },
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /重新填写代理密码/);
  assert.equal(state.accounts[0].proxy.host, '127.0.0.1');
  assert.equal(state.accounts[0].proxy.passwordEnc, 'ciphertext');

  const replaced = await invoke('account:update', account.id, {
    proxy: { mode: 'http', host: '127.0.0.1', port: 8080, username: 'user', password: 'new-secret' },
  });
  assert.equal(replaced.ok, true);
  assert.equal(state.accounts[0].proxy.password, 'new-secret');
  assert.equal(state.accounts[0].proxy.passwordEnc, '');
  assert.equal(replaced.data.proxy.password, '');
  assert.equal('passwordEnc' in replaced.data.proxy, false);
});

test('settings:update 保留解密失败的代理池密文，也不向渲染层回传池密码', async () => {
  const state = normalizeState({
    settings: {
      proxyPool: {
        enabled: true,
        host: 'proxy.example',
        port: 3010,
        usernameTemplate: 'user-{sid}',
        passwordEnc: 'pool-ciphertext',
      },
    },
  });
  const { invoke } = createHarness(state);

  const kept = await invoke('settings:update', {
    theme: 'dark',
    proxyPool: {
      enabled: true,
      host: 'proxy.example',
      port: 3010,
      usernameTemplate: 'user-{sid}',
      states: '',
      cities: '',
    },
  });
  assert.equal(kept.ok, true);
  assert.equal(state.settings.proxyPool.passwordEnc, 'pool-ciphertext');
  assert.equal(state.settings.proxyPool.password, '');
  assert.equal(kept.data.proxyPool.password, '');
  assert.equal('passwordEnc' in kept.data.proxyPool, false);
  assert.equal(kept.data.proxyPool.hasPassword, true);

  const blocked = await invoke('settings:update', {
    proxyPool: {
      enabled: true,
      host: 'evil.example',
      port: 3010,
      usernameTemplate: 'user-{sid}',
      states: '',
      cities: '',
    },
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /重新填写代理池密码/);
  assert.equal(state.settings.proxyPool.host, 'proxy.example');
  assert.equal(state.settings.proxyPool.passwordEnc, 'pool-ciphertext');

  const replaced = await invoke('settings:update', {
    proxyPool: {
      enabled: true,
      host: 'proxy.example',
      port: 3010,
      usernameTemplate: 'user-{sid}',
      password: 'new-pool-secret',
    },
  });
  assert.equal(replaced.ok, true);
  assert.equal(state.settings.proxyPool.password, 'new-pool-secret');
  assert.equal(state.settings.proxyPool.passwordEnc, '');
});

test('skill:delete 会解除账号与 Agent 上挂载的该技能', async () => {
  const state = normalizeState({
    skills: [{ id: 'skill-1', name: '测试技能', content: '测试内容' }],
    accounts: [{ id: 'account-1', name: '甲', skillId: 'skill-1' }],
    agents: [{
      id: 'agent-1',
      name: 'Agent',
      kind: 'openai',
      baseUrl: 'http://127.0.0.1:1234',
      model: 'local',
      skillId: 'skill-1',
    }],
  });
  const { invoke } = createHarness(state);

  const result = await invoke('skill:delete', 'skill-1');
  assert.equal(result.ok, true);
  assert.equal(state.accounts[0].skillId, '');
  assert.equal(state.agents[0].skillId, '');
});

test('chat:turn 首次安装技能，之后只发精简接力卡，技能或公告变化时重装', async () => {
  const state = normalizeState({
    skills: [{ id: 'skill-edit', name: '剪辑', content: '剪辑技能正文：在 Muse 里生成 10 秒竖屏成片。' }],
    accounts: [{ id: 'acct-edit', name: 'aa', skillId: 'skill-edit' }],
  });
  const prompts = [];
  const persisted = [];
  let currentUrl = 'https://muse.ai/chat/abc';
  const { invoke } = createHarness(state, {
    windows: { getUrl: () => currentUrl },
    persist: (reason) => persisted.push(reason),
    ctx: {
      group: {
        turn: async ({ prompt, onSent }) => {
          prompts.push(prompt);
          if (onSent) await onSent();
          return { ok: true, text: '本棒完成' };
        },
      },
    },
  });
  const payload = {
    id: 'acct-edit',
    mode: 'collab',
    topic: '10秒竖屏成片',
    notice: 'hh → ss → dd → aa，交付时 @ 下一位。',
    userMessage: '按上一棒脚本生成成片',
    messages: [{ role: 'member', name: 'dd', text: '脚本定稿：三句话，每句 3 秒。' }],
  };

  const first = await invoke('chat:turn', payload);
  assert.equal(first.ok, true);
  assert.equal(first.data.installed, true);
  assert.ok(first.data.prompt.includes('一次性技能安装'));
  assert.ok(first.data.prompt.includes('剪辑技能正文'));
  assert.ok(first.data.prompt.includes('hh → ss → dd → aa'));
  assert.equal(state.accounts[0].skillSync.hash.length, 32);
  assert.equal(state.accounts[0].skillSync.page, currentUrl);
  assert.deepEqual(persisted, ['skill-installed']);

  const second = await invoke('chat:turn', payload);
  assert.equal(second.ok, true);
  assert.equal(second.data.installed, false);
  assert.ok(second.data.prompt.includes('按已安装技能'));
  assert.ok(second.data.prompt.includes('（剪辑）'));
  assert.ok(!second.data.prompt.includes('剪辑技能正文'));
  assert.ok(!second.data.prompt.includes('hh → ss → dd → aa'));
  assert.ok(second.data.prompt.length <= 1500);

  state.skills[0] = { ...state.skills[0], content: '剪辑技能正文 v2：换口语短词兜底。' };
  const third = await invoke('chat:turn', payload);
  assert.equal(third.data.installed, true);
  assert.ok(third.data.prompt.includes('剪辑技能正文 v2'));

  const noticeChanged = await invoke('chat:turn', { ...payload, notice: '新的交接规则：一次只 @1 人。' });
  assert.equal(noticeChanged.data.installed, true);
  assert.ok(noticeChanged.data.prompt.includes('新的交接规则'));

  currentUrl = 'https://muse.ai/chat/def';
  const pageChanged = await invoke('chat:turn', payload);
  assert.equal(pageChanged.data.installed, true);
  assert.equal(state.accounts[0].skillSync.page, currentUrl);
  assert.equal(prompts.length, 5);
});

test('chat:turn toonflowDrive 在 6000 字内附带精简指南并透传完整工具结果', async () => {
  const state = normalizeState({
    skills: [{ id: 'skill-edit', name: '剪辑', content: '剪辑技能正文：生成 10 秒竖屏成片。' }],
    accounts: [{ id: 'acct-edit', name: 'aa', skillId: 'skill-edit' }],
  });
  const prompts = [];
  const { invoke } = createHarness(state, {
    windows: { getUrl: () => 'https://muse.ai/chat/abc' },
    ctx: {
      group: {
        turn: async ({ prompt, onSent }) => {
          prompts.push(prompt);
          if (onSent) await onSent();
          return { ok: true, text: '完成' };
        },
      },
    },
  });
  // First drive turn installs the skill and still carries the compact guide.
  await invoke('chat:turn', {
    id: 'acct-edit',
    mode: 'chat',
    single: true,
    userMessage: '开始做短片',
    messages: [],
    toonflowDrive: true,
    toolResult: '',
  });
  assert.ok(prompts[0].includes('【Toonflow 画布操控】'));
  assert.ok(prompts[0].length <= 6000);

  const toolResult = `- museStatus 成功：${JSON.stringify({
    canvasId: '画布1.json',
    nodes: [{ id: 'n1', label: '剧本', type: 'remote-textNode' }],
  })}`;
  const payload = {
    id: 'acct-edit',
    mode: 'chat',
    single: true,
    userMessage: '系统已执行你在 Toonflow 发起的工具调用，结果见下。',
    messages: [{ role: 'member', name: 'aa', text: '（正在操作 Toonflow…）' }],
    toonflowDrive: true,
    toolResult,
  };
  const driven = await invoke('chat:turn', payload);
  assert.equal(driven.ok, true);
  const prompt = prompts[prompts.length - 1];
  assert.ok(prompt.length <= 6000, `超长：${prompt.length}`);
  assert.ok(prompt.includes('【Toonflow 画布操控】'));
  assert.ok(prompt.includes('museStatus'));
  assert.ok(prompt.includes('【Toonflow 工具执行结果】'));
  assert.ok(prompt.includes('"id":"n1"'));
  assert.ok(prompt.includes('系统已执行你在 Toonflow 发起的工具调用'));

  await invoke('chat:turn', { ...payload, toonflowDrive: false, toolResult: '' });
  const plain = prompts[prompts.length - 1];
  assert.equal(plain.includes('【Toonflow 画布操控】'), false);
  assert.equal(plain.includes('【Toonflow 工具执行结果】'), false);
});

test('chat:turn Agent 路径附带完整指南并把工具结果交给模型', async () => {
  const state = normalizeState({
    agents: [{
      id: 'agent-1',
      name: 'Muse',
      kind: 'openai',
      baseUrl: 'https://api.example.com/v1',
      model: 'model-1',
      apiKey: 'sk-saved',
    }],
  });
  const { invoke } = createHarness(state);
  const originalFetch = global.fetch;
  const requests = [];
  try {
    global.fetch = async (url, init) => {
      requests.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ choices: [{ message: { content: '继续搭建' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const res = await invoke('chat:turn', {
      id: 'agent-1',
      memberKind: 'agent',
      mode: 'chat',
      single: true,
      userMessage: '系统已执行你在 Toonflow 发起的工具调用，结果见下。',
      messages: [],
      toonflowDrive: true,
      toolResult: '- addMediaNode 成功：{"node":{"id":"n1"}}',
    });
    assert.equal(res.ok, true);
    assert.equal(res.data.result.ok, true);
    assert.ok(res.data.prompt.includes('museStatus'));
    const body = requests[0].body;
    assert.ok(body.messages[0].content.includes('museStatus'));
    assert.ok(body.messages[0].content.includes('generateNode'));
    const last = body.messages[body.messages.length - 1];
    assert.ok(last.content.includes('【Toonflow 工具执行结果】'));
    assert.ok(last.content.includes('"id":"n1"'));
  } finally {
    global.fetch = originalFetch;
  }
});

test('skill:media-pack 会把旧版自编技能原地升级，并清除账号安装指纹', async () => {
  const state = normalizeState({
    skills: [{
      id: 'skill-hh-old',
      name: '选题侦察',
      group: '自媒体',
      description: '搜热点选选题，并为选题定型（6种视频类型选1个）',
      content: '旧版简短的选题说明。',
    }],
    accounts: [{
      id: 'acct-hh',
      name: 'hh',
      skillId: 'skill-hh-old',
      skillSync: { hash: 'old', skillId: 'skill-hh-old', name: '选题侦察', page: 'https://muse.ai/chat/x', installedAt: '2026-01-01T00:00:00.000Z' },
    }],
  });
  const { invoke } = createHarness(state);
  const result = await invoke('skill:media-pack');
  assert.equal(result.ok, true);
  assert.equal(result.data.upgraded.length, 1);
  assert.ok(result.data.upgraded[0].content.length > 900);
  assert.match(result.data.upgraded[0].source, /github\.com/);
  assert.equal(state.accounts[0].skillId, 'skill-hh-old');
  assert.equal(state.accounts[0].skillSync, undefined);
});

test('account:create 在代理池配置非法时回滚，不留下半创建账号', async () => {
  const state = normalizeState({
    settings: {
      proxyPool: {
        enabled: true,
        host: 'bad host',
        port: 3010,
        usernameTemplate: 'user-{sid}',
        password: 'pool-secret',
      },
    },
  });
  const { invoke } = createHarness(state);

  const result = await invoke('account:create', { name: '半成品' });
  assert.equal(result.ok, false);
  assert.equal(state.accounts.length, 0);
});

test('account:delete 等待窗口层完成清理后再删除账号状态和群成员', async () => {
  const state = normalizeState({
    accounts: [
      { id: 'acct-delete-a', name: '甲' },
      { id: 'acct-delete-b', name: '乙' },
    ],
    groups: [{ id: 'group-delete', name: '测试群', memberIds: ['acct-delete-a', 'acct-delete-b'] }],
  });
  const events = [];
  const { invoke } = createHarness(state, {
    windows: {
      removeAccount: async (id) => {
        events.push(`remove-start:${id}`);
        assert.equal(state.accounts.some((account) => account.id === id), true);
        await new Promise((resolve) => setTimeout(resolve, 5));
        assert.equal(state.accounts.some((account) => account.id === id), true);
        events.push(`remove-end:${id}`);
      },
    },
    persist: (reason) => events.push(`persist:${reason}`),
    ctx: {
      pruneChatHistory: (validKeys) => events.push(`prune:${[...validKeys].sort().join(',')}`),
    },
  });

  const result = await invoke('account:delete', 'acct-delete-a');
  assert.equal(result.ok, true);
  assert.equal(state.accounts.some((account) => account.id === 'acct-delete-a'), false);
  assert.equal(state.groups.length, 0);
  assert.deepEqual(events, [
    'remove-start:acct-delete-a',
    'remove-end:acct-delete-a',
    'prune:s:acct-delete-b',
    'persist:account-deleted',
  ]);
});

test('account:update 在账号打开过程中也会排队应用新代理', async () => {
  const state = normalizeState({
    accounts: [{
      id: 'acct-opening',
      name: '甲',
      proxy: { mode: 'http', host: '127.0.0.1', port: 8080, username: 'user', password: 'saved' },
    }],
  });
  const applied = [];
  const { invoke } = createHarness(state, {
    windows: {
      has: () => false,
      isOpening: (id) => id === 'acct-opening',
      applyProxy: async (id, proxy) => applied.push(`${id}:${proxy.host}`),
    },
  });

  const result = await invoke('account:update', 'acct-opening', {
    proxy: { mode: 'http', host: '10.0.0.2', port: 8080, username: 'user', password: 'new-secret' },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(applied, ['acct-opening:10.0.0.2']);
});

test('account:open-all 不把被取消的打开计入 opened', async () => {
  const state = normalizeState({
    accounts: [
      { id: 'acct-open-a', name: '甲' },
      { id: 'acct-open-b', name: '乙' },
    ],
  });
  const calls = [];
  const { invoke } = createHarness(state, {
    ctx: {
      openAccountById: async (id) => {
        calls.push(id);
        return { id, mode: 'embedded', ...(id === 'acct-open-a' ? { cancelled: true } : {}) };
      },
    },
  });

  const result = await invoke('account:open-all');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(calls, ['acct-open-a', 'acct-open-b']);
  assert.equal(result.data.opened, 1);
  assert.equal(result.data.failed, 0);
});

test('agent:update 更换接口地址时必须重新填写 API 密钥，且失败不产生半更新', async () => {
  const state = normalizeState({
    agents: [{
      id: 'agent-1',
      name: 'Agent',
      kind: 'openai',
      baseUrl: 'https://api.example.com/v1',
      model: 'model-1',
      apiKey: 'sk-saved',
    }],
  });
  const { invoke } = createHarness(state);

  const sameUrl = await invoke('agent:update', 'agent-1', { model: 'model-2' });
  assert.equal(sameUrl.ok, true);
  assert.equal(state.agents[0].apiKey, 'sk-saved');

  const changedPath = await invoke('agent:update', 'agent-1', {
    baseUrl: 'https://api.example.com/v2',
  });
  assert.equal(changedPath.ok, false);
  assert.match(changedPath.error, /重新填写 API 密钥/);
  assert.equal(state.agents[0].baseUrl, 'https://api.example.com/v1');

  const blocked = await invoke('agent:update', 'agent-1', {
    name: '改名不应落地',
    baseUrl: 'https://evil.example/v1',
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /重新填写 API 密钥/);
  assert.equal(state.agents[0].name, 'Agent');
  assert.equal(state.agents[0].baseUrl, 'https://api.example.com/v1');

  const replaced = await invoke('agent:update', 'agent-1', {
    baseUrl: 'https://evil.example/v1',
    apiKey: 'sk-new',
  });
  assert.equal(replaced.ok, true);
  assert.equal(state.agents[0].apiKey, 'sk-new');
  assert.equal(replaced.data.hasKey, true);
  assert.equal('apiKey' in replaced.data, false);
});

function proxyHeaderOf(raw) {
  const line = String(raw).split(/\r?\n/).find((item) => /^Proxy-Authorization:/i.test(item)) || '';
  const token = line.split(/\s+/).pop() || '';
  return token ? Buffer.from(token, 'base64').toString('utf8') : '';
}

test('proxy:test 只对相同的 host/port/username 复用已保存密码', async () => {
  const captured = [];
  const server = net.createServer((socket) => {
    let raw = '';
    socket.on('data', (chunk) => {
      raw += chunk.toString('latin1');
      if (!raw.includes('\r\n\r\n')) return;
      captured.push(raw);
      socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n');
    });
    socket.on('error', () => {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const state = normalizeState({
      accounts: [{
        name: '甲',
        proxy: {
          mode: 'http',
          host: 'stored-proxy.invalid',
          port: 3128,
          username: 'user',
          password: 'saved-secret',
        },
      }],
    });
    const account = state.accounts[0];
    const { invoke } = createHarness(state);

    const result = await invoke('proxy:test', {
      mode: 'http',
      host: '127.0.0.1',
      port,
      username: 'user',
      accountId: account.id,
    });
    assert.equal(result.ok, true);
    assert.equal(result.data.ok, false);
    assert.equal(captured.length, 1);
    assert.notEqual(proxyHeaderOf(captured[0]), 'user:saved-secret');

    state.accounts[0].proxy.host = '127.0.0.1';
    state.accounts[0].proxy.port = port;
    const sameTarget = await invoke('proxy:test', {
      mode: 'http',
      host: '127.0.0.1',
      port,
      username: 'user',
      accountId: account.id,
    });
    assert.equal(sameTarget.ok, true);
    assert.equal(captured.length, 2);
    assert.equal(proxyHeaderOf(captured[1]), 'user:saved-secret');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('skill:online-import 在流式响应超过 256KB 时立即中止', async () => {
  const state = normalizeState({ skills: [] });
  const { invoke } = createHarness(state);
  const originalFetch = global.fetch;
  let canceled = false;
  global.fetch = async () => new Response(new ReadableStream({
    start(controller) {
      const chunk = new Uint8Array(64 * 1024).fill(97);
      for (let index = 0; index < 8; index += 1) controller.enqueue(chunk);
      controller.close();
    },
    cancel() {
      canceled = true;
    },
  }), { status: 200 });
  try {
    const result = await invoke('skill:online-import', 'https://raw.githubusercontent.com/owner/repo/main/skill.md');
    assert.equal(result.ok, false);
    assert.match(result.error, /文件过大/);
    assert.equal(canceled, true);
    assert.equal(state.skills.length, 0);
  } finally {
    global.fetch = originalFetch;
  }
});

test('skill:create 忽略客户端传入的 id 与时间戳，避免重复技能 id', async () => {
  const state = normalizeState({
    skills: [{ id: 'existing-skill', name: '已有技能', content: '已有内容' }],
  });
  const { invoke } = createHarness(state);

  const result = await invoke('skill:create', {
    id: 'existing-skill',
    createdAt: '1999-01-01',
    updatedAt: '1999-01-01',
    name: '新技能',
    content: '新内容',
  });
  assert.equal(result.ok, true);
  assert.notEqual(result.data.id, 'existing-skill');
  assert.equal(state.skills.length, 2);
  assert.equal(state.skills[1].id, result.data.id);
  assert.notEqual(state.skills[1].createdAt, '1999-01-01');
  assert.notEqual(state.skills[1].updatedAt, '1999-01-01');
});

test('chat-history:apply 只把增量 patch 交给主进程存储', async () => {
  const state = normalizeState({
    accounts: [{ id: 'acct-chat', name: '甲' }],
  });
  let received = null;
  const { invoke } = createHarness(state, {
    ctx: {
      applyChatHistory: (patch) => {
        received = patch;
        return { changed: true, revision: 7 };
      },
    },
  });
  const patch = {
    upsert: { 's:acct-chat': [{ role: 'user', text: '你好', ts: 1 }] },
    remove: ['s:old'],
  };
  const result = await invoke('chat-history:apply', patch);
  assert.equal(result.ok, true);
  assert.deepEqual(received, {
    upsert: { 's:acct-chat': [{ role: 'user', text: '你好', ts: 1 }] },
    remove: ['s:old'],
  });
  assert.equal(result.data.revision, 7);
});

test('chat-history:apply 拒绝已删除账号或群聊的会话，并覆盖其陈旧写入', async () => {
  const state = normalizeState({
    accounts: [{ id: 'acct-chat', name: '甲' }],
  });
  let received = null;
  const { invoke } = createHarness(state, {
    ctx: {
      applyChatHistory: (patch) => {
        received = patch;
        return { changed: true, revision: 3 };
      },
    },
  });
  const result = await invoke('chat-history:apply', {
    upsert: {
      's:acct-chat': [{ role: 'user', text: '有效', ts: 1 }],
      's:ghost': [{ role: 'user', text: '已删除账号', ts: 2 }],
    },
    remove: ['s:other'],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(received.upsert), ['s:acct-chat']);
  assert.deepEqual(received.remove.sort(), ['s:ghost', 's:other']);
  assert.deepEqual(result.data.rejected, ['s:ghost']);
});

test('muse:generate 校验提示词和参考素材并把附件路径交给 group.turn', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-muse-ipc-'));
  const image = path.join(dir, 'poster.webp');
  const video = path.join(dir, 'clip.mp4');
  const note = path.join(dir, 'note.txt');
  fs.writeFileSync(image, Buffer.from([1, 2, 3]));
  fs.writeFileSync(video, Buffer.from([4, 5, 6, 7]));
  fs.writeFileSync(note, 'text');
  const state = normalizeState({ accounts: [{ id: 'acct-muse', name: 'aa' }] });
  const calls = [];
  const { invoke } = createHarness(state, {
    ctx: {
      group: {
        turn: async (payload) => {
          calls.push(payload);
          return { ok: true, text: '生成完成', media: [{ kind: 'image', src: 'https://muse.ai/x.png' }] };
        },
      },
    },
  });
  try {
    const result = await invoke('muse:generate', {
      id: 'acct-muse',
      prompt: '参考海报风格生成主视觉',
      references: [image, video, image],
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].id, 'acct-muse');
    assert.equal(calls[0].prompt, '参考海报风格生成主视觉');
    assert.deepEqual(calls[0].attachments, [image, video]);
    assert.equal(calls[0].timeoutMs, 20 * 60 * 1000);
    assert.equal(result.data.result.text, '生成完成');
    assert.deepEqual(result.data.references.map((ref) => ref.kind), ['image', 'video']);

    const empty = await invoke('muse:generate', { id: 'acct-muse', prompt: '   ', references: [] });
    assert.equal(empty.ok, false);
    assert.match(empty.error, /请输入提示词/);
    const tooLong = await invoke('muse:generate', { id: 'acct-muse', prompt: '字'.repeat(6001) });
    assert.equal(tooLong.ok, false);
    assert.match(tooLong.error, /6000/);
    const badExt = await invoke('muse:generate', { id: 'acct-muse', prompt: '生成', references: [note] });
    assert.equal(badExt.ok, false);
    assert.match(badExt.error, /不支持的参考素材格式/);
    const missing = await invoke('muse:generate', {
      id: 'acct-muse', prompt: '生成', references: [path.join(dir, 'ghost.png')],
    });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /参考素材不存在/);
    const tooMany = await invoke('muse:generate', {
      id: 'acct-muse',
      prompt: '生成',
      references: Array.from({ length: 9 }, (_, index) => path.join(dir, `f${index}.png`)),
    });
    assert.equal(tooMany.ok, false);
    assert.match(tooMany.error, /最多 8 个/);
    const noAccount = await invoke('muse:generate', { id: 'ghost', prompt: '生成' });
    assert.equal(noAccount.ok, false);
    assert.match(noAccount.error, /账号不存在/);
    assert.equal(calls.length, 1, '校验失败不应调用 group.turn');

    const noGroup = createHarness(state, { ctx: { group: null } });
    const missingGroup = await noGroup.invoke('muse:generate', { id: 'acct-muse', prompt: '生成' });
    assert.equal(missingGroup.ok, false);
    assert.match(missingGroup.error, /群聊模块尚未就绪/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('muse:pick-references 多选图片视频并拒绝不支持的格式', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-muse-pick-'));
  const image = path.join(dir, 'a.png');
  const video = path.join(dir, 'b.mp4');
  const bad = path.join(dir, 'c.txt');
  fs.writeFileSync(image, Buffer.from([1]));
  fs.writeFileSync(video, Buffer.from([2, 3]));
  fs.writeFileSync(bad, 'x');
  const original = fakeElectron.dialog.showOpenDialog;
  try {
    fakeElectron.dialog.showOpenDialog = async (...args) => {
      const options = args[args.length - 1];
      assert.ok(options.properties.includes('multiSelections'));
      return { canceled: false, filePaths: [image, video] };
    };
    const state = normalizeState({});
    const { invoke } = createHarness(state);
    const picked = await invoke('muse:pick-references');
    assert.equal(picked.ok, true, JSON.stringify(picked));
    assert.deepEqual(
      picked.data.map((ref) => [ref.name, ref.kind, ref.size]),
      [['a.png', 'image', 1], ['b.mp4', 'video', 2]],
    );

    fakeElectron.dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    const canceled = await invoke('muse:pick-references');
    assert.equal(canceled.ok, true);
    assert.deepEqual(canceled.data, []);

    fakeElectron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [image, bad] });
    const rejected = await invoke('muse:pick-references');
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /不支持的参考素材格式/);

    fakeElectron.dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: Array.from({ length: 9 }, () => image),
    });
    const overflow = await invoke('muse:pick-references');
    assert.equal(overflow.ok, false);
    assert.match(overflow.error, /最多选择 8 个/);
  } finally {
    fakeElectron.dialog.showOpenDialog = original;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('muse:stop 转发到 group.stop 并返回是否点到停止按钮', async () => {
  const state = normalizeState({ accounts: [{ id: 'acct-stop', name: 'aa' }] });
  const calls = [];
  let nextResult = { ok: true };
  const { invoke } = createHarness(state, {
    ctx: {
      group: {
        stop: async (id) => {
          calls.push(id);
          return nextResult;
        },
      },
    },
  });
  const stopped = await invoke('muse:stop', 'acct-stop');
  assert.equal(stopped.ok, true);
  assert.deepEqual(stopped.data, { stopped: true, reason: '' });
  nextResult = { ok: false, reason: 'no-stop-button' };
  const none = await invoke('muse:stop', 'acct-stop');
  assert.equal(none.data.stopped, false);
  assert.equal(none.data.reason, 'no-stop-button');
  assert.deepEqual(calls, ['acct-stop', 'acct-stop']);
  const ghost = await invoke('muse:stop', 'ghost');
  assert.equal(ghost.ok, false);
  assert.match(ghost.error, /账号不存在/);
});

test('canvas:get/canvas:save 通过 CanvasStore 校验并落盘画布数据', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-canvas-ipc-'));
  try {
    const store = new CanvasStore(path.join(dir, 'canvas.json'));
    const state = normalizeState({});
    const noStore = createHarness(state);
    const fallback = await noStore.invoke('canvas:get');
    assert.equal(fallback.ok, true);
    assert.deepEqual(fallback.data, emptyCanvas());
    const unsaved = await noStore.invoke('canvas:save', { nodes: [] });
    assert.equal(unsaved.ok, false);
    assert.match(unsaved.error, /画布存储未就绪/);

    const { invoke } = createHarness(state, { ctx: { canvasStore: store } });
    const initial = await invoke('canvas:get');
    assert.equal(initial.ok, true);
    assert.deepEqual(initial.data, emptyCanvas());

    const saved = await invoke('canvas:save', {
      viewport: { x: 40, y: -25, scale: 9 },
      nodes: [
        {
          id: 'node-a',
          title: '主视觉',
          x: 100,
          y: 80,
          prompt: '生成海报',
          accountId: 'acct-a',
          references: [{ path: 'musedeck-media://media/ref.png', name: 'ref.png' }],
          status: 'done',
          text: '完成',
          media: [{ kind: 'image', src: 'musedeck-media://media/out.png' }],
        },
        { id: 'node-b', x: 520, y: 80 },
      ],
      edges: [
        { id: 'edge-1', from: 'node-a', to: 'node-b' },
        { id: 'edge-2', from: 'node-a', to: 'ghost' },
      ],
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.deepEqual(saved.data.viewport, { x: 40, y: -25, scale: 2.5 });
    assert.equal(saved.data.nodes.length, 2);
    assert.equal(saved.data.edges.length, 1);
    assert.equal(saved.data.edges[0].from, 'node-a');

    const reloaded = await invoke('canvas:get');
    assert.equal(reloaded.ok, true);
    assert.deepEqual(reloaded.data, saved.data);

    const invalid = await invoke('canvas:save', 'not-an-object');
    assert.equal(invalid.ok, false);
    assert.match(invalid.error, /object/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('canvas:import-media 把本地图片/视频复制进媒体目录并返回安全本地地址', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-canvas-import-'));
  const mediaDir = path.join(dir, 'media');
  const srcDir = path.join(dir, 'src');
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.mkdirSync(srcDir, { recursive: true });
  const image = path.join(srcDir, '海报 参考.png');
  const video = path.join(srcDir, 'clip.mp4');
  const bad = path.join(srcDir, 'notes.txt');
  const existing = path.join(mediaDir, 'existing.png');
  fs.writeFileSync(image, Buffer.from([1, 2, 3, 4]));
  fs.writeFileSync(video, Buffer.from([5, 6, 7]));
  fs.writeFileSync(bad, 'not media');
  fs.writeFileSync(existing, Buffer.from([8, 9]));
  try {
    const state = normalizeState({});
    const { invoke } = createHarness(state, { ctx: { paths: { dataDir: dir, mediaDir } } });
    const imported = await invoke('canvas:import-media', [image, video, existing]);
    assert.equal(imported.ok, true, JSON.stringify(imported));
    assert.deepEqual(imported.data.map((item) => [item.kind, item.name, item.size]), [
      ['image', '海报 参考.png', 4],
      ['video', 'clip.mp4', 3],
      ['image', 'existing.png', 2],
    ]);
    const [imageItem, videoItem, existingItem] = imported.data;
    for (const item of imported.data) {
      assert.match(item.src, /^musedeck-media:\/\/media\/[A-Za-z0-9._-]+$/);
      const resolved = resolveMediaFile(mediaDir, item.src);
      assert.ok(resolved && fs.existsSync(resolved.filePath), `导入后文件应存在：${item.src}`);
    }
    // 含空格/中文的文件名会被重命名为安全文件名并复制；原本就在媒体目录的安全文件直接复用
    assert.notEqual(mediaFilenameFromUrl(imageItem.src), '海报 参考.png');
    assert.deepEqual(fs.readFileSync(resolveMediaFile(mediaDir, imageItem.src).filePath), Buffer.from([1, 2, 3, 4]));
    assert.deepEqual(fs.readFileSync(resolveMediaFile(mediaDir, videoItem.src).filePath), Buffer.from([5, 6, 7]));
    assert.equal(mediaFilenameFromUrl(existingItem.src), 'existing.png');
    assert.equal(fs.existsSync(image), true, '原始文件应保留');

    // 已导入媒体再次导入时复用原文件，不重复复制
    const copiedPath = resolveMediaFile(mediaDir, imageItem.src).filePath;
    const again = await invoke('canvas:import-media', [copiedPath]);
    assert.equal(again.ok, true);
    assert.equal(again.data[0].src, imageItem.src);

    const unsupported = await invoke('canvas:import-media', [bad]);
    assert.equal(unsupported.ok, false);
    assert.match(unsupported.error, /不支持的参考素材格式/);

    const missing = await invoke('canvas:import-media', [path.join(srcDir, 'none.png')]);
    assert.equal(missing.ok, false);
    assert.match(missing.error, /不存在/);

    const overflow = await invoke('canvas:import-media', Array.from({ length: 9 }, () => existing));
    assert.equal(overflow.ok, false);
    assert.match(overflow.error, /最多导入 8 个/);

    const wrongType = await invoke('canvas:import-media', 'not-an-array');
    assert.equal(wrongType.ok, false);
    assert.match(wrongType.error, /string\[\]/);

    const noDirHarness = createHarness(state, { ctx: { paths: { dataDir: dir } } });
    const noDir = await noDirHarness.invoke('canvas:import-media', [existing]);
    assert.equal(noDir.ok, false);
    assert.match(noDir.error, /媒体目录未就绪/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('muse:generate 把画布本地媒体 URL 解析为磁盘路径并校验失效引用', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-muse-media-'));
  const mediaDir = path.join(dir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const image = path.join(mediaDir, 'poster.png');
  const video = path.join(mediaDir, 'clip.mp4');
  fs.writeFileSync(image, Buffer.from([1, 2, 3, 4]));
  fs.writeFileSync(video, Buffer.from([5, 6, 7]));
  const state = normalizeState({ accounts: [{ id: 'acct-muse', name: 'aa' }] });
  const calls = [];
  const { invoke } = createHarness(state, {
    ctx: {
      paths: { dataDir: dir, mediaDir },
      group: {
        turn: async (payload) => {
          calls.push(payload);
          return { ok: true, text: '已参考', media: [] };
        },
      },
    },
  });
  try {
    const result = await invoke('muse:generate', {
      id: 'acct-muse',
      prompt: '参考这两个素材生成新画面',
      references: [
        'musedeck-media://media/poster.png',
        'musedeck-media://media/clip.mp4',
        image,
        'musedeck-media://media/poster.png',
      ],
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].attachments, [image, video]);
    assert.deepEqual(result.data.references.map((ref) => [ref.path, ref.kind, ref.size]), [
      [image, 'image', 4],
      [video, 'video', 3],
    ]);

    const invalid = await invoke('muse:generate', {
      id: 'acct-muse',
      prompt: '生成',
      references: ['musedeck-media://media/%2e%2e%2fsecret.png'],
    });
    assert.equal(invalid.ok, false);
    assert.match(invalid.error, /参考素材链接无效或已失效/);

    const missing = await invoke('muse:generate', {
      id: 'acct-muse',
      prompt: '生成',
      references: ['musedeck-media://media/ghost.png'],
    });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /参考素材不存在或已失效/);

    const tooMany = await invoke('muse:generate', {
      id: 'acct-muse',
      prompt: '生成',
      references: Array.from({ length: 9 }, () => 'musedeck-media://media/poster.png'),
    });
    assert.equal(tooMany.ok, false);
    assert.match(tooMany.error, /最多 8 个/);
    assert.equal(calls.length, 1, '校验失败不应调用 group.turn');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('所有 IPC 通道都有参数契约，且契约拒绝缺失、多余与错误类型参数', () => {
  const { channels } = createHarness(normalizeState({}));
  assert.deepEqual([...channels].sort(), Object.keys(IPC_CONTRACTS).sort());

  assert.deepEqual(validateIpcArgs('account:update', ['a', {}]), ['a', {}]);
  assert.deepEqual(validateIpcArgs('account:open', ['a']), ['a']);
  assert.equal(validateIpcArgs('account:open', ['a', undefined]).length, 2);
  assert.equal(validateIpcArgs('skill:online-import', ['https://github.com/a/b'])[0], 'https://github.com/a/b');
  assert.equal(validateIpcArgs('skill:online-import', [{ downloadUrl: 'https://github.com/a/b' }]).length, 1);

  assert.throws(() => validateIpcArgs('account:update', ['a']), /缺少第 2 个参数/);
  assert.throws(() => validateIpcArgs('account:update', ['a', 'not-object']), /第 2 个参数应为 object/);
  assert.throws(() => validateIpcArgs('account:update', ['a', {}, 'extra']), /参数数量过多/);
  assert.throws(() => validateIpcArgs('account:reorder', [['a', 1]]), /string\[\]/);
  assert.throws(() => validateIpcArgs('no-such-channel', []), /未注册的 IPC 通道/);
});
