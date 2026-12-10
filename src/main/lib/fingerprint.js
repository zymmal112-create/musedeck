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

module.exports = {
  sanitizeTimezone,
  sanitizeLocale,
  localeForCountry,
  suggestionFromGeo,
  COUNTRY_LOCALES,
};
