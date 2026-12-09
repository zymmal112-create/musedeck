'use strict';

/**
 * Quota helpers shared by the account store and the live quota manager.
 * Everything here is pure so it can be unit tested without Electron.
 */

const QUOTA_KEYS_RE = /percentUsed|percent_used|usedPercent|used_percent|usagePercent|usage_percent|quotaStatus|quota_status|usageRowValueLabel|usage_row_value_label|remaining_credits|remainingCredits|credit_balance|creditsRemaining|outOfCredits|out_of_credits|allowance|remaining|balance|quota|usage/i;
const PERCENT_KEYS = [
  'percentUsed', 'percent_used', 'usedPercent', 'used_percent', 'usagePercent', 'usage_percent', 'percentage', 'percent',
];
const USED_KEYS = ['used', 'usedCredits', 'used_credits', 'consumed', 'creditsUsed', 'credits_used', 'spent'];
const TOTAL_KEYS = ['total', 'limit', 'allowance', 'quota', 'included', 'creditsTotal', 'credits_total', 'monthlyLimit', 'monthly_limit'];
const REMAINING_KEYS = ['remaining', 'remainingCredits', 'remaining_credits', 'creditsRemaining', 'credits_remaining', 'balance'];
const STATUS_KEYS = ['quotaStatus', 'quota_status', 'status', 'state'];
const LABEL_KEYS = ['usageRowValueLabel', 'usage_row_value_label', 'label', 'displayLabel', 'display_label', 'display', 'valueLabel', 'value_label'];
const PLAN_KEYS = ['subscriptionType', 'subscription_type', 'plan', 'planName', 'plan_name', 'tier', 'productName', 'product_name'];

const UNLIMITED_RE = /unlimited|infinite|无限制|不限|无限/i;
const EXHAUSTED_RE = /out.?of.?credits?|no.?credits?|exhaust|depleted|limit.?reached|usage.?limit|quota.?exceeded|额度(已)?用(完|尽)|配额(已)?用(完|尽)|额度不足|积分不足|余额不足|已达上限/i;
const QUOTA_TEXT_RE = /额度|用量|已用|剩余|配额|积分|点数|credits?|usage|quota|allowance|balance|remaining|used|consumed|exhaust/i;
const PLAN_RE = /plus|pro\b|max\b|basic|free|starter|creator|studio|会员|专业|基础|免费/i;

function clampPercent(value) {
  const n = typeof value === 'string' ? Number.parseFloat(value.replace(/[^\d.+-]/g, '')) : Number(value);
  if (!Number.isFinite(n)) return null;
  let percent = n;
  if (percent > 0 && percent <= 1 && !Number.isInteger(percent)) percent *= 100;
  return Math.min(100, Math.max(0, Math.round(percent * 10) / 10));
}

function parseNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;
  const n = Number.parseFloat(value.replace(/,/g, '').replace(/[^\d.+-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function normalizeStatus(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim().slice(0, 60);
  if (!raw) return '';
  if (UNLIMITED_RE.test(raw)) return 'unlimited';
  if (EXHAUSTED_RE.test(raw)) return 'exhausted';
  return raw;
}

function normalizeQuota(input) {
  const raw = input && typeof input === 'object' ? input : {};
  let percent = clampPercent(raw.percent);
  const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, 160) : '';
  if (percent === null) percent = parseLabelPercent(label);
  const status = normalizeStatus(raw.status);
  return {
    percent,
    label,
    plan: typeof raw.plan === 'string' ? raw.plan.trim().slice(0, 60) : '',
    status,
    checkedAt: typeof raw.checkedAt === 'string' ? raw.checkedAt.slice(0, 40) : '',
    source: ['network', 'dom', 'manual'].includes(raw.source) ? raw.source : '',
  };
}

function parseLabelPercent(label) {
  if (typeof label !== 'string' || !label) return null;
  const match = label.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
  if (!match) {
    const ratio = label.match(/([\d,.]+)\s*\/\s*([\d,.]+)/);
    if (ratio) {
      const used = parseNumber(ratio[1]);
      const total = parseNumber(ratio[2]);
      if (used !== null && total > 0) return clampPercent((used / total) * 100);
    }
    return null;
  }
  const value = Number.parseFloat(match[1]);
  const before = label.slice(Math.max(0, match.index - 12), match.index);
  if (/剩余|可用|remaining|available|left/i.test(before)) return clampPercent(100 - value);
  return clampPercent(value);
}

/**
 * Pulls a quota-like record out of an arbitrary JSON payload.
 * Handles the shapes seen in Muse web responses as well as common
 * subscription/usage wrappers.
 */
function extractQuotaFromJson(root, { now = new Date().toISOString() } = {}) {
  if (!root || typeof root !== 'object') return null;
  let best = null;
  let bestScore = 0;
  let visited = 0;
  const seen = new WeakSet();

  const consider = (node, depth) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    const keys = Object.keys(node);
    if (!keys.some((key) => QUOTA_KEYS_RE.test(key))) return;

    let usage = node;
    if (node.subscription && typeof node.subscription === 'object' && node.subscription.usage) {
      usage = node.subscription.usage;
    } else if (node.usage && typeof node.usage === 'object') {
      usage = node.usage;
    }

    const percent = derivePercent(usage) ?? derivePercent(node);
    let status = '';
    for (const key of STATUS_KEYS) {
      if (usage[key] !== undefined) {
        status = normalizeStatus(String(usage[key]));
        if (status) break;
      }
    }
    if (!status && usage.outOfCredits === true) status = 'exhausted';
    if (!status && usage.out_of_credits === true) status = 'exhausted';
    if (!status && (usage.unlimited === true || usage.isUnlimited === true)) status = 'unlimited';
    if (!status) {
      const flagKey = keys.find((key) => /^isUnlimited$|^unlimited$|^outOfCredits$|^out_of_credits$/i.test(key));
      if (flagKey) {
        const value = usage[flagKey] ?? node[flagKey];
        if (value === true) status = /unlimited/i.test(flagKey) ? 'unlimited' : 'exhausted';
      }
    }

    let label = '';
    for (const key of LABEL_KEYS) {
      const value = usage[key] ?? node[key];
      if (typeof value === 'string' && value.trim()) {
        label = value.trim().slice(0, 160);
        break;
      }
    }
    let plan = '';
    for (const key of PLAN_KEYS) {
      const value = node[key] ?? usage[key];
      if (typeof value === 'string' && value.trim()) {
        plan = value.trim().slice(0, 60);
        break;
      }
    }

    let finalPercent = percent;
    if (finalPercent === null && label) finalPercent = parseLabelPercent(label);
    if (status === 'unlimited') finalPercent = null;

    if (finalPercent === null && !status && !label) return;
    if (finalPercent === null && !status) return;

    let score = 1;
    if (finalPercent !== null) score += 5;
    if (status) score += 3;
    if (label) score += 1;
    if (plan) score += 1;
    score += Math.max(0, 4 - depth) * 0.1;
    if (label && /%/.test(label)) score += 1;

    if (score > bestScore) {
      bestScore = score;
      best = normalizeQuota({
        percent: finalPercent,
        label,
        plan,
        status,
        checkedAt: now,
        source: 'network',
      });
    }
  };

  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 9) return;
    if (seen.has(node)) return;
    seen.add(node);
    visited += 1;
    if (visited > 4000) return;
    if (Array.isArray(node)) {
      for (const item of node.slice(0, 80)) walk(item, depth + 1);
      return;
    }
    consider(node, depth);
    if (node.subscription && typeof node.subscription === 'object') {
      consider(node.subscription, depth + 1);
      if (node.subscription.usage && typeof node.subscription.usage === 'object') {
        consider(node.subscription.usage, depth + 2);
      }
    }
    if (node.usage && typeof node.usage === 'object') consider(node.usage, depth + 1);
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') walk(value, depth + 1);
    }
  };

  walk(root, 0);
  return best;
}

function derivePercent(node) {
  if (!node || typeof node !== 'object') return null;
  for (const key of PERCENT_KEYS) {
    if (node[key] !== undefined) {
      const percent = clampPercent(node[key]);
      if (percent !== null) return percent;
    }
  }
  let total = null;
  for (const key of TOTAL_KEYS) {
    const value = parseNumber(node[key]);
    if (value !== null && value > 0) {
      total = value;
      break;
    }
  }
  let remaining = null;
  for (const key of REMAINING_KEYS) {
    const value = parseNumber(node[key]);
    if (value !== null) {
      remaining = value;
      break;
    }
  }
  for (const key of USED_KEYS) {
    const used = parseNumber(node[key]);
    if (used === null) continue;
    if (total !== null) return clampPercent((used / total) * 100);
    if (remaining !== null && used + remaining > 0) return clampPercent((used / (used + remaining)) * 100);
  }
  if (remaining !== null && total !== null) return clampPercent(((total - remaining) / total) * 100);
  return null;
}

/**
 * Parses a human readable line such as "本月已用 42%" or "Credits remaining: 120".
 */
function parseQuotaText(text, { now = new Date().toISOString() } = {}) {
  if (typeof text !== 'string') return null;
  const clean = text.replace(/\s+/g, ' ').trim().slice(0, 4000);
  if (!clean) return null;
  if (!QUOTA_TEXT_RE.test(clean)) return null;

  let percent = null;
  const matches = Array.from(clean.matchAll(/(\d{1,3}(?:\.\d+)?)\s*%/g));
  for (const match of matches) {
    const before = clean.slice(Math.max(0, match.index - 24), match.index);
    const value = Number.parseFloat(match[1]);
    if (/剩余|可用|remaining|available|left/i.test(before)) {
      percent = clampPercent(100 - value);
    } else {
      percent = clampPercent(value);
    }
    if (percent !== null) break;
  }

  let label = '';
  if (percent !== null) {
    const index = clean.indexOf('%');
    const start = Math.max(0, index - 60);
    label = clean.slice(start, Math.min(clean.length, index + 2)).trim();
  } else {
    const ratio = clean.match(/([\d,.]+)\s*\/\s*([\d,.]+)/);
    if (ratio) {
      const used = parseNumber(ratio[1]);
      const total = parseNumber(ratio[2]);
      if (used !== null && total > 0) {
        const before = clean.slice(Math.max(0, ratio.index - 24), ratio.index);
        const ratioPercent = (used / total) * 100;
        percent = clampPercent(/remaining|剩余|可用|left/i.test(before) ? 100 - ratioPercent : ratioPercent);
        label = ratio[0];
      }
    }
  }

  let status = '';
  if (UNLIMITED_RE.test(clean)) status = 'unlimited';
  else if (EXHAUSTED_RE.test(clean)) status = 'exhausted';
  if (percent === null && !status && !label) return null;

  return normalizeQuota({
    percent,
    label: label || clean.slice(0, 120),
    status,
    checkedAt: now,
    source: 'dom',
  });
}

/**
 * Turns the raw text/progress snapshots returned by the page scanner into a quota record.
 */
function quotaFromDom(raw, { now = new Date().toISOString() } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const candidates = [];

  for (const line of Array.isArray(raw.lines) ? raw.lines.slice(0, 60) : []) {
    const quota = parseQuotaText(line, { now });
    if (quota) candidates.push(quota);
  }

  for (const bar of Array.isArray(raw.progress) ? raw.progress.slice(0, 20) : []) {
    const label = typeof bar.label === 'string' ? bar.label.slice(0, 140) : '';
    if (!QUOTA_TEXT_RE.test(label)) continue;
    const nowValue = parseNumber(bar.now);
    const maxValue = parseNumber(bar.max);
    if (nowValue === null) continue;
    const percent = maxValue && maxValue > 0 ? (nowValue / maxValue) * 100 : nowValue;
    candidates.push(normalizeQuota({
      percent,
      label: label.slice(0, 120),
      status: '',
      checkedAt: now,
      source: 'dom',
    }));
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => scoreQuota(b) - scoreQuota(a));
  const best = candidates[0];
  if (!best.percent && best.percent !== 0 && best.status !== 'unlimited') {
    const exhausted = candidates.find((item) => item.status === 'exhausted');
    if (exhausted) return exhausted;
    const unlimited = candidates.find((item) => item.status === 'unlimited');
    if (unlimited) return unlimited;
  }
  return best;
}

function scoreQuota(quota) {
  let score = 0;
  if (quota.percent !== null && quota.percent !== undefined) score += 5;
  if (quota.status === 'exhausted' || quota.status === 'unlimited') score += 4;
  else if (quota.status) score += 1;
  if (quota.label) score += /%|\d/.test(quota.label) ? 2 : 1;
  if (quota.plan) score += 1;
  return score;
}

function isUnlimited(quota) {
  if (!quota) return false;
  return quota.status === 'unlimited' || UNLIMITED_RE.test(quota.label || '') || UNLIMITED_RE.test(quota.status || '');
}

function isExhausted(quota) {
  if (!quota) return false;
  if (isUnlimited(quota)) return false;
  if (quota.status === 'exhausted') return true;
  if (EXHAUSTED_RE.test(quota.status || '') || EXHAUSTED_RE.test(quota.label || '')) return true;
  return typeof quota.percent === 'number' && quota.percent >= 100;
}

function remainingScore(quota) {
  if (!quota || (!quota.checkedAt && quota.percent === null && !quota.status)) return 50;
  if (isUnlimited(quota)) return 1000;
  if (isExhausted(quota)) return -1;
  if (typeof quota.percent === 'number') return 100 - quota.percent;
  return 50;
}

/**
 * Picks the account with the most headroom. Accounts without quota data rank
 * between a known-healthy account and a known-exhausted one.
 */
function chooseBestAccount(accounts, excludeId) {
  const list = (Array.isArray(accounts) ? accounts : []).filter((account) => account && account.id !== excludeId);
  if (!list.length) return null;
  let best = null;
  let bestScore = -Infinity;
  for (const account of list) {
    let score = remainingScore(account.quota);
    if (account.quota && account.quota.checkedAt) {
      const age = Date.now() - new Date(account.quota.checkedAt).getTime();
      if (Number.isFinite(age) && age > 24 * 60 * 60 * 1000) score -= 5;
    }
    if (score > bestScore) {
      bestScore = score;
      best = account;
    }
  }
  return best;
}

/**
 * Strict variant used by auto relay: only known, non-exhausted accounts qualify.
 */
function chooseAutoCandidate(accounts, excludeId) {
  const list = (Array.isArray(accounts) ? accounts : []).filter((account) => {
    if (!account || account.id === excludeId) return false;
    const quota = account.quota;
    if (!quota) return false;
    if (isExhausted(quota)) return false;
    return isUnlimited(quota) || typeof quota.percent === 'number';
  });
  if (!list.length) return null;
  list.sort((a, b) => remainingScore(b.quota) - remainingScore(a.quota));
  return list[0];
}

module.exports = {
  normalizeQuota,
  clampPercent,
  parseLabelPercent,
  extractQuotaFromJson,
  parseQuotaText,
  quotaFromDom,
  isUnlimited,
  isExhausted,
  remainingScore,
  chooseBestAccount,
  chooseAutoCandidate,
};
