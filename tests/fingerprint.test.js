'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  sanitizeTimezone,
  sanitizeLocale,
  localeForCountry,
  suggestionFromGeo,
  hashSeed,
  profileFromSeed,
  acceptLanguageFor,
  buildFingerprintScript,
  userAgentMetadataFor,
} = require('../src/main/lib/fingerprint');
const { normalizeAccount, normalizeSettings } = require('../src/main/lib/validation');

test('时区只接受 IANA 名称或 UTC', () => {
  assert.equal(sanitizeTimezone('Asia/Tokyo'), 'Asia/Tokyo');
  assert.equal(sanitizeTimezone('America/Argentina/Buenos_Aires'), 'America/Argentina/Buenos_Aires');
  assert.equal(sanitizeTimezone('Etc/GMT+5'), 'Etc/GMT+5');
  assert.equal(sanitizeTimezone('America/Port-au-Prince'), 'America/Port-au-Prince');
  assert.equal(sanitizeTimezone(' UTC '), 'UTC');
  assert.equal(sanitizeTimezone(''), '');
  assert.equal(sanitizeTimezone('GMT+9'), '');
  assert.equal(sanitizeTimezone('Asia/Tok yo'), '');
  assert.equal(sanitizeTimezone('Nope/Zone'), '');
  assert.equal(sanitizeTimezone(null), '');
  assert.equal(sanitizeTimezone('a'.repeat(60)), '');
});

test('语言会被规范化大小写，无效值清空', () => {
  assert.equal(sanitizeLocale('ZH-cn'), 'zh-CN');
  assert.equal(sanitizeLocale('zh-Hant-TW'), 'zh-Hant-TW');
  assert.equal(sanitizeLocale('en-us'), 'en-US');
  assert.equal(sanitizeLocale('zh_CN'), '');
  assert.equal(sanitizeLocale('e'), '');
  assert.equal(sanitizeLocale(''), '');
});

test('国家码映射到常用语言，出口地理可生成时区语言建议', () => {
  assert.equal(localeForCountry('jp'), 'ja-JP');
  assert.equal(localeForCountry('US'), 'en-US');
  assert.equal(localeForCountry('ZZ'), 'en-US');
  assert.equal(localeForCountry(null), 'en-US');
  assert.deepEqual(
    suggestionFromGeo({ timezone: 'Asia/Tokyo', countryCode: 'JP' }),
    { timezone: 'Asia/Tokyo', locale: 'ja-JP' },
  );
  assert.deepEqual(
    suggestionFromGeo({ timezone: 'America/Argentina/Buenos_Aires', countryCode: 'AR' }),
    { timezone: 'America/Argentina/Buenos_Aires', locale: 'es-AR' },
  );
  assert.equal(suggestionFromGeo({ timezone: 'nope', countryCode: 'JP' }), null);
  assert.equal(suggestionFromGeo(null), null);
});

test('账号规范化保留合法的时区语言并清空非法的', () => {
  const account = normalizeAccount({
    name: 'A',
    timezone: 'America/New_York',
    locale: 'en-US',
  });
  assert.equal(account.timezone, 'America/New_York');
  assert.equal(account.locale, 'en-US');

  const bad = normalizeAccount({ name: 'B', timezone: 'GMT+9', locale: 'x' });
  assert.equal(bad.timezone, '');
  assert.equal(bad.locale, '');
});

test('同一账号种子派生同一套指纹，不同种子画布种子不同', () => {
  assert.equal(hashSeed('account-a'), hashSeed('account-a'));
  assert.notEqual(hashSeed('account-a'), hashSeed('account-b'));
  const first = profileFromSeed('account-a');
  assert.deepEqual(profileFromSeed('account-a'), first);
  assert.ok([4, 8, 12, 16].includes(first.hardwareConcurrency));
  assert.ok([4, 8].includes(first.deviceMemory));
  assert.ok(first.gpuRenderer.includes('ANGLE'));
  assert.notEqual(profileFromSeed('account-a').canvasSeed, profileFromSeed('account-b').canvasSeed);
});

test('指纹脚本带种子派生的 GPU 与硬件值并防重复注入', () => {
  const profile = profileFromSeed('account-a');
  const script = buildFingerprintScript('account-a');
  assert.equal(buildFingerprintScript('account-a'), script);
  assert.notEqual(buildFingerprintScript('account-b'), script);
  assert.ok(script.includes('__musedeckFp'));
  assert.ok(script.includes(profile.gpuRenderer));
  assert.ok(script.includes(`"hardwareConcurrency"`));
  assert.ok(script.includes(String(profile.hardwareConcurrency)));
  assert.ok(script.includes('[native code]'));
  assert.ok(script.includes('measureText'));
  assert.ok(script.includes('getFloatFrequencyData'));
  assert.ok(script.includes('getBoundingClientRect'));
  assert.ok(script.includes('getVoices'));
  assert.ok(script.includes(String(profile.screenWidth)));
});

test('Accept-Language 按语言拼出回退链', () => {
  assert.equal(acceptLanguageFor('zh-CN'), 'zh-CN,zh;q=0.9,en;q=0.8');
  assert.equal(acceptLanguageFor('en-US'), 'en-US,en;q=0.9');
  assert.equal(acceptLanguageFor('en'), 'en');
  assert.equal(acceptLanguageFor(''), '');
  assert.equal(acceptLanguageFor('bad locale'), '');
});

test('账号保留合法地理坐标，越界清空；指纹开关默认开启', () => {
  const account = normalizeAccount({ name: 'A', geoLat: 35.68, geoLon: 139.69 });
  assert.equal(account.geoLat, 35.68);
  assert.equal(account.geoLon, 139.69);
  const bad = normalizeAccount({ name: 'B', geoLat: 999, geoLon: 'x' });
  assert.equal(bad.geoLat, null);
  assert.equal(bad.geoLon, null);
  assert.equal(normalizeSettings({}).fingerprintSpoof, true);
  assert.equal(normalizeSettings({ fingerprintSpoof: false }).fingerprintSpoof, false);
});

test('UA-CH元数据与UA版本一致且按种子稳定', () => {
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.7339.128 Safari/537.36';
  const a = userAgentMetadataFor('account-1', ua);
  const b = userAgentMetadataFor('account-1', ua);
  assert.deepEqual(a, b);
  assert.equal(a.brands[1].version, '140');
  assert.equal(a.fullVersionList[1].version, '140.0.7339.128');
  assert.equal(a.platform, 'Windows');
  assert.equal(a.architecture, 'x86');
  assert.equal(a.mobile, false);
  assert.equal(userAgentMetadataFor('x', 'no chrome here'), null);
  assert.ok(buildFingerprintScript('seed-1').includes('getBattery'));
  assert.ok(buildFingerprintScript('seed-1').includes('startRendering'));
});
