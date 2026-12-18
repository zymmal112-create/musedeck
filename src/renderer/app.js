'use strict';

const api = window.musedeck;
const NS = 'http://www.w3.org/2000/svg';
const COLORS = ['#7c6cff', '#22d3ee', '#34d399', '#f59e0b', '#fb7185', '#a78bfa', '#60a5fa', '#f472b6'];

const TIMEZONE_OPTIONS = [
  '', 'Asia/Shanghai', 'Asia/Taipei', 'Asia/Hong_Kong', 'Asia/Singapore', 'Asia/Tokyo',
  'Asia/Seoul', 'Asia/Bangkok', 'Asia/Kolkata', 'Asia/Jakarta', 'Asia/Manila', 'Asia/Dubai',
  'Europe/London', 'Europe/Berlin', 'Europe/Paris', 'Europe/Madrid', 'Europe/Rome',
  'Europe/Amsterdam', 'Europe/Warsaw', 'Europe/Stockholm', 'America/New_York',
  'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Toronto',
  'America/Mexico_City', 'America/Sao_Paulo', 'Australia/Sydney', 'Pacific/Auckland', 'UTC',
];
const LOCALE_OPTIONS = [
  '', 'zh-CN', 'zh-TW', 'zh-HK', 'en-US', 'en-GB', 'en-SG', 'en-CA', 'en-AU', 'en-NZ',
  'en-IN', 'en-PH', 'ja-JP', 'ko-KR', 'de-DE', 'fr-FR', 'es-ES', 'it-IT', 'nl-NL',
  'pt-PT', 'pt-BR', 'ru-RU', 'id-ID', 'ms-MY', 'th-TH', 'vi-VN', 'tr-TR', 'ar-AE', 'pl-PL', 'sv-SE',
];

function fillFingerprintSelects() {
  if (!els.timezone || !els.locale) return;
  els.timezone.replaceChildren(...TIMEZONE_OPTIONS.map((value) => el('option', { value }, value || '跟随系统')));
  els.locale.replaceChildren(...LOCALE_OPTIONS.map((value) => el('option', { value }, value || '跟随系统')));
}

function ensureSelectOption(select, value) {
  if (!select || !value) return;
  if (![...select.options].some((option) => option.value === value)) {
    select.append(el('option', { value }, value));
  }
}
const MAX_CHAT_MEMBERS = 12;

const state = {
  data: null,
  info: null,
  filter: 'all',
  search: '',
  editingId: null,
  edit: { avatar: '', color: COLORS[0], clearPassword: false },
  password: null,
  confirmResolver: null,
  modalStack: [],
  themeSetting: 'dark',
  savedSettingsTheme: 'dark',
  statusTimer: null,
  update: null,
  updateDismissed: '',
  workspace: null,
  quotaBusy: {},
  skillEditingId: null,
  agentEditingId: null,
  agentKindDraft: 'openai',
  skillBusy: false,
  skillQuery: '',
  skillGroupFilter: '',
  networkAudit: null,
  networkBusy: false,
  networkMatchBusy: false,
  activeConv: null,
  lastChatConv: null,
  uiPage: 'accounts',
  groupMessages: {},
  chatDrafts: {},
  detailId: null,
  picker: null,
  chat: {
    groupId: null,
    singleId: null,
    started: false,
    busy: false,
    stopped: false,
    status: '',
    messages: [],
    topic: '',
    rounds: 2,
    runId: 0,
  },
  muse: {
    accountId: '',
    busy: false,
    refs: [],
    status: '',
    statusError: false,
    result: null,
  },
  toonflow: {
    opening: false,
    section: '',
    error: '',
  },
  canvas: {
    loaded: false,
    loading: false,
    nodes: [],
    edges: [],
    viewport: { x: 0, y: 0, scale: 1 },
    running: {},
    selectedEdgeId: '',
    selectedNodeIds: [],
    drag: null,
    pan: null,
    connect: null,
    history: null,
    clipboard: null,
    contextMenu: null,
    addMenuOpen: false,
    searchOpen: false,
    spaceDown: false,
    snapToGrid: false,
    showEdges: true,
    showMinimap: true,
    minimapView: null,
    editing: null,
    saveTimer: null,
    saveSeq: 0,
    saveErrorShown: false,
    zCounter: 10,
  },
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const chatHistorySync = window.MuseDeckChatHistorySync;
const canvasLib = window.MuseDeckCanvasLib;
let persistedChatHistory = {};
let chatHistoryLoaded = false;

const els = {
  convList: $('#conv-list'),
  acctList: $('#acct-list'),
  secAcctCount: $('#sec-acct-count'),
  convPane: $('#conv-pane'),
  listFootStats: $('#list-foot-stats'),
  emptyTitle: $('#empty-title'),
  emptyDesc: $('#empty-desc'),
  emptyBtn: $('#btn-empty-add'),
  filters: $('#filters'),
  search: $('#search'),
  countAll: $('#count-all'),
  countOpen: $('#count-open'),
  countClosed: $('#count-closed'),
  countSleep: $('#count-sleep'),
  chipSleep: $('#chip-sleep'),
  countProxy: $('#count-proxy'),
  statusText: $('#status-text'),
  statusData: $('#status-data'),
  statusVersion: $('#status-version'),
  openAll: $('#btn-open-all'),
  closeAll: $('#btn-close-all'),
  refreshQuota: $('#btn-refresh-quota'),

  wsLoading: $('#ws-loading'),

  updateBanner: $('#update-banner'),
  updateBannerTitle: $('#update-banner-title'),
  updateBannerDesc: $('#update-banner-desc'),
  bannerAction: $('#btn-banner-action'),
  bannerClose: $('#btn-banner-close'),
  updateSub: $('#update-sub'),
  updateChip: $('#update-chip'),
  updateStatus: $('#update-status'),
  updateProgress: $('#update-progress'),
  updateProgressBar: $('#update-progress-bar'),
  checkUpdate: $('#btn-check-update'),
  downloadUpdate: $('#btn-download-update'),
  installUpdate: $('#btn-install-update'),

  accountModal: $('#account-modal'),
  accountForm: $('#account-form'),
  accountTitle: $('#account-modal-title'),
  accountSub: $('#account-modal-sub'),
  avatarPreview: $('#avatar-preview'),
  pickAvatar: $('#btn-pick-avatar'),
  clearAvatar: $('#btn-clear-avatar'),
  swatches: $('#swatches'),
  name: $('#f-name'),
  note: $('#f-note'),
  tags: $('#f-tags'),
  accountSkill: $('#f-skill'),
  timezone: $('#f-timezone'),
  locale: $('#f-locale'),
  openAfterSave: $('#f-open-after-save'),
  proxyModes: $('#proxy-modes'),
  proxyFields: $('#proxy-fields'),
  proxySummary: $('#proxy-summary'),
  proxyNote: $('#proxy-note'),
  host: $('#f-host'),
  port: $('#f-port'),
  user: $('#f-user'),
  pass: $('#f-pass'),
  clearPass: $('#btn-clear-pass'),
  bypass: $('#f-bypass'),
  testProxyBtn: $('#btn-test-proxy'),
  proxyResult: $('#proxy-result'),
  saveAccount: $('#btn-save-account'),
  accountFootHint: $('#account-foot-hint'),

  settingsModal: $('#settings-modal'),
  settingsForm: $('#settings-form'),
  themeModes: $('#theme-modes'),
  sTray: $('#s-tray'),
  sStartup: $('#s-startup'),
  sSingle: $('#s-single'),
  sAutoRelay: $('#s-autorelay'),
  sPerAccountDownloads: $('#s-per-account-downloads'),
  sFingerprintSpoof: $('#s-fingerprint-spoof'),
  sSmartAssign: $('#s-smart-assign'),
  sRestoreOpen: $('#s-restore-open'),
  agentList: $('#agent-list'),
  agentName: $('#agent-name'),
  agentBase: $('#agent-base'),
  agentModel: $('#agent-model'),
  agentKey: $('#agent-key'),
  agentSkill: $('#agent-skill'),
  agentSave: $('#btn-agent-save'),
  agentCancel: $('#btn-agent-cancel'),
  sPoolOn: $('#s-pool-on'),
  sPoolHost: $('#s-pool-host'),
  sPoolPort: $('#s-pool-port'),
  sPoolUsername: $('#s-pool-username'),
  sPoolStates: $('#s-pool-states'),
  sPoolCities: $('#s-pool-cities'),
  sPoolPassword: $('#s-pool-password'),
  sSleep: $('#s-sleep'),
  sMax: $('#s-max'),
  sDownload: $('#s-download'),
  pickDownload: $('#btn-pick-download'),
  clearDownload: $('#btn-clear-download'),
  sleepBackgroundBtn: $('#btn-sleep-background'),
  exportBtn: $('#btn-export'),
  importBtn: $('#btn-import'),
  openData: $('#btn-open-data'),
  openLogs: $('#btn-open-logs'),
  releasesBtn: $('#btn-releases'),
  dataDirText: $('#data-dir-text'),
  aboutLine: $('#about-line'),
  saveSettings: $('#btn-save-settings'),

  passwordModal: $('#password-modal'),
  passwordForm: $('#password-form'),
  passwordTitle: $('#password-title'),
  passwordSub: $('#password-sub'),
  password: $('#p-password'),
  passwordConfirm: $('#p-confirm'),
  passwordConfirmField: $('#p-confirm-field'),
  passwordError: $('#password-error'),
  passwordHint: $('#password-hint'),
  passwordSubmit: $('#btn-password-submit'),

  relayModal: $('#relay-modal'),
  relaySub: $('#relay-sub'),
  relayUrl: $('#relay-url'),
  relayList: $('#relay-list'),

  paneSkills: $('#pane-skills'),
  paneMuse: $('#pane-muse'),
  paneCanvas: $('#pane-canvas'),
  paneToonflow: $('#pane-toonflow'),
  toonflowPaneStatus: $('#toonflow-pane-status'),
  canvasViewport: $('#canvas-viewport'),
  canvasNodes: $('#canvas-nodes'),
  canvasEdges: $('#canvas-edges'),
  canvasEdgeTools: $('#canvas-edge-tools'),
  canvasTempPath: $('#canvas-temp-path'),
  canvasEmpty: $('#canvas-empty'),
  canvasZoomLabel: $('#canvas-zoom-label'),
  canvasAddMenu: $('#canvas-add-menu'),
  canvasSelectionBar: $('#canvas-selection-bar'),
  canvasSelectionCount: $('#canvas-selection-count'),
  canvasMinimap: $('#canvas-minimap'),
  canvasSearch: $('#canvas-search'),
  canvasSearchInput: $('#canvas-search-input'),
  canvasSearchResults: $('#canvas-search-results'),
  canvasContextMenu: $('#canvas-context-menu'),
  canvasGuides: $('#canvas-guides'),
  canvasUndo: $('#btn-canvas-undo'),
  canvasRedo: $('#btn-canvas-redo'),
  canvasSnapBtn: $('#btn-canvas-snap'),
  canvasEdgesBtn: $('#btn-canvas-toggle-edges'),
  canvasMinimapBtn: $('#btn-canvas-toggle-minimap'),
  museAccount: $('#muse-account'),
  museOpenAccount: $('#btn-muse-open-account'),
  musePrompt: $('#muse-prompt'),
  museRefCount: $('#muse-ref-count'),
  musePick: $('#btn-muse-pick'),
  museRefList: $('#muse-ref-list'),
  museStatus: $('#muse-status'),
  museStop: $('#btn-muse-stop'),
  museSend: $('#btn-muse-send'),
  museResultBody: $('#muse-result-body'),
  museClearResult: $('#btn-muse-clear-result'),
  skillEditorTitle: $('#skill-editor-title'),
  skillList: $('#skill-list'),
  skillCount: $('#skill-count'),
  skillForm: $('#skill-form'),
  skillName: $('#skill-name'),
  skillGroup: $('#skill-group'),
  skillGroupFilter: $('#skill-group-filter'),
  skillContent: $('#skill-content'),
  skillSave: $('#btn-skill-save'),
  skillDelete: $('#btn-skill-delete'),
  skillExport: $('#btn-skill-export'),
  skillUpdate: $('#btn-skill-update'),
  skillFoot: $('#skill-foot'),
  skillOnlineSource: $('#skill-online-source'),
  skillOnlinePath: $('#skill-online-path'),
  skillOnlineStatus: $('#skill-online-status'),
  skillOnlineList: $('#skill-online-list'),
  skillOnlineBtn: $('#btn-skill-online-list'),
  skillOnlinePreview: $('#skill-online-preview'),
  skillSearch: $('#skill-search'),
  skillRepoSearch: $('#skill-repo-search'),
  skillRepoSearchBtn: $('#btn-skill-repo-search'),
  skillRepoResults: $('#skill-repo-results'),

  networkModal: $('#network-modal'),
  networkAuditBtn: $('#btn-network-audit'),
  networkMatchAllBtn: $('#btn-network-match-all'),
  networkStatus: $('#network-status'),
  networkSummary: $('#network-summary'),
  networkWarnings: $('#network-warnings'),
  networkList: $('#network-list'),

  paneGroup: $('#pane-group'),
  paneAccounts: $('#pane-accounts'),
  paneEmpty: $('#pane-empty'),
  acctBlocks: $('#acct-blocks'),
  acctHeadSub: $('#acct-head-sub'),
  chatRounds: $('#chat-rounds'),
  chatStart: $('#btn-chat-start'),
  chatStatus: $('#chat-status'),
  chatStop: $('#btn-chat-stop'),
  chatCopy: $('#btn-chat-copy'),
  chatClear: $('#btn-chat-clear'),
  chatMessages: $('#chat-messages'),
  chatComposer: $('#chat-composer'),
  chatInput: $('#chat-input'),
  chatComposerHint: $('#chat-composer-hint'),
  chatSend: $('#chat-send'),
  chatRoomTitle: $('#chat-room-title'),
  chatRoomSub: $('#chat-room-sub'),
  infoPanel: $('#info-panel'),
  infoClose: $('#info-close'),
  groupMore: $('#group-more'),
  memberGrid: $('#member-grid'),
  infoGroupName: $('#info-group-name'),
  infoNoticeRow: $('#info-notice-row'),
  infoNotice: $('#info-notice'),
  chatMinutes: $('#btn-chat-minutes'),
  chatGroupDelete: $('#btn-chat-group-delete'),
  chatClearInfo: $('#btn-chat-clear-info'),
  memberPickerModal: $('#member-picker-modal'),
  memberPickerTitle: $('#member-picker-title'),
  memberPickerSub: $('#member-picker-sub'),
  memberPickerNameField: $('#member-picker-name-field'),
  groupNameInput: $('#group-name-input'),
  memberPickerList: $('#member-picker-list'),
  memberPickerSave: $('#btn-member-picker-save'),

  confirmModal: $('#confirm-modal'),
  confirmTitle: $('#confirm-title'),
  confirmSub: $('#confirm-sub'),
  confirmMessage: $('#confirm-message'),
  confirmOk: $('#confirm-ok'),
  confirmCancel: $('#confirm-cancel'),

  toasts: $('#toasts'),
};

init();

async function init() {
  fillFingerprintSelects();
  bindEvents();
  applyTheme('light');
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (state.themeSetting === 'system') applyTheme('system');
  });

  try {
    const [data, info, update, workspace] = await Promise.all([
      api.getState(),
      api.getAppInfo(),
      api.getUpdateStatus().catch(() => null),
      api.workspaceState().catch(() => null),
    ]);
    state.data = data;
    state.info = info;
    state.update = update;
    state.workspace = workspace;
    state.savedSettingsTheme = data.settings.theme;
    state.themeSetting = data.settings.theme;
    applyTheme(data.settings.theme);
    applyInfo();
    try {
      const history = await api.getChatHistory();
      if (history && typeof history === 'object' && !Array.isArray(history)) {
        state.groupMessages = history;
        persistedChatHistory = chatHistorySync.snapshotHistory(history, null, []);
      }
    } catch {
      // chat history is best-effort
    } finally {
      chatHistoryLoaded = true;
    }
    render();
    renderUpdate();
    applyWorkspaceState();
    observeSidebar();
    api.onStateChanged((payload) => {
      state.data = payload;
      state.savedSettingsTheme = payload.settings.theme;
      render();
    });
    api.onNotice((notice) => {
      if (notice && notice.message) toast(notice.kind || 'info', notice.message);
    });
    api.onUpdateStatus((status) => {
      state.update = status;
      renderUpdate();
    });
    api.onWorkspaceChanged((payload) => {
      state.workspace = payload;
      applyWorkspaceState();
      syncWorkspaceOverlay();
    });
    api.onGroupProgress((payload) => handleGroupProgress(payload));
  } catch (err) {
    toast('error', `加载失败：${err.message}`);
  } finally {
    window.__MUSEDECK_READY__ = true;
  }
}

function applyInfo() {
  if (!state.info) return;
  const version = `v${state.info.version}`;
  els.statusVersion.textContent = `MuseDeck ${version}`;
  els.statusData.textContent = shortPath(state.info.dataDir);
  els.statusData.title = state.info.dataDir;
  els.dataDirText.textContent = shortPath(state.info.dataDir);
  els.dataDirText.title = state.info.dataDir;
  els.aboutLine.textContent = `MuseDeck ${version} · Electron ${state.info.electron} · Chromium ${state.info.chrome}`;
}

function shortPath(value) {
  if (!value) return '数据目录';
  const parts = String(value).split(/[\\/]/).filter(Boolean);
  if (parts.length <= 3) return value;
  return `…\\${parts.slice(-2).join('\\')}`;
}

/* ---------------- updates ---------------- */

function updateKey(status) {
  return status ? `${status.phase}:${status.version || ''}` : '';
}

function renderUpdate() {
  const status = state.update;
  const version = (state.info && state.info.version) || status?.currentVersion || '';
  const portable = Boolean(status && status.portable);
  els.updateSub.textContent = `当前版本 v${version}${portable ? ' · 免安装版' : ''}`;

  if (!status) {
    els.updateStatus.textContent = '尚未检查更新';
    els.updateStatus.className = 'update-status';
    return;
  }

  const hasNew = status.phase === 'available' || status.phase === 'downloaded';
  els.updateChip.hidden = !hasNew;
  els.updateChip.textContent = status.version ? `v${status.version}` : '有新版本';

  const percent = status.phase === 'downloaded' ? 100 : Math.max(0, Math.min(100, Number(status.percent) || 0));
  const showProgress = status.phase === 'downloading' || status.phase === 'downloaded';
  els.updateProgress.hidden = !showProgress;
  els.updateProgressBar.style.width = `${percent}%`;

  let text = status.message || '';
  if (status.phase === 'idle') text = '尚未检查更新';
  if (status.phase === 'none') text = `已是最新版本${version ? `（v${version}）` : ''}`;
  els.updateStatus.textContent = text;
  els.updateStatus.className = `update-status${status.phase === 'error' ? ' error' : hasNew ? ' highlight' : ''}`;

  els.checkUpdate.hidden = portable;
  els.checkUpdate.disabled = status.phase === 'checking' || status.phase === 'downloading';
  els.checkUpdate.textContent = status.phase === 'checking' ? '检查中…' : '检查更新';
  els.downloadUpdate.hidden = status.phase !== 'available' || portable;
  els.downloadUpdate.disabled = status.phase === 'downloading';
  els.installUpdate.hidden = status.phase !== 'downloaded';

  const showBanner = hasNew && state.updateDismissed !== updateKey(status);
  els.updateBanner.hidden = !showBanner;
  if (showBanner) {
    if (status.phase === 'downloaded') {
      els.updateBannerTitle.textContent = status.version ? `v${status.version} 已准备好` : '更新已准备好';
      els.updateBannerDesc.textContent = '重启 MuseDeck 完成安装，账号数据与登录状态都会保留。';
      els.bannerAction.textContent = '重启并安装';
    } else {
      els.updateBannerTitle.textContent = status.version ? `发现新版本 v${status.version}` : '发现新版本';
      els.updateBannerDesc.textContent = '先下载更新，完成后重启即可安装。';
      els.bannerAction.textContent = '下载更新';
    }
  }
}

async function checkUpdates() {
  try {
    const status = await api.checkForUpdates();
    if (status) {
      state.update = status;
      renderUpdate();
    }
  } catch (err) {
    toast('error', err.message);
  }
}

async function downloadUpdate() {
  try {
    const status = await api.downloadUpdate();
    if (status) {
      state.update = status;
      renderUpdate();
    }
  } catch (err) {
    toast('error', err.message);
  }
}

async function installUpdate() {
  const version = state.update && state.update.version;
  const ok = await confirmDialog({
    title: version ? `重启并安装 v${version}？` : '重启并安装更新？',
    sub: '安装完成后面板会自动重新打开',
    message: 'MuseDeck 会先关闭所有账号窗口，再启动安装程序。账号数据、Cookie 与代理配置都会保留。',
    okText: '重启并安装',
  });
  if (!ok) return;
  try {
    await api.installUpdate();
  } catch (err) {
    toast('error', err.message);
  }
}

async function runUpdateAction() {
  if (!state.update) return;
  if (state.update.phase === 'downloaded') await installUpdate();
  else await downloadUpdate();
}

/* ---------------- rendering ---------------- */

function render() {
  if (!state.data) return;
  reconcileChatHistory();
  const accounts = state.data.accounts;
  const runtime = state.data.runtime || {};
  const settings = state.data.settings;
  const runtimeEntries = Object.values(runtime);
  const sleeping = runtimeEntries.filter((entry) => entry.state === 'sleeping').length;
  const running = runtimeEntries.length - sleeping;
  const proxied = accounts.filter((account) => ['http', 'https', 'socks5'].includes(account.proxy.mode)).length;

  syncSkillSelects();
  els.countAll.textContent = accounts.length;
  els.countOpen.textContent = running;
  els.countClosed.textContent = Math.max(0, accounts.length - runtimeEntries.length);
  els.countSleep.textContent = sleeping;
  els.chipSleep.hidden = sleeping === 0;
  els.countProxy.textContent = proxied;
  els.listFootStats.textContent = `${accounts.length} 个账号`;

  $$('.chip', els.filters).forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.filter === state.filter);
  });

  renderConvList();
  ensureConvSelection();
  if (els.paneAccounts && !els.paneAccounts.hidden) renderAccountBlocks();
  if (state.uiPage === 'muse') renderMusePage();
  if (state.uiPage === 'canvas') refreshCanvasAccounts();

  els.openAll.disabled = !accounts.some((account) => !runtime[account.id] || runtime[account.id].state === 'sleeping');
  els.closeAll.disabled = runtimeEntries.length === 0;
  els.refreshQuota.disabled = !accounts.some((account) => runtime[account.id] && runtime[account.id].state !== 'sleeping');
}

function filteredAccounts() {
  const accounts = state.data.accounts;
  const query = state.search.trim().toLowerCase();
  return accounts.filter((account) => {
    const runtime = state.data.runtime[account.id];
    const isOpen = Boolean(runtime) && runtime.state !== 'sleeping';
    const isSleeping = Boolean(runtime) && runtime.state === 'sleeping';
    if (state.filter === 'open' && !isOpen) return false;
    if (state.filter === 'closed' && runtime) return false;
    if (state.filter === 'sleep' && !isSleeping) return false;
    if (state.filter === 'proxy' && !['http', 'https', 'socks5'].includes(account.proxy.mode)) return false;
    if (!query) return true;
    const haystack = `${account.name} ${account.note} ${account.tags.join(' ')}`.toLowerCase();
    return haystack.includes(query);
  });
}


function formatClock(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch {
    return '';
  }
}

function currentGroup() {
  return ((state.data && state.data.groups) || []).find((group) => group.id === state.chat.groupId) || null;
}

function groupAvaEl(group) {
  const members = (group.memberIds || [])
    .map((id) => findMemberById(id))
    .filter(Boolean)
    .slice(0, 4);
  const box = el('div', { class: 'group-ava' });
  for (const account of members) {
    const cell = el('i', {}, (account.name || '?').trim().charAt(0).toUpperCase());
    const cellColor = resolvedAvatarColor(account);
    cell.style.background = tintOfColor(cellColor);
    cell.style.color = cellColor;
    box.append(cell);
  }
  return box;
}

function currentConvKey() {
  if (state.chat.groupId) return `g:${state.chat.groupId}`;
  if (state.chat.singleId) return `s:${state.chat.singleId}`;
  return null;
}

function saveCurrentConvMessages() {
  const key = currentConvKey();
  if (!key) return;
  state.groupMessages[key] = state.chat.messages;
  if (els.chatInput) state.chatDrafts[key] = els.chatInput.value;
  persistChatHistorySoon();
}

let chatHistoryTimer = null;
let chatHistoryHold = 0;
let chatHistorySaveQueue = Promise.resolve();
function buildChatHistorySnapshot() {
  return chatHistorySync.snapshotHistory(state.groupMessages, currentConvKey(), state.chat.messages);
}
function persistChatHistoryNow() {
  if (chatHistoryHold > 0 || !chatHistoryLoaded) return Promise.resolve();
  const run = async () => {
    if (chatHistoryHold > 0) return;
    try {
      const snapshot = buildChatHistorySnapshot();
      const { upsert, remove } = chatHistorySync.diffHistory(persistedChatHistory, snapshot);
      if (!Object.keys(upsert).length && !remove.length) return;
      const result = await api.applyChatHistory({ upsert, remove });
      for (const [key, list] of Object.entries(upsert)) persistedChatHistory[key] = list;
      for (const key of remove) delete persistedChatHistory[key];
      if (result && Array.isArray(result.rejected)) {
        for (const key of result.rejected) delete persistedChatHistory[key];
      }
    } catch {
      // Keep the last known baseline so a later save retries the same delta.
    }
  };
  chatHistorySaveQueue = chatHistorySaveQueue.then(run, run);
  return chatHistorySaveQueue;
}
function persistChatHistorySoon() {
  clearTimeout(chatHistoryTimer);
  chatHistoryTimer = setTimeout(persistChatHistoryNow, 300);
}

// Drop chat histories (and any active chat) whose account/agent/group no
// longer exists. Account/agent deletions can also remove two-person groups
// automatically, so this reconciliation must not depend on which button the
// renderer happened to press.
function reconcileChatHistory() {
  if (!state.data) return;
  const validKeys = new Set();
  for (const account of state.data.accounts || []) validKeys.add(`s:${account.id}`);
  for (const agent of state.data.agents || []) validKeys.add(`s:${agent.id}`);
  for (const group of state.data.groups || []) validKeys.add(`g:${group.id}`);

  let changed = false;
  for (const key of Object.keys(state.groupMessages)) {
    if (validKeys.has(key)) continue;
    delete state.groupMessages[key];
    changed = true;
  }

  const currentGone = (state.chat.groupId && !validKeys.has(`g:${state.chat.groupId}`))
    || (state.chat.singleId && !validKeys.has(`s:${state.chat.singleId}`));
  if (currentGone) {
    state.chat.runId += 1;
    state.chat.busy = false;
    state.chat.stopped = false;
    state.chat.groupId = null;
    state.chat.singleId = null;
    state.chat.messages = [];
    state.chat.topic = '';
    state.chat.started = false;
    state.chat.status = '';
    changed = true;
  }

  if (state.lastChatConv && (
    (state.lastChatConv.kind === 'group' && !validKeys.has(`g:${state.lastChatConv.id}`))
    || (state.lastChatConv.kind === 'single' && !validKeys.has(`s:${state.lastChatConv.id}`))
  )) {
    state.lastChatConv = null;
  }
  if (changed) persistChatHistorySoon();
}

function lastConvPreview(key) {
  const msgs = currentConvKey() === key ? state.chat.messages : (state.groupMessages[key] || []);
  const last = [...msgs].reverse().find((m) => m.role === 'user' || m.role === 'member');
  if (!last) return { text: '尚未发言', time: '' };
  const who = last.role === 'user' ? '我' : (last.name || '成员');
  return { text: `${who}：${last.text || ''}`, time: formatClock(last.ts) };
}

function renderConvList() {
  if (!els.convList || !state.data) return;
  const groups = state.data.groups || [];
  const query = state.search.trim().toLowerCase();
  if (els.secAcctCount) els.secAcctCount.textContent = String(state.data.accounts.length);
  const acctRows = [];
  for (const account of filteredAccounts()) {
    const runtime = state.data.runtime[account.id];
    const isOpen = Boolean(runtime) && runtime.state !== 'sleeping';
    const selected = state.activeConv && state.activeConv.kind === 'account' && state.activeConv.id === account.id;
    const grip = el('button', { type: 'button', class: 'icon-btn grip', title: '拖动排序', draggable: 'true' }, icon('grip'));
    grip.addEventListener('dragstart', (event) => {
      draggingId = account.id;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', account.id);
      row.classList.add('dragging');
    });
    grip.addEventListener('dragend', () => {
      row.classList.remove('dragging');
      document.querySelectorAll('.conv-row.drag-over').forEach((node) => node.classList.remove('drag-over'));
    });
    const row = el('div', { class: `conv-row${selected ? ' selected' : ''}`, 'data-id': account.id },
      buildAvatar(account),
      el('div', { class: 'meta' },
        el('div', { class: 'name' }, account.name),
        el('div', { class: 'sub' }, account.note || proxyShortLabel(account.proxy)),
      ),
      el('div', { class: 'right' },
        el('span', { class: 'time' }, timeAgo(account.lastOpenedAt)),
        el('span', { class: `conv-dot${runtime && runtime.loadFailed ? ' err' : isOpen ? ' on' : ''}`, title: runtime && runtime.loadFailed ? '页面加载失败' : '' }),
      ),
      grip,
    );
    row.addEventListener('dragover', (event) => {
      if (!draggedId() || draggedId() === account.id) return;
      event.preventDefault();
      row.classList.add('drag-over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
    row.addEventListener('drop', async (event) => {
      event.preventDefault();
      row.classList.remove('drag-over');
      const source = draggedId();
      if (!source || source === account.id) return;
      await reorderAccount(source, account.id);
    });
    row.addEventListener('click', () => {
      state.detailId = account.id;
      openAccount(account);
    });
    acctRows.push(row);
  }
  els.acctList.replaceChildren(...(acctRows.length
    ? acctRows
    : [el('div', { class: 'list-empty' }, state.data.accounts.length ? '没有匹配的账号。' : '还没有账号，点右上角「+」添加账号。')]));

  const chatRows = [];
  for (const group of groups) {
    if (query && !group.name.toLowerCase().includes(query)) continue;
    const preview = lastConvPreview(`g:${group.id}`);
    const selected = state.activeConv && state.activeConv.kind === 'group' && state.activeConv.id === group.id;
    const row = el('div', { class: `conv-row${selected ? ' selected' : ''}` },
      groupAvaEl(group),
      el('div', { class: 'meta' },
        el('div', { class: 'name' }, group.name),
        el('div', { class: 'sub' }, preview.text),
      ),
      el('div', { class: 'right' }, el('span', { class: 'time' }, preview.time || '')),
    );
    row.addEventListener('click', () => selectGroupConv(group.id));
    chatRows.push(row);
  }
  for (const account of state.data.accounts) {
    if (query && !`${account.name} ${account.note || ''}`.toLowerCase().includes(query)) continue;
    const preview = lastConvPreview(`s:${account.id}`);
    const selected = state.activeConv && state.activeConv.kind === 'single' && state.activeConv.id === account.id;
    const sub = preview.text !== '尚未发言' ? preview.text : (skillNameById(account.skillId) || '未挂载技能');
    const row = el('div', { class: `conv-row${selected ? ' selected' : ''}` },
      buildAvatar(account),
      el('div', { class: 'meta' },
        el('div', { class: 'name' }, account.name),
        el('div', { class: 'sub' }, sub),
      ),
      el('div', { class: 'right' }, el('span', { class: 'time' }, preview.time || '')),
    );
    row.addEventListener('click', () => selectSingleConv(account.id));
    chatRows.push(row);
  }
  for (const agent of (state.data.agents || [])) {
    if (query && !`${agent.name} ${agentKindLabel(agent.kind)}`.toLowerCase().includes(query)) continue;
    const preview = lastConvPreview(`s:${agent.id}`);
    const selected = state.activeConv && state.activeConv.kind === 'single' && state.activeConv.id === agent.id;
    const sub = preview.text !== '尚未发言' ? preview.text : (skillNameById(agent.skillId) || agentKindLabel(agent.kind));
    const row = el('div', { class: `conv-row${selected ? ' selected' : ''}` },
      buildAvatar(agent),
      el('div', { class: 'meta' },
        el('div', { class: 'name' }, agent.name),
        el('div', { class: 'sub' }, sub),
      ),
      el('div', { class: 'right' }, el('span', { class: 'time' }, preview.time || '')),
    );
    row.addEventListener('click', () => selectSingleConv(agent.id));
    chatRows.push(row);
  }
  els.convList.replaceChildren(...(chatRows.length
    ? chatRows
    : [el('div', { class: 'list-empty' }, query ? '没有匹配的聊天。' : '还没有聊天。点右上角「+」新建群聊。')]));
}

function setUiPage(page) {
  state.uiPage = ['chats', 'skills', 'muse', 'canvas', 'toonflow'].includes(page) ? page : 'accounts';
  document.body.classList.toggle('page-accounts', state.uiPage === 'accounts');
  document.body.classList.toggle('page-chats', state.uiPage === 'chats');
  document.body.classList.toggle('page-skills', state.uiPage === 'skills');
  document.body.classList.toggle('page-muse', state.uiPage === 'muse');
  document.body.classList.toggle('page-canvas', state.uiPage === 'canvas');
  document.body.classList.toggle('page-toonflow', state.uiPage === 'toonflow');
  const plus = $('#btn-new-group');
  if (plus) plus.title = state.uiPage === 'chats' ? '新建群聊' : state.uiPage === 'skills' ? '新建技能' : '添加账号';
}

function showPane(kind) {
  const isChat = kind === 'group' || kind === 'single';
  els.paneAccounts.hidden = kind !== 'accounts';
  els.paneGroup.hidden = !isChat;
  els.paneEmpty.hidden = kind !== 'empty';
  if (els.paneSkills) els.paneSkills.hidden = kind !== 'skills';
  if (els.paneMuse) els.paneMuse.hidden = kind !== 'muse';
  if (els.paneCanvas) els.paneCanvas.hidden = kind !== 'canvas';
  if (els.paneToonflow) els.paneToonflow.hidden = kind !== 'toonflow';
  const accountsBtn = $('#nav-accounts');
  const chatBtn = $('#nav-chat');
  const skillsBtn = $('#nav-skills');
  const museBtn = $('#nav-muse');
  const canvasBtn = $('#nav-canvas');
  const toonflowBtn = $('#nav-toonflow');
  if (accountsBtn) accountsBtn.classList.toggle('active', kind === 'accounts' || kind === 'empty');
  if (chatBtn) chatBtn.classList.toggle('active', isChat);
  if (skillsBtn) skillsBtn.classList.toggle('active', kind === 'skills');
  if (museBtn) museBtn.classList.toggle('active', kind === 'muse');
  if (canvasBtn) canvasBtn.classList.toggle('active', kind === 'canvas');
  if (toonflowBtn) toonflowBtn.classList.toggle('active', kind === 'toonflow');
}

function ensureConvSelection() {
  const conv = state.activeConv;
  const groups = (state.data && state.data.groups) || [];
  if (conv && conv.kind === 'group' && groups.some((g) => g.id === conv.id)) return;
  if (conv && conv.kind === 'account' && state.data.accounts.some((a) => a.id === conv.id)) return;
  if (conv && conv.kind === 'single' && state.data.accounts.some((a) => a.id === conv.id)) return;
  if (groups.length) {
    selectGroupConv(groups[0].id);
    return;
  }
  if (state.data.accounts.length) {
    selectAccountConv(state.data.accounts[0].id);
    return;
  }
  state.activeConv = null;
  if (state.uiPage === 'muse' || state.uiPage === 'canvas' || state.uiPage === 'skills' || state.uiPage === 'toonflow') return;
  showPane('empty');
}

function selectAccountConv(id) {
  const account = state.data.accounts.find((entry) => entry.id === id);
  if (!account) return;
  if (state.workspace && state.workspace.activeId) {
    openAccount(account);
    return;
  }
  saveCurrentConvMessages();
  state.chat.groupId = null;
  state.chat.singleId = null;
  state.activeConv = { kind: 'account', id };
  state.detailId = id;
  showPane('accounts');
  setUiPage('accounts');
  renderConvList();
  renderAccountBlocks();
  const block = els.acctBlocks && els.acctBlocks.querySelector(`.acct-block[data-id="${id}"]`);
  if (block) block.scrollIntoView({ block: 'center' });
}

async function selectGroupConv(id) {
  let group = ((state.data && state.data.groups) || []).find((entry) => entry.id === id);
  if (!group) return;
  if (state.workspace && state.workspace.activeId) {
    await backToDashboard();
    group = ((state.data && state.data.groups) || []).find((entry) => entry.id === id);
    if (!group) return;
  }
  saveCurrentConvMessages();
  state.chat.runId += 1;
  state.chat.busy = false;
  state.chat.stopped = false;
  state.chat.groupId = id;
  state.chat.singleId = null;
  state.chat.topic = group.name;
  state.chat.messages = state.groupMessages[`g:${id}`] || [];
  els.chatInput.value = state.chatDrafts[`g:${id}`] || '';
  state.chat.started = state.chat.messages.length > 0;
  state.activeConv = { kind: 'group', id };
  state.lastChatConv = { kind: 'group', id };
  showPane('group');
  setUiPage('chats');
  if (els.infoPanel) els.infoPanel.classList.remove('open');
  els.infoGroupName.textContent = group.name;
  if (els.infoNoticeRow) els.infoNoticeRow.hidden = !group.notice;
  if (els.infoNotice) els.infoNotice.textContent = group.notice || '';
  els.chatRoomSub.textContent = `${group.memberIds.length} 人`;
  els.chatInput.placeholder = '输入消息，@成员指派汇报…';
  renderMemberGrid();
  renderChatMessages();
  renderChatRoom();
  renderConvList();
}

async function selectSingleConv(id) {
  let account = findMemberById(id);
  if (!account) return;
  if (state.workspace && state.workspace.activeId) {
    await backToDashboard();
    account = findMemberById(id);
    if (!account) return;
  }
  saveCurrentConvMessages();
  if (state.chat.singleId === id && state.activeConv && state.activeConv.kind === 'single') {
    showPane('single');
    setUiPage('chats');
    renderChatRoom();
    return;
  }
  state.chat.runId += 1;
  state.chat.busy = false;
  state.chat.stopped = false;
  state.chat.groupId = null;
  state.chat.singleId = id;
  state.chat.topic = account.name;
  state.chat.messages = state.groupMessages[`s:${id}`] || [];
  els.chatInput.value = state.chatDrafts[`s:${id}`] || '';
  state.chat.started = state.chat.messages.length > 0;
  state.activeConv = { kind: 'single', id };
  state.lastChatConv = { kind: 'single', id };
  showPane('single');
  setUiPage('chats');
  if (els.infoPanel) els.infoPanel.classList.remove('open');
  els.chatRoomSub.textContent = skillNameById(account.skillId)
    || (account.kind === 'agent' ? agentKindLabel(account.kind) : '未挂载技能');
  els.chatInput.placeholder = `发送给「${account.name}」…`;
  renderChatMessages();
  renderChatRoom();
  renderConvList();
}

function isolationText(account) {
  const mode = account.proxy && account.proxy.mode;
  if (mode === 'system') return '跟随系统 · 共用出口';
  if (mode === 'direct') return '直连 · 共用出口';
  const duplicated = state.data.accounts.some((other) => other.id !== account.id
    && other.proxy.host === account.proxy.host
    && other.proxy.port === account.proxy.port
    && other.proxy.username === account.proxy.username);
  return duplicated ? '共用同一代理' : '出口独立';
}

function accountBlock(account) {
  const runtime = (state.data.runtime || {})[account.id];
  const isOpen = Boolean(runtime) && runtime.state !== 'sleeping';
  const isSleeping = Boolean(runtime) && runtime.state === 'sleeping';
  const loadFailed = Boolean(runtime && runtime.loadFailed);
  const statusText = loadFailed ? '加载失败' : isSleeping ? '休眠中' : isOpen ? '运行中' : '未打开';
  const statusCls = loadFailed ? 'err' : isSleeping ? 'sleep' : isOpen ? 'open' : '';
  const proxyAddr = ['http', 'https', 'socks5'].includes(account.proxy.mode)
    ? `${account.proxy.host}:${account.proxy.port}`
    : proxyShortLabel(account.proxy);
  const metaText = [
    proxyAddr,
    isolationText(account),
    [account.timezone, account.locale].filter(Boolean).join(' · ') || '跟随系统',
    skillNameById(account.skillId) ? `技能：${skillNameById(account.skillId)}` : '未挂载技能',
    `上次打开：${timeAgo(account.lastOpenedAt)}`,
  ];
  const quota = quotaInfo(account.quota);
  const actions = el('div', { class: 'acct-block-actions' });
  const row2 = el('div', { class: 'row2' });
  if (isOpen) {
    row2.append(
      iconButton('link', '页面接力', () => openRelay(account)),
      iconButton('refresh', '刷新额度', (event) => refreshQuota(account, event.currentTarget)),
      iconButton('moon', '休眠当前', async () => {
        try {
          const result = await api.sleepAccount(account.id);
          if (result.slept) toast('success', '已释放这个账号占用的内存，再次点击即可唤醒');
        } catch (err) {
          toast('error', err.message);
        }
      }),
      iconButton('forward', '择优接力', () => relayBest(account)),
    );
  }
  row2.append(
    iconButton('edit', '编辑账号', () => openAccountModal(account)),
    iconButton('trash', '删除账号', () => removeAccount(account), 'danger'),
  );
  actions.append(row2);

  const block = el('div', { class: `acct-block${state.detailId === account.id ? ' selected' : ''}`, 'data-id': account.id },
    buildAvatar(account),
    el('div', { class: 'acct-block-main' },
      el('div', { class: 'acct-block-name' }, account.name,
        el('span', { class: `acct-status ${statusCls}` }, el('i'), statusText)),
      el('div', { class: 'acct-block-note' }, account.note || '未填写备注'),
      el('div', { class: 'acct-block-meta' },
        ...metaText.map((text) => el('span', {}, text)),
        quota && typeof quota.percent === 'number'
          ? el('span', { class: 'quota-inline' },
            el('span', { class: 'quota-bar' }, el('i', { style: `width:${Math.max(0, Math.min(100, quota.percent))}%;background:${quota.percent >= 85 ? 'var(--red)' : quota.percent >= 60 ? 'var(--amber)' : 'var(--accent)'}` })),
            el('span', {}, `已用 ${formatPercent(quota.percent)}%`))
          : (quota ? el('span', {}, quota.text) : null),
      ),
    ),
    actions,
  );
  block.addEventListener('click', (event) => {
    if (event.target.closest('button')) return;
    state.detailId = account.id;
    openAccount(account);
  });
  return block;
}

function renderAccountBlocks() {
  if (!els.acctBlocks || !state.data) return;
  const accounts = filteredAccounts();
  els.acctBlocks.replaceChildren(...(accounts.length
    ? accounts.map((account) => accountBlock(account))
    : [el('div', { class: 'list-empty' }, state.data.accounts.length ? '没有匹配的账号。' : '还没有账号，点右上角「+」添加账号。')]));
  if (els.acctHeadSub) {
    const running = Object.values(state.data.runtime || {}).filter((entry) => entry.state !== 'sleeping').length;
    els.acctHeadSub.textContent = `${state.data.accounts.length} 个账号 · ${running} 运行中`;
  }
}

function insertMention(name) {
  const input = els.chatInput;
  if (!input || !name) return;
  const separator = input.value && !/\s$/.test(input.value) ? ' ' : '';
  input.value += `${separator}@${name} `;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

function renderMemberGrid() {
  const group = currentGroup();
  if (!group || !els.memberGrid) return;
  const tiles = chatMembers()
    .map((account) => {
      const tile = el('div', { class: 'member-tile', title: `在输入框插入 @${account.name}` },
        buildAvatar(account),
        el('div', { class: 'nm' }, account.name),
        el('div', { class: 'nm2' }, skillNameById(account.skillId) || '未挂载技能'),
      );
      tile.addEventListener('click', () => {
        insertMention(account.name);
      });
      return tile;
    });
  const plus = el('div', { class: 'member-tile' },
    el('div', { class: 'plus' }, '+'),
    el('div', { class: 'nm' }, '添加成员'),
  );
  plus.addEventListener('click', () => openMemberPicker('add'));
  els.memberGrid.replaceChildren(...tiles, plus);
}

let draggingId = null;
function draggedId() {
  return draggingId;
}

function tintOfColor(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!match) return '#eeeeee';
  const value = parseInt(match[1], 16);
  const mix = (channel) => Math.round(channel + (255 - channel) * 0.78);
  return `rgb(${mix((value >> 16) & 255)},${mix((value >> 8) & 255)},${mix(value & 255)})`;
}

function resolvedAvatarColor(account) {
  const fallback = COLORS[0];
  const raw = (account && account.color) || fallback;
  if (raw !== fallback || !account) return raw;
  const seed = String(account.id || account.name || '');
  if (!seed) return raw;
  return COLORS[[...seed].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % COLORS.length];
}

function buildAvatar(account, big = false) {
  const node = el('div', { class: `avatar${big ? ' big' : ''}` });
  const color = resolvedAvatarColor(account);
  node.style.setProperty('--c', color);
  node.style.setProperty('--tint', tintOfColor(color));
  node.style.setProperty('--fg', color);
  if (account.avatar) {
    const img = new Image();
    img.src = account.avatar;
    img.alt = '';
    node.append(img);
  } else {
    node.append(el('span', {}, (account.name || '?').trim().slice(0, 1).toUpperCase()));
  }
  return node;
}

function iconButton(name, title, handler, extraClass = '') {
  const button = el('button', { type: 'button', class: `icon-btn ${extraClass}`.trim(), title, 'aria-label': title }, icon(name));
  button.addEventListener('click', handler);
  return button;
}

function proxyShortLabel(proxy) {
  if (!proxy || proxy.mode === 'system') return '跟随系统';
  if (proxy.mode === 'direct') return '直连';
  return '独立代理';
}

function proxyLabel(proxy) {
  if (!proxy || proxy.mode === 'system') return '跟随系统代理';
  if (proxy.mode === 'direct') return '直连（不走代理）';
  const label = proxy.mode === 'socks5' ? 'SOCKS5' : proxy.mode === 'https' ? 'HTTPS' : 'HTTP';
  return `${label} · ${proxy.host}:${proxy.port}`;
}

function timeAgo(iso) {
  if (!iso) return '从未打开';
  const timestamp = new Date(iso).getTime();
  if (!Number.isFinite(timestamp)) return '未知';
  const diff = Date.now() - timestamp;
  if (diff < 0) return '刚刚';
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
  return new Date(timestamp).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

/* ---------------- quota ---------------- */

function quotaIsExhausted(quota) {
  if (!quota) return false;
  if (quota.status === 'unlimited') return false;
  if (quota.status === 'exhausted') return true;
  if (/exhaust|out.?of.?credit|用完|耗尽|不足/i.test(`${quota.status} ${quota.label}`)) return true;
  return typeof quota.percent === 'number' && quota.percent >= 100;
}

function quotaIsUnlimited(quota) {
  if (!quota) return false;
  return quota.status === 'unlimited' || /unlimited|不限|无限/i.test(`${quota.status} ${quota.label}`);
}

function quotaInfo(quota) {
  if (!quota) return null;
  if (quotaIsUnlimited(quota)) return { text: '额度不限', tone: 'good', percent: null };
  if (quotaIsExhausted(quota)) return { text: '额度用尽', tone: 'bad', percent: 100 };
  if (typeof quota.percent === 'number') {
    const tone = quota.percent >= 85 ? 'bad' : quota.percent >= 60 ? 'warn' : 'good';
    return { text: `已用 ${formatPercent(quota.percent)}%`, tone, percent: quota.percent };
  }
  if (quota.label) return { text: quota.label.slice(0, 28), tone: 'neutral', percent: null };
  if (quota.status) return { text: quota.status.slice(0, 24), tone: 'neutral', percent: null };
  return null;
}

function formatPercent(value) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

async function refreshQuota(account, button) {
  if (state.quotaBusy[account.id]) return;
  state.quotaBusy[account.id] = true;
  if (button) button.classList.add('spinning');
  try {
    const quota = await api.refreshQuota(account.id);
    const info = quotaInfo(quota);
    toast('success', info ? `「${account.name}」${info.text}` : `已刷新 ${account.name} 的额度`);
  } catch (err) {
    toast('error', `「${account.name}」${err.message}`);
  } finally {
    delete state.quotaBusy[account.id];
    if (button) button.classList.remove('spinning');
  }
}

async function refreshAllQuotas() {
  const live = state.data.accounts.filter((account) => {
    const runtime = state.data.runtime[account.id];
    return runtime && runtime.state !== 'sleeping';
  });
  if (!live.length) {
    toast('info', '先打开至少一个账号再刷新额度');
    return;
  }
  els.refreshQuota.disabled = true;
  try {
    const results = await api.refreshAllQuotas();
    const ok = results.filter((item) => item.ok).length;
    const failed = results.filter((item) => !item.ok);
    if (ok) toast('success', `已刷新 ${ok} 个账号的额度`);
    if (failed.length) {
      const names = failed.map((item) => {
        const account = state.data.accounts.find((entry) => entry.id === item.id);
        return account ? account.name : item.id.slice(0, 6);
      });
      toast('info', `${failed.length} 个账号未识别到额度：${names.slice(0, 3).join('、')}${names.length > 3 ? ' 等' : ''}`);
    }
  } catch (err) {
    toast('error', err.message);
  } finally {
    els.refreshQuota.disabled = false;
  }
}

async function relayBest(account) {
  try {
    const result = await api.relayBestQuota(account.id);
    toast('success', `已从「${result.source.name}」接力到「${result.target.name}」`);
  } catch (err) {
    toast('error', err.message);
  }
}

/* ---------------- workspace ---------------- */

let sidebarObserver = null;

function observeSidebar() {
  if (sidebarObserver) return;
  const sidebar = $('.sidebar');
  if (!sidebar) return;
  const send = () => {
    const width = Math.round(sidebar.getBoundingClientRect().width);
    if (width > 0) api.setWorkspaceLayout(width).catch(() => {});
  };
  sidebarObserver = new ResizeObserver(send);
  sidebarObserver.observe(sidebar);
  send();
}

function applyWorkspaceState() {
  const active = Boolean(state.workspace && state.workspace.activeId);
  document.body.classList.toggle('workspace', active);
  const activeId = active ? state.workspace.activeId : null;
  const extras = (state.workspace && Array.isArray(state.workspace.extras)) ? state.workspace.extras : [];
  const activeExtra = activeId ? extras.find((entry) => entry && entry.id === activeId) : null;
  const runtime = (state.data && state.data.runtime && activeId) ? state.data.runtime[activeId] : null;
  const loading = activeExtra
    ? (!activeExtra.loaded && !activeExtra.error)
    : Boolean(activeId && runtime && runtime.loading && runtime.mode === 'embedded');
  document.body.classList.toggle('workspace-loading', loading);
  if (els.wsLoading) els.wsLoading.hidden = !loading;
  if (activeExtra && activeExtra.error) {
    setToonflowPaneStatus(`Toonflow 工作台加载失败：${activeExtra.error}`, true);
    if (state.uiPage !== 'toonflow') {
      state.uiPage = 'toonflow';
      setUiPage('toonflow');
    }
    showPane('toonflow');
  }
  const wsTitle = $('#ws-loading-title');
  const wsDesc = $('#ws-loading-desc');
  if (wsTitle) wsTitle.textContent = activeExtra ? '正在打开 Toonflow 工作台' : '正在加载账号页面';
  if (wsDesc) {
    wsDesc.textContent = activeExtra
      ? '正在嵌入官方 Toonflow 界面（首页 / 项目 / 白模预演 TrumanMap）…'
      : '通过该账号的代理线路连接 muse.ai，慢一点是正常的';
  }
  setUiPage(state.uiPage || 'accounts');
}

function workspaceAccount(account) {
  const runtime = state.data.runtime[account.id];
  if (!runtime) return { text: '未打开', cls: '' };
  if (runtime.state === 'sleeping') return { text: '休眠中', cls: 'sleep' };
  return { text: '运行中', cls: 'live' };
}

async function backToDashboard() {
  try {
    state.workspace = await api.backToDashboard();
    applyWorkspaceState();
  } catch (err) {
    toast('error', err.message);
  }
}

/* ---------------- skills ---------------- */

function skillNameById(id) {
  const skill = (state.data && state.data.skills || []).find((item) => item.id === id);
  return skill ? skill.name : '';
}

function fillSkillSelect(select, { value = '', accountLabel = '', noneLabel = '', placeholder = '' } = {}) {
  if (!select) return;
  const options = [];
  if (accountLabel) options.push(el('option', { value: '__account__' }, accountLabel));
  if (placeholder) options.push(el('option', { value: '' }, placeholder));
  for (const skill of (state.data && state.data.skills) || []) {
    options.push(el('option', { value: skill.id }, skill.name));
  }
  if (noneLabel) options.push(el('option', { value: 'none' }, noneLabel));
  select.replaceChildren(...options);
  const allowed = new Set(options.map((option) => option.value));
  select.value = allowed.has(value) ? value : (accountLabel ? '__account__' : '');
}

let skillSelectSignature = null;
function syncSkillSelects() {
  const skills = (state.data && state.data.skills) || [];
  const signature = skills.map((skill) => `${skill.id}:${skill.name}`).join('|');
  if (signature === skillSelectSignature) return;
  skillSelectSignature = signature;
  if (!els.accountModal.hidden) {
    fillSkillSelect(els.accountSkill, { value: els.accountSkill.value || '', placeholder: '不挂载技能' });
  }
}

async function showSkillsPage() {
  if (state.workspace && state.workspace.activeId) {
    await backToDashboard();
  }
  const skills = (state.data && state.data.skills) || [];
  if (!skills.some((skill) => skill.id === state.skillEditingId)) {
    state.skillEditingId = skills.length ? skills[0].id : null;
  }
  renderSkillList();
  fillSkillEditor(skills.find((skill) => skill.id === state.skillEditingId) || null);
  showPane('skills');
  setUiPage('skills');
}

function renderSkillList() {
  const allSkills = (state.data && state.data.skills) || [];
  els.skillCount.textContent = String(allSkills.length);
  const groups = [...new Set(allSkills.map((skill) => skill.group || '').filter(Boolean))].sort();
  if (els.skillGroupFilter) {
    if (state.skillGroupFilter && !groups.includes(state.skillGroupFilter)) state.skillGroupFilter = '';
    els.skillGroupFilter.replaceChildren(
      el('option', { value: '' }, '全部分组'),
      ...groups.map((group) => el('option', { value: group }, group)),
    );
    els.skillGroupFilter.value = state.skillGroupFilter;
  }
  const query = String(state.skillQuery || '').trim().toLowerCase();
  const skills = allSkills.filter((skill) => {
    if (state.skillGroupFilter && skill.group !== state.skillGroupFilter) return false;
    if (query && !`${skill.name} ${skill.description || ''} ${skill.group || ''}`.toLowerCase().includes(query)) return false;
    return true;
  });
  if (!skills.length) {
    els.skillList.replaceChildren(el('div', { class: 'skill-empty' },
      allSkills.length ? '没有匹配的技能。' : '还没有技能。点「新建技能」自己写一个，或在下方从 GitHub 导入。'));
    return;
  }
  const packBtn = $('#btn-skill-media-pack');
  if (packBtn) {
    const packNames = new Set(allSkills.map((skill) => skill.name));
    packBtn.hidden = ['选题侦察', '爆款拆解', '标题钩子', '脚本创作', '剪辑', '文案润色', '发布运营', '复盘迭代']
      .every((name) => packNames.has(name));
  }
  const accounts = (state.data && state.data.accounts) || [];
  const showHeads = !state.skillGroupFilter
    && new Set(skills.map((skill) => skill.group || '')).size > 1;
  const displaySkills = showHeads
    ? [...skills].sort((a, b) => String(a.group || '').localeCompare(String(b.group || ''), 'zh-CN'))
    : skills;
  const nodes = [];
  let lastGroup = null;
  for (const skill of displaySkills) {
    const groupKey = skill.group || '';
    if (showHeads && groupKey !== lastGroup) {
      nodes.push(el('div', { class: 'skill-group-head' }, groupKey || '未分组'));
      lastGroup = groupKey;
    }
    const boundCount = accounts.filter((account) => account.skillId === skill.id).length;
    const meta = [
      skill.description || '',
      boundCount ? `已绑定 ${boundCount} 个账号` : '未绑定账号',
      skill.source ? 'GitHub' : '',
      skill.contentTruncated ? '⚠ 内容过长已截断' : '',
    ].filter(Boolean).join(' · ');
    const tileColor = COLORS[[...skill.name].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % COLORS.length];
    const tile = el('div', { class: 'skill-tile' },
      el('span', { style: `color:${tileColor};background:${tintOfColor(tileColor)}` }, (skill.name || '?').trim().charAt(0).toUpperCase()));
    const button = el('button', {
      type: 'button',
      class: `skill-item${skill.id === state.skillEditingId ? ' active' : ''}`,
    },
      tile,
      el('div', { class: 'skill-item-copy' },
        el('strong', {}, skill.name),
        el('span', {}, meta),
      ),
    );
    button.addEventListener('click', () => {
      state.skillEditingId = skill.id;
      fillSkillEditor(skill);
      renderSkillList();
    });
    nodes.push(button);
  }
  els.skillList.replaceChildren(...nodes);
}

function fillSkillEditor(skill) {
  if (els.skillEditorTitle) els.skillEditorTitle.textContent = skill ? skill.name : '新建技能';
  els.skillName.value = skill ? skill.name : '';
  els.skillGroup.value = skill ? skill.group || '' : '';
  els.skillContent.value = skill ? skill.content : '';
  els.skillDelete.hidden = !skill;
  els.skillExport.hidden = !skill;
  els.skillUpdate.hidden = !(skill && skill.source);
  els.skillSave.textContent = skill ? '保存修改' : '创建技能';
  if (!skill) {
    els.skillFoot.textContent = '新建后在账号编辑里绑定给账号';
  } else {
    const bound = ((state.data && state.data.accounts) || [])
      .filter((account) => account.skillId === skill.id)
      .map((account) => account.name);
    const bindText = bound.length
      ? `已绑定 ${bound.length} 个账号：${bound.join('、')}（在账号编辑里更换）`
      : '未绑定任何账号 — 在账号编辑里选它';
    els.skillFoot.textContent = `${bindText}${skill.source ? ' · GitHub 来源' : ''}`;
  }
}

function newSkill() {
  state.skillEditingId = null;
  fillSkillEditor(null);
  renderSkillList();
  els.skillName.focus();
}

async function saveSkill(event) {
  event.preventDefault();
  if (state.skillBusy) return;
  const name = els.skillName.value.trim();
  const content = els.skillContent.value.trim();
  if (!name) {
    toast('error', '请填写技能名称');
    els.skillName.focus();
    return;
  }
  if (!content) {
    toast('error', '技能指令不能为空');
    els.skillContent.focus();
    return;
  }
  const payload = {
    name,
    group: els.skillGroup.value.trim(),
    content,
  };
  state.skillBusy = true;
  els.skillSave.disabled = true;
  try {
    let saved;
    if (state.skillEditingId) {
      saved = await api.updateSkill(state.skillEditingId, payload);
      toast('success', '技能已更新');
    } else {
      saved = await api.createSkill(payload);
      toast('success', `已创建「${saved.name}」`);
    }
    state.skillEditingId = saved.id;
    await refresh();
    renderSkillList();
    fillSkillEditor(saved);
  } catch (err) {
    toast('error', err.message);
  } finally {
    state.skillBusy = false;
    els.skillSave.disabled = false;
  }
}

async function deleteSkill() {
  const skill = (state.data.skills || []).find((item) => item.id === state.skillEditingId);
  if (!skill) return;
  const ok = await confirmDialog({
    title: `删除「${skill.name}」？`,
    sub: '使用这个技能的账号会自动解除绑定',
    message: '技能内容会被删除，正在运行的群聊不会受到影响。',
    okText: '删除技能',
    danger: true,
  });
  if (!ok) return;
  try {
    await api.deleteSkill(skill.id);
    state.skillEditingId = null;
    await refresh();
    renderSkillList();
    fillSkillEditor(null);
    toast('success', '技能已删除');
  } catch (err) {
    toast('error', err.message);
  }
}

async function importSkills() {
  try {
    const result = await api.importSkills();
    if (!result.imported && !result.skipped) return;
    await refresh();
    const first = state.data.skills[state.data.skills.length - 1];
    state.skillEditingId = first ? first.id : null;
    renderSkillList();
    fillSkillEditor(first || null);
    toast(result.imported ? 'success' : 'info', `已导入 ${result.imported} 个技能${result.skipped ? `，跳过 ${result.skipped} 个` : ''}`);
  } catch (err) {
    toast('error', err.message);
  }
}

async function loadOnlineSkills() {
  if (state.skillOnlineBusy) return;
  const source = els.skillOnlineSource.value.trim();
  const dirPath = els.skillOnlinePath.value.trim() || 'skills';
  if (!source) {
    toast('error', '请填写 GitHub 仓库（如 owner/repo）');
    els.skillOnlineSource.focus();
    return;
  }
  state.skillOnlineBusy = true;
  state.onlineSkills = [];
  els.skillOnlineBtn.disabled = true;
  els.skillOnlineStatus.textContent = '正在加载…';
  els.skillOnlineList.replaceChildren();
  try {
    const result = await api.listOnlineSkills({ source, path: dirPath });
    state.onlineSkills = Array.isArray(result.items) ? result.items : [];
    renderOnlineSkills();
    const dirCount = state.onlineSkills.filter((item) => item.type === 'dir').length;
    const fileCount = state.onlineSkills.length - dirCount;
    els.skillOnlineStatus.textContent = state.onlineSkills.length
      ? `共 ${fileCount} 个技能文件、${dirCount} 个子目录，点「导入」保存技能，或点「进入」继续浏览。`
      : '这个目录下没有技能文件或子目录，换个目录试试。';
  } catch (err) {
    els.skillOnlineStatus.textContent = err.message;
    toast('error', err.message);
  } finally {
    state.skillOnlineBusy = false;
    els.skillOnlineBtn.disabled = false;
  }
}

function renderOnlineSkills() {
  const items = state.onlineSkills || [];
  const fileItems = items.filter((item) => item.type !== 'dir');
  const importSelectedBtn = el('button', { type: 'button', class: 'btn small ghost' }, '导入选中（0）');
  const updateImportCount = () => {
    const n = els.skillOnlineList.querySelectorAll('.skill-online-check:checked').length;
    importSelectedBtn.textContent = `导入选中（${n}）`;
  };
  const selectAllBtn = el('button', { type: 'button', class: 'btn small text' }, '全选');
  selectAllBtn.addEventListener('click', () => {
    els.skillOnlineList.querySelectorAll('.skill-online-check').forEach((box) => { box.checked = true; });
    updateImportCount();
  });
  importSelectedBtn.addEventListener('click', async () => {
    const boxes = [...els.skillOnlineList.querySelectorAll('.skill-online-check:checked')];
    if (!boxes.length) {
      toast('error', '先勾选要导入的技能文件');
      return;
    }
    importSelectedBtn.disabled = true;
    selectAllBtn.disabled = true;
    let ok = 0;
    let fail = 0;
    let lastSkill = null;
    for (let i = 0; i < boxes.length; i += 1) {
      importSelectedBtn.textContent = `导入中 ${i + 1}/${boxes.length}…`;
      try {
        lastSkill = await api.importOnlineSkill(boxes[i].value);
        ok += 1;
      } catch {
        fail += 1;
      }
    }
    await refresh();
    if (lastSkill && lastSkill.id) {
      state.skillEditingId = lastSkill.id;
      const found = state.data.skills.find((entry) => entry.id === lastSkill.id);
      renderSkillList();
      fillSkillEditor(found || lastSkill);
    }
    importSelectedBtn.disabled = false;
    selectAllBtn.disabled = false;
    toast(fail ? 'info' : 'success', `已导入 ${ok} 个技能${fail ? `，失败 ${fail} 个` : ''}`);
    renderOnlineSkills();
  });
  const controls = fileItems.length
    ? el('div', { class: 'skill-online-controls' }, selectAllBtn, importSelectedBtn)
    : null;
  const rows = items.map((item) => {
    if (item.type === 'dir') {
      const enterBtn = el('button', { type: 'button', class: 'btn small ghost' }, '进入');
      enterBtn.addEventListener('click', () => {
        els.skillOnlinePath.value = item.path;
        loadOnlineSkills();
      });
      return el('div', { class: 'skill-online-row dir' },
        el('div', { class: 'skill-online-copy' },
          el('strong', {}, item.name),
          el('span', {}, item.path || ''),
        ),
        enterBtn,
      );
    }
    const previewBtn = el('button', { type: 'button', class: 'btn small text' }, '预览');
    previewBtn.addEventListener('click', async () => {
      previewBtn.disabled = true;
      try {
        const res = await api.importOnlineSkill({ downloadUrl: item.downloadUrl, preview: true });
        const sk = res && res.preview;
        if (sk) {
          const full = [sk.name, sk.description, '', sk.content].filter(Boolean).join('\n');
          els.skillOnlinePreview.hidden = false;
          els.skillOnlinePreview.textContent = full.length > 4000
            ? `${full.slice(0, 4000)}\n……（预览截断，导入后可看全文）`
            : full;
        }
      } catch (err) {
        toast('error', err.message);
      } finally {
        previewBtn.disabled = false;
      }
    });
    const importBtn = el('button', { type: 'button', class: 'btn small ghost' }, '导入');
    importBtn.addEventListener('click', async () => {
      importBtn.disabled = true;
      importBtn.textContent = '导入中…';
      try {
        const skill = await api.importOnlineSkill(item.downloadUrl);
        await refresh();
        if (skill && skill.id) {
          state.skillEditingId = skill.id;
          const found = state.data.skills.find((entry) => entry.id === skill.id);
          renderSkillList();
          fillSkillEditor(found || skill);
        }
        toast('success', skill.updated ? `已更新技能「${skill.name}」` : `已导入技能「${skill.name}」`);
      } catch (err) {
        toast('error', err.message);
        importBtn.disabled = false;
        importBtn.textContent = '导入';
      }
    });
    const checkbox = el('input', { type: 'checkbox', class: 'skill-online-check', value: item.downloadUrl });
    checkbox.addEventListener('change', updateImportCount);
    return el('div', { class: 'skill-online-row' },
      checkbox,
      el('div', { class: 'skill-online-copy' },
        el('strong', {}, item.name || item.path),
        el('span', {}, item.size ? `${(item.size / 1024).toFixed(1)} KB` : ''),
      ),
      previewBtn,
      importBtn,
    );
  });
  els.skillOnlineList.replaceChildren(...(controls ? [controls] : []), ...rows);
  updateImportCount();
}

async function searchOnlineRepos() {
  const query = els.skillRepoSearch.value.trim();
  if (!query) {
    toast('error', '请输入搜索关键词，如 短视频脚本');
    els.skillRepoSearch.focus();
    return;
  }
  els.skillRepoSearchBtn.disabled = true;
  els.skillRepoResults.replaceChildren(el('div', { class: 'skill-empty' }, '正在搜索 GitHub 仓库…'));
  try {
    const result = await api.searchOnlineRepos({ query });
    const items = (result && result.items) || [];
    if (!items.length) {
      els.skillRepoResults.replaceChildren(el('div', { class: 'skill-empty' }, '没有搜到相关仓库，换个关键词试试。'));
      return;
    }
    const rows = items.map((item) => {
      const useBtn = el('button', { type: 'button', class: 'btn small ghost' }, '使用');
      useBtn.addEventListener('click', () => {
        els.skillOnlineSource.value = item.fullName;
        if (!els.skillOnlinePath.value.trim()) els.skillOnlinePath.value = 'skills';
        loadOnlineSkills();
      });
      return el('div', { class: 'skill-online-row' },
        el('div', { class: 'skill-online-copy' },
          el('strong', {}, item.fullName),
          el('span', {}, [item.description, item.stars ? `${item.stars} stars` : ''].filter(Boolean).join(' · ')),
        ),
        useBtn,
      );
    });
    els.skillRepoResults.replaceChildren(...rows);
  } catch (err) {
    els.skillRepoResults.replaceChildren(el('div', { class: 'skill-empty' }, err.message));
    toast('error', err.message);
  } finally {
    els.skillRepoSearchBtn.disabled = false;
  }
}

async function createMediaSkillPack() {
  if (state.skillBusy) return;
  state.skillBusy = true;
  try {
    const result = await api.createMediaSkillPack();
    await refresh();
    const created = (result && result.created) || [];
    const upgraded = (result && result.upgraded) || [];
    if (created.length || upgraded.length) {
      if (created.length) {
        state.skillEditingId = created[0].id;
        state.skillGroupFilter = '自媒体';
        renderSkillList();
        fillSkillEditor(created[0]);
      }
      const parts = [];
      if (created.length) parts.push(`新建 ${created.length} 个`);
      if (upgraded.length) parts.push(`升级 ${upgraded.length} 个`);
      toast('success', `自媒体技能包已${parts.join('、')}；下轮任务会按新技能重装`);
    } else {
      toast('info', '自媒体技能包已经是最新版，没有重复创建');
    }
  } catch (err) {
    toast('error', err.message);
  } finally {
    state.skillBusy = false;
  }
}

async function updateSkillFromSource() {
  if (state.skillBusy) return;
  const skill = (state.data.skills || []).find((item) => item.id === state.skillEditingId);
  if (!skill || !skill.source) return;
  state.skillBusy = true;
  els.skillUpdate.disabled = true;
  try {
    const updated = await api.importOnlineSkill(skill.source);
    await refresh();
    const found = state.data.skills.find((entry) => entry.id === skill.id);
    if (found) fillSkillEditor(found);
    renderSkillList();
    toast('success', `已更新技能「${updated.name}」`);
  } catch (err) {
    toast('error', err.message);
  } finally {
    state.skillBusy = false;
    els.skillUpdate.disabled = false;
  }
}

async function exportSkill() {
  const skill = (state.data.skills || []).find((item) => item.id === state.skillEditingId);
  if (!skill) return;
  try {
    const result = await api.exportSkill(skill.id);
    if (result) toast('success', `已导出到 ${result.filePath}`);
  } catch (err) {
    toast('error', err.message);
  }
}

/* ---------------- network ---------------- */

function openNetworkModal() {
  renderNetwork();
  showModal(els.networkModal);
}

function duplicateProxyGroups() {
  const map = new Map();
  for (const account of (state.data && state.data.accounts) || []) {
    const proxy = account.proxy;
    if (!proxy || !['http', 'https', 'socks5'].includes(proxy.mode)) continue;
    const key = `${proxy.mode}://${String(proxy.host || '').toLowerCase()}:${proxy.port || 0}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(account);
  }
  return [...map.entries()]
    .filter(([, accounts]) => accounts.length > 1)
    .map(([proxy, accounts]) => ({ proxy, accounts }));
}

function networkMatchPatch(item) {
  if (!item || !item.id || !item.suggestion) return null;
  const account = state.data.accounts.find((entry) => entry.id === item.id);
  if (!account) return null;
  const suggestion = item.suggestion;
  const geo = item.geo || {};
  const hasGeo = Number.isFinite(geo.lat) && Number.isFinite(geo.lon);
  const differs = account.timezone !== suggestion.timezone
    || account.locale !== suggestion.locale
    || (hasGeo && (account.geoLat !== geo.lat || account.geoLon !== geo.lon));
  if (!differs) return null;
  const patch = { timezone: suggestion.timezone, locale: suggestion.locale };
  if (hasGeo) {
    patch.geoLat = geo.lat;
    patch.geoLon = geo.lon;
  }
  return patch;
}

function renderNetwork() {
  const audit = state.networkAudit;
  if (!audit) {
    els.networkStatus.textContent = '还没有检测';
    els.networkSummary.replaceChildren(el('p', { class: 'hint' }, '点击“检测出口 IP”，应用会访问 ipify 查看每个账号当前的出口地址，并查询所在地区用于时区匹配。'));
    els.networkWarnings.replaceChildren();
    els.networkList.replaceChildren();
    els.networkMatchAllBtn.hidden = true;
    return;
  }

  els.networkStatus.textContent = `检测于 ${new Date(audit.checkedAt).toLocaleString('zh-CN')}`;
  const chips = [
    ['账号', audit.total, ''],
    ['检测成功', audit.ok, 'good'],
    ['独立出口', audit.independent, audit.independent ? 'good' : ''],
    ['共享出口', audit.sharedAccounts, audit.sharedAccounts ? 'bad' : 'good'],
    ['检测失败', audit.failed, audit.failed ? 'bad' : ''],
  ];
  els.networkSummary.replaceChildren(...chips.map(([label, value, tone]) => el('div', { class: `network-chip ${tone}` },
    el('strong', {}, String(value)),
    el('span', {}, label),
  )));

  const warnings = [];
  if (audit.highRisk) {
    warnings.push(el('div', { class: 'network-warning' },
      icon('alert'),
      el('div', {}, el('strong', {}, `${audit.highRisk} 个账号高风险：不要整批在同一出口同时操作`), el('span', {}, '共用出口、机房 IP 或跟随系统是最主要的一死全死风险。先给这些账号配固定的独立住宅出口。')),
    ));
  }
  for (const group of audit.shared) {
    warnings.push(el('div', { class: 'network-warning' },
      icon('alert'),
      el('div', {}, el('strong', {}, `${group.count} 个账号共用出口 IP ${group.ip}`), el('span', {}, group.names.join('、'))),
    ));
  }
  for (const duplicate of duplicateProxyGroups()) {
    warnings.push(el('div', { class: 'network-warning' },
      icon('alert'),
      el('div', {},
        el('strong', {}, `${duplicate.accounts.length} 个账号填写了同一个代理`),
        el('span', {}, `${duplicate.proxy} · ${duplicate.accounts.map((account) => account.name).join('、')}`),
      ),
    ));
  }
  if (audit.unknown) {
    warnings.push(el('div', { class: 'network-warning muted' },
      icon('globe'),
      el('div', {}, el('strong', {}, `${audit.unknown} 个账号跟随系统代理`), el('span', {}, '无法单独检测出口，也无法在应用内与其它账号隔离。')),
    ));
  }
  if (audit.hosting) {
    warnings.push(el('div', { class: 'network-warning muted' },
      icon('alert'),
      el('div', {}, el('strong', {}, `${audit.hosting} 个账号的出口是机房 IP`), el('span', {}, '数据中心 IP 更容易被风控识别，建议换成住宅 / ISP 出口。')),
    ));
  }
  if (!warnings.length && audit.ok) {
    warnings.push(el('div', { class: 'network-ok' },
      icon('check'),
      el('span', {}, '没有发现共享出口或重复代理配置。仍然建议每个账号使用固定的独立出口。'),
    ));
  }
  els.networkWarnings.replaceChildren(...warnings);

  const sharedIps = new Set(audit.shared.map((group) => group.ip));
  const rows = audit.results.map((item) => {
    const account = state.data.accounts.find((entry) => entry.id === item.id);
    const shared = item.ok && item.ip && sharedIps.has(item.ip);
    const geo = item.geo || null;
    const geoLine = geo
      ? [geo.timezone, [geo.country, geo.city].filter(Boolean).join(' '), geo.isp].filter(Boolean).join(' · ')
      : '';
    const matchPatch = networkMatchPatch(item);
    let applyBtn = null;
    if (matchPatch) {
      applyBtn = el('button', { type: 'button', class: 'btn small ghost network-apply' }, '匹配地区设置');
      applyBtn.addEventListener('click', () => applyFingerprintSuggestion(item, applyBtn));
    }
    const risk = item.risk && item.risk.level ? item.risk : { level: 0, reasons: [] };
    const riskTag = risk.level === 2
      ? el('span', { class: 'network-tag bad' }, '高风险')
      : risk.level === 1
        ? el('span', { class: 'network-tag warn' }, '需注意')
        : (item.ok ? el('span', { class: 'network-tag good' }, '低风险') : null);
    const row = el('div', { class: `network-row${item.ok ? ' ok' : ' fail'}${shared ? ' shared' : ''}${item.unknown ? ' unknown' : ''}` },
      account ? buildAvatar(account) : el('div', { class: 'avatar' }, el('span', {}, (item.name || '?').slice(0, 1))),
      el('div', { class: 'network-row-copy' },
        el('strong', {}, item.name || (account && account.name) || '已删除账号'),
        el('span', {}, item.proxy || ''),
        geoLine ? el('span', { class: 'network-geo' }, geoLine) : null,
        risk.reasons && risk.reasons.length
          ? el('span', { class: `network-risk-reasons level${risk.level}` }, risk.reasons.join('；'))
          : null,
      ),
      el('div', { class: 'network-row-result' },
        item.ok
          ? el('strong', { class: shared ? 'bad' : 'good' }, item.ip || '未知')
          : el('span', { class: 'bad' }, item.error || '检测失败'),
        item.ok && item.latencyMs ? el('em', {}, `${item.latencyMs} ms`) : null,
        applyBtn,
      ),
      riskTag,
      geo && geo.hosting ? el('span', { class: 'network-tag bad' }, '机房IP') : null,
    );
    return row;
  });
  els.networkList.replaceChildren(...rows);
  const mismatchCount = audit.results.filter((item) => networkMatchPatch(item)).length;
  els.networkMatchAllBtn.hidden = mismatchCount === 0;
  els.networkMatchAllBtn.disabled = state.networkMatchBusy;
  els.networkMatchAllBtn.textContent = state.networkMatchBusy
    ? '匹配中…'
    : `一键匹配全部地区（${mismatchCount}）`;
}

async function runNetworkAudit() {
  if (state.networkBusy) return;
  if (!state.data.accounts.length) {
    toast('info', '先添加账号再检测出口 IP');
    return;
  }
  state.networkBusy = true;
  els.networkAuditBtn.disabled = true;
  els.networkStatus.textContent = '正在检测…';
  try {
    const audit = await api.auditNetwork();
    state.networkAudit = audit;
    renderNetwork();
    if (audit.sharedAccounts) {
      toast('error', `发现 ${audit.sharedAccounts} 个账号共用出口 IP`);
    } else if (audit.failed) {
      toast('info', `检测完成，${audit.failed} 个账号检测失败`);
    } else {
      toast('success', '检测完成，没有发现共享出口');
    }
  } catch (err) {
    els.networkStatus.textContent = '检测失败';
    toast('error', err.message);
  } finally {
    state.networkBusy = false;
    els.networkAuditBtn.disabled = false;
  }
}

async function applyFingerprintSuggestion(item, button) {
  const patch = item ? networkMatchPatch(item) : null;
  if (!item || !item.id || !patch) return;
  if (button) {
    button.disabled = true;
    button.textContent = '匹配中…';
  }
  try {
    await api.updateAccount(item.id, patch);
    await refresh();
    renderNetwork();
    toast('success', `已把「${item.name}」的时区语言位置匹配为 ${patch.timezone} / ${patch.locale}`);
  } catch (err) {
    toast('error', err.message);
    if (button) {
      button.disabled = false;
      button.textContent = '匹配地区设置';
    }
  }
}

async function applyAllMatches() {
  if (state.networkMatchBusy || !state.networkAudit) return;
  const targets = state.networkAudit.results
    .map((item) => ({ item, patch: networkMatchPatch(item) }))
    .filter((target) => target.patch);
  if (!targets.length) {
    toast('info', '没有需要匹配地区的账号');
    return;
  }
  state.networkMatchBusy = true;
  renderNetwork();
  let succeeded = 0;
  let failed = 0;
  for (const { item, patch } of targets) {
    try {
      await api.updateAccount(item.id, patch);
      succeeded += 1;
    } catch {
      failed += 1;
    }
  }
  await refresh();
  state.networkMatchBusy = false;
  renderNetwork();
  toast(succeeded ? 'success' : 'error', `已匹配 ${succeeded} 个账号的地区设置${failed ? `，${failed} 个失败` : ''}`);
}

/* ---------------- chat ---------------- */

function hasAtAllMention(text) {
  const source = String(text || '');
  const isWordChar = (ch) => /[\u4e00-\u9fa5A-Za-z0-9_]/.test(ch || '');
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] !== '@') continue;
    if (i > 0 && isWordChar(source[i - 1])) continue;
    const rest = source.slice(i + 1);
    if (rest.startsWith('所有人') || rest.startsWith('全员')) return true;
  }
  return false;
}

function findMentionedMembers(text, members) {
  const source = String(text || '');
  const sorted = [...members].sort((a, b) => b.name.length - a.name.length);
  const isWordChar = (ch) => /[\u4e00-\u9fa5A-Za-z0-9_]/.test(ch || '');
  const found = [];
  let i = 0;
  while (i < source.length) {
    if (source[i] !== '@') { i += 1; continue; }
    // Require a boundary before @ only. No boundary is required after the
    // name, so natural Chinese input like "@安安帮我看看" still counts;
    // longest-name matching resolves prefix ambiguities.
    if (i > 0 && isWordChar(source[i - 1])) { i += 1; continue; }
    const rest = source.slice(i + 1);
    const hit = sorted.find((member) => member.name && rest.startsWith(member.name));
    if (hit) {
      if (!found.includes(hit)) found.push(hit);
      i += 1 + hit.name.length;
    } else {
      i += 1;
    }
  }
  return found;
}

// The pipeline skills require "下一棒：@ss". If Muse renders/strips the @,
// fall back to the machine-readable field so the chain still advances.
function findHandoffMembers(text, members) {
  const direct = findMentionedMembers(text, members);
  if (direct.length) return direct;
  const source = String(text || '');
  const index = source.lastIndexOf('下一棒');
  if (index < 0) return [];
  const match = source.slice(index).match(/下一棒[：:]\s*@?([A-Za-z0-9_\-\u4e00-\u9fa5]{1,20})/);
  if (!match) return [];
  return members.filter((member) => member.name === match[1]).slice(0, 1);
}

const PIPELINE_NEXT = {
  '选题侦察': 'ss',
  '爆款拆解': 'dd',
  '脚本创作': 'jj',
  '文案润色': 'kk',
  '标题钩子': 'aa',
  '剪辑': 'ff',
  '发布运营': 'gg',
  '复盘迭代': 'hh',
};

// Paused by default: the chain ends after kk and never auto-queues aa/ff/gg.
// See pipeline-policy.js; flipping PAUSED is a product decision, not a retry.
const pipelinePolicy = globalThis.MuseDeckPipelinePolicy || { shouldStopAfter: () => false, missingSections: () => [] };
const SECTION_HINTS = Object.freeze({
  '爆款拆解': '结构判定只能五选一：G1奇观揭露 / G2日常BUG / G3身份反转 / G4情绪对撞 / G5产品解构，不能自创名称。',
  '脚本创作': '必须另起三行：逐镜提示词、首帧提示词、负面约束；并补“镜头卡”（逐镜写景别/机位/运镜起幅→落幅/构图/连续性锚点）与“连续性八查”。',
  '文案润色': '必须另起“字幕排版”，写明每行字数、行数、避开底部20%安全区。',
  '标题钩子': '必须另起“三处同一承诺”，逐项核对标题/封面字/第一句。',
  '剪辑': '被@只出《制作方案》：逐镜写画面/景别机位/运镜起落幅、首帧要求、风险清单、验收标准，不生成、不交ff。',
  '发布运营': '先写成片关结论：八项验收全过才写发布包；未过或没有成片写“待成片/判废”，不出发布包。',
});

function pipelineNextMember(account, members) {
  const skill = skillNameById(account && account.skillId) || '';
  const name = PIPELINE_NEXT[skill];
  if (!name) return null;
  return members.find((member) => member.name === name && member.id !== account.id) || null;
}

const SMART_STOPWORDS = new Set([
  '没有', '有没有', '有没', '可以', '需要', '这个', '一个', '什么', '怎么',
  '请问', '帮忙', '一下', '有人', '在吗', '你好', '谢谢', '问题', '情况',
  '时候', '现在', '我们', '他们', '自己', '还是', '或者', '以及', '包括',
  '关于', '对于', '通过', '进行', '使用', '出现', '感觉', '觉得', '是否',
  '能否', '想要', '希望', '应该', '已经', '非常', '特别', '比较', '直接',
  '简单', '复杂', '详细', '具体', '相关', '内容', '信息', '东西', '事情',
  '办法', '方法', '有人在', '在不在',
]);

function pickSmartMember(text, members) {
  const keywords = new Set();
  const raw = String(text || '').toLowerCase();
  for (const token of raw.split(/[^a-z0-9\u4e00-\u9fa5]+/i)) {
    if (token.length >= 2 && !SMART_STOPWORDS.has(token)) keywords.add(token);
  }
  for (const run of raw.match(/[\u4e00-\u9fa5]{3,}/g) || []) {
    for (let i = 0; i < run.length - 1; i += 1) {
      const bigram = run.slice(i, i + 2);
      if (!SMART_STOPWORDS.has(bigram)) keywords.add(bigram);
    }
  }
  if (!keywords.size) return null;
  const skills = (state.data && state.data.skills) || [];
  let best = null;
  let bestScore = 0;
  let secondScore = 0;
  for (const member of members) {
    const skill = skills.find((entry) => entry.id === member.skillId);
    if (!skill) continue;
    const nameText = String(skill.name || '').toLowerCase();
    const descText = String(skill.description || '').toLowerCase();
    const contentText = String(skill.content || '').toLowerCase().slice(0, 3000);
    let score = 0;
    let contentScore = 0;
    for (const keyword of keywords) {
      if (nameText.includes(keyword)) score += keyword.length >= 3 ? 8 : 5;
      else if (descText.includes(keyword)) score += 3;
      else if (contentText.includes(keyword)) contentScore += 1;
    }
    score += Math.min(contentScore, 4);
    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      best = member;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }
  return best && bestScore >= 5 && bestScore > secondScore ? best : null;
}

function agentKindLabel(kind) {
  if (kind === 'opencode') return 'OpenCode';
  if (kind === 'webhook') return 'Webhook';
  return 'API Agent';
}

function findMemberById(id) {
  const accounts = (state.data && state.data.accounts) || [];
  const account = accounts.find((entry) => entry.id === id);
  if (account) return { ...account, kind: 'account' };
  const agents = (state.data && state.data.agents) || [];
  const agent = agents.find((entry) => entry.id === id);
  return agent ? { ...agent, kind: 'agent' } : null;
}

function chatMembers() {
  if (state.chat.singleId) {
    const member = findMemberById(state.chat.singleId);
    return member ? [member] : [];
  }
  const group = currentGroup();
  if (!group) return [];
  return group.memberIds.map((id) => findMemberById(id)).filter(Boolean);
}

function openMemberPicker(mode) {
  state.picker = { mode };
  const isCreate = mode === 'create';
  els.memberPickerTitle.textContent = isCreate ? '新建群聊' : '添加成员';
  els.memberPickerSub.textContent = isCreate ? '勾选要拉进群的账号（至少 2 个）' : '勾选要加入本群的账号';
  els.memberPickerNameField.hidden = !isCreate;
  els.memberPickerSave.textContent = isCreate ? '创建群聊' : '添加成员';
  if (isCreate) els.groupNameInput.value = '';
  renderMemberPickerList();
  showModal(els.memberPickerModal);
  if (isCreate) setTimeout(() => els.groupNameInput.focus(), 60);
}

function renderMemberPickerList() {
  const mode = state.picker && state.picker.mode;
  const group = currentGroup();
  const allMembers = [
    ...state.data.accounts.map((account) => ({ ...account, kind: 'account' })),
    ...((state.data.agents || []).map((agent) => ({ ...agent, kind: 'agent' }))),
  ];
  const pool = mode === 'add' && group
    ? allMembers.filter((member) => !group.memberIds.includes(member.id))
    : allMembers;
  const updateHint = () => {
    const n = els.memberPickerList.querySelectorAll('input[type=checkbox]:checked').length;
    const base = group ? group.memberIds.length : 0;
    els.memberPickerSub.textContent = mode === 'create'
      ? `勾选要拉进群的账号（至少 2 个，已选 ${n}/${MAX_CHAT_MEMBERS}）`
      : `勾选要加入本群的账号（已有 ${base} 人，已选 ${n}，上限 ${MAX_CHAT_MEMBERS} 人）`;
  };
  els.memberPickerList.replaceChildren(...pool.map((account) => {
    const boundSkill = account.kind === 'agent'
      ? `${agentKindLabel(account.kind)} · ${skillNameById(account.skillId) || '未挂载技能'}`
      : (skillNameById(account.skillId) || '未挂载技能');
    const checkbox = el('input', { type: 'checkbox', value: account.id });
    checkbox.addEventListener('change', updateHint);
    return el('label', { class: 'group-member' },
      checkbox,
      buildAvatar(account),
      el('span', { class: 'group-member-copy' },
        el('strong', {}, account.name),
        el('small', {}, boundSkill),
      ),
    );
  }));
  if (!pool.length) {
    els.memberPickerList.append(el('div', { class: 'list-empty' }, '没有可添加的账号了。'));
  }
  updateHint();
}

async function saveMemberPicker() {
  const mode = state.picker && state.picker.mode;
  const checked = [...els.memberPickerList.querySelectorAll('input[type=checkbox]:checked')].map((input) => input.value);
  try {
    if (mode === 'create') {
      if (checked.length < 2) {
        toast('error', '至少选择 2 个账号建群');
        return;
      }
      if (checked.length > MAX_CHAT_MEMBERS) {
        toast('error', `群聊最多 ${MAX_CHAT_MEMBERS} 人`);
        return;
      }
      const group = await api.createChatGroup({ name: els.groupNameInput.value.trim(), memberIds: checked });
      closeModal(els.memberPickerModal);
      await refresh();
      selectGroupConv(group.id);
      toast('success', `群聊「${group.name}」已创建`);
      return;
    }
    const group = currentGroup();
    if (!group || !checked.length) {
      closeModal(els.memberPickerModal);
      return;
    }
    if (group.memberIds.length + checked.length > MAX_CHAT_MEMBERS) {
      toast('error', `群聊最多 ${MAX_CHAT_MEMBERS} 人，该群已有 ${group.memberIds.length} 人`);
      return;
    }
    const memberIds = [...group.memberIds, ...checked.filter((id) => !group.memberIds.includes(id))].slice(0, MAX_CHAT_MEMBERS);
    const updated = await api.updateChatGroup({ id: group.id, memberIds });
    closeModal(els.memberPickerModal);
    await refresh();
    selectGroupConv(updated.id);
  } catch (err) {
    toast('error', err.message);
  }
}

async function deleteCurrentGroup() {
  const group = currentGroup();
  if (!group) return;
  const ok = await confirmDialog({
    title: `删除群聊「${group.name}」？`,
    sub: '该操作不可撤销',
    message: '群聊本身会被删除，里面的账号和技能不受影响。',
    okText: '删除群聊',
  });
  if (!ok) return;
  state.chat.runId += 1;
  state.chat.busy = false;
  state.chat.stopped = false;
  try {
    await api.deleteChatGroup(group.id);
    delete state.groupMessages[`g:${group.id}`];
    state.chat.groupId = null;
    state.chat.singleId = null;
    state.chat.messages = [];
    state.chat.started = false;
    if (els.infoPanel) els.infoPanel.classList.remove('open');
    state.activeConv = null;
    await refresh();
    toast('success', '群聊已删除');
  } catch (err) {
    toast('error', err.message);
  }
}

function updateChatCost() {
  const rounds = Number(els.chatRounds.value) || state.chat.rounds || 2;
  state.chat.rounds = rounds;
}

function setChatStatus(text) {
  state.chat.status = text || '';
  els.chatStatus.textContent = state.chat.status;
}

function handleGroupProgress(payload) {
  if (!payload) return;
  if (state.muse.busy && payload.id && payload.id === state.muse.accountId) {
    if (payload.phase === 'attached') setMuseStatus(`已附加 ${payload.count || 0} 个参考素材，正在发送…`);
    else if (payload.phase === 'sent') setMuseStatus('已发送，等待 Muse 回复…');
    else if (payload.phase === 'streaming') setMuseStatus(`Muse 正在生成… 已输出 ${payload.chars || 0} 字`);
    else if (payload.phase === 'media') setMuseStatus(`正在保存生成结果（${payload.count || 1} 个）…`);
  }
  if (state.canvas && state.canvas.running && payload.id) {
    const detail = canvasProgressDetail(payload);
    if (detail) {
      for (const [nodeId, run] of Object.entries(state.canvas.running)) {
        if (run && run.accountId === payload.id && run.active && !run.stopping) {
          run.detail = detail;
          updateCanvasNodeStatus(nodeId);
        }
      }
    }
  }
  if (!state.chat.busy) return;
  const name = payload.name || '成员';
  if (payload.phase === 'streaming' && payload.chars) {
    setChatStatus(`「${name}」正在回复… ${payload.chars} 字`);
  } else if (payload.phase === 'sent') {
    setChatStatus(`「${name}」正在回复…`);
  }
}

function updateChatComposerHint() {
  const hint = els.chatComposerHint;
  if (!hint) return;
  if (!state.chat.groupId || state.chat.singleId) {
    hint.hidden = true;
    hint.textContent = '';
    return;
  }
  hint.hidden = false;
  const members = chatMembers();
  if (hasAtAllMention(els.chatInput.value)) {
    hint.textContent = `将由全体成员（${members.length} 人）回答`;
    return;
  }
  const targets = findMentionedMembers(els.chatInput.value, members);
  if (targets.length) {
    hint.textContent = `将由 ${targets.map((member) => member.name).join('、')} 向你汇报`;
  } else if (state.data && state.data.settings.smartAssign) {
    const picked = pickSmartMember(els.chatInput.value, members);
    hint.textContent = picked
      ? `未 @：智能指派「${picked.name}」向你汇报`
      : '未 @：智能指派未匹配到技能，发送后仅发布到群里';
  } else {
    hint.textContent = '未 @ 任何成员：发送后仅发布到群里，等你 @ 成员指派汇报';
  }
}

function renderChatRoom() {
  const chat = state.chat;
  els.chatStart.disabled = chat.busy;
  els.chatStart.replaceChildren(icon(chat.busy ? 'clock' : 'play'), chat.busy ? '进行中…' : '让他们讨论');
  els.groupMore.hidden = !(state.activeConv && state.activeConv.kind === 'group');
  els.chatStop.hidden = !chat.busy;
  els.chatStop.disabled = chat.stopped;
  els.chatComposer.hidden = false;
  els.chatSend.disabled = chat.busy;
  els.chatInput.disabled = chat.busy;
  els.chatCopy.disabled = !chat.messages.some((message) => message.role === 'user' || message.role === 'member');
  els.chatClear.disabled = chat.busy;
  els.chatClearInfo.disabled = chat.busy;
  els.chatGroupDelete.disabled = chat.busy;
  if (els.chatMinutes) els.chatMinutes.disabled = chat.busy || !chat.messages.some((m) => m.role === 'member');
  els.chatRoomTitle.textContent = chat.topic || (state.chat.singleId ? '单独会话' : '群聊');
  els.chatStatus.textContent = chat.status || '';
  updateChatCost();
  updateChatComposerHint();
}

function fmtMediaDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function mediaCardNodes(media) {
  if (!Array.isArray(media) || !media.length) return [];
  const isLocalMedia = (url) => typeof url === 'string' && /^musedeck-media:\/\//i.test(url);
  const openTarget = (url) => {
    if (typeof url !== 'string' || !url) return;
    if (isLocalMedia(url)) {
      api.openMedia(url).catch((err) => toast('error', (err && err.message) || '无法打开视频'));
      return;
    }
    if (!/^https?:\/\//i.test(url)) return;
    try { window.open(url, '_blank'); } catch { /* ignore */ }
  };
  return media.map((item) => {
    if (!item || typeof item !== 'object') return null;
    if (item.kind === 'file') {
      const card = el('button', { class: 'chat-media-file', type: 'button', title: item.src || '' },
        el('span', { class: 'chat-media-file-name' }, item.name || '视频文件'),
        el('span', { class: 'chat-media-file-kind' }, '文件'));
      if (item.src) card.addEventListener('click', () => openTarget(item.src));
      return card;
    }
    if (item.kind !== 'video' && item.kind !== 'image') return null;
    const isVideo = item.kind === 'video';
    const poster = item.poster || item.thumb || (item.kind === 'image' ? item.src : '') || '';
    const dims = isVideo && item.width && item.height ? `${item.width}×${item.height}` : '';
    const meta = [isVideo ? '视频' : '图片', dims, item.duration ? fmtMediaDuration(item.duration) : ''].filter(Boolean).join(' · ');
    // A video src must be a real video URL. Legacy records saved the webp
    // cover as src (v2.4.1 bug), so image extensions are treated as cover-only.
    const playable = isVideo
      && !item.posterOnly
      && typeof item.src === 'string'
      && /^(musedeck-media:\/\/|https?:\/\/)/i.test(item.src)
      && !/\.(webp|jpe?g|png|gif)(\?|#|$)/i.test(item.src);
    if (playable) {
      const videoNode = el('video', {
        class: 'chat-media-video',
        controls: true,
        preload: 'metadata',
        playsinline: true,
        ...(poster ? { poster } : {}),
        src: item.src,
      });
      const openBtn = el('button', { class: 'chat-media-open', type: 'button', title: item.src }, '用系统播放器打开');
      openBtn.addEventListener('click', () => openTarget(item.src));
      return el('div', { class: 'chat-media-card chat-media-video-card' },
        videoNode,
        el('div', { class: 'chat-media-meta-line' },
          el('span', { class: 'chat-media-meta' }, meta),
          openBtn));
    }
    const thumbNode = poster
      ? el('img', { src: poster, alt: isVideo ? '视频封面' : '图片', class: 'chat-media-thumb' })
      : el('div', { class: 'chat-media-thumb chat-media-thumb-empty' }, isVideo ? '视频' : '图片');
    if (isVideo) {
      // Legacy record without a saved video source: keep the cover visible
      // and tell the user why it cannot play inline.
      return el('div', { class: 'chat-media-card chat-media-card-static', title: meta },
        thumbNode,
        el('span', { class: 'chat-media-meta' }, `${meta || '视频'} · 仅封面（${item.posterOnly ? '视频文件未捕获' : '旧记录未保存视频源'}）`),
        item.duration ? el('span', { class: 'chat-media-dur' }, fmtMediaDuration(item.duration)) : null);
    }
    const card = el('button', {
      class: 'chat-media-card',
      type: 'button',
      title: item.src ? '打开查看' : meta,
    }, thumbNode,
      el('span', { class: 'chat-media-meta' }, meta || '图片'),
      item.duration ? el('span', { class: 'chat-media-dur' }, fmtMediaDuration(item.duration)) : null);
    const target = item.src || poster;
    if (target) card.addEventListener('click', () => openTarget(target));
    return card;
  }).filter(Boolean);
}

function renderChatMessages() {
  const messages = state.chat.messages;
  if (!messages.length) {
    const isSingle = Boolean(state.chat.singleId);
    const children = [];
    if (isSingle) {
      const account = ((state.data && state.data.accounts) || []).find((entry) => entry.id === state.chat.singleId);
      if (account) {
        children.push(buildAvatar(account, true));
        children.push(el('div', { class: 'chat-empty-title' }, account.name));
        children.push(el('div', { class: 'chat-empty-sub' },
          skillNameById(account.skillId) ? `挂载技能：${skillNameById(account.skillId)}` : '尚未挂载技能 — 在账号编辑里挂载'));
      } else {
        children.push(el('div', { class: 'chat-empty-icon' }, icon('message')));
      }
      children.push(el('div', { class: 'chat-empty-sub' }, '在下方输入消息，它会用绑定的技能回复你。'));
    } else {
      children.push(el('div', { class: 'chat-empty-icon' }, icon('users')));
      children.push(el('div', { class: 'chat-empty-title' }, '开始群聊'));
      children.push(el('div', { class: 'chat-empty-sub' }, '@成员指派汇报，他解决不了会自己 @ 同伴讨论；你审核后再定下一步。需要全员讨论时点聊天信息里的「让他们讨论」。'));
      const members = chatMembers();
      if (members.length) {
        children.push(el('div', { class: 'chat-empty-members' },
          ...members.map((account) => el('span', { class: 'chat-empty-member' },
            buildAvatar(account),
            el('span', {}, account.name),
            el('em', {}, skillNameById(account.skillId) || '未挂载'),
          ))));
      }
    }
    els.chatMessages.replaceChildren(el('div', { class: 'chat-empty-box' }, ...children));
    return;
  }
  const nodes = messages.map((message) => {
    if (message.role === 'system') {
      return el('div', { class: message.tool ? 'chat-system chat-system-tool' : 'chat-system' }, message.text);
    }
    if (message.role === 'error') {
      return el('div', { class: 'chat-msg error' },
        el('div', { class: 'chat-msg-head' }, el('strong', {}, message.name || '成员'), el('span', {}, '失败')),
        el('div', { class: 'chat-bubble' }, message.text || '没有收到回复'),
      );
    }
    if (message.role === 'user') {
      return el('div', { class: 'chat-msg user' },
        el('div', { class: 'chat-msg-head' }, el('strong', {}, '我')),
        el('div', { class: 'chat-bubble' }, message.text),
      );
    }
    const account = findMemberById(message.id);
    const avatarNode = account ? buildAvatar(account) : null;
    if (avatarNode) {
      avatarNode.title = `追问 @${account.name}`;
      avatarNode.addEventListener('click', () => insertMention(account.name));
    }
    return el('div', { class: 'chat-msg member' },
      el('div', { class: 'chat-msg-head' },
        avatarNode,
        el('strong', {}, message.name || (account && account.name) || '成员'),
        message.roleLabel ? el('span', { class: 'chat-role-badge' }, message.roleLabel) : null,
        message.estimated ? el('span', {}, '估算') : null,
      ),
      el('div', { class: 'chat-bubble' },
        ...(message.text ? [message.text] : []),
        ...mediaCardNodes(message.media)),
    );
  });
  els.chatMessages.replaceChildren(...nodes);
  els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
}

async function chatTurnResult(runId, account, options) {
  const current = { ...(options || {}) };
  if (runId !== state.chat.runId || state.chat.stopped) return { ok: false, error: '' };
  setChatStatus(`「${account.name}」正在回复…`);
  const messages = state.chat.messages
    .filter((message) => message.role === 'user' || message.role === 'member')
    .map((message) => ({
      role: message.role,
      name: message.name,
      text: message.text,
      ...(Array.isArray(message.media) && message.media.length ? { media: message.media } : {}),
    }));
  if (current.mode === 'chat' && current.userMessage) {
    const lastMessage = messages[messages.length - 1];
    if (lastMessage && lastMessage.role === 'user' && lastMessage.text === current.userMessage) messages.pop();
  }
  let response = null;
  const stageName = skillNameById(account.skillId) || '';
  try {
    const group = state.chat.singleId ? null : currentGroup();
    response = await api.chatTurn({
      id: account.id,
      memberKind: account.kind === 'agent' ? 'agent' : 'account',
      mode: current.mode,
      single: Boolean(state.chat.singleId),
      groupId: group ? group.id : '',
      topic: state.chat.topic,
      notice: group ? group.notice || '' : '',
      userMessage: current.userMessage || '',
      messages,
      round: current.round,
      rounds: current.rounds,
      taskStart: Boolean(current.taskStart),
      handoff: Boolean(current.handoff),
      // Video generation is a long reply. Text stations still get the short
      // budget; the editing station gets up to 30 minutes before abandoning.
      timeoutMs: stageName === '剪辑' ? 30 * 60 * 1000 : 180000,
    });
  } catch (err) {
    if (runId !== state.chat.runId) return { ok: false, error: '' };
    state.chat.messages.push({ role: 'error', id: account.id, name: account.name, text: err.message });
    renderChatMessages();
    persistChatHistorySoon();
    return { ok: false, error: err.message, retryable: false };
  }
  if (runId !== state.chat.runId) return { ok: false, error: '' };
  const result = response && response.result;
  const resultMedia = result && Array.isArray(result.media) && result.media.length ? result.media : undefined;
  if (!(result && result.ok && (result.text || resultMedia))) {
    state.chat.messages.push({
      role: 'error',
      id: account.id,
      name: account.name,
      text: (result && result.error) || '没有收到回复',
    });
    renderChatMessages();
    persistChatHistorySoon();
    return { ok: false, error: (result && result.error) || '没有收到回复', text: '', incomplete: false };
  }
  const rawText = result.text || '';
  const roleLabel = skillNameById(account.skillId) || '';
  state.chat.messages.push({
    role: 'member',
    id: account.id,
    name: account.name,
    roleLabel,
    text: rawText,
    ...(resultMedia ? { media: resultMedia } : {}),
    estimated: Boolean(result.estimated),
    ts: Date.now(),
  });
  renderChatMessages();
  persistChatHistorySoon();
  return { ok: true, error: '', text: rawText, incomplete: Boolean(result.incomplete) };
}

async function chatTurnFor(runId, account, options) {
  const result = await chatTurnResult(runId, account, options);
  return Boolean(result && result.ok);
}

async function runAutoDiscuss(runId, seedText) {
  const members = chatMembers();
  const rounds = Math.max(1, Math.min(5, state.chat.rounds || 2));
  state.chat.messages.push({ role: 'system', text: `开始讨论 · ${members.length} 个成员 · ${rounds} 轮` });
  renderChatMessages();
  let firstTurn = true;
  for (let round = 1; round <= rounds; round += 1) {
    if (runId !== state.chat.runId || state.chat.stopped) break;
    state.chat.messages.push({ role: 'system', text: `第 ${round} / ${rounds} 轮` });
    renderChatMessages();
    for (const account of members) {
      if (runId !== state.chat.runId || state.chat.stopped) break;
      await chatTurnFor(runId, account, {
        mode: 'chat',
        userMessage: firstTurn ? seedText : '',
        round,
        rounds,
      });
      firstTurn = false;
    }
  }
  persistChatHistorySoon();
  if (runId !== state.chat.runId) return;
  const stopped = state.chat.stopped;
  state.chat.busy = false;
  state.chat.stopped = false;
  state.chat.messages.push({ role: 'system', text: stopped ? '讨论已停止' : '讨论结束，请审核' });
  renderChatMessages();
  setChatStatus(stopped ? '已停止' : '讨论结束，请审核');
  renderChatRoom();
}

async function saveDiscussionMinutes() {
  const group = currentGroup();
  if (!group || state.chat.busy) return;
  const msgs = state.chat.messages;
  let start = 0;
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i].role === 'system' && String(msgs[i].text || '').startsWith('开始讨论')) { start = i; break; }
  }
  const segment = msgs.slice(start).filter((m) => m.role === 'user' || m.role === 'member');
  if (!segment.some((m) => m.role === 'member')) {
    toast('error', '还没有可沉淀的讨论内容，先让成员汇报一次或点「让他们讨论」');
    return;
  }
  const dateStr = new Date().toISOString().slice(0, 10);
  const lines = segment.map((m) => `【${m.role === 'user' ? '我' : m.name || '成员'}】${m.text}`);
  const content = [
    `以下是「${group.name}」${dateStr} 的讨论纪要。后续回答相关问题时，先参考纪要中已确认的结论，不要推翻已定事项；如需调整，请指出与纪要冲突之处并请用户审核。`,
    '',
    ...lines,
  ].join('\n').slice(0, 8000);
  const skillName = `纪要·${group.name}·${dateStr}`.slice(0, 40);
  try {
    const skill = await api.createSkill({ name: skillName, group: '纪要', content });
    const notice = `【${dateStr}纪要】${state.chat.topic || group.name}已讨论，结论见技能库「${skill.name}」，请审核后执行。`.slice(0, 1500);
    await api.updateChatGroup({ id: group.id, notice });
    await refresh();
    if (els.infoNoticeRow) els.infoNoticeRow.hidden = false;
    if (els.infoNotice) els.infoNotice.textContent = notice;
    toast('success', `已存为技能「${skill.name}」并设为群公告，下次挂载即可复用`);
  } catch (err) {
    toast('error', err.message);
  }
}

async function startAutoDiscuss() {
  if (state.chat.busy) return;
  if (!currentGroup()) {
    toast('error', '自动讨论只用于群聊');
    return;
  }
  const members = chatMembers();
  if (members.length < 2) {
    toast('error', '请至少选择 2 个账号拉进群聊');
    return;
  }
  const hasHistory = state.chat.messages.some((m) => m.role === 'user' || m.role === 'member');
  state.chat.rounds = Number(els.chatRounds.value) || 2;
  state.chat.started = true;
  state.chat.stopped = false;
  state.chat.busy = true;
  const runId = ++state.chat.runId;
  setChatStatus('准备开始…');
  renderChatMessages();
  renderChatRoom();
  try {
    await runAutoDiscuss(runId, hasHistory ? '' : `请围绕「${state.chat.topic || '群聊'}」先谈谈你的看法。`);
  } catch (err) {
    if (runId !== state.chat.runId) return;
    state.chat.busy = false;
    state.chat.stopped = false;
    state.chat.messages.push({ role: 'error', name: '系统', text: err.message });
    renderChatMessages();
    setChatStatus('讨论中断');
    renderChatRoom();
  }
}

async function sendChatMessage() {
  if (state.chat.busy) return;
  const prompt = els.chatInput.value.trim();
  if (!prompt) {
    els.chatInput.focus();
    return;
  }
  const members = chatMembers();
  const isSingle = Boolean(state.chat.singleId);
  if (!members.length || (!isSingle && members.length < 2)) {
    toast('error', isSingle ? '该账号已删除，请重新选择会话' : '请至少选择 2 个账号拉进群聊');
    return;
  }
  state.chat.started = true;
  els.chatInput.value = '';
  state.chat.messages.push({ role: 'user', name: '我', text: prompt, ts: Date.now() });
  state.chat.busy = true;
  state.chat.stopped = false;
  const runId = ++state.chat.runId;
  setChatStatus('正在发送…');
  renderChatMessages();
  renderChatRoom();
  // Directed reporting: the user assigns by @mention, members report back
  // for the user to review. Without a mention a group send is only published
  // to the log — nobody auto-replies. A reporting member who cannot finish
  // alone may @ peers in their reply to pull them in (bounded chain: max 2
  // turns per member, and enough handoffs for every member to pass the task
  // once — a fixed 6 truncated an 8-member content pipeline at the 7th
  // member). Full-group discussion is auto-discuss.
  let targets = members;
  if (!isSingle) {
    targets = hasAtAllMention(prompt) ? [...members] : findMentionedMembers(prompt, members);
    if (!targets.length && state.data.settings.smartAssign) {
      const picked = pickSmartMember(prompt, members);
      if (picked) targets = [picked];
    }
  }
  const runTurn = async (account, { handoff = false, taskStart = false } = {}) => {
    try {
      const first = await chatTurnResult(runId, account, {
        mode: 'chat',
        userMessage: handoff ? '' : prompt,
        handoff,
        taskStart,
      });
      let ok = Boolean(first && first.ok);
      let lastResult = first;
      const errorText = String((first && first.error) || '');
      // Never resend once a prompt may have gone out. "等待超时" means the
      // send was confirmed but the reply was not recognized; "发送状态不确定"
      // means it cannot be ruled out. Only pre-send/transient failures retry.
      const noRetry = Boolean(first && first.retryable === false)
        || /等待超时|没有找到输入框|页面没有加载到|账号窗口|不存在|发送状态不确定|不在 muse\.ai|离开 muse\.ai/.test(errorText);
      if (!ok && !noRetry && runId === state.chat.runId && !state.chat.stopped) {
        setChatStatus(`「${account.name}」未回复，正在重试一次…`);
        const second = await chatTurnResult(runId, account, {
          mode: 'chat',
          userMessage: handoff ? '' : prompt,
          handoff,
          taskStart,
        });
        ok = Boolean(second && second.ok);
        lastResult = second;
      }
      // A model that only wrote "I'll read the skill and search now", or that
      // skipped a required output section, is not done. Ask once in the same
      // Muse conversation for the actual result, the station's fixed sections
      // and the 【交接】 block before letting the chain advance.
      const skillName = skillNameById(account.skillId) || '';
      const missing = pipelinePolicy.missingSections(skillName, lastResult && lastResult.text);
      const needsHandoff = Boolean(lastResult && lastResult.incomplete);
      if (ok && !isSingle && (needsHandoff || missing.length) && runId === state.chat.runId && !state.chat.stopped) {
        const missingText = [needsHandoff ? '【交接】块' : '', ...missing].filter(Boolean).join('、');
        const hint = SECTION_HINTS[skillName] || '';
        setChatStatus(`「${account.name}」缺少固定输出，正在要求补完…`);
        const continued = await chatTurnResult(runId, account, {
          mode: 'chat',
          userMessage: `继续完成本棒，别只报计划。缺少：${missingText}。${hint}直接补齐固定格式结果，保留【交接】块（下一棒：@写死的下一棒；类型：；结论：；锁定：；待办：）。`,
          handoff: true,
        });
        if (!continued || !continued.ok) return false;
        const combined = `${(lastResult && lastResult.text) || ''}\n${continued.text || ''}`;
        const stillMissing = pipelinePolicy.missingSections(skillName, combined);
        if (stillMissing.length) {
          if (runId === state.chat.runId && !state.chat.stopped) {
            state.chat.messages.push({ role: 'system', text: `「${account.name}」固定输出仍缺：${stillMissing.join('、')}。本轮停在此处，未继续交接。` });
            renderChatMessages();
          }
          return false;
        }
        return true;
      }
      return ok;
    } catch {
      return false;
    }
  };
  const queue = [];
  const turnCounts = new Map();
  let handoffs = 0;
  const maxHandoffs = Math.max(6, members.length * 2);
  const enqueueFromReply = (account) => {
    if (isSingle) return;
    const last = [...state.chat.messages].reverse().find((m) => m.role === 'member' && m.id === account.id);
    let next = findHandoffMembers(last && last.text, members)
      .filter((member) => member.id !== account.id);
    // Fixed pipeline: if the member forgot the handoff line, still pass the
    // shared brief to the written next station instead of silently ending.
    if (!next.length) {
      const fallback = pipelineNextMember(account, members);
      if (fallback) next = [fallback];
    }
    // Production is paused after kk and after aa's planning turn: keep the
    // pre-production package and do not auto-queue aa/ff/gg. The user must
    // approve the plan and explicitly authorize generation first.
    const stoppedSkill = skillNameById(account.skillId);
    if (pipelinePolicy.shouldStopAfter(stoppedSkill)) {
      if (runId === state.chat.runId && !state.chat.stopped) {
        const mediaList = last && Array.isArray(last.media) ? last.media : [];
        const hasVideo = mediaList.some((item) => item && item.kind === 'video');
        const hasMedia = mediaList.length > 0;
        const text = stoppedSkill === '剪辑'
          ? hasVideo
            ? '成片已生成：先按首帧关、单镜关、成片关逐项验收；未通过不交 ff、不发布。你看过再决定是否让 ff 做发布包。'
            : hasMedia
              ? '首帧/图片已生成：先过首帧关（主体+钩子可见、9:16、无文字水印、与分镜一致）；过了再生成视频，未过不往下跑。'
              : '《制作方案》已出：逐镜画面、素材来源、首帧要求、风险与验收已锁定。尚未生成任何图片/视频/配音；你确认方案并回复“开始生成”后，aa 才出片。'
          : '前期包已完成：选题→拆解→分镜→润色→标题。成片生成已暂停，未出片、未发布；下一步由你确认前期包，再让 aa 出《制作方案》，确认方案后才生成。';
        state.chat.messages.push({ role: 'system', text });
        renderChatMessages();
      }
      next = [];
    }
    // One user task produces one video. gg's "回 hh" starts the next video,
    // so it is shown as the written next station but not auto-queued: a full
    // 8-station run should not silently generate a second video (and spend
    // another cycle of quotas) without the user's go-ahead.
    const nextIsNextCycle = (skillNameById(account.skillId) === '复盘迭代')
      && next.some((member) => member.name === 'hh');
    if (nextIsNextCycle) {
      if (runId === state.chat.runId && !state.chat.stopped) {
        state.chat.messages.push({ role: 'system', text: '本轮 8 棒已完成；要继续下一条，@hh 开新题' });
        renderChatMessages();
      }
      next = [];
    }
    const queued = [];
    for (const member of next) {
      if (handoffs >= maxHandoffs) break;
      if (queue.some((entry) => entry.id === member.id)) continue;
      if ((turnCounts.get(member.id) || 0) >= 2) continue;
      queue.push(member);
      queued.push(member);
      handoffs += 1;
    }
    if (queued.length && runId === state.chat.runId && !state.chat.stopped) {
      state.chat.messages.push({ role: 'system', text: `「${account.name}」→「${queued.map((m) => m.name).join('、')}」：按共享简报继续` });
      renderChatMessages();
    }
  };
  if (!isSingle && targets.length > 1) {
    // First wave runs across accounts in batches of 4 (all-at-once with
    // 8+ members thrashes the shared proxy gateway and renderer memory);
    // hand-offs stay sequential.
    targets.forEach((account) => turnCounts.set(account.id, 1));
    const wave = [];
    let settledCount = 0;
    for (let start = 0; start < targets.length; start += 4) {
      if (runId !== state.chat.runId || state.chat.stopped) break;
      const batch = targets.slice(start, start + 4);
      const settled = await Promise.allSettled(batch.map(async (account, index) => {
        if (index > 0) await new Promise((resolve) => setTimeout(resolve, index * 700));
        const ok = await runTurn(account, {
          taskStart: skillNameById(account.skillId) === '选题侦察',
        });
        settledCount += 1;
        if (runId === state.chat.runId && !state.chat.stopped) {
          setChatStatus(`本轮回复中… ${settledCount}/${targets.length} 已完成`);
        }
        return { account, ok };
      }));
      settled.forEach((entry, index) => {
        wave.push({
          account: batch[index],
          ok: entry.status === 'fulfilled' && Boolean(entry.value && entry.value.ok),
        });
      });
    }
    if (runId === state.chat.runId && !state.chat.stopped) {
      wave.forEach(({ account, ok }) => { if (ok) enqueueFromReply(account); });
    }
  } else {
    for (const account of targets) {
      if (runId !== state.chat.runId || state.chat.stopped) break;
      turnCounts.set(account.id, 1);
      const ok = await runTurn(account, {
        taskStart: skillNameById(account.skillId) === '选题侦察',
      });
      if (ok) enqueueFromReply(account);
    }
  }
  while (queue.length) {
    if (runId !== state.chat.runId || state.chat.stopped) break;
    const account = queue.shift();
    const seen = turnCounts.get(account.id) || 0;
    if (seen >= 2) continue;
    turnCounts.set(account.id, seen + 1);
    const ok = await runTurn(account, { handoff: true });
    if (ok) enqueueFromReply(account);
  }
  persistChatHistorySoon();
  if (runId !== state.chat.runId) return;
  const stopped = state.chat.stopped;
  state.chat.busy = false;
  state.chat.stopped = false;
  setChatStatus(stopped ? '已停止' : (!isSingle && !targets.length ? '已发布，等你 @ 成员指派汇报' : '本轮回复完成'));
  renderChatRoom();
}

function stopChat() {
  if (!state.chat.busy) return;
  state.chat.stopped = true;
  setChatStatus('将在当前账号回复后停止…');
  renderChatRoom();
}

function clearChat() {
  if (state.chat.busy) return;
  state.chat.runId += 1;
  state.chat.messages = [];
  state.chat.started = false;
  state.chat.busy = false;
  state.chat.stopped = false;
  state.chat.topic = state.chat.singleId
    ? ((state.data.accounts.find((entry) => entry.id === state.chat.singleId) || {}).name || '')
    : ((currentGroup() && currentGroup().name) || '');
  const convKey = currentConvKey();
  if (convKey) {
    state.groupMessages[convKey] = [];
    delete state.chatDrafts[convKey];
  }
  els.chatInput.value = '';
  setChatStatus('');
  renderChatMessages();
  renderChatRoom();
}

async function copyChat() {
  const chat = state.chat;
  const lines = [];
  const title = state.chat.singleId ? (chat.topic || '单独会话') : '群聊';
  lines.push(`${title}${chat.topic ? `：${chat.topic}` : ''}`, '');
  for (const message of chat.messages) {
    if (message.role !== 'user' && message.role !== 'member') continue;
    lines.push(`${message.role === 'user' ? '我' : message.name || '成员'}：${message.text}`, '');
  }
  const text = lines.join('\n').trim();
  if (!text) return;
  try {
    await api.copyText(text);
    toast('success', '已复制聊天记录');
  } catch (err) {
    toast('error', err.message);
  }
}

/* ---------------- actions ---------------- */

async function openAccount(account, card) {
  if (state.data.runtime[account.id]) {
    try {
      await api.focusAccount(account.id);
    } catch (err) {
      toast('error', err.message);
    }
    return;
  }
  if (card) card.classList.add('opening');
  try {
    await api.openAccount(account.id);
    setStatus(`正在打开 ${account.name}`);
  } catch (err) {
    toast('error', err.message);
  } finally {
    if (card) card.classList.remove('opening');
  }
}

async function removeAccount(account) {
  const ok = await confirmDialog({
    title: `删除「${account.name}」？`,
    sub: '该操作不可撤销',
    message: '这个账号的配置、Cookie 与本地存储会一起删除，包括它当前登录的会话。',
    okText: '删除账号',
    danger: true,
  });
  if (!ok) return;
  try {
    await api.deleteAccount(account.id);
    delete state.groupMessages[`s:${account.id}`];
    if (state.lastChatConv && state.lastChatConv.kind === 'single' && state.lastChatConv.id === account.id) {
      state.lastChatConv = null;
    }
    toast('success', `已删除 ${account.name}`);
    setStatus('账号已删除');
  } catch (err) {
    toast('error', err.message);
  }
}

async function reorderAccount(sourceId, targetId) {
  const ids = state.data.accounts.map((account) => account.id);
  const from = ids.indexOf(sourceId);
  const to = ids.indexOf(targetId);
  if (from < 0 || to < 0) return;
  ids.splice(from, 1);
  ids.splice(to, 0, sourceId);
  try {
    await api.reorderAccounts(ids);
  } catch (err) {
    toast('error', err.message);
  }
}

async function openRelay(account) {
  try {
    const { url } = await api.getAccountUrl(account.id);
    if (!url) {
      toast('info', '当前页面还没有加载完成');
      return;
    }
    const target = await pickAccount(account.id, url);
    if (!target) return;
    await api.openAccountUrl(target.id, url);
    toast('success', `已在该账号打开当前页面：${target.name}`);
    closeModal(els.relayModal);
  } catch (err) {
    toast('error', err.message);
  }
}

function pickAccount(excludeId, url) {
  return new Promise((resolve) => {
    const others = state.data.accounts.filter((account) => account.id !== excludeId);
    els.relaySub.textContent = '选择一个账号，把当前页面接力过去';
    els.relayUrl.textContent = url;
    els.relayUrl.title = url;
    els.relayList.replaceChildren();
    if (!others.length) {
      els.relayList.append(el('div', { class: 'picker-empty' }, '至少还需要另一个账号'));
    }
    for (const account of others) {
      const isOpen = Boolean(state.data.runtime[account.id]);
      const row = el('button', { type: 'button', class: 'picker-row' },
        buildAvatar(account),
        el('span', { class: 'picker-name' }, account.name),
        el('small', {}, isOpen ? '运行中' : '未打开'),
        icon('chevron'),
      );
      row.addEventListener('click', () => {
        state.relayResolver = null;
        closeModal(els.relayModal);
        resolve(account);
      });
      els.relayList.append(row);
    }
    state.relayResolver = resolve;
    showModal(els.relayModal);
  });
}

function resolveRelay(nullValue) {
  if (state.relayResolver) {
    const resolver = state.relayResolver;
    state.relayResolver = null;
    resolver(nullValue);
  }
}

/* ---------------- account modal ---------------- */

function openAccountModal(account = null) {
  state.editingId = account ? account.id : null;
  state.edit = {
    avatar: account ? account.avatar : '',
    color: account ? account.color : COLORS[0],
    clearPassword: false,
  };
  els.accountForm.reset();
  els.accountTitle.textContent = account ? '编辑账号' : '新增账号';
  els.accountSub.textContent = account ? '修改不会影响已登录的会话' : '每个账号拥有独立的 Cookie 与本地存储';
  els.accountFootHint.textContent = account ? `ID ${account.id.slice(0, 8)}` : '创建后会在本机生成独立会话目录';
  els.name.value = account ? account.name : '';
  els.note.value = account ? account.note : '';
  els.tags.value = account ? account.tags.join(', ') : '';
  fillSkillSelect(els.accountSkill, {
    value: account ? account.skillId : '',
    placeholder: '不挂载技能',
  });
  ensureSelectOption(els.timezone, account ? account.timezone : '');
  ensureSelectOption(els.locale, account ? account.locale : '');
  els.timezone.value = account ? account.timezone || '' : '';
  els.locale.value = account ? account.locale || '' : '';
  els.openAfterSave.checked = !account;
  els.host.value = account ? account.proxy.host : '';
  els.port.value = account && account.proxy.port ? String(account.proxy.port) : '';
  els.user.value = account ? account.proxy.username : '';
  els.pass.value = '';
  els.pass.placeholder = account && account.proxy.hasPassword ? '已保存，留空保持不变' : '没有可留空';
  els.clearPass.hidden = !(account && account.proxy.hasPassword);
  els.bypass.value = account ? account.proxy.bypass : '<local>';
  els.proxyResult.textContent = '';
  els.proxyResult.className = 'proxy-result';
  setProxyMode(account ? account.proxy.mode : 'system');
  renderSwatches();
  renderAvatarPreview();

  showModal(els.accountModal);
  setTimeout(() => els.name.focus(), 60);
}

function setProxyMode(mode) {
  for (const button of $$('button', els.proxyModes)) {
    button.classList.toggle('active', button.dataset.mode === mode);
  }
  const remote = ['http', 'https', 'socks5'].includes(mode);
  els.proxyFields.hidden = !remote;
  els.proxySummary.textContent = mode === 'system' ? '跟随系统' : mode === 'direct' ? '直连' : mode.toUpperCase();
  const notes = {
    system: '跟随系统会直接使用电脑当前的网络设置，所有账号共享同一个出口。',
    direct: '直连会绕过任何系统代理，适合本机代理已经用 TUN 接管流量的情况。',
    http: '填写 HTTP 代理地址；支持用户名密码认证，凭据只保存在本机。',
    https: '填写 HTTPS（TLS）代理地址，适合少数要求加密连接上游的代理服务。',
    socks5: '填写 SOCKS5 地址；支持 RFC 1929 用户名密码认证。',
  };
  els.proxyNote.textContent = notes[mode] || notes.system;
  els.proxyResult.textContent = '';
  els.proxyResult.className = 'proxy-result';
}

function renderSwatches() {
  els.swatches.replaceChildren(...COLORS.map((color) => {
    const swatch = el('button', {
      type: 'button',
      class: `swatch${state.edit.color === color ? ' active' : ''}`,
      style: `--c:${color}`,
      title: color,
      'aria-label': color,
    });
    swatch.addEventListener('click', () => {
      state.edit.color = color;
      renderSwatches();
      renderAvatarPreview();
    });
    return swatch;
  }));
}

function renderAvatarPreview() {
  els.avatarPreview.replaceChildren();
  els.avatarPreview.style.setProperty('--c', state.edit.color);
  els.avatarPreview.style.setProperty('--tint', tintOfColor(state.edit.color));
  els.avatarPreview.style.setProperty('--fg', state.edit.color);
  if (state.edit.avatar) {
    const img = new Image();
    img.src = state.edit.avatar;
    img.alt = '';
    els.avatarPreview.append(img);
  } else {
    const name = els.name.value.trim();
    els.avatarPreview.append(el('span', {}, name ? name.slice(0, 1).toUpperCase() : '新'));
  }
}

function collectProxy() {
  const mode = $('button.active', els.proxyModes)?.dataset.mode || 'system';
  const remote = ['http', 'https', 'socks5'].includes(mode);
  const proxy = {
    mode,
    host: remote ? els.host.value.trim() : '',
    port: remote ? Number(els.port.value) || 0 : 0,
    username: remote ? els.user.value.trim() : '',
    password: remote ? els.pass.value : '',
    bypass: els.bypass.value.trim() || '<local>',
  };
  return proxy;
}

function validateProxy(proxy, { silent = false } = {}) {
  if (!['http', 'https', 'socks5'].includes(proxy.mode)) return true;
  let message = '';
  if (!proxy.host) message = '请填写代理地址';
  else if (!/^[a-z0-9._:[\]-]+$/i.test(proxy.host)) message = '代理地址格式不正确';
  else if (!proxy.port || proxy.port < 1 || proxy.port > 65535) message = '代理端口必须在 1-65535 之间';
  if (message && !silent) {
    toast('error', message);
    (proxy.host ? els.port : els.host).focus();
  }
  return !message;
}

async function saveAccount(event) {
  event.preventDefault();
  const name = els.name.value.trim();
  if (!name) {
    toast('error', '账号名称不能为空');
    els.name.focus();
    return;
  }
  const proxy = collectProxy();
  if (!validateProxy(proxy)) return;

  const hasExistingPassword = Boolean(
    state.editingId && state.data.accounts.find((account) => account.id === state.editingId)?.proxy.hasPassword,
  );
  if (state.editingId && hasExistingPassword && !proxy.password && !state.edit.clearPassword) {
    delete proxy.password;
  }
  if (state.edit.clearPassword) proxy.password = '';

  const payload = {
    name,
    note: els.note.value.trim(),
    tags: els.tags.value.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean),
    color: state.edit.color,
    avatar: state.edit.avatar,
    skillId: els.accountSkill.value || '',
    timezone: els.timezone.value || '',
    locale: els.locale.value || '',
    proxy,
  };

  els.saveAccount.disabled = true;
  els.saveAccount.textContent = state.editingId ? '保存中…' : '创建中…';
  const shouldOpenAfterSave = els.openAfterSave.checked;
  try {
    let savedId = state.editingId;
    if (state.editingId) {
      await api.updateAccount(state.editingId, payload);
      toast('success', '账号已更新');
    } else {
      const created = await api.createAccount(payload);
      savedId = created && created.id ? created.id : null;
      toast('success', `已创建 ${name}`);
    }
    closeModal(els.accountModal);
    await refresh();
    if (shouldOpenAfterSave && savedId) {
      const saved = state.data.accounts.find((account) => account.id === savedId);
      if (saved) {
        setStatus(`正在打开 ${saved.name} 登录`);
        await openAccount(saved);
      }
    }
  } catch (err) {
    toast('error', err.message);
  } finally {
    els.saveAccount.disabled = false;
    els.saveAccount.textContent = '保存账号';
  }
}

async function testProxy() {
  const proxy = collectProxy();
  if (!validateProxy(proxy)) return;
  els.testProxyBtn.disabled = true;
  els.proxyResult.className = 'proxy-result testing';
  els.proxyResult.textContent = '正在测试…';
  try {
    const result = await api.testProxy({ ...proxy, accountId: state.editingId || '' });
    if (result.ok) {
      els.proxyResult.className = 'proxy-result ok';
      els.proxyResult.textContent = `连通 · 出口 IP ${result.ip || '未知'} · ${result.latencyMs} ms`;
    } else {
      els.proxyResult.className = 'proxy-result err';
      els.proxyResult.textContent = result.error || '连接失败';
    }
  } catch (err) {
    els.proxyResult.className = 'proxy-result err';
    els.proxyResult.textContent = err.message;
  } finally {
    els.testProxyBtn.disabled = false;
  }
}

/* ---------------- settings ---------------- */

function deriveAgentName(baseUrl, model, kind) {
  const host = (() => {
    try { return new URL(String(baseUrl || '')).hostname.toLowerCase(); } catch { return ''; }
  })();
  if (kind === 'opencode' || host.includes('opencode')) return 'OpenCode 本地';
  if (host.includes('deepseek')) return 'DeepSeek';
  if (host.includes('dashscope') || host.includes('qwen')) return '通义千问';
  if (host.includes('openai')) return 'OpenAI';
  if (host.includes('moonshot') || host.includes('kimi')) return 'Kimi';
  if (host === '127.0.0.1' || host === 'localhost') return model ? `本地 ${model}` : '本地模型';
  if (host) {
    const label = host.split('.')[0] || host;
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  return model || 'Agent';
}

function applyAgentKindUI() {
  const kind = state.agentKindDraft || 'openai';
  const modelField = $('#agent-model-field');
  if (modelField) modelField.hidden = kind !== 'openai';
  const hint = $('#agent-kind-hint');
  if (hint) {
    hint.textContent = kind === 'opencode'
      ? '先在本机项目目录运行 opencode serve，这里填它的地址（默认 http://127.0.0.1:4096），密钥填启动时打印的 server password。'
      : kind === 'webhook'
        ? '填完整的 POST 地址，请求体含 prompt/messages/skill，返回 JSON 的 text（或 content/reply/output）字段即可。'
        : '填接口根地址即可（自动补 /chat/completions），也可以直接粘完整链接；填好后点「获取模型列表」选模型。';
  }
  $$('#agent-presets [data-preset]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.kind === kind);
  });
}

function fillAgentForm(agent) {
  state.agentEditingId = agent ? agent.id : null;
  state.agentKindDraft = agent ? agent.kind : 'openai';
  els.agentName.value = agent ? agent.name : '';
  els.agentBase.value = agent ? agent.baseUrl || '' : '';
  els.agentModel.value = agent ? agent.model || '' : '';
  els.agentKey.value = '';
  els.agentKey.placeholder = agent && agent.hasKey ? '已保存密钥，留空不更改' : 'API 密钥（如需要）';
  fillSkillSelect(els.agentSkill, { value: agent ? agent.skillId || '' : '', placeholder: '不挂载技能' });
  const skillField = $('#agent-skill-field');
  if (skillField) skillField.hidden = !agent;
  els.agentSave.textContent = agent ? '保存修改' : '添加 Agent';
  els.agentCancel.hidden = !agent;
  applyAgentKindUI();
}

async function fetchAgentModels() {
  const baseUrl = els.agentBase.value.trim();
  if (!baseUrl) { toast('error', '请先填写接口地址'); els.agentBase.focus(); return; }
  const btn = $('#btn-agent-models');
  if (btn) btn.disabled = true;
  try {
    const result = await api.listAgentModels({ baseUrl, apiKey: els.agentKey.value || undefined });
    const models = (result && result.models) || [];
    const list = $('#agent-model-list');
    if (list) list.replaceChildren(...models.map((id) => el('option', { value: id })));
    if (!els.agentModel.value && models.length) els.agentModel.value = models[0];
    toast('success', `已拉取 ${models.length} 个模型，点模型框即可选择`);
  } catch (err) {
    toast('error', err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function renderAgentList() {
  if (!els.agentList) return;
  const agents = (state.data && state.data.agents) || [];
  if (!agents.length) {
    els.agentList.replaceChildren(el('div', { class: 'list-empty' }, '还没有外部 Agent，在下方填写连接信息添加。'));
    return;
  }
  els.agentList.replaceChildren(...agents.map((agent) => {
    const editBtn = el('button', { type: 'button', class: 'btn small ghost' }, '编辑');
    editBtn.addEventListener('click', () => fillAgentForm(agent));
    const delBtn = el('button', { type: 'button', class: 'btn small text danger-text' }, '删除');
    delBtn.addEventListener('click', () => deleteAgent(agent));
    const meta = [agentKindLabel(agent.kind), agent.model || '', agent.baseUrl || ''].filter(Boolean).join(' · ');
    return el('div', { class: 'agent-row' },
      el('div', { class: 'agent-row-copy' },
        el('strong', {}, agent.name),
        el('span', {}, meta),
      ),
      editBtn,
      delBtn,
    );
  }));
}

async function saveAgent() {
  const baseUrl = els.agentBase.value.trim();
  const kind = state.agentKindDraft || 'openai';
  const model = els.agentModel.value.trim();
  if (!baseUrl) { toast('error', '请填写接口地址'); els.agentBase.focus(); return; }
  if (kind === 'openai' && !model) { toast('error', '请选择模型：点「获取模型列表」拉取后选择，或手填模型名'); els.agentModel.focus(); return; }
  const name = els.agentName.value.trim() || deriveAgentName(baseUrl, model, kind);
  const payload = { name, kind, baseUrl, model, skillId: els.agentSkill.value || '' };
  if (els.agentKey.value) payload.apiKey = els.agentKey.value;
  const wasEditing = Boolean(state.agentEditingId);
  els.agentSave.disabled = true;
  try {
    if (wasEditing) await api.updateAgent(state.agentEditingId, payload);
    else await api.createAgent(payload);
    await refresh();
    fillAgentForm(null);
    renderAgentList();
    toast('success', wasEditing ? 'Agent 已保存' : 'Agent 已添加，可在群聊里 @ 它');
  } catch (err) {
    toast('error', err.message);
  } finally {
    els.agentSave.disabled = false;
  }
}

async function deleteAgent(agent) {
  const ok = await confirmDialog({
    title: `删除 Agent「${agent.name}」？`,
    sub: '它会从群聊成员中移除',
    message: 'Agent 配置与密钥会被删除，muse 账号不受影响。',
    okText: '删除 Agent',
    danger: true,
  });
  if (!ok) return;
  try {
    await api.deleteAgent(agent.id);
    delete state.groupMessages[`s:${agent.id}`];
    if (state.chat.singleId === agent.id) {
      state.chat.singleId = null;
      state.chat.groupId = null;
      state.chat.messages = [];
      state.chat.topic = '';
      state.activeConv = null;
    }
    persistChatHistorySoon();
    if (state.agentEditingId === agent.id) fillAgentForm(null);
    await refresh();
    renderAgentList();
    toast('success', 'Agent 已删除');
  } catch (err) {
    toast('error', err.message);
  }
}

function openSettings() {
  if (!state.data) return;
  const settings = state.data.settings;
  els.sTray.checked = settings.closeToTray;
  els.sStartup.checked = settings.startWithWindows;
  els.sSingle.checked = settings.singleWindow;
  els.sAutoRelay.checked = settings.autoRelayQuota;
  els.sPerAccountDownloads.checked = settings.perAccountDownloads !== false;
  els.sFingerprintSpoof.checked = settings.fingerprintSpoof !== false;
  els.sSmartAssign.checked = Boolean(settings.smartAssign);
  els.sRestoreOpen.checked = settings.restoreOpenAccounts !== false;
  const pool = settings.proxyPool || {};
  els.sPoolOn.checked = pool.enabled === true;
  els.sPoolHost.value = pool.host || '';
  els.sPoolPort.value = pool.port ? String(pool.port) : '';
  els.sPoolUsername.value = pool.usernameTemplate || '';
  els.sPoolStates.value = pool.states || '';
  els.sPoolCities.value = pool.cities || '';
  els.sPoolPassword.value = '';
  els.sPoolPassword.placeholder = pool.hasPassword ? '已保存，留空保持不变' : '没有可留空';
  els.sSleep.value = String(settings.sleepAfterMinutes);
  els.sMax.value = String(settings.maxOpenWindows);
  els.sDownload.value = settings.downloadDir || '';
  setThemeButtons(settings.theme);
  applyTheme(settings.theme);
  renderUpdate();
  renderAgentList();
  fillAgentForm(null);
  showModal(els.settingsModal);
}

function setThemeButtons(theme) {
  for (const button of $$('button', els.themeModes)) {
    button.classList.toggle('active', button.dataset.theme === theme);
  }
}

async function saveSettings(event) {
  event.preventDefault();
  const theme = $('button.active', els.themeModes)?.dataset.theme || 'dark';
  const max = Number(els.sMax.value) || 8;
  els.saveSettings.disabled = true;
  try {
    const settings = await api.updateSettings({
      theme,
      closeToTray: els.sTray.checked,
      startWithWindows: els.sStartup.checked,
      singleWindow: els.sSingle.checked,
      autoRelayQuota: els.sAutoRelay.checked,
      perAccountDownloads: els.sPerAccountDownloads.checked,
      fingerprintSpoof: els.sFingerprintSpoof.checked,
      smartAssign: els.sSmartAssign.checked,
      restoreOpenAccounts: els.sRestoreOpen.checked,
      proxyPool: {
        enabled: els.sPoolOn.checked,
        mode: 'http',
        host: els.sPoolHost.value.trim(),
        port: Math.min(65535, Math.max(1, Number(els.sPoolPort.value) || 3010)),
        usernameTemplate: els.sPoolUsername.value.trim(),
        states: els.sPoolStates.value.trim(),
        cities: els.sPoolCities.value.trim(),
        ...(els.sPoolPassword.value ? { password: els.sPoolPassword.value } : {}),
      },
      sleepAfterMinutes: Math.min(240, Math.max(0, Number(els.sSleep.value) || 0)),
      maxOpenWindows: Math.min(16, Math.max(1, max)),
      downloadDir: els.sDownload.value.trim(),
    });
    state.themeSetting = settings.theme;
    state.savedSettingsTheme = settings.theme;
    applyTheme(settings.theme);
    toast('success', '设置已保存');
    closeModal(els.settingsModal, { keepTheme: true });
    await refresh();
  } catch (err) {
    toast('error', err.message);
  } finally {
    els.saveSettings.disabled = false;
  }
}

function applyTheme(theme) {
  const resolved = theme === 'system'
    ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
    : theme;
  document.documentElement.dataset.theme = resolved === 'light' ? 'light' : 'dark';
  state.themeSetting = theme;
}

/* ---------------- backup ---------------- */

function openPasswordModal(mode, filePath = '') {
  state.password = { mode, filePath };
  const isExport = mode === 'export';
  els.passwordTitle.textContent = isExport ? '导出加密备份' : '导入加密备份';
  els.passwordSub.textContent = isExport
    ? 'AES-256-GCM · 密码不会保存，请自行牢记'
    : '输入导出时设置的密码';
  els.passwordConfirmField.hidden = !isExport;
  els.passwordHint.textContent = isExport
    ? '备份包含账号配置、代理凭据与 Cookie，请和密码分开保管。'
    : '导入会以新账号形式追加，不会覆盖现有账号。';
  els.passwordSubmit.textContent = isExport ? '导出' : '导入';
  els.passwordError.hidden = true;
  els.passwordForm.reset();
  showModal(els.passwordModal);
  setTimeout(() => els.password.focus(), 60);
}

async function submitPassword(event) {
  event.preventDefault();
  const mode = state.password?.mode;
  const password = els.password.value;
  if (password.length < 8) {
    showPasswordError('密码至少需要 8 个字符');
    return;
  }
  if (mode === 'export' && password !== els.passwordConfirm.value) {
    showPasswordError('两次输入的密码不一致');
    return;
  }

  els.passwordSubmit.disabled = true;
  els.passwordSubmit.textContent = mode === 'export' ? '加密中…' : '导入中…';
  let importHold = false;
  try {
    // Flush the debounced renderer history first; the backup IPC reads/writes
    // the on-disk store and must see the latest messages in both directions.
    clearTimeout(chatHistoryTimer);
    chatHistoryTimer = null;
    await persistChatHistoryNow();
    if (mode === 'export') {
      const result = await api.exportBackup(password);
      if (!result) return;
      toast('success', `已导出 ${result.accounts} 个账号（${result.cookies} 条 Cookie）\n${result.filePath}`);
      closeModal(els.passwordModal);
    } else {
      chatHistoryHold += 1;
      importHold = true;
      const result = await api.importBackup(state.password.filePath, password);
      // The main process has already merged the remapped imported history into
      // its authoritative store and returns only the imported lists. Merge
      // those into the local mirror and advance the baseline by exactly the
      // same delta; any messages that arrived during the import stay dirty.
      const history = result.chatHistory;
      if (history && typeof history === 'object' && !Array.isArray(history)) {
        const activeKey = currentConvKey();
        for (const [key, list] of Object.entries(history)) {
          if (!Array.isArray(list) || !list.length) continue;
          if (key === activeKey) {
            state.chat.messages = chatHistorySync.mergeMessages(state.chat.messages, list);
            state.chat.started = state.chat.messages.length > 0;
            state.groupMessages[key] = state.chat.messages;
          } else {
            state.groupMessages[key] = chatHistorySync.mergeMessages(state.groupMessages[key], list);
          }
          persistedChatHistory[key] = chatHistorySync.mergeMessages(persistedChatHistory[key], list);
        }
      }
      toast('success', `已导入 ${result.imported} 个账号，恢复 ${result.cookiesRestored} 条 Cookie`);
      if (result.cookiesFailed) {
        toast('info', `${result.cookiesFailed} 条 Cookie 未能恢复，对应账号可能需要重新登录`);
      }
      closeModal(els.passwordModal);
      await refresh();
    }
  } catch (err) {
    showPasswordError(err.message);
  } finally {
    if (importHold) {
      chatHistoryHold = Math.max(0, chatHistoryHold - 1);
      clearTimeout(chatHistoryTimer);
      chatHistoryTimer = null;
      await persistChatHistoryNow();
    }
    els.passwordSubmit.disabled = false;
    els.passwordSubmit.textContent = mode === 'export' ? '导出' : '导入';
  }
}

function showPasswordError(message) {
  els.passwordError.textContent = message;
  els.passwordError.hidden = false;
  els.passwordError.style.animation = 'none';
  void els.passwordError.offsetWidth;
  els.passwordError.style.animation = '';
}

/* ---------------- confirm ---------------- */

function confirmDialog({ title, message, okText = '确认', danger = false, sub = '' }) {
  return new Promise((resolve) => {
    state.confirmResolver = resolve;
    els.confirmTitle.textContent = title;
    els.confirmSub.textContent = sub;
    els.confirmMessage.textContent = message;
    els.confirmOk.textContent = okText;
    els.confirmOk.className = `btn ${danger ? 'danger' : 'primary'}`;
    showModal(els.confirmModal);
  });
}

function settleConfirm(value) {
  const resolver = state.confirmResolver;
  state.confirmResolver = null;
  closeModal(els.confirmModal);
  if (resolver) resolver(value);
}

/* ---------------- modal plumbing ---------------- */

const modalKeys = {
  account: () => els.accountModal,
  settings: () => els.settingsModal,
  password: () => els.passwordModal,
  relay: () => els.relayModal,
  network: () => els.networkModal,
  'member-picker': () => els.memberPickerModal,
  confirm: () => els.confirmModal,
};

function showModal(layer) {
  layer.hidden = false;
  if (!state.modalStack.includes(layer)) state.modalStack.push(layer);
  requestAnimationFrame(() => layer.classList.add('open'));
  syncWorkspaceOverlay();
}

function syncWorkspaceOverlay() {
  if (!state.workspace) return;
  const overlay = Boolean(state.workspace.activeId) && state.modalStack.length > 0;
  api.setWorkspaceOverlay(overlay).catch(() => {});
}

function closeModal(layer, { keepTheme = false } = {}) {
  if (typeof layer === 'string') layer = modalKeys[layer] ? modalKeys[layer]() : null;
  if (!layer || layer.hidden) return;
  if (layer === els.confirmModal && state.confirmResolver) {
    const resolver = state.confirmResolver;
    state.confirmResolver = null;
    resolver(false);
  }
  if (layer === els.relayModal) resolveRelay(null);
  if (layer === els.settingsModal && !keepTheme && state.data) {
    applyTheme(state.data.settings.theme);
  }
  layer.classList.remove('open');
  state.modalStack = state.modalStack.filter((item) => item !== layer);
  setTimeout(() => {
    if (!layer.classList.contains('open')) layer.hidden = true;
  }, 190);
  setTimeout(syncWorkspaceOverlay, 200);
}

/* ---------------- Muse 创作 ---------------- */

const MUSE_MAX_REFS = 8;

function museAccounts() {
  return ((state.data && state.data.accounts) || []).filter((account) => account && account.kind !== 'agent');
}

function currentMuseAccount() {
  return museAccounts().find((account) => account.id === state.muse.accountId) || null;
}

function setMuseStatus(text, isError = false) {
  state.muse.status = text || '';
  state.muse.statusError = Boolean(isError);
  if (!els.museStatus) return;
  els.museStatus.textContent = state.muse.status || '就绪';
  els.museStatus.classList.toggle('error', state.muse.statusError);
}

function formatFileSize(bytes) {
  const size = Number(bytes) || 0;
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(size >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} B`;
}

function renderMusePage() {
  if (!els.museAccount) return;
  const accounts = museAccounts();
  const runtime = (state.data && state.data.runtime) || {};
  if (!accounts.some((account) => account.id === state.muse.accountId)) {
    const preferred = accounts.find((account) => runtime[account.id] && runtime[account.id].state !== 'sleeping')
      || accounts[0];
    state.muse.accountId = preferred ? preferred.id : '';
  }
  const options = accounts.length
    ? accounts.map((account) => {
      const rt = runtime[account.id];
      const suffix = rt ? (rt.state === 'sleeping' ? ' · 休眠中' : ' · 已打开') : ' · 未打开';
      return el('option', { value: account.id }, `${account.name}${suffix}`);
    })
    : [el('option', { value: '' }, '还没有可用账号')];
  els.museAccount.replaceChildren(...options);
  els.museAccount.value = state.muse.accountId;
  els.museAccount.disabled = state.muse.busy || !accounts.length;
  if (els.museOpenAccount) {
    const current = currentMuseAccount();
    const opened = Boolean(current && runtime[current.id] && runtime[current.id].state !== 'sleeping');
    els.museOpenAccount.disabled = state.muse.busy || !current;
    els.museOpenAccount.textContent = opened ? '聚焦账号页' : '打开账号页';
  }
  if (els.musePrompt) els.musePrompt.disabled = state.muse.busy;
  if (els.musePick) els.musePick.disabled = state.muse.busy || state.muse.refs.length >= MUSE_MAX_REFS;
  if (els.museSend) els.museSend.disabled = state.muse.busy || !accounts.length;
  if (els.museStop) els.museStop.hidden = !state.muse.busy;
  if (els.museRefCount) els.museRefCount.textContent = `${state.muse.refs.length} / ${MUSE_MAX_REFS}`;
  if (els.museRefList) {
    const chips = state.muse.refs.map((ref, index) => {
      const remove = el('button', {
        class: 'muse-ref-remove', type: 'button', title: `移除 ${ref.name}`, 'aria-label': `移除 ${ref.name}`,
      }, icon('x'));
      remove.addEventListener('click', () => {
        if (state.muse.busy) return;
        state.muse.refs.splice(index, 1);
        renderMusePage();
      });
      return el('div', { class: 'muse-ref-chip', title: ref.path || ref.name },
        el('span', { class: 'muse-ref-kind' }, ref.kind === 'video' ? '视频' : '图片'),
        el('span', { class: 'muse-ref-name' }, ref.name),
        el('span', { class: 'muse-ref-size' }, formatFileSize(ref.size)),
        remove,
      );
    });
    els.museRefList.replaceChildren(...chips);
  }
  if (els.museStatus) {
    els.museStatus.textContent = state.muse.status || '就绪';
    els.museStatus.classList.toggle('error', Boolean(state.muse.statusError));
  }
  renderMuseResult();
}

function renderMuseResult() {
  if (!els.museResultBody) return;
  const result = state.muse.result;
  if (els.museClearResult) els.museClearResult.hidden = state.muse.busy || !result;
  if (!result) {
    els.museResultBody.replaceChildren(el('p', { class: 'hint' }, '还没有生成结果。'));
    return;
  }
  const nodes = [];
  if (result.prompt) nodes.push(el('p', { class: 'muse-result-prompt' }, `提示词：${result.prompt}`));
  if (Array.isArray(result.references) && result.references.length) {
    nodes.push(el('div', { class: 'muse-result-refs' },
      ...result.references.map((ref) => el('span', { class: 'muse-result-ref' },
        `${ref.kind === 'video' ? '视频' : '图片'} · ${ref.name}`))));
  }
  if (result.ok) {
    if (result.text) nodes.push(el('div', { class: 'muse-result-text' }, result.text));
    const media = Array.isArray(result.media) ? result.media : [];
    if (media.length) nodes.push(el('div', { class: 'muse-result-media' }, ...mediaCardNodes(media)));
    if (!result.text && !media.length) nodes.push(el('p', { class: 'hint' }, 'Muse 没有返回文本或媒体。'));
  } else {
    nodes.push(el('p', { class: 'muse-result-error' }, result.error || '生成失败'));
  }
  els.museResultBody.replaceChildren(...nodes);
}

async function openMusePage() {
  if (state.workspace && state.workspace.activeId) await backToDashboard();
  showPane('muse');
  setUiPage('muse');
  renderMusePage();
}

async function pickMuseReferences() {
  if (state.muse.busy) return;
  try {
    const picked = await api.pickMuseReferences();
    if (!Array.isArray(picked) || !picked.length) return;
    const seen = new Set(state.muse.refs.map((ref) => String(ref.path).toLowerCase()));
    for (const ref of picked) {
      if (!ref || !ref.path) continue;
      const key = String(ref.path).toLowerCase();
      if (seen.has(key)) continue;
      if (state.muse.refs.length >= MUSE_MAX_REFS) {
        toast('info', `参考素材最多 ${MUSE_MAX_REFS} 个`);
        break;
      }
      seen.add(key);
      state.muse.refs.push({
        path: ref.path,
        name: ref.name || ref.path,
        size: ref.size || 0,
        kind: ref.kind === 'video' ? 'video' : 'image',
      });
    }
    renderMusePage();
  } catch (err) {
    toast('error', err.message);
  }
}

async function openMuseAccountPage() {
  const account = currentMuseAccount();
  if (!account) {
    toast('info', '请先添加 Muse 账号');
    return;
  }
  const runtime = (state.data && state.data.runtime) || {};
  try {
    if (runtime[account.id] && runtime[account.id].state !== 'sleeping') {
      await api.focusAccount(account.id);
    } else {
      await api.openAccount(account.id);
      setStatus(`正在打开 ${account.name}`);
    }
  } catch (err) {
    toast('error', err.message);
  }
}

async function sendMusePrompt() {
  if (state.muse.busy) return;
  const account = currentMuseAccount();
  if (!account) {
    toast('error', '还没有可用账号，请先添加 Muse 账号');
    return;
  }
  const prompt = (els.musePrompt && els.musePrompt.value ? els.musePrompt.value : '').trim();
  if (!prompt) {
    toast('error', '请输入提示词');
    if (els.musePrompt) els.musePrompt.focus();
    return;
  }
  const references = state.muse.refs.map((ref) => ref.path);
  const referenceInfo = state.muse.refs.map((ref) => ({ ...ref }));
  state.muse.busy = true;
  state.muse.result = null;
  setMuseStatus(references.length ? '正在附加参考素材并发送…' : '正在发送…');
  renderMusePage();
  try {
    const response = await api.museGenerate({ id: account.id, prompt, references });
    const result = response && response.result ? response.result : null;
    if (result && result.ok) {
      state.muse.result = {
        ok: true,
        prompt,
        references: referenceInfo,
        text: result.text || '',
        media: Array.isArray(result.media) ? result.media : [],
      };
      setMuseStatus(result.estimated ? '生成完成（回复为估算内容）' : '生成完成');
      toast('success', 'Muse 已完成生成');
    } else {
      const error = (result && result.error) || '没有收到回复';
      state.muse.result = { ok: false, prompt, references: referenceInfo, error };
      setMuseStatus(`生成失败：${error}`, true);
      toast('error', error);
    }
  } catch (err) {
    const error = (err && err.message) || '生成失败';
    state.muse.result = { ok: false, prompt, references: referenceInfo, error };
    setMuseStatus(`生成失败：${error}`, true);
    toast('error', error);
  } finally {
    state.muse.busy = false;
    renderMusePage();
  }
}

async function stopMuseGenerate() {
  const account = currentMuseAccount();
  if (!state.muse.busy || !account) return;
  setMuseStatus('正在停止…');
  renderMusePage();
  try {
    const response = await api.museStop(account.id);
    if (!response || !response.stopped) {
      toast('info', '当前没有可停止的生成（可能已经结束）');
    }
  } catch (err) {
    toast('error', err.message);
  }
}

/* ---------------- 无限画布 ---------------- */

let canvasSaveChain = Promise.resolve();

const CANVAS_NODE_KINDS = {
  image: { label: '图片生成', short: '图片', icon: 'canvas', runLabel: '生成图片', placeholder: '描述想让 Muse 生成的图片内容，例如：把参考图改成电影感海报，保留主体并换成极简背景。' },
  video: { label: '视频生成', short: '视频', icon: 'play', runLabel: '生成视频', placeholder: '描述想让 Muse 生成的视频内容，例如：让参考图中的主体缓慢转头，镜头轻微推进。' },
  text: { label: '文本节点', short: '文本', icon: 'edit', placeholder: '输入角色设定、分镜脚本或提示词补充…' },
  asset: { label: '参考素材', short: '素材', icon: 'upload', placeholder: '' },
};
const CANVAS_ASPECT_OPTIONS = [
  { value: 'auto', label: '自动画幅' },
  { value: '1:1', label: '1:1 方形' },
  { value: '16:9', label: '16:9 横屏' },
  { value: '9:16', label: '9:16 竖屏' },
  { value: '4:3', label: '4:3 横版' },
  { value: '3:4', label: '3:4 竖版' },
];
const CANVAS_DURATION_OPTIONS = [
  { value: 'auto', label: '自动时长' },
  { value: '5', label: '5 秒' },
  { value: '10', label: '10 秒' },
];
const CANVAS_GRID_SIZE = 24;

function canvasId(prefix) {
  const stamp = Date.now().toString(36);
  let random = '';
  while (random.length < 8) random += Math.random().toString(36).slice(2);
  return `${prefix}-${stamp}-${random.slice(0, 8)}`;
}

function canvasNodeKind(node) {
  return canvasLib.normalizeNodeKind(node && node.kind);
}

function canvasKindMeta(kind) {
  return CANVAS_NODE_KINDS[canvasLib.normalizeNodeKind(kind)] || CANVAS_NODE_KINDS.image;
}

function canvasIsGenerationNode(node) {
  const kind = canvasNodeKind(node);
  return kind === 'image' || kind === 'video';
}

function canvasIsTypingTarget(target) {
  return Boolean(target && (
    target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
    || target.tagName === 'SELECT' || target.isContentEditable
  ));
}

function canvasNodeById(id) {
  return state.canvas.nodes.find((node) => node && node.id === id) || null;
}

function canvasNodeEl(id) {
  if (!els.canvasNodes) return null;
  return els.canvasNodes.querySelector(`.canvas-node[data-id="${id}"]`);
}

function canvasViewportSize() {
  if (!els.canvasViewport) return { w: 0, h: 0 };
  return { w: els.canvasViewport.clientWidth || 0, h: els.canvasViewport.clientHeight || 0 };
}

function canvasScreenToWorld(clientX, clientY) {
  const rect = els.canvasViewport.getBoundingClientRect();
  const vp = state.canvas.viewport;
  return {
    x: (clientX - rect.left - vp.x) / (vp.scale || 1),
    y: (clientY - rect.top - vp.y) / (vp.scale || 1),
  };
}

function canvasWorldToScreen(x, y) {
  const vp = state.canvas.viewport;
  return { x: x * (vp.scale || 1) + vp.x, y: y * (vp.scale || 1) + vp.y };
}

function canvasNodeBox(node) {
  const nodeEl = canvasNodeEl(node.id);
  const w = nodeEl && nodeEl.offsetWidth ? nodeEl.offsetWidth : 320;
  const h = nodeEl && nodeEl.offsetHeight ? nodeEl.offsetHeight : 400;
  return { x: Number(node.x) || 0, y: Number(node.y) || 0, w, h };
}

function canvasOutputAnchor(from, fromMedia) {
  const nodeEl = canvasNodeEl(from.id);
  if (nodeEl && fromMedia) {
    const ports = nodeEl.querySelectorAll('.canvas-media-port');
    for (const port of ports) {
      if (port.dataset.media !== fromMedia) continue;
      const portRect = port.getBoundingClientRect();
      if (portRect.width <= 0 || portRect.height <= 0) continue;
      const nodeRect = nodeEl.getBoundingClientRect();
      const scale = state.canvas.viewport.scale || 1;
      return {
        x: (Number(from.x) || 0) + (portRect.left + portRect.width / 2 - nodeRect.left) / scale,
        y: (Number(from.y) || 0) + (portRect.top + portRect.height / 2 - nodeRect.top) / scale,
      };
    }
  }
  const box = canvasNodeBox(from);
  return { x: box.x + box.w, y: box.y + box.h / 2 };
}

function canvasEdgeGeometry(edge) {
  if (!edge) return null;
  const from = canvasNodeById(edge.from);
  const to = canvasNodeById(edge.to);
  if (!from || !to) return null;
  const anchor = canvasOutputAnchor(from, edge.fromMedia || '');
  const target = canvasNodeBox(to);
  return {
    x1: anchor.x,
    y1: anchor.y,
    x2: target.x,
    y2: target.y + target.h / 2,
  };
}

function canvasProgressDetail(payload) {
  if (!payload) return '';
  if (payload.phase === 'attached') return `已附加 ${payload.count || 0} 个参考素材，正在发送…`;
  if (payload.phase === 'sent') return '已发送，等待 Muse 回复…';
  if (payload.phase === 'streaming') return `Muse 正在生成… 已输出 ${payload.chars || 0} 字`;
  if (payload.phase === 'media') return `正在保存生成结果（${payload.count || 1} 个）…`;
  return '';
}

function isCanvasNodeRunning(nodeId) {
  const run = state.canvas.running[nodeId];
  return Boolean(run && run.active);
}

function canvasAccountBusy(accountId, exceptNodeId) {
  if (!accountId) return false;
  return Object.entries(state.canvas.running).some(([nodeId, run]) => (
    nodeId !== exceptNodeId && run && run.active && run.accountId === accountId
  ));
}

function canvasHasRunning() {
  return Object.entries(state.canvas.running).some(([, run]) => run && run.active);
}

function canvasAccountsSignature(accounts, runtime) {
  return accounts.map((account) => {
    const rt = runtime[account.id];
    return `${account.id}:${account.name}:${rt ? (rt.state || 'open') : ''}`;
  }).join('|');
}

/* ---- 撤销 / 重做 ---- */

function canvasHistory() {
  if (!state.canvas.history) state.canvas.history = new canvasLib.CanvasHistory(80);
  return state.canvas.history;
}

function canvasStructuralSnapshot() {
  return { nodes: state.canvas.nodes, edges: state.canvas.edges };
}

function recordCanvasHistory() {
  if (!state.canvas.loaded) return;
  canvasHistory().push(canvasStructuralSnapshot());
  updateCanvasHistoryButtons();
}

function updateCanvasHistoryButtons() {
  const history = canvasHistory();
  const busy = canvasHasRunning();
  if (els.canvasUndo) {
    els.canvasUndo.disabled = busy || !history.canUndo();
    els.canvasUndo.title = history.canUndo() ? '撤销 (Ctrl+Z)' : '没有可撤销的操作';
  }
  if (els.canvasRedo) {
    els.canvasRedo.disabled = busy || !history.canRedo();
    els.canvasRedo.title = history.canRedo() ? '重做 (Ctrl+Y)' : '没有可重做的操作';
  }
}

function restoreCanvasSnapshot(snapshot) {
  if (!snapshot) return;
  cancelCanvasConnect();
  closeCanvasContextMenu();
  state.canvas.nodes = (Array.isArray(snapshot.nodes) ? snapshot.nodes : [])
    .filter((node) => node && node.id)
    .map((node) => {
      const kind = canvasNodeKind(node);
      return {
        ...node,
        kind,
        output: canvasLib.normalizeOutput(kind, node.output),
        collapsed: Boolean(node.collapsed),
        references: Array.isArray(node.references) ? node.references : [],
        media: Array.isArray(node.media) ? node.media : [],
        status: node.status === 'done' || node.status === 'error' ? node.status : 'idle',
        text: typeof node.text === 'string' ? node.text : '',
        error: typeof node.error === 'string' ? node.error : '',
      };
    });
  state.canvas.edges = Array.isArray(snapshot.edges) ? snapshot.edges.map((edge) => ({ ...edge })) : [];
  state.canvas.selectedNodeIds = [];
  state.canvas.selectedEdgeId = '';
  renderCanvas();
  scheduleCanvasSave(120);
}

function undoCanvas() {
  if (!state.canvas.loaded) return;
  if (canvasHasRunning()) {
    toast('info', '有节点正在生成，暂不能撤销');
    return;
  }
  const previous = canvasHistory().undo(canvasStructuralSnapshot());
  if (!previous) return;
  restoreCanvasSnapshot(previous);
}

function redoCanvas() {
  if (!state.canvas.loaded) return;
  if (canvasHasRunning()) {
    toast('info', '有节点正在生成，暂不能重做');
    return;
  }
  const next = canvasHistory().redo(canvasStructuralSnapshot());
  if (!next) return;
  restoreCanvasSnapshot(next);
}

/* ---- 画布持久化 ---- */

function canvasSnapshot() {
  const c = state.canvas;
  return {
    version: 2,
    viewport: {
      x: Math.round(Number(c.viewport.x) || 0),
      y: Math.round(Number(c.viewport.y) || 0),
      scale: Math.round(canvasLib.clampScale(c.viewport.scale) * 1000) / 1000,
    },
    nodes: c.nodes.map((node) => {
      const kind = canvasNodeKind(node);
      return {
        id: node.id,
        kind,
        title: node.title || '',
        x: Math.round(Number(node.x) || 0),
        y: Math.round(Number(node.y) || 0),
        prompt: node.prompt || '',
        accountId: node.accountId || '',
        output: canvasLib.normalizeOutput(kind, node.output),
        collapsed: Boolean(node.collapsed),
        references: (Array.isArray(node.references) ? node.references : []).map((ref) => ({
          path: ref.path,
          name: ref.name || '',
          size: Number(ref.size) || 0,
          kind: ref.kind === 'video' ? 'video' : 'image',
        })),
        status: node.status === 'done' || node.status === 'error' ? node.status : 'idle',
        error: node.error || '',
        text: node.text || '',
        media: Array.isArray(node.media) ? node.media.map((item) => (item && typeof item === 'object' ? { ...item } : item)).filter(Boolean) : [],
        createdAt: Number(node.createdAt) || 0,
        updatedAt: Number(node.updatedAt) || 0,
      };
    }),
    edges: c.edges.map((edge) => ({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      ...(edge.fromMedia ? { fromMedia: edge.fromMedia } : {}),
    })),
  };
}

function scheduleCanvasSave(delayMs = 350) {
  if (!state.canvas.loaded) return;
  if (state.canvas.saveTimer) clearTimeout(state.canvas.saveTimer);
  state.canvas.saveTimer = setTimeout(() => {
    state.canvas.saveTimer = null;
    persistCanvasNow();
  }, delayMs);
}

function persistCanvasNow() {
  if (!state.canvas.loaded) return Promise.resolve();
  if (state.canvas.saveTimer) {
    clearTimeout(state.canvas.saveTimer);
    state.canvas.saveTimer = null;
  }
  const payload = canvasSnapshot();
  const seq = ++state.canvas.saveSeq;
  canvasSaveChain = canvasSaveChain
    .catch(() => {})
    .then(() => api.saveCanvas(payload))
    .then((saved) => {
      if (seq === state.canvas.saveSeq) state.canvas.saveErrorShown = false;
      return saved;
    })
    .catch((err) => {
      if (!state.canvas.saveErrorShown) {
        state.canvas.saveErrorShown = true;
        toast('error', `画布保存失败：${(err && err.message) || '未知错误'}`);
      }
      return null;
    });
  return canvasSaveChain;
}

async function ensureCanvasLoaded() {
  if (state.canvas.loaded || state.canvas.loading) return;
  state.canvas.loading = true;
  try {
    const data = await api.getCanvas();
    const vp = data && data.viewport && typeof data.viewport === 'object' ? data.viewport : {};
    const nodes = Array.isArray(data && data.nodes) ? data.nodes.filter((node) => node && typeof node === 'object' && node.id) : [];
    const nodeIds = new Set(nodes.map((node) => node.id));
    const edges = Array.isArray(data && data.edges)
      ? data.edges.filter((edge) => edge && typeof edge === 'object' && edge.id && nodeIds.has(edge.from) && nodeIds.has(edge.to))
      : [];
    state.canvas.nodes = nodes.map((node) => {
      const kind = canvasLib.normalizeNodeKind(node.kind);
      return {
        ...node,
        kind,
        output: canvasLib.normalizeOutput(kind, node.output),
        collapsed: node.collapsed === true,
        references: Array.isArray(node.references) ? node.references : [],
        media: Array.isArray(node.media) ? node.media : [],
        status: node.status === 'done' || node.status === 'error' ? node.status : 'idle',
        text: typeof node.text === 'string' ? node.text : '',
        error: typeof node.error === 'string' ? node.error : '',
      };
    });
    state.canvas.edges = edges;
    state.canvas.viewport = {
      x: Number.isFinite(Number(vp.x)) ? Number(vp.x) : 0,
      y: Number.isFinite(Number(vp.y)) ? Number(vp.y) : 0,
      scale: canvasLib.clampScale(vp.scale === undefined ? 1 : vp.scale),
    };
    state.canvas.history = new canvasLib.CanvasHistory(80);
    state.canvas.selectedNodeIds = [];
    state.canvas.selectedEdgeId = '';
    state.canvas.loaded = true;
  } catch (err) {
    toast('error', `读取画布失败：${(err && err.message) || '未知错误'}`);
  } finally {
    state.canvas.loading = false;
  }
}

async function openCanvasPage() {
  if (state.workspace && state.workspace.activeId) await backToDashboard();
  await ensureCanvasLoaded();
  if (!state.canvas.loaded) return;
  showPane('canvas');
  setUiPage('canvas');
  renderCanvas();
}

/* ---------------- Toonflow 官方工作台 ---------------- */

function setToonflowPaneStatus(message, isError) {
  const node = els.toonflowPaneStatus;
  if (!node) return;
  node.textContent = message;
  node.classList.toggle('tf-err', Boolean(isError));
}

async function openToonflowStudio(section) {
  const wanted = section === 'trumanMap' ? 'trumanMap' : 'home';
  const activeId = state.workspace && state.workspace.activeId;
  if (activeId && activeId !== 'toonflow-workspace') await backToDashboard();
  showPane('toonflow');
  setUiPage('toonflow');
  if (state.toonflow.opening) return;
  state.toonflow.opening = true;
  state.toonflow.section = wanted;
  state.toonflow.error = '';
  setToonflowPaneStatus(wanted === 'trumanMap'
    ? '正在打开 Toonflow 白模预演 TrumanMap…'
    : '正在打开 Toonflow 官方工作台（首页 / 项目 / 素材库 / 插件市场 / 白模预演）…');
  try {
    const result = await api.toonflowOpenStudio(wanted);
    if (result && result.smoke) {
      setToonflowPaneStatus('冒烟测试模式：不会启动 Toonflow 工作台，也不会提交任何生成。');
    } else if (result && result.external) {
      setToonflowPaneStatus('当前环境无法内嵌工作台，已在系统浏览器打开 Toonflow。');
      if (state.workspace && state.workspace.activeId === 'toonflow-workspace') await backToDashboard();
    } else {
      if (wanted === 'trumanMap' && result && result.sectionFocused === false) {
        toast('info', 'Toonflow 已打开，请在左侧导航点击「白模预演」');
      }
      setToonflowPaneStatus('Toonflow 工作台已打开。');
    }
  } catch (err) {
    if (state.workspace && state.workspace.activeId === 'toonflow-workspace') await backToDashboard();
    state.toonflow.error = (err && err.message) || '未知错误';
    setToonflowPaneStatus(`Toonflow 工作台打开失败：${state.toonflow.error}`, true);
    toast('error', `Toonflow 工作台打开失败：${state.toonflow.error}`);
  } finally {
    state.toonflow.opening = false;
  }
}

/* ---- 画布渲染 ---- */

function applyCanvasViewport() {
  const vp = state.canvas.viewport;
  const transform = `translate(${vp.x}px, ${vp.y}px) scale(${vp.scale})`;
  if (els.canvasNodes) els.canvasNodes.style.transform = transform;
  if (els.canvasEdges) els.canvasEdges.style.transform = transform;
  if (els.canvasZoomLabel) els.canvasZoomLabel.textContent = `${Math.round(vp.scale * 100)}%`;
  renderCanvasOverlay();
  renderCanvasGuides();
  renderCanvasMinimap();
}

function syncCanvasViewControls() {
  if (els.canvasSnapBtn) {
    els.canvasSnapBtn.classList.toggle('is-on', Boolean(state.canvas.snapToGrid));
    els.canvasSnapBtn.setAttribute('aria-pressed', state.canvas.snapToGrid ? 'true' : 'false');
  }
  if (els.canvasEdgesBtn) {
    els.canvasEdgesBtn.classList.toggle('is-on', state.canvas.showEdges);
    els.canvasEdgesBtn.setAttribute('aria-pressed', state.canvas.showEdges ? 'true' : 'false');
  }
  if (els.canvasMinimapBtn) {
    els.canvasMinimapBtn.classList.toggle('is-on', state.canvas.showMinimap);
    els.canvasMinimapBtn.setAttribute('aria-pressed', state.canvas.showMinimap ? 'true' : 'false');
  }
  if (els.canvasEdges) els.canvasEdges.style.display = state.canvas.showEdges ? '' : 'none';
  if (els.canvasMinimap) els.canvasMinimap.hidden = !state.canvas.showMinimap;
}

function renderCanvas() {
  if (!els.canvasNodes || !state.canvas.loaded) return;
  els.canvasEmpty.hidden = state.canvas.nodes.length > 0;
  // Drop stale selections that point at removed nodes/edges.
  const nodeIds = new Set(state.canvas.nodes.map((node) => node.id));
  state.canvas.selectedNodeIds = state.canvas.selectedNodeIds.filter((id) => nodeIds.has(id));
  if (!state.canvas.edges.some((edge) => edge.id === state.canvas.selectedEdgeId)) state.canvas.selectedEdgeId = '';
  els.canvasNodes.replaceChildren(...state.canvas.nodes.map((node) => buildCanvasNode(node)));
  syncCanvasViewControls();
  applyCanvasViewport();
  refreshCanvasAccounts();
  updateCanvasEdges();
  updateCanvasSelectionBar();
  updateCanvasHistoryButtons();
  if (state.canvas.searchOpen) renderCanvasSearchResults();
}

function updateCanvasEdges() {
  renderCanvasEdges();
  renderCanvasOverlay();
  if (!state.canvas.drag) renderCanvasMinimap();
}

function renderCanvasEdges() {
  const svg = els.canvasEdges;
  if (!svg) return;
  const defs = document.createElementNS(NS, 'defs');
  const makeMarker = (id, cls) => {
    const marker = document.createElementNS(NS, 'marker');
    marker.setAttribute('id', id);
    marker.setAttribute('viewBox', '0 0 10 10');
    marker.setAttribute('refX', '9');
    marker.setAttribute('refY', '5');
    marker.setAttribute('markerWidth', '7');
    marker.setAttribute('markerHeight', '7');
    marker.setAttribute('orient', 'auto-start-reverse');
    const arrow = document.createElementNS(NS, 'path');
    arrow.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
    arrow.setAttribute('class', cls);
    marker.append(arrow);
    return marker;
  };
  defs.append(makeMarker('canvas-arrow', 'canvas-arrow'), makeMarker('canvas-arrow-text', 'canvas-arrow canvas-arrow-text'));
  if (!state.canvas.showEdges) {
    svg.replaceChildren(defs);
    return;
  }
  const groups = [];
  for (const edge of state.canvas.edges) {
    const geo = canvasEdgeGeometry(edge);
    if (!geo) continue;
    const from = canvasNodeById(edge.from);
    const textEdge = from && canvasNodeKind(from) === 'text';
    const classes = ['canvas-edge'];
    if (textEdge) classes.push('text');
    if (edge.id === state.canvas.selectedEdgeId) classes.push('selected');
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', classes.join(' '));
    g.setAttribute('data-id', edge.id);
    g.setAttribute('data-kind', textEdge ? 'text' : 'media');
    const d = canvasLib.edgePath(geo.x1, geo.y1, geo.x2, geo.y2);
    const hit = document.createElementNS(NS, 'path');
    hit.setAttribute('d', d);
    hit.setAttribute('class', 'canvas-edge-hit');
    hit.addEventListener('pointerdown', (event) => event.stopPropagation());
    hit.addEventListener('click', (event) => {
      event.stopPropagation();
      selectCanvasEdge(edge.id);
    });
    const line = document.createElementNS(NS, 'path');
    line.setAttribute('d', d);
    line.setAttribute('class', 'canvas-edge-line');
    line.setAttribute('marker-end', textEdge ? 'url(#canvas-arrow-text)' : 'url(#canvas-arrow)');
    g.append(hit, line);
    groups.push(g);
  }
  svg.replaceChildren(defs, ...groups);
}

function renderCanvasOverlay() {
  const tools = els.canvasEdgeTools;
  if (tools) {
    const edge = state.canvas.showEdges
      ? state.canvas.edges.find((entry) => entry.id === state.canvas.selectedEdgeId)
      : null;
    const geo = edge ? canvasEdgeGeometry(edge) : null;
    if (!edge || !geo) {
      tools.replaceChildren();
      tools.hidden = true;
    } else {
      const mid = canvasLib.edgeMidpoint(geo.x1, geo.y1, geo.x2, geo.y2);
      const screen = canvasWorldToScreen(mid.x, mid.y);
      const from = canvasNodeById(edge.from);
      const deleteTitle = from && canvasNodeKind(from) === 'text' ? '删除文本连线' : '删除连线';
      const btn = el('button', {
        class: 'canvas-edge-delete',
        type: 'button',
        title: deleteTitle,
        'aria-label': deleteTitle,
      }, icon('x'));
      btn.addEventListener('pointerdown', (event) => event.stopPropagation());
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        removeCanvasEdge(edge.id);
      });
      btn.style.left = `${screen.x}px`;
      btn.style.top = `${screen.y}px`;
      tools.replaceChildren(btn);
      tools.hidden = false;
    }
  }
  renderCanvasTempPath();
}

function renderCanvasTempPath() {
  const path = els.canvasTempPath;
  if (!path) return;
  const connect = state.canvas.connect;
  if (!connect || !state.canvas.showEdges) {
    path.setAttribute('d', '');
    return;
  }
  const start = connect.startScreen;
  const end = connect.endScreen || start;
  path.setAttribute('d', canvasLib.edgePath(start.x, start.y, end.x, end.y));
}

function renderCanvasGuides() {
  const host = els.canvasGuides;
  if (!host) return;
  const drag = state.canvas.drag;
  const guides = drag && drag.guides ? drag.guides : null;
  if (!guides) {
    host.replaceChildren();
    host.hidden = true;
    return;
  }
  const size = canvasViewportSize();
  const lines = [];
  if (guides.v !== null && guides.v !== undefined && Number.isFinite(Number(guides.v))) {
    const screenX = canvasWorldToScreen(Number(guides.v), 0).x;
    lines.push(el('div', { class: 'canvas-guide canvas-guide-v', style: `left:${screenX.toFixed(1)}px; top:0; height:${size.h}px;` }));
  }
  if (guides.h !== null && guides.h !== undefined && Number.isFinite(Number(guides.h))) {
    const screenY = canvasWorldToScreen(0, Number(guides.h)).y;
    lines.push(el('div', { class: 'canvas-guide canvas-guide-h', style: `top:${screenY.toFixed(1)}px; left:0; width:${size.w}px;` }));
  }
  host.replaceChildren(...lines);
  host.hidden = lines.length === 0;
}

function renderCanvasMinimap() {
  const box = els.canvasMinimap;
  if (!box) return;
  box.hidden = !state.canvas.showMinimap || !state.canvas.nodes.length;
  if (box.hidden) {
    state.canvas.minimapView = null;
    return;
  }
  const width = box.clientWidth || 188;
  const height = box.clientHeight || 124;
  const vp = state.canvas.viewport;
  const size = canvasViewportSize();
  const boxes = state.canvas.nodes.map((node) => canvasNodeBox(node));
  const viewWorld = {
    x: -vp.x / (vp.scale || 1),
    y: -vp.y / (vp.scale || 1),
    w: size.w / (vp.scale || 1),
    h: size.h / (vp.scale || 1),
  };
  let minX = viewWorld.x;
  let minY = viewWorld.y;
  let maxX = viewWorld.x + viewWorld.w;
  let maxY = viewWorld.y + viewWorld.h;
  for (const b of boxes) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }
  const pad = Math.max(80, Math.round(Math.max(maxX - minX, maxY - minY) * 0.08));
  minX -= pad;
  minY -= pad;
  maxX += pad;
  maxY += pad;
  const spanW = Math.max(1, maxX - minX);
  const spanH = Math.max(1, maxY - minY);
  const scale = Math.min(width / spanW, height / spanH);
  const offX = (width - spanW * scale) / 2 - minX * scale;
  const offY = (height - spanH * scale) / 2 - minY * scale;
  state.canvas.minimapView = { scale, offX, offY };
  const children = [];
  state.canvas.nodes.forEach((node, index) => {
    const b = boxes[index];
    const kind = canvasNodeKind(node);
    children.push(el('div', {
      class: `canvas-minimap-node kind-${kind}`,
      style: `left:${(b.x * scale + offX).toFixed(1)}px; top:${(b.y * scale + offY).toFixed(1)}px; width:${Math.max(2, b.w * scale).toFixed(1)}px; height:${Math.max(2, b.h * scale).toFixed(1)}px;`,
    }));
  });
  children.push(el('div', {
    class: 'canvas-minimap-view',
    style: `left:${(viewWorld.x * scale + offX).toFixed(1)}px; top:${(viewWorld.y * scale + offY).toFixed(1)}px; width:${Math.max(4, viewWorld.w * scale).toFixed(1)}px; height:${Math.max(4, viewWorld.h * scale).toFixed(1)}px;`,
  }));
  box.replaceChildren(...children);
}

function jumpCanvasMinimap(event) {
  const box = els.canvasMinimap;
  const view = state.canvas.minimapView;
  if (!box || !view) return;
  const rect = box.getBoundingClientRect();
  const worldX = (event.clientX - rect.left - view.offX) / view.scale;
  const worldY = (event.clientY - rect.top - view.offY) / view.scale;
  const size = canvasViewportSize();
  const scale = state.canvas.viewport.scale || 1;
  state.canvas.viewport = {
    x: Math.round(size.w / 2 - worldX * scale),
    y: Math.round(size.h / 2 - worldY * scale),
    scale,
  };
  applyCanvasViewport();
  scheduleCanvasSave(250);
}

/* ---- 选择 ---- */

function isCanvasNodeSelected(id) {
  return state.canvas.selectedNodeIds.includes(id);
}

function updateCanvasSelectionClasses() {
  if (!els.canvasNodes) return;
  for (const nodeEl of els.canvasNodes.querySelectorAll('.canvas-node')) {
    nodeEl.classList.toggle('selected', isCanvasNodeSelected(nodeEl.dataset.id));
  }
}

function updateCanvasSelectionBar() {
  const bar = els.canvasSelectionBar;
  if (!bar) return;
  const count = state.canvas.selectedNodeIds.length;
  bar.hidden = count === 0 || state.canvas.searchOpen;
  if (els.canvasSelectionCount) els.canvasSelectionCount.textContent = `已选 ${count} 个节点`;
  const deleteBtn = $('#btn-canvas-sel-delete');
  if (deleteBtn) {
    const runningSelected = state.canvas.selectedNodeIds.some((id) => isCanvasNodeRunning(id));
    deleteBtn.disabled = runningSelected;
  }
}

function selectCanvasNodes(ids) {
  const valid = new Set(state.canvas.nodes.map((node) => node.id));
  const next = [];
  for (const id of Array.isArray(ids) ? ids : []) {
    if (valid.has(id) && !next.includes(id)) next.push(id);
  }
  state.canvas.selectedNodeIds = next;
  state.canvas.selectedEdgeId = '';
  updateCanvasSelectionClasses();
  updateCanvasSelectionBar();
  renderCanvasEdges();
  renderCanvasOverlay();
}

function selectCanvasNode(id, options = {}) {
  if (!canvasNodeById(id)) return;
  if (options.additive) {
    const current = new Set(state.canvas.selectedNodeIds);
    if (current.has(id)) current.delete(id);
    else current.add(id);
    selectCanvasNodes(Array.from(current));
    return;
  }
  selectCanvasNodes([id]);
}

function toggleCanvasNodeSelection(id) {
  selectCanvasNode(id, { additive: true });
}

function selectAllCanvasNodes() {
  selectCanvasNodes(state.canvas.nodes.map((node) => node.id));
}

function selectCanvasEdge(edgeId) {
  if (state.canvas.selectedEdgeId === edgeId && state.canvas.selectedNodeIds.length === 0) return;
  state.canvas.selectedNodeIds = [];
  state.canvas.selectedEdgeId = edgeId;
  updateCanvasSelectionClasses();
  updateCanvasSelectionBar();
  renderCanvasEdges();
  renderCanvasOverlay();
}

function clearCanvasSelection() {
  if (!state.canvas.selectedEdgeId && !state.canvas.selectedNodeIds.length) return;
  state.canvas.selectedNodeIds = [];
  state.canvas.selectedEdgeId = '';
  updateCanvasSelectionClasses();
  updateCanvasSelectionBar();
  renderCanvasEdges();
  renderCanvasOverlay();
}

/* ---- 节点渲染 ---- */

function bindCanvasHistoryField(field) {
  field.addEventListener('focus', () => {
    try {
      field._canvasBeforeEdit = JSON.stringify({ nodes: state.canvas.nodes, edges: state.canvas.edges });
    } catch {
      field._canvasBeforeEdit = '';
    }
  });
  field.addEventListener('blur', () => {
    const before = field._canvasBeforeEdit;
    field._canvasBeforeEdit = '';
    if (!before) return;
    try {
      const current = JSON.stringify({ nodes: state.canvas.nodes, edges: state.canvas.edges });
      if (before === current) return;
      if (state.canvas.history.push(JSON.parse(before))) updateCanvasHistoryButtons();
    } catch {
      // best effort
    }
  });
}

function buildCanvasNode(node) {
  const id = node.id;
  const kind = canvasNodeKind(node);
  const meta = canvasKindMeta(kind);
  const output = canvasLib.normalizeOutput(kind, node.output);
  if (!node.output) node.output = output;
  const nodeEl = el('article', {
    class: `canvas-node${node.collapsed ? ' collapsed' : ''}${isCanvasNodeSelected(id) ? ' selected' : ''}`,
    'data-id': id,
    'data-kind': kind,
    'data-status': node.status || 'idle',
    style: `left:${Math.round(Number(node.x) || 0)}px; top:${Math.round(Number(node.y) || 0)}px; z-index:${++state.canvas.zCounter}`,
  });

  const collapseBtn = el('button', {
    class: 'canvas-node-collapse',
    type: 'button',
    title: node.collapsed ? '展开节点' : '折叠节点',
    'aria-label': node.collapsed ? '展开节点' : '折叠节点',
    'aria-expanded': node.collapsed ? 'false' : 'true',
  }, icon('chevron'));
  collapseBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleCanvasNodeCollapse(id);
  });
  const grip = el('span', { class: 'canvas-node-grip', title: '拖动节点' }, icon('grip'));
  const kindBadge = el('span', { class: 'canvas-node-kind', title: meta.label }, icon(meta.icon), meta.short);
  const titleInput = el('input', {
    class: 'canvas-node-title',
    type: 'text',
    maxlength: '60',
    placeholder: meta.label,
    'aria-label': '节点标题',
  });
  titleInput.value = node.title || '';
  titleInput.addEventListener('input', () => {
    node.title = titleInput.value.slice(0, 60);
    scheduleCanvasSave(400);
  });
  bindCanvasHistoryField(titleInput);
  const moreBtn = el('button', {
    class: 'canvas-node-more',
    type: 'button',
    title: '节点操作',
    'aria-label': '节点操作',
  }, icon('dots'));
  moreBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    const rect = moreBtn.getBoundingClientRect();
    openCanvasNodeMenu(id, rect.left, rect.bottom + 4);
  });
  const deleteBtn = el('button', {
    class: 'canvas-node-del',
    type: 'button',
    title: '删除节点',
    'aria-label': '删除节点',
  }, icon('trash'));
  deleteBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    removeCanvasNode(id);
  });
  const head = el('header', { class: 'canvas-node-head' }, collapseBtn, grip, kindBadge, titleInput, moreBtn, deleteBtn);
  head.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    if (state.canvas.spaceDown) return;
    if (event.target.closest('button, input')) return;
    startCanvasNodeDrag(event, id);
  });

  const bodyChildren = [];
  if (kind === 'image' || kind === 'video') {
    const accountSelect = el('select', { class: 'canvas-node-account', 'aria-label': '选择用于生成的 Muse 账号' });
    accountSelect.addEventListener('change', () => {
      if (isCanvasNodeRunning(id)) return;
      node.accountId = accountSelect.value || '';
      node.updatedAt = Date.now();
      scheduleCanvasSave(200);
      refreshCanvasAccounts();
    });

    const aspectSelect = el('select', { class: 'canvas-node-aspect', 'aria-label': '输出画幅' });
    aspectSelect.replaceChildren(...CANVAS_ASPECT_OPTIONS.map((opt) => el('option', { value: opt.value }, opt.label)));
    aspectSelect.value = output.aspect;
    aspectSelect.addEventListener('change', () => {
      if (isCanvasNodeRunning(id)) return;
      node.output = { ...canvasLib.normalizeOutput(kind, node.output), aspect: aspectSelect.value };
      node.updatedAt = Date.now();
      scheduleCanvasSave(200);
    });
    const prefs = [el('label', { class: 'canvas-node-pref' }, el('span', {}, '输出画幅'), aspectSelect)];
    if (kind === 'video') {
      const durationSelect = el('select', { class: 'canvas-node-duration', 'aria-label': '视频时长' });
      durationSelect.replaceChildren(...CANVAS_DURATION_OPTIONS.map((opt) => el('option', { value: opt.value }, opt.label)));
      durationSelect.value = output.duration;
      durationSelect.addEventListener('change', () => {
        if (isCanvasNodeRunning(id)) return;
        node.output = { ...canvasLib.normalizeOutput(kind, node.output), duration: durationSelect.value };
        node.updatedAt = Date.now();
        scheduleCanvasSave(200);
      });
      prefs.push(el('label', { class: 'canvas-node-pref' }, el('span', {}, '视频时长'), durationSelect));
    }

    const promptEl = el('textarea', {
      class: 'canvas-node-prompt',
      rows: '3',
      maxlength: String(canvasLib.MAX_PROMPT),
      placeholder: meta.placeholder,
      'aria-label': '提示词',
    });
    promptEl.value = node.prompt || '';
    const promptCount = el('em', { class: 'canvas-node-count' }, `${promptEl.value.length} / ${canvasLib.MAX_PROMPT}`);
    promptEl.addEventListener('input', () => {
      node.prompt = promptEl.value.slice(0, canvasLib.MAX_PROMPT);
      promptCount.textContent = `${node.prompt.length} / ${canvasLib.MAX_PROMPT}`;
      scheduleCanvasSave(500);
    });
    promptEl.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        runCanvasNode(id);
      }
    });
    bindCanvasHistoryField(promptEl);

    const refCount = el('em', { class: 'canvas-node-ref-count' }, `0 / ${canvasLib.MAX_REFS}`);
    const pickBtn = el('button', {
      class: 'canvas-node-pick btn small ghost',
      type: 'button',
      title: '选择图片或视频作为参考素材',
    }, icon('plus'), '添加参考');
    pickBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      pickCanvasNodeReferences(id);
    });
    const refList = el('div', { class: 'canvas-node-ref-list' });
    const refsBlock = el('div', { class: 'canvas-node-refs' },
      el('div', { class: 'canvas-node-ref-head' },
        el('span', { class: 'canvas-node-label' }, '参考素材 ', refCount),
        pickBtn),
      refList);

    const statusEl = el('span', { class: 'canvas-node-status' }, '就绪');
    const stopBtn = el('button', { class: 'btn small danger ghost canvas-node-stop', type: 'button', hidden: true }, '停止');
    stopBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      stopCanvasNode(id);
    });
    const runBtn = el('button', { class: 'btn small primary canvas-node-run', type: 'button' }, icon('spark'), meta.runLabel);
    runBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      runCanvasNode(id);
    });
    const actions = el('div', { class: 'canvas-node-actions' }, statusEl, stopBtn, runBtn);

    const errorEl = el('div', { class: 'canvas-node-error', hidden: true });
    const resultEl = el('div', { class: 'canvas-node-result', hidden: true });

    bodyChildren.push(
      el('label', { class: 'canvas-node-label' }, '使用账号'),
      accountSelect,
      el('div', { class: `canvas-node-prefs${prefs.length === 1 ? ' single' : ''}` }, ...prefs),
      el('div', { class: 'canvas-node-label-row' },
        el('label', { class: 'canvas-node-label' }, '提示词'),
        promptCount),
      promptEl,
      refsBlock,
      actions,
      errorEl,
      resultEl,
    );
  } else if (kind === 'text') {
    const textArea = el('textarea', {
      class: 'canvas-node-text-edit',
      rows: '6',
      maxlength: '200000',
      placeholder: meta.placeholder,
      'aria-label': '文本内容',
    });
    textArea.value = node.text || '';
    const textCount = el('em', { class: 'canvas-node-text-count' }, `${textArea.value.length} 字`);
    textArea.addEventListener('input', () => {
      node.text = textArea.value.slice(0, 200000);
      textCount.textContent = `${node.text.length} 字`;
      scheduleCanvasSave(500);
    });
    bindCanvasHistoryField(textArea);
    bodyChildren.push(
      el('div', { class: 'canvas-node-label-row' },
        el('label', { class: 'canvas-node-label' }, '文本内容'),
        textCount),
      textArea,
      el('div', { class: 'canvas-node-tip' }, '把文本节点连线到图片 / 视频节点，这段文本会合并进下游提示词。'),
    );
  } else {
    const importBtn = el('button', {
      class: 'btn small ghost canvas-node-import canvas-node-pick',
      type: 'button',
      title: '导入本地图片或视频作为参考素材',
    }, icon('upload'), '导入素材');
    importBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      importCanvasNodeAssets(id);
    });
    const assetsEl = el('div', { class: 'canvas-node-media canvas-node-assets' });
    bodyChildren.push(
      el('div', { class: 'canvas-node-ref-head' },
        el('span', { class: 'canvas-node-label' }, '素材库'),
        importBtn),
      el('div', { class: 'canvas-node-tip' }, '导入本地图片或视频，连线到生成节点即可作为参考素材。'),
      assetsEl,
    );
  }

  const body = el('div', { class: 'canvas-node-body' }, ...bodyChildren);

  const portIn = canvasIsGenerationNode(node)
    ? el('span', { class: 'canvas-port canvas-port-in', title: '从上游节点连线到这里，作为参考素材或提示词补充' })
    : null;
  const outTitle = kind === 'text'
    ? '拖到生成节点，把文本合并进提示词'
    : (kind === 'asset' ? '拖到生成节点，把素材作为参考素材' : '拖到其他生成节点，把生成结果作为参考素材');
  const portOut = el('button', {
    class: 'canvas-port canvas-port-out',
    type: 'button',
    title: outTitle,
    'aria-label': '拖出连线',
  });
  portOut.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    startCanvasConnect(event, id, '');
  });
  portOut.addEventListener('click', (event) => event.stopPropagation());

  nodeEl.append(head, body);
  if (portIn) nodeEl.append(portIn);
  nodeEl.append(portOut);

  // Capture phase: selection happens before header drag starts.
  nodeEl.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    bringCanvasNodeToFront(id);
    if (state.canvas.spaceDown) return;
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    if (additive) {
      toggleCanvasNodeSelection(id);
      return;
    }
    if (!isCanvasNodeSelected(id)) selectCanvasNode(id);
  }, true);
  nodeEl.addEventListener('contextmenu', (event) => {
    if (event.target.closest('input, textarea')) return;
    event.preventDefault();
    event.stopPropagation();
    if (!isCanvasNodeSelected(id)) selectCanvasNode(id);
    openCanvasNodeMenu(id, event.clientX, event.clientY);
  });
  return nodeEl;
}

function renderCanvasNodeRefs(node, nodeEl) {
  const info = canvasLib.collectNodeReferences(node, state.canvas.edges, state.canvas.nodes);
  const countEl = nodeEl.querySelector('.canvas-node-ref-count');
  if (countEl) {
    countEl.textContent = `${info.tokens.length} / ${canvasLib.MAX_REFS}`;
    countEl.classList.toggle('over', info.overflow);
  }
  const listEl = nodeEl.querySelector('.canvas-node-ref-list');
  if (listEl) {
    const running = isCanvasNodeRunning(node.id);
    const rows = [];
    for (const item of info.manualItems) {
      const remove = el('button', {
        class: 'canvas-ref-remove',
        type: 'button',
        title: `移除 ${item.name}`,
        'aria-label': `移除 ${item.name}`,
      }, icon('x'));
      remove.disabled = running;
      remove.addEventListener('click', (event) => {
        event.stopPropagation();
        removeCanvasManualRef(node.id, item.token);
      });
      rows.push(el('span', { class: 'canvas-ref-chip', title: item.token },
        el('span', { class: 'canvas-ref-kind' }, item.kind === 'video' ? '视频' : '图片'),
        el('span', { class: 'canvas-ref-name' }, item.name),
        remove));
    }
    for (const link of info.linked) {
      const names = link.refs.map((ref) => ref.name).join('、');
      const cut = el('button', {
        class: 'canvas-ref-remove',
        type: 'button',
        title: `断开与「${link.fromTitle}」的连线`,
        'aria-label': `断开与「${link.fromTitle}」的连线`,
      }, icon('x'));
      cut.addEventListener('click', (event) => {
        event.stopPropagation();
        removeCanvasEdge(link.edgeId);
      });
      rows.push(el('span', {
        class: `canvas-ref-linked${link.missing ? ' missing' : ''}`,
        title: names || '来源节点还没有可用的本地图片或视频',
      },
        el('span', { class: 'canvas-ref-link-mark' }, '连线'),
        el('span', { class: 'canvas-ref-name' }, `来自「${link.fromTitle}」${link.missing ? ' · 暂无可用图片/视频' : ` · ${names}`}`),
        cut));
    }
    for (const link of info.textLinked) {
      const cut = el('button', {
        class: 'canvas-ref-remove',
        type: 'button',
        title: `断开与「${link.fromTitle}」的文本连线`,
        'aria-label': `断开与「${link.fromTitle}」的文本连线`,
      }, icon('x'));
      cut.addEventListener('click', (event) => {
        event.stopPropagation();
        removeCanvasEdge(link.edgeId);
      });
      const compact = link.text.replace(/\s+/g, ' ').trim();
      const snippet = compact.length > 26 ? `${compact.slice(0, 26)}…` : compact;
      rows.push(el('span', {
        class: `canvas-ref-linked text${link.missing ? ' missing' : ''}`,
        title: link.text || '来源文本节点还没有内容',
      },
        el('span', { class: 'canvas-ref-link-mark' }, '文本'),
        el('span', { class: 'canvas-ref-name' }, `来自「${link.fromTitle}」${link.missing ? ' · 暂无文本内容' : ` · ${snippet}`}`),
        cut));
    }
    if (info.overflow) {
      rows.push(el('div', { class: 'canvas-ref-warning' }, `已连接 ${info.tokens.length} 个参考素材，超过 ${canvasLib.MAX_REFS} 个上限，请移除部分后再生成。`));
    } else if (info.missingEdges.length) {
      rows.push(el('div', { class: 'canvas-ref-warning' }, '有连线的来源节点还没有生成可用的本地图片或视频。'));
    }
    if (info.missingTextEdges.length) {
      rows.push(el('div', { class: 'canvas-ref-warning' }, '有连线的文本节点还没有填写内容。'));
    }
    listEl.replaceChildren(...rows);
  }
  return info;
}

function buildCanvasMediaList(node, media, options = {}) {
  const wrap = el('div', { class: options.className || 'canvas-node-media' });
  const items = [];
  media.forEach((item, index) => {
    if (!item || typeof item !== 'object') return;
    const cards = mediaCardNodes([item]).filter(Boolean);
    const token = canvasLib.mediaReferenceToken(item);
    if (!cards.length && !token) return;
    const itemEl = el('div', { class: 'canvas-media-item', 'data-index': String(index) });
    itemEl.append(...cards);
    if (token) {
      const port = el('button', {
        class: 'canvas-media-port',
        type: 'button',
        title: '拖出连线：只把这一项作为下游参考素材',
        'aria-label': '拖出单项连线',
      });
      port.dataset.media = token;
      port.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        startCanvasConnect(event, node.id, token);
      });
      port.addEventListener('click', (event) => event.stopPropagation());
      itemEl.append(port);
    }
    if (typeof options.onRemove === 'function') {
      const remove = el('button', {
        class: 'canvas-media-remove',
        type: 'button',
        title: '移除素材',
        'aria-label': '移除素材',
      }, icon('x'));
      remove.addEventListener('click', (event) => {
        event.stopPropagation();
        options.onRemove(index);
      });
      itemEl.append(remove);
    }
    items.push(itemEl);
  });
  wrap.append(...items);
  return wrap;
}

function renderCanvasNodeResult(node, nodeEl) {
  if (!canvasIsGenerationNode(node)) return;
  const box = nodeEl.querySelector('.canvas-node-result');
  if (!box) return;
  const media = Array.isArray(node.media) ? node.media : [];
  const text = typeof node.text === 'string' ? node.text : '';
  const sig = `${node.status}|${text}|${media.map((item) => `${item && item.kind}:${item && (item.src || item.poster || '')}`).join('|')}`;
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  if (!text && !media.length) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  box.hidden = false;
  const children = [];
  if (text) children.push(el('div', { class: 'canvas-node-text' }, text));
  if (media.length) children.push(buildCanvasMediaList(node, media, { className: 'canvas-node-media' }));
  box.replaceChildren(...children);
}

function renderCanvasNodeAssets(node, nodeEl) {
  const box = nodeEl.querySelector('.canvas-node-assets');
  if (!box) return;
  const media = Array.isArray(node.media) ? node.media : [];
  const sig = media.map((item) => `${item && item.kind}:${item && (item.src || item.poster || '')}`).join('|');
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  if (!media.length) {
    box.replaceChildren(el('div', { class: 'canvas-node-empty-hint' }, '还没有素材，点击「导入素材」选择本地图片或视频。'));
    return;
  }
  const list = buildCanvasMediaList(node, media, {
    className: 'canvas-node-media canvas-node-assets',
    onRemove: (index) => removeCanvasNodeMediaAt(node.id, index),
  });
  box.replaceChildren(...Array.from(list.childNodes));
}

function updateCanvasNodeStatus(nodeId) {
  const node = canvasNodeById(nodeId);
  const nodeEl = canvasNodeEl(nodeId);
  if (!node || !nodeEl) return;
  const statusEl = nodeEl.querySelector('.canvas-node-status');
  if (!statusEl) return;
  const run = state.canvas.running[nodeId];
  const running = Boolean(run && run.active);
  let text = '就绪';
  let cls = '';
  if (running) {
    text = run.stopping ? '正在停止…' : (run.detail || '正在生成…');
    cls = 'running';
  } else if (node.status === 'done') {
    text = '已完成';
    cls = 'done';
  } else if (node.status === 'error') {
    text = '生成失败';
    cls = 'error';
  }
  statusEl.textContent = text;
  statusEl.className = `canvas-node-status${cls ? ` ${cls}` : ''}`;
}

function updateCanvasNodeControls(node, nodeEl) {
  const kind = canvasNodeKind(node);
  const titleInput = nodeEl.querySelector('.canvas-node-title');
  if (titleInput) titleInput.disabled = false;
  if (kind === 'text') return;
  if (kind === 'asset') {
    renderCanvasNodeAssets(node, nodeEl);
    return;
  }
  const accounts = museAccounts();
  const runtime = (state.data && state.data.runtime) || {};
  const run = state.canvas.running[node.id];
  const running = Boolean(run && run.active);

  const select = nodeEl.querySelector('.canvas-node-account');
  if (select) {
    const sig = canvasAccountsSignature(accounts, runtime);
    if (select.dataset.sig !== sig) {
      const options = accounts.length
        ? accounts.map((account) => {
          const rt = runtime[account.id];
          const suffix = rt ? (rt.state === 'sleeping' ? ' · 休眠中' : ' · 已打开') : ' · 未打开';
          return el('option', { value: account.id }, `${account.name}${suffix}`);
        })
        : [el('option', { value: '' }, '还没有可用账号')];
      select.replaceChildren(...options);
      select.dataset.sig = sig;
    }
    if (!node.accountId || !accounts.some((account) => account.id === node.accountId)) {
      const preferred = canvasLib.pickDefaultAccountId(accounts, runtime);
      if ((preferred || '') !== (node.accountId || '')) {
        node.accountId = preferred || '';
        scheduleCanvasSave(500);
      }
    }
    if (select.value !== node.accountId) select.value = node.accountId;
    select.disabled = running || !accounts.length;
  }

  if (titleInput) titleInput.disabled = running;
  const promptEl = nodeEl.querySelector('.canvas-node-prompt');
  if (promptEl) promptEl.disabled = running;
  const aspectSelect = nodeEl.querySelector('.canvas-node-aspect');
  if (aspectSelect) aspectSelect.disabled = running;
  const durationSelect = nodeEl.querySelector('.canvas-node-duration');
  if (durationSelect) durationSelect.disabled = running;

  const info = renderCanvasNodeRefs(node, nodeEl);
  const busyElsewhere = !running && Boolean(node.accountId) && canvasAccountBusy(node.accountId, node.id);
  const pickBtn = nodeEl.querySelector('.canvas-node-pick');
  if (pickBtn) pickBtn.disabled = running || info.tokens.length >= canvasLib.MAX_REFS;
  const runBtn = nodeEl.querySelector('.canvas-node-run');
  if (runBtn) {
    runBtn.hidden = running;
    runBtn.disabled = running || !accounts.length || !node.accountId || busyElsewhere;
    runBtn.title = busyElsewhere ? '该账号正在生成其他节点，请稍候' : '';
  }
  const stopBtn = nodeEl.querySelector('.canvas-node-stop');
  if (stopBtn) {
    stopBtn.hidden = !running;
    stopBtn.disabled = Boolean(run && run.stopping);
  }
  const deleteBtn = nodeEl.querySelector('.canvas-node-del');
  if (deleteBtn) deleteBtn.disabled = running;

  nodeEl.classList.toggle('running', running);
  nodeEl.classList.toggle('error', !running && node.status === 'error');
  nodeEl.dataset.status = running ? 'running' : (node.status || 'idle');
  const errEl = nodeEl.querySelector('.canvas-node-error');
  if (errEl) {
    const message = !running && node.status === 'error' ? (node.error || '生成失败') : '';
    errEl.hidden = !message;
    errEl.textContent = message;
  }
  updateCanvasNodeStatus(node.id);
  renderCanvasNodeResult(node, nodeEl);
}

function refreshCanvasNode(nodeId) {
  const node = canvasNodeById(nodeId);
  const nodeEl = canvasNodeEl(nodeId);
  if (!node || !nodeEl) return;
  updateCanvasNodeControls(node, nodeEl);
}

function refreshCanvasAccounts() {
  if (!state.canvas.loaded || !els.canvasNodes) return;
  for (const node of state.canvas.nodes) {
    const nodeEl = canvasNodeEl(node.id);
    if (nodeEl) updateCanvasNodeControls(node, nodeEl);
  }
}

/* ---- 画布节点 / 连线操作 ---- */

function bringCanvasNodeToFront(nodeId) {
  const nodeEl = canvasNodeEl(nodeId);
  if (!nodeEl) return;
  state.canvas.zCounter += 1;
  nodeEl.style.zIndex = String(state.canvas.zCounter);
}

function addCanvasNode(options = {}) {
  if (!state.canvas.loaded) return null;
  if (state.canvas.nodes.length >= canvasLib.MAX_NODES) {
    toast('info', `画布节点最多 ${canvasLib.MAX_NODES} 个`);
    return null;
  }
  const kind = canvasLib.normalizeNodeKind(options.kind);
  const size = canvasViewportSize();
  const vp = state.canvas.viewport;
  const hasExplicit = options && Number.isFinite(Number(options.x)) && Number.isFinite(Number(options.y));
  const count = state.canvas.nodes.length;
  const offset = (count % 6) * 26;
  const worldCenter = { x: (size.w / 2 - vp.x) / (vp.scale || 1), y: (size.h / 2 - vp.y) / (vp.scale || 1) };
  const now = Date.now();
  const node = {
    id: canvasId('node'),
    kind,
    title: typeof options.title === 'string' ? options.title.slice(0, 60) : '',
    x: Math.round(hasExplicit ? Number(options.x) : worldCenter.x - 160 + offset),
    y: Math.round(hasExplicit ? Number(options.y) : worldCenter.y - 180 + offset),
    prompt: '',
    accountId: '',
    output: { aspect: 'auto', duration: 'auto' },
    collapsed: false,
    references: [],
    status: 'idle',
    error: '',
    text: '',
    media: [],
    createdAt: now,
    updatedAt: now,
  };
  if (options && options.noHistory !== true) recordCanvasHistory();
  state.canvas.nodes.push(node);
  els.canvasEmpty.hidden = true;
  const nodeEl = buildCanvasNode(node);
  els.canvasNodes.append(nodeEl);
  refreshCanvasNode(node.id);
  if (options && options.select !== false) selectCanvasNode(node.id);
  updateCanvasEdges();
  scheduleCanvasSave(150);
  const focusEl = kind === 'text' ? nodeEl.querySelector('.canvas-node-text-edit') : nodeEl.querySelector('.canvas-node-prompt');
  if (focusEl) {
    try { focusEl.focus({ preventScroll: true }); } catch { focusEl.focus(); }
  }
  return node;
}

function createCanvasNodeQuick(kind, point) {
  const node = addCanvasNode({ ...(point || {}), kind });
  if (node && kind === 'asset') importCanvasNodeAssets(node.id);
  return node;
}

function deleteCanvasNodes(ids) {
  const set = new Set(Array.isArray(ids) ? ids : []);
  const targets = state.canvas.nodes.filter((node) => set.has(node.id));
  if (!targets.length) return;
  if (targets.some((node) => isCanvasNodeRunning(node.id))) {
    toast('info', '有节点正在生成，请先停止再删除');
    return;
  }
  if (state.canvas.connect && set.has(state.canvas.connect.fromId)) cancelCanvasConnect();
  recordCanvasHistory();
  state.canvas.nodes = state.canvas.nodes.filter((node) => !set.has(node.id));
  state.canvas.edges = state.canvas.edges.filter((edge) => !set.has(edge.from) && !set.has(edge.to));
  state.canvas.selectedNodeIds = state.canvas.selectedNodeIds.filter((id) => !set.has(id));
  if (!state.canvas.edges.some((edge) => edge.id === state.canvas.selectedEdgeId)) state.canvas.selectedEdgeId = '';
  renderCanvas();
  scheduleCanvasSave(150);
}

async function removeCanvasNode(nodeId) {
  deleteCanvasNodes([nodeId]);
}

function removeSelectedCanvasNodes() {
  if (state.canvas.selectedNodeIds.length) {
    deleteCanvasNodes(state.canvas.selectedNodeIds.slice());
    return;
  }
  if (state.canvas.selectedEdgeId) removeCanvasEdge(state.canvas.selectedEdgeId);
}

async function clearCanvasBoard() {
  if (!state.canvas.loaded) return;
  if (canvasHasRunning()) {
    toast('info', '有节点正在生成，请先停止后再清空画布');
    return;
  }
  const nodeCount = state.canvas.nodes.length;
  const edgeCount = state.canvas.edges.length;
  if (!nodeCount && !edgeCount) {
    toast('info', '画布已经是空的');
    return;
  }
  const ok = await confirmDialog({
    title: '清空画布？',
    message: `将删除 ${nodeCount} 个节点和 ${edgeCount} 条连线。已生成的本地媒体文件会保留在媒体目录中，重新打开账号仍可在对话里找到。`,
    okText: '清空画布',
    danger: true,
  });
  if (!ok) return;
  recordCanvasHistory();
  state.canvas.nodes = [];
  state.canvas.edges = [];
  state.canvas.selectedNodeIds = [];
  state.canvas.selectedEdgeId = '';
  state.canvas.viewport = { x: 0, y: 0, scale: 1 };
  renderCanvas();
  scheduleCanvasSave(0);
}

function removeCanvasManualRef(nodeId, token) {
  const node = canvasNodeById(nodeId);
  if (!node || isCanvasNodeRunning(nodeId)) return;
  const key = String(token || '').toLowerCase();
  const before = (Array.isArray(node.references) ? node.references : []).length;
  const next = (Array.isArray(node.references) ? node.references : [])
    .filter((ref) => !(ref && String(ref.path || '').toLowerCase() === key));
  if (next.length === before) return;
  recordCanvasHistory();
  node.references = next;
  node.updatedAt = Date.now();
  refreshCanvasNode(nodeId);
  updateCanvasEdges();
  scheduleCanvasSave(150);
}

async function pickCanvasNodeReferences(nodeId) {
  const node = canvasNodeById(nodeId);
  if (!node || isCanvasNodeRunning(nodeId)) return;
  if (!canvasIsGenerationNode(node)) return;
  const info = canvasLib.collectNodeReferences(node, state.canvas.edges, state.canvas.nodes);
  if (info.tokens.length >= canvasLib.MAX_REFS) {
    toast('info', `参考素材最多 ${canvasLib.MAX_REFS} 个`);
    return;
  }
  try {
    const picked = await api.pickMuseReferences();
    if (!Array.isArray(picked) || !picked.length) return;
    const target = canvasNodeById(nodeId);
    if (!target || isCanvasNodeRunning(nodeId)) return;
    const current = canvasLib.collectNodeReferences(target, state.canvas.edges, state.canvas.nodes);
    const seen = new Set(current.tokens.map((token) => String(token).toLowerCase()));
    let count = current.tokens.length;
    const additions = [];
    for (const ref of picked) {
      if (!ref || !ref.path) continue;
      const key = String(ref.path).toLowerCase();
      if (seen.has(key)) continue;
      if (count >= canvasLib.MAX_REFS) {
        toast('info', `参考素材最多 ${canvasLib.MAX_REFS} 个`);
        break;
      }
      seen.add(key);
      count += 1;
      additions.push({
        path: ref.path,
        name: ref.name || ref.path,
        size: Number(ref.size) || 0,
        kind: ref.kind === 'video' ? 'video' : 'image',
      });
    }
    if (!additions.length) return;
    recordCanvasHistory();
    if (!Array.isArray(target.references)) target.references = [];
    target.references.push(...additions);
    target.updatedAt = Date.now();
    refreshCanvasNode(nodeId);
    updateCanvasEdges();
    scheduleCanvasSave(150);
  } catch (err) {
    toast('error', (err && err.message) || '选择参考素材失败');
  }
}

async function importCanvasNodeAssets(nodeId) {
  const node = canvasNodeById(nodeId);
  if (!node || canvasNodeKind(node) !== 'asset') return;
  const currentCount = Array.isArray(node.media) ? node.media.length : 0;
  if (currentCount >= canvasLib.MAX_NODE_MEDIA) {
    toast('info', `每个素材节点最多 ${canvasLib.MAX_NODE_MEDIA} 个素材`);
    return;
  }
  try {
    const picked = await api.pickMuseReferences();
    if (!Array.isArray(picked) || !picked.length) return;
    const target = canvasNodeById(nodeId);
    if (!target) return;
    const room = canvasLib.MAX_NODE_MEDIA - (Array.isArray(target.media) ? target.media.length : 0);
    if (room <= 0) {
      toast('info', `每个素材节点最多 ${canvasLib.MAX_NODE_MEDIA} 个素材`);
      return;
    }
    const paths = picked.map((ref) => (ref && ref.path ? ref.path : '')).filter(Boolean).slice(0, room);
    if (!paths.length) return;
    const imported = await api.importCanvasMedia(paths);
    const items = (Array.isArray(imported) ? imported : []).filter((item) => item
      && (item.kind === 'image' || item.kind === 'video') && typeof item.src === 'string' && item.src);
    if (!items.length) return;
    const live = canvasNodeById(nodeId);
    if (!live) return;
    if (!Array.isArray(live.media)) live.media = [];
    const seenSrc = new Set(live.media.map((item) => String((item && item.src) || '').toLowerCase()));
    const additions = [];
    for (const item of items) {
      if (live.media.length + additions.length >= canvasLib.MAX_NODE_MEDIA) break;
      const key = item.src.toLowerCase();
      if (seenSrc.has(key)) continue;
      seenSrc.add(key);
      additions.push({
        kind: item.kind,
        src: item.src,
        name: item.name || '',
      });
    }
    if (!additions.length) return;
    recordCanvasHistory();
    live.media.push(...additions);
    live.status = 'done';
    live.error = '';
    live.updatedAt = Date.now();
    refreshCanvasNode(nodeId);
    updateCanvasEdges();
    scheduleCanvasSave(150);
  } catch (err) {
    toast('error', (err && err.message) || '导入素材失败');
  }
}

function removeCanvasNodeMediaAt(nodeId, index) {
  const node = canvasNodeById(nodeId);
  if (!node || !Array.isArray(node.media)) return;
  if (!Number.isInteger(index) || index < 0 || index >= node.media.length) return;
  recordCanvasHistory();
  node.media.splice(index, 1);
  if (!node.media.length) node.status = 'idle';
  node.updatedAt = Date.now();
  const nodeEl = canvasNodeEl(nodeId);
  if (nodeEl) {
    const box = nodeEl.querySelector('.canvas-node-assets');
    if (box) box.dataset.sig = '';
  }
  refreshCanvasNode(nodeId);
  updateCanvasEdges();
  scheduleCanvasSave(150);
}

function addCanvasEdge(fromId, toId, fromMedia = '') {
  if (!fromId || !toId || fromId === toId) return null;
  const from = canvasNodeById(fromId);
  const to = canvasNodeById(toId);
  if (!from || !to) return null;
  if (!canvasIsGenerationNode(to)) {
    toast('info', `只能连线到图片 / 视频生成节点，「${canvasKindMeta(canvasNodeKind(to)).label}」不支持作为连线目标`);
    return null;
  }
  let mediaToken = '';
  if (fromMedia && canvasNodeKind(from) !== 'text') {
    const items = Array.isArray(from.media) ? from.media : [];
    const matched = items.find((item) => item && item.src === fromMedia && canvasLib.mediaReferenceToken(item));
    if (!matched) {
      toast('info', '来源素材已失效，无法只连接这一项');
      return null;
    }
    mediaToken = fromMedia;
  }
  const exists = state.canvas.edges.some((edge) => (
    edge.from === fromId && edge.to === toId
    && String(edge.fromMedia || '').toLowerCase() === mediaToken.toLowerCase()
  ));
  if (exists) {
    toast('info', '这两个节点已经连接');
    return null;
  }
  recordCanvasHistory();
  const edge = { id: canvasId('edge'), from: fromId, to: toId, ...(mediaToken ? { fromMedia: mediaToken } : {}) };
  state.canvas.edges.push(edge);
  renderCanvasEdges();
  renderCanvasOverlay();
  refreshCanvasNode(toId);
  updateCanvasEdges();
  scheduleCanvasSave(150);
  return edge;
}

function removeCanvasEdge(edgeId) {
  const edge = state.canvas.edges.find((entry) => entry.id === edgeId);
  if (!edge) return;
  recordCanvasHistory();
  state.canvas.edges = state.canvas.edges.filter((entry) => entry.id !== edgeId);
  if (state.canvas.selectedEdgeId === edgeId) state.canvas.selectedEdgeId = '';
  renderCanvasEdges();
  renderCanvasOverlay();
  refreshCanvasNode(edge.to);
  updateCanvasEdges();
  scheduleCanvasSave(150);
}

/* ---- 复制 / 粘贴 / 自动排版 / 节点操作 ---- */

function copySelectedCanvasNodes() {
  const ids = state.canvas.selectedNodeIds.slice();
  if (!ids.length) return false;
  const set = new Set(ids);
  const nodes = state.canvas.nodes
    .filter((node) => set.has(node.id))
    .map((node) => JSON.parse(JSON.stringify(node)));
  const edges = state.canvas.edges
    .filter((edge) => set.has(edge.from) && set.has(edge.to))
    .map((edge) => ({ ...edge }));
  state.canvas.clipboard = { nodes, edges };
  return true;
}

function pasteCanvasClipboard(offset = 40) {
  const clip = state.canvas.clipboard;
  if (!clip || !Array.isArray(clip.nodes) || !clip.nodes.length) return [];
  if (state.canvas.nodes.length + clip.nodes.length > canvasLib.MAX_NODES) {
    toast('info', `画布节点最多 ${canvasLib.MAX_NODES} 个`);
    return [];
  }
  recordCanvasHistory();
  const idMap = new Map();
  const now = Date.now();
  const created = [];
  for (const source of clip.nodes) {
    if (!source || !source.id) continue;
    const kind = canvasNodeKind(source);
    const id = canvasId('node');
    idMap.set(source.id, id);
    const copy = JSON.parse(JSON.stringify(source));
    const node = {
      ...copy,
      id,
      kind,
      x: Math.round((Number(source.x) || 0) + offset),
      y: Math.round((Number(source.y) || 0) + offset),
      references: Array.isArray(source.references) ? JSON.parse(JSON.stringify(source.references)) : [],
      output: canvasLib.normalizeOutput(kind, source.output),
      collapsed: Boolean(source.collapsed),
      status: kind === 'text' || kind === 'asset' ? 'done' : 'idle',
      error: '',
      text: kind === 'text' ? (source.text || '') : '',
      media: kind === 'asset' && Array.isArray(source.media) ? JSON.parse(JSON.stringify(source.media)) : [],
      createdAt: now,
      updatedAt: now,
    };
    state.canvas.nodes.push(node);
    created.push(node);
  }
  if (!created.length) return [];
  const byOldId = new Map();
  for (const source of clip.nodes) if (source && source.id) byOldId.set(source.id, source);
  for (const edge of Array.isArray(clip.edges) ? clip.edges : []) {
    if (!edge || !idMap.has(edge.from) || !idMap.has(edge.to)) continue;
    // Generation-node copies do not carry generated results, so a per-media
    // edge from such a source would be dangling; only keep it when copied
    // source media actually contains that token.
    if (edge.fromMedia) {
      const original = byOldId.get(edge.from);
      const sourceKind = canvasNodeKind(original);
      const sourceMedia = sourceKind === 'asset' && Array.isArray(original && original.media) ? original.media : [];
      if (!sourceMedia.some((item) => item && item.src === edge.fromMedia)) continue;
    }
    state.canvas.edges.push({
      id: canvasId('edge'),
      from: idMap.get(edge.from),
      to: idMap.get(edge.to),
      ...(edge.fromMedia ? { fromMedia: edge.fromMedia } : {}),
    });
  }
  renderCanvas();
  selectCanvasNodes(created.map((node) => node.id));
  scheduleCanvasSave(150);
  return created;
}

function duplicateSelectedCanvasNodes() {
  if (!state.canvas.selectedNodeIds.length) return;
  if (state.canvas.selectedNodeIds.some((id) => isCanvasNodeRunning(id))) {
    toast('info', '有节点正在生成，暂不能创建副本');
    return;
  }
  if (!copySelectedCanvasNodes()) return;
  pasteCanvasClipboard(40);
}

function toggleCanvasNodeCollapse(nodeId) {
  const node = canvasNodeById(nodeId);
  if (!node) return;
  recordCanvasHistory();
  node.collapsed = !node.collapsed;
  node.updatedAt = Date.now();
  const nodeEl = canvasNodeEl(nodeId);
  if (nodeEl) {
    nodeEl.classList.toggle('collapsed', node.collapsed);
    const btn = nodeEl.querySelector('.canvas-node-collapse');
    if (btn) {
      btn.title = node.collapsed ? '展开节点' : '折叠节点';
      btn.setAttribute('aria-label', btn.title);
      btn.setAttribute('aria-expanded', node.collapsed ? 'false' : 'true');
    }
  }
  updateCanvasEdges();
  scheduleCanvasSave(150);
}

function arrangeCanvasBoard() {
  if (!state.canvas.loaded) return;
  if (!state.canvas.nodes.length) {
    toast('info', '画布上还没有节点');
    return;
  }
  recordCanvasHistory();
  const sizes = {};
  for (const node of state.canvas.nodes) {
    const box = canvasNodeBox(node);
    sizes[node.id] = { w: box.w, h: box.h };
  }
  const positions = canvasLib.arrangeCanvas(state.canvas.nodes, state.canvas.edges, {
    sizeOf: (node) => sizes[node.id],
    gapX: 100,
    gapY: 40,
  });
  let minX = Infinity;
  let minY = Infinity;
  for (const node of state.canvas.nodes) {
    minX = Math.min(minX, Number(node.x) || 0);
    minY = Math.min(minY, Number(node.y) || 0);
  }
  if (!Number.isFinite(minX)) minX = 0;
  if (!Number.isFinite(minY)) minY = 0;
  const now = Date.now();
  for (const node of state.canvas.nodes) {
    const position = positions[node.id];
    if (!position) continue;
    node.x = Math.round(minX + position.x);
    node.y = Math.round(minY + position.y);
    node.updatedAt = now;
    const nodeEl = canvasNodeEl(node.id);
    if (nodeEl) {
      nodeEl.style.left = `${node.x}px`;
      nodeEl.style.top = `${node.y}px`;
    }
  }
  updateCanvasEdges();
  fitCanvasView();
  scheduleCanvasSave(150);
  toast('info', '已按连线依赖自动排版');
}

/* ---- 画布生成（只走已登录 Muse 账号的 muse:generate） ---- */

async function runCanvasNode(nodeId) {
  const node = canvasNodeById(nodeId);
  if (!node || isCanvasNodeRunning(nodeId)) return;
  if (!canvasIsGenerationNode(node)) return;
  const nodeEl = canvasNodeEl(nodeId);
  const info = canvasLib.collectNodeReferences(node, state.canvas.edges, state.canvas.nodes);
  if (info.overflow) {
    toast('error', `参考素材最多 ${canvasLib.MAX_REFS} 个，请减少连线或移除部分素材`);
    return;
  }
  if (info.missingEdges.length) {
    const titles = [...new Set(info.missingEdges.map((entry) => entry.fromTitle))].join('、');
    toast('error', `连线的来源节点「${titles}」还没有可用的本地图片或视频`);
    return;
  }
  if (info.missingTextEdges.length) {
    const titles = [...new Set(info.missingTextEdges.map((entry) => entry.fromTitle))].join('、');
    toast('error', `连线的文本节点「${titles}」还没有填写内容`);
    return;
  }
  const basePrompt = String(node.prompt || '').replace(/\u0000/g, '').trim();
  const hasLinkedText = info.textLinked.some((link) => link.text && link.text.trim());
  if (!basePrompt && !hasLinkedText) {
    toast('error', '请输入提示词');
    const promptEl = nodeEl && nodeEl.querySelector('.canvas-node-prompt');
    if (promptEl) promptEl.focus();
    return;
  }
  if (String(node.prompt || '').length > canvasLib.MAX_PROMPT) {
    toast('error', `提示词不能超过 ${canvasLib.MAX_PROMPT} 字`);
    return;
  }
  const prompt = canvasLib.composeMusePrompt(node, info);
  if (!prompt) {
    toast('error', '请输入提示词');
    return;
  }
  const accounts = museAccounts();
  if (!accounts.length) {
    toast('error', '还没有可用账号，请先添加 Muse 账号');
    return;
  }
  let account = accounts.find((entry) => entry.id === node.accountId) || null;
  if (!account) {
    const runtime = (state.data && state.data.runtime) || {};
    const fallbackId = canvasLib.pickDefaultAccountId(accounts, runtime);
    account = accounts.find((entry) => entry.id === fallbackId) || null;
    if (account) node.accountId = account.id;
  }
  if (!account) {
    toast('error', '请选择用于生成的 Muse 账号');
    return;
  }
  if (canvasAccountBusy(account.id, nodeId)) {
    toast('info', `账号「${account.name}」正在生成其他节点，请稍候或先停止`);
    return;
  }
  const tokens = info.tokens;
  if (!node.title) {
    const compact = (basePrompt || node.prompt || '').replace(/\s+/g, ' ').trim();
    node.title = compact.length > 18 ? `${compact.slice(0, 18)}…` : compact;
    const titleInput = nodeEl && nodeEl.querySelector('.canvas-node-title');
    if (titleInput) titleInput.value = node.title;
  }
  const run = {
    accountId: account.id,
    active: true,
    detail: tokens.length ? `正在附加 ${tokens.length} 个参考素材并发送…` : '正在发送…',
    stopping: false,
    startedAt: Date.now(),
  };
  state.canvas.running[nodeId] = run;
  node.status = 'idle';
  node.error = '';
  node.updatedAt = Date.now();
  refreshCanvasAccounts();
  updateCanvasHistoryButtons();
  scheduleCanvasSave(300);
  try {
    const response = await api.museGenerate({ id: account.id, prompt, references: tokens });
    const result = response && response.result ? response.result : null;
    if (result && result.ok) {
      node.status = 'done';
      node.error = '';
      node.text = typeof result.text === 'string' ? result.text : '';
      node.media = Array.isArray(result.media) ? result.media : [];
      node.updatedAt = Date.now();
      toast('success', result.estimated ? '节点生成完成（回复为估算内容）' : '节点生成完成');
    } else {
      const error = (result && result.error) || '没有收到回复';
      node.status = 'error';
      node.error = error;
      node.updatedAt = Date.now();
      toast('error', error);
    }
  } catch (err) {
    const error = (err && err.message) || '生成失败';
    node.status = 'error';
    node.error = error;
    node.updatedAt = Date.now();
    toast('error', error);
  } finally {
    delete state.canvas.running[nodeId];
    refreshCanvasAccounts();
    updateCanvasEdges();
    updateCanvasHistoryButtons();
    scheduleCanvasSave(0);
  }
}

async function stopCanvasNode(nodeId) {
  const run = state.canvas.running[nodeId];
  if (!run || !run.active || run.stopping) return;
  run.stopping = true;
  run.detail = '正在停止…';
  refreshCanvasNode(nodeId);
  try {
    const response = await api.museStop(run.accountId);
    if ((!response || !response.stopped) && state.canvas.running[nodeId] === run) {
      run.stopping = false;
      run.detail = '未找到停止按钮，生成仍在继续…';
      refreshCanvasNode(nodeId);
      toast('info', '当前没有可停止的生成（可能已经结束）');
    }
  } catch (err) {
    if (state.canvas.running[nodeId] === run) {
      run.stopping = false;
      run.detail = '停止失败，生成仍在继续…';
      refreshCanvasNode(nodeId);
    }
    toast('error', (err && err.message) || '停止失败');
  }
}

/* ---- 画布交互：平移 / 缩放 / 拖动 / 对齐 / 连线 ---- */

function zoomCanvasBy(factor) {
  const size = canvasViewportSize();
  const anchor = { x: size.w / 2, y: size.h / 2 };
  state.canvas.viewport = canvasLib.zoomViewport(state.canvas.viewport, factor, anchor);
  applyCanvasViewport();
  scheduleCanvasSave(250);
}

function fitCanvasView() {
  if (!state.canvas.nodes.length) {
    state.canvas.viewport = { x: 0, y: 0, scale: 1 };
    applyCanvasViewport();
    scheduleCanvasSave(0);
    toast('info', '画布上还没有节点');
    return;
  }
  const boxes = state.canvas.nodes.map((node) => canvasNodeBox(node));
  const size = canvasViewportSize();
  const next = canvasLib.fitViewport(boxes, size, 72);
  if (next) state.canvas.viewport = next;
  applyCanvasViewport();
  scheduleCanvasSave(150);
}

function focusCanvasNode(nodeId) {
  const node = canvasNodeById(nodeId);
  if (!node) return;
  selectCanvasNode(nodeId);
  const box = canvasNodeBox(node);
  const size = canvasViewportSize();
  const scale = canvasLib.clampScale(state.canvas.viewport.scale || 1);
  state.canvas.viewport = {
    x: Math.round(size.w / 2 - (box.x + box.w / 2) * scale),
    y: Math.round(size.h / 2 - (box.y + box.h / 2) * scale),
    scale,
  };
  applyCanvasViewport();
  scheduleCanvasSave(200);
  const nodeEl = canvasNodeEl(nodeId);
  if (nodeEl) {
    nodeEl.classList.add('flash');
    setTimeout(() => nodeEl.classList.remove('flash'), 700);
  }
}

function toggleCanvasSnap() {
  state.canvas.snapToGrid = !state.canvas.snapToGrid;
  syncCanvasViewControls();
  scheduleCanvasSave(200);
  toast('info', state.canvas.snapToGrid ? '已开启网格吸附（24px）' : '已关闭网格吸附');
}

function toggleCanvasEdgesVisibility() {
  state.canvas.showEdges = !state.canvas.showEdges;
  syncCanvasViewControls();
  renderCanvasEdges();
  renderCanvasOverlay();
  scheduleCanvasSave(200);
}

function toggleCanvasMinimap() {
  state.canvas.showMinimap = !state.canvas.showMinimap;
  syncCanvasViewControls();
  renderCanvasMinimap();
  scheduleCanvasSave(200);
}

function setCanvasSpacePan(active) {
  const next = Boolean(active);
  if (state.canvas.spaceDown === next) return;
  state.canvas.spaceDown = next;
  if (els.canvasViewport) els.canvasViewport.classList.toggle('space-pan', next);
}

function startCanvasPan(event) {
  const vp = state.canvas.viewport;
  state.canvas.pan = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    originX: vp.x,
    originY: vp.y,
    moved: false,
    clearOnEnd: event.button === 0 && !state.canvas.spaceDown,
  };
  if (!state.canvas.spaceDown) clearCanvasSelection();
  els.canvasViewport.classList.add('panning');
  try { els.canvasViewport.focus({ preventScroll: true }); } catch { /* ignore */ }
  window.addEventListener('pointermove', onCanvasPanMove);
  window.addEventListener('pointerup', onCanvasPanEnd);
  window.addEventListener('pointercancel', onCanvasPanEnd);
}

function onCanvasPanMove(event) {
  const pan = state.canvas.pan;
  if (!pan || event.pointerId !== pan.pointerId) return;
  const dx = event.clientX - pan.startX;
  const dy = event.clientY - pan.startY;
  if (!pan.moved && Math.abs(dx) + Math.abs(dy) < 2) return;
  pan.moved = true;
  state.canvas.viewport = {
    x: Math.round(pan.originX + dx),
    y: Math.round(pan.originY + dy),
    scale: state.canvas.viewport.scale,
  };
  applyCanvasViewport();
}

function onCanvasPanEnd() {
  const pan = state.canvas.pan;
  if (!pan) return;
  window.removeEventListener('pointermove', onCanvasPanMove);
  window.removeEventListener('pointerup', onCanvasPanEnd);
  window.removeEventListener('pointercancel', onCanvasPanEnd);
  els.canvasViewport.classList.remove('panning');
  state.canvas.pan = null;
  if (pan.moved) scheduleCanvasSave(200);
  else if (pan.clearOnEnd) clearCanvasSelection();
}

function startCanvasNodeDrag(event, nodeId) {
  const node = canvasNodeById(nodeId);
  if (!node || state.canvas.spaceDown) return;
  event.preventDefault();
  event.stopPropagation();
  bringCanvasNodeToFront(nodeId);
  if (!isCanvasNodeSelected(nodeId)) selectCanvasNode(nodeId);
  const memberIds = state.canvas.selectedNodeIds.includes(nodeId) ? state.canvas.selectedNodeIds.slice() : [nodeId];
  const members = memberIds
    .map((id) => canvasNodeById(id))
    .filter(Boolean)
    .map((entry) => ({ id: entry.id, originX: Number(entry.x) || 0, originY: Number(entry.y) || 0 }));
  if (!members.some((entry) => entry.id === nodeId)) members.push({ id: nodeId, originX: Number(node.x) || 0, originY: Number(node.y) || 0 });
  state.canvas.drag = {
    nodeId,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    originX: Number(node.x) || 0,
    originY: Number(node.y) || 0,
    scale: state.canvas.viewport.scale || 1,
    members,
    before: JSON.stringify({ nodes: state.canvas.nodes, edges: state.canvas.edges }),
    guides: null,
    moved: false,
  };
  const nodeEl = canvasNodeEl(nodeId);
  if (nodeEl) nodeEl.classList.add('dragging');
  els.canvasViewport.classList.add('dragging-node');
  window.addEventListener('pointermove', onCanvasDragMove);
  window.addEventListener('pointerup', onCanvasDragEnd);
  window.addEventListener('pointercancel', onCanvasDragEnd);
  try { els.canvasViewport.focus({ preventScroll: true }); } catch { /* ignore */ }
}

function onCanvasDragMove(event) {
  const drag = state.canvas.drag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  const primary = drag.members.find((entry) => entry.id === drag.nodeId) || drag.members[0];
  const memberIds = new Set(drag.members.map((entry) => entry.id));
  let dx = (event.clientX - drag.startX) / drag.scale;
  let dy = (event.clientY - drag.startY) / drag.scale;
  const primaryNode = canvasNodeById(drag.nodeId);
  const primaryEl = canvasNodeEl(drag.nodeId);
  const width = primaryEl && primaryEl.offsetWidth ? primaryEl.offsetWidth : 320;
  const height = primaryEl && primaryEl.offsetHeight ? primaryEl.offsetHeight : 400;
  const others = state.canvas.nodes
    .filter((node) => !memberIds.has(node.id))
    .map((node) => canvasNodeBox(node));
  const threshold = 6 / (drag.scale || 1);
  const rawBox = { x: primary.originX + dx, y: primary.originY + dy, w: width, h: height };
  const snap = canvasLib.snapToBoxes(rawBox, others, { threshold });
  dx += snap.dx;
  dy += snap.dy;
  if (state.canvas.snapToGrid) {
    if (snap.guideV === null) dx = Math.round(rawBox.x / CANVAS_GRID_SIZE) * CANVAS_GRID_SIZE - primary.originX;
    if (snap.guideH === null) dy = Math.round(rawBox.y / CANVAS_GRID_SIZE) * CANVAS_GRID_SIZE - primary.originY;
  }
  drag.guides = { v: snap.guideV, h: snap.guideH };
  for (const member of drag.members) {
    const node = canvasNodeById(member.id);
    if (!node) continue;
    node.x = Math.round(member.originX + dx);
    node.y = Math.round(member.originY + dy);
    const nodeEl = canvasNodeEl(member.id);
    if (nodeEl) {
      nodeEl.style.left = `${node.x}px`;
      nodeEl.style.top = `${node.y}px`;
    }
  }
  if (primaryNode) drag.moved = true;
  renderCanvasEdges();
  renderCanvasOverlay();
  renderCanvasGuides();
  renderCanvasMinimap();
}

function onCanvasDragEnd() {
  const drag = state.canvas.drag;
  if (!drag) return;
  window.removeEventListener('pointermove', onCanvasDragMove);
  window.removeEventListener('pointerup', onCanvasDragEnd);
  window.removeEventListener('pointercancel', onCanvasDragEnd);
  const nodeEl = canvasNodeEl(drag.nodeId);
  if (nodeEl) nodeEl.classList.remove('dragging');
  els.canvasViewport.classList.remove('dragging-node');
  state.canvas.drag = null;
  renderCanvasGuides();
  try {
    const current = JSON.stringify({ nodes: state.canvas.nodes, edges: state.canvas.edges });
    if (drag.before && drag.before !== current) {
      state.canvas.history.push(JSON.parse(drag.before));
      const now = Date.now();
      for (const member of drag.members) {
        const node = canvasNodeById(member.id);
        if (node) node.updatedAt = now;
      }
      updateCanvasHistoryButtons();
      scheduleCanvasSave(150);
    }
  } catch {
    // ignore history errors
  }
  renderCanvasEdges();
  renderCanvasOverlay();
  renderCanvasMinimap();
}

function startCanvasConnect(event, fromId, fromMedia = '') {
  const from = canvasNodeById(fromId);
  if (!from) return;
  event.preventDefault();
  event.stopPropagation();
  bringCanvasNodeToFront(fromId);
  const viewportRect = els.canvasViewport.getBoundingClientRect();
  const portEl = event.currentTarget && event.currentTarget.getBoundingClientRect ? event.currentTarget : null;
  let startScreen;
  if (portEl) {
    const portRect = portEl.getBoundingClientRect();
    startScreen = {
      x: portRect.left + portRect.width / 2 - viewportRect.left,
      y: portRect.top + portRect.height / 2 - viewportRect.top,
    };
  } else {
    const anchor = canvasOutputAnchor(from, fromMedia);
    startScreen = canvasWorldToScreen(anchor.x, anchor.y);
  }
  state.canvas.connect = {
    fromId,
    fromMedia: fromMedia || '',
    pointerId: event.pointerId,
    startScreen,
    endScreen: startScreen,
    hoveredId: '',
  };
  els.canvasViewport.classList.add('connecting');
  const fromEl = canvasNodeEl(fromId);
  if (fromEl) fromEl.classList.add('connect-source');
  renderCanvasTempPath();
  window.addEventListener('pointermove', onCanvasConnectMove);
  window.addEventListener('pointerup', onCanvasConnectUp);
  window.addEventListener('pointercancel', cancelCanvasConnect);
}

function canvasConnectTargetAt(clientX, clientY, fromId) {
  const hoverEl = document.elementFromPoint(clientX, clientY);
  const nodeEl = hoverEl && hoverEl.closest ? hoverEl.closest('.canvas-node') : null;
  const targetId = nodeEl && nodeEl.dataset.id && nodeEl.dataset.id !== fromId ? nodeEl.dataset.id : '';
  if (!targetId) return { targetId: '', nodeEl: null };
  const target = canvasNodeById(targetId);
  if (!target || !canvasIsGenerationNode(target)) return { targetId: '', nodeEl: null };
  return { targetId, nodeEl };
}

function onCanvasConnectMove(event) {
  const connect = state.canvas.connect;
  if (!connect || event.pointerId !== connect.pointerId) return;
  const rect = els.canvasViewport.getBoundingClientRect();
  connect.endScreen = { x: event.clientX - rect.left, y: event.clientY - rect.top };
  const { targetId } = canvasConnectTargetAt(event.clientX, event.clientY, connect.fromId);
  if (connect.hoveredId !== targetId) {
    if (connect.hoveredId) {
      const prev = canvasNodeEl(connect.hoveredId);
      if (prev) prev.classList.remove('connect-target');
    }
    connect.hoveredId = targetId;
    if (targetId) {
      const next = canvasNodeEl(targetId);
      if (next) next.classList.add('connect-target');
    }
  }
  renderCanvasTempPath();
}

function onCanvasConnectUp(event) {
  const connect = state.canvas.connect;
  if (!connect) return;
  const { targetId } = canvasConnectTargetAt(event.clientX, event.clientY, connect.fromId);
  const fromId = connect.fromId;
  const fromMedia = connect.fromMedia || '';
  cancelCanvasConnect();
  if (targetId) addCanvasEdge(fromId, targetId, fromMedia);
}

function cancelCanvasConnect() {
  const connect = state.canvas.connect;
  window.removeEventListener('pointermove', onCanvasConnectMove);
  window.removeEventListener('pointerup', onCanvasConnectUp);
  window.removeEventListener('pointercancel', cancelCanvasConnect);
  if (els.canvasViewport) els.canvasViewport.classList.remove('connecting');
  if (els.canvasNodes) {
    for (const nodeEl of els.canvasNodes.querySelectorAll('.connect-target, .connect-source')) {
      nodeEl.classList.remove('connect-target', 'connect-source');
    }
  }
  state.canvas.connect = null;
  renderCanvasTempPath();
  if (connect && connect.fromId) {
    const fromEl = canvasNodeEl(connect.fromId);
    if (fromEl) fromEl.classList.remove('connect-source');
  }
}

/* ---- 创建菜单 / 右键菜单 / 搜索 ---- */

function positionCanvasAddMenu() {
  const menu = els.canvasAddMenu;
  if (!menu || menu.hidden) return;
  const wrap = menu.parentElement;
  if (!wrap) return;
  menu.style.left = '';
  menu.style.top = '';
  menu.style.bottom = '';
  const wrapRect = wrap.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  const margin = 8;
  if (menuRect.right > window.innerWidth - margin) {
    const shift = Math.min(0, window.innerWidth - margin - menuRect.right);
    const nextLeft = Math.max(margin - wrapRect.left, menuRect.left - wrapRect.left + shift);
    menu.style.left = `${Math.round(nextLeft)}px`;
  } else if (menuRect.left < margin) {
    menu.style.left = `${Math.round(margin - wrapRect.left)}px`;
  }
  if (menuRect.bottom > window.innerHeight - margin && wrapRect.top - 6 - menuRect.height >= margin) {
    menu.style.top = 'auto';
    menu.style.bottom = 'calc(100% + 6px)';
  }
}

function toggleCanvasAddMenu(force) {
  const menu = els.canvasAddMenu;
  if (!menu) return;
  const open = typeof force === 'boolean' ? force : menu.hidden;
  menu.hidden = !open;
  if (open) positionCanvasAddMenu();
  state.canvas.addMenuOpen = open;
  const btn = $('#btn-canvas-add');
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function closeCanvasAddMenu() {
  const menu = els.canvasAddMenu;
  if (!menu || menu.hidden) {
    state.canvas.addMenuOpen = false;
    return;
  }
  menu.hidden = true;
  state.canvas.addMenuOpen = false;
  const btn = $('#btn-canvas-add');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function openCanvasContextMenu(items, clientX, clientY) {
  const menu = els.canvasContextMenu;
  if (!menu) return;
  const buttons = [];
  for (const item of items) {
    if (!item) continue;
    if (item.separator) {
      buttons.push(el('div', { class: 'canvas-menu-sep' }));
      continue;
    }
    const btn = el('button', {
      class: `canvas-menu-item${item.danger ? ' danger' : ''}`,
      type: 'button',
      role: 'menuitem',
      disabled: Boolean(item.disabled),
    },
      item.icon ? icon(item.icon) : null,
      el('span', { class: 'canvas-menu-text' }, el('strong', {}, item.label), item.hint ? el('em', {}, item.hint) : null));
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      closeCanvasContextMenu();
      if (!btn.disabled && typeof item.action === 'function') item.action();
    });
    buttons.push(btn);
  }
  menu.replaceChildren(...buttons);
  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
  const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
  menu.style.left = `${Math.min(Math.max(8, clientX), maxLeft)}px`;
  menu.style.top = `${Math.min(Math.max(8, clientY), maxTop)}px`;
  state.canvas.contextMenu = { open: true };
}

function closeCanvasContextMenu() {
  const menu = els.canvasContextMenu;
  if (menu) {
    menu.hidden = true;
    menu.replaceChildren();
  }
  state.canvas.contextMenu = null;
}

function openCanvasNodeMenu(nodeId, clientX, clientY) {
  const node = canvasNodeById(nodeId);
  if (!node) return;
  const kind = canvasNodeKind(node);
  const items = [];
  if (kind === 'image' || kind === 'video') {
    items.push({
      label: canvasKindMeta(kind).runLabel,
      icon: 'spark',
      disabled: isCanvasNodeRunning(nodeId),
      action: () => runCanvasNode(nodeId),
    });
    items.push({ separator: true });
  }
  items.push({
    label: '复制',
    action: () => {
      if (!isCanvasNodeSelected(nodeId)) selectCanvasNode(nodeId);
      if (copySelectedCanvasNodes()) toast('info', `已复制 ${state.canvas.selectedNodeIds.length} 个节点`);
    },
  });
  items.push({
    label: '创建副本',
    action: () => {
      if (!isCanvasNodeSelected(nodeId)) selectCanvasNode(nodeId);
      duplicateSelectedCanvasNodes();
    },
  });
  items.push({
    label: node.collapsed ? '展开节点' : '折叠节点',
    action: () => toggleCanvasNodeCollapse(nodeId),
  });
  items.push({
    label: '置于顶层',
    action: () => bringCanvasNodeToFront(nodeId),
  });
  items.push({ separator: true });
  items.push({
    label: '删除节点',
    icon: 'trash',
    danger: true,
    disabled: isCanvasNodeRunning(nodeId),
    action: () => removeCanvasNode(nodeId),
  });
  openCanvasContextMenu(items, clientX, clientY);
}

function openCanvasCanvasMenu(world, clientX, clientY) {
  const spawn = (kind) => createCanvasNodeQuick(kind, { x: world.x - 160, y: world.y - 40 });
  openCanvasContextMenu([
    { label: '新建图片生成节点', icon: 'canvas', action: () => spawn('image') },
    { label: '新建视频生成节点', icon: 'play', action: () => spawn('video') },
    { label: '新建文本节点', icon: 'edit', action: () => spawn('text') },
    { label: '导入参考素材', icon: 'upload', action: () => spawn('asset') },
    { separator: true },
    { label: '自动排版', icon: 'grid', action: () => arrangeCanvasBoard() },
    { label: '适应画布', icon: 'focus', action: () => fitCanvasView() },
    {
      label: '粘贴节点',
      icon: 'plus',
      disabled: !(state.canvas.clipboard && state.canvas.clipboard.nodes && state.canvas.clipboard.nodes.length),
      action: () => pasteCanvasClipboard(40),
    },
  ], clientX, clientY);
}

function openCanvasSearch() {
  if (!state.canvas.loaded || !els.canvasSearch) return;
  state.canvas.searchOpen = true;
  els.canvasSearch.hidden = false;
  updateCanvasSelectionBar();
  if (els.canvasSearchInput) {
    els.canvasSearchInput.value = '';
    renderCanvasSearchResults();
    try { els.canvasSearchInput.focus({ preventScroll: true }); } catch { els.canvasSearchInput.focus(); }
    els.canvasSearchInput.select();
  }
}

function closeCanvasSearch() {
  if (!els.canvasSearch) return;
  state.canvas.searchOpen = false;
  els.canvasSearch.hidden = true;
  updateCanvasSelectionBar();
}

function renderCanvasSearchResults() {
  const host = els.canvasSearchResults;
  if (!host) return;
  const query = els.canvasSearchInput ? els.canvasSearchInput.value : '';
  const matches = canvasLib.searchNodes(state.canvas.nodes, query);
  if (!matches.length) {
    host.replaceChildren(el('div', { class: 'canvas-search-empty' }, query ? '没有匹配的节点' : '输入关键词搜索节点标题、提示词或文本'));
    return;
  }
  const rows = matches.slice(0, 20).map((node) => {
    const kind = canvasNodeKind(node);
    const meta = canvasKindMeta(kind);
    const title = node.title || `未命名${meta.short}`;
    const snippet = String(kind === 'text' ? (node.text || '') : (node.prompt || node.text || '')).replace(/\s+/g, ' ').trim().slice(0, 48);
    const row = el('button', { class: 'canvas-search-item', type: 'button' },
      el('span', { class: `canvas-search-kind kind-${kind}` }, meta.short),
      el('span', { class: 'canvas-search-text' },
        el('strong', {}, title),
        snippet ? el('em', {}, snippet) : null));
    row.addEventListener('click', () => {
      focusCanvasNode(node.id);
      closeCanvasSearch();
    });
    return row;
  });
  host.replaceChildren(...rows);
}

function handleCanvasShortcut(event) {
  if (state.uiPage !== 'canvas' || !state.canvas.loaded || state.modalStack.length) return false;
  const key = event.key;
  const lower = key.length === 1 ? key.toLowerCase() : key;
  const mod = event.ctrlKey || event.metaKey;
  const typing = canvasIsTypingTarget(event.target);
  if (key === 'Escape') {
    if (state.canvas.contextMenu) {
      event.preventDefault();
      closeCanvasContextMenu();
      return true;
    }
    if (state.canvas.addMenuOpen) {
      event.preventDefault();
      closeCanvasAddMenu();
      return true;
    }
    if (state.canvas.searchOpen) {
      event.preventDefault();
      closeCanvasSearch();
      return true;
    }
    if (state.canvas.connect) {
      event.preventDefault();
      cancelCanvasConnect();
      return true;
    }
    if (state.canvas.selectedEdgeId || state.canvas.selectedNodeIds.length) {
      event.preventDefault();
      clearCanvasSelection();
      return true;
    }
    return false;
  }
  if (state.canvas.searchOpen) {
    if (mod && lower === 'f') {
      event.preventDefault();
      if (els.canvasSearchInput) {
        try { els.canvasSearchInput.focus({ preventScroll: true }); } catch { els.canvasSearchInput.focus(); }
        els.canvasSearchInput.select();
      }
      return true;
    }
    if (key === 'Enter' && event.target === els.canvasSearchInput) {
      const first = els.canvasSearchResults && els.canvasSearchResults.querySelector('.canvas-search-item');
      if (first) {
        event.preventDefault();
        first.click();
      }
    }
    return false;
  }
  if (mod && lower === 'f') {
    event.preventDefault();
    openCanvasSearch();
    return true;
  }
  if (typing) return false;
  if (mod && lower === 'z') {
    event.preventDefault();
    if (event.shiftKey) redoCanvas();
    else undoCanvas();
    return true;
  }
  if (mod && lower === 'y') {
    event.preventDefault();
    redoCanvas();
    return true;
  }
  if (mod && lower === 'd') {
    event.preventDefault();
    duplicateSelectedCanvasNodes();
    return true;
  }
  if (mod && lower === 'c') {
    if (!state.canvas.selectedNodeIds.length) return false;
    event.preventDefault();
    if (copySelectedCanvasNodes()) toast('info', `已复制 ${state.canvas.selectedNodeIds.length} 个节点`);
    return true;
  }
  if (mod && lower === 'v') {
    if (!(state.canvas.clipboard && state.canvas.clipboard.nodes && state.canvas.clipboard.nodes.length)) return false;
    event.preventDefault();
    pasteCanvasClipboard(40);
    return true;
  }
  if (mod && lower === 'a') {
    event.preventDefault();
    selectAllCanvasNodes();
    return true;
  }
  if (mod && key === '0') {
    event.preventDefault();
    fitCanvasView();
    return true;
  }
  if (event.altKey && event.shiftKey && lower === 'f') {
    event.preventDefault();
    arrangeCanvasBoard();
    return true;
  }
  if (key === 'Delete' || key === 'Backspace') {
    if (state.canvas.selectedEdgeId) {
      event.preventDefault();
      removeCanvasEdge(state.canvas.selectedEdgeId);
      return true;
    }
    if (state.canvas.selectedNodeIds.length) {
      event.preventDefault();
      removeSelectedCanvasNodes();
      return true;
    }
    return false;
  }
  if (key === ' ') {
    event.preventDefault();
    setCanvasSpacePan(true);
    return true;
  }
  return false;
}


/* ---------------- events ---------------- */

async function syncWindowMaxIcon() {
  try {
    const maximized = await api.windowIsMaximized();
    const maxIcon = $('#win-icon-max');
    const restoreIcon = $('#win-icon-restore');
    if (maxIcon) maxIcon.hidden = Boolean(maximized);
    if (restoreIcon) restoreIcon.hidden = !maximized;
  } catch {
    // best effort
  }
}

function bindEvents() {
  $('#win-min')?.addEventListener('click', () => api.windowMinimize().catch(() => {}));
  $('#win-max')?.addEventListener('click', async () => {
    await api.windowToggleMaximize().catch(() => {});
    syncWindowMaxIcon();
  });
  $('#win-close')?.addEventListener('click', () => api.windowClose().catch(() => {}));
  $('.window-titlebar')?.addEventListener('dblclick', async (event) => {
    if (event.target.closest('.window-controls')) return;
    await api.windowToggleMaximize().catch(() => {});
    syncWindowMaxIcon();
  });
  window.addEventListener('resize', syncWindowMaxIcon);
  window.addEventListener('resize', () => {
    if (state.canvas.addMenuOpen) positionCanvasAddMenu();
  });
  window.addEventListener('beforeunload', () => {
    clearTimeout(chatHistoryTimer);
    persistChatHistoryNow();
    if (state.canvas.loaded) {
      clearTimeout(state.canvas.saveTimer);
      state.canvas.saveTimer = null;
      api.saveCanvas(canvasSnapshot()).catch(() => {});
    }
  });
  syncWindowMaxIcon();
  els.emptyBtn.addEventListener('click', () => openAccountModal());
  $('#nav-settings').addEventListener('click', openSettings);
  $('#nav-muse')?.addEventListener('click', openMusePage);
  $('#nav-canvas')?.addEventListener('click', openCanvasPage);
  $('#nav-toonflow')?.addEventListener('click', () => openToonflowStudio('home'));
  $('#btn-toonflow-open')?.addEventListener('click', () => openToonflowStudio('home'));
  $('#btn-toonflow-truman')?.addEventListener('click', () => openToonflowStudio('trumanMap'));
  $('#btn-canvas-truman')?.addEventListener('click', () => openToonflowStudio('trumanMap'));
  $('#btn-canvas-empty-truman')?.addEventListener('click', () => openToonflowStudio('trumanMap'));
  $('#nav-skills').addEventListener('click', showSkillsPage);
  $('#nav-network').addEventListener('click', openNetworkModal);
  $('#nav-chat').addEventListener('click', () => {
    if (!state.data) return;
    const inChats = state.uiPage === 'chats' && state.activeConv
      && (state.activeConv.kind === 'group' || state.activeConv.kind === 'single');
    if (inChats && !(state.workspace && state.workspace.activeId)) return;
    const groups = state.data.groups || [];
    const last = state.lastChatConv;
    if (last && last.kind === 'group' && groups.some((group) => group.id === last.id)) {
      selectGroupConv(last.id);
    } else if (last && last.kind === 'single' && state.data.accounts.some((account) => account.id === last.id)) {
      selectSingleConv(last.id);
    } else if (groups.length) selectGroupConv(groups[0].id);
    else if (state.data.accounts.length) selectSingleConv(state.data.accounts[0].id);
    else openMemberPicker('create');
  });
  $('#nav-accounts').addEventListener('click', async () => {
    if (!state.data) return;
    if (state.workspace && state.workspace.activeId) {
      await backToDashboard();
    }
    const targetId = state.activeConv && state.activeConv.kind === 'account'
      ? state.activeConv.id
      : (state.data.accounts[0] || {}).id;
    if (targetId) selectAccountConv(targetId);
    else {
      showPane('empty');
      setUiPage('accounts');
    }
  });
  $('#btn-new-group').addEventListener('click', () => {
    if (state.uiPage === 'chats') openMemberPicker('create');
    else if (state.uiPage === 'skills') newSkill();
    else openAccountModal();
  });
  els.groupMore.addEventListener('click', () => els.infoPanel.classList.toggle('open'));
  els.infoClose.addEventListener('click', () => els.infoPanel.classList.remove('open'));
  els.chatClearInfo.addEventListener('click', clearChat);
  els.agentSave.addEventListener('click', saveAgent);
  [els.agentName, els.agentBase, els.agentModel, els.agentKey].forEach((input) => {
    input?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        saveAgent();
      }
    });
  });
  $('#btn-agent-models')?.addEventListener('click', fetchAgentModels);
  $$('#agent-presets [data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.agentKindDraft = btn.dataset.kind || 'openai';
      if (!state.agentEditingId) {
        if (btn.dataset.base) els.agentBase.value = btn.dataset.base;
        if (btn.dataset.model) els.agentModel.value = btn.dataset.model;
        if (!els.agentName.value.trim()) els.agentName.value = deriveAgentName(els.agentBase.value, els.agentModel.value, state.agentKindDraft);
      }
      applyAgentKindUI();
    });
  });
  els.agentCancel.addEventListener('click', () => fillAgentForm(null));
  els.chatMinutes.addEventListener('click', saveDiscussionMinutes);
  els.chatGroupDelete.addEventListener('click', deleteCurrentGroup);
  els.memberPickerSave.addEventListener('click', saveMemberPicker);
  els.refreshQuota.addEventListener('click', refreshAllQuotas);

  els.skillForm.addEventListener('submit', saveSkill);
  els.skillDelete.addEventListener('click', deleteSkill);
  els.skillExport.addEventListener('click', exportSkill);
  $('#btn-skill-new').addEventListener('click', newSkill);
  $('#btn-skill-import').addEventListener('click', importSkills);
  $('#btn-skill-media-pack').addEventListener('click', createMediaSkillPack);
  els.skillUpdate.addEventListener('click', updateSkillFromSource);
  els.skillOnlineBtn.addEventListener('click', loadOnlineSkills);
  $('#btn-skill-online-toggle').addEventListener('click', (event) => {
    const wrap = $('#skill-online-wrap');
    wrap.hidden = !wrap.hidden;
    event.currentTarget.textContent = wrap.hidden ? '从 GitHub 导入技能' : '收起导入';
  });
  els.skillRepoSearchBtn.addEventListener('click', searchOnlineRepos);
  els.skillRepoSearch.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      searchOnlineRepos();
    }
  });
  els.skillGroupFilter.addEventListener('change', () => {
    state.skillGroupFilter = els.skillGroupFilter.value;
    renderSkillList();
  });

  els.networkAuditBtn.addEventListener('click', runNetworkAudit);
  els.networkMatchAllBtn.addEventListener('click', applyAllMatches);

  els.chatRounds.addEventListener('change', updateChatCost);
  els.chatStart.addEventListener('click', startAutoDiscuss);
  els.skillSearch.addEventListener('input', () => {
    state.skillQuery = els.skillSearch.value;
    renderSkillList();
  });
  els.chatStop.addEventListener('click', stopChat);
  els.chatSend.addEventListener('click', sendChatMessage);
  els.chatCopy.addEventListener('click', copyChat);
  els.chatClear.addEventListener('click', clearChat);
  els.chatInput.addEventListener('input', updateChatComposerHint);
  els.chatInput.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      sendChatMessage();
    }
  });

  els.museAccount?.addEventListener('change', () => {
    state.muse.accountId = els.museAccount.value || '';
    renderMusePage();
  });
  els.museOpenAccount?.addEventListener('click', openMuseAccountPage);
  els.musePick?.addEventListener('click', pickMuseReferences);
  els.museSend?.addEventListener('click', sendMusePrompt);
  els.museStop?.addEventListener('click', stopMuseGenerate);
  els.musePrompt?.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      sendMusePrompt();
    }
  });
  els.museClearResult?.addEventListener('click', () => {
    if (state.muse.busy) return;
    state.muse.result = null;
    renderMuseResult();
  });

  $('#btn-canvas-add')?.addEventListener('click', (event) => {
    event.stopPropagation();
    if (state.canvas.loaded) toggleCanvasAddMenu();
  });
  els.canvasAddMenu?.addEventListener('click', (event) => {
    const item = event.target.closest('[data-add-kind]');
    if (!item) return;
    event.stopPropagation();
    closeCanvasAddMenu();
    if (state.canvas.loaded) createCanvasNodeQuick(item.dataset.addKind);
  });
  els.canvasEmpty?.addEventListener('click', (event) => {
    const item = event.target.closest('[data-empty-kind]');
    if (!item) return;
    event.stopPropagation();
    if (state.canvas.loaded) createCanvasNodeQuick(item.dataset.emptyKind);
  });
  $('#btn-canvas-zoom-in')?.addEventListener('click', () => zoomCanvasBy(1.2));
  $('#btn-canvas-zoom-out')?.addEventListener('click', () => zoomCanvasBy(1 / 1.2));
  $('#btn-canvas-fit')?.addEventListener('click', fitCanvasView);
  $('#btn-canvas-arrange')?.addEventListener('click', arrangeCanvasBoard);
  $('#btn-canvas-undo')?.addEventListener('click', undoCanvas);
  $('#btn-canvas-redo')?.addEventListener('click', redoCanvas);
  $('#btn-canvas-search')?.addEventListener('click', () => {
    if (!state.canvas.loaded) return;
    if (state.canvas.searchOpen) closeCanvasSearch();
    else openCanvasSearch();
  });
  $('#btn-canvas-search-close')?.addEventListener('click', closeCanvasSearch);
  els.canvasSearchInput?.addEventListener('input', renderCanvasSearchResults);
  els.canvasSnapBtn?.addEventListener('click', toggleCanvasSnap);
  els.canvasEdgesBtn?.addEventListener('click', toggleCanvasEdgesVisibility);
  els.canvasMinimapBtn?.addEventListener('click', toggleCanvasMinimap);
  els.canvasMinimap?.addEventListener('click', jumpCanvasMinimap);
  $('#btn-canvas-sel-copy')?.addEventListener('click', () => {
    if (copySelectedCanvasNodes()) toast('info', `已复制 ${state.canvas.selectedNodeIds.length} 个节点`);
  });
  $('#btn-canvas-sel-dup')?.addEventListener('click', duplicateSelectedCanvasNodes);
  $('#btn-canvas-sel-delete')?.addEventListener('click', removeSelectedCanvasNodes);
  $('#btn-canvas-clear')?.addEventListener('click', clearCanvasBoard);
  els.canvasViewport?.addEventListener('pointerdown', (event) => {
    if (!state.canvas.loaded) return;
    if (event.button !== 0 && event.button !== 1) return;
    if (event.target.closest('button, input, textarea, select, .canvas-controls, .canvas-selection-bar, .canvas-minimap, .canvas-search, .canvas-context-menu, .canvas-empty, .canvas-edge-tools, .canvas-edge-delete, .canvas-edge-hit')) return;
    const inNode = event.target.closest('.canvas-node');
    if (inNode && !(state.canvas.spaceDown || event.button === 1)) return;
    event.preventDefault();
    startCanvasPan(event);
  });
  els.canvasViewport?.addEventListener('dblclick', (event) => {
    if (event.target.closest('.canvas-node, .canvas-edge-hit, .canvas-edge-delete, .canvas-edge-tools, .canvas-empty, .canvas-controls, .canvas-selection-bar, .canvas-minimap, .canvas-search, .canvas-context-menu, button, input, textarea, select')) return;
    const world = canvasScreenToWorld(event.clientX, event.clientY);
    addCanvasNode({ kind: 'image', x: world.x - 160, y: world.y - 40 });
  });
  els.canvasViewport?.addEventListener('contextmenu', (event) => {
    if (!state.canvas.loaded) return;
    if (event.target.closest('.canvas-node, .canvas-edge-hit, .canvas-edge-delete, .canvas-edge-tools, .canvas-search, .canvas-context-menu, .canvas-controls, .canvas-selection-bar, .canvas-minimap, button, input, textarea, select')) {
      if (event.target.closest('.canvas-edge-hit')) event.preventDefault();
      return;
    }
    event.preventDefault();
    closeCanvasAddMenu();
    const world = canvasScreenToWorld(event.clientX, event.clientY);
    openCanvasCanvasMenu(world, event.clientX, event.clientY);
  });
  els.canvasViewport?.addEventListener('wheel', (event) => {
    if (!state.canvas.loaded) return;
    event.preventDefault();
    const vp = state.canvas.viewport;
    if (event.ctrlKey || event.metaKey) {
      const rect = els.canvasViewport.getBoundingClientRect();
      const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      const factor = Math.exp(-delta * 0.0015);
      state.canvas.viewport = canvasLib.zoomViewport(vp, factor, anchor);
    } else {
      const dx = event.deltaMode === 1 ? event.deltaX * 16 : event.deltaX;
      const dy = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      if (event.shiftKey) {
        state.canvas.viewport = { x: Math.round(vp.x - (dy || dx)), y: Math.round(vp.y), scale: vp.scale };
      } else {
        state.canvas.viewport = { x: Math.round(vp.x - dx), y: Math.round(vp.y - dy), scale: vp.scale };
      }
    }
    applyCanvasViewport();
    scheduleCanvasSave(250);
  }, { passive: false });

  document.addEventListener('pointerdown', (event) => {
    if (state.canvas.addMenuOpen && !event.target.closest('.canvas-add-wrap')) closeCanvasAddMenu();
    if (state.canvas.contextMenu && !event.target.closest('#canvas-context-menu')) closeCanvasContextMenu();
    if (state.canvas.searchOpen && !event.target.closest('.canvas-search') && !event.target.closest('#btn-canvas-search')) closeCanvasSearch();
  }, true);
  window.addEventListener('keyup', (event) => {
    if (event.key === ' ') setCanvasSpacePan(false);
  });
  window.addEventListener('blur', () => setCanvasSpacePan(false));
  window.addEventListener('resize', () => {
    if (state.canvas.loaded && state.uiPage === 'canvas') renderCanvasMinimap();
  });

  els.search.addEventListener('input', () => {
    state.search = els.search.value;
    render();
  });
  els.filters.addEventListener('click', (event) => {
    const chip = event.target.closest('.chip');
    if (!chip) return;
    state.filter = chip.dataset.filter;
    render();
  });

  els.openAll.addEventListener('click', async () => {
    const closed = state.data.accounts.filter((account) => {
      const runtime = state.data.runtime[account.id];
      return !runtime || runtime.state === 'sleeping';
    });
    if (!closed.length) {
      toast('info', '所有账号都已经打开');
      return;
    }
    if (closed.length > 3) {
      const ok = await confirmDialog({
        title: `打开 ${closed.length} 个账号？`,
        message: `同时打开多个账号会占用更多内存。当前上限为 ${state.data.settings.maxOpenWindows} 个，超出部分会自动跳过。`,
        okText: '全部打开',
      });
      if (!ok) return;
    }
    try {
      const result = await api.openAll();
      if (result.opened) toast('success', `已打开 ${result.opened} 个账号`);
      if (result.failed) toast('error', `${result.failed} 个账号打开失败`);
      if (!result.opened && !result.failed) toast('info', '已达到同时打开上限');
    } catch (err) {
      toast('error', err.message);
    }
  });

  els.closeAll.addEventListener('click', async () => {
    const running = Object.keys(state.data.runtime || {}).length;
    if (!running) return;
    if (state.data.settings.confirmCloseAll) {
      const ok = await confirmDialog({
        title: '关闭全部账号窗口？',
        message: `将关闭 ${running} 个正在运行的账号窗口。登录状态会保留，下次打开无需重新登录。`,
        okText: '全部关闭',
      });
      if (!ok) return;
    }
    try {
      await api.closeAll();
      setStatus('已关闭全部账号窗口');
    } catch (err) {
      toast('error', err.message);
    }
  });

  els.accountForm.addEventListener('submit', saveAccount);
  els.name.addEventListener('input', renderAvatarPreview);
  els.pickAvatar.addEventListener('click', async () => {
    try {
      const data = await api.pickAvatar();
      if (!data) return;
      state.edit.avatar = data;
      renderAvatarPreview();
    } catch (err) {
      toast('error', err.message);
    }
  });
  els.clearAvatar.addEventListener('click', () => {
    state.edit.avatar = '';
    renderAvatarPreview();
  });
  els.proxyModes.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-mode]');
    if (button) setProxyMode(button.dataset.mode);
  });
  els.testProxyBtn.addEventListener('click', testProxy);
  els.pass.addEventListener('input', () => {
    if (els.pass.value) state.edit.clearPassword = false;
    els.clearPass.hidden = true;
  });
  els.clearPass.addEventListener('click', () => {
    state.edit.clearPassword = true;
    els.pass.value = '';
    els.pass.placeholder = '保存后清除密码';
    els.clearPass.hidden = true;
    toast('info', '保存后清除这个账号已存的代理密码');
  });

  els.settingsForm.addEventListener('submit', saveSettings);
  els.themeModes.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-theme]');
    if (!button) return;
    setThemeButtons(button.dataset.theme);
    applyTheme(button.dataset.theme);
  });
  els.pickDownload.addEventListener('click', async () => {
    try {
      const dir = await api.pickDirectory(els.sDownload.value);
      if (dir) els.sDownload.value = dir;
    } catch (err) {
      toast('error', err.message);
    }
  });
  els.clearDownload.addEventListener('click', () => {
    els.sDownload.value = '';
  });
  els.sleepBackgroundBtn.addEventListener('click', async () => {
    try {
      const result = await api.sleepBackground();
      toast(result.count ? 'success' : 'info', result.count
        ? `已回收 ${result.count} 个后台账号的内存`
        : '没有可回收的后台账号');
    } catch (err) {
      toast('error', err.message);
    }
  });
  els.exportBtn.addEventListener('click', () => {
    if (!state.data.accounts.length) {
      toast('info', '还没有账号可以导出');
      return;
    }
    openPasswordModal('export');
  });
  els.importBtn.addEventListener('click', async () => {
    try {
      const filePath = await api.pickBackupFile();
      if (!filePath) return;
      openPasswordModal('import', filePath);
    } catch (err) {
      toast('error', err.message);
    }
  });
  els.openData.addEventListener('click', () => api.openDataDir().catch((err) => toast('error', err.message)));
  els.openLogs.addEventListener('click', () => api.openLogs().catch((err) => toast('error', err.message)));
  els.releasesBtn.addEventListener('click', () => {
    api.openReleases().catch((err) => toast('info', err.message));
  });
  els.checkUpdate.addEventListener('click', checkUpdates);
  els.downloadUpdate.addEventListener('click', downloadUpdate);
  els.installUpdate.addEventListener('click', installUpdate);
  els.bannerAction.addEventListener('click', runUpdateAction);
  els.bannerClose.addEventListener('click', () => {
    if (state.update) state.updateDismissed = updateKey(state.update);
    renderUpdate();
  });

  els.passwordForm.addEventListener('submit', submitPassword);

  els.confirmOk.addEventListener('click', () => settleConfirm(true));
  els.confirmCancel.addEventListener('click', () => settleConfirm(false));

  for (const node of $$('[data-close]')) {
    node.addEventListener('click', () => {
      const key = node.dataset.close;
      if (key === 'confirm') settleConfirm(false);
      else closeModal(modalKeys[key] ? modalKeys[key]() : null);
    });
  }

  document.addEventListener('keydown', (event) => {
    if (handleCanvasShortcut(event)) return;
    if (event.key === 'Escape') {
      const top = state.modalStack[state.modalStack.length - 1];
      if (top) {
        event.preventDefault();
        if (top === els.confirmModal) settleConfirm(false);
        else closeModal(top);
        return;
      }
      if (state.workspace && state.workspace.activeId) {
        event.preventDefault();
        backToDashboard();
        return;
      }
      if (document.activeElement === els.search) {
        els.search.value = '';
        state.search = '';
        render();
      }
    }
    if ((event.ctrlKey || event.metaKey) && event.key === 'Tab' && state.workspace && state.workspace.activeId) {
      event.preventDefault();
      const order = state.data.accounts.filter((account) => {
        const runtime = state.data.runtime[account.id];
        return runtime && runtime.state !== 'sleeping';
      });
      if (order.length > 1) {
        const current = order.findIndex((account) => account.id === state.workspace.activeId);
        const next = order[(current + (event.shiftKey ? -1 : 1) + order.length) % order.length];
        if (next) openAccount(next);
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && /^[1-9]$/.test(event.key) && state.workspace && state.workspace.activeId) {
      const account = state.data.accounts[Number(event.key) - 1];
      if (account) {
        event.preventDefault();
        openAccount(account);
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {
      event.preventDefault();
      if (!state.modalStack.length) openAccountModal();
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      els.search.focus();
      els.search.select();
    }
  });

  $('#btn-data-dir-2').addEventListener('click', () => api.openDataDir().catch((err) => toast('error', err.message)));

  window.addEventListener('unhandledrejection', (event) => {
    const message = event.reason && event.reason.message ? event.reason.message : String(event.reason);
    toast('error', message);
  });
}

/* ---------------- helpers ---------------- */

async function refresh() {
  try {
    state.data = await api.getState();
    state.savedSettingsTheme = state.data.settings.theme;
    render();
  } catch (err) {
    toast('error', err.message);
  }
}

function setStatus(text) {
  els.statusText.textContent = text;
  clearTimeout(state.statusTimer);
  state.statusTimer = setTimeout(() => {
    els.statusText.textContent = '就绪';
  }, 5000);
}

let toastCount = 0;
function toast(kind, message, timeout = 4600) {
  if (!els.toasts) return;
  const iconName = kind === 'success' ? 'check' : kind === 'error' ? 'alert' : 'spark';
  const node = el('div', { class: `toast ${kind}` }, icon(iconName), el('div', { class: 'toast-msg' }, message));
  els.toasts.append(node);
  toastCount += 1;
  while (els.toasts.children.length > 4) els.toasts.firstElementChild.remove();
  requestAnimationFrame(() => node.classList.add('show'));
  setTimeout(() => {
    node.classList.remove('show');
    setTimeout(() => node.remove(), 260);
    toastCount = Math.max(0, toastCount - 1);
  }, timeout);
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'style') node.setAttribute('style', value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function icon(name, cls = 'icon') {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

/* track HTML5 drag source */
document.addEventListener('dragstart', (event) => {
  const card = event.target.closest('.conv-row');
  if (card) draggingId = card.dataset.id;
});
document.addEventListener('dragend', () => {
  draggingId = null;
});
