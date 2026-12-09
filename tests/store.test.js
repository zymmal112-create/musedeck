'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { JsonStore } = require('../src/main/lib/store');

function tempFile(name = 'state.json') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-test-'));
  return path.join(dir, name);
}

const defaults = { version: 1, settings: { theme: 'dark' }, accounts: [] };
const normalize = (value) => ({
  version: 1,
  settings: { ...defaults.settings, ...(value.settings || {}) },
  accounts: Array.isArray(value.accounts) ? value.accounts : [],
});

test('首次加载创建默认配置', () => {
  const file = tempFile();
  const store = new JsonStore(file, { defaults, normalize });
  const state = store.load();
  assert.deepEqual(state, defaults);
  assert.ok(fs.existsSync(file));
});

test('保存后可以重新加载', () => {
  const file = tempFile();
  const store = new JsonStore(file, { defaults, normalize });
  store.load();
  store.save({ version: 1, settings: { theme: 'light' }, accounts: [{ id: 'a' }] });
  const loaded = new JsonStore(file, { defaults, normalize }).load();
  assert.equal(loaded.settings.theme, 'light');
  assert.equal(loaded.accounts.length, 1);
});

test('配置文件损坏时从备份恢复', () => {
  const file = tempFile();
  const store = new JsonStore(file, { defaults, normalize });
  store.save({ version: 1, settings: { theme: 'light' }, accounts: [{ id: 'keep' }] });
  store.save({ version: 1, settings: { theme: 'dark' }, accounts: [] });
  fs.writeFileSync(file, '{ definitely broken', 'utf8');
  const loaded = new JsonStore(file, { defaults, normalize }).load();
  assert.equal(loaded.settings.theme, 'light');
  assert.equal(loaded.accounts[0].id, 'keep');
});

test('保存使用原子写入且不残留临时文件', () => {
  const file = tempFile();
  const store = new JsonStore(file, { defaults, normalize });
  store.load();
  store.save({ version: 1, settings: { theme: 'dark' }, accounts: [{ id: 'x' }] });
  const leftovers = fs.readdirSync(path.dirname(file)).filter((name) => name.includes('.tmp'));
  assert.deepEqual(leftovers, []);
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(file, 'utf8')));
});
