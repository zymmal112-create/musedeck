'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  mediaUrlFor,
  mediaFilenameFromUrl,
  resolveMediaFile,
  parseRange,
  registerMediaProtocol,
} = require('../src/main/lib/mediaProtocol');

test('本地媒体 URL 只接受安全文件名', () => {
  assert.equal(mediaUrlFor('m-acct-abc-0-def.mp4'), 'musedeck-media://media/m-acct-abc-0-def.mp4');
  assert.equal(mediaUrlFor('../secret.mp4'), '');
  assert.equal(mediaUrlFor('a/b.mp4'), '');
  assert.equal(mediaUrlFor(''), '');
  assert.equal(mediaFilenameFromUrl('musedeck-media://media/m-acct-abc-0-def.mp4'), 'm-acct-abc-0-def.mp4');
  assert.equal(mediaFilenameFromUrl('musedeck-media://evil/m-acct-abc-0-def.mp4'), '');
  assert.equal(mediaFilenameFromUrl('https://example.com/x.mp4'), '');
  assert.equal(mediaFilenameFromUrl('musedeck-media://media/%2e%2e%2fsecret.mp4'), '');
});

test('媒体路径解析限制在媒体目录内', () => {
  const dir = path.join(os.tmpdir(), 'musedeck-media-root');
  const hit = resolveMediaFile(dir, 'musedeck-media://media/a.mp4');
  assert.equal(hit.filePath, path.join(path.resolve(dir), 'a.mp4'));
  assert.equal(resolveMediaFile(dir, 'musedeck-media://media/%2e%2e%2foutside.mp4'), null);
  assert.equal(resolveMediaFile('', 'musedeck-media://media/a.mp4'), null);
});

test('Range 解析支持起止、开放式与后缀请求', () => {
  assert.deepEqual(parseRange('bytes=0-9', 100), { start: 0, end: 9 });
  assert.deepEqual(parseRange('bytes=90-', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=90-999', 100), { start: 90, end: 99 });
  assert.equal(parseRange('bytes=100-', 100), null);
  assert.equal(parseRange('items=0-9', 100), null);
  assert.equal(parseRange('', 100), null);
});

test('媒体协议处理器返回可播放的 206 分片并能报告缺失文件', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-media-test-'));
  const body = Buffer.from('0123456789abcdef');
  fs.writeFileSync(path.join(dir, 'clip.mp4'), body);
  let handler = null;
  registerMediaProtocol({
    protocol: { handle: (scheme, fn) => { handler = { scheme, fn }; } },
    mediaDir: dir,
  });
  assert.equal(handler.scheme, 'musedeck-media');

  const full = await handler.fn({
    url: 'musedeck-media://media/clip.mp4',
    method: 'GET',
    headers: new Headers(),
  });
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('Content-Type'), 'video/mp4');
  assert.equal(Buffer.from(await full.arrayBuffer()).toString(), body.toString());

  const part = await handler.fn({
    url: 'musedeck-media://media/clip.mp4',
    method: 'GET',
    headers: new Headers({ Range: 'bytes=4-7' }),
  });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('Content-Range'), `bytes 4-7/${body.length}`);
  assert.equal(Buffer.from(await part.arrayBuffer()).toString(), '4567');

  const missing = await handler.fn({
    url: 'musedeck-media://media/nope.mp4',
    method: 'GET',
    headers: new Headers(),
  });
  assert.equal(missing.status, 404);

  const traversal = await handler.fn({
    url: 'musedeck-media://media/%2e%2e%2fsecret.mp4',
    method: 'GET',
    headers: new Headers(),
  });
  assert.equal(traversal.status, 404);
  fs.rmSync(dir, { recursive: true, force: true });
});
