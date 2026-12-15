'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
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

const TRUSTED_EVENT = { senderFrame: { url: 'file:///C:/MuseDeck/src/renderer/index.html' } };

function createHarness(state) {
  const handlers = new Map();
  const ctx = {
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    app: { getPath: () => '' },
    logger: { info() {}, warn() {}, error() {} },
    windows: {
      has: () => false,
      listOpen: () => ({}),
      updateTitle() {},
      refreshFingerprint() {},
      refreshAllFingerprints() {},
      applyProxy: async () => {},
    },
    state,
    persist() {},
    broadcast() {},
    updater: null,
    quota: null,
    group: null,
    paths: { dataDir: '' },
    dashboard: () => null,
    applySettings() {},
    openAccountById: async () => ({}),
    getChatHistory: () => ({}),
    saveChatHistory() {},
  };
  registerIpc(ctx);
  return {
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
