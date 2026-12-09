'use strict';

const { randomUUID } = require('node:crypto');
const { normalizeAccount } = require('./validation');

function findAccount(state, id) {
  return state.accounts.find((account) => account.id === id) || null;
}

function createAccount(state, input) {
  const account = normalizeAccount({
    ...input,
    id: randomUUID(),
    createdAt: new Date().toISOString(),
  }, { fallbackName: `账号 ${state.accounts.length + 1}` });
  state.accounts.push(account);
  return account;
}

function updateAccount(state, id, patch) {
  const index = state.accounts.findIndex((account) => account.id === id);
  if (index < 0) throw new Error('账号不存在');
  const current = state.accounts[index];
  const next = normalizeAccount({
    ...current,
    ...patch,
    id: current.id,
    createdAt: current.createdAt,
    lastOpenedAt: patch && patch.lastOpenedAt !== undefined ? patch.lastOpenedAt : current.lastOpenedAt,
  });
  state.accounts[index] = next;
  return next;
}

function deleteAccount(state, id) {
  const index = state.accounts.findIndex((account) => account.id === id);
  if (index < 0) throw new Error('账号不存在');
  state.accounts.splice(index, 1);
  return true;
}

function reorderAccounts(state, ids) {
  if (!Array.isArray(ids)) throw new Error('排序参数无效');
  const current = new Set(state.accounts.map((account) => account.id));
  if (ids.length !== current.size || new Set(ids).size !== ids.length) throw new Error('排序列表不完整');
  for (const id of ids) {
    if (!current.has(id)) throw new Error('排序列表包含未知账号');
  }
  const byId = new Map(state.accounts.map((account) => [account.id, account]));
  state.accounts = ids.map((id) => byId.get(id));
  return state.accounts;
}

function touchOpened(state, id, when = new Date().toISOString()) {
  const account = findAccount(state, id);
  if (account) {
    account.lastOpenedAt = when;
    account.updatedAt = when;
  }
  return account;
}

module.exports = {
  findAccount,
  createAccount,
  updateAccount,
  deleteAccount,
  reorderAccounts,
  touchOpened,
};
