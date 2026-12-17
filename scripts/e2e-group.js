'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, session } = require('electron');
const { createGroupManager } = require('../src/main/group');

const PARTITION = 'muse-e2e';
const fixtureHtml = fs.readFileSync(path.join(__dirname, 'fixtures', 'muse-page.html'), 'utf8');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-e2e-'));

// Keep Electron's Chromium state out of the real MuseDeck profile.
app.setName('MuseDeck E2E');
app.setPath('userData', dataDir);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let win = null;
let finished = false;
let watchdog = null;

async function finish(code) {
  if (finished) return;
  finished = true;
  if (watchdog) clearTimeout(watchdog);
  try {
    if (win && !win.isDestroyed()) win.destroy();
  } catch {
    // ignore teardown races
  }
  await delay(150);
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows may still hold a cache file; the temp directory is disposable.
  }
  app.exit(code);
}

async function main() {
  const ses = session.fromPartition(PARTITION);
  ses.protocol.handle('https', async () => new Response(fixtureHtml, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  }));

  win = new BrowserWindow({
    width: 1000,
    height: 800,
    show: false,
    autoHideMenuBar: true,
    title: 'MuseDeck E2E',
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.focus();

  await win.loadURL('https://muse.ai/chat');
  await win.webContents.executeJavaScript(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    true,
  );
  const initialState = await win.webContents.executeJavaScript(
    '({ url: location.href, mode: window.__musedeckE2E && window.__musedeckE2E.mode, composer: Boolean(document.querySelector("textarea[data-hatch-composer-prehydration-input=true]")) })',
    true,
  );
  assert.equal(initialState.url, 'https://muse.ai/chat');
  assert.equal(initialState.mode, 'normal');
  assert.equal(initialState.composer, true);

  const account = { id: 'e2e-account', name: 'E2E 账号' };
  const progress = [];
  const wc = win.webContents;
  const mediaDir = path.join(dataDir, 'media');
  const windows = {
    getWebContents: (id) => (id === account.id ? wc : null),
    isLive: (id) => id === account.id,
    ensureOpen: async () => {},
    beginAutomation: () => {},
    endAutomation: () => {},
    restoreAfterAutomation: () => {},
  };
  const group = createGroupManager({
    windows,
    getAccount: (id) => (id === account.id ? account : null),
    ensureOpen: async () => {},
    onProgress: (payload) => progress.push(payload),
    logger: { info() {}, warn() {}, error() {} },
    mediaDir,
  });

  const normal = await group.turn({
    id: account.id,
    prompt: 'E2E 测试消息',
    timeoutMs: 30000,
  });
  assert.equal(normal.ok, true, `正常发送失败：${JSON.stringify(normal)}`);
  assert.match(normal.text, /E2E 回复：已收到「E2E 测试消息」/);
  assert.equal(progress.some((item) => item.phase === 'sent'), true);
  const normalCounts = await win.webContents.executeJavaScript(
    '({ user: window.__musedeckE2E.userMessageCount(), assistant: window.__musedeckE2E.assistantMessageCount() })',
    true,
  );
  assert.equal(normalCounts.user, 1, '正常发送不应产生重复用户消息');
  assert.equal(normalCounts.assistant, 2, '应包含历史开场白与本次回复');

  // Scenario 2: click is delivered but the composer never clears. The app
  // must report an uncertain send and must not press Enter or fall back.
  progress.length = 0;
  await win.loadURL('https://muse.ai/chat?mode=unclear');
  await win.webContents.executeJavaScript(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    true,
  );
  assert.equal(
    await win.webContents.executeJavaScript('window.__musedeckE2E.mode', true),
    'unclear',
  );

  const uncertain = await group.turn({
    id: account.id,
    prompt: 'E2E 不确定发送',
    timeoutMs: 30000,
  });
  assert.equal(uncertain.ok, false, `未确认发送应失败：${JSON.stringify(uncertain)}`);
  assert.match(uncertain.error, /发送状态不确定/);
  const uncertainCounts = await win.webContents.executeJavaScript(
    '({ user: window.__musedeckE2E.userMessageCount(), assistant: window.__musedeckE2E.assistantMessageCount() })',
    true,
  );
  assert.equal(uncertainCounts.user, 1, '发送状态不确定时不应再次按 Enter 或回退脚本发送');
  assert.equal(uncertainCounts.assistant, 1, '未确认场景不应生成新回复');

  // Scenario 3: force CDP attach to fail, so the group manager must use the
  // script-injection fallback. It still has to send once and recognize the reply.
  await win.loadURL('https://muse.ai/chat');
  await win.webContents.executeJavaScript(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    true,
  );
  const debuggerApi = win.webContents.debugger;
  if (debuggerApi.isAttached()) debuggerApi.detach();
  const originalAttach = debuggerApi.attach;
  let fallbackAttachCalled = false;
  debuggerApi.attach = () => {
    fallbackAttachCalled = true;
    throw new Error('forced attach failure');
  };
  let fallbackTurn;
  try {
    fallbackTurn = await group.turn({
      id: account.id,
      prompt: 'E2E 注入回退消息',
      timeoutMs: 30000,
    });
  } finally {
    debuggerApi.attach = originalAttach;
  }
  assert.equal(fallbackAttachCalled, true, '应强制走 CDP attach 失败分支');
  assert.equal(fallbackTurn.ok, true, `注入回退发送失败：${JSON.stringify(fallbackTurn)}`);
  assert.match(fallbackTurn.text, /E2E 回复：已收到「E2E 注入回退消息」/);
  const fallbackCounts = await win.webContents.executeJavaScript(
    '({ user: window.__musedeckE2E.userMessageCount(), assistant: window.__musedeckE2E.assistantMessageCount() })',
    true,
  );
  assert.equal(fallbackCounts.user, 1, '注入回退发送不应产生重复用户消息');
  assert.equal(fallbackCounts.assistant, 2);

  // Scenario 4: script-injection fallback with a composer that never clears
  // must not press Enter (the fixture sends on Enter, making a retry visible).
  await win.loadURL('https://muse.ai/chat?mode=unclear');
  await win.webContents.executeJavaScript(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    true,
  );
  if (debuggerApi.isAttached()) debuggerApi.detach();
  fallbackAttachCalled = false;
  debuggerApi.attach = () => {
    fallbackAttachCalled = true;
    throw new Error('forced attach failure');
  };
  let fallbackUncertain;
  try {
    fallbackUncertain = await group.turn({
      id: account.id,
      prompt: 'E2E 注入不确定',
      timeoutMs: 30000,
    });
  } finally {
    debuggerApi.attach = originalAttach;
  }
  assert.equal(fallbackAttachCalled, true, '应强制走 CDP attach 失败分支');
  assert.equal(fallbackUncertain.ok, false);
  assert.match(fallbackUncertain.error, /发送状态不确定/);
  const injectedUnclearCount = await win.webContents.executeJavaScript(
    'window.__musedeckE2E.userMessageCount()',
    true,
  );
  assert.equal(injectedUnclearCount, 1, '注入路径确认失败后不应再按 Enter');

  // Scenario 5: a blob video in the reply must be read from the page and
  // saved to disk so the dashboard can stream it after the page is gone.
  await win.loadURL('https://muse.ai/chat?media=1');
  await win.webContents.executeJavaScript(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    true,
  );
  const mediaTurn = await group.turn({
    id: account.id,
    prompt: 'E2E 媒体消息',
    timeoutMs: 30000,
  });
  assert.equal(mediaTurn.ok, true, `媒体回合失败：${JSON.stringify(mediaTurn)}`);
  assert.equal(Array.isArray(mediaTurn.media) && mediaTurn.media.length, 1);
  assert.match(mediaTurn.media[0].src, /^musedeck-media:\/\/media\/m-e2e-account-[A-Za-z0-9-]+\.mp4$/);
  const savedName = mediaTurn.media[0].src.split('/').pop();
  const savedPath = path.join(mediaDir, savedName);
  assert.equal(fs.existsSync(savedPath), true, '视频应已转存到本地媒体目录');
  assert.ok(fs.statSync(savedPath).size > 8, '保存的视频文件不应为空');
  assert.equal(mediaTurn.media[0].poster.startsWith('data:image/'), true, '应保留视频封面');

  // Scenario 6: reference attachments are injected into Muse's hidden file
  // input, stale chips are cleared first, and the composer is clean after send.
  await win.loadURL('https://muse.ai/chat');
  await win.webContents.executeJavaScript(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    true,
  );
  const refImage = path.join(dataDir, 'ref-poster.webp');
  const refVideo = path.join(dataDir, 'ref-video.mp4');
  fs.writeFileSync(refImage, Buffer.from([82, 73, 70, 70, 1, 2, 3, 4]));
  fs.writeFileSync(refVideo, Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]));
  await win.webContents.executeJavaScript(
    `window.__musedeckE2E.addAttachment('stale-upload.png')`,
    true,
  );
  progress.length = 0;
  const attachTurn = await group.turn({
    id: account.id,
    prompt: 'E2E 参考素材消息',
    timeoutMs: 30000,
    attachments: [refImage, refVideo],
  });
  assert.equal(attachTurn.ok, true, `附件回合失败：${JSON.stringify(attachTurn)}`);
  assert.match(
    attachTurn.text,
    /E2E 回复：已收到「E2E 参考素材消息」，附件 ref-poster\.webp、ref-video\.mp4/,
  );
  assert.equal(
    progress.some((item) => item.phase === 'attached' && item.count === 2),
    true,
    '应报告已附加 2 个参考素材',
  );
  const attachState = await win.webContents.executeJavaScript(`({
    visible: window.__musedeckE2E.visibleAttachmentCount(),
    last: window.__musedeckE2E.lastAttachments(),
    user: window.__musedeckE2E.userMessageCount(),
  })`, true);
  assert.deepEqual(attachState.last, ['ref-poster.webp', 'ref-video.mp4'], '旧附件应被清理，只发送本次参考素材');
  assert.equal(attachState.visible, 0, '发送后输入框不应残留可见附件');
  assert.equal(attachState.user, 1);

  // Scenario 7: stop() clicks Muse's stop button and the waiting turn ends
  // with whatever partial reply Muse leaves in the thread.
  await win.loadURL('https://muse.ai/chat?mode=stop');
  await win.webContents.executeJavaScript(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    true,
  );
  const stopPromise = group.turn({
    id: account.id,
    prompt: 'E2E 停止测试',
    timeoutMs: 30000,
  });
  let stopClicked = null;
  for (let i = 0; i < 40; i += 1) {
    const ready = await win.webContents.executeJavaScript(
      `!document.getElementById('stop-button').hidden`,
      true,
    );
    if (ready) {
      stopClicked = await group.stop(account.id);
      break;
    }
    await delay(150);
  }
  assert.equal(stopClicked && stopClicked.ok, true, `停止按钮应被点击：${JSON.stringify(stopClicked)}`);
  const stoppedTurn = await stopPromise;
  assert.equal(stoppedTurn.ok, true, `停止后的回合应返回已有回复：${JSON.stringify(stoppedTurn)}`);
  assert.match(stoppedTurn.text, /E2E 已停止：E2E 停止测试/);
  const noStop = await group.stop(account.id);
  assert.equal(noStop.ok, false, '没有停止按钮时 stop 应返回未点击');

  console.log('GROUP_E2E_OK', JSON.stringify({
    normal: { text: normal.text, userMessages: normalCounts.user },
    uncertain: { error: uncertain.error, userMessages: uncertainCounts.user },
    fallback: { text: fallbackTurn.text, userMessages: fallbackCounts.user },
    fallbackUncertain: { error: fallbackUncertain.error, userMessages: injectedUnclearCount },
    media: { src: mediaTurn.media[0].src, bytes: fs.statSync(savedPath).size },
    attachments: { text: attachTurn.text, sent: attachState.last },
    stop: { text: stoppedTurn.text, clicked: Boolean(stopClicked && stopClicked.ok) },
  }));
}

watchdog = setTimeout(() => {
  console.error('GROUP_E2E_TIMEOUT');
  finish(2);
}, 150000);

app.whenReady()
  .then(main)
  .then(() => finish(0))
  .catch(async (err) => {
    console.error('GROUP_E2E_FAILED', err && err.stack ? err.stack : err);
    await finish(1);
  });
