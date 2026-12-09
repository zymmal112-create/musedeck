'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, Menu, session, shell } = require('electron');
const { buildProxyConfig } = require('./lib/proxy');

const AUTH_HOSTS = [
  'muse.ai',
  'meta.com',
  'www.meta.com',
  'auth.meta.com',
  'accounts.meta.com',
  'accounts.google.com',
  'oauth2.googleapis.com',
  'www.facebook.com',
  'facebook.com',
  'm.facebook.com',
  'web.facebook.com',
  'accountscenter.facebook.com',
  'appleid.apple.com',
  'login.microsoftonline.com',
  'login.live.com',
  'account.live.com',
  'github.com',
  'x.com',
  'twitter.com',
  'www.instagram.com',
  'accountscenter.instagram.com',
  'threads.net',
];

function partitionFor(id) {
  return `persist:muse-acct-${id}`;
}

function isMuseUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return false;
    return url.hostname === 'muse.ai' || url.hostname.endsWith('.muse.ai');
  } catch {
    return false;
  }
}

function isAuthUrl(value) {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol)) return false;
    const host = url.hostname.toLowerCase();
    return AUTH_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

function buildUserAgent() {
  const chrome = process.versions.chrome || '130.0.0.0';
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

function permissionAllowed(permission) {
  return ['clipboard-sanitized-write', 'fullscreen', 'pointerLock', 'openExternal'].includes(permission);
}

class AccountWindows {
  constructor({ getAccount, getSettings, onStatus, logger, iconPath }) {
    this.getAccount = getAccount;
    this.getSettings = getSettings;
    this.onStatus = onStatus;
    this.logger = logger;
    this.iconPath = iconPath;
    this.windows = new Map();
    this.sessionToAccount = new Map();
    this.userAgent = buildUserAgent();
  }

  get size() {
    return this.windows.size;
  }

  has(id) {
    return this.windows.has(id);
  }

  get(id) {
    const entry = this.windows.get(id);
    return entry && entry.win && !entry.win.isDestroyed() ? entry.win : null;
  }

  listOpen() {
    const out = {};
    for (const [id, entry] of this.windows) {
      if (!entry.win || entry.win.isDestroyed()) continue;
      out[id] = {
        title: entry.win.getTitle(),
        url: entry.win.webContents.getURL(),
        focused: entry.win.isFocused(),
      };
    }
    return out;
  }

  getUrl(id) {
    const win = this.get(id);
    return win ? win.webContents.getURL() : '';
  }

  findBySession(target) {
    for (const entry of this.windows.values()) {
      if (entry.session === target) return entry.id;
    }
    return null;
  }

  async #prepareSession(account) {
    const partition = partitionFor(account.id);
    const ses = session.fromPartition(partition);
    this.sessionToAccount.set(partition, account.id);
    await ses.setProxy(buildProxyConfig(account.proxy));
    ses.setUserAgent(this.userAgent);
    ses.setPermissionRequestHandler((_wc, permission, callback) => callback(permissionAllowed(permission)));
    ses.setPermissionCheckHandler((_wc, permission) => permissionAllowed(permission));
    if (!ses.__musedeckDownloadHook) {
      ses.__musedeckDownloadHook = true;
      ses.on('will-download', (_event, item) => {
        const dir = this.getSettings().downloadDir;
        if (!dir) return;
        try {
          if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
            const name = path.basename(item.getFilename() || 'download');
            item.setSavePath(path.join(dir, name));
          }
        } catch {
          // fall back to the default save dialog
        }
      });
    }
    return { partition, ses };
  }

  async open(account, url) {
    const existing = this.get(account.id);
    if (existing) {
      if (url && isMuseUrl(url)) {
        existing.loadURL(url).catch((err) => this.logger.warn('接力打开页面失败', { id: account.id, error: err.message }));
      }
      existing.show();
      existing.focus();
      return { reused: true };
    }

    const { partition, ses } = await this.#prepareSession(account);
    const win = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 900,
      minHeight: 600,
      show: false,
      backgroundColor: '#0b0e15',
      title: `${account.name} — MuseDeck`,
      icon: this.iconPath,
      autoHideMenuBar: true,
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: true,
        webviewTag: false,
      },
    });
    win.setMenuBarVisibility(false);

    const entry = { id: account.id, win, session: ses };
    this.windows.set(account.id, entry);

    const notify = (type, extra = {}) => {
      this.onStatus({ type, id: account.id, ...extra });
    };

    win.webContents.setWindowOpenHandler(({ url: target }) => {
      const safeExternal = target && /^(https?:|mailto:|tel:)/i.test(target);
      if (!target || !/^https?:/i.test(target)) {
        if (safeExternal) shell.openExternal(target).catch(() => {});
        return { action: 'deny' };
      }
      if (isAuthUrl(target)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 540,
            height: 720,
            parent: win,
            autoHideMenuBar: true,
            backgroundColor: '#0b0e15',
            webPreferences: {
              partition,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
            },
          },
        };
      }
      shell.openExternal(target).catch((err) => this.logger.warn('打开外部链接失败', { error: err.message }));
      return { action: 'deny' };
    });

    win.webContents.on('did-create-window', (child) => {
      child.setMenuBarVisibility(false);
      child.webContents.setWindowOpenHandler(({ url: target }) => {
        if (target && /^https?:/i.test(target)) shell.openExternal(target).catch(() => {});
        return { action: 'deny' };
      });
      child.webContents.on('will-navigate', (event, target) => {
        if (!/^https?:/i.test(target)) event.preventDefault();
      });
    });

    win.webContents.on('will-navigate', (event, target) => {
      if (!/^https?:/i.test(target)) event.preventDefault();
    });
    win.webContents.on('will-attach-webview', (event) => event.preventDefault());

    win.webContents.on('page-title-updated', (event, title) => {
      // Keep the account name in the window title so multiple account windows
      // remain distinguishable in the taskbar.
      event.preventDefault();
      notify('title', { title });
    });

    win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      this.logger.warn('页面加载失败', { id: account.id, errorCode, errorDescription, validatedURL });
      notify('error', { errorCode, errorDescription });
    });

    win.webContents.on('context-menu', (_event, params) => {
      const items = [];
      if (params.linkURL && /^https?:\/\//i.test(params.linkURL)) {
        items.push({
          label: '在浏览器中打开链接',
          click: () => shell.openExternal(params.linkURL).catch(() => {}),
        });
      }
      if (params.isEditable) {
        items.push({ role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' });
      } else if (params.selectionText) {
        items.push({ role: 'copy', label: '复制' });
      }
      if (items.length) items.push({ type: 'separator' });
      items.push({ label: '刷新', click: () => win.reload() });
      Menu.buildFromTemplate(items).popup({ window: win });
    });

    win.once('ready-to-show', () => {
      win.show();
      notify('opened');
    });

    win.on('focus', () => notify('focus'));
    win.on('closed', () => {
      this.windows.delete(account.id);
      this.sessionToAccount.delete(partition);
      notify('closed');
    });

    const target = url && isMuseUrl(url) ? url : 'https://muse.ai/';
    win.loadURL(target).catch((err) => {
      this.logger.warn('账号窗口加载异常', { id: account.id, error: err.message });
    });
    return { reused: false };
  }

  focus(id) {
    const win = this.get(id);
    if (!win) return false;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return true;
  }

  close(id) {
    const win = this.get(id);
    if (!win) return false;
    win.close();
    return true;
  }

  closeAll() {
    for (const entry of this.windows.values()) {
      if (entry.win && !entry.win.isDestroyed()) entry.win.close();
    }
  }

  destroyAll() {
    for (const entry of this.windows.values()) {
      if (entry.win && !entry.win.isDestroyed()) entry.win.destroy();
    }
    this.windows.clear();
  }

  async applyProxy(id, proxy) {
    const ses = session.fromPartition(partitionFor(id));
    await ses.setProxy(buildProxyConfig(proxy));
    try {
      await ses.closeAllConnections();
    } catch {
      // older Electron builds may not expose this
    }
  }

  updateTitle(id, name) {
    const win = this.get(id);
    if (win) win.setTitle(`${name} — MuseDeck`);
  }

  async clearAccountData(id) {
    const partition = partitionFor(id);
    const ses = session.fromPartition(partition);
    this.sessionToAccount.delete(partition);
    try {
      await ses.clearStorageData();
      await ses.clearCache();
      await ses.closeAllConnections();
    } catch (err) {
      this.logger.warn('清理账号存储失败', { id, error: err.message });
    }
    this.#removePartitionFolder(id);
  }

  #removePartitionFolder(id) {
    const root = path.join(app.getPath('userData'), 'Partitions');
    try {
      if (!fs.existsSync(root)) return;
      for (const name of fs.readdirSync(root)) {
        if (!name.includes(id)) continue;
        try {
          fs.rmSync(path.join(root, name), { recursive: true, force: true });
        } catch {
          // locked by a closing session, safe to leave behind
        }
      }
    } catch {
      // ignore
    }
  }
}

module.exports = {
  AccountWindows,
  partitionFor,
  isMuseUrl,
  isAuthUrl,
  buildUserAgent,
};
