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

test('节点类型与输出偏好：默认图片节点，视频时长只在视频节点生效', () => {
  assert.deepEqual(lib.NODE_KINDS, ['image', 'video', 'text', 'asset']);
  assert.equal(lib.normalizeNodeKind('text'), 'text');
  assert.equal(lib.normalizeNodeKind('asset'), 'asset');
  assert.equal(lib.normalizeNodeKind('nope'), 'image');
  assert.equal(lib.MAX_NODE_MEDIA, 24);
  assert.deepEqual(lib.normalizeOutput('image', null), { aspect: 'auto', duration: 'auto' });
  assert.deepEqual(lib.normalizeOutput('video', { aspect: '16:9', duration: '5' }), { aspect: '16:9', duration: '5' });
  assert.deepEqual(lib.normalizeOutput('video', { aspect: 'bad', duration: 8 }), { aspect: 'auto', duration: 'auto' });
  assert.deepEqual(lib.normalizeOutput('asset', { aspect: '1:1', duration: '10' }), { aspect: '1:1', duration: 'auto' });
});

test('文本连线合并进提示词：collectNodeReferences 与 composeMusePrompt', () => {
  const refSrc = 'musedeck-media://media/ref.png';
  const nodes = [
    { id: 'script', kind: 'text', title: '分镜脚本', text: '  第一幕：主角推门而入  ' },
    { id: 'empty-text', kind: 'text', title: '空文本', text: '   ' },
    { id: 'asset', kind: 'asset', title: '参考图', media: [{ kind: 'image', src: refSrc, name: 'ref.png' }] },
    { id: 'target', kind: 'image', title: '分镜图', prompt: '画成分镜', output: { aspect: '16:9' } },
    { id: 'video-target', kind: 'video', title: '动态分镜', prompt: '让主角动起来', output: { aspect: '9:16', duration: '10' } },
    { id: 'empty-target', kind: 'image' },
  ];
  const edges = [
    { id: 't1', from: 'script', to: 'target' },
    { id: 't2', from: 'empty-text', to: 'target' },
    { id: 'a1', from: 'asset', to: 'target' },
  ];
  const info = lib.collectNodeReferences(nodes[3], edges, nodes);
  assert.deepEqual(info.tokens, [refSrc], '文本节点不应变成媒体参考素材');
  assert.equal(info.linked.length, 1, '只有素材节点进入媒体连线列表');
  assert.equal(info.linked[0].fromTitle, '参考图');
  assert.equal(info.linked[0].refs[0].name, 'ref.png');
  assert.equal(info.textLinked.length, 2);
  assert.equal(info.textLinked[0].fromTitle, '分镜脚本');
  assert.equal(info.textLinked[0].text, '第一幕：主角推门而入');
  assert.equal(info.textLinked[0].missing, false);
  assert.equal(info.textLinked[1].missing, true);
  assert.equal(info.missingTextEdges.length, 1);
  assert.equal(info.missingEdges.length, 0);

  assert.equal(
    lib.composeMusePrompt(nodes[3], info),
    '画成分镜\n\n【参考文本 · 分镜脚本】\n第一幕：主角推门而入\n\n【输出要求】画幅比例 16:9',
  );

  const videoInfo = lib.collectNodeReferences(nodes[4], [{ id: 't3', from: 'script', to: 'video-target' }], nodes);
  assert.equal(
    lib.composeMusePrompt(nodes[4], videoInfo),
    '让主角动起来\n\n【参考文本 · 分镜脚本】\n第一幕：主角推门而入\n\n【输出要求】画幅比例 9:16；视频时长 10 秒',
  );
  // 画幅/时长为自动且没有文本时只保留提示词本身
  assert.equal(lib.composeMusePrompt({ prompt: '  只写提示词  ' }, { textLinked: [] }), '只写提示词');
  assert.equal(lib.composeMusePrompt(nodes[5], { textLinked: [] }), '');
  assert.equal(lib.composeMusePrompt(null, null), '');
  assert.equal(lib.composeMusePrompt({ prompt: 'a\u0000b' }, null), 'ab');

  // 超长提示词始终截断到上限
  const longPrompt = lib.composeMusePrompt({ prompt: 'x'.repeat(lib.MAX_PROMPT + 100) }, { textLinked: [] });
  assert.equal(longPrompt.length, lib.MAX_PROMPT);
  const longWithText = lib.composeMusePrompt(
    { prompt: 'p'.repeat(lib.MAX_PROMPT - 10), output: { aspect: '1:1' } },
    { textLinked: [{ fromTitle: '很长', text: 't'.repeat(500) }] },
  );
  assert.equal(longWithText.length, lib.MAX_PROMPT);
});

test('arrangeCanvas 按连线分层从左到右排版并兼容环与孤立节点', () => {
  const sizeOf = () => ({ w: 200, h: 100 });
  const nodes = [
    { id: 'sink', x: 0, y: 0 },
    { id: 'a', x: 0, y: 0 },
    { id: 'src', x: 900, y: 300 },
    { id: 'b', x: 0, y: 0 },
    { id: 'solo', x: 0, y: 0 },
  ];
  const edges = [
    { from: 'src', to: 'a' },
    { from: 'src', to: 'b' },
    { from: 'a', to: 'sink' },
    { from: 'b', to: 'sink' },
    { from: 'sink', to: 'ghost' },
    { from: 'a', to: 'a' },
    { from: 'src', to: 'a' },
  ];
  const positions = lib.arrangeCanvas(nodes, edges, { sizeOf, gapX: 50, gapY: 20 });
  assert.deepEqual(Object.keys(positions).sort(), ['a', 'b', 'sink', 'solo', 'src']);
  assert.equal(positions.solo.x, 0);
  assert.equal(positions.solo.y, 0);
  assert.equal(positions.src.x, 0);
  assert.equal(positions.src.y, 120, '同层节点按原 y 排序，src 排在 solo 下方');
  assert.equal(positions.a.x, 250);
  assert.equal(positions.a.y, 0);
  assert.equal(positions.b.x, 250);
  assert.equal(positions.b.y, 120);
  assert.equal(positions.sink.x, 500);
  assert.equal(positions.sink.y, 0);
  assert.ok(positions.sink.x > positions.a.x && positions.a.x > positions.src.x, '按依赖从左到右分层');
  assert.deepEqual(lib.arrangeCanvas([], [], { sizeOf }), {});
  assert.deepEqual(lib.arrangeCanvas(null, null), {});

  // 含环依赖也不能死循环，并为所有节点给出坐标
  const cyc = lib.arrangeCanvas(
    [{ id: 'x' }, { id: 'y' }, { id: 'z' }],
    [{ from: 'x', to: 'y' }, { from: 'y', to: 'x' }],
    { sizeOf, gapX: 50, gapY: 20 },
  );
  assert.deepEqual(cyc, { x: { x: 0, y: 0 }, z: { x: 0, y: 120 }, y: { x: 250, y: 0 } });
});

test('snapToBoxes 对边缘与中线做吸附并返回参考线', () => {
  const other = { x: 200, y: 120, w: 100, h: 60 };
  const nearX = lib.snapToBoxes({ x: 103, y: 50, w: 100, h: 60 }, [other], { threshold: 6 });
  assert.equal(nearX.dx, -3);
  assert.equal(nearX.dy, 0);
  assert.equal(nearX.guideV, 200);
  assert.equal(nearX.guideH, null);

  const nearY = lib.snapToBoxes({ x: 20, y: 118, w: 100, h: 60 }, [other], { threshold: 6 });
  assert.equal(nearY.dx, 0);
  assert.equal(nearY.dy, 2);
  assert.equal(nearY.guideV, null);
  assert.equal(nearY.guideH, 120);

  const far = lib.snapToBoxes({ x: 20, y: 500, w: 100, h: 60 }, [other], { threshold: 6 });
  assert.deepEqual(far, { dx: 0, dy: 0, guideV: null, guideH: null });
  assert.deepEqual(lib.snapToBoxes(null, [other]), { dx: 0, dy: 0, guideV: null, guideH: null });
  assert.deepEqual(lib.snapToBoxes({ x: 0, y: 0, w: 10, h: 10 }, null, { threshold: 2 }), { dx: 0, dy: 0, guideV: null, guideH: null });
});

test('searchNodes 按标题、提示词、文本匹配且忽略大小写', () => {
  const nodes = [
    { id: 'a', title: '海报设计', prompt: 'Ocean blue', text: '' },
    { id: 'b', title: '分镜', prompt: '', text: '主角走进雨夜' },
    { id: 'c', title: '无关节点', prompt: 'nothing', text: 'empty' },
  ];
  assert.equal(lib.searchNodes(nodes, '').length, 3);
  assert.equal(lib.searchNodes(nodes, '  ').length, 3);
  assert.deepEqual(lib.searchNodes(nodes, '海报').map((n) => n.id), ['a']);
  assert.deepEqual(lib.searchNodes(nodes, 'OCEAN').map((n) => n.id), ['a']);
  assert.deepEqual(lib.searchNodes(nodes, '雨夜').map((n) => n.id), ['b']);
  assert.deepEqual(lib.searchNodes(nodes, '不存在'), []);
  assert.deepEqual(lib.searchNodes(null, 'x'), []);
});

test('CanvasHistory 提供有上限的撤销/重做并隔离快照对象', () => {
  const history = new lib.CanvasHistory(3);
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);
  assert.equal(history.push(undefined), false);

  history.push({ n: 1 });
  history.push({ n: 2 });
  history.push({ n: 3 });
  history.push({ n: 4 });
  assert.equal(history.canUndo(), true);
  assert.equal(history.past.length, 3, '超出上限时丢弃最早的快照');

  assert.deepEqual(history.undo({ n: 5 }), { n: 4 });
  assert.deepEqual(history.undo({ n: 4 }), { n: 3 });
  assert.deepEqual(history.undo({ n: 3 }), { n: 2 });
  assert.equal(history.undo({ n: 2 }), null);
  assert.equal(history.canRedo(), true);

  assert.deepEqual(history.redo({ n: 2 }), { n: 3 });
  assert.deepEqual(history.redo({ n: 3 }), { n: 4 });
  assert.equal(history.canRedo(), true);
  history.push({ n: 9 });
  assert.equal(history.canRedo(), false, '新操作会清空重做栈');
  assert.deepEqual(history.undo({ n: 10 }), { n: 9 });
  assert.deepEqual(history.undo({ n: 9 }), { n: 3 });

  // 快照序列化后互不影响
  const snapshot = { nodes: [{ id: 'a' }], edges: [] };
  const h2 = new lib.CanvasHistory(5);
  h2.push(snapshot);
  snapshot.nodes[0].id = 'mutated';
  const restored = h2.undo({ nodes: [{ id: 'current' }], edges: [] });
  assert.equal(restored.nodes[0].id, 'a');
  restored.nodes[0].id = 'changed-again';
  assert.deepEqual(h2.redo({ nodes: [{ id: 'current' }], edges: [] }), { nodes: [{ id: 'current' }], edges: [] });
  h2.clear();
  assert.equal(h2.canUndo(), false);
  assert.equal(h2.canRedo(), false);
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
