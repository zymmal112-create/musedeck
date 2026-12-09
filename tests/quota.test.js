'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeQuota,
  extractQuotaFromJson,
  parseQuotaText,
  quotaFromDom,
  isExhausted,
  chooseBestAccount,
  chooseAutoCandidate,
} = require('../src/main/lib/quota');

test('normalizeQuota 夹取百分比并识别小数比例', () => {
  assert.equal(normalizeQuota({ percent: 42.4 }).percent, 42.4);
  assert.equal(normalizeQuota({ percent: 140 }).percent, 100);
  assert.equal(normalizeQuota({ percent: -3 }).percent, 0);
  assert.equal(normalizeQuota({ percent: 0.42 }).percent, 42);
  assert.equal(normalizeQuota({ percent: 1 }).percent, 1);
  assert.equal(normalizeQuota({}).percent, null);
});

test('从 subscription.usage 提取额度', () => {
  const quota = extractQuotaFromJson({
    data: {
      subscription: {
        subscriptionType: 'Plus',
        usage: { percentUsed: 37.5, quotaStatus: 'ACTIVE' },
      },
    },
  });
  assert.ok(quota);
  assert.equal(quota.percent, 37.5);
  assert.equal(quota.plan, 'Plus');
  assert.equal(quota.source, 'network');
});

test('从 used / limit 推算额度', () => {
  const quota = extractQuotaFromJson({ usage: { used: 30, limit: 120 } });
  assert.ok(quota);
  assert.equal(quota.percent, 25);
});

test('从标签中的百分比提取额度', () => {
  const quota = extractQuotaFromJson({ usage: { usageRowValueLabel: '已用 64%', quotaStatus: 'active' } });
  assert.ok(quota);
  assert.equal(quota.percent, 64);
  assert.equal(quota.label, '已用 64%');
});

test('识别用尽与不限', () => {
  const exhausted = extractQuotaFromJson({ usage: { outOfCredits: true } });
  assert.ok(exhausted);
  assert.equal(exhausted.status, 'exhausted');
  assert.equal(isExhausted(exhausted), true);

  const unlimited = extractQuotaFromJson({ usage: { status: 'UNLIMITED' } });
  assert.ok(unlimited);
  assert.equal(isExhausted(unlimited), false);
});

test('文本额度：已用、剩余与比例', () => {
  assert.equal(parseQuotaText('本月额度已用 42%').percent, 42);
  assert.equal(parseQuotaText('剩余可用额度 18%').percent, 82);
  assert.equal(parseQuotaText('Credits remaining: 30 / 120').percent, 75);
  assert.equal(parseQuotaText('额度已用尽').status, 'exhausted');
  assert.equal(parseQuotaText('今天天气不错'), null);
  assert.equal(parseQuotaText('视频进度 80%'), null);
});

test('quotaFromDom 组合文本与进度条', () => {
  const quota = quotaFromDom({
    lines: ['本月已用 55%'],
    progress: [{ now: '80', max: '100', label: '视频播放进度' }],
  });
  assert.ok(quota);
  assert.equal(quota.percent, 55);
  assert.equal(quota.source, 'dom');
  const onlyProgress = quotaFromDom({ lines: [], progress: [{ now: '70', max: '100', label: '额度使用' }] });
  assert.ok(onlyProgress);
  assert.equal(onlyProgress.percent, 70);
  assert.equal(quotaFromDom({ lines: [], progress: [{ now: '80', max: '100', label: '视频播放进度' }] }), null);
});

test('择优接力：优先剩余额度最多，跳过用尽', () => {
  const accounts = [
    { id: 'a', quota: { percent: 95, checkedAt: new Date().toISOString() } },
    { id: 'b', quota: { percent: 20, checkedAt: new Date().toISOString() } },
    { id: 'c', quota: { percent: 60, checkedAt: new Date().toISOString() } },
    { id: 'd', quota: { percent: 100, checkedAt: new Date().toISOString() } },
  ];
  assert.equal(chooseBestAccount(accounts, 'a').id, 'b');
  assert.equal(chooseAutoCandidate(accounts, 'a').id, 'b');
  const unknown = [{ id: 'x' }, { id: 'y', quota: { percent: 100 } }];
  assert.equal(chooseAutoCandidate(unknown, 'x'), null);
  assert.equal(chooseBestAccount(unknown, 'x').id, 'y');
});
