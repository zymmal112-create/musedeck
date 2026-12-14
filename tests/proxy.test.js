'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { buildProxyConfig, describeProxy, isRemote, testProxy } = require('../src/main/lib/proxy');
const { normalizeProxy, normalizeSettings, normalizeTags, normalizeAvatar, normalizeState } = require('../src/main/lib/validation');

test('代理规则生成', () => {
  assert.deepEqual(buildProxyConfig({ mode: 'system' }), { mode: 'system' });
  assert.deepEqual(buildProxyConfig({ mode: 'direct' }), { mode: 'direct' });
  assert.deepEqual(buildProxyConfig({ mode: 'http', host: '127.0.0.1', port: 7890, bypass: '<local>' }), {
    mode: 'fixed_servers',
    proxyRules: 'http=127.0.0.1:7890;https=127.0.0.1:7890',
    proxyBypassRules: '<local>',
  });
  assert.deepEqual(buildProxyConfig({ mode: 'socks5', host: 'proxy.local', port: 1080, bypass: '' }), {
    mode: 'fixed_servers',
    proxyRules: 'socks5://proxy.local:1080',
    proxyBypassRules: '<local>',
  });
});

test('代理描述文案', () => {
  assert.equal(describeProxy({ mode: 'system' }), '跟随系统');
  assert.equal(describeProxy({ mode: 'direct' }), '直连');
  assert.equal(describeProxy({ mode: 'http', host: '1.2.3.4', port: 8080 }), 'HTTP 1.2.3.4:8080');
  assert.match(describeProxy({ mode: 'socks5', host: 'x', port: 1, username: 'u' }), /需认证/);
  assert.equal(isRemote({ mode: 'http' }), true);
  assert.equal(isRemote({ mode: 'direct' }), false);
});

test('normalizeProxy 校验地址与端口', () => {
  assert.throws(() => normalizeProxy({ mode: 'http', host: '', port: 8080 }), /地址不能为空/);
  assert.throws(() => normalizeProxy({ mode: 'http', host: 'bad host', port: 8080 }), /格式不正确/);
  assert.throws(() => normalizeProxy({ mode: 'http', host: 'ok.host', port: 0 }), /端口/);
  const p = normalizeProxy({ mode: 'socks5', host: 'ok.host', port: '1080', username: 'u', password: 'p' });
  assert.equal(p.port, 1080);
  assert.equal(p.bypass, '<local>');
  const encrypted = normalizeProxy({ mode: 'http', host: 'ok.host', port: 8080, passwordEnc: 'cipher-text' });
  assert.equal(encrypted.passwordEnc, 'cipher-text');
});

test('settings 会被夹取到安全范围', () => {
  const s = normalizeSettings({ theme: 'neon', maxOpenWindows: 999, closeToTray: 'yes' });
  assert.equal(s.theme, 'light');
  assert.equal(s.maxOpenWindows, 16);
  assert.equal(s.closeToTray, true);
});

test('标签去重并限制数量与长度', () => {
  const tags = normalizeTags(['主力', '主力', '  测试  ', 123, '', 'x'.repeat(30)]);
  assert.deepEqual(tags, ['主力', '测试', '123', 'x'.repeat(16)]);
});

test('头像只接受有限大小的图片 data URL', () => {
  assert.equal(normalizeAvatar('data:image/png;base64,iVBORw0KGgo='), 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(normalizeAvatar('javascript:alert(1)'), '');
  assert.throws(() => normalizeAvatar(`data:image/png;base64,${'A'.repeat(900 * 1024)}`), /过大/);
});

test('脏数据不会导致整个状态加载失败', () => {
  const state = normalizeState({
    settings: { theme: 'light' },
    accounts: [
      { name: '正常', proxy: { mode: 'http', host: '127.0.0.1', port: 7890 } },
      { name: '坏代理', proxy: { mode: 'http', host: 'bad host', port: 1 } },
      null,
    ],
  });
  assert.equal(state.accounts.length, 1);
  assert.equal(state.accounts[0].name, '正常');
  assert.equal(state.settings.theme, 'light');
});

test('HTTP 代理用 LF 换行返回 403 时显示真实原因', async () => {
  const server = net.createServer((socket) => {
    socket.once('data', () => {
      socket.end('HTTP/1.1 403 Forbidden\nContent-Type: text/plain\nProxy-Authenticate: Basic realm="proxy"\n\nmsg: account password auth failed');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const result = await testProxy(
      { mode: 'http', host: '127.0.0.1', port, username: 'u', password: 'p' },
      { timeoutMs: 3000 },
    );
    assert.equal(result.ok, false);
    assert.match(result.error, /HTTP 403/);
    assert.match(result.error, /account password auth failed/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
