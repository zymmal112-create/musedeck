'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('Muse-only 默认链路：启动不自动拉起 Toonflow，聊天不驱动 Toonflow 工具，官方工作台只能手动打开', () => {
  const main = read('src/main/index.js');
  assert.equal(/ipcApi\.toonflowAutoStart\s*\(/.test(main), false, '启动时不应调用 toonflowAutoStart');
  assert.ok(main.includes("getElementById('nav-muse').click()"), '冒烟测试应点击 Muse 创作页');
  assert.ok(main.includes('result.museUi'), '冒烟测试应记录 Muse 创作页检查结果');
  assert.ok(main.includes('result.canvasUi'), '冒烟测试应记录无限画布检查结果');
  assert.ok(main.includes("getElementById('nav-canvas').click()"), '冒烟测试应点击无限画布页');
  assert.ok(main.includes("getElementById('nav-toonflow').click()"), '冒烟测试应验证 Toonflow 工作台入口仅返回冒烟占位、不拉起宿主');
  assert.ok(main.includes('result.toonflowStudio'), '冒烟测试应记录 Toonflow 工作台入口检查结果');

  const app = read('src/renderer/app.js');
  assert.equal(app.includes('toonflowDrive'), false, '聊天不应再默认启用 toonflowDrive');
  assert.equal(app.includes('api.toonflowTools'), false, '聊天不应再自动执行 Toonflow 工具');
  assert.equal(app.includes('MuseDeckToonflowUI'), false, '渲染层不应恢复旧的自动进入项目界面');
  assert.ok(app.includes('toonflowOpenStudio'), '渲染层应通过 toonflow:open-studio 手动打开官方工作台');
  assert.ok(app.includes("openToonflowStudio('trumanMap')"), '画布与工作台入口应可直接跳到白模预演 TrumanMap');
  assert.ok(app.includes('nav-toonflow'), '左侧导航应保留 Toonflow 官方工作台入口');
  assert.ok(app.includes('museGenerate'), '渲染层应调用 muse:generate');
  assert.ok(app.includes('pickMuseReferences'), '渲染层应支持选择参考素材');
  assert.ok(app.includes('museStop'), '渲染层应支持停止生成');
});

test('Muse 创作页保留提示词、参考素材与结果区域；Toonflow 官方工作台与白模预演仅提供手动入口', () => {
  const html = read('src/renderer/index.html');
  assert.ok(html.includes('id="nav-muse"'));
  assert.ok(html.includes('id="pane-muse"'));
  assert.ok(html.includes('id="muse-prompt"'));
  assert.ok(html.includes('id="muse-account"'));
  assert.ok(html.includes('id="btn-muse-pick"'));
  assert.ok(html.includes('id="btn-muse-send"'));
  assert.ok(html.includes('id="btn-muse-stop"'));
  assert.ok(html.includes('id="muse-result-body"'));
  assert.ok(html.includes('id="nav-toonflow"'), '应提供 Toonflow 官方工作台导航入口');
  assert.ok(html.includes('id="pane-toonflow"'), '应提供 Toonflow 工作台占位页');
  assert.ok(html.includes('id="btn-toonflow-open"'));
  assert.ok(html.includes('id="btn-toonflow-truman"'), '占位页应提供白模预演直达入口');
  assert.ok(html.includes('id="btn-canvas-truman"'), '画布工具栏应提供白模预演直达入口');
  assert.ok(html.includes('id="btn-canvas-empty-truman"'), '画布空状态应提供白模预演直达入口');
  assert.equal(html.includes('toonflow-ui.js'), false, '不再加载旧的自动进入项目脚本');

  const preload = read('src/main/preload.js');
  assert.ok(preload.includes("call('muse:pick-references')"));
  assert.ok(preload.includes("call('muse:generate', payload)"));
  assert.ok(preload.includes("call('muse:stop', id)"));
  assert.ok(preload.includes("call('toonflow:open-studio', section || '')"), '预加载层应暴露 toonflow:open-studio');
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
