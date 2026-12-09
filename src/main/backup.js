'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { session } = require('electron');
const { encryptJson, decryptJson, sha256 } = require('./lib/crypto');
const { normalizeAccount } = require('./lib/validation');
const { partitionFor } = require('./windows');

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
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
    session: cookie.session,
    expirationDate: cookie.expirationDate,
  };
}

async function exportBackup({ accounts, settings, password, filePath, appVersion }) {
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
    if (!cookie || !cookie.name || typeof cookie.value !== 'string') continue;
    const url = cookieUrl(cookie);
    try {
      const details = {
        url,
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path && cookie.path.startsWith('/') ? cookie.path : '/',
        secure: Boolean(cookie.secure),
        httpOnly: Boolean(cookie.httpOnly),
      };
      if (['unspecified', 'no_restriction', 'lax', 'strict'].includes(cookie.sameSite)) {
        details.sameSite = cookie.sameSite;
      }
      if (!cookie.session && Number.isFinite(cookie.expirationDate)) {
        details.expirationDate = cookie.expirationDate;
      }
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
  let cookiesRestored = 0;
  let cookiesFailed = 0;
  let firstCookieError = '';

  for (const raw of sourceAccounts) {
    try {
      const account = normalizeAccount({ ...raw, id: '' }, { fallbackName: '导入账号' });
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
    skipped,
    cookiesRestored,
    cookiesFailed,
    firstCookieError,
    exportedAt: payload.exportedAt || '',
    sourceVersion: payload.appVersion || '',
  };
}

module.exports = { exportBackup, importBackup, FORMAT };
