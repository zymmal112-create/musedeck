'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const browserWindows = [];
const events = [];
let userDataDir = '';
let proxyGate = null;
let proxyGateResolve = null;
let proxyStartedResolve = null;
let proxyStarted = null;
let clearGate = null;
let clearGateResolve = null;
let clearStartedResolve = null;
let clearStarted = null;
let clearStorageCalls = 0;
let proxyConfigs = [];

function resetState() {
  browserWindows.length = 0;
  events.length = 0;
  proxyGate = null;
  proxyStarted = new Promise((resolve) => { proxyStartedResolve = resolve; });
  clearGate = null;
  clearStarted = new Promise((resolve) => { clearStartedResolve = resolve; });
  clearStorageCalls = 0;
  proxyConfigs = [];
}

class FakeWebContents extends EventEmitter {
  constructor() {
    super();
    this.destroyed = false;
  }

  isDestroyed() {
    return this.destroyed;
  }

  setWindowOpenHandler() {}

  setWebRTCIPHandlingPolicy() {}

  getURL() {
    return 'https://muse.ai/';
  }

  close() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('destroyed');
  }
}

class FakeBrowserWindow extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.webContents = new FakeWebContents();
    this.destroyed = false;
    browserWindows.push(this);
  }

  setMenuBarVisibility() {}

  loadURL() {
    return Promise.resolve();
  }

  setTitle() {}

  show() {}

  focus() {}

  hide() {}

  isFocused() {
    return false;
  }

  isDestroyed() {
    return this.destroyed;
  }

  close() {
    this.#finish();
  }

  destroy() {
    this.#finish();
  }

  #finish() {
    if (this.destroyed) return;
    this.destroyed = true;
    events.push('window-destroy');
    this.webContents.close();
    setTimeout(() => {
      events.push('window-closed');
      this.emit('closed');
    }, 5);
  }
}

class FakeWebContentsView {
  constructor() {
    throw new Error('该测试使用独立窗口模式，不应创建 WebContentsView');
  }
}

const sessionStub = {
  setProxy(config) {
    proxyConfigs.push(config);
    events.push('set-proxy');
    proxyStartedResolve();
    if (proxyGate) return proxyGate;
    return Promise.resolve();
  },
  setUserAgent() {},
  setPermissionRequestHandler() {},
  setPermissionCheckHandler() {},
  on() {},
  async clearStorageData() {
    clearStorageCalls += 1;
    events.push('clear-storage');
    clearStartedResolve();
    if (clearGate) await clearGate;
  },
  async clearCache() {
    events.push('clear-cache');
  },
  async closeAllConnections() {
    events.push('close-connections');
  },
};

const fakeElectron = {
  app: { getPath: () => userDataDir },
  BrowserWindow: FakeBrowserWindow,
  Menu: { buildFromTemplate: () => ({ popup() {} }) },
  nativeTheme: { shouldUseDarkColors: false },
  shell: { openExternal: async () => {} },
  WebContentsView: FakeWebContentsView,
  session: { fromPartition: () => sessionStub },
};

const originalLoad = Module._load;
Module._load = function loadWithFakeElectron(request, parent, isMain) {
  if (request === 'electron') return fakeElectron;
  return originalLoad.call(this, request, parent, isMain);
};
let AccountWindows;
try {
  ({ AccountWindows } = require('../src/main/windows'));
} finally {
  Module._load = originalLoad;
}

function createWindows(account) {
  return new AccountWindows({
    getAccount: (id) => (id === account.id ? account : null),
    getAccounts: () => [account],
    getSettings: () => ({
      singleWindow: false,
      maxOpenWindows: 8,
      theme: 'light',
      fingerprintSpoof: false,
      perAccountDownloads: true,
      downloadDir: '',
    }),
    onStatus() {},
    onWorkspace() {},
    logger: { info() {}, warn() {}, error() {} },
    iconPath: '',
  });
}

test('删除账号会等待挂起的 open 完成，期间拒绝新 open，再销毁窗口并清理存储', async () => {
  resetState();
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-lifecycle-'));
  const account = { id: 'acct-delete-pending', name: '甲', proxy: { mode: 'system' } };
  const windows = createWindows(account);
  try {
    proxyGate = new Promise((resolve) => { proxyGateResolve = resolve; });
    const openPromise = windows.open(account);
    await proxyStarted;
    assert.equal(windows.opening.size, 1);

    const removePromise = windows.removeAccount(account.id);
    assert.equal(windows.deleting.has(account.id), true);
    await assert.rejects(() => windows.open(account), /账号正在删除/);

    proxyGateResolve();
    const openResult = await openPromise;
    assert.equal(openResult.reused, false);
    await removePromise;

    assert.equal(browserWindows.length, 1);
    assert.equal(browserWindows[0].destroyed, true);
    assert.equal(windows.entries.size, 0);
    assert.equal(windows.opening.size, 0);
    assert.equal(windows.deleting.size, 0);
    assert.equal(windows.sleeping.size, 0);
    assert.equal(clearStorageCalls, 1);
    assert.ok(events.indexOf('clear-storage') > events.indexOf('window-closed'));
  } finally {
    clearInterval(windows.sweeper);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('并发删除同一账号只清理一次，并且在窗口关闭后才清理存储', async () => {
  resetState();
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-lifecycle-'));
  const account = { id: 'acct-delete-concurrent', name: '乙', proxy: { mode: 'system' } };
  const windows = createWindows(account);
  try {
    await windows.open(account);
    clearGate = new Promise((resolve) => { clearGateResolve = resolve; });
    const first = windows.removeAccount(account.id);
    const second = windows.removeAccount(account.id);

    await clearStarted;
    assert.equal(clearStorageCalls, 1);
    assert.equal(windows.deleting.has(account.id), true);
    clearGateResolve();
    await Promise.all([first, second]);

    assert.equal(windows.entries.size, 0);
    assert.equal(windows.deleting.size, 0);
    assert.equal(clearStorageCalls, 1);
    assert.ok(events.indexOf('clear-storage') > events.indexOf('window-closed'));
  } finally {
    clearInterval(windows.sweeper);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('代理切换会等待挂起的 open 完成，再应用新代理到会话', async () => {
  resetState();
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-lifecycle-'));
  const account = { id: 'acct-proxy-pending', name: '丙', proxy: { mode: 'system' } };
  const windows = createWindows(account);
  try {
    proxyGate = new Promise((resolve) => { proxyGateResolve = resolve; });
    const openPromise = windows.open(account);
    await proxyStarted;
    let applied = false;
    const applyPromise = windows.applyProxy(account.id, {
      mode: 'http',
      host: '10.0.0.2',
      port: 8080,
      username: 'user',
      password: 'secret',
    }).then(() => { applied = true; });

    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(applied, false);
    assert.equal(proxyConfigs.length, 1);

    proxyGateResolve();
    await openPromise;
    await applyPromise;
    assert.equal(proxyConfigs.length, 2);
    assert.match(proxyConfigs[1].proxyRules, /10\.0\.0\.2:8080/);
  } finally {
    clearInterval(windows.sweeper);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('打开中 close 会取消挂起的 open，清理后仍可重新打开', async () => {
  resetState();
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-lifecycle-'));
  const account = { id: 'acct-close-pending', name: '丁', proxy: { mode: 'system' } };
  const windows = createWindows(account);
  try {
    proxyGate = new Promise((resolve) => { proxyGateResolve = resolve; });
    const openPromise = windows.open(account);
    await proxyStarted;
    assert.equal(windows.isOpening(account.id), true);
    assert.equal(windows.close(account.id), true);

    proxyGateResolve();
    const cancelled = await openPromise;
    assert.equal(cancelled.cancelled, true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(windows.entries.size, 0);
    assert.equal(windows.opening.size, 0);
    assert.equal(windows.cancelledOpens.size, 0);
    assert.equal(browserWindows.length, 1);
    assert.equal(browserWindows[0].destroyed, true);

    const reopened = await windows.open(account);
    assert.equal(reopened.cancelled, undefined);
    assert.equal(windows.entries.size, 1);
    assert.equal(browserWindows.length, 2);
    windows.close(account.id);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(windows.entries.size, 0);
  } finally {
    clearInterval(windows.sweeper);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('closeAll 会取消挂起的 open，不留下孤儿窗口', async () => {
  resetState();
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-lifecycle-'));
  const account = { id: 'acct-closeall-pending', name: '戊', proxy: { mode: 'system' } };
  const windows = createWindows(account);
  try {
    proxyGate = new Promise((resolve) => { proxyGateResolve = resolve; });
    const openPromise = windows.open(account);
    await proxyStarted;
    windows.closeAll();
    proxyGateResolve();
    const cancelled = await openPromise;
    assert.equal(cancelled.cancelled, true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(windows.entries.size, 0);
    assert.equal(windows.opening.size, 0);
    assert.equal(windows.cancelledOpens.size, 0);
    assert.equal(browserWindows.length, 1);
    assert.equal(browserWindows[0].destroyed, true);
  } finally {
    clearInterval(windows.sweeper);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('destroyAll 会取消挂起的 open，避免退出过程中再创建窗口', async () => {
  resetState();
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-lifecycle-'));
  const account = { id: 'acct-destroy-pending', name: '己', proxy: { mode: 'system' } };
  const windows = createWindows(account);
  try {
    proxyGate = new Promise((resolve) => { proxyGateResolve = resolve; });
    const openPromise = windows.open(account);
    await proxyStarted;
    windows.destroyAll();
    proxyGateResolve();
    const cancelled = await openPromise;
    assert.equal(cancelled.cancelled, true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(windows.entries.size, 0);
    assert.equal(windows.opening.size, 0);
    assert.equal(windows.cancelledOpens.size, 0);
    assert.equal(browserWindows.length, 1);
    assert.equal(browserWindows[0].destroyed, true);
  } finally {
    clearInterval(windows.sweeper);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
