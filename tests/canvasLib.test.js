'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const lib = require('../src/renderer/canvas-lib');

test('zoomViewport 围绕锚点缩放并限制缩放范围', () => {
  const base = { x: 100, y: 50, scale: 1 };
  const zoomed = lib.zoomViewport(base, 2, { x: 200, y: 150 });
  assert.deepEqual(zoomed, { x: 0, y: -50, scale: 2 });
  // 锚点下的世界坐标在缩放前后保持不变
  const worldBefore = { x: (200 - base.x) / base.scale, y: (150 - base.y) / base.scale };
  const worldAfter = { x: (200 - zoomed.x) / zoomed.scale, y: (150 - zoomed.y) / zoomed.scale };
  assert.deepEqual(worldAfter, worldBefore);

  assert.equal(lib.zoomViewport(base, 100, { x: 0, y: 0 }).scale, lib.MAX_SCALE);
  assert.equal(lib.zoomViewport(base, 0.0001, { x: 0, y: 0 }).scale, lib.MIN_SCALE);
  assert.deepEqual(lib.zoomViewport(base, 0, { x: 0, y: 0 }), base);
  assert.equal(lib.zoomViewport({ x: 0, y: 0, scale: 'bad' }, 1, null).scale, 1);
  assert.equal(lib.clampScale(-1), 1);
  assert.equal(lib.clampScale(2), 2);
  assert.equal(lib.clampScale(99), lib.MAX_SCALE);
});

test('fitViewport 居中适配所有节点，空画布返回 null', () => {
  const boxes = [
    { x: 100, y: 100, w: 300, h: 200 },
    { x: 600, y: 400, w: 300, h: 200 },
  ];
  const fitted = lib.fitViewport(boxes, { w: 1000, h: 700 }, 50);
  assert.deepEqual(fitted, { x: 0, y: 0, scale: 1 });

  const tinyArea = lib.fitViewport([{ x: 0, y: 0, w: 400, h: 300 }], { w: 200, h: 200 }, 0);
  assert.equal(tinyArea.scale, 0.5);
  assert.deepEqual(tinyArea, { x: 0, y: 25, scale: 0.5 });

  const huge = lib.fitViewport([{ x: 0, y: 0, w: 10000, h: 100 }], { w: 1000, h: 500 }, 0);
  assert.equal(huge.scale, lib.MIN_SCALE);
  assert.deepEqual(huge, { x: -500, y: 240, scale: lib.MIN_SCALE });

  assert.equal(lib.fitViewport([], { w: 1000, h: 700 }), null);
  assert.equal(lib.fitViewport([{ x: 0, y: 0, w: 0, h: 10 }], { w: 1000, h: 700 }), null);
  assert.equal(lib.fitViewport(boxes, { w: 0, h: 0 }), null);
});

test('edgePath 与 edgeMidpoint 生成 SVG 路径与中点', () => {
  const d = lib.edgePath(0, 0, 200, 100);
  assert.equal(d, 'M 0.0 0.0 C 100.0 0.0, 100.0 100.0, 200.0 100.0');
  assert.deepEqual(lib.edgeMidpoint(0, 0, 200, 100), { x: 100, y: 50 });
  const leftward = lib.edgePath(300, 10, 20, 30);
  assert.match(leftward, /^M 300\.0 10\.0 C 440\.0 10\.0, -120\.0 30\.0, 20\.0 30\.0$/);
});

test('本地媒体 URL 判定与可再次送入 Muse 的参考素材筛选', () => {
  assert.equal(lib.isLocalMediaUrl('musedeck-media://media/clip.mp4'), true);
  assert.equal(lib.isLocalMediaUrl('musedeck-media://media/a_b-c.png'), true);
  assert.equal(lib.isLocalMediaUrl('musedeck-media://media/../secret.png'), false);
  assert.equal(lib.isLocalMediaUrl('musedeck-media://other/clip.mp4'), false);
  assert.equal(lib.isLocalMediaUrl('https://muse.ai/x.png'), false);
  assert.equal(lib.isLocalMediaUrl(''), false);
  assert.equal(lib.isLocalMediaUrl(null), false);

  assert.equal(lib.isPlayableVideo({ kind: 'video', src: 'musedeck-media://media/v.mp4' }), true);
  assert.equal(lib.isPlayableVideo({ kind: 'video', src: 'https://cdn/v.mp4' }), true);
  assert.equal(lib.isPlayableVideo({ kind: 'video', src: 'musedeck-media://media/cover.webp' }), false);
  assert.equal(lib.isPlayableVideo({ kind: 'video', posterOnly: true, src: 'musedeck-media://media/v.mp4' }), false);
  assert.equal(lib.isPlayableVideo({ kind: 'image', src: 'musedeck-media://media/a.png' }), false);
  assert.equal(lib.isPlayableVideo(null), false);

  assert.equal(lib.mediaReferenceToken({ kind: 'image', src: 'musedeck-media://media/a.png' }), 'musedeck-media://media/a.png');
  assert.equal(lib.mediaReferenceToken({ kind: 'video', src: 'musedeck-media://media/v.mp4' }), 'musedeck-media://media/v.mp4');
  assert.equal(lib.mediaReferenceToken({ kind: 'image', src: 'https://muse.ai/a.png' }), '');
  assert.equal(lib.mediaReferenceToken({ kind: 'video', posterOnly: true, src: 'musedeck-media://media/cover.webp' }), '');
  assert.equal(lib.mediaReferenceToken({ kind: 'file', src: 'musedeck-media://media/a.bin' }), '');
  assert.equal(lib.mediaReferenceToken(null), '');

  assert.equal(lib.mediaDisplayName({ name: '海报.png', kind: 'image' }), '海报.png');
  assert.equal(lib.mediaDisplayName({ kind: 'video', src: 'musedeck-media://media/clip.mp4' }), 'clip.mp4');
  assert.equal(lib.mediaDisplayName({ kind: 'video' }), '视频');
  assert.equal(lib.mediaDisplayName(null), '生成媒体');
});

test('collectNodeReferences 合并手动素材与连线素材，处理去重、缺失与超限', () => {
  const manualPath = path.resolve('/tmp/manual.png');
  const imageSrc = 'musedeck-media://media/a.png';
  const videoSrc = 'musedeck-media://media/clip.mp4';
  const nodes = [
    {
      id: 'src',
      title: '上游',
      media: [
        { kind: 'image', src: imageSrc, name: 'a.png' },
        { kind: 'video', src: videoSrc, name: 'clip.mp4' },
        { kind: 'image', src: 'https://muse.ai/remote.png' },
        { kind: 'video', posterOnly: true, src: 'musedeck-media://media/cover.webp' },
      ],
    },
    {
      id: 'target',
      title: '下游',
      references: [
        { path: manualPath, name: 'manual.png', kind: 'image', size: 10 },
        { path: manualPath, name: '重复', kind: 'image' },
      ],
    },
    { id: 'empty', title: '空节点', media: [] },
  ];
  const edges = [
    { id: 'e1', from: 'src', to: 'target' },
    { id: 'e2', from: 'empty', to: 'target' },
  ];
  const info = lib.collectNodeReferences(nodes[1], edges, nodes);
  assert.deepEqual(info.tokens, [manualPath, imageSrc, videoSrc]);
  assert.equal(info.manualItems.length, 2);
  assert.equal(info.linked.length, 2);
  assert.equal(info.linked[0].fromTitle, '上游');
  assert.deepEqual(info.linked[0].refs.map((ref) => ref.name), ['a.png', 'clip.mp4']);
  assert.equal(info.linked[0].missing, false);
  assert.equal(info.linked[1].fromTitle, '空节点');
  assert.equal(info.linked[1].missing, true);
  assert.equal(info.missingEdges.length, 1);
  assert.equal(info.missingEdges[0].edgeId, 'e2');
  assert.equal(info.overflow, false);

  // fromMedia 只引用上游节点里的指定素材
  const selectedEdge = [{ id: 'e3', from: 'src', to: 'target', fromMedia: imageSrc }];
  const selected = lib.collectNodeReferences({ id: 'target', references: [], media: [] }, selectedEdge, nodes);
  assert.deepEqual(selected.tokens, [imageSrc]);
  assert.equal(selected.linked[0].refs.length, 1);

  // 连线素材与手动素材重复时只保留一份 token，但连线记录仍显示来源
  const dupEdge = [{ id: 'e4', from: 'src', to: 'target', fromMedia: imageSrc }];
  const dup = lib.collectNodeReferences({ id: 'target', references: [{ path: imageSrc, name: 'a.png' }] }, dupEdge, nodes);
  assert.deepEqual(dup.tokens, [imageSrc]);
  assert.equal(dup.linked[0].missing, false);

  // 超过 8 个时标记 overflow
  const refs = Array.from({ length: lib.MAX_REFS }, (_, index) => ({ path: path.resolve(`/tmp/r${index}.png`) }));
  const overflow = lib.collectNodeReferences({ id: 'target', references: refs }, [{ id: 'e5', from: 'src', to: 'target' }], nodes);
  assert.equal(overflow.tokens.length, lib.MAX_REFS + 2);
  assert.equal(overflow.overflow, true);
});

test('pickDefaultAccountId 优先已打开的非休眠账号', () => {
  const accounts = [
    { id: 'a', name: '甲' },
    { id: 'b', name: '乙' },
    { id: 'agent', name: '代理', kind: 'agent' },
  ];
  assert.equal(lib.pickDefaultAccountId(accounts, {}), 'a');
  assert.equal(lib.pickDefaultAccountId(accounts, { a: { state: 'sleeping' }, b: { state: 'open' } }), 'b');
  assert.equal(lib.pickDefaultAccountId(accounts, { a: { state: 'sleeping' } }), 'a');
  assert.equal(lib.pickDefaultAccountId([{ id: 'agent', kind: 'agent' }], {}), '');
  assert.equal(lib.pickDefaultAccountId([], {}), '');
  assert.equal(lib.pickDefaultAccountId(null, null), '');
});
