'use strict';

const { contextBridge, ipcRenderer } = require('electron');

async function call(channel, ...args) {
  const result = await ipcRenderer.invoke(channel, ...args);
  if (!result || result.ok !== true) {
    throw new Error((result && result.error) || '操作失败');
  }
  return result.data;
}

contextBridge.exposeInMainWorld('musedeck', {
  platform: process.platform,
  getState: () => call('state:get'),
  getAppInfo: () => call('app:info'),
  getUpdateStatus: () => call('update:status'),
  checkForUpdates: () => call('update:check'),
  downloadUpdate: () => call('update:download'),
  installUpdate: () => call('update:install'),

  createAccount: (payload) => call('account:create', payload),
  updateAccount: (id, patch) => call('account:update', id, patch),
  deleteAccount: (id) => call('account:delete', id),
  reorderAccounts: (ids) => call('account:reorder', ids),

  openAccount: (id) => call('account:open', id),
  openAccountUrl: (id, url) => call('account:open-url', id, url),
  closeAccount: (id) => call('account:close', id),
  closeAll: () => call('account:close-all'),
  openAll: () => call('account:open-all'),
  focusAccount: (id) => call('account:focus', id),
  getAccountUrl: (id) => call('account:url', id),

  testProxy: (proxy) => call('proxy:test', proxy),
  pickAvatar: () => call('dialog:avatar'),
  pickDirectory: (current) => call('dialog:directory', current),
  pickBackupFile: () => call('dialog:pick-backup'),
  exportBackup: (password) => call('backup:export', password),
  importBackup: (filePath, password) => call('backup:import', filePath, password),

  updateSettings: (patch) => call('settings:update', patch),

  openExternal: (url) => call('shell:open-external', url),
  openDataDir: () => call('shell:open-data-dir'),
  openLogs: () => call('shell:open-logs'),
  openReleases: () => call('shell:open-releases'),

  onStateChanged: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('state:changed', listener);
    return () => ipcRenderer.removeListener('state:changed', listener);
  },
  onNotice: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('app:notice', listener);
    return () => ipcRenderer.removeListener('app:notice', listener);
  },
  onUpdateStatus: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('update:status', listener);
    return () => ipcRenderer.removeListener('update:status', listener);
  },
});
