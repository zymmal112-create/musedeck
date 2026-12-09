'use strict';

const api = window.musedeck;
const NS = 'http://www.w3.org/2000/svg';
const COLORS = ['#7c6cff', '#22d3ee', '#34d399', '#f59e0b', '#fb7185', '#a78bfa', '#60a5fa', '#f472b6'];
const MAX_GROUP_MEMBERS = 8;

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
  groupBusy: false,
  groupResults: null,
  groupProgress: {},
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const els = {
  grid: $('#grid'),
  empty: $('#empty'),
  emptyTitle: $('#empty-title'),
  emptyDesc: $('#empty-desc'),
  emptyBtn: $('#btn-empty-add'),
  filters: $('#filters'),
  search: $('#search'),
  navCount: $('#nav-count'),
  statTotal: $('#stat-total'),
  statRunning: $('#stat-running'),
  statProxy: $('#stat-proxy'),
  countAll: $('#count-all'),
  countOpen: $('#count-open'),
  countClosed: $('#count-closed'),
  countSleep: $('#count-sleep'),
  chipSleep: $('#chip-sleep'),
  countProxy: $('#count-proxy'),
  limitHint: $('#limit-hint'),
  statusText: $('#status-text'),
  statusData: $('#status-data'),
  statusVersion: $('#status-version'),
  sideDataLabel: $('#side-data-label'),
  sideVersion: $('#side-version'),
  openAll: $('#btn-open-all'),
  closeAll: $('#btn-close-all'),
  add: $('#btn-add'),
  refreshQuota: $('#btn-refresh-quota'),

  workspaceSide: $('#workspace-side'),
  wsBack: $('#ws-back'),
  wsCurrent: $('#ws-current'),
  wsCount: $('#ws-count'),
  wsList: $('#ws-list'),
  wsRefreshQuota: $('#ws-refresh-quota'),
  wsRelay: $('#ws-relay'),
  wsGroup: $('#ws-group'),
  wsSleep: $('#ws-sleep'),
  wsSettings: $('#ws-settings'),
  wsVersion: $('#ws-version'),

  groupModal: $('#group-modal'),
  groupMembers: $('#group-members'),
  groupPrompt: $('#group-prompt'),
  groupTimeout: $('#group-timeout'),
  groupRun: $('#btn-group-run'),
  groupStatus: $('#group-status'),
  groupResults: $('#group-results'),
  groupFoot: $('#group-foot'),
  groupCopy: $('#btn-group-copy'),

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
  bindEvents();
  applyTheme('dark');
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
    render();
    renderUpdate();
    applyWorkspaceState();
    observeSidebar();
    api.onStateChanged((payload) => {
      state.data = payload;
      state.savedSettingsTheme = payload.settings.theme;
      render();
      renderWorkspace();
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
  els.sideVersion.textContent = version;
  els.wsVersion.textContent = version;
  els.statusVersion.textContent = `MuseDeck ${version}`;
  els.sideDataLabel.textContent = shortPath(state.info.dataDir);
  els.sideDataLabel.title = state.info.dataDir;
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
  const accounts = state.data.accounts;
  const runtime = state.data.runtime || {};
  const settings = state.data.settings;
  const runtimeEntries = Object.values(runtime);
  const sleeping = runtimeEntries.filter((entry) => entry.state === 'sleeping').length;
  const running = runtimeEntries.length - sleeping;
  const proxied = accounts.filter((account) => ['http', 'https', 'socks5'].includes(account.proxy.mode)).length;

  els.navCount.textContent = accounts.length;
  els.statTotal.textContent = accounts.length;
  els.statRunning.textContent = running;
  els.statProxy.textContent = proxied;
  els.countAll.textContent = accounts.length;
  els.countOpen.textContent = running;
  els.countClosed.textContent = Math.max(0, accounts.length - runtimeEntries.length);
  els.countSleep.textContent = sleeping;
  els.chipSleep.hidden = sleeping === 0;
  els.countProxy.textContent = proxied;
  els.limitHint.textContent = `运行 ${running}${sleeping ? ` · 休眠 ${sleeping}` : ''} / 上限 ${settings.maxOpenWindows}`;

  $$('.chip', els.filters).forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.filter === state.filter);
  });

  const list = filteredAccounts();
  els.grid.replaceChildren(...list.map((account, index) => accountCard(account, index)));
  els.grid.hidden = list.length === 0;
  els.empty.hidden = list.length !== 0;

  if (!accounts.length) {
    els.emptyTitle.textContent = '还没有添加账号';
    els.emptyDesc.innerHTML = '每个账号运行在完全隔离的会话里，登录一次后长期保持。<br>可以给每个账号配置独立的代理出口。';
    els.emptyBtn.hidden = false;
  } else if (!list.length) {
    els.emptyTitle.textContent = '没有匹配的账号';
    els.emptyDesc.textContent = '换个关键词或筛选条件试试。';
    els.emptyBtn.hidden = true;
  }

  els.openAll.disabled = !accounts.some((account) => !runtime[account.id] || runtime[account.id].state === 'sleeping');
  els.closeAll.disabled = runtimeEntries.length === 0;
  els.refreshQuota.disabled = !accounts.some((account) => runtime[account.id] && runtime[account.id].state !== 'sleeping');
  renderWorkspace();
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

function accountCard(account, index) {
  const runtime = state.data.runtime[account.id];
  const isSleeping = Boolean(runtime) && runtime.state === 'sleeping';
  const isOpen = Boolean(runtime) && !isSleeping;
  const card = el('article', {
    class: `card${isOpen ? ' is-open' : ''}${isSleeping ? ' is-sleeping' : ''}`,
    'data-id': account.id,
    style: `--i:${index}`,
  });

  const statusText = isSleeping ? '休眠中' : isOpen ? '运行中' : '未打开';
  const statusClass = isSleeping ? 'status sleep' : `status${isOpen ? ' open' : ''}`;

  const top = el('div', { class: 'card-top' },
    buildAvatar(account),
    el('div', { class: 'card-title' },
      el('h3', {}, account.name),
      el('p', { class: account.note ? '' : 'empty-note' }, account.note || '未填写备注'),
    ),
    el('span', { class: statusClass }, el('i'), statusText),
  );

  const tags = el('div', { class: 'tags' });
  for (const [i, tag] of account.tags.entries()) {
    tags.append(el('span', { class: `tag${i === 0 ? ' accent' : ''}` }, tag));
  }

  const proxyRemote = ['http', 'https', 'socks5'].includes(account.proxy.mode);
  const meta = el('div', { class: 'meta' },
    el('div', { class: `meta-row proxy${proxyRemote ? ' has-proxy' : ''}` },
      icon('globe'), el('span', {}, proxyLabel(account.proxy)),
    ),
    el('div', { class: 'meta-row' },
      icon('clock'), el('span', {}, `上次打开：${timeAgo(account.lastOpenedAt)}`),
    ),
    quotaMetaRow(account.quota),
  );

  const actions = el('div', { class: 'card-actions' });
  const openBtn = el('button', { type: 'button', class: `btn small ${isOpen ? 'ghost' : 'primary'} open-btn` },
    icon(isOpen ? 'focus' : isSleeping ? 'moon' : 'play'), isOpen ? '聚焦' : isSleeping ? '唤醒' : '打开',
  );
  openBtn.addEventListener('click', async (event) => {
    event.stopPropagation();
    await openAccount(account, card);
  });
  actions.append(openBtn);

  if (isOpen) {
    actions.append(iconButton('link', '把当前页面接到其它账号', async (event) => {
      event.stopPropagation();
      await openRelay(account);
    }));
  }
  if (isOpen) {
    actions.append(iconButton('refresh', '刷新额度', async (event) => {
      event.stopPropagation();
      await refreshQuota(account, event.currentTarget);
    }));
  }
  if (isOpen || isSleeping) {
    actions.append(iconButton('x', isSleeping ? '关闭这个休眠账号' : '关闭这个账号窗口', async (event) => {
      event.stopPropagation();
      try {
        await api.closeAccount(account.id);
        setStatus(`已关闭 ${account.name}`);
      } catch (err) {
        toast('error', err.message);
      }
    }));
  }

  actions.append(iconButton('edit', '编辑账号', (event) => {
    event.stopPropagation();
    openAccountModal(account);
  }));
  actions.append(iconButton('trash', '删除账号', async (event) => {
    event.stopPropagation();
    await removeAccount(account);
  }, 'danger'));

  const grip = el('button', { type: 'button', class: 'icon-btn grip', title: '拖动排序', draggable: 'true' }, icon('grip'));
  grip.addEventListener('dragstart', (event) => {
    event.stopPropagation();
    draggingId = account.id;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', account.id);
    card.classList.add('dragging');
  });
  grip.addEventListener('dragend', () => {
    card.classList.remove('dragging');
    $$('.card', els.grid).forEach((node) => node.classList.remove('drag-over'));
  });
  actions.append(grip);

  card.append(top, tags, meta, actions);

  card.addEventListener('dragover', (event) => {
    if (!draggedId() || draggedId() === account.id) return;
    event.preventDefault();
    card.classList.add('drag-over');
  });
  card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
  card.addEventListener('drop', async (event) => {
    event.preventDefault();
    card.classList.remove('drag-over');
    const source = draggedId();
    if (!source || source === account.id) return;
    await reorderAccount(source, account.id);
  });

  card.addEventListener('click', (event) => {
    if (event.target.closest('button')) return;
    openAccount(account, card);
  });

  return card;
}

let draggingId = null;
function draggedId() {
  return draggingId;
}

function buildAvatar(account, big = false) {
  const node = el('div', { class: `avatar${big ? ' big' : ''}` });
  node.style.setProperty('--c', account.color || COLORS[0]);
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

function quotaMetaRow(quota) {
  const info = quotaInfo(quota);
  if (!info) return null;
  const row = el('div', { class: `meta-row quota-row ${info.tone}` },
    icon('spark'),
    el('span', { class: 'quota-text' }, info.text),
  );
  if (typeof info.percent === 'number') {
    row.append(el('span', { class: 'quota-bar' }, el('i', { style: `width:${Math.max(2, Math.min(100, info.percent))}%` })));
  }
  const details = [quota.plan, quota.label, quota.checkedAt ? `更新于 ${timeAgo(quota.checkedAt)}` : ''].filter(Boolean);
  if (details.length) row.title = details.join(' · ');
  return row;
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
  els.wsRefreshQuota.disabled = true;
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
    els.wsRefreshQuota.disabled = false;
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
  els.workspaceSide.hidden = !active;
  renderWorkspace();
}

function workspaceAccount(account) {
  const runtime = state.data.runtime[account.id];
  if (!runtime) return { text: '未打开', cls: '' };
  if (runtime.state === 'sleeping') return { text: '休眠中', cls: 'sleep' };
  return { text: '运行中', cls: 'live' };
}

function renderWorkspace() {
  if (!state.data) return;
  const activeId = state.workspace && state.workspace.activeId;
  document.body.classList.toggle('workspace', Boolean(activeId));
  els.workspaceSide.hidden = !activeId;
  if (!activeId) return;

  const active = state.data.accounts.find((account) => account.id === activeId);
  if (!active) return;
  const activeStatus = workspaceAccount(active);
  const activeQuota = quotaInfo(active.quota);
  els.wsCurrent.replaceChildren(
    buildAvatar(active),
    el('div', { class: 'ws-current-copy' },
      el('strong', {}, active.name),
      el('span', { class: `ws-state ${activeStatus.cls}` }, el('i'), activeStatus.text),
      activeQuota ? el('span', { class: `ws-current-quota ${activeQuota.tone}` }, activeQuota.text) : null,
    ),
  );
  els.wsCount.textContent = String(state.data.accounts.length);

  const rows = state.data.accounts.map((account) => {
    const status = workspaceAccount(account);
    const info = quotaInfo(account.quota);
    const row = el('div', {
      class: `ws-row${account.id === activeId ? ' active' : ''}${status.cls === 'sleep' ? ' sleeping' : ''}`,
      role: 'button',
      tabindex: '0',
      title: account.name,
    },
      buildAvatar(account),
      el('div', { class: 'ws-row-copy' },
        el('strong', {}, account.name),
        el('span', { class: `ws-row-status ${status.cls}` }, el('i'), status.text),
      ),
      info ? el('em', { class: `ws-quota ${info.tone}` }, info.percent !== null && info.percent !== undefined ? `剩 ${formatPercent(Math.max(0, 100 - Math.min(100, info.percent)))}%` : info.text) : null,
    );
    if (account.id === activeId || status.cls === 'live' || status.cls === 'sleep') {
      const close = el('button', { type: 'button', class: 'ws-row-close', title: '关闭这个账号', 'aria-label': '关闭这个账号' }, icon('x'));
      close.addEventListener('click', async (event) => {
        event.stopPropagation();
        try {
          await api.closeAccount(account.id);
        } catch (err) {
          toast('error', err.message);
        }
      });
      row.append(close);
    }
    const activate = async () => {
      if (account.id === activeId && status.cls === 'live') return;
      await openAccount(account);
    };
    row.addEventListener('click', activate);
    row.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        activate();
      }
    });
    return row;
  });
  els.wsList.replaceChildren(...rows);
  const activeRow = els.wsList.querySelector('.ws-row.active');
  if (activeRow) activeRow.scrollIntoView({ block: 'nearest' });
}

async function backToDashboard() {
  try {
    state.workspace = await api.backToDashboard();
    applyWorkspaceState();
  } catch (err) {
    toast('error', err.message);
  }
}

async function sleepCurrent() {
  const id = state.workspace && state.workspace.activeId;
  if (!id) return;
  try {
    const result = await api.sleepAccount(id);
    if (result.slept) {
      setStatus('当前账号已休眠，登录状态已保留');
      toast('success', '已释放这个账号占用的内存，再次点击即可唤醒');
    }
  } catch (err) {
    toast('error', err.message);
  }
}

/* ---------------- group ---------------- */

function openGroupModal() {
  if (!state.data.accounts.length) {
    toast('info', '先添加账号才能使用联合工作组');
    return;
  }
  renderGroupMembers();
  showModal(els.groupModal);
}

function renderGroupMembers() {
  const running = state.data.accounts.filter((account) => {
    const runtime = state.data.runtime[account.id];
    return runtime && runtime.state !== 'sleeping';
  });
  if (!state.groupSelected) {
    const seeds = (running.length ? running : state.data.accounts).slice(0, Math.min(4, MAX_GROUP_MEMBERS));
    state.groupSelected = new Set(seeds.map((account) => account.id));
  }
  const selected = new Set([...state.groupSelected].filter((id) => state.data.accounts.some((account) => account.id === id)));
  state.groupSelected = selected;
  els.groupMembers.replaceChildren(...state.data.accounts.map((account) => {
    const status = workspaceAccount(account);
    const checkbox = el('input', { type: 'checkbox', value: account.id });
    checkbox.checked = selected.has(account.id);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) {
        if (selected.size >= MAX_GROUP_MEMBERS) {
          checkbox.checked = false;
          toast('info', `最多同时选择 ${MAX_GROUP_MEMBERS} 个账号`);
          return;
        }
        selected.add(account.id);
      } else {
        selected.delete(account.id);
      }
    });
    return el('label', { class: 'group-member' },
      checkbox,
      buildAvatar(account),
      el('span', { class: 'group-member-copy' },
        el('strong', {}, account.name),
        el('small', { class: status.cls }, status.text),
      ),
    );
  }));
}

function setGroupBusy(busy) {
  state.groupBusy = busy;
  els.groupRun.disabled = busy;
  els.groupPrompt.disabled = busy;
  els.groupTimeout.disabled = busy;
  els.groupRun.innerHTML = '';
  els.groupRun.append(icon(busy ? 'clock' : 'forward'), busy ? '广播中…' : '广播提问');
}

async function runGroupBroadcast() {
  if (state.groupBusy) return;
  const ids = [...(state.groupSelected || [])];
  const prompt = els.groupPrompt.value.trim();
  if (!ids.length) {
    toast('error', '请至少选择一个账号');
    return;
  }
  if (!prompt) {
    toast('error', '请输入要广播的问题');
    els.groupPrompt.focus();
    return;
  }
  state.groupProgress = {};
  state.groupResults = null;
  els.groupResults.replaceChildren();
  els.groupCopy.disabled = true;
  els.groupFoot.textContent = '正在准备…';
  setGroupBusy(true);
  try {
    const result = await api.broadcastGroup({
      ids,
      prompt,
      timeoutMs: Number(els.groupTimeout.value) || 120000,
    });
    state.groupResults = result;
    renderGroupResults();
    const ok = result.results.filter((item) => item.ok).length;
    toast(ok ? `收到 ${ok} 个账号的回答` : '所有账号都没有返回回答', ok ? 'success' : 'error');
  } catch (err) {
    toast('error', err.message);
    els.groupFoot.textContent = '广播失败';
  } finally {
    setGroupBusy(false);
  }
}

function handleGroupProgress(payload) {
  if (!payload) return;
  state.groupProgress[payload.id || 'global'] = payload;
  const members = Object.values(state.groupProgress).filter((item) => item.id);
  if (payload.phase === 'start') {
    els.groupStatus.textContent = `准备发送到 ${payload.total} 个账号…`;
  } else if (payload.phase === 'opening') {
    els.groupStatus.textContent = `正在打开「${payload.name}」…`;
  } else if (payload.phase === 'sending') {
    els.groupStatus.textContent = '正在写入问题并发送…';
  } else if (payload.phase === 'streaming') {
    els.groupStatus.textContent = `「${payload.name}」正在回复（${payload.chars || 0} 字）…`;
  } else if (payload.phase === 'done') {
    els.groupStatus.textContent = `「${payload.name}」已回复`;
  } else if (payload.phase === 'error') {
    els.groupStatus.textContent = `「${payload.name}」${payload.error || '失败'}`;
  } else if (payload.phase === 'finished') {
    els.groupStatus.textContent = '整理结果…';
  }
  const done = members.filter((item) => item.phase === 'done' || item.phase === 'error').length;
  if (members.length) {
    els.groupFoot.textContent = `进度 ${done}/${members.length}`;
  }
}

function renderGroupResults() {
  const result = state.groupResults;
  if (!result) return;
  const cards = result.results.map((item) => {
    const account = state.data.accounts.find((entry) => entry.id === item.id);
    const card = el('div', { class: `group-result ${item.ok ? 'ok' : 'fail'}` },
      el('div', { class: 'group-result-head' },
        account ? buildAvatar(account) : null,
        el('strong', {}, item.name),
        el('span', { class: 'group-result-tag' }, item.ok ? (item.estimated ? '已回复（估算）' : '已回复') : '失败'),
        item.ok ? null : el('span', { class: 'group-result-error' }, item.error || ''),
      ),
    );
    if (item.ok && item.text) {
      card.append(el('div', { class: 'group-result-text' }, item.text));
      const copy = el('button', { type: 'button', class: 'btn small text' }, '复制这段回答');
      copy.addEventListener('click', () => api.copyText(item.text).then(() => toast('success', '已复制')).catch((err) => toast('error', err.message)));
      card.append(el('div', { class: 'group-result-actions' }, copy));
    }
    return card;
  });
  if (!cards.length) cards.push(el('p', { class: 'hint' }, '没有收到任何回答。'));
  els.groupResults.replaceChildren(...cards);
  const ok = result.results.filter((item) => item.ok);
  els.groupCopy.disabled = ok.length === 0;
  els.groupFoot.textContent = `收到 ${ok.length} / ${result.results.length} 个回答`;
}

async function copyGroupResults() {
  if (!state.groupResults) return;
  const parts = [`问题：${state.groupResults.prompt}`, ''];
  for (const item of state.groupResults.results) {
    if (!item.ok || !item.text) continue;
    parts.push(`【${item.name}】`, item.text, '');
  }
  const text = parts.join('\n').trim();
  if (!text) return;
  try {
    await api.copyText(text);
    toast('success', '已复制全部回答');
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
    proxy,
  };

  els.saveAccount.disabled = true;
  els.saveAccount.textContent = state.editingId ? '保存中…' : '创建中…';
  try {
    if (state.editingId) {
      await api.updateAccount(state.editingId, payload);
      toast('success', '账号已更新');
    } else {
      await api.createAccount(payload);
      toast('success', `已创建 ${name}`);
    }
    closeModal(els.accountModal);
    await refresh();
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
    const result = await api.testProxy(proxy);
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

function openSettings() {
  if (!state.data) return;
  const settings = state.data.settings;
  els.sTray.checked = settings.closeToTray;
  els.sStartup.checked = settings.startWithWindows;
  els.sSingle.checked = settings.singleWindow;
  els.sAutoRelay.checked = settings.autoRelayQuota;
  els.sSleep.value = String(settings.sleepAfterMinutes);
  els.sMax.value = String(settings.maxOpenWindows);
  els.sDownload.value = settings.downloadDir || '';
  setThemeButtons(settings.theme);
  applyTheme(settings.theme);
  renderUpdate();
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
  try {
    if (mode === 'export') {
      const result = await api.exportBackup(password);
      if (!result) return;
      toast('success', `已导出 ${result.accounts} 个账号（${result.cookies} 条 Cookie）\n${result.filePath}`);
      closeModal(els.passwordModal);
    } else {
      const result = await api.importBackup(state.password.filePath, password);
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
  group: () => els.groupModal,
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

/* ---------------- events ---------------- */

function bindEvents() {
  els.add.addEventListener('click', () => openAccountModal());
  els.emptyBtn.addEventListener('click', () => openAccountModal());
  $('#nav-settings').addEventListener('click', openSettings);
  $('#nav-group').addEventListener('click', openGroupModal);
  els.refreshQuota.addEventListener('click', refreshAllQuotas);

  els.wsBack.addEventListener('click', backToDashboard);
  els.wsRefreshQuota.addEventListener('click', refreshAllQuotas);
  els.wsRelay.addEventListener('click', () => {
    const id = state.workspace && state.workspace.activeId;
    const account = id && state.data.accounts.find((entry) => entry.id === id);
    if (account) relayBest(account);
  });
  els.wsGroup.addEventListener('click', openGroupModal);
  els.wsSleep.addEventListener('click', sleepCurrent);
  els.wsSettings.addEventListener('click', openSettings);

  els.groupRun.addEventListener('click', runGroupBroadcast);
  els.groupCopy.addEventListener('click', copyGroupResults);
  els.groupPrompt.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      runGroupBroadcast();
    }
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

  for (const button of [$('#btn-data-dir'), $('#btn-data-dir-2')]) {
    button.addEventListener('click', () => api.openDataDir().catch((err) => toast('error', err.message)));
  }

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
  const card = event.target.closest('.card');
  if (card) draggingId = card.dataset.id;
});
document.addEventListener('dragend', () => {
  draggingId = null;
});
