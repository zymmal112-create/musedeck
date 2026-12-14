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

function pickFromPool(values, index) {
  const list = parseStatePool(values);
  if (!list.length) return '';
  const raw = Math.floor(Number(index) || 0);
  return list[((raw % list.length) + list.length) % list.length];
}

function pickState(states, index) {
  return pickFromPool(states, index);
}

function pickCity(cities, index) {
  return pickFromPool(cities, index);
}

function renderUsername(template, { sid = '', st = '', city = '' } = {}) {
  let out = String(template || '');
  if (city) out = out.replaceAll('{city}', String(city));
  else out = out.replaceAll('-city-{city}', '').replaceAll('{city}', '');
  return out
    .replaceAll('{sid}', String(sid))
    .replaceAll('{st}', String(st))
    .replaceAll('{state}', String(st));
}

function buildPoolProxy(pool, { sid = generateSid(), st = '', city = '' } = {}) {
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
    username: renderUsername(template, { sid, st, city }),
    password,
    passwordEnc: '',
    bypass: '<local>',
  };
}

function poolAppliesTo(proxy) {
  return !proxy || proxy.mode === 'system' || proxy.mode === 'direct';
}

// Fingerprint defaults for pool-assigned accounts: timezone should match
// the egress state and geolocation the assigned city, instead of falling
// back to the system timezone (which would fingerprint-mismatch the IP).
const STATE_TIMEZONES = {
  florida: 'America/New_York',
  georgia: 'America/New_York',
  virginia: 'America/New_York',
  pennsylvania: 'America/New_York',
  massachusetts: 'America/New_York',
  newyork: 'America/New_York',
  michigan: 'America/New_York',
  ohio: 'America/New_York',
  northcarolina: 'America/New_York',
  illinois: 'America/Chicago',
  texas: 'America/Chicago',
  nevada: 'America/Los_Angeles',
  california: 'America/Los_Angeles',
  washington: 'America/Los_Angeles',
  oregon: 'America/Los_Angeles',
  arizona: 'America/Phoenix',
  colorado: 'America/Denver',
  utah: 'America/Denver',
};

const CITY_GEO = {
  tampa: [27.9506, -82.4572],
  chicago: [41.8781, -87.6298],
  virginiabeach: [36.8529, -75.978],
  houston: [29.7604, -95.3698],
  boston: [42.3601, -71.0589],
  lasvegas: [36.1699, -115.1398],
  philadelphia: [39.9526, -75.1652],
  miami: [25.7617, -80.1918],
  atlanta: [33.749, -84.388],
  dallas: [32.7767, -96.797],
  phoenix: [33.4484, -112.074],
  seattle: [47.6062, -122.3321],
  losangeles: [34.0522, -118.2437],
  sandiego: [32.7157, -117.1611],
  denver: [39.7392, -104.9903],
  newyork: [40.7128, -74.006],
  norfolk: [36.8508, -76.2859],
};

function normalizePlaceKey(value) {
  return String(value || '').toLowerCase().replace(/[\s_-]+/g, '');
}

function timezoneForState(st) {
  return STATE_TIMEZONES[normalizePlaceKey(st)] || '';
}

function geoForCity(city) {
  const geo = CITY_GEO[normalizePlaceKey(city)];
  return geo ? { lat: geo[0], lon: geo[1] } : null;
}

function poolLocale(pool) {
  const match = String((pool && pool.usernameTemplate) || '').match(/-region-([A-Za-z]{2})/i);
  return match && match[1].toUpperCase() === 'US' ? 'en-US' : '';
}

module.exports = {
  generateSid,
  parseStatePool,
  pickState,
  pickCity,
  renderUsername,
  buildPoolProxy,
  poolAppliesTo,
  timezoneForState,
  geoForCity,
  poolLocale,
  POOL_MODES,
};
