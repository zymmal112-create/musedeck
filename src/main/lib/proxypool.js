'use strict';

const { randomBytes } = require('node:crypto');

const SID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const POOL_MODES = ['http', 'https', 'socks5'];

function generateSid(length = 8) {
  const bytes = randomBytes(length);
  let out = '';
  for (const byte of bytes) out += SID_CHARS[byte % SID_CHARS.length];
  return out;
}

function parseStatePool(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value !== 'string') return [];
  const seen = new Set();
  const out = [];
  for (const part of value.split(/[,，]/)) {
    const state = part.trim();
    if (!state || seen.has(state)) continue;
    seen.add(state);
    out.push(state);
  }
  return out;
}

function pickState(states, index) {
  const list = parseStatePool(states);
  if (!list.length) return '';
  const raw = Math.floor(Number(index) || 0);
  return list[((raw % list.length) + list.length) % list.length];
}

function renderUsername(template, { sid = '', st = '' } = {}) {
  return String(template || '')
    .replaceAll('{sid}', String(sid))
    .replaceAll('{st}', String(st))
    .replaceAll('{state}', String(st));
}

function buildPoolProxy(pool, { sid = generateSid(), st = '' } = {}) {
  if (!pool || pool.enabled !== true) return null;
  const host = String(pool.host || '').trim();
  const port = Number(pool.port) || 0;
  const template = String(pool.usernameTemplate || '').trim();
  const password = String(pool.password || '');
  if (!host || !port || !template || !password) return null;
  return {
    mode: POOL_MODES.includes(pool.mode) ? pool.mode : 'http',
    host,
    port,
    username: renderUsername(template, { sid, st }),
    password,
    passwordEnc: '',
    bypass: '<local>',
  };
}

function poolAppliesTo(proxy) {
  return !proxy || proxy.mode === 'system' || proxy.mode === 'direct';
}

module.exports = {
  generateSid,
  parseStatePool,
  pickState,
  renderUsername,
  buildPoolProxy,
  poolAppliesTo,
  POOL_MODES,
};
