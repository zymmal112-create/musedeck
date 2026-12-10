'use strict';

const TIMEZONE_RE = /^([A-Za-z_]+\/[A-Za-z_]+|UTC)$/;
const LOCALE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/i;

function sanitizeTimezone(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text || text.length > 48) return '';
  return TIMEZONE_RE.test(text) ? text : '';
}

function sanitizeLocale(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text || text.length > 35 || !LOCALE_RE.test(text)) return '';
  const parts = text.split('-');
  parts[0] = parts[0].toLowerCase();
  for (let i = 1; i < parts.length; i += 1) {
    const part = parts[i];
    if (part.length === 2) parts[i] = part.toUpperCase();
    else if (part.length === 4) parts[i] = part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
    else parts[i] = part.toLowerCase();
  }
  return parts.join('-');
}

const COUNTRY_LOCALES = {
  CN: 'zh-CN',
  TW: 'zh-TW',
  HK: 'zh-HK',
  MO: 'zh-HK',
  SG: 'en-SG',
  US: 'en-US',
  GB: 'en-GB',
  UK: 'en-GB',
  CA: 'en-CA',
  AU: 'en-AU',
  NZ: 'en-NZ',
  JP: 'ja-JP',
  KR: 'ko-KR',
  DE: 'de-DE',
  FR: 'fr-FR',
  ES: 'es-ES',
  IT: 'it-IT',
  NL: 'nl-NL',
  PT: 'pt-PT',
  BR: 'pt-BR',
  RU: 'ru-RU',
  IN: 'en-IN',
  ID: 'id-ID',
  TH: 'th-TH',
  VN: 'vi-VN',
  PH: 'en-PH',
  MY: 'ms-MY',
  TR: 'tr-TR',
  AE: 'ar-AE',
  SA: 'ar-SA',
  PL: 'pl-PL',
  SE: 'sv-SE',
  NO: 'nb-NO',
  DK: 'da-DK',
  FI: 'fi-FI',
  CH: 'de-CH',
  AT: 'de-AT',
  IE: 'en-IE',
  MX: 'es-MX',
  AR: 'es-AR',
  ZA: 'en-ZA',
};

function localeForCountry(code) {
  if (typeof code !== 'string') return 'en-US';
  return COUNTRY_LOCALES[code.trim().toUpperCase()] || 'en-US';
}

function suggestionFromGeo(geo) {
  if (!geo || typeof geo !== 'object') return null;
  const timezone = sanitizeTimezone(geo.timezone);
  if (!timezone) return null;
  return {
    timezone,
    locale: localeForCountry(geo.countryCode),
  };
}

function hashSeed(value) {
  const text = String(value || '');
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const GPU_PROFILES = [
  { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 580 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon(TM) Vega 8 Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)' },
];

// One stable seed derives the whole per-account fingerprint profile, the
// same model fingerprint-chromium uses with its --fingerprint=<seed> flag.
function profileFromSeed(seedKey) {
  const rng = mulberry32(hashSeed(seedKey));
  const gpu = GPU_PROFILES[Math.floor(rng() * GPU_PROFILES.length)];
  const cores = [4, 8, 8, 12, 16][Math.floor(rng() * 5)];
  const memory = [4, 8, 8][Math.floor(rng() * 3)];
  const canvasSeed = Math.floor(rng() * 4294967296) >>> 0;
  return {
    gpuVendor: gpu.vendor,
    gpuRenderer: gpu.renderer,
    hardwareConcurrency: cores,
    deviceMemory: memory,
    canvasSeed,
  };
}

// Runs before page scripts on every new document (registered via CDP
// Page.addScriptToEvaluateOnNewDocument). Canvas/WebGL results get a
// per-account seeded noise so each account presents a stable but distinct
// fingerprint; patched functions report a native-code toString.
function buildFingerprintScript(seedKey) {
  const profile = profileFromSeed(seedKey);
  return [
    '(function () {',
    'try {',
    'if (window.__musedeckFp) return;',
    'try { Object.defineProperty(window, "__musedeckFp", { value: true, configurable: true }); } catch (e) { window.__musedeckFp = true; }',
    `var SEED = ${profile.canvasSeed} >>> 0;`,
    'var patched = [];',
    'function mark(fn) { patched.push(fn); return fn; }',
    'var origToString = Function.prototype.toString;',
    'Function.prototype.toString = function () { try { if (patched.indexOf(this) >= 0) return "function " + (this.name || "") + "() { [native code] }"; } catch (e) {} return origToString.call(this); };',
    'function noiseAt(x, y) { var h = (SEED ^ Math.imul(x, 374761393) ^ Math.imul(y, 668265263)) >>> 0; h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16; return (h % 3) - 1; }',
    'function addNoise(ctx, ox, oy, w, h) { try { var img = origGetImageData.call(ctx, 0, 0, w, h); var d = img.data; for (var y = 0; y < h; y++) { for (var x = 0; x < w; x++) { var i = (y * w + x) * 4; var n = noiseAt(x + ox, y + oy); if (n) { d[i] += n; d[i + 1] += n; d[i + 2] += n; } } } ctx.putImageData(img, 0, 0); } catch (e) {} }',
    'var origGetImageData = null;',
    'function noisyCopy(source) { var c = document.createElement("canvas"); c.width = source.width; c.height = source.height; var ctx = c.getContext("2d"); if (!ctx) return null; ctx.drawImage(source, 0, 0); if (source.width * source.height <= 2000000) addNoise(ctx, 0, 0, source.width, source.height); return c; }',
    'if (window.HTMLCanvasElement && HTMLCanvasElement.prototype) {',
    'var origToDataURL = HTMLCanvasElement.prototype.toDataURL;',
    'HTMLCanvasElement.prototype.toDataURL = mark(function toDataURL(type, quality) { try { var c = noisyCopy(this); if (c) return c.toDataURL(type, quality); } catch (e) {} return origToDataURL.call(this, type, quality); });',
    'var origToBlob = HTMLCanvasElement.prototype.toBlob;',
    'HTMLCanvasElement.prototype.toBlob = mark(function toBlob(cb, type, quality) { try { var c = noisyCopy(this); if (c) return c.toBlob(cb, type, quality); } catch (e) {} return origToBlob.call(this, cb, type, quality); });',
    '}',
    'if (window.CanvasRenderingContext2D && CanvasRenderingContext2D.prototype) {',
    'origGetImageData = CanvasRenderingContext2D.prototype.getImageData;',
    'CanvasRenderingContext2D.prototype.getImageData = mark(function getImageData(x, y, w, h) { var img = origGetImageData.call(this, x, y, w, h); try { if (w * h <= 2000000) { var d = img.data; for (var yy = 0; yy < h; yy++) { for (var xx = 0; xx < w; xx++) { var i = (yy * w + xx) * 4; var n = noiseAt(xx + (x | 0), yy + (y | 0)); if (n) { d[i] += n; d[i + 1] += n; d[i + 2] += n; } } } } } catch (e) {} return img; });',
    '} else { origGetImageData = function () { return { data: [] }; }; }',
    'function patchGL(proto) { if (!proto || !proto.getParameter) return; var orig = proto.getParameter; proto.getParameter = mark(function getParameter(p) { if (p === 37445) return ' + JSON.stringify(profile.gpuVendor) + '; if (p === 37446) return ' + JSON.stringify(profile.gpuRenderer) + '; return orig.call(this, p); }); }',
    'if (window.WebGLRenderingContext) patchGL(WebGLRenderingContext.prototype);',
    'if (window.WebGL2RenderingContext) patchGL(WebGL2RenderingContext.prototype);',
    'try {',
    'var navProto = Object.getPrototypeOf(window.navigator);',
    'if (navProto) {',
    `try { Object.defineProperty(navProto, "hardwareConcurrency", { get: function () { return ${profile.hardwareConcurrency}; }, configurable: true }); } catch (e) {}`,
    `if ("deviceMemory" in window.navigator) { try { Object.defineProperty(navProto, "deviceMemory", { get: function () { return ${profile.deviceMemory}; }, configurable: true }); } catch (e) {} }`,
    'try { Object.defineProperty(navProto, "webdriver", { get: function () { return false; }, configurable: true }); } catch (e) {}',
    '}',
    '} catch (e) {}',
    '} catch (e) {}',
    '})();',
  ].filter(Boolean).join('\n');
}

module.exports = {
  sanitizeTimezone,
  sanitizeLocale,
  localeForCountry,
  suggestionFromGeo,
  COUNTRY_LOCALES,
  hashSeed,
  mulberry32,
  GPU_PROFILES,
  profileFromSeed,
  buildFingerprintScript,
};
