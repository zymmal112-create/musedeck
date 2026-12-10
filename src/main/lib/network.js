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

// Per-account linkage risk after an audit: 2 = high, 1 = medium, 0 = low.
// Based only on what the audit measured (shared egress, hosting/proxy IPs,
// system/direct sharing the machine exit, timezone/locale mismatch).
function assessAccountRisks(results) {
  const items = Array.isArray(results) ? results : [];
  const { groups } = groupEgress(items);
  const sharedIds = new Set(groups.filter((group) => group.count > 1).flatMap((group) => group.ids));
  const risks = new Map();
  for (const item of items) {
    if (!item || !item.id) continue;
    const reasons = [];
    let level = 0;
    const raise = (next) => { level = Math.max(level, next); };
    if (sharedIds.has(item.id)) {
      raise(2);
      reasons.push('多号共用同一出口 IP');
    }
    if (item.geo && item.geo.hosting) {
      raise(2);
      reasons.push('机房/数据中心 IP');
    }
    if (item.geo && item.geo.proxy) {
      raise(1);
      reasons.push('出口被标记为代理服务');
    }
    if (item.unknown) {
      raise(2);
      reasons.push('跟随系统，与其它账号共用本机出口');
    } else if (item.mode === 'direct') {
      raise(1);
      reasons.push('直连共用本机出口');
    }
    if (!item.ok && !item.unknown) {
      raise(1);
      reasons.push('出口检测失败，未确认独立性');
    }
    if (item.suggestion && (item.currentTimezone !== item.suggestion.timezone || item.currentLocale !== item.suggestion.locale)) {
      raise(1);
      reasons.push('时区/语言与出口地区不一致');
    }
    if (item.geo && Number.isFinite(item.geo.lat) && Number.isFinite(item.geo.lon)
      && (item.currentGeoLat !== item.geo.lat || item.currentGeoLon !== item.geo.lon)) {
      raise(1);
      if (!reasons.some((reason) => reason.includes('不一致'))) reasons.push('地理位置未匹配到出口地区');
    }
    if (item.fingerprintSpoof === false) {
      raise(1);
      reasons.push('指纹噪声已关闭，设备指纹与本机一致');
    }
    if (Number.isFinite(item.stickyMinutes) && item.stickyMinutes > 0 && item.stickyMinutes < 720) {
      raise(1);
      reasons.push(`代理粘性时长较短（约 ${item.stickyMinutes} 分钟），IP 会定期轮换`);
    }
    const bypass = String(item.proxyBypass || '').toLowerCase();
    if (bypass && (bypass.includes('muse') || bypass.includes('*'))) {
      raise(2);
      reasons.push('代理绕行规则包含 muse.ai 或通配符，可能绕过代理直连');
    }
    risks.set(item.id, { level, reasons });
  }
  return risks;
}

function summarizeAudit(results) {
  const items = Array.isArray(results) ? results : [];
  const { groups, shared } = groupEgress(items);
  const risks = assessAccountRisks(items);
  for (const item of items) {
    if (item && item.id) item.risk = risks.get(item.id) || { level: 0, reasons: [] };
  }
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
    highRisk: items.filter((item) => item && item.risk && item.risk.level === 2).length,
    mediumRisk: items.filter((item) => item && item.risk && item.risk.level === 1).length,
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
  assessAccountRisks,
  summarizeAudit,
  proxyFingerprint,
  findDuplicateProxies,
  safeFolderName,
  downloadDirFor,
};
