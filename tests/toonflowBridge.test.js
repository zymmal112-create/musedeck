'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createToonflowBridge,
  inferKindFromType,
  nextPosition,
  resolveNodeType,
} = require('../src/main/lib/toonflowBridge');

function fakeCall(handlers, calls = []) {
  return async (tool, args) => {
    calls.push({ tool, args });
    const handler = handlers[tool];
    if (handler === undefined) throw new Error(`unexpected tool ${tool}`);
    return typeof handler === 'function' ? handler(args, calls) : handler;
  };
}

test('节点类型解析与自动排位', () => {
  const available = [
    { type: 'remote-imageGenerationNode', label: '图片生成' },
    { type: 'remote-videoGenerationNode', label: '视频生成' },
  ];
  assert.equal(resolveNodeType('remote-imageGenerationNode', available), 'remote-imageGenerationNode');
  assert.equal(resolveNodeType('imageGenerationNode', available), 'remote-imageGenerationNode');
  assert.equal(resolveNodeType('bogus', available), '');
  assert.equal(resolveNodeType('custom-node', []), 'custom-node');
  assert.equal(inferKindFromType('remote-videoGenerationNode'), 'video');
  assert.equal(inferKindFromType('remote-audioGenerationNode'), 'audio');
  assert.equal(inferKindFromType('remote-textNode'), 'text');
  assert.deepEqual(nextPosition([]), { x: 120, y: 120 });
  assert.deepEqual(nextPosition([
    { position: { x: 100, y: 80 } },
    { position: { x: 480, y: 40 } },
  ]), { x: 860, y: 40 });
});

test('museStatus 一次汇总项目、画布、节点与媒体供应商就绪状态', async () => {
  const calls = [];
  const call = fakeCall({
    getAppState: {
      connections: [
        { id: 'host', state: { directory: null, panel: 'home' } },
        {
          id: 'view',
          state: {
            directory: 'E:\\ws\\demo',
            canvasId: '画布1.json',
            panel: 'canvas',
            projectList: [{ name: 'demo', directory: 'E:\\ws\\demo' }],
          },
        },
      ],
    },
    getCanvas: {
      canvasId: '画布1.json',
      nodeCount: 2,
      edgeCount: 1,
      canvases: [{ id: '画布1.json', name: '画布1' }],
      availableNodeTypes: [{ type: 'remote-imageGenerationNode', label: '图片生成' }],
      hasMore: false,
    },
    findCanvasNodes: {
      nodes: [{ id: 'n1', label: '剧本', type: 'remote-textNode', position: { x: 1, y: 2 } }],
      totalNodes: 1,
      hasMore: false,
    },
    getSettings: { toonflowProvider: null },
    appOperation: { result: [] },
  }, calls);
  const bridge = createToonflowBridge({ call, preferConnectionId: 'view' });
  const out = await bridge.museStatus({});
  assert.equal(out.connectionId, 'view');
  assert.equal(out.directory, 'E:\\ws\\demo');
  assert.equal(out.canvasId, '画布1.json');
  assert.equal(out.panel, 'canvas');
  assert.deepEqual(out.canvases, [{ id: '画布1.json', name: '画布1' }]);
  assert.deepEqual(out.availableNodeTypes, [{ type: 'remote-imageGenerationNode', label: '图片生成' }]);
  assert.equal(out.canvas.nodeCount, 2);
  assert.deepEqual(out.nodes, [{ id: 'n1', label: '剧本', type: 'remote-textNode', position: { x: 1, y: 2 } }]);
  assert.equal(out.media.ready, false);
  assert.match(out.media.hint, /未配置媒体供应商/);
  assert.equal(out.media.museImport.ready, true);
  assert.deepEqual(out.museMedia, { total: 0, recent: [] });
  const findCall = calls.find((entry) => entry.tool === 'findCanvasNodes');
  assert.equal(findCall.args.canvasId, '画布1.json');
  const providerCall = calls.find((entry) => entry.tool === 'appOperation');
  assert.deepEqual(providerCall.args, { name: 'listMediaProviders', parameters: {} });
});

test('addMediaNode 建图片节点、写提示词、容忍无模型时 setConfig 失败并返回就绪提示', async () => {
  const calls = [];
  const call = fakeCall({
    getCanvas: {
      canvasId: '画布1.json',
      availableNodeTypes: [
        { type: 'remote-imageGenerationNode', label: '图片生成' },
        { type: 'remote-textNode', label: '文本' },
      ],
    },
    findCanvasNodes: {
      nodes: [
        { id: 't1', position: { x: 100, y: 120 } },
        { id: 't2', position: { x: 480, y: 60 } },
      ],
    },
    addNode: (args) => ({ node: { id: 'img-1', type: args.type, label: args.label, position: args.position } }),
    nodeTools: (args) => {
      if (args.name === 'node:setPrompt') return { prompt: args.args.prompt };
      if (args.name === 'node:getConfig') {
        return { config: { providerId: '', modelId: '', ratio: '16:9', size: '' }, models: [] };
      }
      if (args.name === 'node:setConfig') throw new Error('请选择 getConfig 返回的有效图片模型');
      throw new Error(`unexpected node tool ${args.name}`);
    },
    getSettings: { toonflowProvider: null },
    appOperation: { result: [] },
  }, calls);
  const bridge = createToonflowBridge({ call });
  const out = await bridge.addMediaNode({
    kind: 'image',
    label: '角色_林宁三视图',
    prompt: '16:9 纯色背景角色三视图，左侧大头特写，右侧正面/侧面/背面全身，深正红针织围巾 #B8232E',
    config: { providerId: 'p', modelId: 'm' },
  });
  assert.equal(out.node.id, 'img-1');
  assert.equal(out.node.type, 'remote-imageGenerationNode');
  assert.deepEqual(out.node.position, { x: 860, y: 60 });
  const addCall = calls.find((entry) => entry.tool === 'addNode');
  assert.equal(addCall.args.type, 'remote-imageGenerationNode');
  assert.equal(addCall.args.label, '角色_林宁三视图');
  const promptCall = calls.find((entry) => entry.tool === 'nodeTools' && entry.args.name === 'node:setPrompt');
  assert.ok(promptCall.args.args.prompt.includes('#B8232E'));
  assert.equal(out.prompt.set, true);
  assert.equal(out.config.updated, false);
  assert.match(out.config.error, /有效图片模型/);
  assert.equal(out.media.ready, false);
  assert.match(out.media.hint, /设置 → 媒体模型/);
});

test('addMediaNode 在 findCanvasNodes 不返回位置时用 getCanvasNodes 排位', async () => {
  const calls = [];
  const call = fakeCall({
    getCanvas: { availableNodeTypes: [{ type: 'remote-textNode', label: '文本' }] },
    findCanvasNodes: { nodes: [{ id: 'a1', type: 'remote-textNode' }, { id: 'a2', type: 'remote-textNode' }] },
    getCanvasNodes: {
      nodes: [
        { id: 'a1', position: { x: 120, y: 120 } },
        { id: 'a2', position: { x: 500, y: 120 } },
      ],
    },
    addNode: (args) => ({ node: { id: 'a3', type: args.type, label: args.label, position: args.position } }),
  }, calls);
  const bridge = createToonflowBridge({ call });
  const out = await bridge.addMediaNode({ kind: 'text', label: '剧本二', prompt: '场02' });
  assert.deepEqual(out.node.position, { x: 880, y: 120 });
  const posCall = calls.find((entry) => entry.tool === 'getCanvasNodes');
  assert.deepEqual(posCall.args.nodeIds, ['a1', 'a2']);
  assert.deepEqual(posCall.args.fields, ['position']);
  const addCall = calls.find((entry) => entry.tool === 'addNode');
  assert.deepEqual(addCall.args.position, { x: 880, y: 120 });
});

test('addMediaNode 文本节点写入正文并拒绝未知类型', async () => {
  const calls = [];
  const call = fakeCall({
    getCanvas: { availableNodeTypes: [{ type: 'remote-textNode', label: '文本' }] },
    findCanvasNodes: { nodes: [] },
    addNode: (args) => ({ node: { id: 'txt-1', type: args.type, label: args.label, position: args.position } }),
    nodeTools: (args) => {
      assert.equal(args.name, 'node:setText');
      return { ok: true };
    },
  }, calls);
  const bridge = createToonflowBridge({ call });
  const out = await bridge.addMediaNode({ kind: 'text', label: '剧本', prompt: '场01 雨夜街头……' });
  assert.equal(out.node.id, 'txt-1');
  assert.equal(out.prompt.set, true);
  const textCall = calls.find((entry) => entry.tool === 'nodeTools');
  assert.equal(textCall.args.name, 'node:setText');
  assert.equal(textCall.args.args.text, '场01 雨夜街头……');
  assert.equal(calls.some((entry) => entry.tool === 'nodeTools' && entry.args.name === 'node:setPrompt'), false);

  await assert.rejects(
    () => bridge.addMediaNode({ type: 'bogus-node' }),
    /未知节点类型：bogus-node；可用类型：remote-textNode/,
  );
});

test('generateNode 未批准只返回计划且不提交生成', async () => {
  const calls = [];
  const call = fakeCall({
    getCanvasNodes: { nodes: [{ id: 'v1', label: '场01片段01_视频', type: 'remote-videoGenerationNode', data: { prompt: '旧提示词' } }] },
    nodeTools: (args) => {
      if (args.name === 'node:getConfig') {
        return {
          config: { providerId: 'p', modelId: 'm', ratio: '9:16', duration: 5, generateAudio: true },
          models: [{ modelId: 'm' }],
          ratios: ['16:9', '9:16'],
          matchingModes: ['r2v'],
        };
      }
      if (args.name === 'node:setPrompt') return { prompt: args.args.prompt };
      throw new Error(`unexpected node tool ${args.name}`);
    },
  }, calls);
  const bridge = createToonflowBridge({ call });
  const out = await bridge.generateNode({ nodeId: 'v1', prompt: '{{ref 1}} 林宁：固定角色外观……' });
  assert.equal(out.status, 'needs-approval');
  assert.equal(out.approved, false);
  assert.equal(out.plan.kind, 'video');
  assert.equal(out.plan.generateTool, 'node:generateVideo');
  assert.equal(out.plan.prompt, '{{ref 1}} 林宁：固定角色外观……');
  assert.equal(out.plan.modelReady, true);
  assert.deepEqual(out.plan.ratios, ['16:9', '9:16']);
  assert.equal(calls.some((entry) => entry.args && entry.args.name === 'node:generateVideo'), false);
});

test('generateNode 批准后提交并轮询到成功、失败与超时', async () => {
  function makeCall(statuses, extra = {}) {
    const calls = [];
    let index = 0;
    const call = fakeCall({
      getCanvasNodes: (args) => {
        if (args.fields && args.fields.includes('data')) {
          return { nodes: [{ id: 'v1', data: { prompt: '节点里的提示词' } }] };
        }
        return { nodes: [{ id: 'v1', label: '场01片段01_视频', type: 'remote-videoGenerationNode' }] };
      },
      nodeTools: (args) => {
        if (args.name === 'node:getConfig') {
          return {
            config: { providerId: 'p', modelId: 'm', ratio: '9:16', duration: 5 },
            models: [{ modelId: 'm' }],
            ratios: ['9:16'],
          };
        }
        if (args.name === 'node:setPrompt') return { prompt: args.args.prompt };
        if (args.name === 'node:setConfig') return { ok: true };
        if (args.name === 'node:generateVideo') return { status: 'generating' };
        if (args.name === 'node:getGenerationStatus') {
          const next = statuses[Math.min(index, statuses.length - 1)];
          index += 1;
          return next;
        }
        throw new Error(`unexpected node tool ${args.name}`);
      },
      ...extra,
    }, calls);
    return { call, calls };
  }
  const clock = () => {
    const state = { t: 1000 };
    return { now: () => state.t, sleep: async (ms) => { state.t += ms; } };
  };

  // 成功：running → succeeded
  const ok = makeCall([
    { status: 'running', outputs: {} },
    { status: 'succeeded', outputs: { video: { dataType: 'VIDEO', value: { url: 'assets/ep01.mp4', mimeType: 'video/mp4' } } } },
  ]);
  const time1 = clock();
  const bridge1 = createToonflowBridge({ call: ok.call, sleep: time1.sleep, now: time1.now });
  const done = await bridge1.generateNode({ nodeId: 'v1', approved: true, pollMs: 1000, timeoutSec: 30 });
  assert.equal(done.status, 'succeeded');
  assert.equal(done.outputs.video.value.url, 'assets/ep01.mp4');
  assert.ok(done.polls >= 2);
  assert.equal(done.plan.prompt, '节点里的提示词');
  assert.ok(ok.calls.some((entry) => entry.args && entry.args.name === 'node:generateVideo'));

  // 失败
  const fail = makeCall([{ status: 'failed', error: '余额不足', outputs: {} }]);
  const time2 = clock();
  const bridge2 = createToonflowBridge({ call: fail.call, sleep: time2.sleep, now: time2.now });
  const failed = await bridge2.generateNode({ nodeId: 'v1', approved: true, pollMs: 1000, timeoutSec: 30 });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, '余额不足');

  // 超时
  const slow = makeCall([{ status: 'running', outputs: {} }]);
  const time3 = clock();
  const bridge3 = createToonflowBridge({ call: slow.call, sleep: time3.sleep, now: time3.now });
  const timedOut = await bridge3.generateNode({ nodeId: 'v1', approved: true, pollMs: 500, timeoutSec: 2 });
  assert.equal(timedOut.timedOut, true);
  assert.equal(timedOut.status, 'running');
  assert.match(timedOut.message, /不要重复提交/);
});

test('generateNode 拒绝非生成节点与失败的 setConfig', async () => {
  const call = fakeCall({
    getCanvasNodes: { nodes: [{ id: 't1', label: '剧本', type: 'remote-textNode' }] },
  });
  const bridge = createToonflowBridge({ call });
  await assert.rejects(() => bridge.generateNode({ nodeId: 't1' }), /不是可生成的图片\/视频\/音频节点/);

  const call2 = fakeCall({
    getCanvasNodes: { nodes: [{ id: 'i1', label: '图', type: 'remote-imageGenerationNode' }] },
    nodeTools: (args) => {
      if (args.name === 'node:getConfig') {
        return { config: { providerId: '', modelId: '', ratio: '16:9' }, models: [] };
      }
      if (args.name === 'node:setConfig') throw new Error('请选择 getConfig 返回的有效图片模型');
      throw new Error(`unexpected node tool ${args.name}`);
    },
  });
  const bridge2 = createToonflowBridge({ call: call2 });
  await assert.rejects(
    () => bridge2.generateNode({ nodeId: 'i1', approved: true, config: { providerId: 'p', modelId: 'bad' } }),
    /setConfig 失败：请选择 getConfig 返回的有效图片模型/,
  );
});

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function makeMediaDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-media-'));
  files.forEach((file, index) => {
    const filePath = path.join(dir, file.name);
    fs.writeFileSync(filePath, file.content);
    const time = new Date(Date.now() - (files.length - index) * 60000);
    fs.utimesSync(filePath, time, time);
  });
  return dir;
}

function importHandlers(calls, extra = {}) {
  return {
    getCanvas: {
      availableNodeTypes: [
        { type: 'remote-imageNode', label: '图片素材' },
        { type: 'remote-videoNode', label: '视频素材' },
        { type: 'remote-audioNode', label: '音频素材' },
        { type: 'remote-videoGenerationNode', label: '视频生成' },
      ],
    },
    findCanvasNodes: { nodes: [{ id: 'n1', position: { x: 100, y: 120 } }] },
    workspaceFiles: (args) => ({ success: true, action: args.action, path: args.path }),
    addNode: (args) => ({ node: { id: 'asset-1', type: args.type, label: args.label, position: args.position } }),
    nodeTools: (args) => ({ dataType: 'MEDIA', value: { url: args.args.path, mimeType: args.args.mimeType } }),
    connectNodes: (args) => ({ connected: args.connections.length }),
    ...extra,
  };
}

test('importMuseMedia 把本轮 Muse 图片写入工作区、创建素材节点并自动连线', async () => {
  const mediaDir = makeMediaDir([
    { name: 'm-aa-first.webp', content: Buffer.from('first-frame-webp') },
    { name: 'm-aa-second.webp', content: Buffer.from('second-frame-webp') },
  ]);
  try {
    const calls = [];
    const call = fakeCall(importHandlers(calls), calls);
    const bridge = createToonflowBridge({
      call,
      mediaDir,
      turnMedia: [{ src: 'musedeck-media://media/m-aa-first.webp', kind: 'image' }],
    });
    const out = await bridge.importMuseMedia({ label: '首帧_水洼', connectTo: 'v1' });
    assert.equal(out.kind, 'image');
    assert.equal(out.node.id, 'asset-1');
    assert.equal(out.node.type, 'remote-imageNode');
    assert.equal(out.node.label, '首帧_水洼');
    assert.deepEqual(out.node.position, { x: 480, y: 120 });
    assert.equal(out.media.file, 'm-aa-first.webp');
    assert.equal(out.media.mimeType, 'image/webp');
    assert.equal(out.media.workspacePath, 'assets/muse/m-aa-first.webp');
    assert.equal(out.media.bytes, Buffer.byteLength('first-frame-webp'));
    assert.equal(out.output.value.url, 'assets/muse/m-aa-first.webp');

    const mkdirCall = calls.find((entry) => entry.tool === 'workspaceFiles' && entry.args.action === 'mkdir');
    assert.equal(mkdirCall.args.path, 'assets/muse');
    assert.equal(mkdirCall.args.recursive, true);
    const writeCall = calls.find((entry) => entry.tool === 'workspaceFiles' && entry.args.action === 'writeBinary');
    assert.equal(writeCall.args.path, 'assets/muse/m-aa-first.webp');
    assert.equal(writeCall.args.exclusive, false);
    assert.equal(Buffer.from(writeCall.args.base64, 'base64').toString(), 'first-frame-webp');
    const addCall = calls.find((entry) => entry.tool === 'addNode');
    assert.equal(addCall.args.type, 'remote-imageNode');
    const setCall = calls.find((entry) => entry.tool === 'nodeTools');
    assert.equal(setCall.args.name, 'node:setImage');
    assert.deepEqual(setCall.args.args, { path: 'assets/muse/m-aa-first.webp', mimeType: 'image/webp' });
    const connectCall = calls.find((entry) => entry.tool === 'connectNodes');
    assert.deepEqual(connectCall.args.connections, [
      { source: 'asset-1', sourceHandle: 'image', target: 'v1', targetHandle: 'in' },
    ]);
    assert.equal(out.connected.connected, 1);
  } finally {
    fs.rmSync(mediaDir, { recursive: true, force: true });
  }
});

test('importMuseMedia 按 kind/mediaIndex 选择媒体、支持自定义路径并拒绝类型不符或缺失', async () => {
  const mediaDir = makeMediaDir([
    { name: 'm-aa-clip.mp4', content: Buffer.from('fake-mp4') },
    { name: 'm-aa-still.webp', content: Buffer.from('fake-webp') },
  ]);
  try {
    const calls = [];
    const call = fakeCall(importHandlers(calls), calls);
    const bridge = createToonflowBridge({ call, mediaDir });

    const video = await bridge.importMuseMedia({ kind: 'video', label: '片段01' });
    assert.equal(video.kind, 'video');
    assert.equal(video.node.type, 'remote-videoNode');
    assert.equal(video.media.file, 'm-aa-clip.mp4');
    assert.equal(video.media.mimeType, 'video/mp4');
    assert.equal(video.media.workspacePath, 'assets/muse/m-aa-clip.mp4');
    const videoSet = calls.find((entry) => entry.tool === 'nodeTools' && entry.args.name === 'node:setVideo');
    assert.deepEqual(videoSet.args.args, { path: 'assets/muse/m-aa-clip.mp4', mimeType: 'video/mp4' });

    // mediaIndex 0 = 最新（webp 图片），自定义目录与名称自动补扩展名
    const image = await bridge.importMuseMedia({ mediaIndex: 0, path: 'assets/muse/ep01/', name: '首帧' });
    assert.equal(image.kind, 'image');
    assert.equal(image.node.type, 'remote-imageNode');
    assert.equal(image.media.file, 'm-aa-still.webp');
    assert.equal(image.media.workspacePath, 'assets/muse/ep01/首帧.webp');
    const nestedMkdir = calls.filter((entry) => entry.tool === 'workspaceFiles' && entry.args.action === 'mkdir')
      .some((entry) => entry.args.path === 'assets/muse/ep01');
    assert.equal(nestedMkdir, true);

    await assert.rejects(
      () => bridge.importMuseMedia({ src: 'musedeck-media://media/m-aa-clip.mp4', kind: 'image' }),
      /实际是 video/,
    );
    await assert.rejects(
      () => bridge.importMuseMedia({ src: 'musedeck-media://media/missing.webp' }),
      /找不到 Muse 媒体/,
    );
    await assert.rejects(
      () => bridge.importMuseMedia({ mediaIndex: 9 }),
      /mediaIndex 超出范围/,
    );
  } finally {
    fs.rmSync(mediaDir, { recursive: true, force: true });
  }

  const emptyDir = makeMediaDir([]);
  try {
    const bridge = createToonflowBridge({ call: fakeCall(importHandlers([])), mediaDir: emptyDir });
    await assert.rejects(() => bridge.importMuseMedia({}), /还没有图片\/视频\/音频/);
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('只有视频封面 webp 时 importMuseMedia 不会把封面当视频导入', async () => {
  const mediaDir = makeMediaDir([{ name: 'm-aa-cover.webp', content: Buffer.from('cover-only') }]);
  try {
    const calls = [];
    const bridge = createToonflowBridge({ call: fakeCall(importHandlers(calls), calls), mediaDir });
    await assert.rejects(() => bridge.importMuseMedia({ kind: 'video' }), /还没有 video 类型/);
    assert.equal(calls.some((entry) => entry.tool === 'addNode'), false);
  } finally {
    fs.rmSync(mediaDir, { recursive: true, force: true });
  }
});
