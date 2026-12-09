'use strict';

const { autoUpdater } = require('electron-updater');

const AUTO_CHECK_DELAY_MS = 20 * 1000;
const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const PORTABLE_MESSAGE = '免安装版不支持自动更新，请到 Releases 下载新版本并覆盖 exe。';

function nowIso() {
  return new Date().toISOString();
}

/**
 * Thin wrapper around electron-updater that keeps a serializable status object
 * for the renderer and never throws into the main process.
 */
function createUpdater({ app, logger, isPortable, isSmoke, onStatus, onNotice, beforeInstall }) {
  const status = {
    phase: 'idle',
    manual: false,
    version: '',
    percent: 0,
    bytesPerSecond: 0,
    transferred: 0,
    total: 0,
    message: '',
    error: '',
    checkedAt: '',
    portable: Boolean(isPortable),
    currentVersion: app.getVersion(),
  };

  let wired = false;
  let startTimer = null;
  let intervalTimer = null;

  function snapshot() {
    return { ...status };
  }

  function emit() {
    try {
      if (onStatus) onStatus(snapshot());
    } catch (err) {
      logger.warn('广播更新状态失败', { error: err.message });
    }
  }

  function set(patch) {
    Object.assign(status, patch);
    if (patch.phase && patch.phase !== 'error') status.error = '';
    emit();
  }

  function notice(kind, message) {
    try {
      if (onNotice) onNotice(kind, message);
    } catch {
      // best-effort UI notice
    }
  }

  function describeError(err) {
    const raw = (err && (err.message || err.toString())) || '未知错误';
    return String(raw).replace(/\s+/g, ' ').slice(0, 300);
  }

  function wire() {
    if (wired) return;
    wired = true;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.logger = {
      info: (message) => logger.info(`[updater] ${message}`),
      warn: (message) => logger.warn(`[updater] ${message}`),
      error: (message) => logger.error(`[updater] ${message}`),
      debug: () => {},
    };

    autoUpdater.on('checking-for-update', () => {
      set({ phase: 'checking', message: '正在检查更新…', error: '', percent: 0 });
    });

    autoUpdater.on('update-available', (info) => {
      const version = info && info.version ? String(info.version) : '';
      set({
        phase: 'available',
        version,
        message: version ? `发现新版本 v${version}` : '发现新版本',
        checkedAt: nowIso(),
      });
      notice('info', version ? `发现新版本 v${version}，可在设置中下载。` : '发现新版本，可在设置中下载。');
    });

    autoUpdater.on('update-not-available', () => {
      set({ phase: 'none', message: '已是最新版本', checkedAt: nowIso() });
    });

    autoUpdater.on('download-progress', (progress) => {
      const percent = progress && Number.isFinite(progress.percent) ? Math.max(0, Math.min(100, progress.percent)) : 0;
      set({
        phase: 'downloading',
        percent,
        bytesPerSecond: progress && progress.bytesPerSecond ? progress.bytesPerSecond : 0,
        transferred: progress && progress.transferred ? progress.transferred : 0,
        total: progress && progress.total ? progress.total : 0,
        message: `正在下载更新… ${percent.toFixed(0)}%`,
      });
    });

    autoUpdater.on('update-downloaded', (info) => {
      const version = info && info.version ? String(info.version) : status.version;
      set({
        phase: 'downloaded',
        version,
        percent: 100,
        message: version ? `v${version} 已下载，重启后完成安装` : '更新已下载，重启后完成安装',
        checkedAt: nowIso(),
      });
      notice('success', '更新已下载，重启 MuseDeck 即可完成安装。');
    });

    autoUpdater.on('error', (err) => {
      const message = describeError(err);
      logger.warn('自动更新出错', { error: message });
      set({ phase: 'error', error: message, message: `更新失败：${message}` });
      if (status.manual) notice('error', `更新失败：${message}`);
    });
  }

  async function check({ manual = false } = {}) {
    if (!app.isPackaged) {
      set({ phase: 'disabled', manual, message: '开发模式下不检查更新。' });
      return snapshot();
    }
    if (isPortable) {
      set({ phase: 'disabled', manual, message: PORTABLE_MESSAGE });
      if (manual) notice('info', PORTABLE_MESSAGE);
      return snapshot();
    }
    if (status.phase === 'downloading') return snapshot();
    if (status.phase === 'downloaded') {
      set({ phase: 'downloaded', manual });
      return snapshot();
    }
    if (status.phase === 'checking') return snapshot();

    wire();
    status.manual = manual;
    set({ phase: 'checking', message: '正在检查更新…', error: '', percent: 0 });
    try {
      const result = await autoUpdater.checkForUpdates();
      if (!result && status.phase === 'checking') {
        set({ phase: 'none', message: '已是最新版本', checkedAt: nowIso() });
      }
    } catch (err) {
      const message = describeError(err);
      set({ phase: 'error', error: message, message: `检查更新失败：${message}`, checkedAt: nowIso() });
      if (manual) notice('error', `检查更新失败：${message}`);
      logger.warn('检查更新失败', { error: message });
    }
    return snapshot();
  }

  async function download() {
    if (status.phase !== 'available') return snapshot();
    wire();
    set({ phase: 'downloading', percent: 0, message: '正在准备下载…' });
    try {
      await autoUpdater.downloadUpdate();
    } catch (err) {
      const message = describeError(err);
      set({ phase: 'error', error: message, message: `下载更新失败：${message}` });
      notice('error', `下载更新失败：${message}`);
      logger.warn('下载更新失败', { error: message });
    }
    return snapshot();
  }

  function install() {
    if (status.phase !== 'downloaded') return false;
    try {
      if (beforeInstall) beforeInstall();
      autoUpdater.quitAndInstall(false, true);
      return true;
    } catch (err) {
      const message = describeError(err);
      set({ phase: 'error', error: message, message: `安装更新失败：${message}` });
      notice('error', `安装更新失败：${message}`);
      logger.warn('安装更新失败', { error: message });
      return false;
    }
  }

  function start() {
    if (isSmoke) return;
    if (!app.isPackaged) {
      set({ phase: 'disabled', message: '开发模式下不检查更新。' });
      return;
    }
    if (isPortable) {
      set({ phase: 'disabled', message: PORTABLE_MESSAGE });
      return;
    }
    startTimer = setTimeout(() => {
      startTimer = null;
      check({ manual: false }).catch(() => {});
    }, AUTO_CHECK_DELAY_MS);
    startTimer.unref?.();
    intervalTimer = setInterval(() => {
      check({ manual: false }).catch(() => {});
    }, AUTO_CHECK_INTERVAL_MS);
    intervalTimer.unref?.();
  }

  function stop() {
    if (startTimer) clearTimeout(startTimer);
    if (intervalTimer) clearInterval(intervalTimer);
    startTimer = null;
    intervalTimer = null;
  }

  return {
    check,
    download,
    install,
    start,
    stop,
    snapshot,
    get status() {
      return snapshot();
    },
  };
}

module.exports = { createUpdater };
