'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const Module = require('node:module');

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

const browserWindows = [];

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

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.webContents.close();
    this.emit('closed');
  }
}

let proxyGateResolve;
const proxyGate = new Promise((resolve) => { proxyGateResolve = resolve; });
let proxyCalls = 0;

class FakeWebContentsView {
  constructor() {
    throw new Error('该测试使用独立窗口模式，不应创建 WebContentsView');
  }
}

const fakeElectron = {
  app: { getPath: () => '' },
  BrowserWindow: FakeBrowserWindow,
  Menu: { buildFromTemplate: () => ({ popup() {} }) },
  nativeTheme: { shouldUseDarkColors: false },
  shell: { openExternal: async () => {} },
  WebContentsView: FakeWebContentsView,
  session: {
    fromPartition() {
      return {
        setProxy() {
          proxyCalls += 1;
          return proxyGate;
        },
        setUserAgent() {},
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
        on() {},
      };
    },
  },
};

const originalLoad = Module._load;
Module._load = function loadWithFakeElectron(request, parent, isMain) {
  if (request === 'electron') return fakeElectron;
  return originalLoad.call(this, request, parent, isMain);
};
let AccountWindows;
let partitionFor;
try {
  ({ AccountWindows, partitionFor } = require('../src/main/windows'));
} finally {
  Module._load = originalLoad;
}

test('同一账号并发 open 只创建一个窗口，自动化期间拦截离开 muse.ai 的导航', async () => {
  browserWindows.length = 0;
  proxyCalls = 0;
  const account = { id: 'acct-open-1', name: '甲', proxy: { mode: 'system' } };
  const windows = new AccountWindows({
    getAccount: (id) => (id === account.id ? account : null),
    getAccounts: () => [account],
    getSettings: () => ({
      singleWindow: false,
      maxOpenWindows: 8,
      theme: 'light',
      fingerprintSpoof: false,
      perAccountDownloads: true,
    }),
    onStatus() {},
    onWorkspace() {},
    logger: { info() {}, warn() {}, error() {} },
    iconPath: '',
  });
  try {
    const first = windows.open(account);
    const second = windows.open(account);
    proxyGateResolve();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    assert.equal(browserWindows.length, 1);
    assert.equal(proxyCalls, 1);
    assert.equal(windows.entries.size, 1);
    assert.equal(firstResult.reused, false);
    assert.equal(secondResult.reused, true);

    const wc = browserWindows[0].webContents;
    const makeEvent = () => ({
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    });
    const navigate = (url) => {
      const event = makeEvent();
      wc.emit('will-navigate', event, url);
      return event.defaultPrevented;
    };
    const redirect = (url, mainFrame = true) => {
      const event = makeEvent();
      wc.emit('will-redirect', event, url, false, mainFrame);
      return event.defaultPrevented;
    };
    windows.beginAutomation(account.id);
    assert.equal(navigate('https://muse.ai/chat'), false);
    assert.equal(navigate('https://example.com/'), true);
    assert.equal(redirect('https://example.com/'), true);
    assert.equal(redirect('https://example.com/', false), false);
    windows.endAutomation(account.id);
    assert.equal(navigate('https://example.com/'), false);
    assert.equal(redirect('https://example.com/'), false);

    browserWindows[0].destroy();
    const partition = partitionFor(account.id);
    assert.equal(windows.entries.size, 0);
    assert.equal(windows.sessionToAccount.has(partition), false);
    assert.equal(windows.sessionUses.has(partition), false);
  } finally {
    clearInterval(windows.sweeper);
  }
});
