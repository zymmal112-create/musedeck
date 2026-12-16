'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {
  planTyping,
  buildFocusComposerScript,
  buildComposerValueScript,
  buildSendButtonRectScript,
  buildInjectionScript,
  buildCollectScript,
  buildComposerProbeScript,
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
