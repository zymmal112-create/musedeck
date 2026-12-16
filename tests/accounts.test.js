'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAccount, updateAccount, deleteAccount, reorderAccounts, findAccount, touchOpened } = require('../src/main/lib/accounts');
const { normalizeState } = require('../src/main/lib/validation');

function freshState() {
  return normalizeState({ accounts: [] });
}

test('创建账号填充默认值', () => {
  const state = freshState();
  const acc = createAccount(state, { name: '小号' });
  assert.equal(state.accounts.length, 1);
  assert.ok(acc.id);
  assert.equal(acc.name, '小号');
  assert.equal(acc.proxy.mode, 'system');
  assert.equal(acc.color, '#7c6cff');
});

test('未命名账号自动编号', () => {
  const state = freshState();
  const acc = createAccount(state, {});
  assert.equal(acc.name, '账号 1');
});

test('更新账号保留 id 与创建时间', () => {
  const state = freshState();
  const acc = createAccount(state, { name: 'A' });
  const updated = updateAccount(state, acc.id, { name: 'B', note: '改过' });
  assert.equal(updated.id, acc.id);
  assert.equal(updated.createdAt, acc.createdAt);
  assert.equal(updated.note, '改过');
});

test('技能安装指纹随账号保存，普通更新不会丢掉', () => {
  const state = freshState();
  const acc = createAccount(state, {
    name: 'aa',
    skillSync: { hash: 'abc123', skillId: 's1', name: '剪辑', page: 'https://muse.ai/chat', installedAt: '2026-12-16T00:00:00.000Z' },
  });
  assert.equal(acc.skillSync.hash, 'abc123');
  assert.equal(acc.skillSync.page, 'https://muse.ai/chat');
  const updated = updateAccount(state, acc.id, { name: 'aa2' });
  assert.equal(updated.skillSync.hash, 'abc123');
  const reloaded = normalizeState({ accounts: [updated] });
  assert.equal(reloaded.accounts[0].skillSync.hash, 'abc123');
  assert.equal(reloaded.accounts[0].skillSync.name, '剪辑');
});

test('删除账号', () => {
  const state = freshState();
  const acc = createAccount(state, { name: 'A' });
  deleteAccount(state, acc.id);
  assert.equal(state.accounts.length, 0);
  assert.equal(findAccount(state, acc.id), null);
});

test('拖拽排序必须覆盖全部账号', () => {
  const state = freshState();
  const a = createAccount(state, { name: 'A' });
  const b = createAccount(state, { name: 'B' });
  reorderAccounts(state, [b.id, a.id]);
  assert.deepEqual(state.accounts.map((x) => x.name), ['B', 'A']);
  assert.throws(() => reorderAccounts(state, [a.id]), /不完整/);
  assert.throws(() => reorderAccounts(state, [a.id, 'nope']), /未知账号/);
});

test('记录最近打开时间', () => {
  const state = freshState();
  const acc = createAccount(state, { name: 'A' });
  touchOpened(state, acc.id, '2026-01-01T00:00:00.000Z');
  assert.equal(findAccount(state, acc.id).lastOpenedAt, '2026-01-01T00:00:00.000Z');
});

test('群聊12人上限内的成员在归一化后完整保留', () => {
  const accounts = Array.from({ length: 12 }, (_, i) => ({ name: `号${i + 1}` }));
  const draft = normalizeState({ accounts });
  const memberIds = draft.accounts.map((account) => account.id);
  const state = normalizeState({ accounts: draft.accounts, groups: [{ id: 'g1', name: '大群', memberIds }] });
  assert.equal(state.groups.length, 1);
  assert.equal(state.groups[0].memberIds.length, 12);
});

test('智能指派与窗口位置设置被保留并钳制', () => {
  const state = normalizeState({
    accounts: [],
    settings: { smartAssign: true, windowBounds: { x: 10.4, y: 20.6, width: 5000, height: 100 } },
    groups: [{ id: 'g1', name: '群', notice: '公告内容', memberIds: [] }],
  });
  assert.equal(state.settings.smartAssign, true);
  assert.equal(state.settings.windowBounds.width, 2560);
  assert.equal(state.settings.windowBounds.height, 640);
  assert.equal(state.settings.windowBounds.x, 10);
  const off = freshState();
  assert.equal(off.settings.smartAssign, false);
  assert.equal(off.settings.windowBounds, null);
});

test('启动恢复账号列表去重与上限', () => {
  assert.equal(freshState().settings.restoreOpenAccounts, true);
  assert.deepEqual(freshState().settings.lastOpenAccountIds, []);
  const state = normalizeState({
    accounts: [],
    settings: { restoreOpenAccounts: false, lastOpenAccountIds: ['a', 'a', 'b', 42, 'c'] },
  });
  assert.equal(state.settings.restoreOpenAccounts, false);
  assert.deepEqual(state.settings.lastOpenAccountIds, ['a', 'b', '42', 'c']);
});
