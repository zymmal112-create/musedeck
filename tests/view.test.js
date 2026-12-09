'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { publicAccount } = require('../src/main/view');

test('公开账号视图不会泄露代理密码', () => {
  const account = {
    id: 'acct-1',
    name: '测试号',
    proxy: {
      mode: 'http',
      host: '127.0.0.1',
      port: 7890,
      username: 'user',
      password: 'secret',
      passwordEnc: 'cipher',
      bypass: '<local>',
    },
  };
  const view = publicAccount(account);
  assert.equal(view.proxy.password, '');
  assert.equal('passwordEnc' in view.proxy, false);
  assert.equal(view.proxy.hasPassword, true);
  assert.equal(view.proxy.username, 'user');
  // 原始对象不能被修改，主进程还需要用明文密码做代理认证。
  assert.equal(account.proxy.password, 'secret');
});
