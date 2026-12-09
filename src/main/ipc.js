'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { dialog, shell, nativeImage, clipboard } = require('electron');
const { createAccount, updateAccount, deleteAccount, reorderAccounts, touchOpened, findAccount } = require('./lib/accounts');
const { normalizeProxy, normalizeSettings, MAX_AVATAR_BYTES } = require('./lib/validation');
const { testProxy } = require('./lib/proxy');
const { exportBackup, importBackup } = require('./backup');
const { isMuseUrl } = require('./windows');
const { chooseBestAccount, isExhausted } = require('./lib/quota');
const { publicState, appInfo } = require('./view');

function timestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function registerIpc(ctx) {
  const { ipcMain, app, logger, windows } = ctx;

  function assertTrusted(event) {
    const url = (event.senderFrame && event.senderFrame.url) || '';
    if (!url.startsWith('file://') || !url.includes('/renderer/index.html')) {
      throw new Error('非法请求来源');
    }
  }

  function handle(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
      try {
        assertTrusted(event);
        const data = await fn(...args);
        return { ok: true, data };
      } catch (err) {
        logger.warn(`IPC ${channel} 失败：${err.message}`);
        return { ok: false, error: err.message || '操作失败' };
      }
    });
  }

  function persist(reason) {
    ctx.persist(reason);
  }

  function requireAccount(id) {
    if (typeof id !== 'string') throw new Error('账号参数无效');
    const account = findAccount(ctx.state, id);
    if (!account) throw new Error('账号不存在或已被删除');
    return account;
  }

  handle('state:get', () => publicState(ctx.state, windows.listOpen()));

  handle('app:info', () => appInfo({ app, paths: ctx.paths, version: app.getVersion() }));

  handle('update:status', () => (ctx.updater ? ctx.updater.snapshot() : null));

  handle('update:check', async () => {
    if (!ctx.updater) throw new Error('更新模块尚未就绪');
    return ctx.updater.check({ manual: true });
  });

  handle('update:download', async () => {
    if (!ctx.updater) throw new Error('更新模块尚未就绪');
    return ctx.updater.download();
  });

  handle('update:install', () => {
    if (!ctx.updater) throw new Error('更新模块尚未就绪');
    setTimeout(() => {
      if (ctx.updater) ctx.updater.install();
    }, 80);
    return { started: true };
  });

  handle('account:create', (payload) => {
    const account = createAccount(ctx.state, payload || {});
    persist('account-created');
    return account;
  });

  handle('account:update', async (id, payload) => {
    const existing = requireAccount(id);
    const patch = { ...(payload || {}) };
    delete patch.id;
    delete patch.createdAt;
    delete patch.hasPassword;
    if (patch.proxy) {
      const proxy = { ...patch.proxy };
      delete proxy.hasPassword;
      if (proxy.password === undefined) proxy.password = existing.proxy.password;
      patch.proxy = proxy;
    }
    const updated = updateAccount(ctx.state, id, patch);
    const proxyChanged = JSON.stringify(existing.proxy) !== JSON.stringify(updated.proxy);
    if (proxyChanged && windows.has(id)) {
      try {
        await windows.applyProxy(id, updated.proxy);
      } catch (err) {
        logger.warn('运行中的账号切换代理失败', { id, error: err.message });
      }
    }
    windows.updateTitle(id, updated.name);
    persist('account-updated');
    return updated;
  });

  handle('account:delete', async (id) => {
    const account = requireAccount(id);
    if (windows.has(id)) {
      windows.close(id);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    await windows.clearAccountData(id);
    deleteAccount(ctx.state, id);
    persist('account-deleted');
    return { id, name: account.name };
  });

  handle('account:reorder', (ids) => {
    reorderAccounts(ctx.state, ids);
    persist('account-reordered');
    return ctx.state.accounts.map((account) => account.id);
  });

  handle('account:open', (id, url) => {
    return ctx.openAccountById(id, url);
  });

  handle('account:close', (id) => {
    const closed = windows.close(id);
    persist('account-closed');
    return { closed };
  });

  handle('account:close-all', () => {
    const count = windows.size;
    windows.closeAll();
    persist('account-closed-all');
    return { count };
  });

  handle('account:open-all', async () => {
    let opened = 0;
    let failed = 0;
    const errors = [];
    const max = ctx.state.settings.maxOpenWindows;
    for (const account of ctx.state.accounts) {
      if (windows.isLive(account.id)) continue;
      if (windows.liveCount >= max) break;
      try {
        await ctx.openAccountById(account.id, '', { activate: !windows.isEmbeddedMode() });
        opened += 1;
      } catch (err) {
        failed += 1;
        errors.push(`${account.name}: ${err.message}`);
      }
    }
    return { opened, failed, errors, limit: max };
  });

  handle('account:focus', async (id) => {
    requireAccount(id);
    return { focused: await windows.focus(id) };
  });

  handle('account:url', (id) => {
    requireAccount(id);
    return { url: windows.getUrl(id) };
  });

  handle('account:open-url', (id, url) => {
    requireAccount(id);
    if (!isMuseUrl(url)) throw new Error('只能接力打开 muse.ai 页面');
    return ctx.openAccountById(id, url);
  });

  handle('workspace:state', () => windows.workspaceState());

  handle('workspace:switch', async (id) => {
    requireAccount(id);
    const switched = await windows.showInWorkspace(id);
    persist('workspace-switch');
    return { switched, ...windows.workspaceState() };
  });

  handle('workspace:back', () => {
    windows.hideWorkspace();
    persist('workspace-back');
    return windows.workspaceState();
  });

  handle('workspace:layout', (width) => {
    windows.setLayout(width);
    return windows.workspaceState();
  });

  handle('workspace:overlay', (value) => {
    windows.setOverlay(value);
    return { overlay: Boolean(value) };
  });

  handle('workspace:sleep', (id) => {
    requireAccount(id);
    const slept = windows.sleep(id);
    persist('workspace-sleep');
    return { slept };
  });

  handle('workspace:sleep-all', () => {
    const count = windows.sleepAll({ includeActive: true });
    persist('workspace-sleep-all');
    return { count };
  });

  handle('workspace:sleep-background', () => {
    const count = windows.sleepAll({ includeActive: false });
    persist('workspace-sleep-background');
    return { count };
  });

  handle('quota:refresh', async (id) => {
    requireAccount(id);
    if (!ctx.quota) throw new Error('额度模块尚未就绪');
    return ctx.quota.refresh(id, { force: true });
  });

  handle('quota:refresh-all', async () => {
    if (!ctx.quota) throw new Error('额度模块尚未就绪');
    return ctx.quota.refreshAll();
  });

  handle('quota:relay', async (id) => {
    const source = requireAccount(id);
    const target = chooseBestAccount(ctx.state.accounts, id);
    if (!target || isExhausted(target.quota)) throw new Error('没有其它账号可以接力');
    const url = windows.getUrl(id);
    await ctx.openAccountById(target.id, isMuseUrl(url) ? url : '');
    return {
      target: { id: target.id, name: target.name },
      source: { id: source.id, name: source.name },
      url: isMuseUrl(url) ? url : '',
    };
  });

  handle('group:broadcast', async (payload) => {
    if (!ctx.group) throw new Error('联合工作组尚未就绪');
    const ids = payload && Array.isArray(payload.ids) ? payload.ids : [];
    for (const id of ids) requireAccount(id);
    return ctx.group.broadcast({
      ids,
      prompt: payload && payload.prompt,
      timeoutMs: payload && payload.timeoutMs,
    });
  });

  handle('clipboard:write', (text) => {
    if (typeof text !== 'string' || !text.length) throw new Error('没有可复制的内容');
    clipboard.writeText(text.slice(0, 200000));
    return true;
  });

  handle('proxy:test', async (payload) => {
    const proxy = normalizeProxy(payload);
    return testProxy(proxy, { timeoutMs: 15000 });
  });

  handle('dialog:avatar', async () => {
    const win = ctx.dashboard();
    const options = {
      title: '选择头像',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return null;
    const image = nativeImage.createFromPath(result.filePaths[0]);
    if (image.isEmpty()) throw new Error('无法读取该图片');
    let dataUrl = image.resize({ width: 128, height: 128, quality: 'good' }).toDataURL();
    if (dataUrl.length > MAX_AVATAR_BYTES) {
      dataUrl = image.resize({ width: 96, height: 96, quality: 'good' }).toDataURL();
    }
    if (dataUrl.length > MAX_AVATAR_BYTES) throw new Error('图片过大，请换一张');
    return dataUrl;
  });

  handle('dialog:directory', async (current) => {
    const win = ctx.dashboard();
    const options = {
      title: '选择下载目录',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: typeof current === 'string' && fs.existsSync(current) ? current : app.getPath('downloads'),
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });

  handle('dialog:pick-backup', async () => {
    const win = ctx.dashboard();
    const options = {
      title: '选择 MuseDeck 备份',
      properties: ['openFile'],
      filters: [{ name: 'MuseDeck 备份', extensions: ['musedeck', 'bin'] }],
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });

  handle('backup:export', async (password) => {
    if (!ctx.state.accounts.length) throw new Error('还没有账号可以导出');
    const win = ctx.dashboard();
    const options = {
      title: '导出加密备份',
      defaultPath: path.join(app.getPath('documents'), `MuseDeck-backup-${timestamp()}.musedeck`),
      filters: [{ name: 'MuseDeck 备份', extensions: ['musedeck'] }],
    };
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    return exportBackup({
      accounts: ctx.state.accounts,
      settings: ctx.state.settings,
      password,
      filePath: result.filePath,
      appVersion: app.getVersion(),
    });
  });

  handle('backup:import', async (filePath, password) => {
    const result = await importBackup({ filePath, password });
    ctx.state.accounts.push(...result.accounts);
    persist('backup-imported');
    return {
      imported: result.accounts.length,
      skipped: result.skipped.length,
      cookiesRestored: result.cookiesRestored,
      cookiesFailed: result.cookiesFailed,
      exportedAt: result.exportedAt,
    };
  });

  handle('settings:update', (patch) => {
    const next = normalizeSettings({ ...ctx.state.settings, ...(patch || {}) });
    ctx.state.settings = next;
    ctx.applySettings();
    persist('settings-updated');
    return next;
  });

  handle('shell:open-external', async (url) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('链接无效');
    await shell.openExternal(url);
    return true;
  });

  handle('shell:open-data-dir', async () => {
    const err = await shell.openPath(ctx.paths.dataDir);
    if (err) throw new Error(err);
    return true;
  });

  handle('shell:open-logs', async () => {
    const err = await shell.openPath(ctx.paths.logDir);
    if (err) throw new Error(err);
    return true;
  });

  handle('shell:open-releases', async () => {
    const info = appInfo({ app, paths: ctx.paths, version: app.getVersion() });
    if (!info.releasesUrl) throw new Error('尚未配置发布地址');
    await shell.openExternal(info.releasesUrl);
    return true;
  });
}

module.exports = { registerIpc };
