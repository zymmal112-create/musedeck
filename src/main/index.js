'use strict';

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { app, BrowserWindow, Menu, Tray, nativeImage, nativeTheme, session, shell, safeStorage, protocol } = require('electron');
const { resolveRuntimePaths } = require('./paths');
const { Logger } = require('./lib/logger');
const { JsonStore } = require('./lib/store');
const { normalizeState, normalizeSettings } = require('./lib/validation');
const { findAccount, createAccount, touchOpened } = require('./lib/accounts');
const { AccountWindows, buildUserAgent, isMuseUrl } = require('./windows');
const { registerIpc } = require('./ipc');
const { publicState } = require('./view');
const { createUpdater } = require('./updater');
const { createQuotaManager } = require('./quota');
const { createGroupManager } = require('./group');
const { isExhausted, chooseAutoCandidate } = require('./lib/quota');
const { ChatHistoryStore } = require('./lib/chatHistory');
const { CanvasStore } = require('./lib/canvas');
const { MEDIA_SCHEME, registerMediaProtocol } = require('./lib/mediaProtocol');
const { syncMediaSkillPack } = require('./lib/skills');

const isSmoke = process.argv.includes('--smoke-test');
const startHidden = process.argv.includes('--hidden');
const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_FILE);

app.setName('MuseDeck');
// Keep DNS resolution inside the per-account proxy instead of letting
// Chromium upgrade lookups to DNS-over-HTTPS over the local connection.
app.commandLine.appendSwitch('force-secure-dns-mode', 'off');
// QUIC (HTTP/3 over UDP) bypasses HTTP proxies entirely; disable it so all
// account traffic stays on the assigned proxy egress.
app.commandLine.appendSwitch('disable-quic');
// Group turns drive account views in the background. Chromium marks an
// occluded window as backgrounded, and muse.ai then stops delivering
// realtime replies: the message sits at "Still sending" and later flips to
// "Delivery not confirmed" even though the composer cleared. Keep occluded
// windows running so every account can send and receive while hidden.
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.setAppUserModelId('com.musedeck.app');
// Privileged local-media scheme must be registered before app ready so the
// dashboard can stream saved chat videos with <video controls>.
protocol.registerSchemesAsPrivileged([{
  scheme: MEDIA_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    stream: true,
  },
}]);

// Keep sessions (Partitions) next to state.json in portable / custom data mode.
if (isSmoke) {
  const smokeDir = path.join(os.tmpdir(), `musedeck-smoke-${Date.now()}`);
  fs.mkdirSync(smokeDir, { recursive: true });
  app.setPath('userData', smokeDir);
} else {
  const dataArg = process.argv.find((arg) => arg.startsWith('--data-dir='));
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (dataArg || portableDir) {
    const dataDir = dataArg
      ? path.resolve(dataArg.slice('--data-dir='.length))
      : path.join(portableDir, 'MuseDeckData');
    fs.mkdirSync(dataDir, { recursive: true });
    app.setPath('userData', dataDir);
  }
}

let state = null;
let store = null;
let chatHistory = null;
let canvasStore = null;
let logger = null;
let paths = null;
let windows = null;
let dashboard = null;
let tray = null;
let updater = null;
let quota = null;
let group = null;
let quotaTimer = null;
let quotaPersistTimer = null;
const relayCooldown = new Map();
let quitting = false;
let startupNotice = '';
let trayHintShown = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showDashboard());
  app.whenReady()
    .then(start)
    .catch((err) => {
      const message = err && err.stack ? err.stack : String(err);
      if (logger) logger.error('启动失败', { error: message });
      app.whenReady().then(() => {
        require('electron').dialog.showErrorBox('MuseDeck 启动失败', message);
        app.exit(1);
      });
    });
}

function iconPath() {
  return path.join(app.getAppPath(), 'build', 'icon.png');
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function start() {
  Menu.setApplicationMenu(null);
  paths = resolveRuntimePaths({ app });
  logger = new Logger(paths.logDir);
  logger.info('MuseDeck 启动', {
    version: app.getVersion(),
    electron: process.versions.electron,
    dataDir: paths.dataDir,
    smoke: isSmoke,
  });

  try {
    registerMediaProtocol({ protocol, mediaDir: paths.mediaDir, logger });
  } catch (err) {
    logger.warn('注册本地媒体协议失败', { error: err.message });
  }

  app.userAgentFallback = buildUserAgent();

  const defaults = { version: 1, settings: normalizeSettings({}), accounts: [], skills: [] };
  store = new JsonStore(paths.stateFile, { defaults, normalize: normalizeWithSecrets });
  chatHistory = new ChatHistoryStore(path.join(paths.dataDir, 'chat-history.json'));
  canvasStore = new CanvasStore(path.join(paths.dataDir, 'canvas.json'));
  try {
    canvasStore.load();
  } catch (err) {
    logger.warn('画布数据恢复', { error: err.message });
  }
  try {
    state = store.load();
  } catch (err) {
    startupNotice = err.message;
    logger.warn('状态文件恢复', { error: err.message });
    state = normalizeState(defaults);
  }

  // Template edits must reach accounts that already own a media-pack copy.
  // Saving here also clears each bound account's install fingerprint, so the
  // next turn pushes the new card instead of silently reusing the old one.
  try {
    const upgraded = syncMediaSkillPack(state);
    if (upgraded.length) {
      store.save(prepareForSave(state));
      logger.info('自媒体技能包已同步', {
        count: upgraded.length,
        names: upgraded.map((skill) => skill.name),
      });
    }
  } catch (err) {
    logger.warn('同步自媒体技能包失败', { error: err.message });
  }

  if (isSmoke) seedSmokeState();
  if (state.settings.theme === 'system') nativeTheme.themeSource = 'system';
  else nativeTheme.themeSource = state.settings.theme;

  try {
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  } catch {
    // default session may not exist yet on some builds
  }

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });

  windows = new AccountWindows({
    getAccount: (id) => findAccount(state, id),
    getAccounts: () => (state ? state.accounts : []),
    getSettings: () => state.settings,
    onStatus: handleWindowStatus,
    onWorkspace: broadcastWorkspace,
    logger,
    iconPath: iconPath(),
  });

  quota = createQuotaManager({
    windows,
    getAccount: (id) => findAccount(state, id),
    onChange: handleQuotaChange,
    logger,
  });
  windows.setOnContents((account, wc) => quota.watch(account, wc));

  group = createGroupManager({
    windows,
    getAccount: (id) => findAccount(state, id),
    ensureOpen: async (id) => {
      if (!windows.isLive(id)) await openAccountById(id, '', { activate: false });
    },
    onProgress: broadcastGroupProgress,
    logger,
    mediaDir: paths.mediaDir,
  });

  updater = createUpdater({
    app,
    logger,
    isPortable,
    isSmoke,
    onStatus: broadcastUpdate,
    onNotice: showNotice,
    beforeInstall: () => {
      quitting = true;
      if (windows) windows.destroyAll();
    },
  });

  const ipcApi = registerIpc({
    app,
    isSmoke,
    ipcMain: require('electron').ipcMain,
    state,
    persist,
    broadcast,
    windows,
    updater,
    quota,
    group,
    canvasStore,
    logger,
    paths,
    dashboard: () => dashboard,
    applySettings,
    openAccountById,
    getChatHistory: () => {
      try {
        return chatHistory.load();
      } catch (err) {
        logger.warn('聊天历史读取失败', { error: err.message });
        return {};
      }
    },
    applyChatHistory: (patch) => chatHistory.apply(patch),
    mergeChatHistory: (imported) => chatHistory.merge(imported),
    pruneChatHistory: (validKeys) => chatHistory.prune(validKeys),
    onAccountRemoved: (id) => {
      loadNoticeAt.delete(id);
      relayCooldown.delete(id);
      if (quota && typeof quota.forget === 'function') quota.forget(id);
      if (state && state.settings) {
        state.settings.lastOpenAccountIds = (state.settings.lastOpenAccountIds || [])
          .filter((accountId) => accountId !== id);
      }
    },
  });

  app.on('login', handleProxyLogin);
  app.on('before-quit', () => {
    quitting = true;
    if (updater) updater.stop();
    if (quota) quota.stop();
    if (quotaTimer) clearInterval(quotaTimer);
    if (quotaPersistTimer) clearTimeout(quotaPersistTimer);
    try {
      if (ipcApi && typeof ipcApi.toonflowShutdownIfOwned === 'function') ipcApi.toonflowShutdownIfOwned();
    } catch {
      // best effort: stop a Toonflow host we launched ourselves
    }
    if (windows) windows.destroyAll();
  });
  app.on('window-all-closed', () => {
    if (quitting) return;
    if (!state || !state.settings.closeToTray) app.quit();
  });

  applySettings();
  createDashboard();
  updater.start();

  // Muse-only generation: no external Toonflow host or paid model is started
  // in the background. Everything is generated through the logged-in Muse
  // pages themselves (see the Muse 创作 page and group chat).

  if (!isSmoke && state.settings.restoreOpenAccounts && state.settings.singleWindow !== false
    && Array.isArray(state.settings.lastOpenAccountIds) && state.settings.lastOpenAccountIds.length) {
    const restoreIds = [...state.settings.lastOpenAccountIds];
    (async () => {
      for (const id of restoreIds) {
        if (quitting) break;
        if (!findAccount(state, id) || windows.isLive(id)) continue;
        try {
          await openAccountById(id, '', { activate: false });
        } catch (err) {
          logger.warn('启动恢复打开账号失败', { id, error: err.message });
        }
        await delay(900);
      }
    })().catch(() => {});
  }

  quotaTimer = setInterval(() => {
    if (!state || !windows) return;
    const live = Object.keys(windows.listOpen()).some((id) => windows.isLive(id));
    if (!live) return;
    quota.refreshAll().catch(() => {});
  }, 30 * 60 * 1000);
  quotaTimer.unref?.();

  if (!isSmoke) {
    createTray();
    if (startupNotice) {
      dashboard.once('ready-to-show', () => {
        require('electron').dialog.showMessageBox(dashboard, {
          type: 'warning',
          title: '配置已恢复',
          message: '检测到配置文件异常，已自动恢复到可用的备份。',
          detail: startupNotice,
        }).catch(() => {});
      });
    }
    if (state.settings.startWithWindows && !app.isPackaged) {
      logger.info('开发模式下不会真正写入开机启动项');
    }
  } else {
    runSmoke().catch((err) => {
      console.error('SMOKE_FAILED', err);
      app.exit(1);
    });
  }
}

function persist(reason) {
  try {
    store.save(prepareForSave(state));
  } catch (err) {
    logger.error('保存状态失败', { reason, error: err.message });
  }
  broadcast(reason);
  refreshTray();
}

function normalizeWithSecrets(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  for (const account of Array.isArray(input.accounts) ? input.accounts : []) {
    const proxy = account && account.proxy;
    if (!proxy || !proxy.passwordEnc) continue;
    try {
      proxy.password = safeStorage.decryptString(Buffer.from(String(proxy.passwordEnc), 'base64'));
      delete proxy.passwordEnc;
    } catch (err) {
      // Keep passwordEnc: deleting it would make the next save destroy the
      // only copy of the ciphertext when decryption fails (e.g. the value
      // was encrypted under a different app key).
      if (logger) logger.warn('代理密码解密失败，需要重新填写', { error: err.message });
    }
  }
  for (const agent of Array.isArray(input.agents) ? input.agents : []) {
    if (!agent || !agent.apiKeyEnc) continue;
    try {
      agent.apiKey = safeStorage.decryptString(Buffer.from(String(agent.apiKeyEnc), 'base64'));
      delete agent.apiKeyEnc;
    } catch (err) {
      if (logger) logger.warn('Agent 密钥解密失败，需要重新填写', { error: err.message });
    }
  }
  const pool = input.settings && input.settings.proxyPool;
  if (pool && pool.passwordEnc) {
    try {
      pool.password = safeStorage.decryptString(Buffer.from(String(pool.passwordEnc), 'base64'));
      delete pool.passwordEnc;
    } catch (err) {
      if (logger) logger.warn('代理池密码解密失败，需要重新填写', { error: err.message });
    }
  }
  return normalizeState(input);
}

function prepareForSave(source) {
  const copy = JSON.parse(JSON.stringify(source));
  if (!safeStorage.isEncryptionAvailable()) return copy;
  for (const account of copy.accounts) {
    const password = account.proxy && account.proxy.password;
    if (!password) continue;
    try {
      account.proxy.passwordEnc = safeStorage.encryptString(password).toString('base64');
      account.proxy.password = '';
    } catch (err) {
      if (logger) logger.warn('代理密码加密失败，将以明文保存', { error: err.message });
    }
  }
  for (const agent of Array.isArray(copy.agents) ? copy.agents : []) {
    if (!agent.apiKey) continue;
    try {
      agent.apiKeyEnc = safeStorage.encryptString(agent.apiKey).toString('base64');
      agent.apiKey = '';
    } catch (err) {
      if (logger) logger.warn('Agent 密钥加密失败，将以明文保存', { error: err.message });
    }
  }
  const pool = copy.settings && copy.settings.proxyPool;
  if (pool && pool.password) {
    try {
      pool.passwordEnc = safeStorage.encryptString(pool.password).toString('base64');
      pool.password = '';
    } catch (err) {
      if (logger) logger.warn('代理池密码加密失败，将以明文保存', { error: err.message });
    }
  }
  return copy;
}

function broadcast(reason) {
  if (!dashboard || dashboard.isDestroyed()) return;
  try {
    dashboard.webContents.send('state:changed', { ...publicState(state, windows ? windows.listOpen() : {}), reason });
  } catch {
    // dashboard may be reloading
  }
}

function broadcastUpdate(status) {
  if (!dashboard || dashboard.isDestroyed()) return;
  try {
    dashboard.webContents.send('update:status', status);
  } catch {
    // dashboard may be reloading
  }
}

function broadcastWorkspace(payload) {
  if (!dashboard || dashboard.isDestroyed()) return;
  try {
    dashboard.webContents.send('workspace:changed', payload);
  } catch {
    // dashboard may be reloading
  }
}

function broadcastGroupProgress(payload) {
  if (!dashboard || dashboard.isDestroyed()) return;
  try {
    dashboard.webContents.send('group:progress', payload);
  } catch {
    // dashboard may be reloading
  }
}

function handleQuotaChange(account, quotaValue, { persist }) {
  if (!account) return;
  if (persist) {
    if (!quotaPersistTimer) {
      quotaPersistTimer = setTimeout(() => {
        quotaPersistTimer = null;
        if (state) persist('quota-updated');
      }, 1200);
      quotaPersistTimer.unref?.();
    }
  }
  broadcast('quota');
  if (isExhausted(quotaValue)) {
    maybeAutoRelay(account.id, quotaValue).catch((err) => {
      logger.warn('额度自动接力失败', { id: account.id, error: err.message });
      showNotice('error', `自动接力失败：${err.message}`);
    });
  }
}

async function maybeAutoRelay(id, quotaValue) {
  if (!state || !state.settings.autoRelayQuota) return;
  if (!isExhausted(quotaValue)) return;
  const live = windows.listOpen();
  const focused = windows.getActiveId() === id
    || Object.entries(live).some(([accountId, entry]) => accountId === id && entry.focused);
  if (!focused) return;
  const last = relayCooldown.get(id) || 0;
  if (Date.now() - last < 10 * 60 * 1000) return;
  relayCooldown.set(id, Date.now());
  const best = chooseAutoCandidate(state.accounts, id);
  const source = findAccount(state, id);
  if (!best) {
    showNotice('info', `「${source ? source.name : '当前账号'}」额度已用尽，但没有可自动接力的账号`);
    return;
  }
  const url = windows.getUrl(id);
  await openAccountById(best.id, isMuseUrl(url) ? url : '');
  showNotice('success', `「${source ? source.name : '当前账号'}」额度已用尽，已切换到「${best.name}」`);
}

let boundsTimer = null;
function writeWindowBounds() {
  if (!dashboard || dashboard.isDestroyed() || !state || dashboard.isMaximized()) return;
  try {
    const b = dashboard.getBounds();
    state.settings.windowBounds = { x: b.x, y: b.y, width: b.width, height: b.height };
    store.save(prepareForSave(state));
  } catch {
    // best effort
  }
}
function saveWindowBounds() {
  if (!dashboard || dashboard.isDestroyed()) return;
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(writeWindowBounds, 400);
}

function createDashboard() {
  if (dashboard && !dashboard.isDestroyed()) return dashboard;
  const savedBounds = (state && state.settings && state.settings.windowBounds) || null;
  dashboard = new BrowserWindow({
    width: savedBounds && savedBounds.width ? savedBounds.width : 1180,
    height: savedBounds && savedBounds.height ? savedBounds.height : 760,
    ...(savedBounds && Number.isFinite(savedBounds.x) ? { x: savedBounds.x } : {}),
    ...(savedBounds && Number.isFinite(savedBounds.y) ? { y: savedBounds.y } : {}),
    minWidth: 980,
    minHeight: 640,
    show: false,
    title: 'MuseDeck',
    backgroundColor: '#070a11',
    icon: iconPath(),
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: true,
    },
  });
  dashboard.setMenuBarVisibility(false);
  dashboard.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  if (windows) windows.setHost(dashboard);

  dashboard.once('ready-to-show', () => {
    if (!startHidden && !isSmoke) dashboard.show();
  });

  dashboard.on('resize', saveWindowBounds);
  dashboard.on('move', saveWindowBounds);
  dashboard.on('close', () => {
    clearTimeout(boundsTimer);
    writeWindowBounds();
  });

  dashboard.on('close', (event) => {
    if (!quitting && state.settings.closeToTray) {
      event.preventDefault();
      dashboard.hide();
      showTrayHint();
    }
  });

  dashboard.on('closed', () => {
    dashboard = null;
    if (windows) windows.setHost(null);
  });

  dashboard.webContents.setWindowOpenHandler(({ url }) => {
    if (url && /^https?:/i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  dashboard.webContents.on('will-navigate', (event) => event.preventDefault());
  dashboard.webContents.on('render-process-gone', (_event, details) => {
    logger.error('工作台进程异常退出', details);
  });

  return dashboard;
}

function showDashboard() {
  if (quitting) return;
  if (!state) return;
  if (dashboard && !dashboard.isDestroyed()) {
    if (dashboard.isMinimized()) dashboard.restore();
    dashboard.show();
    dashboard.focus();
  } else {
    createDashboard();
    dashboard.once('ready-to-show', () => dashboard && dashboard.show());
  }
}

function createTray() {
  const file = iconPath();
  if (!fs.existsSync(file)) {
    logger.warn('托盘图标缺失，跳过托盘', { file });
    return;
  }
  try {
    const image = nativeImage.createFromPath(file);
    tray = new Tray(image.resize({ width: 16, height: 16 }));
    tray.setToolTip('MuseDeck · Muse 多账号工作台');
    tray.on('click', showDashboard);
    tray.on('double-click', showDashboard);
    refreshTray();
  } catch (err) {
    logger.warn('创建托盘失败', { error: err.message });
  }
}

function refreshTray() {
  if (!tray || !state) return;
  const items = [
    { label: '打开工作台', click: showDashboard },
    { type: 'separator' },
  ];
  if (!state.accounts.length) {
    items.push({ label: '还没有添加账号', enabled: false });
  } else {
    for (const account of state.accounts.slice(0, 12)) {
      const suffix = windows && windows.isLive(account.id)
        ? '  · 运行中'
        : windows && windows.isSleeping(account.id) ? '  · 休眠' : '';
      items.push({
        label: `${account.name}${suffix}`,
        click: () => openAccountById(account.id).catch((err) => showNotice('error', err.message)),
      });
    }
    if (state.accounts.length > 12) {
      items.push({ label: `另外 ${state.accounts.length - 12} 个账号…`, click: showDashboard });
    }
  }
  items.push(
    { type: 'separator' },
    {
      label: '全部休眠（释放内存）',
      enabled: Boolean(windows && windows.liveCount),
      click: () => {
        const count = windows.sleepAll({ includeActive: true });
        persist('tray-sleep-all');
        if (count) showNotice('info', `已让 ${count} 个账号进入休眠，登录状态已保留`);
      },
    },
    {
      label: '全部关闭',
      enabled: Boolean(windows && windows.size),
      click: () => {
        windows.closeAll();
        persist('tray-close-all');
      },
    },
    { type: 'separator' },
    {
      label: '退出 MuseDeck',
      click: () => {
        quitting = true;
        app.quit();
      },
    },
  );
  try {
    tray.setContextMenu(Menu.buildFromTemplate(items));
  } catch {
    // ignore menu rebuild races
  }
}

function showTrayHint() {
  if (trayHintShown || !tray) return;
  trayHintShown = true;
  try {
    tray.displayBalloon({
      title: 'MuseDeck 仍在运行',
      content: '窗口已收进托盘，双击图标可以随时打开。',
      iconType: 'info',
      noSound: true,
    });
  } catch {
    // balloon is best-effort
  }
}

function showNotice(kind, message) {
  if (!dashboard || dashboard.isDestroyed()) return;
  try {
    dashboard.webContents.send('app:notice', { kind, message });
  } catch {
    // ignore
  }
}

const loadNoticeAt = new Map();

function handleWindowStatus(payload) {
  if (!payload) return;
  if (payload.type === 'focus' || payload.type === 'title') return;
  if (payload.type === 'error') {
    // Rate-limit the toast per account; the state broadcast below still
    // refreshes the dashboard so the failed marker shows up immediately.
    const now = Date.now();
    const last = loadNoticeAt.get(payload.id) || 0;
    if (now - last >= 60000) {
      loadNoticeAt.set(payload.id, now);
      const account = findAccount(state, payload.id);
      const name = account ? account.name : '账号';
      logger.warn('账号页面加载失败', payload);
      showNotice('error', `${name} 页面加载失败（${payload.errorDescription || payload.errorCode}），已自动重试多次，可在窗口内按 Ctrl+R 再试。`);
    }
  }
  if (payload.type === 'loaded' && payload.id && quota) {
    quota.scheduleRefresh(payload.id);
  }
  if (payload.type === 'opened' || payload.type === 'closed' || payload.type === 'sleeping') {
    refreshTray();
    if (!quitting && windows) {
      try {
        const live = windows.listOpen();
        state.settings.lastOpenAccountIds = Object.entries(live)
          .filter(([, entry]) => entry.state === 'running')
          .map(([id]) => id)
          .slice(0, 16);
        store.save(prepareForSave(state));
      } catch {
        // best effort
      }
    }
  }
  broadcast(`window-${payload.type}`);
}

async function openAccountById(id, url, { activate = true } = {}) {
  if (!state) throw new Error('应用尚未就绪');
  const account = findAccount(state, id);
  if (!account) throw new Error('账号不存在或已被删除');
  if (url && !isMuseUrl(url)) throw new Error('只能接力打开 muse.ai 页面');
  if (!windows.isLive(id) && windows.liveCount >= state.settings.maxOpenWindows) {
    throw new Error(`最多同时打开 ${state.settings.maxOpenWindows} 个账号，请先关闭一个或在设置里调高上限`);
  }
  const result = await windows.open(account, url, { activate });
  if (result && result.cancelled) {
    return { id, name: account.name, mode: result.mode || 'window', cancelled: true };
  }
  touchOpened(state, id);
  persist('account-open');
  return { id, name: account.name, mode: result && result.mode ? result.mode : 'window' };
}

function applySettings() {
  if (!state) return;
  nativeTheme.themeSource = state.settings.theme === 'system' ? 'system' : state.settings.theme;
  if (!app.isPackaged) return;
  try {
    const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    app.setLoginItemSettings({
      openAtLogin: state.settings.startWithWindows,
      path: exe,
      args: state.settings.startWithWindows ? ['--hidden'] : [],
    });
  } catch (err) {
    logger.warn('更新开机启动失败', { error: err.message });
  }
}

function handleProxyLogin(event, webContents, _details, authInfo, callback) {
  if (!authInfo || !authInfo.isProxy) return;
  if (!windows) return;
  const id = windows.findBySession(webContents && webContents.session);
  if (!id) return;
  const account = findAccount(state, id);
  if (!account) return;
  const { username, password } = account.proxy;
  if (!username && !password) return;
  event.preventDefault();
  callback(username || '', password || '');
}

function seedSmokeState() {
  if (state.accounts.length) return;
  const samples = [
    {
      name: '主力号',
      note: '长文创作与日常主号，周额度优先',
      color: '#7c6cff',
      tags: ['主力', '创作'],
      proxy: { mode: 'http', host: '127.0.0.1', port: 7897, username: '', password: '', bypass: '<local>' },
    },
    {
      name: '测速小号',
      note: '走 SOCKS5 独立出口',
      color: '#22d3ee',
      tags: ['小号', '代理'],
      proxy: { mode: 'socks5', host: '127.0.0.1', port: 1080, username: 'demo', password: 'demo', bypass: '<local>' },
    },
    {
      name: '备用号',
      note: '只用来做素材与对照',
      color: '#f59e0b',
      tags: ['备用'],
      proxy: { mode: 'system', host: '', port: 0, username: '', password: '', bypass: '<local>' },
    },
  ];
  for (const sample of samples) createAccount(state, sample);
  store.save(prepareForSave(state));
}

async function waitForRenderer(win, expression, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      if (await win.webContents.executeJavaScript(expression, true)) return true;
    } catch {
      // app may still be loading
    }
    await delay(200);
  }
  return false;
}

async function runSmoke() {
  const win = createDashboard();
  const outDir = app.isPackaged ? paths.dataDir : app.getAppPath();
  const consoleErrors = [];
  win.webContents.on('console-message', (event) => {
    const level = event && event.level;
    if (level === 'error' || level === 3) consoleErrors.push(String(event.message || ''));
  });
  win.webContents.on('preload-error', (_event, preloadPath, error) => {
    consoleErrors.push(`preload ${preloadPath}: ${error.message}`);
  });

  const ready = await waitForRenderer(win, 'window.__MUSEDECK_READY__ === true', 20000);
  win.showInactive();
  await delay(1200);

  const layout = await win.webContents.executeJavaScript(`(() => {
    const list = document.getElementById('conv-list');
    const main = document.querySelector('.main');
    const rows = list ? Array.from(list.querySelectorAll('.conv-row')) : [];
    return {
      innerWidth,
      innerHeight,
      dpr: devicePixelRatio,
      mainWidth: main ? main.clientWidth : null,
      rows: rows.length,
      rowInfo: rows.map((row) => {
        const rect = row.getBoundingClientRect();
        const style = getComputedStyle(row);
        return {
          name: row.querySelector('.name') ? row.querySelector('.name').textContent : '',
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
          opacity: style.opacity,
          visibility: style.visibility,
          display: style.display,
        };
      }),
      detailVisible: Boolean(document.getElementById('pane-accounts') && document.getElementById('pane-accounts').offsetParent),
      bodyScrollWidth: document.body.scrollWidth,
      bodyScrollHeight: document.body.scrollHeight,
    };
  })()`, true).catch((err) => ({ error: err.message }));

  const result = {
    ready,
    consoleErrors,
    layout,
    modalOpen: false,
    screenshot: null,
    modalScreenshot: null,
    url: win.webContents.getURL(),
    bounds: win.getBounds(),
  };

  try {
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 4, y: 4 });
    await win.webContents.executeJavaScript(`document.getElementById('btn-new-group').click()`, true);
    await delay(420);
    result.modalOpen = await win.webContents.executeJavaScript(
      `!document.getElementById('account-modal').hidden && document.getElementById('account-modal').classList.contains('open')`,
      true,
    );
    result.fingerprintUi = await win.webContents.executeJavaScript(`(() => ({
      timezones: document.getElementById('f-timezone') ? document.getElementById('f-timezone').options.length : 0,
      locales: document.getElementById('f-locale') ? document.getElementById('f-locale').options.length : 0,
      openAfterSaveChecked: Boolean(document.getElementById('f-open-after-save') && document.getElementById('f-open-after-save').checked),
    }))()`, true);
    const modalImage = await win.webContents.capturePage();
    const modalFile = path.join(outDir, 'smoke-modal.png');
    fs.writeFileSync(modalFile, modalImage.toPNG());
    result.modalScreenshot = modalFile;
    await win.webContents.executeJavaScript(`document.querySelector('[data-close="account"]').click()`, true);
    await delay(240);
  } catch (err) {
    result.consoleErrors.push(`modal check failed: ${err.message}`);
  }

  try {
    await win.webContents.executeJavaScript(`document.getElementById('nav-settings').click()`, true);
    await delay(380);
    result.settingsOpen = await win.webContents.executeJavaScript(
      `!document.getElementById('settings-modal').hidden`,
      true,
    );
    result.proxyPoolUi = await win.webContents.executeJavaScript(`(() => ({
      hasHost: Boolean(document.getElementById('s-pool-host')),
      hasTemplate: Boolean(document.getElementById('s-pool-username')),
      hasPassword: Boolean(document.getElementById('s-pool-password')),
    }))()`, true);
    result.updatePanel = await win.webContents.executeJavaScript(`(() => {
      const panel = document.getElementById('update-panel');
      const status = document.getElementById('update-status');
      return {
        visible: Boolean(panel && panel.offsetParent),
        status: status ? status.textContent : '',
        checkVisible: Boolean(document.getElementById('btn-check-update') && document.getElementById('btn-check-update').offsetParent),
      };
    })()`, true);
    const settingsImage = await win.webContents.capturePage();
    const settingsFile = path.join(outDir, 'smoke-settings.png');
    fs.writeFileSync(settingsFile, settingsImage.toPNG());
    result.settingsScreenshot = settingsFile;
    await win.webContents.executeJavaScript(`document.querySelector('#settings-modal [data-close="settings"]').click()`, true);
    await delay(240);
  } catch (err) {
    result.consoleErrors.push(`settings check failed: ${err.message}`);
  }

  try {
    await win.webContents.executeJavaScript(`document.getElementById('nav-skills').click()`, true);
    await delay(360);
    result.skillModal = await win.webContents.executeJavaScript(`(() => {
      const pane = document.getElementById('pane-skills');
      const list = document.getElementById('skill-list');
      return {
        open: Boolean(pane && pane.offsetParent),
        bodyClass: document.body.className,
        sidebarVisible: Boolean(document.getElementById('skill-section') && document.getElementById('skill-section').offsetParent),
        items: list ? list.children.length : 0,
        hasEditor: Boolean(document.getElementById('skill-content')),
        onlineSource: document.getElementById('skill-online-source') ? document.getElementById('skill-online-source').value : '',
        onlineButton: Boolean(document.getElementById('btn-skill-online-list')),
        onlinePresets: document.querySelectorAll('[data-online-preset]').length,
        hasSearch: Boolean(document.getElementById('skill-search')),
        hasMediaPack: Boolean(document.getElementById('btn-skill-media-pack')),
        hasRepoSearch: Boolean(document.getElementById('skill-repo-search')),
        hasGroupField: Boolean(document.getElementById('skill-group')),
        hasGroupFilter: Boolean(document.getElementById('skill-group-filter')),
        hasUpdateBtn: Boolean(document.getElementById('btn-skill-update')),
        onlineCollapsed: document.getElementById('skill-online-wrap') ? document.getElementById('skill-online-wrap').hidden : null,
        hasDescField: Boolean(document.getElementById('skill-desc')),
        formWidth: document.getElementById('skill-form') ? Math.round(document.getElementById('skill-form').getBoundingClientRect().width) : 0,
        paneWidth: pane ? Math.round(pane.getBoundingClientRect().width) : 0,
      };
    })()`, true);
    const skillImage = await win.webContents.capturePage();
    const skillFile = path.join(outDir, 'smoke-skills.png');
    fs.writeFileSync(skillFile, skillImage.toPNG());
    result.skillScreenshot = skillFile;
    await delay(240);
  } catch (err) {
    result.consoleErrors.push(`skill modal check failed: ${err.message}`);
  }

  try {
    await win.webContents.executeJavaScript(`document.getElementById('nav-muse').click()`, true);
    await delay(500);
    result.museUi = await win.webContents.executeJavaScript(`(() => {
      const pane = document.getElementById('pane-muse');
      return {
        open: Boolean(pane && pane.offsetParent),
        bodyClass: document.body.className,
        navActive: Boolean(document.getElementById('nav-muse') && document.getElementById('nav-muse').classList.contains('active')),
        hasPrompt: Boolean(document.getElementById('muse-prompt')),
        hasAccountSelect: Boolean(document.getElementById('muse-account')),
        hasPickButton: Boolean(document.getElementById('btn-muse-pick')),
        hasSendButton: Boolean(document.getElementById('btn-muse-send')),
        hasStopButton: Boolean(document.getElementById('btn-muse-stop')),
        hasResultArea: Boolean(document.getElementById('muse-result-body')),
        toonflowNav: Boolean(document.getElementById('nav-toonflow')),
        seriesNavGone: !document.getElementById('nav-series'),
      };
    })()`, true);
    const museImage = await win.webContents.capturePage();
    const museFile = path.join(outDir, 'smoke-muse.png');
    fs.writeFileSync(museFile, museImage.toPNG());
    result.museScreenshot = museFile;
    await delay(240);
  } catch (err) {
    result.consoleErrors.push(`muse UI check failed: ${err.message}`);
  }

  try {
    await win.webContents.executeJavaScript(`document.getElementById('nav-canvas').click()`, true);
    await delay(500);
    result.canvasUi = await win.webContents.executeJavaScript(`(async () => {
      const pane = document.getElementById('pane-canvas');
      const empty = document.getElementById('canvas-empty');
      const base = {
        open: Boolean(pane && pane.offsetParent),
        bodyClass: document.body.className,
        navActive: Boolean(document.getElementById('nav-canvas') && document.getElementById('nav-canvas').classList.contains('active')),
        hasViewport: Boolean(document.getElementById('canvas-viewport')),
        hasEdges: Boolean(document.getElementById('canvas-edges')),
        hasAdd: Boolean(document.getElementById('btn-canvas-add')),
        hasTruman: Boolean(document.getElementById('btn-canvas-truman') && document.getElementById('btn-canvas-empty-truman')),
        hasZoom: Boolean(document.getElementById('btn-canvas-zoom-in') && document.getElementById('btn-canvas-zoom-out')),
        hasFit: Boolean(document.getElementById('btn-canvas-fit')),
        hasClear: Boolean(document.getElementById('btn-canvas-clear')),
        hasArrange: Boolean(document.getElementById('btn-canvas-arrange')),
        hasUndoRedo: Boolean(document.getElementById('btn-canvas-undo') && document.getElementById('btn-canvas-redo')),
        hasSearch: Boolean(document.getElementById('btn-canvas-search') && document.getElementById('canvas-search')),
        hasViewControls: Boolean(
          document.getElementById('btn-canvas-snap')
          && document.getElementById('btn-canvas-toggle-edges')
          && document.getElementById('btn-canvas-toggle-minimap')
        ),
        hasMinimap: Boolean(document.getElementById('canvas-minimap')),
        addMenuItems: document.querySelectorAll('#canvas-add-menu [data-add-kind]').length,
        emptyQuickItems: document.querySelectorAll('.canvas-empty-actions [data-empty-kind]').length,
        emptyVisible: Boolean(empty && !empty.hidden),
        sidebarHidden: !document.querySelector('.list-pane') || !document.querySelector('.list-pane').offsetParent,
      };
      const addBtn = document.getElementById('btn-canvas-add');
      const addMenu = document.getElementById('canvas-add-menu');
      if (addBtn) addBtn.click();
      base.addMenuOpen = !addMenu.hidden;
      const menuRect = addMenu ? addMenu.getBoundingClientRect() : null;
      base.addMenuInViewport = Boolean(menuRect
        && menuRect.left >= 0
        && menuRect.top >= 0
        && menuRect.right <= window.innerWidth
        && menuRect.bottom <= window.innerHeight);
      base.addMenuRect = menuRect ? { left: Math.round(menuRect.left), right: Math.round(menuRect.right), width: Math.round(menuRect.width) } : null;
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      base.addMenuClosed = addMenu.hidden;
      const first = addCanvasNode({ x: 80, y: 120 });
      const second = addCanvasNode({ x: 560, y: 120 });
      const edge = addCanvasEdge(first.id, second.id);
      const firstEl = document.querySelector('.canvas-node[data-id="' + first.id + '"]');
      if (firstEl) {
        const title = firstEl.querySelector('.canvas-node-title');
        const prompt = firstEl.querySelector('.canvas-node-prompt');
        if (title) { title.value = '冒烟节点'; title.dispatchEvent(new Event('input', { bubbles: true })); }
        if (prompt) { prompt.value = '画布冒烟测试'; prompt.dispatchEvent(new Event('input', { bubbles: true })); }
      }
      const nodes = document.querySelectorAll('#canvas-nodes .canvas-node').length;
      const edgeLines = document.querySelectorAll('#canvas-edges .canvas-edge').length;
      const accountOptions = firstEl ? firstEl.querySelectorAll('.canvas-node-account option').length : 0;
      const linkedText = second ? (document.querySelector('.canvas-node[data-id="' + second.id + '"] .canvas-node-ref-list') || {}).textContent || '' : '';
      await persistCanvasNow();
      const saved = await window.musedeck.getCanvas();
      const savedNodes = saved && Array.isArray(saved.nodes) ? saved.nodes : [];
      const savedEdges = saved && Array.isArray(saved.edges) ? saved.edges : [];
      return {
        ...base,
        nodes,
        edgeLines,
        accountOptions,
        edgeConnected: Boolean(edge),
        emptyAfterAdd: Boolean(empty && !empty.hidden),
        linkedMissing: linkedText.includes('暂无可用'),
        minimapNodes: document.querySelectorAll('#canvas-minimap .canvas-minimap-node').length,
        savedVersion: saved ? saved.version : 0,
        savedNodes: savedNodes.length,
        savedEdges: savedEdges.length,
        savedKind: savedNodes[0] ? savedNodes[0].kind : '',
        savedTitle: savedNodes[0] ? savedNodes[0].title : '',
        savedPrompt: savedNodes[0] ? savedNodes[0].prompt : '',
        savedEdge: savedEdges[0] ? savedEdges[0].from + '->' + savedEdges[0].to : '',
      };
    })()`, true);
    await delay(240);
    const canvasImage = await win.webContents.capturePage();
    const canvasFile = path.join(outDir, 'smoke-canvas.png');
    fs.writeFileSync(canvasFile, canvasImage.toPNG());
    result.canvasScreenshot = canvasFile;
    await delay(240);
  } catch (err) {
    result.consoleErrors.push(`canvas UI check failed: ${err.message}`);
  }

  try {
    await win.webContents.executeJavaScript(`document.getElementById('nav-toonflow').click()`, true);
    await delay(420);
    result.toonflowStudio = await win.webContents.executeJavaScript(`(() => ({
      open: Boolean(document.getElementById('pane-toonflow') && document.getElementById('pane-toonflow').offsetParent),
      bodyClass: document.body.className,
      navActive: Boolean(document.getElementById('nav-toonflow') && document.getElementById('nav-toonflow').classList.contains('active')),
      status: (document.getElementById('toonflow-pane-status') || {}).textContent || '',
      hasOpen: Boolean(document.getElementById('btn-toonflow-open')),
      hasTruman: Boolean(document.getElementById('btn-toonflow-truman')),
    }))()`, true);
    await delay(200);
  } catch (err) {
    result.consoleErrors.push(`toonflow studio entry check failed: ${err.message}`);
  }

  try {
    await win.webContents.executeJavaScript(`document.getElementById('nav-network').click()`, true);
    await delay(360);
    result.networkModal = await win.webContents.executeJavaScript(`(() => {
      const modal = document.getElementById('network-modal');
      return {
        open: Boolean(modal && !modal.hidden && modal.classList.contains('open')),
        hasAudit: Boolean(document.getElementById('btn-network-audit')),
        note: Boolean(document.querySelector('.network-note')),
      };
    })()`, true);
    const networkImage = await win.webContents.capturePage();
    const networkFile = path.join(outDir, 'smoke-network.png');
    fs.writeFileSync(networkFile, networkImage.toPNG());
    result.networkScreenshot = networkFile;
    await win.webContents.executeJavaScript(`document.querySelector('#network-modal [data-close="network"]').click()`, true);
    await delay(240);
  } catch (err) {
    result.consoleErrors.push(`network modal check failed: ${err.message}`);
  }

  try {
    await win.webContents.executeJavaScript(`document.getElementById('nav-chat').click()`, true);
    await delay(360);
    await win.webContents.executeJavaScript(`document.getElementById('btn-new-group').click()`, true);
    await delay(360);
    result.picker = await win.webContents.executeJavaScript(`(() => {
      const modal = document.getElementById('member-picker-modal');
      return {
        open: Boolean(modal && !modal.hidden && modal.classList.contains('open')),
        options: document.querySelectorAll('#member-picker-list input[type=checkbox]').length,
      };
    })()`, true);
    await win.webContents.executeJavaScript(`(() => {
      const boxes = document.querySelectorAll('#member-picker-list input[type=checkbox]');
      if (boxes[0]) boxes[0].click();
      if (boxes[1]) boxes[1].click();
      document.getElementById('group-name-input').value = '冒烟群聊';
    })()`, true);
    await delay(200);
    await win.webContents.executeJavaScript(`document.getElementById('btn-member-picker-save').click()`, true);
    await delay(1000);
    result.chatPane = await win.webContents.executeJavaScript(`(() => ({
      visible: Boolean(document.getElementById('pane-group') && document.getElementById('pane-group').offsetParent),
      title: document.getElementById('chat-room-title') ? document.getElementById('chat-room-title').textContent : '',
      composerVisible: Boolean(document.getElementById('chat-composer') && !document.getElementById('chat-composer').hidden),
      groupRows: document.querySelectorAll('#conv-list .group-ava').length,
      members: typeof chatMembers === 'function' ? chatMembers().length : -1,
      mentionTest: typeof findMentionedMembers === 'function' ? findMentionedMembers('@主力号 hello @测速小号 hi @不存在', chatMembers()).map((a) => a.name).join(',') : '',
      mentionNoSpace: typeof findMentionedMembers === 'function' ? findMentionedMembers('@主力号帮我看看', chatMembers()).map((a) => a.name).join(',') : '',
      atAllTest: typeof hasAtAllMention === 'function' ? hasAtAllMention('@所有人 看一下') : null,
      sub: document.getElementById('chat-room-sub') ? document.getElementById('chat-room-sub').textContent : '',
      smartFn: typeof pickSmartMember === 'function',
      minutesBtn: Boolean(document.getElementById('btn-chat-minutes')),
    }))()`, true);
    await win.webContents.executeJavaScript(`document.getElementById('group-more').click()`, true);
    await delay(500);
    result.chatInfo = await win.webContents.executeJavaScript(`(() => ({
      open: document.getElementById('info-panel').classList.contains('open'),
      tiles: document.querySelectorAll('#member-grid .member-tile').length,
    }))()`, true);
    const chatImage = await win.webContents.capturePage();
    const chatFile = path.join(outDir, 'smoke-chat.png');
    fs.writeFileSync(chatFile, chatImage.toPNG());
    result.chatScreenshot = chatFile;
    await win.webContents.executeJavaScript(`document.querySelectorAll('#conv-list .conv-row')[1].click()`, true);
    await delay(400);
    result.singlePane = await win.webContents.executeJavaScript(`(() => ({
      visible: Boolean(document.getElementById('pane-group') && document.getElementById('pane-group').offsetParent),
      title: document.getElementById('chat-room-title') ? document.getElementById('chat-room-title').textContent : '',
      placeholder: document.getElementById('chat-input').placeholder,
      members: typeof chatMembers === 'function' ? chatMembers().length : -1,
      memberNames: typeof chatMembers === 'function' ? chatMembers().map((account) => account.name).join(',') : '',
      historyConvs: typeof state !== 'undefined' && state && state.groupMessages ? Object.keys(state.groupMessages).length : -1,
    }))()`, true);
    await win.webContents.executeJavaScript(`document.getElementById('info-close').click()`, true);
    await delay(240);
    await win.webContents.executeJavaScript(`document.getElementById('nav-accounts').click()`, true);
    await delay(450);
    result.accountsPage = await win.webContents.executeJavaScript(`(() => ({
      bodyClass: document.body.className,
      acctVisible: Boolean(document.getElementById('acct-list') && document.getElementById('acct-list').offsetParent),
      chatVisible: Boolean(document.getElementById('conv-list') && document.getElementById('conv-list').offsetParent),
      footVisible: Boolean(document.querySelector('.list-foot') && document.querySelector('.list-foot').offsetParent),
    }))()`, true);
    await win.webContents.executeJavaScript(`document.getElementById('nav-chat').click()`, true);
    await delay(500);
    result.chatRestore = await win.webContents.executeJavaScript(`(() => ({
      bodyClass: document.body.className,
      title: document.getElementById('chat-room-title') ? document.getElementById('chat-room-title').textContent : '',
      footVisible: Boolean(document.querySelector('.list-foot') && document.querySelector('.list-foot').offsetParent),
      members: typeof chatMembers === 'function' ? chatMembers().length : -1,
    }))()`, true);
  } catch (err) {
    result.consoleErrors.push(`chat pane check failed: ${err.message}`);
  }

  try {
    const probe = await win.webContents.executeJavaScript(`(async () => {
      const id = state.data.accounts[0] && state.data.accounts[0].id;
      if (!id) return { skipped: 'no-account' };
      const key = 's:' + id;
      const marker = 'smoke-history-' + Date.now();
      const message = { role: 'user', name: '我', text: marker, ts: Date.now() };
      if (currentConvKey() === key) {
        state.chat.messages.push(message);
      } else {
        state.groupMessages[key] = [...(state.groupMessages[key] || []), message];
      }
      await persistChatHistoryNow();
      return { key, marker };
    })()`, true);
    if (probe && probe.skipped) {
      result.chatHistoryPersistence = probe;
    } else if (probe) {
      const saved = chatHistory.load();
      const list = Array.isArray(saved[probe.key]) ? saved[probe.key] : [];
      result.chatHistoryPersistence = {
        key: probe.key,
        persisted: list.some((message) => message && message.text === probe.marker),
      };
    }
  } catch (err) {
    result.consoleErrors.push(`chat history check failed: ${err.message}`);
  }

  try {
    result.workspace = await win.webContents.executeJavaScript(`(async () => {
      const data = await window.musedeck.getState();
      const id = data.accounts[0] && data.accounts[0].id;
      if (!id) return { skipped: 'no-account' };
      const opened = await window.musedeck.openAccount(id);
      await new Promise((resolve) => setTimeout(resolve, 900));
      const openState = await window.musedeck.workspaceState();
      const openUi = {
        bodyClass: document.body.className,
        convVisible: Boolean(document.getElementById('acct-list') && document.getElementById('acct-list').offsetParent),
        rows: document.getElementById('acct-list').children.length,
        quickGone: !document.getElementById('ws-quick'),
        wsLoadingEl: Boolean(document.getElementById('ws-loading')),
      };
      const slept = await window.musedeck.sleepAccount(id);
      await new Promise((resolve) => setTimeout(resolve, 350));
      const sleepState = await window.musedeck.workspaceState();
      const sleepUi = {
        bodyClass: document.body.className,
        runningText: document.getElementById('count-open').textContent,
        sleepingText: document.getElementById('count-sleep').textContent,
      };
      const woke = await window.musedeck.openAccount(id);
      await new Promise((resolve) => setTimeout(resolve, 900));
      const wakeState = await window.musedeck.workspaceState();
      await window.musedeck.backToDashboard();
      await new Promise((resolve) => setTimeout(resolve, 320));
      const backState = await window.musedeck.workspaceState();
      const backUi = {
        bodyClass: document.body.className,
        convVisible: Boolean(document.getElementById('acct-list') && document.getElementById('acct-list').offsetParent),
      };
      await window.musedeck.closeAccount(id);
      return { opened, openState, openUi, slept, sleepState, sleepUi, woke, wakeState, backState, backUi };
    })()`, true);
  } catch (err) {
    result.consoleErrors.push(`workspace check failed: ${err.message}`);
  }

  try {
    result.background = await win.webContents.executeJavaScript(`(async () => {
      const opened = await window.musedeck.openAll();
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const state = await window.musedeck.workspaceState();
      const ui = {
        bodyClass: document.body.className,
        runningText: document.getElementById('count-open').textContent,
        limitText: document.getElementById('list-foot-stats').textContent,
      };
      await window.musedeck.closeAll();
      await new Promise((resolve) => setTimeout(resolve, 500));
      const closedState = await window.musedeck.workspaceState();
      return { opened, state, ui, closedState };
    })()`, true);
  } catch (err) {
    result.consoleErrors.push(`background open check failed: ${err.message}`);
  }

  try {
    const image = await win.webContents.capturePage();
    const file = path.join(outDir, 'smoke.png');
    fs.writeFileSync(file, image.toPNG());
    result.screenshot = file;
  } catch (err) {
    result.consoleErrors.push(`capture failed: ${err.message}`);
  }

  try {
    await win.webContents.executeJavaScript(`document.documentElement.dataset.theme = 'light'`, true);
    await delay(320);
    const lightImage = await win.webContents.capturePage();
    const lightFile = path.join(outDir, 'smoke-light.png');
    fs.writeFileSync(lightFile, lightImage.toPNG());
    result.lightScreenshot = lightFile;
    await win.webContents.executeJavaScript(`document.documentElement.dataset.theme = 'dark'`, true);
  } catch (err) {
    result.consoleErrors.push(`light capture failed: ${err.message}`);
  }

  fs.writeFileSync(path.join(outDir, 'smoke.json'), JSON.stringify(result, null, 2));
  console.log('SMOKE_RESULT', JSON.stringify(result));
  quitting = true;
  app.exit(ready && result.consoleErrors.length === 0 ? 0 : 1);
}
