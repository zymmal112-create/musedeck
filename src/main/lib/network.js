'use strict';

const path = require('node:path');

function normalizeIp(value) {
  if (typeof value !== 'string') return '';
  const ip = value.trim();
  if (!ip || ip.length > 64) return '';
  return ip;
}

function groupEgress(results) {
  const items = Array.isArray(results) ? results : [];
  const map = new Map();
  for (const item of items) {
    if (!item || !item.ok) continue;
    const ip = normalizeIp(item.ip);
    if (!ip) continue;
    if (!map.has(ip)) map.set(ip, []);
    map.get(ip).push({ id: item.id, name: item.name || '' });
  }
  const groups = Array.from(map.entries())
    .map(([ip, members]) => ({
      ip,
      count: members.length,
      ids: members.map((member) => member.id),
      names: members.map((member) => member.name),
    }))
    .sort((a, b) => b.count - a.count || a.ip.localeCompare(b.ip));
  return { groups, shared: groups.filter((group) => group.count > 1) };
}

function summarizeAudit(results) {
  const items = Array.isArray(results) ? results : [];
  const { groups, shared } = groupEgress(items);
  const ok = items.filter((item) => item && item.ok && item.ip).length;
  const failed = items.filter((item) => item && !item.ok).length;
  const sharedIds = new Set(shared.flatMap((group) => group.ids));
  return {
    total: items.length,
    ok,
    failed,
    independent: groups.filter((group) => group.count === 1).length,
    sharedGroups: shared.length,
    sharedAccounts: sharedIds.size,
    unknown: items.filter((item) => item && item.unknown).length,
    hosting: items.filter((item) => item && item.geo && item.geo.hosting).length,
    groups,
    shared,
  };
}

function proxyFingerprint(proxy) {
  if (!proxy || typeof proxy !== 'object') return '';
  if (proxy.mode === 'system') return 'system';
  if (proxy.mode === 'direct') return 'direct';
  if (!['http', 'https', 'socks5'].includes(proxy.mode)) return '';
  return `${proxy.mode}://${String(proxy.host || '').trim().toLowerCase()}:${Number(proxy.port) || 0}`;
}

function findDuplicateProxies(accounts) {
  const list = Array.isArray(accounts) ? accounts : [];
  const map = new Map();
  for (const account of list) {
    const fingerprint = proxyFingerprint(account && account.proxy);
    if (!fingerprint || fingerprint === 'system' || fingerprint === 'direct') continue;
    if (!map.has(fingerprint)) map.set(fingerprint, []);
    map.get(fingerprint).push({ id: account.id, name: account.name || '' });
  }
  return Array.from(map.entries())
    .filter(([, members]) => members.length > 1)
    .map(([fingerprint, members]) => ({
      proxy: fingerprint,
      count: members.length,
      ids: members.map((member) => member.id),
      names: members.map((member) => member.name),
    }));
}

function safeFolderName(name, id) {
  const base = String(name || '账号')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40) || '账号';
  const suffix = String(id || '').slice(0, 4);
  return suffix ? `${base}-${suffix}` : base;
}

function downloadDirFor({ baseDir, account, perAccount }) {
  if (!baseDir) return '';
  if (!perAccount) return baseDir;
  return path.join(baseDir, safeFolderName(account && account.name, account && account.id));
}

module.exports = {
  normalizeIp,
  groupEgress,
  summarizeAudit,
  proxyFingerprint,
  findDuplicateProxies,
  safeFolderName,
  downloadDirFor,
};
