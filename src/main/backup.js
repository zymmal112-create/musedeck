'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { session } = require('electron');
const { encryptJson, decryptJson, sha256 } = require('./lib/crypto');
const { randomUUID } = require('node:crypto');
const { normalizeAccount, normalizeAgent } = require('./lib/validation');
const { MAX_NOTICE } = require('./lib/chatroom');
const { normalizeSkill } = require('./lib/skills');
const { partitionFor } = require('./windows');
const MAX_GROUP_MEMBERS = 12;

const FORMAT = 'musedeck-backup';
const VERSION = 1;
const MAX_FILE_BYTES = 64 * 1024 * 1024;

function cookieUrl(cookie) {
  const domain = String(cookie.domain || '').replace(/^\./, '');
  const scheme = cookie.secure ? 'https' : 'http';
  const cookiePath = cookie.path && cookie.path.startsWith('/') ? cookie.path : '/';
  return `${scheme}://${domain}${cookiePath}`;
}

function cookieForExport(cookie) {
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    hostOnly: Boolean(cookie.hostOnly),
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
    session: cookie.session,
    expirationDate: cookie.expirationDate,
  };
}

function cookieRestoreDetails(cookie) {
  if (!cookie || !cookie.name || typeof cookie.value !== 'string') return null;
  const details = {
    url: cookieUrl(cookie),
    name: cookie.name,
    value: cookie.value,
    path: cookie.path && cookie.path.startsWith('/') ? cookie.path : '/',
    secure: Boolean(cookie.secure),
    httpOnly: Boolean(cookie.httpOnly),
  };
  // Electron's cookies.set normalizes a supplied domain with a leading dot,
  // which widens a host-only cookie to subdomains. Omitting domain keeps the
  // cookie host-only for the URL host.
  if (!cookie.hostOnly) details.domain = cookie.domain;
  if (['unspecified', 'no_restriction', 'lax', 'strict'].includes(cookie.sameSite)) {
    details.sameSite = cookie.sameSite;
  }
  if (!cookie.session && Number.isFinite(cookie.expirationDate)) {
    details.expirationDate = cookie.expirationDate;
  }
  return details;
}

async function exportBackup({ accounts, settings, skills = [], agents = [], groups = [], chatHistory = {}, password, filePath, appVersion }) {
  if (!filePath) throw new Error('未选择保存位置');
  const sessions = {};
  let cookieCount = 0;
  for (const account of accounts) {
    const ses = session.fromPartition(partitionFor(account.id));
    let cookies = [];
    try {
      cookies = await ses.cookies.get({});
    } catch {
      cookies = [];
    }
    sessions[account.id] = { cookies: cookies.map(cookieForExport) };
    cookieCount += cookies.length;
  }

  const payload = {
    format: FORMAT,
    version: VERSION,
    appVersion,
    exportedAt: new Date().toISOString(),
    settings,
    accounts,
    skills,
    agents,
    groups,
    chatHistory,
    sessions,
  };
  const encrypted = encryptJson(payload, password);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, encrypted, { mode: 0o600 });
  return {
    filePath,
    bytes: encrypted.length,
    sha256: sha256(encrypted),
    accounts: accounts.length,
    cookies: cookieCount,
  };
}

async function restoreCookies(account, cookies) {
  const ses = session.fromPartition(partitionFor(account.id));
  let restored = 0;
  let failed = 0;
  let firstError = '';
  for (const cookie of Array.isArray(cookies) ? cookies : []) {
    const details = cookieRestoreDetails(cookie);
    if (!details) continue;
    try {
      await ses.cookies.set(details);
      restored += 1;
    } catch (err) {
      failed += 1;
      if (!firstError) firstError = err.message;
    }
  }
  return { restored, failed, firstError };
}

async function importBackup({ filePath, password }) {
  if (!filePath) throw new Error('未选择备份文件');
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_FILE_BYTES) throw new Error('备份文件过大');
  const payload = decryptJson(fs.readFileSync(filePath), password);
  if (!payload || payload.format !== FORMAT) throw new Error('不是 MuseDeck 备份文件');
  if (Number(payload.version) > VERSION) throw new Error('备份来自更高版本，请先升级 MuseDeck');
  const sourceAccounts = Array.isArray(payload.accounts) ? payload.accounts : [];
  if (!sourceAccounts.length) throw new Error('备份中没有任何账号');
  if (sourceAccounts.length > 100) throw new Error('备份中的账号数量异常');

  const imported = [];
  const skipped = [];
  const idMap = {};
  let cookiesRestored = 0;
  let cookiesFailed = 0;
  let firstCookieError = '';

  for (const raw of sourceAccounts) {
    try {
      const account = normalizeAccount({ ...raw, id: '' }, { fallbackName: '导入账号' });
      if (raw.id) idMap[raw.id] = account.id;
      const sourceCookies = payload.sessions && raw.id ? payload.sessions[raw.id] : null;
      const stats = await restoreCookies(account, sourceCookies && sourceCookies.cookies);
      cookiesRestored += stats.restored;
      cookiesFailed += stats.failed;
      if (!firstCookieError && stats.firstError) firstCookieError = stats.firstError;
      imported.push(account);
    } catch (err) {
      skipped.push(err.message);
    }
  }

  if (!imported.length) throw new Error('备份中没有可导入的账号');
  return {
    accounts: imported,
    skills: Array.isArray(payload.skills) ? payload.skills : [],
    agents: Array.isArray(payload.agents) ? payload.agents : [],
    groups: Array.isArray(payload.groups) ? payload.groups : [],
    chatHistory: payload.chatHistory && typeof payload.chatHistory === 'object' ? payload.chatHistory : {},
    idMap,
    skipped,
    cookiesRestored,
    cookiesFailed,
    firstCookieError,
    exportedAt: payload.exportedAt || '',
    sourceVersion: payload.appVersion || '',
  };
}

// Pure merge planning for backup import: appends imported skills/groups/
// accounts with collision-safe ids and remaps every cross-reference
// (account.skillId, group.memberIds, chat-history keys) to the new ids.
function mergeBackupData(current, imported) {
  const skillIdMap = new Map();
  const skillsToAppend = [];
  const skillIds = new Set((current.skills || []).map((skill) => skill.id));
  for (const rawSkill of imported.skills || []) {
    if (!rawSkill || typeof rawSkill !== 'object') continue;
    const skill = normalizeSkill(rawSkill);
    if (!skill.content.trim()) continue;
    const oldId = typeof rawSkill.id === 'string' ? rawSkill.id : '';
    if (skillIds.has(skill.id)) skill.id = randomUUID();
    skillIds.add(skill.id);
    if (oldId) skillIdMap.set(oldId, skill.id);
    skillsToAppend.push(skill);
  }
  const accountIdMap = imported.idMap || {};
  const accountsToAppend = (imported.accounts || []).map((account) => ({
    ...account,
    skillId: skillIdMap.get(account.skillId) || '',
  }));
  const agentIdMap = {};
  const agentsToAppend = [];
  const agentIds = new Set((current.agents || []).map((agent) => agent.id));
  for (const rawAgent of imported.agents || []) {
    if (!rawAgent || typeof rawAgent !== 'object') continue;
    const agent = normalizeAgent(rawAgent);
    const oldId = typeof rawAgent.id === 'string' ? rawAgent.id : '';
    if (agentIds.has(agent.id)) agent.id = randomUUID();
    agentIds.add(agent.id);
    if (oldId) agentIdMap[oldId] = agent.id;
    agent.skillId = skillIdMap.get(rawAgent.skillId) || '';
    agentsToAppend.push(agent);
  }
  const groupIdMap = new Map();
  const groupsToAppend = [];
  const groupIds = new Set((current.groups || []).map((group) => group.id));
  for (const rawGroup of imported.groups || []) {
    if (!rawGroup || typeof rawGroup !== 'object') continue;
    const memberIds = [...new Set((Array.isArray(rawGroup.memberIds) ? rawGroup.memberIds : [])
      .map((id) => accountIdMap[id] || agentIdMap[id]).filter(Boolean))].slice(0, MAX_GROUP_MEMBERS);
    if (memberIds.length < 2) continue;
    const group = {
      id: typeof rawGroup.id === 'string' && rawGroup.id && !groupIds.has(rawGroup.id) ? rawGroup.id : randomUUID(),
      name: String(rawGroup.name || '群聊').trim().slice(0, 40) || '群聊',
      memberIds,
      notice: String(rawGroup.notice || '').trim().slice(0, MAX_NOTICE),
      createdAt: typeof rawGroup.createdAt === 'string' && rawGroup.createdAt ? rawGroup.createdAt : new Date().toISOString(),
    };
    groupIds.add(group.id);
    if (rawGroup.id) groupIdMap.set(rawGroup.id, group.id);
    groupsToAppend.push(group);
  }
  return {
    skillsToAppend,
    accountsToAppend,
    agentsToAppend,
    groupsToAppend,
    accountIdMap,
    agentIdMap,
    groupIdMap: Object.fromEntries(groupIdMap),
  };
}

function lookupMappedId(map, id) {
  if (!map || typeof map !== 'object' || typeof id !== 'string' || !id) return '';
  return Object.prototype.hasOwnProperty.call(map, id) ? map[id] : '';
}

// Remaps chat-history conversation keys and the member ids stored on each
// message so imported conversations keep linking to the newly created
// accounts/agents/groups instead of the old ids from the backup.
function remapChatHistory(history, { accountIdMap = {}, agentIdMap = {}, groupIdMap = {} } = {}) {
  const out = {};
  if (!history || typeof history !== 'object' || Array.isArray(history)) return out;
  for (const [key, list] of Object.entries(history)) {
    if (!Array.isArray(list)) continue;
    let nextKey = '';
    if (key.startsWith('s:')) {
      const oldId = key.slice(2);
      const mapped = lookupMappedId(accountIdMap, oldId) || lookupMappedId(agentIdMap, oldId);
      if (mapped) nextKey = `s:${mapped}`;
    } else if (key.startsWith('g:')) {
      const mapped = lookupMappedId(groupIdMap, key.slice(2));
      if (mapped) nextKey = `g:${mapped}`;
    }
    if (!nextKey) continue;
    out[nextKey] = list.map((message) => {
      if (!message || typeof message !== 'object' || Array.isArray(message) || typeof message.id !== 'string') {
        return message;
      }
      const mapped = lookupMappedId(accountIdMap, message.id) || lookupMappedId(agentIdMap, message.id);
      return mapped ? { ...message, id: mapped } : message;
    });
  }
  return out;
}

module.exports = {
  exportBackup,
  importBackup,
  mergeBackupData,
  remapChatHistory,
  cookieForExport,
  cookieRestoreDetails,
  FORMAT,
};
