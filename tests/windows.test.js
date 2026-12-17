'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// Stub 'electron' before loading windows.js so unit tests never depend on
// the real Electron binary being installed (avoids parallel-download races
// in fresh CI checkouts).
const fakeElectron = {
  app: { getPath: () => '' },
  BrowserWindow: class FakeBrowserWindow {},
  Menu: { buildFromTemplate: () => ({ popup() {} }) },
  nativeTheme: { shouldUseDarkColors: false },
  shell: { openExternal: async () => {} },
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
let AccountWindows;
try {
  ({ AccountWindows } = require('../src/main/windows'));
} finally {
  Module._load = originalLoad;
}

function fakeWebContents(onCommand) {
  return {
    isDestroyed: () => false,
    once() {},
    debugger: {
      attached: false,
      isAttached() {
        return this.attached;
      },
      attach() {
        this.attached = true;
      },
      sendCommand(method, params) {
        onCommand(method, params);
        return Promise.resolve({ identifier: 'fp-script-1' });
      },
    },
  };
}

test('refreshFingerprint 会给已打开账号下发账号的时区/语言/地理位置与指纹脚本', async () => {
  const calls = [];
  let finish;
  const finished = new Promise((resolve) => { finish = resolve; });
  const wc = fakeWebContents((method) => {
    calls.push(method);
    if (calls.includes('Emulation.setGeolocationOverride') && calls.includes('Page.addScriptToEvaluateOnNewDocument')) {
      finish();
    }
  });
  const account = {
    id: 'acct-1',
    proxy: { mode: 'system' },
    timezone: 'Asia/Tokyo',
    locale: 'ja-JP',
    geoLat: 35.68,
    geoLon: 139.69,
  };
  const windows = new AccountWindows({
    getAccount: (id) => (id === account.id ? account : null),
    getAccounts: () => [account],
    getSettings: () => ({ fingerprintSpoof: true, singleWindow: true, maxOpenWindows: 8, theme: 'light' }),
    onStatus() {},
    onWorkspace() {},
    logger: { info() {}, warn() {}, error() {} },
    iconPath: '',
  });
  try {
    windows.entries.set(account.id, {
      id: account.id,
      kind: 'window',
      win: { webContents: wc, isDestroyed: () => false },
    });
    windows.refreshFingerprint(account.id);
    let timer;
    const delivered = await Promise.race([
      finished.then(() => true),
      new Promise((resolve) => { timer = setTimeout(() => resolve(false), 1000); }),
    ]);
    clearTimeout(timer);
    assert.equal(delivered, true);
    assert.ok(calls.includes('Emulation.setTimezoneOverride'));
    assert.ok(calls.includes('Emulation.setLocaleOverride'));
    assert.ok(calls.includes('Emulation.setGeolocationOverride'));
    assert.ok(calls.includes('Emulation.setUserAgentOverride'));
    assert.ok(calls.includes('Page.addScriptToEvaluateOnNewDocument'));
  } finally {
    clearInterval(windows.sweeper);
  }
});

test('群聊自动化中的账号不会被休眠扫描回收', () => {
  const account = { id: 'acct-1', name: '甲', proxy: { mode: 'system' } };
  const wc = {
    isDestroyed: () => false,
    isCurrentlyAudible: () => false,
    getURL: () => 'https://muse.ai/',
  };
  const win = {
    webContents: wc,
    isFocused: () => false,
    isDestroyed: () => false,
    destroy() {
      throw new Error('自动化期间不应销毁窗口');
    },
  };
  const windows = new AccountWindows({
    getAccount: (id) => (id === account.id ? account : null),
    getAccounts: () => [account],
    getSettings: () => ({ sleepAfterMinutes: 1, singleWindow: true, maxOpenWindows: 8, theme: 'light' }),
    onStatus() {},
    onWorkspace() {},
    logger: { info() {}, warn() {}, error() {} },
    iconPath: '',
  });
  try {
    windows.entries.set(account.id, {
      id: account.id,
      kind: 'window',
      win,
      lastUsed: Date.now() - 10 * 60 * 1000,
    });
    windows.beginAutomation(account.id);
    assert.equal(windows.isAutomating(account.id), true);
    assert.equal(windows.sweep(), 0);
    assert.equal(windows.entries.has(account.id), true);

    windows.endAutomation(account.id);
    assert.equal(windows.isAutomating(account.id), false);
  } finally {
    clearInterval(windows.sweeper);
  }
});

test('自动化期间关闭后台节流，结束后恢复默认节流', () => {
  const account = { id: 'acct-1', name: '甲', proxy: { mode: 'system' } };
  const calls = [];
  const wc = {
    isDestroyed: () => false,
    setBackgroundThrottling: (allowed) => { calls.push(allowed); },
  };
  const windows = new AccountWindows({
    getAccount: (id) => (id === account.id ? account : null),
    getAccounts: () => [account],
    getSettings: () => ({ singleWindow: true, maxOpenWindows: 8, theme: 'light' }),
    onStatus() {},
    onWorkspace() {},
    logger: { info() {}, warn() {}, error() {} },
    iconPath: '',
  });
  try {
    windows.entries.set(account.id, {
      id: account.id,
      kind: 'view',
      view: { webContents: wc, setBounds() {}, setVisible() {}, getVisible: () => false },
      hydrateUntil: 0,
    });
    windows.beginAutomation(account.id);
    windows.beginAutomation(account.id);
    assert.deepEqual(calls, [false], '嵌套自动化只在第一次关闭节流');
    windows.endAutomation(account.id);
    assert.deepEqual(calls, [false], '仍有自动化进行时保持关闭');
    windows.endAutomation(account.id);
    assert.deepEqual(calls, [false, true], '最后一个自动化结束才恢复默认节流');
  } finally {
    clearInterval(windows.sweeper);
  }
});

test('ensureRendered 把未渲染账号顶到前台再恢复原活动视图', async () => {
  const accounts = {
    a: { id: 'a', name: '甲', proxy: { mode: 'http', host: '127.0.0.1', port: 3010 } },
    b: { id: 'b', name: '乙', proxy: { mode: 'http', host: '127.0.0.1', port: 3010 } },
  };
  const windows = new AccountWindows({
    getAccount: (id) => accounts[id] || null,
    getAccounts: () => Object.values(accounts),
    getSettings: () => ({ singleWindow: true, maxOpenWindows: 8, theme: 'light' }),
    onStatus() {},
    onWorkspace() {},
    logger: { info() {}, warn() {}, error() {} },
    iconPath: '',
  });
  try {
    windows.host = {
      isDestroyed: () => false,
      getContentSize: () => [1000, 700],
      setTitle() {},
    };
    const makeView = (id) => {
      const view = {
        visible: false,
        bounds: null,
        setBounds(bounds) { this.bounds = bounds; },
        setVisible(value) { this.visible = value; },
        getVisible() { return this.visible; },
        webContents: {
          isDestroyed: () => false,
          getURL: () => 'https://muse.ai/',
          focus() {},
          loadURL: async () => {},
          executeJavaScript: async () => (windows.activeId === id
            ? { rectOk: true, bodyLen: 100 }
            : { rectOk: false, bodyLen: 0 }),
        },
      };
      return view;
    };
    const viewA = makeView('a');
    const viewB = makeView('b');
    windows.entries.set('a', { id: 'a', kind: 'view', view: viewA, hydrateUntil: 0, loaded: true });
    windows.entries.set('b', { id: 'b', kind: 'view', view: viewB, hydrateUntil: 0, loaded: true });
    windows.activeId = 'a';
    viewA.visible = true;

    const token = await windows.ensureRendered('b');
    assert.ok(token, '未渲染时应返回救援 token');
    assert.equal(windows.activeId, 'b', '救援期间目标视图应被顶到前台');
    assert.equal(viewB.visible, true);

    windows.restoreAfterAutomation(token);
    assert.equal(windows.activeId, 'a', '恢复后应回到救援前的活动视图');
    assert.equal(viewA.visible, true);
    assert.equal(viewB.visible, false);
  } finally {
    clearInterval(windows.sweeper);
  }
});

test('后台 hydration 的账号视图保持在宿主区域内原地渲染', () => {
  const windows = new AccountWindows({
    getAccount: () => null,
    getAccounts: () => [],
    getSettings: () => ({ singleWindow: true, maxOpenWindows: 8, theme: 'light' }),
    onStatus() {},
    onWorkspace() {},
    logger: { info() {}, warn() {}, error() {} },
    iconPath: '',
  });
  try {
    windows.host = {
      isDestroyed: () => false,
      getContentSize: () => [1000, 700],
    };
    const activeView = { setBounds(bounds) { this.bounds = bounds; } };
    const backgroundView = { setBounds(bounds) { this.bounds = bounds; } };
    windows.activeId = 'a';
    windows.entries.set('a', { id: 'a', kind: 'view', view: activeView, hydrateUntil: 0 });
    windows.entries.set('b', {
      id: 'b',
      kind: 'view',
      view: backgroundView,
      hydrateUntil: Date.now() + 10000,
    });

    windows.syncBounds();
    assert.deepEqual(activeView.bounds, { x: 356, y: 0, width: 644, height: 700 });
    assert.deepEqual(backgroundView.bounds, { x: 356, y: 0, width: 644, height: 700 });

    windows.activeId = 'b';
    windows.syncBounds();
    assert.equal(backgroundView.bounds.x, 356);
  } finally {
    clearInterval(windows.sweeper);
  }
});

test('内嵌 Toonflow 工作区视图贴合导航栏与标题栏，不留空白条', () => {
  const windows = new AccountWindows({
    getAccount: () => null,
    getAccounts: () => [],
    getSettings: () => ({ singleWindow: true, maxOpenWindows: 8, theme: 'light' }),
    onStatus() {},
    onWorkspace() {},
    logger: { info() {}, warn() {}, error() {} },
    iconPath: '',
  });
  try {
    windows.host = {
      isDestroyed: () => false,
      getContentSize: () => [1000, 700],
    };
    const extraView = { setBounds(bounds) { this.bounds = bounds; } };
    windows.extras.set('toonflow-workspace', { id: 'toonflow-workspace', view: extraView });
    windows.syncBounds();
    assert.deepEqual(extraView.bounds, { x: 60, y: 40, width: 940, height: 660 });
  } finally {
    clearInterval(windows.sweeper);
  }
});

test('反复切换指纹开关不会累积 destroyed 监听器', async () => {
  const destroyedListeners = [];
  const settings = { fingerprintSpoof: true, singleWindow: true, maxOpenWindows: 8, theme: 'light' };
  const account = {
    id: 'acct-1',
    proxy: { mode: 'system' },
    timezone: 'Asia/Tokyo',
    locale: 'ja-JP',
    geoLat: null,
    geoLon: null,
  };
  const wc = {
    isDestroyed: () => false,
    once(event, listener) {
      if (event === 'destroyed') destroyedListeners.push(listener);
    },
    debugger: {
      attached: false,
      isAttached() {
        return this.attached;
      },
      attach() {
        this.attached = true;
      },
      sendCommand() {
        return Promise.resolve({ identifier: 'fp-script-1' });
      },
    },
  };
  const windows = new AccountWindows({
    getAccount: (id) => (id === account.id ? account : null),
    getAccounts: () => [account],
    getSettings: () => settings,
    onStatus() {},
    onWorkspace() {},
    logger: { info() {}, warn() {}, error() {} },
    iconPath: '',
  });
  try {
    windows.entries.set(account.id, {
      id: account.id,
      kind: 'window',
      win: { webContents: wc, isDestroyed: () => false },
    });
    windows.refreshFingerprint(account.id);
    await new Promise((resolve) => setTimeout(resolve, 20));
    settings.fingerprintSpoof = false;
    windows.refreshFingerprint(account.id);
    await new Promise((resolve) => setTimeout(resolve, 20));
    settings.fingerprintSpoof = true;
    windows.refreshFingerprint(account.id);
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(destroyedListeners.length, 1);
    assert.equal(windows.fpScripts.has(wc), true);
    destroyedListeners[0]();
    assert.equal(windows.fpScripts.has(wc), false);
  } finally {
    clearInterval(windows.sweeper);
  }
});
