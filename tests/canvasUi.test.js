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
  assert.ok(app.includes('MuseDeckCanvasLib'));
  assert.ok(app.includes('function openCanvasPage()'));
  assert.ok(app.includes('function collectNodeReferences') === false, '参考素材合并应放在 canvas-lib.js 纯函数模块中');

  const preload = read('src/main/preload.js');
  assert.ok(preload.includes("call('canvas:get')"));
  assert.ok(preload.includes("call('canvas:save', payload)"));
});
