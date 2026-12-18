'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('Muse-only 默认链路：启动不再自动拉起 Toonflow，聊天不再驱动 Toonflow 工具', () => {
  const main = read('src/main/index.js');
  assert.equal(/ipcApi\.toonflowAutoStart\s*\(/.test(main), false, '启动时不应调用 toonflowAutoStart');
  assert.ok(main.includes("getElementById('nav-muse').click()"), '冒烟测试应点击 Muse 创作页');
  assert.ok(main.includes('result.museUi'), '冒烟测试应记录 Muse 创作页检查结果');
  assert.ok(main.includes('result.canvasUi'), '冒烟测试应记录无限画布检查结果');
  assert.ok(main.includes("getElementById('nav-canvas').click()"), '冒烟测试应点击无限画布页');
  assert.equal(main.includes("getElementById('nav-toonflow').click()"), false);

  const app = read('src/renderer/app.js');
  assert.equal(app.includes('toonflowDrive'), false, '聊天不应再默认启用 toonflowDrive');
  assert.equal(app.includes('api.toonflowTools'), false, '聊天不应再自动执行 Toonflow 工具');
  assert.equal(app.includes('MuseDeckToonflowUI'), false);
  assert.equal(app.includes('nav-toonflow'), false);
  assert.ok(app.includes('museGenerate'), '渲染层应调用 muse:generate');
  assert.ok(app.includes('pickMuseReferences'), '渲染层应支持选择参考素材');
  assert.ok(app.includes('museStop'), '渲染层应支持停止生成');
});

test('Muse 创作页替换 Toonflow 入口并保留提示词、参考素材与结果区域', () => {
  const html = read('src/renderer/index.html');
  assert.ok(html.includes('id="nav-muse"'));
  assert.ok(html.includes('id="pane-muse"'));
  assert.ok(html.includes('id="muse-prompt"'));
  assert.ok(html.includes('id="muse-account"'));
  assert.ok(html.includes('id="btn-muse-pick"'));
  assert.ok(html.includes('id="btn-muse-send"'));
  assert.ok(html.includes('id="btn-muse-stop"'));
  assert.ok(html.includes('id="muse-result-body"'));
  assert.equal(html.includes('nav-toonflow'), false);
  assert.equal(html.includes('pane-toonflow'), false);
  assert.equal(html.includes('toonflow-ui.js'), false);

  const preload = read('src/main/preload.js');
  assert.ok(preload.includes("call('muse:pick-references')"));
  assert.ok(preload.includes("call('muse:generate', payload)"));
  assert.ok(preload.includes("call('muse:stop', id)"));
});

test('无限画布只调用已登录的 Muse 生成通道，不依赖 Toonflow', () => {
  const app = read('src/renderer/app.js');
  const start = app.indexOf('async function runCanvasNode(');
  const end = app.indexOf('/* ---------------- events ---------------- */', start);
  assert.ok(start > 0 && end > start, '应能找到 runCanvasNode 函数');
  const runCanvasSource = app.slice(start, end);
  assert.ok(runCanvasSource.includes('api.museGenerate('), '画布节点必须走 muse:generate');
  assert.ok(runCanvasSource.includes('api.museStop('), '画布节点应支持停止生成');
  assert.equal(/toonflow/i.test(runCanvasSource), false, '画布节点生成不应调用 Toonflow');
  assert.equal(app.includes('toonflowTools'), false);

  const preload = read('src/main/preload.js');
  assert.ok(preload.includes("call('canvas:get')"));
  assert.ok(preload.includes("call('canvas:save', payload)"));
  assert.ok(preload.includes("call('canvas:import-media', paths)"));
  const ipc = read('src/main/ipc.js');
  assert.ok(ipc.includes("handle('canvas:get'"));
  assert.ok(ipc.includes("handle('canvas:save'"));
  assert.ok(ipc.includes("handle('canvas:import-media'"), '素材节点只允许把本地文件导入受控媒体目录');
  assert.ok(ipc.includes('resolveMuseReferencePath'), '画布媒体 URL 必须在主进程解析为本地文件后再校验');
  assert.equal(ipc.includes("handle('canvas:generate'"), false, '画布不能绕过 muse:generate 另开生成通道');
  assert.equal(ipc.includes('toonflow:generate'), false, '画布不应接入 Toonflow 生成通道');
});
