'use strict';

const { randomUUID } = require('node:crypto');
const { normalizeQuota } = require('./quota');
const { normalizeSkills } = require('./skills');
const { sanitizeTimezone, sanitizeLocale } = require('./fingerprint');
const { MAX_NOTICE, normalizeSharedBrief } = require('./chatroom');
const { normalizeTrackId } = require('./series');

const PROXY_MODES = ['system', 'direct', 'http', 'https', 'socks5'];
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const HOST_RE = /^[a-z0-9._:[\]-]+$/i;
const AVATAR_RE = /^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i;
const MAX_AVATAR_BYTES = 800 * 1024;

const DEFAULT_SETTINGS = {
  theme: 'light',
  closeToTray: true,
  startWithWindows: false,
  downloadDir: '',
  toonflowPath: '',
  maxOpenWindows: 8,
  confirmCloseAll: true,
  singleWindow: true,
  sleepAfterMinutes: 20,
  autoRelayQuota: false,
  perAccountDownloads: true,
  fingerprintSpoof: true,
  smartAssign: false,
  restoreOpenAccounts: true,
  lastOpenAccountIds: [],
  windowBounds: null,
  proxyPool: {
    enabled: false,
    mode: 'http',
    host: '',
    port: 3010,
    usernameTemplate: '',
    states: '',
    cities: '',
    password: '',
    passwordEnc: '',
  },
};

const DEFAULT_PROXY = {
  mode: 'system',
  host: '',
  port: 0,
  username: '',
  password: '',
  bypass: '<local>',
};

function text(value, max) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}

function normalizeProxy(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const proxy = {
    mode: PROXY_MODES.includes(raw.mode) ? raw.mode : 'system',
    host: text(raw.host, 253),
    port: Number.parseInt(raw.port, 10) || 0,
    username: text(raw.username, 128),
    password: typeof raw.password === 'string' ? raw.password.slice(0, 256) : '',
    passwordEnc: typeof raw.passwordEnc === 'string' ? raw.passwordEnc.slice(0, 8192) : '',
    bypass: text(raw.bypass, 512) || '<local>',
  };
  if (proxy.mode === 'http' || proxy.mode === 'https' || proxy.mode === 'socks5') {
    if (!proxy.host) throw new Error('代理地址不能为空');
    if (!HOST_RE.test(proxy.host) || /\s/.test(proxy.host)) throw new Error('代理地址格式不正确');
    if (proxy.port < 1 || proxy.port > 65535) throw new Error('代理端口必须在 1-65535 之间');
  } else {
    proxy.host = '';
    proxy.port = 0;
    proxy.username = '';
    proxy.password = '';
    proxy.passwordEnc = '';
  }
  return proxy;
}

function normalizeAvatar(value) {
  if (typeof value !== 'string') return '';
  if (!value) return '';
  if (value.length > MAX_AVATAR_BYTES) throw new Error('头像文件过大（上限 800KB）');
  if (!AVATAR_RE.test(value)) return '';
  return value;
}

function normalizeColor(value) {
  return COLOR_RE.test(String(value || '')) ? String(value).toLowerCase() : '#7c6cff';
}

function normalizeTags(value) {
  const list = Array.isArray(value) ? value : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const tag = text(item, 16);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= 8) break;
  }
  return out;
}

function normalizeCoordinate(value, min, max) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max ? number : null;
}

function normalizeSkillSync(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const hash = text(value.hash, 80);
  if (!hash) return null;
  return {
    hash,
    skillId: text(value.skillId, 64),
    name: text(value.name, 40),
    page: text(value.page, 300),
    installedAt: text(value.installedAt, 40),
  };
}

function normalizeAccount(input, { now = new Date().toISOString(), fallbackName = '未命名账号' } = {}) {
  const raw = input && typeof input === 'object' ? input : {};
  const name = text(raw.name, 40) || fallbackName;
  const skillSync = normalizeSkillSync(raw.skillSync);
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : randomUUID(),
    name,
    note: text(raw.note, 160),
    color: normalizeColor(raw.color),
    tags: normalizeTags(raw.tags),
    avatar: normalizeAvatar(raw.avatar),
    proxy: normalizeProxy(raw.proxy),
    quota: normalizeQuota(raw.quota),
    skillId: typeof raw.skillId === 'string' ? text(raw.skillId, 64) : '',
    ...(skillSync ? { skillSync } : {}),
    timezone: sanitizeTimezone(raw.timezone),
    locale: sanitizeLocale(raw.locale),
    geoLat: normalizeCoordinate(raw.geoLat, -90, 90),
    geoLon: normalizeCoordinate(raw.geoLon, -180, 180),
    createdAt: raw.createdAt || now,
    updatedAt: now,
    lastOpenedAt: raw.lastOpenedAt || '',
  };
}

function normalizeProxyPool(raw) {
  const pool = raw && typeof raw === 'object' ? raw : {};
  const port = Number.parseInt(pool.port, 10);
  return {
    enabled: pool.enabled === true,
    mode: ['http', 'https', 'socks5'].includes(pool.mode) ? pool.mode : 'http',
    host: text(pool.host, 128),
    port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 3010,
    usernameTemplate: text(pool.usernameTemplate, 256),
    states: text(pool.states, 256),
    cities: text(pool.cities, 256),
    password: typeof pool.password === 'string' ? pool.password.slice(0, 256) : '',
    passwordEnc: typeof pool.passwordEnc === 'string' ? pool.passwordEnc.slice(0, 8192) : '',
  };
}

function normalizeSettings(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const settings = { ...DEFAULT_SETTINGS };
  if (['dark', 'light', 'system'].includes(raw.theme)) settings.theme = raw.theme;
  if (typeof raw.closeToTray === 'boolean') settings.closeToTray = raw.closeToTray;
  if (typeof raw.startWithWindows === 'boolean') settings.startWithWindows = raw.startWithWindows;
  if (typeof raw.confirmCloseAll === 'boolean') settings.confirmCloseAll = raw.confirmCloseAll;
  if (typeof raw.downloadDir === 'string') settings.downloadDir = text(raw.downloadDir, 500);
  if (typeof raw.toonflowPath === 'string') settings.toonflowPath = text(raw.toonflowPath, 1000);
  const max = Number.parseInt(raw.maxOpenWindows, 10);
  if (Number.isInteger(max)) settings.maxOpenWindows = Math.min(16, Math.max(1, max));
  if (typeof raw.singleWindow === 'boolean') settings.singleWindow = raw.singleWindow;
  if (typeof raw.autoRelayQuota === 'boolean') settings.autoRelayQuota = raw.autoRelayQuota;
  if (typeof raw.perAccountDownloads === 'boolean') settings.perAccountDownloads = raw.perAccountDownloads;
  if (typeof raw.fingerprintSpoof === 'boolean') settings.fingerprintSpoof = raw.fingerprintSpoof;
  if (typeof raw.smartAssign === 'boolean') settings.smartAssign = raw.smartAssign;
  if (typeof raw.restoreOpenAccounts === 'boolean') settings.restoreOpenAccounts = raw.restoreOpenAccounts;
  if (Array.isArray(raw.lastOpenAccountIds)) {
    const seen = new Set();
    settings.lastOpenAccountIds = [];
    for (const id of raw.lastOpenAccountIds) {
      const clean = text(id, 64);
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      settings.lastOpenAccountIds.push(clean);
      if (settings.lastOpenAccountIds.length >= 16) break;
    }
  }
  if (raw.windowBounds && typeof raw.windowBounds === 'object' && !Array.isArray(raw.windowBounds)) {
    const clampNum = (value, min, max) => {
      const n = Number(value);
      return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : null;
    };
    const width = clampNum(raw.windowBounds.width, 980, 2560);
    const height = clampNum(raw.windowBounds.height, 640, 1600);
    const x = clampNum(raw.windowBounds.x, -4096, 4096);
    const y = clampNum(raw.windowBounds.y, -4096, 4096);
    if (width && height) {
      settings.windowBounds = { width, height };
      if (x !== null) settings.windowBounds.x = x;
      if (y !== null) settings.windowBounds.y = y;
    }
  }
  settings.proxyPool = normalizeProxyPool(raw.proxyPool && typeof raw.proxyPool === 'object'
    ? raw.proxyPool
    : DEFAULT_SETTINGS.proxyPool);
  const sleep = Number.parseInt(raw.sleepAfterMinutes, 10);
  if (Number.isInteger(sleep)) settings.sleepAfterMinutes = Math.min(240, Math.max(0, sleep));
  return settings;
}

const AGENT_KINDS = ['openai', 'opencode', 'webhook'];

function normalizeAgent(raw) {
  const item = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const now = new Date().toISOString();
  return {
    id: typeof item.id === 'string' && item.id ? item.id.slice(0, 64) : randomUUID(),
    name: text(item.name, 40) || '未命名 Agent',
    kind: AGENT_KINDS.includes(item.kind) ? item.kind : 'openai',
    baseUrl: text(item.baseUrl, 500),
    model: text(item.model, 120),
    apiKey: typeof item.apiKey === 'string' ? item.apiKey.slice(0, 500) : '',
    apiKeyEnc: typeof item.apiKeyEnc === 'string' ? item.apiKeyEnc.slice(0, 8192) : '',
    skillId: typeof item.skillId === 'string' ? text(item.skillId, 64) : '',
    createdAt: typeof item.createdAt === 'string' && item.createdAt ? item.createdAt.slice(0, 40) : now,
    updatedAt: typeof item.updatedAt === 'string' && item.updatedAt ? item.updatedAt.slice(0, 40) : now,
  };
}

function normalizeAgents(input) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(input) ? input : []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const agent = normalizeAgent(item);
    if (seen.has(agent.id)) agent.id = randomUUID();
    seen.add(agent.id);
    out.push(agent);
    if (out.length >= 32) break;
  }
  return out;
}

function normalizeState(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const accounts = [];
  const ids = new Set();
  for (const item of Array.isArray(input.accounts) ? input.accounts : []) {
    try {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const account = normalizeAccount(item);
      if (ids.has(account.id)) account.id = randomUUID();
      ids.add(account.id);
      accounts.push(account);
    } catch {
      // Skip invalid entries instead of breaking the whole state.
    }
  }
  const skills = normalizeSkills(input.skills);
  const skillIds = new Set(skills.map((skill) => skill.id));
  for (const account of accounts) {
    if (account.skillId && !skillIds.has(account.skillId)) account.skillId = '';
  }
  const agents = normalizeAgents(input.agents);
  for (const agent of agents) {
    if (agent.skillId && !skillIds.has(agent.skillId)) agent.skillId = '';
  }
  const memberIdsAll = new Set([...ids, ...agents.map((agent) => agent.id)]);
  const groups = [];
  const groupIds = new Set();
  for (const item of Array.isArray(input.groups) ? input.groups : []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const memberIds = [];
    const seen = new Set();
    for (const rawId of Array.isArray(item.memberIds) ? item.memberIds : []) {
      const id = text(rawId, 64);
      if (!id || seen.has(id) || !memberIdsAll.has(id)) continue;
      seen.add(id);
      memberIds.push(id);
      if (memberIds.length >= 12) break;
    }
    if (memberIds.length < 2) continue;
    const brief = normalizeSharedBrief(item.brief);
    const group = {
      id: typeof item.id === 'string' && item.id && !groupIds.has(item.id) ? item.id.slice(0, 64) : randomUUID(),
      name: text(item.name, 40) || '群聊',
      memberIds,
      notice: text(item.notice, MAX_NOTICE),
      ...(brief ? { brief } : {}),
      createdAt: typeof item.createdAt === 'string' && item.createdAt ? item.createdAt.slice(0, 40) : new Date().toISOString(),
    };
    groupIds.add(group.id);
    groups.push(group);
    if (groups.length >= 24) break;
  }
  const series = normalizeSeriesRegistry(input.series, groupIds);
  return {
    version: 1,
    settings: normalizeSettings(input.settings),
    accounts,
    skills,
    agents,
    groups,
    series,
  };
}

// Thin series registry: only routing/index fields; project directories stay
// the single source of truth and are scanned on demand.
function normalizeSeriesRegistry(input, validGroupIds = new Set()) {
  const series = [];
  const seriesIds = new Set();
  const projectDirs = new Set();
  for (const item of Array.isArray(input) ? input : []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const projectDir = text(item.projectDir, 1000);
    if (!projectDir) continue;
    const dirKey = projectDir.toLowerCase();
    if (projectDirs.has(dirKey)) continue;
    let id = text(item.id, 60);
    if (!id || seriesIds.has(id)) id = randomUUID();
    seriesIds.add(id);
    projectDirs.add(dirKey);
    const groupId = text(item.groupId, 64);
    series.push({
      id,
      title: text(item.title, 80) || '未命名系列',
      projectDir,
      trackId: normalizeTrackId(item.trackId) || 'short_video',
      groupId: validGroupIds.has(groupId) ? groupId : '',
      activeEpisode: text(item.activeEpisode, 24).toUpperCase(),
      createdAt: typeof item.createdAt === 'string' && item.createdAt ? item.createdAt.slice(0, 40) : new Date().toISOString(),
    });
    if (series.length >= 50) break;
  }
  return series;
}

module.exports = {
  PROXY_MODES,
  DEFAULT_SETTINGS,
  DEFAULT_PROXY,
  MAX_AVATAR_BYTES,
  text,
  normalizeProxy,
  normalizeAvatar,
  normalizeColor,
  normalizeTags,
  normalizeAccount,
  normalizeAgent,
  normalizeAgents,
  normalizeProxyPool,
  normalizeSettings,
  normalizeState,
  normalizeSeriesRegistry,
};
