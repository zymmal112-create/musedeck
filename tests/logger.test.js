'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { redact } = require('../src/main/lib/logger');

test('日志脱敏覆盖 Agent API 密钥字段', () => {
  const redacted = redact({
    apiKey: 'sk-secret',
    api_key: 'sk-underscore',
    'x-api-key': 'sk-header',
    apiKeyEnc: 'cipher',
    password: 'proxy-secret',
    safe: 'keep-me',
    nested: { apiKey: 'nested-secret', message: 'hello' },
  });
  assert.equal(redacted.apiKey, '***');
  assert.equal(redacted.api_key, '***');
  assert.equal(redacted['x-api-key'], '***');
  assert.equal(redacted.apiKeyEnc, '***');
  assert.equal(redacted.password, '***');
  assert.equal(redacted.safe, 'keep-me');
  assert.equal(redacted.nested.apiKey, '***');
  assert.equal(redacted.nested.message, 'hello');
});
