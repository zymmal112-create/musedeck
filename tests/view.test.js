'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { publicAccount, publicSettings, publicAgent } = require('../src/main/view');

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

test('公开设置与 Agent 视图不会泄露代理池密码和 API 密钥', () => {
  const settings = publicSettings({
    theme: 'dark',
    proxyPool: { host: 'proxy.example', password: 'pool-secret', passwordEnc: 'pool-cipher' },
  });
  assert.equal(settings.proxyPool.host, 'proxy.example');
  assert.equal(settings.proxyPool.password, '');
  assert.equal('passwordEnc' in settings.proxyPool, false);
  assert.equal(settings.proxyPool.hasPassword, true);

  const agent = publicAgent({ id: 'a', name: 'Agent', baseUrl: 'http://127.0.0.1', apiKey: 'sk-secret', apiKeyEnc: 'cipher' });
  assert.equal(agent.hasKey, true);
  assert.equal('apiKey' in agent, false);
  assert.equal('apiKeyEnc' in agent, false);
});
