'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('Toonflow 官方工作台：桌面模式完整嵌入并保留白模预演入口', () => {
  const ipc = read('src/main/ipc.js');
  assert.ok(ipc.includes("handle('toonflow:open-studio'"), '应注册 toonflow:open-studio');
  assert.ok(ipc.includes("handle('toonflow:workspace-open', () => openToonflowStudio('home'))"), '旧入口应回落到官方首页而不是自动打开项目');
  assert.ok(ipc.includes('function toonflowStudioUrl('), '应统一生成桌面模式地址');
  assert.ok(ipc.includes('&desktop=1') || ipc.includes('?desktop=1'), '嵌入地址必须带 desktop=1 才显示官方首页侧栏与白模预演');
  assert.ok(/白模预演\|TrumanMap/.test(ipc), '应通过官方侧栏定位白模预演入口');
  assert.ok(ipc.includes('section.trumanMap'), '应确认白模预演区域已显示');
  assert.ok(ipc.includes('.titleBar button.homeButton'), '项目工作区内应能先回到官方首页');

  const start = ipc.indexOf('async function openToonflowStudio(');
  const end = ipc.indexOf('windows.onExtraLoaded =', start);
  assert.ok(start > 0 && end > start, '应能找到 openToonflowStudio 函数');
  const studioSource = ipc.slice(start, end);
  assert.equal(/openProject/i.test(studioSource), false, '手动打开工作台不应自动打开任何项目');
  assert.equal(/toonflowTools|toonflowRunActions|generateNode/i.test(studioSource), false, '手动打开工作台不应触发任何生成或 MCP 工具调用');
  assert.ok(studioSource.indexOf('ctx.isSmoke') < studioSource.indexOf('toonflowEnsureRunning'), '冒烟模式下不得启动 Toonflow 宿主');
});

test('嵌入 Toonflow 时保留官方界面，仅隐藏重复的窗口按钮', () => {
  const windows = read('src/main/windows.js');
  const cssStart = windows.indexOf('const EXTRA_CSS = [');
  const cssEnd = windows.indexOf("].join('\\n');", cssStart);
  assert.ok(cssStart > 0 && cssEnd > cssStart, '应能找到 EXTRA_CSS');
  const css = windows.slice(cssStart, cssEnd);
  assert.equal(/\.home|floatingAgent|agentButton|workspaceMenu|promotionGroup/.test(css), false, '不应再隐藏官方首页、退出项目或悬浮助手');
  assert.ok(css.includes('windowControls'), '只隐藏重复的窗口按钮');
  assert.ok(css.includes('-webkit-app-region: no-drag'), '应取消嵌入页的拖拽区域');

  const preload = read('src/main/toonflow-preload.js');
  assert.ok(preload.includes('musedeck-toonflow-embedded'));
  assert.equal(preload.includes('musedeck-awaiting-project'), false, '不再使用等待项目的遮罩标记');

  const contract = read('src/main/lib/ipcContract.js');
  assert.ok(contract.includes("'toonflow:open-studio': [STRING]"));
});
