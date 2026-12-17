'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {
  createGroupManager,
  buildAttachStateScript,
  buildStopScript,
  attachFilesViaCdp,
  describeAttachFailure,
  planTyping,
  buildFocusComposerScript,
  buildComposerValueScript,
  buildSendButtonRectScript,
  buildInjectionScript,
  buildCollectScript,
  buildComposerProbeScript,
  buildRevealVideoScript,
  mimeAcceptedForKind,
  persistMediaItems,
  isMusePageUrl,
  waitForSendConfirmed,
} = require('../src/main/group');

test('打字计划分片拼回原文且延迟有上界', () => {
  for (const text of ['短问题', '字'.repeat(500), 'long prompt '.repeat(200)]) {
    const chunks = planTyping(text);
    assert.ok(chunks.length >= 1);
    assert.equal(chunks.map((chunk) => chunk.text).join(''), text);
    assert.ok(chunks.every((chunk) => chunk.delayMs >= 0 && chunk.delayMs <= 45));
    assert.ok(chunks.every((chunk) => chunk.text.length > 0));
  }
  assert.deepEqual(planTyping(''), []);
});

test('CDP 输入相关脚本可解析且包含选择器', () => {
  for (const script of [buildFocusComposerScript(), buildComposerValueScript(), buildSendButtonRectScript(), buildInjectionScript('你好')]) {
    assert.doesNotThrow(() => new vm.Script(script));
  }
  assert.ok(buildSendButtonRectScript().includes('发送'));
});

test('收集脚本可解析、读取 muse sr-only 消息标签且不把 aria-busy 当停止', () => {
  const script = buildCollectScript();
  assert.doesNotThrow(() => new vm.Script(script));
  assert.ok(script.includes('sr-only'));
  assert.ok(script.includes('助手消息'));
  assert.ok(script.includes('afterUser'));
  assert.ok(!script.includes('aria-busy'));
});

test('注入脚本只派发一次发送手势，点击后不再自动追加 Enter', () => {
  const script = buildInjectionScript('你好');
  assert.doesNotThrow(() => new vm.Script(script));
  assert.ok(script.includes('if (!clicked) pressEnter();'));
  assert.equal((script.match(/pressEnter\(\);/g) || []).length, 1);
});

test('输入框探测脚本包含 muse hatch 输入框选择器', () => {
  const script = buildComposerProbeScript();
  assert.doesNotThrow(() => new vm.Script(script));
  assert.ok(script.includes('data-hatch-composer-prehydration-input'));
});

function collectFallback(labels) {
  const labelNodes = labels.map((text) => ({ textContent: text }));
  const document = {
    title: 'Muse',
    querySelectorAll(selector) {
      if (String(selector).includes('sr-only')) return labelNodes;
      return [];
    },
    querySelector() {
      return null;
    },
  };
  return vm.runInNewContext(buildCollectScript(), {
    document,
    location: { href: 'https://muse.ai/chat' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
  });
}

test('回退读取 sr-only 标签时仍要求助手消息位于最新用户消息之后', () => {
  const staleGreeting = collectFallback(['助手消息：旧开场白', 'You:']);
  assert.equal(staleGreeting.count, 1);
  assert.equal(staleGreeting.last, '旧开场白');
  assert.equal(staleGreeting.afterUser, false);

  const newReply = collectFallback(['You:', '助手消息：新回复']);
  assert.equal(newReply.last, '新回复');
  assert.equal(newReply.afterUser, true);
  // No media nodes in the fake DOM: extraction must stay empty, not throw.
  assert.equal(newReply.media.length, 0);
});

test('中文“你：”标签不会把新任务当成回复，短视频气泡按视频采集', () => {
  const poster = {
    currentSrc: 'blob:https://muse.ai/poster-1',
    src: '',
    naturalWidth: 720,
    naturalHeight: 1280,
    getBoundingClientRect: () => ({ width: 158, height: 280 }),
  };
  const oldReply = {
    className: '',
    innerText: '结论：这条与上一条复检结论相同，已处理完毕，不重复生成或记录。',
    querySelectorAll() { return []; },
  };
  const userPrompt = {
    className: '',
    innerText: '你： 【一次性技能安装】你是「aa」……共享简报……下一棒：@写死的下一棒',
    querySelectorAll(selector) {
      return String(selector).includes('sr-only') ? [{ textContent: '你：' }] : [];
    },
  };
  const shortCaption = {
    className: '',
    innerText: '成片：本次新生成，见下方视频。',
    querySelectorAll() { return []; },
  };
  // Muse renders the artifact as its own text-less bubble holding only the
  // poster <img>; the old collector skipped it and ff reported "成片待补".
  const posterBubble = {
    className: '',
    innerText: '',
    querySelectorAll(selector) {
      const sel = String(selector);
      if (sel === 'video') return [];
      if (sel === 'img') return [poster];
      return [];
    },
  };
  const durationBubble = {
    className: '',
    innerText: '视频时长：0:10 0:10',
    querySelectorAll(selector) {
      const sel = String(selector);
      if (sel === 'video') return [];
      if (sel === 'img') return [];
      if (sel.startsWith('a[')) return [];
      return [];
    },
  };
  const finalReport = {
    className: '',
    innerText: '分段说明：完整10秒 自检：720×1280 下一棒：@ff 类型：E图文故事',
    querySelectorAll() { return []; },
  };
  const document = {
    title: 'Muse',
    querySelectorAll() { return []; },
    querySelector(selector) {
      return String(selector).includes('role="log"')
        ? { children: [oldReply, userPrompt, shortCaption, posterBubble, durationBubble, finalReport] }
        : null;
    },
    createElement() {
      return {
        width: 0, height: 0,
        getContext: () => ({ drawImage() {} }),
        toDataURL: () => 'data:image/jpeg;base64,POSTER',
      };
    },
  };
  const result = vm.runInNewContext(buildCollectScript(), {
    document,
    location: { href: 'https://muse.ai/chat' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
  });
  assert.equal(result.afterUser, true);
  assert.match(result.last, /成片：本次新生成/);
  assert.match(result.last, /分段说明/);
  assert.doesNotMatch(result.last, /一次性技能安装/);
  assert.ok(!result.last.includes('这条与上一条复检结论相同'), '旧回复不应混入本棒文本');
  assert.equal(result.media.length, 1);
  assert.equal(result.media[0].kind, 'video');
  assert.equal(result.media[0].duration, 10);
  // The poster blob is only the cover, never the video source.
  assert.equal(result.media[0].posterOnly, true);
  assert.equal(result.media[0].coverBlob, 'blob:https://muse.ai/poster-1');
  assert.equal(result.media[0].blob, '');
  assert.equal(result.media[0].src, '');
});

test('海报缩略图视频会被打上封面标记，供回合结束后点击揭示真实视频源', () => {
  const attrs = {};
  const poster = {
    currentSrc: 'blob:https://muse.ai/poster-2',
    src: '',
    naturalWidth: 498,
    naturalHeight: 885,
    getBoundingClientRect: () => ({ width: 158, height: 280 }),
    setAttribute: (name, value) => { attrs[name] = value; },
  };
  const posterBubble = {
    className: '',
    innerText: '',
    querySelectorAll(selector) {
      const sel = String(selector);
      if (sel === 'video') return [];
      if (sel === 'img') return [poster];
      return [];
    },
  };
  const durationBubble = {
    className: '',
    innerText: '视频时长：0:10',
    querySelectorAll() { return []; },
  };
  const userChild = {
    className: '',
    innerText: 'You:',
    querySelectorAll(selector) {
      return String(selector).includes('sr-only') ? [{ textContent: 'You:' }] : [];
    },
  };
  const document = {
    title: 'Muse',
    querySelectorAll() { return []; },
    querySelector(selector) {
      return String(selector).includes('role="log"') ? { children: [userChild, posterBubble, durationBubble] } : null;
    },
    createElement() {
      return {
        width: 0, height: 0,
        getContext: () => ({ drawImage() {} }),
        toDataURL: () => 'data:image/jpeg;base64,POSTER',
      };
    },
  };
  const result = vm.runInNewContext(buildCollectScript(), {
    document,
    location: { href: 'https://muse.ai/chat' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
  });
  assert.equal(result.media.length, 1);
  assert.equal(result.media[0].kind, 'video');
  assert.equal(result.media[0].posterOnly, true);
  const token = result.media[0].coverToken;
  assert.ok(token, '应写入封面 token');
  assert.equal(attrs['data-musedeck-video-cover'], token);
  assert.equal(result.media[0].poster, 'data:image/jpeg;base64,POSTER');
});

test('采集脚本从助手节点提取视频/图片媒体信息', () => {
  const video = {
    currentSrc: 'https://cdn.example/generated.mp4',
    src: '',
    duration: 10.04,
    videoWidth: 720,
    videoHeight: 1280,
    readyState: 4,
    getBoundingClientRect: () => ({ width: 180, height: 320 }),
  };
  const assistantChild = {
    className: '',
    innerText: '视频已生成 0:10',
    querySelectorAll(selector) {
      const sel = String(selector);
      if (sel === 'video') return [video];
      if (sel === 'img') return [];
      if (sel.startsWith('a[')) return [];
      if (sel.includes('sr-only')) return [];
      return [];
    },
  };
  const userChild = {
    className: '',
    innerText: 'You:',
    querySelectorAll(selector) {
      return String(selector).includes('sr-only') ? [{ textContent: 'You:' }] : [];
    },
  };
  const document = {
    title: 'Muse',
    querySelectorAll() { return []; },
    querySelector(selector) {
      return String(selector).includes('role="log"') ? { children: [userChild, assistantChild] } : null;
    },
    createElement() {
      return {
        width: 0, height: 0,
        getContext: () => ({ drawImage() {} }),
        toDataURL: () => 'data:image/jpeg;base64,POSTER',
      };
    },
  };
  const result = vm.runInNewContext(buildCollectScript(), {
    document,
    location: { href: 'https://muse.ai/chat' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
  });
  assert.equal(result.media.length, 1);
  assert.equal(result.media[0].kind, 'video');
  assert.equal(result.media[0].duration, 10);
  assert.equal(result.media[0].width, 720);
  assert.equal(result.media[0].poster, 'data:image/jpeg;base64,POSTER');
  assert.equal(result.media[0].src, 'https://cdn.example/generated.mp4');
});

test('采集脚本保留 Muse blob 视频地址和 poster，供回合结束后转存本地', () => {
  const video = {
    currentSrc: 'blob:https://muse.ai/6f1c2d',
    src: '',
    duration: 10,
    videoWidth: 0,
    videoHeight: 0,
    readyState: 0,
    poster: 'https://cdn.example/cover.jpg',
    getBoundingClientRect: () => ({ width: 180, height: 320 }),
  };
  const assistantChild = {
    className: '',
    innerText: '视频生成中',
    querySelectorAll(selector) {
      const sel = String(selector);
      if (sel === 'video') return [video];
      if (sel === 'img') return [];
      if (sel.startsWith('a[')) return [];
      if (sel.includes('sr-only')) return [];
      return [];
    },
  };
  const userChild = {
    className: '',
    innerText: 'You:',
    querySelectorAll(selector) {
      return String(selector).includes('sr-only') ? [{ textContent: 'You:' }] : [];
    },
  };
  const document = {
    title: 'Muse',
    querySelectorAll() { return []; },
    querySelector(selector) {
      return String(selector).includes('role="log"') ? { children: [userChild, assistantChild] } : null;
    },
  };
  const result = vm.runInNewContext(buildCollectScript(), {
    document,
    location: { href: 'https://muse.ai/chat' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
  });
  assert.equal(result.media.length, 1);
  assert.equal(result.media[0].kind, 'video');
  assert.equal(result.media[0].blob, 'blob:https://muse.ai/6f1c2d');
  assert.equal(result.media[0].src, '');
  assert.equal(result.media[0].poster, 'https://cdn.example/cover.jpg');
});

test('非 muse.ai 页面会被 URL 校验和发送脚本拒绝', () => {
  assert.equal(isMusePageUrl('https://muse.ai/chat'), true);
  assert.equal(isMusePageUrl('https://app.muse.ai/chat'), true);
  assert.equal(isMusePageUrl('http://muse.ai/chat'), false);
  assert.equal(isMusePageUrl('https://muse.ai.evil.example/'), false);
  assert.equal(isMusePageUrl('not a url'), false);

  for (const script of [buildInjectionScript('你好'), buildFocusComposerScript()]) {
    const result = vm.runInNewContext(script, { location: { href: 'https://example.com/' } });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'not-muse');
  }
});

function collectStructured({ assistantOrder, userOrder }) {
  const makeNode = (order, text) => ({
    order,
    innerText: text,
    compareDocumentPosition(other) {
      return other.order > this.order ? 4 : 2;
    },
  });
  const assistant = makeNode(assistantOrder, '结构化助手回复');
  const user = userOrder === null ? null : makeNode(userOrder, '用户消息');
  const document = {
    title: 'Muse',
    querySelectorAll(selector) {
      const value = String(selector);
      if (value.includes('assistant')) return [assistant];
      if (value.includes('user-message') || value.includes('"user"')) return user ? [user] : [];
      return [];
    },
    querySelector() {
      return null;
    },
  };
  return vm.runInNewContext(buildCollectScript(), {
    document,
    location: { href: 'https://muse.ai/chat' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
  });
}

test('只有结构化选择器时，助手消息仍须位于用户消息之后；无法判断顺序则不认领回复', () => {
  const afterUser = collectStructured({ assistantOrder: 2, userOrder: 1 });
  assert.equal(afterUser.count, 1);
  assert.equal(afterUser.last, '结构化助手回复');
  assert.equal(afterUser.afterUser, true);

  assert.equal(collectStructured({ assistantOrder: 1, userOrder: 2 }).afterUser, false);
  assert.equal(collectStructured({ assistantOrder: 2, userOrder: null }).afterUser, false);
});

test('多气泡回复时采集合并报告气泡文本并从早气泡提取视频媒体', () => {
  const bigImg = {
    src: 'blob:https://muse.ai/poster',
    naturalWidth: 720,
    naturalHeight: 1280,
    getBoundingClientRect: () => ({ width: 180, height: 320 }),
  };
  const reportChild = {
    className: '',
    innerText: '成片已生成并自检通过，时长分辨率合格，配音与锁定台词逐字一致。Video duration: 0:10',
    querySelectorAll(selector) {
      const sel = String(selector);
      if (sel === 'img') return [bigImg];
      return [];
    },
  };
  const handoffChild = {
    className: '',
    innerText: '@ff 请按定稿发布，交接物为以上成片。',
    querySelectorAll() { return []; },
  };
  const userChild = {
    className: '',
    innerText: 'You:',
    querySelectorAll(selector) {
      return String(selector).includes('sr-only') ? [{ textContent: 'You:' }] : [];
    },
  };
  const document = {
    title: 'Muse',
    querySelectorAll() { return []; },
    querySelector(selector) {
      return String(selector).includes('role="log"')
        ? { children: [userChild, reportChild, handoffChild] }
        : null;
    },
    createElement() {
      return {
        width: 0, height: 0,
        getContext: () => ({ drawImage() {} }),
        toDataURL: () => 'data:image/jpeg;base64,THUMB',
      };
    },
  };
  const result = vm.runInNewContext(buildCollectScript(), {
    document,
    location: { href: 'https://muse.ai/chat' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
  });
  assert.ok(result.last.includes('自检通过'), '报告气泡应合并进 last');
  assert.ok(result.last.includes('@ff 请按定稿发布'), '交接气泡应保留在 last 末尾');
  assert.equal(result.media.length, 1);
  assert.equal(result.media[0].kind, 'video');
  assert.equal(result.media[0].duration, 10);
  assert.equal(result.media[0].poster, 'data:image/jpeg;base64,THUMB');
});

test('发送确认只在输入框清空或内容变化时返回真', async () => {
  const cleared = {
    isDestroyed: () => false,
    executeJavaScript: async () => '',
  };
  assert.equal(await waitForSendConfirmed(cleared, '你好', 100), true);

  const stuck = {
    isDestroyed: () => false,
    executeJavaScript: async () => '你好',
  };
  assert.equal(await waitForSendConfirmed(stuck, '你好', 10), false);
});

test('首帧图片气泡里的 9:16 不会被误判成 556 秒视频', () => {
  const frameImg = {
    src: 'blob:https://muse.ai/first-frame',
    currentSrc: 'blob:https://muse.ai/first-frame',
    naturalWidth: 498,
    naturalHeight: 885,
    getBoundingClientRect: () => ({ width: 180, height: 320 }),
  };
  const frameBubble = {
    className: '',
    innerText: '首帧已生成。首帧关自检：9:16、720×1280，过；无文字、无水印，过。',
    querySelectorAll(selector) {
      const sel = String(selector);
      if (sel === 'img') return [frameImg];
      return [];
    },
  };
  const userChild = {
    className: '',
    innerText: 'You:',
    querySelectorAll(selector) {
      return String(selector).includes('sr-only') ? [{ textContent: 'You:' }] : [];
    },
  };
  const document = {
    title: 'Muse',
    querySelectorAll() { return []; },
    querySelector(selector) {
      return String(selector).includes('role="log"') ? { children: [userChild, frameBubble] } : null;
    },
    createElement() {
      return {
        width: 0, height: 0,
        getContext: () => ({ drawImage() {} }),
        toDataURL: () => 'data:image/jpeg;base64,THUMB',
      };
    },
  };
  const result = vm.runInNewContext(buildCollectScript(), {
    document,
    location: { href: 'https://muse.ai/chat' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
  });
  assert.equal(result.media.length, 1);
  assert.equal(result.media[0].kind, 'image');
  assert.equal(result.media[0].blob, 'blob:https://muse.ai/first-frame');
  assert.equal(result.media[0].duration, undefined);
  assert.equal(result.media[0].src, '');
  assert.equal(result.media[0].thumb, 'data:image/jpeg;base64,THUMB');
});

test('视频生成回合不会被短静默或 5 分钟上限提前截断', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'group.js'), 'utf8');
  assert.match(source, /35 \* 60 \* 1000/);
  assert.match(source, /stable >= 2 && !snapshot\.stop/);
  assert.doesNotMatch(source, /\|\| stable >= 4/);
});

test('视频源校验只接受视频字节，拒绝把封面图当视频保存', () => {
  assert.equal(mimeAcceptedForKind('video/mp4', 'video'), true);
  assert.equal(mimeAcceptedForKind('application/octet-stream', 'video'), true);
  assert.equal(mimeAcceptedForKind('image/webp', 'video'), false);
  assert.equal(mimeAcceptedForKind('text/html', 'video'), false);
  assert.equal(mimeAcceptedForKind('image/webp', 'image'), true);
  assert.equal(mimeAcceptedForKind('video/mp4', 'image'), false);
  assert.equal(mimeAcceptedForKind('', 'video'), true);
});

test('揭示脚本可解析，点击封面后返回新挂载的 blob 视频源并关闭播放层', async () => {
  const script = buildRevealVideoScript('tok-1', 800);
  assert.doesNotThrow(() => new vm.Script(script));

  const cover = {
    setAttribute() {},
    closest() { return null; },
    scrollIntoView() {},
    click() {
      videos.push({ currentSrc: 'blob:https://muse.ai/video-1', src: '' });
      clicked += 1;
    },
  };
  let clicked = 0;
  const videos = [];
  const document = {
    querySelector(selector) {
      return String(selector).includes('data-musedeck-video-cover="tok-1"') ? cover : null;
    },
    querySelectorAll(selector) {
      if (selector === 'video') return videos;
      return [];
    },
    dispatchEvent() { return true; },
  };
  const result = await vm.runInNewContext(script, {
    document,
    location: { href: 'https://muse.ai/chat' },
    URL,
    performance: { getEntriesByType: () => [] },
    KeyboardEvent: function KeyboardEvent() {},
    MouseEvent: function MouseEvent() {},
  });
  assert.equal(clicked, 1);
  assert.equal(result.ok, true);
  assert.equal(result.src, 'blob:https://muse.ai/video-1');
});

test('揭示脚本在点击无响应时从 React props 里兜底找视频地址', async () => {
  const cover = {
    setAttribute() {},
    closest() { return null; },
    scrollIntoView() {},
    click() {},
    parentElement: null,
  };
  cover['__reactProps$test'] = { artifact: { cdn_url: 'https://cdn.example/generated/clip.mp4?token=1' } };
  const document = {
    querySelector(selector) {
      return String(selector).includes('data-musedeck-video-cover="tok-2"') ? cover : null;
    },
    querySelectorAll() { return []; },
    dispatchEvent() { return true; },
  };
  const result = await vm.runInNewContext(buildRevealVideoScript('tok-2', 600), {
    document,
    location: { href: 'https://muse.ai/chat' },
    URL,
    performance: { getEntriesByType: () => [] },
    KeyboardEvent: function KeyboardEvent() {},
    MouseEvent: function MouseEvent() {},
  });
  assert.equal(result.ok, true);
  assert.equal(result.fromReact, true);
  assert.equal(result.src, 'https://cdn.example/generated/clip.mp4?token=1');
});

test('真实 Muse 视频卡（data-hatch-video-wrapper）在文件缺失时也产出视频条目', () => {
  const attrs = {
    'data-hatch-video-ready': 'false',
    'aria-label': '打开动画视频media-generation-tea-terrace-10s.mp4',
  };
  const wrapper = {
    innerText: '视频时长：0:10 0:10',
    textContent: '视频时长：0:10 0:10',
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
    setAttribute(name, value) { attrs[name] = value; },
    querySelector() { return null; },
    matches() { return false; },
    parentElement: null,
  };
  wrapper['__reactProps$test'] = {
    mediaItem: {
      kind: 'video',
      path: '/workspace/original_showcase/media-generation-tea-terrace-10s.mp4',
      originalSource: 'sandbox://workspace/original_showcase/media-generation-tea-terrace-10s.mp4',
      filename: 'media-generation-tea-terrace-10s.mp4',
    },
    posterSrc: 'blob:https://muse.ai/poster-hidden',
    videoSources: ['sandbox://workspace/original_showcase/media-generation-tea-terrace-10s.mp4'],
    videos: [{ path: 'sandbox://workspace/original_showcase/media-generation-tea-terrace-10s.mp4', mime: 'video/mp4' }],
  };
  const assistantChild = {
    className: '',
    innerText: '成片已生成',
    querySelectorAll(selector) {
      const sel = String(selector);
      if (sel === '[data-hatch-video-wrapper]') return [wrapper];
      if (sel === 'video' || sel === 'img' || sel.startsWith('a[')) return [];
      return [];
    },
  };
  const userChild = {
    className: '',
    innerText: 'You:',
    querySelectorAll(selector) {
      return String(selector).includes('sr-only') ? [{ textContent: 'You:' }] : [];
    },
  };
  const document = {
    title: 'Muse',
    querySelectorAll() { return []; },
    querySelector(selector) {
      return String(selector).includes('role="log"') ? { children: [userChild, assistantChild] } : null;
    },
  };
  const result = vm.runInNewContext(buildCollectScript(), {
    document,
    location: { href: 'https://muse.ai/chat' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
  });
  assert.equal(result.media.length, 1);
  const item = result.media[0];
  assert.equal(item.kind, 'video');
  assert.equal(item.duration, 10);
  assert.equal(item.filename, 'media-generation-tea-terrace-10s.mp4');
  assert.equal(item.posterOnly, true);
  assert.equal(item.src, '');
  assert.equal(item.blob, '');
  assert.ok(item.coverToken, '应给真实视频卡打揭示 token');
  assert.equal(attrs['data-musedeck-video-cover'], item.coverToken);
  assert.ok(item.sources.includes('/workspace/original_showcase/media-generation-tea-terrace-10s.mp4'));
  assert.ok(item.sources.includes('sandbox://workspace/original_showcase/media-generation-tea-terrace-10s.mp4'));
  assert.ok(!item.sources.includes('blob:https://muse.ai/poster-hidden'), 'posterSrc 不应被当成视频源');
});

test('真实 Muse 视频卡已解析出 data-hatch-video-src 时直接保留 blob 视频源', () => {
  const attrs = {
    'data-hatch-video-ready': 'true',
    'data-hatch-video-src': 'blob:https://muse.ai/video-ready-1',
    'data-hatch-video-poster': 'blob:https://muse.ai/poster-ready-1',
    'aria-label': 'Open video clip.mp4',
  };
  const wrapper = {
    innerText: 'Video duration: 0:10 0:10',
    textContent: 'Video duration: 0:10 0:10',
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
    setAttribute(name, value) { attrs[name] = value; },
    querySelector() { return null; },
    matches() { return false; },
    parentElement: null,
  };
  const assistantChild = {
    className: '',
    innerText: 'Video ready',
    querySelectorAll(selector) {
      const sel = String(selector);
      if (sel === '[data-hatch-video-wrapper]') return [wrapper];
      if (sel === 'video' || sel === 'img' || sel.startsWith('a[')) return [];
      return [];
    },
  };
  const userChild = {
    className: '',
    innerText: 'You:',
    querySelectorAll(selector) {
      return String(selector).includes('sr-only') ? [{ textContent: 'You:' }] : [];
    },
  };
  const document = {
    title: 'Muse',
    querySelectorAll() { return []; },
    querySelector(selector) {
      return String(selector).includes('role="log"') ? { children: [userChild, assistantChild] } : null;
    },
  };
  const result = vm.runInNewContext(buildCollectScript(), {
    document,
    location: { href: 'https://muse.ai/chat' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
  });
  assert.equal(result.media.length, 1);
  const item = result.media[0];
  assert.equal(item.kind, 'video');
  assert.equal(item.blob, 'blob:https://muse.ai/video-ready-1');
  assert.equal(item.src, '');
  assert.equal(item.coverBlob, 'blob:https://muse.ai/poster-ready-1');
  assert.equal(item.duration, 10);
  assert.equal(item.filename, 'clip.mp4');
  assert.equal(item.posterOnly, undefined);
  assert.equal(item.ready, true);
});

test('揭示脚本优先读取真实 Muse 卡的 data-hatch-video-src，不点击也已就绪的视频', async () => {
  const attrs = {
    'data-hatch-video-src': 'blob:https://muse.ai/video-direct',
    'data-hatch-video-poster': 'blob:https://muse.ai/poster-direct',
    'data-hatch-video-ready': 'true',
  };
  const wrapper = {
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
    closest() { return null; },
    scrollIntoView() {},
    click() { clicked += 1; },
    parentElement: null,
  };
  let clicked = 0;
  const document = {
    querySelector(selector) {
      return String(selector).includes('data-musedeck-video-cover="tok-direct"') ? wrapper : null;
    },
    querySelectorAll(selector) {
      const sel = String(selector);
      if (sel.includes('data-hatch-video-src')) return [wrapper];
      if (sel.includes('data-hatch-video-poster')) return [wrapper];
      if (sel.includes('data-hatch-video-wrapper')) return [wrapper];
      return [];
    },
    dispatchEvent() { return true; },
  };
  const result = await vm.runInNewContext(buildRevealVideoScript('tok-direct', 600), {
    document,
    location: { href: 'https://muse.ai/chat' },
    URL,
    performance: { getEntriesByType: () => [] },
    KeyboardEvent: function KeyboardEvent() {},
    MouseEvent: function MouseEvent() {},
  });
  assert.equal(clicked, 0);
  assert.equal(result.ok, true);
  assert.equal(result.src, 'blob:https://muse.ai/video-direct');
  assert.equal(result.poster, 'blob:https://muse.ai/poster-direct');
  assert.equal(result.ready, true);
});

test('揭示脚本点击后读取 lightbox 新挂载的 data-hatch-video-src 并保留路径候选', async () => {
  const inlineAttrs = {
    'data-hatch-video-ready': 'false',
    'aria-label': '打开动画视频clip.mp4',
  };
  const lightboxAttrs = {};
  const inline = {
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(inlineAttrs, name) ? inlineAttrs[name] : null; },
    closest() { return null; },
    scrollIntoView() {},
    click() {
      clicked += 1;
      lightboxAttrs['data-hatch-video-src'] = 'blob:https://muse.ai/video-after-click';
      lightboxAttrs['data-hatch-video-ready'] = 'true';
    },
    parentElement: null,
  };
  const lightbox = {
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(lightboxAttrs, name) ? lightboxAttrs[name] : null; },
    closest() { return null; },
    scrollIntoView() {},
    click() {},
    parentElement: null,
  };
  let clicked = 0;
  const document = {
    querySelector(selector) {
      return String(selector).includes('data-musedeck-video-cover="tok-click"') ? inline : null;
    },
    querySelectorAll(selector) {
      const sel = String(selector);
      if (sel.includes('data-hatch-video-src')) {
        return lightboxAttrs['data-hatch-video-src'] ? [lightbox] : [];
      }
      if (sel.includes('data-hatch-video-wrapper')) return lightboxAttrs['data-hatch-video-src'] ? [lightbox] : [inline];
      if (sel.includes('data-hatch-video-poster') || sel === 'video' || sel.includes('role="dialog"')) return [];
      return [];
    },
    dispatchEvent() { return true; },
  };
  const result = await vm.runInNewContext(buildRevealVideoScript('tok-click', 800), {
    document,
    location: { href: 'https://muse.ai/chat' },
    URL,
    performance: { getEntriesByType: () => [] },
    KeyboardEvent: function KeyboardEvent() {},
    MouseEvent: function MouseEvent() {},
  });
  assert.equal(clicked, 1);
  assert.equal(result.ok, true);
  assert.equal(result.src, 'blob:https://muse.ai/video-after-click');
  assert.equal(result.ready, true);
});

test('揭示脚本把 sandbox/workspace 路径作为候选返回但不误判为可下载视频', async () => {
  const attrs = { 'data-hatch-video-ready': 'false' };
  const wrapper = {
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
    closest() { return null; },
    scrollIntoView() {},
    click() {},
    parentElement: null,
  };
  wrapper['__reactProps$test'] = {
    mediaItem: { path: '/workspace/original_showcase/deleted.mp4', originalSource: 'sandbox://workspace/original_showcase/deleted.mp4' },
  };
  const document = {
    querySelector(selector) {
      return String(selector).includes('data-musedeck-video-cover="tok-path"') ? wrapper : null;
    },
    querySelectorAll(selector) {
      const sel = String(selector);
      if (sel.includes('data-hatch-video-wrapper')) return [wrapper];
      return [];
    },
    dispatchEvent() { return true; },
  };
  const result = await vm.runInNewContext(buildRevealVideoScript('tok-path', 500), {
    document,
    location: { href: 'https://muse.ai/chat' },
    URL,
    performance: { getEntriesByType: () => [] },
    KeyboardEvent: function KeyboardEvent() {},
    MouseEvent: function MouseEvent() {},
    setTimeout,
    clearTimeout,
  });
  assert.equal(result.ok, false);
  assert.equal(result.src, '');
  assert.equal(result.fromReact, true);
  assert.ok(result.candidates.includes('sandbox://workspace/original_showcase/deleted.mp4'));
  assert.ok(result.candidates.includes('https://muse.ai/workspace/original_showcase/deleted.mp4'));
});

test('揭示脚本不会把页面里已有的头像视频等无关 blob 当成目标视频', async () => {
  const attrs = { 'data-hatch-video-ready': 'false' };
  const wrapper = {
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
    closest() { return null; },
    scrollIntoView() {},
    click() {},
    parentElement: null,
  };
  const avatar = {
    currentSrc: 'blob:https://muse.ai/remy-avatar-video',
    src: 'blob:https://muse.ai/remy-avatar-video',
  };
  const document = {
    querySelector(selector) {
      return String(selector).includes('data-musedeck-video-cover="tok-avatar"') ? wrapper : null;
    },
    querySelectorAll(selector) {
      const sel = String(selector);
      if (sel === 'video') return [avatar];
      if (sel.includes('data-hatch-video-wrapper')) return [wrapper];
      return [];
    },
    dispatchEvent() { return true; },
  };
  const result = await vm.runInNewContext(buildRevealVideoScript('tok-avatar', 500), {
    document,
    location: { href: 'https://muse.ai/chat' },
    URL,
    performance: { getEntriesByType: () => [] },
    KeyboardEvent: function KeyboardEvent() {},
    MouseEvent: function MouseEvent() {},
    setTimeout,
    clearTimeout,
  });
  assert.equal(result.ok, false);
  assert.equal(result.src, '');
  assert.equal(result.candidates.length, 0);
});

function makeTempMediaDir() {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  return fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-group-'));
}

function decodePayload(script) {
  // buildBlobFetchScript embeds the URL being fetched; tests branch on it.
  const match = String(script).match(/await fetch\(("(?:[^"\\]|\\.)*")\)/);
  if (!match) return '';
  try { return JSON.parse(match[1]); } catch { return ''; }
}

test('posterOnly 视频：保存封面、揭示并转存真实 mp4，src 不再指向 webp', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const mediaDir = makeTempMediaDir();
  const coverBytes = Buffer.from('RIFF-webp-cover');
  const videoBytes = Buffer.from('mp4-video-bytes');
  const calls = [];
  const wc = {
    isDestroyed: () => false,
    executeJavaScript: async (script) => {
      if (script.includes('data-musedeck-video-cover')) {
        calls.push('reveal');
        return { ok: true, src: 'blob:https://muse.ai/video-real', fromReact: false };
      }
      const url = decodePayload(script);
      calls.push(url);
      if (url === 'blob:https://muse.ai/poster-cover') {
        return { ok: true, mime: 'image/webp', base64: coverBytes.toString('base64') };
      }
      if (url === 'blob:https://muse.ai/video-real') {
        return { ok: true, mime: 'video/mp4', base64: videoBytes.toString('base64') };
      }
      return { ok: false, reason: 'unexpected-url' };
    },
  };
  const out = await persistMediaItems({
    wc,
    mediaDir,
    accountId: 'acct-1',
    revealTimeoutMs: 800,
    media: [{
      kind: 'video',
      duration: 10,
      posterOnly: true,
      coverBlob: 'blob:https://muse.ai/poster-cover',
      coverToken: 'tok-cover',
      poster: 'data:image/jpeg;base64,THUMB',
      thumb: 'data:image/jpeg;base64,THUMB',
      blob: '',
      src: '',
    }],
  });
  assert.deepEqual(calls, ['blob:https://muse.ai/poster-cover', 'reveal', 'blob:https://muse.ai/video-real']);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'video');
  assert.equal(out[0].duration, 10);
  assert.equal(out[0].posterOnly, undefined);
  assert.match(out[0].src, /^musedeck-media:\/\/media\/.+\.mp4$/);
  assert.match(out[0].poster, /^musedeck-media:\/\/media\/.+-cover\.webp$/);
  assert.equal(out[0].coverBlob, undefined);
  assert.equal(out[0].coverToken, undefined);
  const videoFile = out[0].src.replace('musedeck-media://media/', '');
  const coverFile = out[0].poster.replace('musedeck-media://media/', '');
  assert.deepEqual(fs.readFileSync(path.join(mediaDir, videoFile)), videoBytes);
  assert.deepEqual(fs.readFileSync(path.join(mediaDir, coverFile)), coverBytes);
  fs.rmSync(mediaDir, { recursive: true, force: true });
});

test('揭示到封面图字节时拒绝写入 mp4，保留封面并标记 posterOnly', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const warnings = [];
  const mediaDir = makeTempMediaDir();
  const coverBytes = Buffer.from('webp-cover');
  const wc = {
    isDestroyed: () => false,
    executeJavaScript: async (script) => {
      if (script.includes('data-musedeck-video-cover')) {
        return { ok: true, src: 'blob:https://muse.ai/not-a-video' };
      }
      const url = decodePayload(script);
      if (url === 'blob:https://muse.ai/poster-cover') {
        return { ok: true, mime: 'image/webp', base64: coverBytes.toString('base64') };
      }
      // A broken/cover blob URL returns image bytes: must not become src.
      return { ok: true, mime: 'image/webp', base64: coverBytes.toString('base64') };
    },
  };
  const out = await persistMediaItems({
    wc,
    mediaDir,
    accountId: 'acct-2',
    revealTimeoutMs: 600,
    logger: { warn: (...args) => warnings.push(args) },
    media: [{
      kind: 'video',
      duration: 10,
      posterOnly: true,
      coverBlob: 'blob:https://muse.ai/poster-cover',
      coverToken: 'tok-cover',
      poster: 'data:image/jpeg;base64,THUMB',
      thumb: 'data:image/jpeg;base64,THUMB',
    }],
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'video');
  assert.equal(out[0].posterOnly, true);
  assert.equal(out[0].src, '');
  assert.match(out[0].poster, /-cover\.webp$/);
  const files = fs.readdirSync(mediaDir);
  assert.ok(files.every((name) => !name.endsWith('.mp4')), `不应写入伪造的 mp4：${files.join(', ')}`);
  assert.ok(warnings.some((entry) => String(entry[0]).includes('未能捕获 Muse 视频文件')));
  fs.rmSync(mediaDir, { recursive: true, force: true });
});

test('真实 <video> blob 视频仍保存为 mp4，图片 blob 仍保存为图片', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const mediaDir = makeTempMediaDir();
  const mp4 = Buffer.from('video-bytes');
  const webp = Buffer.from('image-bytes');
  const wc = {
    isDestroyed: () => false,
    executeJavaScript: async (script) => {
      const url = decodePayload(script);
      if (url === 'blob:https://muse.ai/v.mp4') return { ok: true, mime: 'video/mp4', base64: mp4.toString('base64') };
      if (url === 'blob:https://muse.ai/i.webp') return { ok: true, mime: 'image/webp', base64: webp.toString('base64') };
      return { ok: false };
    },
  };
  const out = await persistMediaItems({
    wc,
    mediaDir,
    accountId: 'acct-3',
    media: [
      { kind: 'video', duration: 10, blob: 'blob:https://muse.ai/v.mp4', poster: 'data:image/jpeg;base64,P' },
      { kind: 'image', blob: 'blob:https://muse.ai/i.webp', thumb: 'data:image/jpeg;base64,T' },
    ],
  });
  assert.equal(out.length, 2);
  assert.match(out[0].src, /\.mp4$/);
  assert.match(out[1].src, /\.webp$/);
  assert.equal(out[0].blob, undefined);
  assert.equal(out[1].blob, undefined);
  assert.deepEqual(fs.readFileSync(path.join(mediaDir, out[0].src.replace('musedeck-media://media/', ''))), mp4);
  assert.deepEqual(fs.readFileSync(path.join(mediaDir, out[1].src.replace('musedeck-media://media/', ''))), webp);
  fs.rmSync(mediaDir, { recursive: true, force: true });
});

test('真实 Muse 视频卡已解析 blob 源时直接保存，不再点击揭示', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const mediaDir = makeTempMediaDir();
  const mp4 = Buffer.from('muse-wrapper-mp4');
  const calls = [];
  const wc = {
    isDestroyed: () => false,
    executeJavaScript: async (script) => {
      if (script.includes('data-musedeck-video-cover')) {
        calls.push('reveal');
        return { ok: false, src: '', candidates: [] };
      }
      const url = decodePayload(script);
      calls.push(url);
      if (url === 'blob:https://muse.ai/wrapper-video') {
        return { ok: true, mime: 'video/mp4', base64: mp4.toString('base64') };
      }
      return { ok: false, reason: 'unexpected-url' };
    },
  };
  const out = await persistMediaItems({
    wc,
    mediaDir,
    accountId: 'acct-4',
    media: [{
      kind: 'video',
      duration: 10,
      blob: 'blob:https://muse.ai/wrapper-video',
      poster: 'data:image/jpeg;base64,WRAPPER',
      filename: 'media-generation-tea-terrace-10s.mp4',
      museVideo: true,
      ready: true,
      coverToken: 'tok-wrapper',
    }],
  });
  assert.deepEqual(calls, ['blob:https://muse.ai/wrapper-video']);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'video');
  assert.match(out[0].src, /\.mp4$/);
  assert.equal(out[0].posterOnly, undefined);
  assert.equal(out[0].filename, 'media-generation-tea-terrace-10s.mp4');
  assert.deepEqual(fs.readFileSync(path.join(mediaDir, out[0].src.replace('musedeck-media://media/', ''))), mp4);
  fs.rmSync(mediaDir, { recursive: true, force: true });
});

test('真实 Muse 视频卡文件缺失且无封面时保留时长/文件名条目并记录候选路径', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const warnings = [];
  const mediaDir = makeTempMediaDir();
  const wc = {
    isDestroyed: () => false,
    executeJavaScript: async (script) => {
      if (script.includes('data-musedeck-video-cover')) {
        return {
          ok: false,
          src: '',
          candidates: ['sandbox://workspace/original_showcase/deleted.mp4'],
        };
      }
      return { ok: false, reason: 'unexpected-fetch' };
    },
  };
  const out = await persistMediaItems({
    wc,
    mediaDir,
    accountId: 'acct-5',
    revealTimeoutMs: 500,
    logger: { warn: (...args) => warnings.push(args) },
    media: [{
      kind: 'video',
      duration: 10,
      posterOnly: true,
      poster: '',
      thumb: '',
      filename: 'media-generation-tea-terrace-10s.mp4',
      sources: ['sandbox://workspace/original_showcase/deleted.mp4'],
      coverToken: 'tok-missing',
      museVideo: true,
    }],
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'video');
  assert.equal(out[0].posterOnly, true);
  assert.equal(out[0].src, '');
  assert.equal(out[0].duration, 10);
  assert.equal(out[0].filename, 'media-generation-tea-terrace-10s.mp4');
  const warned = warnings.find((entry) => String(entry[0]).includes('未能捕获 Muse 视频文件'));
  assert.ok(warned, '应记录未捕获视频');
  assert.deepEqual(warned[1].candidates, ['sandbox://workspace/original_showcase/deleted.mp4']);
  assert.deepEqual(fs.readdirSync(mediaDir), []);
  fs.rmSync(mediaDir, { recursive: true, force: true });
});

function attachFakeNode(extra = {}) {
  return {
    nodeType: 1,
    isConnected: true,
    style: {},
    parentElement: null,
    querySelector: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 20, height: 20 }),
    ...extra,
  };
}

function makeAttachButton({ name = '', kind = 'image', x = 100, y = 600, hidden = '' } = {}) {
  const visibleRect = { left: x - 10, top: y - 10, width: 20, height: 20 };
  const zeroRect = { left: 0, top: 0, width: 0, height: 0 };
  const btn = attachFakeNode({
    disabled: false,
    scrollIntoView() {},
    getBoundingClientRect: () => (hidden === 'rect' ? zeroRect : visibleRect),
  });
  const img = kind === 'image' ? { getAttribute: (attr) => (attr === 'alt' ? name : null) } : null;
  const parent = attachFakeNode({
    innerText: kind === 'video' ? `${name}` : '',
    querySelector: (selector) => {
      if (selector === 'img[alt]') return img;
      if (selector === 'video') return kind === 'video' ? {} : null;
      return null;
    },
    getBoundingClientRect: () => (hidden === 'ancestor-rect' ? zeroRect : visibleRect),
  });
  if (hidden === 'height') parent.style.height = '0px';
  if (hidden === 'opacity') parent.__opacity = '0';
  if (hidden === 'clip') {
    parent.__overflow = 'hidden';
    parent.getBoundingClientRect = () => ({ left: 0, top: 0, width: 120, height: 0 });
  }
  btn.parentElement = parent;
  return btn;
}

test('附件状态脚本只统计可见附件并忽略退出动画残留节点', () => {
  const script = buildAttachStateScript();
  assert.doesNotThrow(() => new vm.Script(script));
  assert.ok(script.includes('移除附件'));
  const buttons = [
    makeAttachButton({ name: 'poster.webp', kind: 'image', x: 100, y: 700 }),
    makeAttachButton({ name: 'clip.mp4', kind: 'video', x: 180, y: 700 }),
    makeAttachButton({ name: 'stale-height.png', hidden: 'height' }),
    makeAttachButton({ name: 'stale-opacity.png', hidden: 'opacity' }),
    makeAttachButton({ name: 'stale-clip.png', hidden: 'clip' }),
    makeAttachButton({ name: 'stale-rect.png', hidden: 'rect' }),
  ];
  const inputs = [{ disabled: false }];
  const document = {
    querySelectorAll(selector) {
      const sel = String(selector);
      if (sel.includes('input')) return inputs;
      return buttons;
    },
    documentElement: {},
  };
  const result = vm.runInNewContext(script, {
    document,
    location: { href: 'https://muse.ai/chat' },
    getComputedStyle: (node) => ({
      display: 'block',
      visibility: 'visible',
      opacity: node.__opacity || '1',
      overflow: node.__overflow || 'visible',
      overflowY: node.__overflow || 'visible',
    }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.count, 2);
  assert.deepEqual(Array.from(result.names), ['poster.webp', 'clip.mp4']);
  assert.deepEqual(Array.from(result.items, (item) => item.kind), ['image', 'video']);
  assert.deepEqual([result.items[0].x, result.items[0].y], [100, 700]);
  assert.equal(result.hasInput, true);

  const blocked = vm.runInNewContext(script, {
    document,
    location: { href: 'https://example.com/' },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'not-muse');
});

test('停止脚本只点击可见且未禁用的停止按钮', () => {
  const script = buildStopScript();
  assert.doesNotThrow(() => new vm.Script(script));
  let clicked = 0;
  const hiddenStop = {
    isConnected: true,
    disabled: false,
    click() { clicked += 1; },
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
  };
  const visibleStop = {
    isConnected: true,
    disabled: false,
    click() { clicked += 1; },
    getBoundingClientRect: () => ({ width: 24, height: 24 }),
  };
  const result = vm.runInNewContext(script, {
    document: { querySelectorAll: () => [hiddenStop, visibleStop] },
    location: { href: 'https://muse.ai/chat' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
  });
  assert.equal(result.clicked, true);
  assert.equal(result.reason, undefined);
  assert.equal(clicked, 1);
  const blocked = vm.runInNewContext(script, {
    document: { querySelectorAll: () => [visibleStop] },
    location: { href: 'https://example.com/' },
    getComputedStyle: () => ({}),
  });
  assert.equal(blocked.clicked, false);
  assert.equal(blocked.reason, 'not-muse');
  assert.equal(clicked, 1);
});

function fakeAttachWc(initialCount, opts = {}) {
  const state = {
    count: initialCount,
    items: initialCount
      ? [{ x: 10, y: 20, name: 'old.png', kind: 'image' }]
      : [],
  };
  const commands = [];
  const wc = {
    isDestroyed: () => false,
    getURL: () => 'https://muse.ai/chat',
    debugger: {
      isAttached: () => true,
      attach() {},
      sendCommand: async (method, params) => {
        commands.push({ method, params });
        if (method === 'Runtime.evaluate') {
          return opts.noInput ? { result: {} } : { result: { objectId: 'file-input-obj' } };
        }
        if (method === 'DOM.setFileInputFiles') {
          state.count = params.files.length;
          state.items = params.files.map((file, index) => ({
            x: 30 + index * 40,
            y: 700,
            name: require('node:path').basename(file),
            kind: /\.(mp4|mov)$/i.test(file) ? 'video' : 'image',
          }));
        }
        if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased') {
          state.count = Math.max(0, state.count - 1);
          state.items = state.items.slice(1);
        }
        return {};
      },
    },
    executeJavaScript: async (script) => {
      if (script.includes('hasInput')) {
        return {
          ok: true,
          url: 'https://muse.ai/chat',
          count: state.count,
          items: state.items.map((item) => ({ ...item })),
          names: state.items.map((item) => item.name),
          hasInput: opts.noInput ? false : true,
        };
      }
      return null;
    },
  };
  return { wc, commands, state };
}

test('attachFilesViaCdp 先清理旧附件再通过隐藏 file input 注入并确认可见数量', async () => {
  const { wc, commands, state } = fakeAttachWc(1);
  const result = await attachFilesViaCdp(wc, ['C:/refs/poster.webp', 'C:/refs/clip.mp4']);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.count, 2);
  assert.deepEqual(result.names, ['poster.webp', 'clip.mp4']);
  assert.equal(state.count, 2);
  const setCmd = commands.find((cmd) => cmd.method === 'DOM.setFileInputFiles');
  assert.ok(setCmd, '应调用 DOM.setFileInputFiles');
  assert.equal(setCmd.params.objectId, 'file-input-obj');
  assert.deepEqual(setCmd.params.files, ['C:/refs/poster.webp', 'C:/refs/clip.mp4']);
  const clickIndex = commands.findIndex((cmd) => cmd.method === 'Input.dispatchMouseEvent' && cmd.params.type === 'mouseReleased');
  const setIndex = commands.indexOf(setCmd);
  assert.ok(clickIndex >= 0, '应先点击旧附件的移除按钮');
  assert.ok(clickIndex < setIndex, '清理旧附件必须发生在注入新附件之前');
});

test('attachFilesViaCdp 缺少上传入口或窗口已关闭时拒绝发送', async () => {
  const { wc, commands } = fakeAttachWc(0, { noInput: true });
  const missing = await attachFilesViaCdp(wc, ['C:/refs/a.png']);
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'file-input-missing');
  assert.equal(commands.some((cmd) => cmd.method === 'DOM.setFileInputFiles'), false);
  assert.match(describeAttachFailure(missing), /没有找到附件上传入口/);
  assert.match(describeAttachFailure({ reason: 'attachments-stuck' }), /旧附件未清理/);
  assert.match(describeAttachFailure({ reason: 'attach-mismatch', count: 1, expected: 2 }), /1\/2/);
  const closed = await attachFilesViaCdp({ isDestroyed: () => true }, ['C:/refs/a.png']);
  assert.equal(closed.ok, false);
  assert.equal(closed.reason, 'window-closed');
  assert.equal((await attachFilesViaCdp(wc, [])).ok, true);
});

test('group.stop 点击停止按钮并在无窗口或无按钮时返回原因', async () => {
  const wc = {
    isDestroyed: () => false,
    executeJavaScript: async () => ({ clicked: true }),
  };
  const manager = createGroupManager({
    windows: {
      getWebContents: (id) => (id === 'acct-a' ? wc : null),
      beginAutomation() {},
      endAutomation() {},
      restoreAfterAutomation() {},
    },
    getAccount: () => ({ id: 'acct-a', name: '甲' }),
    ensureOpen: async () => {},
  });
  assert.deepEqual(await manager.stop('acct-a'), { ok: true });
  assert.deepEqual(await manager.stop('acct-b'), { ok: false, reason: 'window-closed' });
  wc.executeJavaScript = async () => ({ clicked: false });
  assert.deepEqual(await manager.stop('acct-a'), { ok: false, reason: 'no-stop-button' });
});
