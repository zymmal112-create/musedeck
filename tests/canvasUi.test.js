'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('无限画布页面包含导航、工具栏、视口与本地媒体 CSP', () => {
  const html = read('src/renderer/index.html');
  assert.ok(html.includes('id="nav-canvas"'));
  assert.ok(html.includes('id="pane-canvas"'));
  assert.ok(html.includes('id="canvas-viewport"'));
  assert.ok(html.includes('id="canvas-nodes"'));
  assert.ok(html.includes('id="canvas-edges"'));
  assert.ok(html.includes('id="btn-canvas-add"'));
  assert.ok(html.includes('id="btn-canvas-fit"'));
  assert.ok(html.includes('id="canvas-empty"'));
  for (const id of [
    'canvas-add-menu', 'btn-canvas-arrange', 'btn-canvas-undo', 'btn-canvas-redo',
    'btn-canvas-search', 'canvas-search', 'canvas-search-input', 'canvas-minimap',
    'canvas-selection-bar', 'canvas-context-menu', 'canvas-guides', 'canvas-controls',
    'btn-canvas-zoom-in', 'btn-canvas-zoom-out', 'btn-canvas-snap',
    'btn-canvas-toggle-edges', 'btn-canvas-toggle-minimap', 'btn-canvas-empty-add',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `无限画布应包含 #${id}`);
  }
  for (const kind of ['image', 'video', 'text', 'asset']) {
    assert.ok(html.includes(`data-add-kind="${kind}"`), `新建菜单应包含 ${kind} 类型`);
    assert.ok(html.includes(`data-empty-kind="${kind}"`), `空画布快捷入口应包含 ${kind} 类型`);
  }

  const csp = html.match(/Content-Security-Policy" content="([^"]+)"/);
  assert.ok(csp, '应保留 CSP meta');
  assert.match(csp[1], /img-src[^;]*musedeck-media:/, '画布内本地图片需要允许 musedeck-media: 协议');
  assert.match(csp[1], /media-src[^;]*musedeck-media:/, '画布内本地视频需要允许 musedeck-media: 协议');

  const libIndex = html.indexOf('src="canvas-lib.js"');
  const appIndex = html.indexOf('src="app.js"');
  assert.ok(libIndex > 0 && appIndex > libIndex, 'canvas-lib.js 需要在 app.js 之前加载');
});

test('无限画布渲染层只走 Muse 生成通道，并复用现有账号列表', () => {
  const app = read('src/renderer/app.js');
  assert.ok(app.includes("$('#nav-canvas')?.addEventListener('click', openCanvasPage)"));
  assert.ok(app.includes('api.getCanvas()'));
  assert.ok(app.includes('api.saveCanvas('));
  assert.ok(app.includes('api.museGenerate({ id: account.id, prompt, references: tokens })'));
  assert.ok(app.includes('api.museStop(run.accountId)'));
  assert.ok(app.includes('pickMuseReferences()'));
  assert.ok(app.includes('api.importCanvasMedia('), '素材节点应通过受控 IPC 导入本地素材');
  assert.ok(app.includes('MuseDeckCanvasLib'));
  assert.ok(app.includes('function openCanvasPage()'));
  assert.ok(app.includes('function handleCanvasShortcut(event)'));
  assert.ok(app.includes('canvasLib.composeMusePrompt(node, info)'), '最终提示词应由纯函数合并文本节点和输出偏好');
  assert.ok(app.includes('new canvasLib.CanvasHistory('), '画布应支持撤销/重做');
  assert.ok(app.includes('canvasLib.arrangeCanvas('), '画布应支持按依赖自动排版');
  assert.ok(app.includes('canvasLib.searchNodes('), '画布应支持节点搜索');
  assert.ok(app.includes('canvasLib.snapToBoxes('), '拖动节点应支持对齐吸附');
  assert.ok(app.includes('api.pickMuseReferences()'));
  assert.equal(app.includes('function collectNodeReferences'), false, '参考素材合并应放在 canvas-lib.js 纯函数模块中');
  assert.equal(/toonflow/i.test(app.slice(app.indexOf('async function runCanvasNode('), app.indexOf('/* ---------------- events ---------------- */'))), false);

  const lib = read('src/renderer/canvas-lib.js');
  for (const name of ['composeMusePrompt', 'arrangeCanvas', 'snapToBoxes', 'searchNodes', 'CanvasHistory', 'MAX_NODE_MEDIA']) {
    assert.ok(lib.includes(name), `canvas-lib.js 应提供 ${name}`);
  }

  const preload = read('src/main/preload.js');
  assert.ok(preload.includes("call('canvas:get')"));
  assert.ok(preload.includes("call('canvas:save', payload)"));
  assert.ok(preload.includes("call('canvas:import-media', paths)"));

  const contracts = read('src/main/lib/ipcContract.js');
  assert.ok(contracts.includes("'canvas:import-media': [STRING_ARRAY]"));
  const ipc = read('src/main/ipc.js');
  assert.ok(ipc.includes("handle('canvas:import-media'"));
  assert.ok(ipc.includes('mediaUrlFor('), '导入的素材应返回 musedeck-media:// 本地地址');
});
