'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  groupEgress,
  summarizeAudit,
  proxyFingerprint,
  findDuplicateProxies,
  safeFolderName,
  downloadDirFor,
  assessAccountRisks,
} = require('../src/main/lib/network');

test('出口 IP 会分组并标出共享账号', () => {
  const results = [
    { id: 'a', name: 'A', ok: true, ip: '1.1.1.1' },
    { id: 'b', name: 'B', ok: true, ip: '1.1.1.1' },
    { id: 'c', name: 'C', ok: true, ip: '2.2.2.2' },
    { id: 'd', name: 'D', ok: false, ip: '' },
  ];
  const { groups, shared } = groupEgress(results);
  assert.equal(groups.length, 2);
  assert.equal(shared.length, 1);
  assert.deepEqual(shared[0].ids.sort(), ['a', 'b']);
  assert.equal(shared[0].count, 2);
});

test('审计摘要区分独立、共享、失败与未知', () => {
  const summary = summarizeAudit([
    { id: 'a', ok: true, ip: '1.1.1.1' },
    { id: 'b', ok: true, ip: '1.1.1.1' },
    { id: 'c', ok: true, ip: '2.2.2.2' },
    { id: 'd', ok: false, unknown: true },
    { id: 'e', ok: false },
  ]);
  assert.equal(summary.total, 5);
  assert.equal(summary.ok, 3);
  assert.equal(summary.failed, 2);
  assert.equal(summary.independent, 1);
  assert.equal(summary.sharedGroups, 1);
  assert.equal(summary.sharedAccounts, 2);
  assert.equal(summary.unknown, 1);
});

test('风险评估区分共用出口、机房 IP、不一致与低风险账号', () => {
  const results = [
    { id: 'a', ok: true, ip: '9.9.9.9', mode: 'http', currentTimezone: 'Asia/Tokyo', currentLocale: 'ja-JP', currentGeoLat: 35.68, currentGeoLon: 139.69, suggestion: { timezone: 'Asia/Tokyo', locale: 'ja-JP' }, geo: { hosting: false, proxy: false, lat: 35.68, lon: 139.69 } },
    { id: 'b', ok: true, ip: '1.1.1.1', mode: 'http', currentTimezone: 'Asia/Shanghai', currentLocale: 'zh-CN', suggestion: { timezone: 'Asia/Tokyo', locale: 'ja-JP' }, geo: { hosting: false, proxy: false, lat: 35.68, lon: 139.69, timezone: 'Asia/Tokyo' } },
    { id: 'c', ok: true, ip: '1.1.1.1', mode: 'http', currentTimezone: '', currentLocale: '', currentGeoLat: null, currentGeoLon: null, suggestion: { timezone: 'Europe/Berlin', locale: 'de-DE' }, geo: { hosting: true, proxy: true, lat: 52.52, lon: 13.4 } },
    { id: 'd', ok: false, unknown: true, mode: 'system' },
  ];
  const summary = summarizeAudit(results);
  const byId = new Map(results.map((item) => [item.id, item.risk.level]));
  assert.equal(byId.get('a'), 0);
  assert.equal(byId.get('b'), 2);
  assert.equal(byId.get('c'), 2);
  assert.equal(byId.get('d'), 2);
  assert.equal(summary.highRisk, 3);
  assert.ok(results[2].risk.reasons.some((reason) => reason.includes('机房')));
  assert.ok(results[2].risk.reasons.some((reason) => reason.includes('不一致')));
});

test('审计摘要会数出机房 IP 的账号', () => {
  const summary = summarizeAudit([
    { id: 'a', ok: true, ip: '1.1.1.1', geo: { hosting: true } },
    { id: 'b', ok: true, ip: '2.2.2.2', geo: { hosting: false } },
    { id: 'c', ok: true, ip: '3.3.3.3' },
  ]);
  assert.equal(summary.hosting, 1);
});

test('重复代理只统计远程代理，忽略系统与直连', () => {
  const accounts = [
    { id: 'a', name: 'A', proxy: { mode: 'http', host: 'Proxy.Example', port: 8080 } },
    { id: 'b', name: 'B', proxy: { mode: 'http', host: 'proxy.example', port: 8080 } },
    { id: 'c', name: 'C', proxy: { mode: 'socks5', host: '1.2.3.4', port: 1080 } },
    { id: 'd', name: 'D', proxy: { mode: 'system' } },
    { id: 'e', name: 'E', proxy: { mode: 'direct' } },
  ];
  const duplicates = findDuplicateProxies(accounts);
  assert.equal(duplicates.length, 1);
  assert.deepEqual(duplicates[0].ids.sort(), ['a', 'b']);
  assert.equal(proxyFingerprint({ mode: 'http', host: 'X', port: '80' }), 'http://x:80');
});

test('下载目录按账号分目录并清理非法字符', () => {
  const account = { id: 'abcd1234', name: '主力:号?' };
  assert.equal(safeFolderName(account.name, account.id), '主力_号_-abcd');
  const dir = downloadDirFor({ baseDir: 'C:\\Downloads', account, perAccount: true });
  assert.ok(dir.endsWith('主力_号_-abcd'));
  assert.equal(downloadDirFor({ baseDir: 'C:\\Downloads', account, perAccount: false }), 'C:\\Downloads');
  assert.equal(downloadDirFor({ baseDir: '', account, perAccount: true }), '');
});

test('风险评估覆盖指纹关闭与短粘性', () => {
  const risks = assessAccountRisks([
    { id: 'a', ok: true, ip: '1.1.1.1', mode: 'http', fingerprintSpoof: false, stickyMinutes: 120 },
    { id: 'b', ok: true, ip: '2.2.2.2', mode: 'http', fingerprintSpoof: true, stickyMinutes: 10080 },
  ]);
  assert.equal(risks.get('a').level, 1);
  assert.ok(risks.get('a').reasons.some((reason) => reason.includes('指纹')));
  assert.ok(risks.get('a').reasons.some((reason) => reason.includes('粘性')));
  assert.equal(risks.get('b').level, 0);
  const bypassRisks = assessAccountRisks([
    { id: 'x', ok: true, ip: '3.3.3.3', mode: 'http', proxyBypass: '<local>,muse.ai' },
    { id: 'y', ok: true, ip: '4.4.4.4', mode: 'http', proxyBypass: '<local>' },
  ]);
  assert.equal(bypassRisks.get('x').level, 2);
  assert.ok(bypassRisks.get('x').reasons.some((reason) => reason.includes('绕行')));
  assert.equal(bypassRisks.get('y').level, 0);
});
