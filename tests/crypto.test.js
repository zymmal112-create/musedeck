'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { encryptJson, decryptJson, encryptBuffer, decryptBuffer, MAGIC, MIN_PASSWORD } = require('../src/main/lib/crypto');

test('加密备份可以正确往返（含中文）', () => {
  const payload = { format: 'musedeck-backup', accounts: [{ name: '主力号', note: '中文备注' }] };
  const file = encryptJson(payload, 'correct-horse-battery');
  assert.ok(file.subarray(0, MAGIC.length).equals(MAGIC));
  assert.deepEqual(decryptJson(file, 'correct-horse-battery'), payload);
});

test('密码错误时抛出明确错误', () => {
  const file = encryptBuffer(Buffer.from('secret'), 'password-123');
  assert.throws(() => decryptBuffer(file, 'password-456'), /密码错误/);
});

test('篡改密文会被 GCM 校验拒绝', () => {
  const file = encryptBuffer(Buffer.from('secret'), 'password-123');
  file[file.length - 1] ^= 0xff;
  assert.throws(() => decryptBuffer(file, 'password-123'), /密码错误或备份文件已损坏/);
});

test('非本程序文件会被拒绝', () => {
  assert.throws(() => decryptBuffer(Buffer.from('hello world, definitely not a backup'), 'password-123'), /备份文件无效/);
});

test('密码长度限制', () => {
  assert.throws(() => encryptBuffer('x', 'short'), new RegExp(String(MIN_PASSWORD)));
  assert.throws(() => decryptBuffer(Buffer.alloc(100), 'short'), /密码至少/);
});

test('两次加密使用不同盐与 IV', () => {
  const a = encryptBuffer('same', 'password-123');
  const b = encryptBuffer('same', 'password-123');
  assert.notDeepEqual(a, b);
});
