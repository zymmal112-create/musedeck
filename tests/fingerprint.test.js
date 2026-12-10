'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  sanitizeTimezone,
  sanitizeLocale,
  localeForCountry,
  suggestionFromGeo,
} = require('../src/main/lib/fingerprint');
const { normalizeAccount } = require('../src/main/lib/validation');

test('时区只接受 IANA 名称或 UTC', () => {
  assert.equal(sanitizeTimezone('Asia/Tokyo'), 'Asia/Tokyo');
  assert.equal(sanitizeTimezone(' UTC '), 'UTC');
  assert.equal(sanitizeTimezone(''), '');
  assert.equal(sanitizeTimezone('GMT+9'), '');
  assert.equal(sanitizeTimezone('Asia/Tok yo'), '');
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
