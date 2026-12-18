'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  CanvasStore,
  CANVAS_VERSION,
  NODE_KINDS,
  normalizeNodeKind,
  normalizeOutput,
  emptyCanvas,
  normalizeCanvas,
  MAX_NODES,
  MAX_REFS,
  MAX_NODE_MEDIA,
  MIN_SCALE,
  MAX_SCALE,
  MAX_PROMPT,
} = require('../src/main/lib/canvas');

test('emptyCanvas 返回独立的默认视口和空节点/连线列表', () => {
  const first = emptyCanvas();
  const second = emptyCanvas();
  assert.equal(CANVAS_VERSION, 2);
  assert.deepEqual(first, { version: 2, viewport: { x: 0, y: 0, scale: 1 }, nodes: [], edges: [] });
  first.nodes.push({ id: 'x' });
  assert.equal(second.nodes.length, 0);
});

test('节点类型与输出偏好规范化：旧数据回退为图片节点，文本/素材节点保留', () => {
  assert.deepEqual(NODE_KINDS, ['image', 'video', 'text', 'asset']);
  assert.equal(normalizeNodeKind('video'), 'video');
  assert.equal(normalizeNodeKind('text'), 'text');
  assert.equal(normalizeNodeKind('asset'), 'asset');
  assert.equal(normalizeNodeKind('unknown'), 'image');
  assert.equal(normalizeNodeKind(undefined), 'image');

  assert.deepEqual(normalizeOutput('image', null), { aspect: 'auto', duration: 'auto' });
  assert.deepEqual(normalizeOutput('video', { aspect: '16:9', duration: 10 }), { aspect: '16:9', duration: '10' });
  assert.deepEqual(normalizeOutput('video', { aspect: '21:9', duration: '7' }), { aspect: 'auto', duration: 'auto' });
  assert.deepEqual(normalizeOutput('image', { aspect: '1:1', duration: '10' }), { aspect: '1:1', duration: 'auto' });

  const result = normalizeCanvas({
    version: 1,
    nodes: [
      {
        id: 'legacy-v1',
        title: '旧图片节点',
        x: 10,
        y: 20,
        prompt: '旧提示词',
        media: [{ kind: 'image', src: 'musedeck-media://media/old.png' }],
      },
      {
        id: 'video-1',
        kind: 'video',
        title: '视频节点',
        output: { aspect: '9:16', duration: '10' },
        collapsed: true,
      },
      {
        id: 'text-1',
        kind: 'text',
        title: '设定文本',
        text: '角色设定内容',
        collapsed: true,
        output: { aspect: 'bad', duration: '5' },
      },
      {
        id: 'asset-1',
        kind: 'asset',
        title: '参考素材',
        media: [{ kind: 'video', src: 'musedeck-media://media/ref.mp4', name: 'ref.mp4' }],
      },
      {
        id: 'weird-kind',
        kind: 'gallery',
        output: { aspect: '4:3', duration: '5' },
      },
    ],
  });

  assert.equal(result.version, 2, '旧版画布应升级为当前版本');
  const [legacy, video, text, asset, weird] = result.nodes;
  assert.equal(legacy.kind, 'image');
  assert.deepEqual(legacy.output, { aspect: 'auto', duration: 'auto' });
  assert.equal(legacy.collapsed, false);
  assert.equal(legacy.media.length, 1);

  assert.equal(video.kind, 'video');
  assert.deepEqual(video.output, { aspect: '9:16', duration: '10' });
  assert.equal(video.collapsed, true);

  assert.equal(text.kind, 'text');
  assert.equal(text.text, '角色设定内容');
  assert.equal(text.collapsed, true);
  assert.deepEqual(text.output, { aspect: 'auto', duration: 'auto' });

  assert.equal(asset.kind, 'asset');
  assert.equal(asset.media.length, 1);
  assert.equal(asset.media[0].name, 'ref.mp4');
  assert.equal(asset.collapsed, false);

  assert.equal(weird.kind, 'image');
  assert.deepEqual(weird.output, { aspect: '4:3', duration: 'auto' });
  assert.equal(weird.collapsed, false);
});

test('normalizeCanvas 清理无效节点、重复 id、越界视口与危险媒体', () => {
  const abs = path.resolve('/tmp/poster.png');
  const result = normalizeCanvas({
    viewport: { x: 5e7, y: -5e7, scale: 99 },
    nodes: [
      {
        id: 'node-1',
        title: '  主 视觉\n海报  ',
        x: 9999999,
        y: -9999999,
        prompt: 'p'.repeat(MAX_PROMPT + 50),
        accountId: 'acct-a',
        references: [
          { path: abs, name: '海报', size: '123', kind: 'image' },
          { path: 'musedeck-media://media/clip.mp4' },
          { path: 'musedeck-media://media/clip.mp4', name: '重复' },
          { path: 'relative/path.png' },
          { path: abs, name: '重复绝对路径' },
          { path: 'musedeck-media://media/%2e%2e%2fsecret.png' },
          { path: 'javascript:alert(1)' },
        ],
        media: [
          { kind: 'image', src: 'musedeck-media://media/img.png', name: '图', width: 640, height: 360.4 },
          { kind: 'image', src: 'javascript:alert(1)' },
          { kind: 'image', src: 'data:image/png;base64,AAAA' },
          { kind: 'image', src: 'https://muse.ai/x.png' },
          { kind: 'video', src: 'musedeck-media://media/v.mp4', poster: 'data:image/png;base64,AAAA' },
          { kind: 'video', src: 'musedeck-media://media/cover.webp', poster: 'musedeck-media://media/cover.webp' },
          { kind: 'video', posterOnly: true, src: 'https://cdn/x.mp4', poster: 'https://cdn/p.jpg' },
          { kind: 'file', src: 'musedeck-media://media/a.bin' },
        ],
        status: 'weird',
        error: '旧错误',
        createdAt: '123',
        updatedAt: 456,
      },
      { id: 'node-1', prompt: '重复 id 应被丢弃' },
      { id: 'bad id!', prompt: '非法 id' },
      { id: 'node-2', x: 'abc', status: 'error', error: '失败原因' },
      { id: 'node-3', x: 300, y: 300 },
    ],
    edges: [
      { id: 'edge-1', from: 'node-1', to: 'node-2', fromMedia: 'musedeck-media://media/img.png' },
      { id: 'edge-1', from: 'node-1', to: 'node-2' },
      { id: 'edge-dup', from: 'node-1', to: 'node-2' },
      { id: 'edge-2', from: 'node-2', to: 'node-1' },
      { id: 'edge-3', from: 'node-2', to: 'node-2' },
      { id: 'edge-4', from: 'node-1', to: 'ghost' },
      { id: 'bad edge', from: 'node-1', to: 'node-2' },
      { id: 'edge-5', from: 'node-1', to: 'node-3', fromMedia: 'javascript:alert(1)' },
    ],
  });

  assert.deepEqual(result.viewport, { x: 1000000, y: -1000000, scale: MAX_SCALE });
  assert.equal(result.nodes.length, 3);
  const [first, second] = result.nodes;
  assert.equal(first.id, 'node-1');
  assert.equal(first.title, '主 视觉 海报');
  assert.equal(first.x, 200000);
  assert.equal(first.y, -200000);
  assert.equal(first.prompt.length, MAX_PROMPT);
  assert.equal(first.status, 'idle');
  assert.equal(first.error, '');
  assert.equal(first.kind, 'image');
  assert.deepEqual(first.output, { aspect: 'auto', duration: 'auto' });
  assert.equal(first.collapsed, false);
  assert.equal(first.createdAt, 123);
  assert.equal(first.updatedAt, 456);
  assert.deepEqual(first.references.map((ref) => [ref.kind, ref.name]), [
    ['image', '海报'],
    ['video', 'clip.mp4'],
  ]);
  assert.equal(first.references[0].size, 123);
  assert.equal(first.references[1].path, 'musedeck-media://media/clip.mp4');

  const media = first.media;
  assert.equal(media.length, 5);
  assert.deepEqual(media[0], { kind: 'image', src: 'musedeck-media://media/img.png', name: '图', width: 640, height: 360 });
  assert.equal(media.some((item) => /javascript:|data:/.test(item.src || '')), false, '危险协议媒体应被丢弃');
  assert.equal(media[1].src, 'https://muse.ai/x.png');
  assert.equal(media[2].src, 'musedeck-media://media/v.mp4');
  assert.equal('poster' in media[2], false, 'data: 封面不应写入画布存储');
  assert.deepEqual(media[3], { kind: 'video', posterOnly: true, poster: 'musedeck-media://media/cover.webp' });
  assert.deepEqual(media[4], { kind: 'video', posterOnly: true, poster: 'https://cdn/p.jpg' });

  assert.equal(second.id, 'node-2');
  assert.equal(second.x, 0);
  assert.equal(second.y, 0);
  assert.equal(second.status, 'error');
  assert.equal(second.error, '失败原因');

  assert.deepEqual(result.edges.map((edge) => edge.id), ['edge-1', 'edge-2', 'edge-5']);
  assert.equal(result.edges[0].fromMedia, 'musedeck-media://media/img.png');
  assert.equal('fromMedia' in result.edges[1], false);
  assert.equal('fromMedia' in result.edges[2], false, '无效 fromMedia 不应保留');
});

test('normalizeCanvas 限制节点、参考素材与媒体数量上限', () => {
  const refs = Array.from({ length: MAX_REFS + 3 }, (_, index) => ({
    path: path.resolve(`/tmp/ref-${index}.png`),
  }));
  const media = Array.from({ length: MAX_NODE_MEDIA + 5 }, (_, index) => ({
    kind: 'image',
    src: `musedeck-media://media/img-${index}.png`,
  }));
  const nodes = Array.from({ length: MAX_NODES + 5 }, (_, index) => ({
    id: `node-${index}`,
    references: refs,
    media,
  }));
  const result = normalizeCanvas({ nodes, edges: [] });
  assert.equal(result.nodes.length, MAX_NODES);
  assert.equal(result.nodes[0].references.length, MAX_REFS);
  assert.equal(result.nodes[0].media.length, MAX_NODE_MEDIA);

  const tiny = normalizeCanvas({ viewport: { scale: 0.0001 } });
  assert.equal(tiny.viewport.scale, MIN_SCALE);
  const garbage = normalizeCanvas(null);
  assert.deepEqual(garbage, emptyCanvas());
  assert.deepEqual(normalizeCanvas([]), emptyCanvas());
});

test('CanvasStore 读写 canvas.json 并保持规范化结果', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-canvas-'));
  const file = path.join(dir, 'canvas.json');
  try {
    const store = new CanvasStore(file);
    const fresh = store.load();
    assert.deepEqual(fresh, emptyCanvas());
    assert.equal(fs.existsSync(file), true, '首次读取应创建默认 canvas.json');

    const saved = store.save({
      viewport: { x: 120.4, y: -80.6, scale: 1.23456 },
      nodes: [{
        id: 'node-a',
        title: '节点 A',
        x: 10.6,
        y: 20.2,
        prompt: '生成一张海报',
        accountId: 'acct-1',
        references: [{ path: 'musedeck-media://media/ref.png' }],
        status: 'done',
        text: '完成',
        media: [{ kind: 'image', src: 'musedeck-media://media/out.png', width: 512, height: 512 }],
      }, {
        id: 'node-b',
        x: 500,
        y: 100,
      }],
      edges: [{ id: 'edge-1', from: 'node-a', to: 'node-b' }],
    });
    assert.equal(saved.nodes.length, 2);
    assert.equal(saved.viewport.scale, 1.23456);
    assert.equal(saved.nodes[0].x, 11);
    assert.equal(saved.edges.length, 1);

    const reloaded = new CanvasStore(file).load();
    assert.deepEqual(reloaded, saved);
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(onDisk, saved);

    // 损坏文件或非法负载都应被规范化，不会把无效连线写入磁盘。
    const cleaned = store.save({ nodes: [{ id: 'node-a' }], edges: [{ id: 'edge-x', from: 'node-a', to: 'ghost' }] });
    assert.equal(cleaned.edges.length, 0);
    assert.equal(new CanvasStore(file).load().edges.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
