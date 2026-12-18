'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, Menu, nativeTheme, session, shell, WebContentsView } = require('electron');
const { buildProxyConfig } = require('./lib/proxy');
const { downloadDirFor } = require('./lib/network');
const { buildFingerprintScript, acceptLanguageFor, userAgentMetadataFor, hashSeed } = require('./lib/fingerprint');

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

const DEFAULT_SIDEBAR_WIDTH = 356;
const MIN_SIDEBAR_WIDTH = 356;
const MAX_SIDEBAR_WIDTH = 356;
const SLEEP_SWEEP_MS = 60 * 1000;
// MuseDeck shell chrome around the embedded Toonflow workbench: the 60px
// navigation rail stays visible so the user can switch back to chats, and
// the 40px custom titlebar stays visible for dragging / window controls.
const RAIL_WIDTH = 60;
const TITLEBAR_HEIGHT = 40;
const EXTRA_BACKGROUND = '#0f1115';
// Injected into the embedded Toonflow page. The official Toonflow UI stays
// intact (home, projects, explore, assets, plugin market, TrumanMap previs
// and the project workspace). MuseDeck already draws its own window chrome,
// so only Toonflow's duplicate window-control buttons are hidden and its
// drag region is neutralized inside the embedded view.
const EXTRA_CSS = [
  'html.musedeck-toonflow-embedded .titleBar { -webkit-app-region: no-drag !important; }',
  'html.musedeck-toonflow-embedded .titleBar > .divider, html.musedeck-toonflow-embedded .titleBar > .windowControls { display: none !important; }',
].join('\n');

function withTimeout(promise, timeoutMs, fallback = null) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallback), timeoutMs);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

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
  constructor({ getAccount, getAccounts, getSettings, onStatus, onWorkspace, logger, iconPath }) {
    this.getAccount = getAccount;
    this.getAccounts = getAccounts || (() => []);
    this.getSettings = getSettings;
    this.onStatus = onStatus;
    this.onWorkspace = onWorkspace;
    this.logger = logger;
    this.iconPath = iconPath;
    this.userAgent = buildUserAgent();

    this.entries = new Map();
    // Non-account workspace views (e.g. the embedded Toonflow workbench).
    // Kept separate from account entries so account limits, sleep timers and
    // runtime state never count them.
    this.extras = new Map();
    this.opening = new Map();
    this.deleting = new Map();
    this.cancelledOpens = new Set();
    this.automating = new Map();
    this.renderQueue = Promise.resolve();
    this.rescueTokens = new Set();
    this.preRescueActiveId = null;
    this.fpScripts = new Map();
    this.fpWatchers = new WeakSet();
    this.sleeping = new Map();
    this.sessionToAccount = new Map();
    this.sessionUses = new Map();
    this.contentsHook = null;

    this.host = null;
    this.layout = { sidebarWidth: DEFAULT_SIDEBAR_WIDTH };
    this.activeId = null;
    this.overlay = false;

    this.sweeper = setInterval(() => this.sweep(), SLEEP_SWEEP_MS);
    this.sweeper.unref?.();
  }

  /* ---------------- lifecycle ---------------- */

  get size() {
    return this.entries.size + this.sleeping.size;
  }

  get liveCount() {
    return this.entries.size;
  }

  get sleepingCount() {
    return this.sleeping.size;
  }

  isAutomating(id) {
    return (this.automating.get(id) || 0) > 0;
  }

  beginAutomation(id) {
    const count = (this.automating.get(id) || 0) + 1;
    this.automating.set(id, count);
    if (count === 1) this.#setBackgroundThrottling(id, false);
  }

  endAutomation(id) {
    const count = (this.automating.get(id) || 0) - 1;
    if (count > 0) {
      this.automating.set(id, count);
      return;
    }
    this.automating.delete(id);
    this.#setBackgroundThrottling(id, true);
  }

  // While a turn is running, keep the account page out of Chromium's
  // background lifecycle. Hidden pages keep DOM and cached chat text, so
  // probes look ready, but after a few minutes Chromium stops their timers
  // and realtime channel: muse.ai accepts the composer input locally and the
  // message stays at "Still sending" forever. Disabling background
  // throttling keeps the page in the visible state (timers and websocket
  // alive) even when its view is hidden, without paying that cost for all
  // accounts the whole time.
  #setBackgroundThrottling(id, allowed) {
    const wc = this.getWebContents(id);
    if (!wc || wc.isDestroyed() || typeof wc.setBackgroundThrottling !== 'function') return;
    try {
      wc.setBackgroundThrottling(allowed);
    } catch {
      // Older Electron builds may not expose this
    }
  }

  has(id) {
    return this.entries.has(id) || this.sleeping.has(id);
  }

  isLive(id) {
    return this.entries.has(id);
  }

  isOpening(id) {
    return this.opening.has(id);
  }

  isSleeping(id) {
    return this.sleeping.has(id);
  }

  get(id) {
    const entry = this.entries.get(id);
    return entry && entry.kind === 'window' && entry.win && !entry.win.isDestroyed() ? entry.win : null;
  }

  getActiveId() {
    return this.activeId;
  }

  getWebContents(id) {
    const entry = this.entries.get(id);
    if (!entry) return null;
    if (entry.kind === 'view') return entry.view.webContents;
    if (entry.win && !entry.win.isDestroyed()) return entry.win.webContents;
    return null;
  }

  setHost(win) {
    if (this.host === win) return;
    this.host = win && !win.isDestroyed() ? win : null;
    if (!this.host) {
      this.activeId = null;
      return;
    }
    const sync = () => this.syncBounds();
    this.host.on('resize', sync);
    this.host.on('maximize', sync);
    this.host.on('unmaximize', sync);
    this.host.on('enter-full-screen', sync);
    this.host.on('leave-full-screen', sync);
    this.host.on('restore', sync);
    this.host.on('closed', () => {
      this.host = null;
      this.activeId = null;
      this.destroyViews();
    });
    this.syncBounds();
  }

  setLayout(width) {
    const value = Number(width);
    if (!Number.isFinite(value)) return;
    this.layout.sidebarWidth = Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(value)));
    this.syncBounds();
  }

  setOnContents(fn) {
    this.contentsHook = typeof fn === 'function' ? fn : null;
    if (!this.contentsHook) return;
    for (const entry of this.entries.values()) {
      const account = this.getAccount(entry.id);
      const wc = this.getWebContents(entry.id);
      if (account && wc) {
        try {
          this.contentsHook(account, wc);
        } catch (err) {
          this.logger.warn('内容钩子初始化失败', { id: entry.id, error: err.message });
        }
      }
    }
  }

  syncBounds() {
    if (!this.host || this.host.isDestroyed()) return;
    let width = 0;
    let height = 0;
    try {
      [width, height] = this.host.getContentSize();
    } catch {
      return;
    }
    const x = Math.max(0, Math.min(this.layout.sidebarWidth, Math.max(0, width - 240)));
    const bounds = { x, y: 0, width: Math.max(0, width - x), height: Math.max(0, height) };
    for (const entry of this.entries.values()) {
      if (entry.kind !== 'view') continue;
      try {
        // Background opens stay visible in place for hydration: moving the
        // view outside the host window's content area prevents Chromium
        // from laying it out at all (verified live: 0x0 rects, composer
        // never appears), so bounds must remain the normal content rect.
        entry.view.setBounds(bounds);
      } catch {
        // view is closing
      }
    }
    // Embedded Toonflow workbench: fill the area right of the navigation
    // rail and below the custom titlebar, so there is no blank strip and
    // the window controls / drag region stay reachable.
    const extraX = Math.max(0, Math.min(RAIL_WIDTH, width));
    const extraY = Math.max(0, Math.min(TITLEBAR_HEIGHT, height));
    const extraBounds = {
      x: extraX,
      y: extraY,
      width: Math.max(0, width - extraX),
      height: Math.max(0, height - extraY),
    };
    for (const entry of this.extras.values()) {
      try {
        entry.view.setBounds(extraBounds);
      } catch {
        // view is closing
      }
    }
  }

  /* ---------------- sessions ---------------- */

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
        const settings = this.getSettings();
        const dir = settings.downloadDir;
        if (!dir) return;
        try {
          if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return;
          const current = this.getAccount(account.id) || account;
          const target = downloadDirFor({
            baseDir: dir,
            account: current,
            perAccount: settings.perAccountDownloads !== false,
          });
          fs.mkdirSync(target, { recursive: true });
          const name = path.basename(item.getFilename() || 'download');
          item.setSavePath(path.join(target, name));
        } catch {
          // fall back to the default save dialog
        }
      });
    }
    return { partition, ses };
  }

  #trackSession(partition, wc) {
    this.sessionUses.set(partition, (this.sessionUses.get(partition) || 0) + 1);
    wc.once('destroyed', () => {
      const count = (this.sessionUses.get(partition) || 0) - 1;
      if (count > 0) {
        this.sessionUses.set(partition, count);
      } else {
        this.sessionUses.delete(partition);
        this.sessionToAccount.delete(partition);
      }
    });
  }

  #themeBackground() {
    const theme = this.getSettings().theme;
    const dark = theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors);
    return dark ? '#0b0e15' : '#ffffff';
  }

  #applyWebRtcPolicy(proxy, wc) {
    if (!wc || wc.isDestroyed()) return;
    try {
      // Any proxied mode (including system proxy) must not let WebRTC UDP
      // bypass the proxy and expose the local address; only direct retries
      // keep the default policy.
      wc.setWebRTCIPHandlingPolicy(proxy && proxy.mode === 'direct' ? 'default' : 'disable_non_proxied_udp');
    } catch {
      // older Electron builds may not expose this
    }
  }

  // Fingerprint consistency per account: timezone/locale/geolocation
  // matched to the egress IP via CDP Emulation (browser-level settings),
  // plus a seeded Canvas/WebGL/hardware noise script registered to run
  // before page scripts. Shares the debugger with the quota watcher;
  // attach only when nobody else has.
  #applyFingerprint(wc, accountHint) {
    if (!wc || wc.isDestroyed()) return Promise.resolve();
    const account = (accountHint && this.getAccount(accountHint.id)) || accountHint;
    if (!account) return Promise.resolve();
    const spoofOn = this.getSettings().fingerprintSpoof !== false;
    const scriptReady = this.#syncFingerprintScript(wc, account, spoofOn);

    const timezone = account.timezone || '';
    const locale = account.locale || '';
    const hasGeo = Number.isFinite(account.geoLat) && Number.isFinite(account.geoLon);
    const jobs = [scriptReady];
    if (spoofOn) {
      try {
        const dbgUa = wc.debugger;
        if (!dbgUa.isAttached()) dbgUa.attach('1.3');
        const metadata = userAgentMetadataFor(account.id, this.userAgent);
        if (metadata) {
          const params = { userAgent: this.userAgent, userAgentMetadata: metadata };
          const acceptLanguage = acceptLanguageFor(locale);
          if (acceptLanguage) params.acceptLanguage = acceptLanguage;
          jobs.push(dbgUa.sendCommand('Emulation.setUserAgentOverride', params).catch(() => {}));
        }
        const seedHash = hashSeed(account.id);
        jobs.push(dbgUa.sendCommand('Network.emulateNetworkConditions', {
          offline: false,
          latency: 40 + (seedHash % 90),
          downloadThroughput: [10, 15, 25, 40][(seedHash >> 3) % 4] * 1024 * 1024 / 8,
          uploadThroughput: [5, 8, 12, 20][(seedHash >> 5) % 4] * 1024 * 1024 / 8,
        }).catch(() => {}));
      } catch {
        // debugger unavailable: shared UA fallback
      }
    }
    if (timezone || locale || hasGeo) {
      try {
        const dbg = wc.debugger;
        if (!dbg.isAttached()) dbg.attach('1.3');
        if (timezone) {
          jobs.push(dbg.sendCommand('Emulation.setTimezoneOverride', { timezoneId: timezone }).catch(() => {}));
        }
        if (locale) {
          jobs.push(dbg.sendCommand('Emulation.setLocaleOverride', { locale }).catch(() => {}));
          const acceptLanguage = acceptLanguageFor(locale);
          if (acceptLanguage) {
            jobs.push(dbg.sendCommand('Network.enable').catch(() => {}));
            jobs.push(dbg.sendCommand('Network.setExtraHTTPHeaders', {
              headers: { 'Accept-Language': acceptLanguage },
            }).catch(() => {}));
          }
        }
        if (hasGeo) {
          jobs.push(dbg.sendCommand('Emulation.setGeolocationOverride', {
            latitude: account.geoLat,
            longitude: account.geoLon,
            accuracy: 100,
          }).catch(() => {}));
        }
      } catch {
        // debugger unavailable: fall back to system timezone/locale
      }
    }
    return Promise.allSettled(jobs);
  }

  #syncFingerprintScript(wc, account, enabled) {
    if (!this.fpWatchers.has(wc)) {
      this.fpWatchers.add(wc);
      wc.once('destroyed', () => {
        this.fpWatchers.delete(wc);
        this.fpScripts.delete(wc);
      });
    }
    const existing = this.fpScripts.get(wc);
    if (enabled) {
      if (existing) return existing instanceof Promise ? existing : Promise.resolve();
      const task = (async () => {
        await null;
        try {
          const dbg = wc.debugger;
          if (!dbg.isAttached()) dbg.attach('1.3');
          await dbg.sendCommand('Page.enable');
          const result = await dbg.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
            source: buildFingerprintScript(account.id),
          });
          if (!wc.isDestroyed()) {
            this.fpScripts.set(wc, result && result.identifier ? result.identifier : 'registered');
          }
        } catch {
          if (this.fpScripts.get(wc) === task) this.fpScripts.delete(wc);
        }
      })();
      this.fpScripts.set(wc, task);
      return task;
    }
    if (existing && typeof existing === 'string') {
      this.fpScripts.delete(wc);
      try {
        const dbg = wc.debugger;
        if (dbg.isAttached()) {
          dbg.sendCommand('Page.removeScriptToEvaluateOnNewDocument', { identifier: existing }).catch(() => {});
        }
      } catch {
        // webContents already gone
      }
    }
    return Promise.resolve();
  }

  refreshFingerprint(id) {
    const wc = this.getWebContents(id);
    if (!wc) return;
    const account = this.getAccount(id);
    if (account) this.#applyFingerprint(wc, account);
  }

  refreshAllFingerprints() {
    for (const entry of this.entries.values()) {
      const wc = this.getWebContents(entry.id);
      if (!wc) continue;
      const account = this.getAccount(entry.id);
      if (account) this.#applyFingerprint(wc, account);
    }
  }

  /* ---------------- open / focus ---------------- */

  async open(account, url, { activate = true } = {}) {
    if (this.deleting.has(account.id)) throw new Error('账号正在删除，无法打开');
    const pending = this.opening.get(account.id);
    if (pending) {
      await pending;
      if (this.deleting.has(account.id)) throw new Error('账号正在删除，无法打开');
      return this.open(account, url, { activate });
    }
    const task = (async () => {
      try {
        const result = await this.#open(account, url, { activate });
        if (this.cancelledOpens.delete(account.id)) {
          try {
            this.#closeNow(account.id);
          } catch {
            // Best effort: a failed close must not hide the cancellation.
          }
          return { ...result, cancelled: true };
        }
        return result;
      } catch (err) {
        this.cancelledOpens.delete(account.id);
        throw err;
      }
    })();
    const tracked = task.finally(() => {
      if (this.opening.get(account.id) === tracked) this.opening.delete(account.id);
    });
    this.opening.set(account.id, tracked);
    return tracked;
  }

  async #open(account, url, { activate = true } = {}) {
    const sleeping = this.sleeping.get(account.id);
    const targetUrl = (url && isMuseUrl(url) ? url : sleeping && sleeping.url) || 'https://muse.ai/';
    const existingEntry = this.entries.get(account.id);
    const maxLive = Number(this.getSettings().maxOpenWindows) || 8;
    const pendingWithoutEntry = Array.from(this.opening.keys())
      .filter((pendingId) => !this.entries.has(pendingId)).length;
    if (!existingEntry && this.entries.size + pendingWithoutEntry >= maxLive) {
      throw new Error(`最多同时打开 ${maxLive} 个账号，请先关闭一个或在设置里调高上限`);
    }

    if (this.#shouldEmbed()) {
      if (existingEntry && existingEntry.kind === 'window') {
        if (url && isMuseUrl(url)) {
          existingEntry.win.loadURL(url).catch((err) => this.logger.warn('接力打开页面失败', { id: account.id, error: err.message }));
        }
        if (activate) {
          existingEntry.win.show();
          existingEntry.win.focus();
        }
        return { reused: true, mode: 'window' };
      }
      if (existingEntry && existingEntry.kind === 'view') {
        if (url && isMuseUrl(url)) {
          existingEntry.view.webContents.loadURL(url).catch((err) => this.logger.warn('接力打开页面失败', { id: account.id, error: err.message }));
        }
        if (activate) {
          this.#showOnly(account.id);
          this.host.show();
          this.host.focus();
        }
        return { reused: true, mode: 'embedded' };
      }
      if (sleeping) this.sleeping.delete(account.id);
      await this.#createView(account, targetUrl, { activate });
      if (activate) {
        this.#showOnly(account.id);
        this.host.show();
        this.host.focus();
      }
      return { reused: false, mode: 'embedded' };
    }

    if (existingEntry && existingEntry.kind === 'view') {
      if (activate) {
        this.#showOnly(account.id);
        this.host.show();
        this.host.focus();
      }
      return { reused: true, mode: 'embedded' };
    }

    const existing = this.get(account.id);
    if (existing) {
      if (url && isMuseUrl(url)) {
        existing.loadURL(url).catch((err) => this.logger.warn('接力打开页面失败', { id: account.id, error: err.message }));
      }
      if (activate) {
        existing.show();
        existing.focus();
      }
      return { reused: true, mode: 'window' };
    }
    if (sleeping) this.sleeping.delete(account.id);
    await this.#createWindow(account, targetUrl, { activate });
    return { reused: false, mode: 'window' };
  }

  #shouldEmbed() {
    return Boolean(this.getSettings().singleWindow && this.host && !this.host.isDestroyed());
  }

  isEmbeddedMode() {
    return this.#shouldEmbed();
  }

  async #createView(account, target, { activate = true } = {}) {
    const { partition, ses } = await this.#prepareSession(account);
    const view = new WebContentsView({
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: true,
        webviewTag: false,
      },
    });
    try {
      view.setBackgroundColor(this.#themeBackground());
    } catch {
      // optional on some builds
    }

    const entry = {
      id: account.id,
      kind: 'view',
      view,
      session: ses,
      partition,
      accountName: account.name,
      lastUsed: Date.now(),
      loading: true,
      loaded: false,
      // A WebContentsView that starts hidden never lays out / hydrates:
      // the page loads but every element reports a 0x0 rect and empty
      // innerText, so background automation (composer probing, reply
      // collection) can never find anything. Load background views
      // visibly for a short hydration grace period, then let
      // #applyVisibility hide them. Extended on did-finish-load.
      hydrateUntil: activate ? 0 : Date.now() + 20000,
      hydrateTimer: null,
    };
    this.entries.set(account.id, entry);
    view.setVisible(true);
    this.host.contentView.addChildView(view);
    this.syncBounds();
    this.#scheduleHydrateHide(entry);

    this.#wireContents(account, view.webContents, this.host, entry);
    await withTimeout(
      this.#applyFingerprint(view.webContents, account).catch(() => {}),
      1500,
    );
    view.webContents.loadURL(target).catch((err) => {
      this.logger.warn('账号页面加载异常', { id: account.id, error: err.message });
    });
    this.onStatus({ type: 'opened', id: account.id, mode: 'embedded' });
  }

  async #createWindow(account, target, { activate = true } = {}) {
    const { partition, ses } = await this.#prepareSession(account);
    const win = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 900,
      minHeight: 600,
      show: false,
      backgroundColor: this.#themeBackground(),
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

    const entry = {
      id: account.id,
      kind: 'window',
      win,
      session: ses,
      partition,
      accountName: account.name,
      lastUsed: Date.now(),
      loading: true,
      loaded: false,
    };
    this.entries.set(account.id, entry);

    this.#wireContents(account, win.webContents, win, entry);
    win.once('ready-to-show', () => {
      if (!win || win.isDestroyed()) return;
      // Show even for background opens: a never-shown window's page never
      // lays out/hydrates (0x0 rects), which breaks background chat.
      // Background windows are hidden again shortly after load below.
      win.show();
    });
    if (!activate) {
      const hideAfterLoad = () => {
        const timer = setTimeout(() => {
          if (win.isDestroyed() || entry.sleeping) return;
          if (win.isFocused()) return;
          win.hide();
        }, 3000);
        timer.unref?.();
      };
      win.webContents.once('did-finish-load', hideAfterLoad);
      const fallback = setTimeout(() => {
        if (win.isDestroyed() || win.isFocused()) return;
        win.hide();
      }, 25000);
      fallback.unref?.();
      win.once('closed', () => clearTimeout(fallback));
    }
    win.on('focus', () => {
      entry.lastUsed = Date.now();
      this.onStatus({ type: 'focus', id: account.id });
    });
    win.on('closed', () => {
      if (entry.sleeping) return;
      this.entries.delete(account.id);
      this.onStatus({ type: 'closed', id: account.id, mode: 'window' });
      if (this.activeId === account.id) this.activeId = null;
      this.#notifyWorkspace();
    });

    await withTimeout(
      this.#applyFingerprint(win.webContents, account).catch(() => {}),
      1500,
    );
    win.loadURL(target).catch((err) => {
      this.logger.warn('账号窗口加载异常', { id: account.id, error: err.message });
    });
    this.onStatus({ type: 'opened', id: account.id, mode: 'window' });
  }

  #wireContents(account, wc, popupParent, entry) {
    const partition = entry.partition;
    this.#trackSession(partition, wc);
    const notify = (type, extra = {}) => this.onStatus({ type, id: account.id, ...extra });

    this.#applyWebRtcPolicy(account.proxy, wc);
    this.#applyFingerprint(wc, account);

    wc.setWindowOpenHandler(({ url: target }) => {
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
            parent: popupParent && !popupParent.isDestroyed?.() ? popupParent : undefined,
            autoHideMenuBar: true,
            title: `${account.name} — 登录`,
            backgroundColor: this.#themeBackground(),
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

    wc.on('did-create-window', (child) => {
      child.setMenuBarVisibility(false);
      this.#trackSession(partition, child.webContents);
      const current = this.getAccount(account.id) || account;
      this.#applyWebRtcPolicy(current.proxy, child.webContents);
      this.#applyFingerprint(child.webContents, current);
      child.webContents.setWindowOpenHandler(({ url: target }) => {
        if (target && /^https?:/i.test(target)) shell.openExternal(target).catch(() => {});
        return { action: 'deny' };
      });
      child.webContents.on('will-navigate', (event, target) => {
        if (!/^https?:/i.test(target)) event.preventDefault();
      });
      // Auth popups go white when their renderer dies; respawn once.
      let popupRecovered = false;
      child.webContents.on('render-process-gone', () => {
        this.logger.warn('登录弹窗页面进程崩溃', { id: account.id });
        if (popupRecovered || child.webContents.isDestroyed()) return;
        popupRecovered = true;
        setTimeout(() => {
          if (!child.webContents.isDestroyed()) child.webContents.reload();
        }, 800);
      });
    });

    const guardMainFrameNavigation = (event, target, _isInPlace, legacyIsMainFrame) => {
      const mainFrame = event && typeof event.isMainFrame === 'boolean' ? event.isMainFrame : legacyIsMainFrame;
      if (mainFrame === false) return;
      const url = typeof target === 'string' && target ? target : (event && event.url) || '';
      if (!/^https?:/i.test(url)) {
        event.preventDefault();
        return;
      }
      if (this.isAutomating(account.id) && !isMuseUrl(url)) {
        event.preventDefault();
        this.logger.warn('群聊自动化期间阻止账号页离开 muse.ai', { id: account.id, url });
      }
    };
    wc.on('will-navigate', guardMainFrameNavigation);
    wc.on('will-redirect', guardMainFrameNavigation);
    wc.on('will-attach-webview', (event) => event.preventDefault());

    wc.on('page-title-updated', (event, title) => {
      if (entry.kind === 'window') {
        // Keep the account name in the window title so multiple account windows
        // remain distinguishable in the taskbar.
        event.preventDefault();
        notify('title', { title });
      } else {
        entry.pageTitle = title;
      }
    });

    wc.on('did-start-load', () => {
      entry.loading = true;
      entry.loaded = false;
      entry.loadFailed = false;
      entry.loadSeq = (entry.loadSeq || 0) + 1;
      if (entry.kind === 'view') this.#applyVisibility();
      notify('loading', {});
    });

    wc.on('did-finish-load', () => {
      entry.lastUrl = wc.getURL();
      entry.loading = false;
      entry.loaded = true;
      entry.loadFailed = false;
      entry.retryCount = 0;
      entry.crashCount = 0;
      this.#applyFingerprint(wc, account);
      if (entry.kind === 'view') {
        // Keep a background-opened view visible briefly past load so the
        // SPA can hydrate/layout before it is hidden (see #createView).
        if (entry.hydrateUntil && Date.now() < entry.hydrateUntil) {
          entry.hydrateUntil = Date.now() + 3000;
          this.#scheduleHydrateHide(entry);
        }
        this.#applyVisibility();
      }
      notify('loaded', { url: entry.lastUrl });
    });

    wc.on('did-stop-loading', () => {
      if (!entry.loading) return;
      entry.loading = false;
      entry.loaded = true;
      if (entry.kind === 'view') this.#applyVisibility();
    });

    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      const url = String(validatedURL || '');
      this.logger.warn('页面加载失败', { id: account.id, errorCode, errorDescription, validatedURL });
      // Login redirect hops (Meta/Facebook/Instagram) fail transiently on
      // proxy resets mid-chain; the chain usually continues or succeeds on
      // retry, so never alarm the user for those.
      if (/facebook\.com|instagram\.com|auth\.meta\.com|redirect-cycle/.test(url)) return;
      // Transient proxy-node deaths frequently fail a load that succeeds
      // seconds later on a fresh node: silently reload with backoff up
      // to 3 times before surfacing an error (and marking the account
      // as load-failed on the dashboard).
      if ((entry.retryCount || 0) < 3) {
        const attempt = entry.retryCount || 0;
        entry.retryCount = attempt + 1;
        entry.loading = false;
        const seq = entry.loadSeq || 0;
        setTimeout(() => {
          if (wc.isDestroyed() || (entry.loadSeq || 0) !== seq) return;
          wc.reload();
        }, 2500 * (2 ** attempt));
        return;
      }
      entry.loading = false;
      entry.loaded = true;
      entry.loadFailed = true;
      if (entry.kind === 'view') this.#applyVisibility();
      notify('error', { errorCode, errorDescription });
    });

    // A crashed renderer leaves a permanently white view (no load
    // failure is ever fired): respawn it by reloading, capped so a
    // crash-looping page cannot reload forever. Counter resets on the
    // next successful load.
    wc.on('render-process-gone', (_event, details) => {
      const reason = (details && details.reason) || 'unknown';
      this.logger.warn('页面进程崩溃', { id: account.id, reason, exitCode: details && details.exitCode });
      entry.crashCount = (entry.crashCount || 0) + 1;
      entry.loading = false;
      if (entry.crashCount > 3) {
        entry.loadFailed = true;
        if (entry.kind === 'view') this.#applyVisibility();
        notify('error', { errorCode: reason, errorDescription: '页面进程崩溃' });
        return;
      }
      const delayMs = 1000 * entry.crashCount;
      setTimeout(() => {
        if (!wc.isDestroyed()) wc.reload();
      }, delayMs);
    });

    // A hung renderer (long task / memory pressure) fires no crash:
    // if it stays unresponsive for 10s, force a reload.
    wc.on('unresponsive', () => {
      this.logger.warn('页面无响应', { id: account.id });
      if (entry.unresponsiveTimer) clearTimeout(entry.unresponsiveTimer);
      entry.loading = true;
      if (entry.kind === 'view') this.#applyVisibility();
      notify('loading', {});
      entry.unresponsiveTimer = setTimeout(() => {
        entry.unresponsiveTimer = null;
        if (!wc.isDestroyed()) wc.reload();
      }, 10000);
      entry.unresponsiveTimer.unref?.();
    });

    wc.on('responsive', () => {
      if (!entry.unresponsiveTimer) return;
      clearTimeout(entry.unresponsiveTimer);
      entry.unresponsiveTimer = null;
      entry.loading = false;
      if (entry.kind === 'view') this.#applyVisibility();
    });

    wc.on('context-menu', (_event, params) => {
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
      items.push({ label: '刷新', click: () => wc.reload() });
      const menuWindow = popupParent && !popupParent.isDestroyed?.() ? popupParent : null;
      Menu.buildFromTemplate(items).popup({ window: menuWindow || undefined });
    });

    wc.on('focus', () => {
      entry.lastUsed = Date.now();
      if (entry.kind === 'view' && this.activeId === entry.id) {
        this.#notifyWorkspace();
      }
    });

    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const ctrl = input.control || input.meta;
      if (!ctrl) return;
      if (input.key === 'Tab') {
        event.preventDefault();
        this.cycle(input.shift ? -1 : 1);
        return;
      }
      if (/^[1-9]$/.test(input.key)) {
        const index = Number(input.key) - 1;
        const accounts = this.getAccounts();
        const target = accounts[index];
        if (target) {
          event.preventDefault();
          this.open(target).catch((err) => this.logger.warn('快捷切换账号失败', { error: err.message }));
        }
        return;
      }
      if (input.key.toLowerCase() === 'w') {
        event.preventDefault();
        this.close(entry.id);
      }
    });

    if (this.contentsHook) {
      try {
        this.contentsHook(account, wc);
      } catch (err) {
        this.logger.warn('内容钩子初始化失败', { id: account.id, error: err.message });
      }
    }
  }

  /* ---------------- workspace switching ---------------- */

  async showInWorkspace(id) {
    if (!this.host || this.host.isDestroyed()) return false;
    const account = this.getAccount(id);
    if (!account) return false;
    if (this.sleeping.has(id)) {
      await this.open(account);
      return true;
    }
    const entry = this.entries.get(id);
    if (!entry) {
      await this.open(account);
      return true;
    }
    if (entry.kind !== 'view') {
      // A standalone window from an earlier mode: focus it instead of embedding.
      this.focus(id).catch(() => {});
      return false;
    }
    this.#showOnly(id);
    this.host.show();
    this.host.focus();
    return true;
  }

  /* ---------------- extra workspace views (Toonflow workbench) ---------------- */

  /**
   * Open a non-account page (the Toonflow web workbench) inside the host
   * window's main area. Reuses the same bounds/visibility contract as account
   * views, so it feels like part of MuseDeck rather than another app window.
   */
  /** True when the extra (Toonflow) view is currently mounted in the host. */
  hasExtraView(id) {
    return this.extras.has(id);
  }

  async openExtraView({ id, url, title, partition = 'persist:musedeck-toonflow', activate = true } = {}) {
    if (!id || !url) throw new Error('缺少工作区参数');
    if (!this.host || this.host.isDestroyed()) return { mode: 'unavailable' };
    const existing = this.extras.get(id);
    if (existing) {
      existing.lastUsed = Date.now();
      // A previously failed load must be retried, otherwise the reused view
      // stays hidden behind its error state forever.
      if (existing.error) {
        const wc = existing.view && existing.view.webContents;
        if (wc && !wc.isDestroyed()) {
          existing.error = '';
          existing.loading = true;
          existing.loaded = false;
          wc.loadURL(url).catch((err) => {
            existing.loading = false;
            existing.error = err && err.message ? err.message : String(err);
            this.#applyVisibility();
            this.#notifyWorkspace();
          });
        }
      }
      if (activate) this.#showExtra(id);
      else if (this.activeId === id) {
        this.#applyVisibility();
        this.#notifyWorkspace();
      }
      return { reused: true, mode: 'embedded' };
    }
    const ses = session.fromPartition(partition);
    const extraAllowed = new Set(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen']);
    ses.setPermissionRequestHandler((_wc, permission, callback) => callback(extraAllowed.has(permission) || permissionAllowed(permission)));
    ses.setPermissionCheckHandler((_wc, permission) => extraAllowed.has(permission) || permissionAllowed(permission));
    const view = new WebContentsView({
      webPreferences: {
        partition,
        preload: path.join(__dirname, 'toonflow-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: true,
        webviewTag: false,
        backgroundThrottling: false,
      },
    });
    try {
      view.setBackgroundColor(EXTRA_BACKGROUND);
    } catch {
      // optional on some builds
    }
    const entry = {
      id,
      kind: 'extra',
      view,
      session: ses,
      partition,
      accountName: title || '工作区',
      lastUsed: Date.now(),
      loading: true,
      loaded: false,
      error: '',
      loadSeq: 0,
    };
    this.extras.set(id, entry);
    view.setVisible(false);
    this.host.contentView.addChildView(view);
    this.syncBounds();
    this.#wireExtra(entry, url);
    if (activate) this.#showExtra(id);
    else this.#notifyWorkspace();
    return { reused: false, mode: 'embedded' };
  }

  #wireExtra(entry, url) {
    const wc = entry.view.webContents;
    const seq = ++entry.loadSeq;
    wc.setWindowOpenHandler(({ url: target }) => {
      if (target && /^https?:/i.test(target)) shell.openExternal(target).catch(() => {});
      return { action: 'deny' };
    });
    wc.on('did-start-loading', () => {
      if (entry.loadSeq !== seq) return;
      entry.loading = true;
      entry.error = '';
      this.#applyVisibility();
    });
    wc.on('dom-ready', () => {
      if (entry.loadSeq !== seq) return;
      // Scope embed-only tweaks; the official Toonflow UI stays fully visible.
      wc.insertCSS(EXTRA_CSS).catch(() => {});
    });
    wc.on('did-finish-load', () => {
      if (entry.loadSeq !== seq) return;
      entry.loading = false;
      entry.loaded = true;
      entry.error = '';
      this.#applyVisibility();
      this.#notifyWorkspace();
      // Lets the Toonflow bridge re-enter the project canvas after an
      // in-place reload / renderer crash without showing the home page.
      try {
        if (typeof this.onExtraLoaded === 'function') this.onExtraLoaded(entry.id);
      } catch {
        // observer must never break view wiring
      }
    });
    // SPA route/hash updates can fire did-start-loading without a matching
    // did-finish-load; settle the loading flag when the spinner stops.
    wc.on('did-stop-loading', () => {
      if (entry.loadSeq !== seq) return;
      const wasLoading = entry.loading;
      entry.loading = false;
      if (!entry.error && !entry.loaded) entry.loaded = true;
      if (wasLoading) {
        this.#applyVisibility();
        this.#notifyWorkspace();
      }
    });
    wc.on('did-fail-load', (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      entry.loading = false;
      entry.loaded = false;
      entry.error = `页面加载失败：${errorDescription || `错误 ${errorCode}`}`;
      this.#applyVisibility();
      this.#notifyWorkspace();
    });
    wc.on('render-process-gone', (_event, details) => {
      this.logger.warn('工作区页面进程退出', { id: entry.id, reason: details && details.reason });
      entry.loaded = false;
      entry.loading = true;
      setTimeout(() => {
        if (!wc.isDestroyed()) wc.reload();
      }, 1200);
    });
    wc.on('context-menu', (_event, params) => {
      const items = [];
      if (params.isEditable) {
        items.push({ role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' });
      } else if (params.selectionText) {
        items.push({ role: 'copy', label: '复制' });
      }
      if (items.length) items.push({ type: 'separator' });
      items.push({ label: '刷新', click: () => wc.reload() });
      Menu.buildFromTemplate(items).popup({ window: this.host && !this.host.isDestroyed() ? this.host : undefined });
    });
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const ctrl = input.control || input.meta;
      if (input.key === 'F5' || (ctrl && input.key.toLowerCase() === 'r')) {
        event.preventDefault();
        wc.reload();
      }
    });
    wc.loadURL(url).catch((err) => {
      entry.loading = false;
      entry.error = err && err.message ? err.message : String(err);
      this.#applyVisibility();
      this.#notifyWorkspace();
    });
  }

  #showExtra(id, { focus = true } = {}) {
    const entry = this.extras.get(id);
    if (!entry || !this.host || this.host.isDestroyed()) return false;
    this.activeId = id;
    entry.lastUsed = Date.now();
    this.syncBounds();
    this.#applyVisibility();
    this.#updateHostTitle();
    if (focus) {
      this.host.show();
      this.host.focus();
    }
    this.#notifyWorkspace();
    return true;
  }

  /** Run a small script inside a mounted extra view (best effort). */
  async runInExtra(id, code) {
    const entry = this.extras.get(id);
    if (!entry) return undefined;
    const wc = entry.view && entry.view.webContents;
    if (!wc || wc.isDestroyed()) return undefined;
    try {
      return await wc.executeJavaScript(String(code || ''), true);
    } catch {
      return undefined;
    }
  }

  closeExtra(id) {
    const entry = this.extras.get(id);
    if (!entry) return false;
    this.#destroyExtra(entry);
    this.extras.delete(id);
    if (this.activeId === id) this.activeId = null;
    this.#applyVisibility();
    this.#updateHostTitle();
    this.#notifyWorkspace();
    return true;
  }

  #destroyExtra(entry) {
    this.#flushSessionStorage(entry.session);
    try {
      if (this.host && !this.host.isDestroyed()) this.host.contentView.removeChildView(entry.view);
    } catch {
      // already detached
    }
    try {
      entry.view.webContents.close();
    } catch {
      // already destroyed
    }
  }

  hideWorkspace() {
    if (!this.activeId && !this.#hasVisibleViews() && !this.extras.size) return false;
    this.activeId = null;
    for (const entry of this.entries.values()) {
      if (entry.kind === 'view') {
        try {
          entry.view.setVisible(false);
        } catch {
          // ignore
        }
      }
    }
    for (const entry of this.extras.values()) {
      try {
        entry.view.setVisible(false);
      } catch {
        // ignore
      }
    }
    this.#updateHostTitle();
    this.#notifyWorkspace();
    return true;
  }

  setOverlay(value) {
    this.overlay = Boolean(value);
    this.#applyVisibility();
  }

  workspaceState() {
    return {
      activeId: this.activeId,
      openIds: Array.from(this.entries.keys()),
      sleepingIds: Array.from(this.sleeping.keys()),
      sidebarWidth: this.layout.sidebarWidth,
      extras: Array.from(this.extras.values()).map((entry) => {
        let url = '';
        try {
          url = entry.view.webContents.getURL();
        } catch {
          // view is closing
        }
        return {
          id: entry.id,
          title: entry.accountName,
          loaded: Boolean(entry.loaded),
          loading: Boolean(entry.loading),
          error: entry.error || '',
          url,
        };
      }),
    };
  }

  #hasVisibleViews() {
    for (const entry of this.entries.values()) {
      if (entry.kind === 'view') return true;
    }
    return false;
  }

  #showOnly(id) {
    const entry = this.entries.get(id);
    if (!entry || entry.kind !== 'view') return;
    this.activeId = id;
    entry.lastUsed = Date.now();
    this.syncBounds();
    this.#applyVisibility();
    this.#updateHostTitle();
    this.#notifyWorkspace();
  }

  #scheduleHydrateHide(entry) {
    if (!entry || entry.kind !== 'view' || !entry.hydrateUntil) return;
    if (entry.hydrateTimer) clearTimeout(entry.hydrateTimer);
    const ms = Math.max(0, entry.hydrateUntil - Date.now()) + 60;
    entry.hydrateTimer = setTimeout(() => {
      entry.hydrateTimer = null;
      this.#applyVisibility();
    }, ms);
    entry.hydrateTimer.unref?.();
  }

  #applyVisibility() {
    for (const entry of this.entries.values()) {
      if (entry.kind !== 'view') continue;
      // Stay hidden while (re)loading so the dashboard shows its loading
      // placeholder instead of a black/empty view flash. Exception: the
      // initial hydration grace period after a background open — the
      // page must be visible at least once to lay out and hydrate, or
      // it stays a 0x0 DOM shell forever (see #createView).
      const hydrating = Boolean(entry.hydrateUntil && Date.now() < entry.hydrateUntil && !this.overlay);
      const visible = hydrating || (entry.id === this.activeId && !this.overlay && entry.loaded === true);
      try {
        entry.view.setVisible(visible);
      } catch {
        // ignore
      }
    }
    for (const entry of this.extras.values()) {
      // Extra views (Toonflow workbench) load visibly while active: the
      // page registers its MCP connection after layout, and a hidden
      // WebContentsView never hydrates.
      const visible = entry.id === this.activeId && !this.overlay && !entry.error && (entry.loaded === true || entry.loading === true);
      try {
        entry.view.setVisible(visible);
      } catch {
        // ignore
      }
    }
  }

  #updateHostTitle() {
    if (!this.host || this.host.isDestroyed()) return;
    if (this.activeId) {
      const extra = this.extras.get(this.activeId);
      if (extra) {
        this.host.setTitle(`${extra.accountName || '工作区'} — MuseDeck`);
        return;
      }
      const account = this.getAccount(this.activeId);
      this.host.setTitle(account ? `${account.name} — MuseDeck` : 'MuseDeck');
    } else {
      this.host.setTitle('MuseDeck');
    }
  }

  #notifyWorkspace() {
    if (!this.onWorkspace) return;
    try {
      this.onWorkspace(this.workspaceState());
    } catch (err) {
      this.logger.warn('广播工作区状态失败', { error: err.message });
    }
  }

  cycle(direction = 1) {
    const accounts = this.getAccounts();
    const order = accounts.filter((account) => this.entries.has(account.id) || this.sleeping.has(account.id));
    if (!order.length) return false;
    const current = order.findIndex((account) => account.id === this.activeId);
    const nextIndex = current < 0 ? 0 : (current + direction + order.length) % order.length;
    const next = order[nextIndex];
    if (!next) return false;
    this.open(next).catch((err) => this.logger.warn('切换账号失败', { error: err.message }));
    return true;
  }

  /* ---------------- listing ---------------- */

  listOpen() {
    const out = {};
    for (const [id, entry] of this.entries) {
      const account = this.getAccount(id);
      const name = account ? account.name : id;
      if (entry.kind === 'view') {
        out[id] = {
          title: name,
          url: entry.view.webContents.getURL(),
          focused: id === this.activeId,
          state: 'running',
          mode: 'embedded',
          loading: Boolean(entry.loading),
          loadFailed: Boolean(entry.loadFailed),
        };
      } else if (entry.win && !entry.win.isDestroyed()) {
        out[id] = {
          title: entry.win.getTitle() || name,
          url: entry.win.webContents.getURL(),
          focused: entry.win.isFocused(),
          state: 'running',
          mode: 'window',
          loading: Boolean(entry.loading),
          loadFailed: Boolean(entry.loadFailed),
        };
      }
    }
    for (const [id, entry] of this.sleeping) {
      const account = this.getAccount(id);
      out[id] = {
        title: account ? account.name : id,
        url: entry.url || '',
        focused: false,
        state: 'sleeping',
        mode: entry.mode || 'window',
      };
    }
    return out;
  }

  getUrl(id) {
    const entry = this.entries.get(id);
    if (entry) {
      return entry.kind === 'view' ? entry.view.webContents.getURL() : entry.win.webContents.getURL();
    }
    const sleeping = this.sleeping.get(id);
    return sleeping ? sleeping.url || '' : '';
  }

  findBySession(target) {
    for (const entry of this.entries.values()) {
      if (entry.session === target) return entry.id;
    }
    for (const [partition, id] of this.sessionToAccount) {
      if (session.fromPartition(partition) === target) return id;
    }
    return null;
  }

  /* ---------------- focus / close / sleep ---------------- */

  async focus(id) {
    if (this.sleeping.has(id)) {
      const account = this.getAccount(id);
      if (!account) return false;
      await this.open(account);
      return true;
    }
    const entry = this.entries.get(id);
    if (!entry) return false;
    if (entry.kind === 'view') {
      return this.showInWorkspace(id);
    }
    if (entry.win.isMinimized()) entry.win.restore();
    entry.win.show();
    entry.win.focus();
    entry.lastUsed = Date.now();
    return true;
  }

  close(id) {
    if (this.opening.has(id)) this.cancelledOpens.add(id);
    return this.#closeNow(id);
  }

  #closeNow(id) {
    const sleeping = this.sleeping.get(id);
    if (sleeping) {
      this.sleeping.delete(id);
      this.onStatus({ type: 'closed', id, mode: sleeping.mode || 'sleep' });
      this.#notifyWorkspace();
      return true;
    }

    const entry = this.entries.get(id);
    if (!entry) return this.opening.has(id);

    if (entry.kind === 'view') {
      this.#destroyView(entry);
      this.entries.delete(id);
      if (this.activeId === id) this.activeId = null;
      const next = this.#nextOpenViewId();
      if (next) {
        this.activeId = next;
      }
      this.syncBounds();
      this.#applyVisibility();
      this.#updateHostTitle();
      this.onStatus({ type: 'closed', id, mode: 'embedded' });
      this.#notifyWorkspace();
      return true;
    }

    entry.win.close();
    return true;
  }

  closeAll() {
    const ids = new Set([...this.entries.keys(), ...this.sleeping.keys(), ...this.opening.keys()]);
    for (const id of ids) this.close(id);
    this.activeId = null;
    this.#notifyWorkspace();
  }

  sleep(id, { silent = false } = {}) {
    const entry = this.entries.get(id);
    const sleeping = this.sleeping.get(id);
    if (sleeping) return false;
    if (!entry) return false;

    const wc = this.getWebContents(id);
    if (!wc || wc.isDestroyed()) return false;
    const url = wc.getURL();

    if (entry.kind === 'view') {
      this.#destroyView(entry);
    } else {
      entry.sleeping = true;
      try {
        entry.win.destroy();
      } catch {
        // ignore
      }
    }

    this.entries.delete(id);
    this.sleeping.set(id, { url, since: Date.now(), mode: entry.kind === 'view' ? 'embedded' : 'window' });
    if (this.activeId === id) {
      this.activeId = this.#nextOpenViewId();
      this.syncBounds();
      this.#applyVisibility();
    }
    this.#updateHostTitle();
    if (!silent) {
      this.onStatus({ type: 'sleeping', id });
      this.#notifyWorkspace();
    }
    return true;
  }

  sleepAll({ includeActive = false } = {}) {
    let count = 0;
    for (const [id, entry] of Array.from(this.entries.entries())) {
      if (!includeActive && id === this.activeId) continue;
      if (this.isAutomating(id)) continue;
      if (entry.kind === 'window' && entry.win.isFocused()) continue;
      const wc = this.getWebContents(id);
      if (wc && !wc.isDestroyed() && wc.isCurrentlyAudible()) continue;
      if (this.sleep(id, { silent: true })) count += 1;
    }
    if (count) {
      if (!this.activeId) {
        this.#applyVisibility();
        this.#updateHostTitle();
      }
      this.onStatus({ type: 'sleeping', id: null, count });
      this.#notifyWorkspace();
    }
    return count;
  }

  sweep() {
    const minutes = Number(this.getSettings().sleepAfterMinutes);
    if (!Number.isFinite(minutes) || minutes <= 0) return 0;
    const ttl = Math.max(60 * 1000, minutes * 60 * 1000);
    const now = Date.now();
    let count = 0;
    for (const [id, entry] of Array.from(this.entries.entries())) {
      if (id === this.activeId && entry.kind === 'view') continue;
      if (this.isAutomating(id)) continue;
      if (entry.kind === 'window' && entry.win.isFocused()) continue;
      if (entry.kind === 'view' && !this.activeId) {
        // Hidden dashboard views still count as background work.
      }
      const wc = this.getWebContents(id);
      if (!wc || wc.isDestroyed()) continue;
      if (wc.isCurrentlyAudible()) continue;
      if (now - entry.lastUsed < ttl) continue;
      if (this.sleep(id, { silent: true })) count += 1;
    }
    if (count) {
      if (!this.activeId) {
        this.#applyVisibility();
        this.#updateHostTitle();
      }
      this.onStatus({ type: 'sleeping', id: null, count });
      this.#notifyWorkspace();
    }
    return count;
  }

  #nextOpenViewId() {
    for (const [id, entry] of this.entries) {
      if (entry.kind === 'view') return id;
    }
    return null;
  }

  #flushSessionStorage(ses) {
    if (!ses) return;
    try {
      if (typeof ses.flushStorageData === 'function') {
        const result = ses.flushStorageData();
        if (result && typeof result.catch === 'function') result.catch(() => {});
      }
    } catch {
      // older Electron builds may not expose this
    }
    try {
      if (ses.cookies && typeof ses.cookies.flush === 'function') {
        const result = ses.cookies.flush();
        if (result && typeof result.catch === 'function') result.catch(() => {});
      }
    } catch {
      // best effort
    }
  }

  #destroyView(entry) {
    if (entry.hydrateTimer) {
      clearTimeout(entry.hydrateTimer);
      entry.hydrateTimer = null;
    }
    if (entry.unresponsiveTimer) {
      clearTimeout(entry.unresponsiveTimer);
      entry.unresponsiveTimer = null;
    }
    this.#flushSessionStorage(entry.session);
    try {
      if (this.host && !this.host.isDestroyed()) this.host.contentView.removeChildView(entry.view);
    } catch {
      // already detached
    }
    try {
      entry.view.webContents.close();
    } catch {
      // already destroyed
    }
  }

  destroyViews() {
    for (const entry of Array.from(this.entries.values())) {
      if (entry.kind !== 'view') continue;
      this.#destroyView(entry);
      this.entries.delete(entry.id);
    }
    for (const entry of Array.from(this.extras.values())) {
      this.#destroyExtra(entry);
    }
    this.extras.clear();
    this.activeId = null;
  }

  destroyAll() {
    for (const id of this.opening.keys()) this.cancelledOpens.add(id);
    for (const entry of Array.from(this.entries.values())) {
      if (entry.kind === 'view') {
        this.#destroyView(entry);
      } else if (entry.win && !entry.win.isDestroyed()) {
        this.#flushSessionStorage(entry.session);
        entry.win.destroy();
      }
    }
    for (const entry of Array.from(this.extras.values())) {
      this.#destroyExtra(entry);
    }
    this.entries.clear();
    this.extras.clear();
    this.sleeping.clear();
    this.activeId = null;
    this.#notifyWorkspace();
  }

  /* ---------------- proxy / data ---------------- */

  // Background automation (chat turns) needs the account page to have
  // actually laid out / hydrated. A page that loaded while its view was
  // hidden from the start reports 0x0 rects and empty innerText forever,
  // and a fresh document reload while hidden lands in the same state.
  // Probe for real rendering; if the page is not rendered yet, bring the
  // view to the front as the active workspace view (merely setting it
  // visible is not enough: another account's view covering it keeps it
  // unrendered) and reload once while frontmost if needed. Rescues are
  // serialized so parallel group turns cannot occlude each other; once
  // rendered, a view stays usable after being hidden again. Returns a
  // token for restoreAfterAutomation(), or null when already rendered.
  async ensureRendered(id) {
    const entry = this.entries.get(id);
    if (!entry) return null;
    const wc = this.getWebContents(id);
    if (!wc || wc.isDestroyed()) return null;
    // The account may have been opened by prepareAccount after
    // beginAutomation() ran, when there was no webContents yet; apply the
    // automation-time throttling override now that the page exists.
    if (this.isAutomating(id)) this.#setBackgroundThrottling(id, false);
    const probeScript = `(() => {
      const composer = document.querySelector('textarea, [contenteditable="true"], [role="textbox"]');
      let rectOk = false;
      if (composer) {
        const r = composer.getBoundingClientRect();
        rectOk = r.width >= 24 && r.height >= 12;
      }
      const bodyLen = ((document.body && document.body.innerText) || '').trim().length;
      return { rectOk, bodyLen, visibilityState: document.visibilityState };
    })()`;
    const probe = async (timeoutMs) => {
      try {
        return await withTimeout(wc.executeJavaScript(probeScript, true), timeoutMs);
      } catch {
        return null;
      }
    };
    const isRendered = (result) => Boolean(result && (result.rectOk || result.bodyLen > 20));
    if (isRendered(await probe(4000))) return null;

    const rescue = async () => {
      if (isRendered(await probe(4000))) return null;
      let token = null;
      if (entry.kind === 'view') {
        if (this.rescueTokens.size === 0) this.preRescueActiveId = this.activeId;
        token = { id, kind: 'view' };
        this.rescueTokens.add(token);
        entry.hydrateUntil = Date.now() + 60000;
        this.#scheduleHydrateHide(entry);
        // Bring this view to the front as the active workspace view;
        // merely setting it visible leaves it occluded under the active
        // account's view, and occluded views never lay out.
        try { this.#showOnly(id); } catch { /* ignore */ }
        try { wc.focus(); } catch { /* ignore */ }
      } else if (entry.kind === 'window' && entry.win && !entry.win.isDestroyed() && !entry.win.isVisible()) {
        token = { id, kind: 'window' };
        entry.win.show();
      }

      const deadline = Date.now() + 10000;
      let result = await probe(4000);
      while (!isRendered(result) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 700));
        result = await probe(4000);
      }
      if (isRendered(result)) return token;

      // Still a 0x0 shell: reload once while frontmost so the SPA can
      // hydrate from scratch, then wait again.
      try {
        const url = wc.getURL() || 'https://muse.ai/';
        await withTimeout(wc.loadURL(url).catch(() => {}), 30000);
      } catch { /* ignore */ }
      const reloadDeadline = Date.now() + 12000;
      result = await probe(4000);
      while (!isRendered(result) && Date.now() < reloadDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 700));
        result = await probe(4000);
      }
      return token;
    };

    const task = this.renderQueue.catch(() => {}).then(rescue);
    this.renderQueue = task.catch(() => {});
    return task;
  }

  restoreAfterAutomation(token) {
    if (!token || !token.id) return;
    this.rescueTokens.delete(token);
    const entry = this.entries.get(token.id);
    if (!entry) return;
    if (token.kind === 'view') {
      entry.hydrateUntil = 0;
      if (entry.hydrateTimer) {
        clearTimeout(entry.hydrateTimer);
        entry.hydrateTimer = null;
      }
      // Only the last finishing rescue restores the pre-rescue active
      // view (or dashboard); while other rescues/turns are still active,
      // leave the frontmost view alone.
      if (this.rescueTokens.size === 0 && this.activeId === token.id) {
        const prevId = this.preRescueActiveId;
        const prevEntry = prevId && prevId !== token.id
          ? (this.entries.get(prevId) || this.extras.get(prevId))
          : null;
        this.preRescueActiveId = null;
        if (prevEntry && prevEntry.kind === 'view') {
          this.#showOnly(prevId);
        } else if (prevEntry && prevEntry.kind === 'extra') {
          this.activeId = prevId;
          prevEntry.lastUsed = Date.now();
          this.syncBounds();
          this.#applyVisibility();
          this.#updateHostTitle();
          this.#notifyWorkspace();
        } else {
          this.activeId = null;
          this.#applyVisibility();
          this.#updateHostTitle();
          this.#notifyWorkspace();
        }
      } else {
        this.#applyVisibility();
      }
    } else if (token.kind === 'window' && entry.win && !entry.win.isDestroyed()) {
      if (!entry.win.isFocused()) entry.win.hide();
    }
  }

  async applyProxy(id, proxy) {
    // An account opened concurrently with a proxy edit must finish preparing
    // its session first; otherwise the old snapshot can overwrite the new
    // proxy. Deletion wins over a concurrent proxy change.
    const pending = this.opening.get(id);
    if (pending) {
      try {
        await pending;
      } catch {
        // The open failed; applying the proxy for future opens is still safe.
      }
    }
    if (this.deleting.has(id)) return;
    const ses = session.fromPartition(partitionFor(id));
    await ses.setProxy(buildProxyConfig(proxy));
    const wc = this.getWebContents(id);
    const account = this.getAccount(id);
    if (wc) {
      this.#applyWebRtcPolicy(proxy, wc);
      if (account) this.#applyFingerprint(wc, account);
    }
    try {
      await ses.closeAllConnections();
    } catch {
      // older Electron builds may not expose this
    }
  }

  updateTitle(id, name) {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.accountName = name;
    if (entry.kind === 'window' && entry.win && !entry.win.isDestroyed()) {
      entry.win.setTitle(`${name} — MuseDeck`);
    }
    if (this.activeId === id) this.#updateHostTitle();
  }

  async removeAccount(id) {
    const existing = this.deleting.get(id);
    if (existing) return existing;
    const task = this.#removeAccount(id);
    this.deleting.set(id, task);
    try {
      return await task;
    } finally {
      if (this.deleting.get(id) === task) this.deleting.delete(id);
    }
  }

  async #removeAccount(id) {
    // A delete may race with an open that is still preparing its session. Let
    // that open finish first, then tear the resulting window down; otherwise
    // the window would be created after its partition data was cleared.
    const pending = this.opening.get(id);
    if (pending) {
      try {
        await pending;
      } catch {
        // A failed open has no entry to close; the cleanup below still runs.
      }
    }

    const entry = this.entries.get(id);
    if (entry) {
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(finish, 3000);
        timer.unref?.();
        if (entry.kind === 'window' && entry.win && !entry.win.isDestroyed()) {
          entry.win.once('closed', finish);
          try {
            entry.win.destroy();
          } catch {
            finish();
          }
        } else {
          try {
            this.close(id);
          } catch {
            finish();
          }
        }
        if (!this.entries.has(id)) finish();
      });
      const lingering = this.entries.get(id);
      if (lingering && lingering.kind === 'window' && lingering.win && !lingering.win.isDestroyed()) {
        try {
          lingering.win.destroy();
        } catch {
          // Best effort; clearAccountData below still runs.
        }
      }
      if (this.entries.has(id)) {
        this.logger.warn('删除账号时窗口未完全关闭', { id });
      }
    }
    if (this.sleeping.has(id)) this.close(id);
    await this.clearAccountData(id);
  }

  async clearAccountData(id) {
    this.sleeping.delete(id);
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
  DEFAULT_SIDEBAR_WIDTH,
};
