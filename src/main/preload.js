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

  workspaceState: () => call('workspace:state'),
  backToDashboard: () => call('workspace:back'),
  setWorkspaceLayout: (width) => call('workspace:layout', width),
  setWorkspaceOverlay: (value) => call('workspace:overlay', value),
  sleepAccount: (id) => call('workspace:sleep', id),
  sleepBackground: () => call('workspace:sleep-background'),

  refreshQuota: (id) => call('quota:refresh', id),
  refreshAllQuotas: () => call('quota:refresh-all'),
  relayBestQuota: (id) => call('quota:relay', id),

  chatTurn: (payload) => call('chat:turn', payload),
  listAgentModels: (payload) => call('agent:models', payload),
  createAgent: (payload) => call('agent:create', payload),
  updateAgent: (id, payload) => call('agent:update', id, payload),
  deleteAgent: (id) => call('agent:delete', id),
  getChatHistory: () => call('chat-history:get'),
  applyChatHistory: (payload) => call('chat-history:apply', payload),
  createChatGroup: (payload) => call('chatgroup:create', payload),
  updateChatGroup: (payload) => call('chatgroup:update', payload),
  deleteChatGroup: (id) => call('chatgroup:delete', id),
  auditNetwork: () => call('network:audit'),
  createSkill: (payload) => call('skill:create', payload),
  updateSkill: (id, patch) => call('skill:update', id, patch),
  deleteSkill: (id) => call('skill:delete', id),
  importSkills: () => call('skill:import'),
  exportSkill: (id) => call('skill:export', id),
  listOnlineSkills: (payload) => call('skill:online-list', payload),
  searchOnlineRepos: (payload) => call('skill:online-search', payload),
  createMediaSkillPack: () => call('skill:media-pack'),
  importOnlineSkill: (downloadUrl) => call('skill:online-import', downloadUrl),
  copyText: (text) => call('clipboard:write', text),

  testProxy: (proxy) => call('proxy:test', proxy),
  pickAvatar: () => call('dialog:avatar'),
  pickDirectory: (current) => call('dialog:directory', current),
  pickBackupFile: () => call('dialog:pick-backup'),
  exportBackup: (password) => call('backup:export', password),
  importBackup: (filePath, password) => call('backup:import', filePath, password),

  updateSettings: (patch) => call('settings:update', patch),

  seriesCatalog: () => call('series:catalog'),
  seriesAdd: (payload) => call('series:add', payload),
  seriesList: () => call('series:list'),
  seriesUpdate: (payload) => call('series:update', payload),
  seriesRemove: (id) => call('series:remove', id),
  seriesTaskCard: (payload) => call('series:task-card', payload),
  seriesInboxWrite: (payload) => call('series:inbox-write', payload),
  seriesInboxTaskCard: (payload) => call('series:inbox-task-card', payload),
  seriesAttach: (payload) => call('series:attach', payload),
  seriesDetach: (payload) => call('series:detach', payload),
  seriesSetGate: (payload) => call('series:set-gate', payload),
  seriesReviewAdd: (payload) => call('series:review-add', payload),
  seriesSelectTake: (payload) => call('series:select-take', payload),
  seriesInstallRoles: (payload) => call('series:install-roles', payload),
  seriesOpenProject: (id) => call('series:open-project', id),
  seriesPickToonflow: () => call('series:pick-toonflow'),
  seriesOpenToonflow: () => call('series:open-toonflow'),

  windowMinimize: () => call('window:minimize'),
  windowToggleMaximize: () => call('window:toggle-maximize'),
  windowClose: () => call('window:close'),
  windowIsMaximized: () => call('window:is-maximized'),
  openMedia: (url) => call('media:open', url),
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
  onWorkspaceChanged: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('workspace:changed', listener);
    return () => ipcRenderer.removeListener('workspace:changed', listener);
  },
  onGroupProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('group:progress', listener);
    return () => ipcRenderer.removeListener('group:progress', listener);
  },
});
