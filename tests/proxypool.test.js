'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  generateSid,
  parseStatePool,
  pickState,
  pickCity,
  renderUsername,
  buildPoolProxy,
  poolAppliesTo,
} = require('../src/main/lib/proxypool');
const { normalizeSettings, normalizeState } = require('../src/main/lib/validation');

test('会话号随机生成且为 8 位字母数字', () => {
  const seen = new Set();
  for (let i = 0; i < 50; i += 1) {
    const sid = generateSid();
    assert.match(sid, /^[A-Za-z0-9]{8}$/);
    seen.add(sid);
  }
  assert.ok(seen.size > 45);
});

test('州池解析去重并按顺序轮流分配', () => {
  const pool = parseStatePool('Nevada, newyork，California,Nevada,');
  assert.deepEqual(pool, ['Nevada', 'newyork', 'California']);
  assert.equal(pickState(pool, 0), 'Nevada');
  assert.equal(pickState(pool, 1), 'newyork');
  assert.equal(pickState(pool, 2), 'California');
  assert.equal(pickState(pool, 3), 'Nevada');
  assert.equal(pickState(pool, -1), 'California');
  assert.equal(pickState('', 2), '');
  assert.deepEqual(parseStatePool(null), []);
});

test('用户名模板渲染 sid、州与城市', () => {
  const rendered = renderUsername('cgpq1-region-US-st-{st}-city-{city}-sid-{sid}-t-10080', {
    sid: 'Ab3dEf7h',
    st: 'Nevada',
    city: 'LasVegas',
  });
  assert.equal(rendered, 'cgpq1-region-US-st-Nevada-city-LasVegas-sid-Ab3dEf7h-t-10080');
  assert.equal(renderUsername('u-{state}', { st: 'Texas' }), 'u-Texas');
  assert.equal(
    renderUsername('u-st-{st}-city-{city}-sid-{sid}', { st: 'Texas', sid: 'x' }),
    'u-st-Texas-sid-x',
  );
});

test('城市池按顺序取值，留空时省略 city 段', () => {
  assert.equal(pickCity('Tampa,Chicago,VirginiaBeach', 0), 'Tampa');
  assert.equal(pickCity('Tampa,Chicago,VirginiaBeach', 3), 'Tampa');
  assert.equal(pickCity('', 1), '');
  assert.equal(
    renderUsername('u-st-{st}-city-{city}-sid-{sid}-t-10080', { st: 'Florida', sid: 'x', city: '' }),
    'u-st-Florida-sid-x-t-10080',
  );
});

test('代理池只在开启且配置完整时生成代理', () => {
  const base = {
    enabled: true, mode: 'http', host: 'us.cliproxy.io', port: 3010,
    usernameTemplate: 'u-region-US-st-{st}-city-{city}-sid-{sid}-t-10080', password: 'secret',
  };
  const proxy = buildPoolProxy(base, { sid: 'Ab3dEf7h', st: 'Nevada', city: 'LasVegas' });
  assert.equal(proxy.username, 'u-region-US-st-Nevada-city-LasVegas-sid-Ab3dEf7h-t-10080');
  assert.equal(proxy.host, 'us.cliproxy.io');
  assert.equal(proxy.port, 3010);
  assert.equal(buildPoolProxy({ ...base, enabled: false }, { sid: 'x', st: 'Nevada' }), null);
  assert.equal(buildPoolProxy({ ...base, password: '' }, { sid: 'x', st: 'Nevada' }), null);
  assert.equal(buildPoolProxy({ ...base, host: '' }, { sid: 'x', st: 'Nevada' }), null);
  assert.equal(buildPoolProxy(null), null);
});

test('只有跟随系统或直连的账号才自动分配', () => {
  assert.equal(poolAppliesTo({ mode: 'system' }), true);
  assert.equal(poolAppliesTo({ mode: 'direct' }), true);
  assert.equal(poolAppliesTo({ mode: 'http', host: 'x' }), false);
  assert.equal(poolAppliesTo(null), true);
});

test('群组规范化过滤不存在的成员并要求至少两人', () => {
  const state = normalizeState({
    accounts: [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
      { id: 'c', name: 'C' },
    ],
    groups: [
      { id: 'g1', name: '文案组', memberIds: ['a', 'b', 'ghost', 'a'] },
      { id: 'g2', name: '单人组', memberIds: ['a'] },
      { name: '', memberIds: ['b', 'c'] },
    ],
  });
  assert.equal(state.groups.length, 2);
  assert.deepEqual(state.groups[0].memberIds, ['a', 'b']);
  assert.equal(state.groups[1].name, '群聊');
  assert.deepEqual(normalizeState({}).groups, []);
});

test('设置规范化包含默认关闭的代理池且保留加密密码', () => {
  const defaults = normalizeSettings({});
  assert.equal(defaults.proxyPool.enabled, false);
  assert.equal(defaults.proxyPool.port, 3010);
  const saved = normalizeSettings({
    proxyPool: {
      enabled: true, host: 'us.cliproxy.io', port: '3010',
      usernameTemplate: 'u-region-US-st-{st}-city-{city}-sid-{sid}-t-10080',
      states: 'Nevada,Texas', cities: 'LasVegas,Houston', passwordEnc: 'ciphertext',
    },
  });
  assert.equal(saved.proxyPool.enabled, true);
  assert.equal(saved.proxyPool.cities, 'LasVegas,Houston');
  assert.equal(saved.proxyPool.passwordEnc, 'ciphertext');
  assert.equal(saved.proxyPool.password, '');
});
