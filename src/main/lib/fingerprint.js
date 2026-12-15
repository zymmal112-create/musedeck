'use strict';

const TIMEZONE_RE = /^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){1,2})$/;
const LOCALE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/i;

function sanitizeTimezone(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text || text.length > 48) return '';
  if (!TIMEZONE_RE.test(text)) return '';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: text });
  } catch {
    return '';
  }
  return text;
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

const SCREEN_PROFILES = [
  [1920, 1080],
  [2560, 1440],
  [1536, 864],
  [1920, 1200],
  [1680, 1050],
  [1366, 768],
];

// One stable seed derives the whole per-account fingerprint profile, the
// same model fingerprint-chromium uses with its --fingerprint=<seed> flag.
function profileFromSeed(seedKey) {
  const rng = mulberry32(hashSeed(seedKey));
  const gpu = GPU_PROFILES[Math.floor(rng() * GPU_PROFILES.length)];
  const cores = [4, 8, 8, 12, 16][Math.floor(rng() * 5)];
  const memory = [4, 8, 8][Math.floor(rng() * 3)];
  const screen = SCREEN_PROFILES[Math.floor(rng() * SCREEN_PROFILES.length)];
  const canvasSeed = Math.floor(rng() * 4294967296) >>> 0;
  return {
    gpuVendor: gpu.vendor,
    gpuRenderer: gpu.renderer,
    hardwareConcurrency: cores,
    deviceMemory: memory,
    screenWidth: screen[0],
    screenHeight: screen[1],
    canvasSeed,
  };
}

const PLATFORM_VERSIONS = ['10.0.0', '13.0.0', '15.0.0', '1.0.0'];

// Per-account UA-CH metadata derived from the shared UA string: brands and
// versions stay consistent with the UA, only platformVersion varies by seed
// so uaData.getHighEntropyValues() does not present one identical machine
// profile across every account.
function userAgentMetadataFor(seedKey, userAgent) {
  const match = /Chrome\/(\d+)\.([\d.]+)/.exec(String(userAgent || ''));
  if (!match) return null;
  const major = match[1];
  const full = `${match[1]}.${match[2]}`;
  return {
    brands: [
      { brand: 'Chromium', version: major },
      { brand: 'Google Chrome', version: major },
      { brand: 'Not(A:Brand', version: '99' },
    ],
    fullVersionList: [
      { brand: 'Chromium', version: full },
      { brand: 'Google Chrome', version: full },
      { brand: 'Not(A:Brand', version: '99.0.0.0' },
    ],
    platform: 'Windows',
    platformVersion: PLATFORM_VERSIONS[hashSeed(seedKey) % PLATFORM_VERSIONS.length],
    architecture: 'x86',
    model: '',
    mobile: false,
    bitness: '64',
  };
}

function acceptLanguageFor(locale) {
  const clean = sanitizeLocale(locale);
  if (!clean) return '';
  const parts = [clean];
  const base = clean.split('-')[0];
  if (base && base !== clean) parts.push(base);
  if (!parts.includes('en')) parts.push('en');
  return parts.map((part, index) => (index === 0 ? part : `${part};q=${(1 - index * 0.1).toFixed(1)}`)).join(',');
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
    'var origMeasureText = CanvasRenderingContext2D.prototype.measureText;',
    'if (origMeasureText) {',
    'CanvasRenderingContext2D.prototype.measureText = mark(function measureText(text) { var m = origMeasureText.call(this, text); try { var s = String(text); var h = SEED >>> 0; for (var i = 0; i < s.length; i += 1) { h = Math.imul(h ^ s.charCodeAt(i), 2654435761); } var off = (((h >>> 0) % 7) - 3) / 64; var o = {}; var props = ["width", "actualBoundingBoxLeft", "actualBoundingBoxRight", "actualBoundingBoxAscent", "actualBoundingBoxDescent", "fontBoundingBoxAscent", "fontBoundingBoxDescent"]; for (var k = 0; k < props.length; k += 1) { var prop = props[k]; if (prop in m) o[prop] = m[prop] + off; } return o; } catch (e) { return m; } });',
    '}',
    '} else { origGetImageData = function () { return { data: [] }; }; }',
    'function patchGL(proto) { if (!proto || !proto.getParameter) return; var orig = proto.getParameter; proto.getParameter = mark(function getParameter(p) { if (p === 37445) return ' + JSON.stringify(profile.gpuVendor) + '; if (p === 37446) return ' + JSON.stringify(profile.gpuRenderer) + '; return orig.call(this, p); }); }',
    'if (window.WebGLRenderingContext) patchGL(WebGLRenderingContext.prototype);',
    'if (window.WebGL2RenderingContext) patchGL(WebGL2RenderingContext.prototype);',
    `try { if (window.Screen && Screen.prototype) { var sw = ${profile.screenWidth}, sh = ${profile.screenHeight}; function defS(name, val) { try { Object.defineProperty(Screen.prototype, name, { get: function () { return val; }, configurable: true }); } catch (e) {} } defS("width", sw); defS("height", sh); defS("availWidth", sw); defS("availHeight", Math.max(0, sh - 40)); defS("colorDepth", 24); defS("pixelDepth", 24); } } catch (e) {}`,
    'function addAudioNoise(arr, unit) { try { if (arr && arr.length && arr.length <= 8192) { for (var i = 0; i < arr.length; i += 1) { var h = (SEED ^ Math.imul(i + 1, 40503)) >>> 0; h = Math.imul(h ^ (h >>> 13), 1274126177); arr[i] += (((h % 5) - 2) * unit); } } } catch (e) {} }',
    'try {',
    'if (window.AnalyserNode && AnalyserNode.prototype) {',
    'var aFF = AnalyserNode.prototype.getFloatFrequencyData;',
    'if (aFF) AnalyserNode.prototype.getFloatFrequencyData = mark(function getFloatFrequencyData(arr) { var r = aFF.call(this, arr); addAudioNoise(arr, 0.00007); return r; });',
    'var aBF = AnalyserNode.prototype.getByteFrequencyData;',
    'if (aBF) AnalyserNode.prototype.getByteFrequencyData = mark(function getByteFrequencyData(arr) { var r = aBF.call(this, arr); addAudioNoise(arr, 1); return r; });',
    'var aFT = AnalyserNode.prototype.getFloatTimeDomainData;',
    'if (aFT) AnalyserNode.prototype.getFloatTimeDomainData = mark(function getFloatTimeDomainData(arr) { var r = aFT.call(this, arr); addAudioNoise(arr, 0.00005); return r; });',
    'var aBT = AnalyserNode.prototype.getByteTimeDomainData;',
    'if (aBT) AnalyserNode.prototype.getByteTimeDomainData = mark(function getByteTimeDomainData(arr) { var r = aBT.call(this, arr); addAudioNoise(arr, 1); return r; });',
    '}',
    '} catch (e) {}',
    'try {',
    'if (window.OfflineAudioContext && OfflineAudioContext.prototype && OfflineAudioContext.prototype.startRendering) {',
    'var origStartRendering = OfflineAudioContext.prototype.startRendering;',
    'OfflineAudioContext.prototype.startRendering = mark(function startRendering() { var rendered = origStartRendering.call(this); return Promise.resolve(rendered).then(function (buf) { try { for (var c = 0; c < buf.numberOfChannels; c += 1) { var ch = buf.getChannelData(c); addAudioNoise(ch, 0.0000001); } } catch (e) {} return buf; }); });',
    '}',
    '} catch (e) {}',
    'try {',
    'if (window.Element && Element.prototype && Element.prototype.getBoundingClientRect) {',
    'var origRect = Element.prototype.getBoundingClientRect;',
    'Element.prototype.getBoundingClientRect = mark(function getBoundingClientRect() { var r = origRect.call(this); try { var hx = (SEED ^ Math.imul(Math.round(r.x * 64), 374761393)) >>> 0; var hy = (SEED ^ Math.imul(Math.round(r.y * 64), 668265263)) >>> 0; var dx = (((hx % 3) - 1) / 64); var dy = (((hy % 3) - 1) / 64); var o = { x: r.x + dx, y: r.y + dy, width: r.width, height: r.height, top: r.top + dy, left: r.left + dx, bottom: r.bottom + dy, right: r.right + dx }; o.toJSON = function () { return { x: o.x, y: o.y, width: o.width, height: o.height, top: o.top, left: o.left, bottom: o.bottom, right: o.right }; }; return o; } catch (e) { return r; } });',
    '}',
    '} catch (e) {}',
    'try {',
    'if (window.speechSynthesis && speechSynthesis.getVoices) {',
    'var origVoices = speechSynthesis.getVoices.bind(speechSynthesis);',
    'speechSynthesis.getVoices = mark(function getVoices() { try { var list = origVoices() || []; if (list.length > 2) { var off = SEED % list.length; return list.slice(off).concat(list.slice(0, off)); } return list; } catch (e) { return origVoices(); } });',
    '}',
    '} catch (e) {}',
    'try {',
    'var navProto = Object.getPrototypeOf(window.navigator);',
    'if (navProto) {',
    `try { Object.defineProperty(navProto, "hardwareConcurrency", { get: function () { return ${profile.hardwareConcurrency}; }, configurable: true }); } catch (e) {}`,
    `if ("deviceMemory" in window.navigator) { try { Object.defineProperty(navProto, "deviceMemory", { get: function () { return ${profile.deviceMemory}; }, configurable: true }); } catch (e) {} }`,
    'try { Object.defineProperty(navProto, "webdriver", { get: function () { return false; }, configurable: true }); } catch (e) {}',
    'try { if (window.navigator && navigator.getBattery) { var battLevel = 0.55 + ((SEED % 40) / 100); var battCharging = SEED % 3 === 0; var fakeBattery = function () { return Promise.resolve({ level: battLevel, charging: battCharging, chargingTime: Infinity, dischargingTime: Infinity, onlevelchange: null, onchargingchange: null, onchargingtimechange: null, ondischargingtimechange: null, addEventListener: function () {}, removeEventListener: function () {}, dispatchEvent: function () { return false; } }); }; try { Object.defineProperty(window.navigator, "getBattery", { value: fakeBattery, configurable: true }); } catch (e) { try { window.navigator.getBattery = fakeBattery; } catch (e2) {} } } } catch (e) {}',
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
  SCREEN_PROFILES,
  profileFromSeed,
  userAgentMetadataFor,
  acceptLanguageFor,
  buildFingerprintScript,
};
