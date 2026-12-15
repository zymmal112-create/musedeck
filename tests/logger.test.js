'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Logger, redact } = require('../src/main/lib/logger');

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

test('标准输出管道断开不会让日志写入抛出未捕获异常，文件日志仍保留', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-logger-'));
  const original = { log: console.log, warn: console.warn, error: console.error };
  try {
    const broken = () => {
      const err = new Error('EPIPE: broken pipe, write');
      err.code = 'EPIPE';
      throw err;
    };
    console.log = broken;
    console.warn = broken;
    console.error = broken;
    const logger = new Logger(dir);
    assert.doesNotThrow(() => {
      logger.info('info 写入', { value: 1 });
      logger.warn('warn 写入', { value: 2 });
      logger.error('error 写入', { value: 3 });
    });
    const lines = fs.readFileSync(path.join(dir, 'app.log'), 'utf8').trim().split('\n');
    assert.equal(lines.length, 3);
    assert.match(lines[0], /info 写入/);
    assert.match(lines[1], /warn 写入/);
    assert.match(lines[2], /error 写入/);
  } finally {
    console.log = original.log;
    console.warn = original.warn;
    console.error = original.error;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
