'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  DEFAULT_URL,
  discoverConfig,
  parseSseMessages,
  ToonflowMcpClient,
  buildStatus,
  readDesktopRuntime,
  webUrlFor,
  pickConnection,
  buildToolCall,
} = require('../src/main/lib/toonflowMcp');
const { validateIpcArgs } = require('../src/main/lib/ipcContract');

const TOKEN = 'a'.repeat(64);

function makeDataDir({ runtime, settings } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-toonflow-'));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  if (runtime) {
    fs.writeFileSync(path.join(dataDir, `mcpRuntime${runtime.port || 10588}.json`), JSON.stringify(runtime));
  }
  if (settings) {
    fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify(settings));
  }
  return { root, dataDir };
}

function sseReply(messages, headers = {}) {
  const body = messages.map((m) => `event: message\ndata: ${JSON.stringify(m)}\n\n`).join('');
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream', ...headers },
  });
}

test('discoverConfig 优先读取 mcpRuntime 并合并 settings 中的设备互联信息', () => {
  const { root, dataDir } = makeDataDir({
    runtime: { pid: 1, url: 'http://127.0.0.1:10599/mcp', token: TOKEN },
    settings: {
      settings: { mcp: { enabled: true, token: 'b'.repeat(64) } },
      mobileLink: { enabled: true, port: 43123, directories: ['E:\\ws\\demo'], devices: [{ id: 'd1' }] },
    },
  });
  try {
    const launcherDir = path.join(root, 'app', 'Resources', 'app');
    fs.mkdirSync(launcherDir, { recursive: true });
    fs.writeFileSync(path.join(launcherDir, 'startupLauncher.exe'), '');
    const cfg = discoverConfig({ dir: dataDir });
    assert.equal(cfg.url, 'http://127.0.0.1:10599/mcp');
    assert.equal(cfg.token, TOKEN);
    assert.equal(cfg.source, 'runtime');
    assert.equal(cfg.enabled, true);
    assert.match(cfg.launcherPath, /startupLauncher\.exe$/);
    assert.deepEqual(cfg.mobileLink, {
      enabled: true,
      port: 43123,
      directories: ['E:\\ws\\demo'],
      devices: 1,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('discoverConfig 在运行时文件缺失时回退到 settings.json', () => {
  const { root, dataDir } = makeDataDir({
    settings: { settings: { mcp: { enabled: false, token: TOKEN } } },
  });
  try {
    const cfg = discoverConfig({ dir: dataDir });
    assert.equal(cfg.url, DEFAULT_URL);
    assert.equal(cfg.token, TOKEN);
    assert.equal(cfg.source, 'settings');
    assert.equal(cfg.enabled, false);
    assert.equal(cfg.launcherPath, '');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('discoverConfig 不存在的目录返回空凭证且不抛错', () => {
  const cfg = discoverConfig({ dir: path.join(os.tmpdir(), `musedeck-missing-${Date.now()}`) });
  assert.equal(cfg.token, '');
  assert.equal(cfg.source, 'none');
  assert.equal(cfg.enabled, false);
});

test('parseSseMessages 解析多事件与多行 data', () => {
  const messages = parseSseMessages(
    'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\n'
    + ': keepalive\n\n'
    + 'data: {"a":\ndata: 2}\n\n'
    + 'data: not-json\n\n',
  );
  assert.deepEqual(messages, [
    { jsonrpc: '2.0', id: 1, result: { ok: true } },
    { a: 2 },
  ]);
});

test('ToonflowMcpClient 完成握手、携带会话头并解析工具结果', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, body });
    if (body.method === 'initialize') {
      return sseReply(
        [{ jsonrpc: '2.0', id: body.id, result: { serverInfo: { name: 'toonflow' } } }],
        { 'mcp-session-id': 'sess-1' },
      );
    }
    if (body.method === 'notifications/initialized') {
      return new Response('', { status: 202 });
    }
    if (body.method === 'tools/list') {
      return sseReply([{ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'getAppState' }] } }]);
    }
    if (body.method === 'tools/call') {
      return sseReply([{
        jsonrpc: '2.0',
        id: body.id,
        result: { content: [{ type: 'text', text: JSON.stringify({ connections: [] }) }] },
      }]);
    }
    throw new Error(`unexpected ${body.method}`);
  };

  const client = new ToonflowMcpClient({ url: 'http://127.0.0.1:10588/mcp', token: TOKEN, fetchImpl });
  await client.initialize();
  assert.equal(client.sessionId, 'sess-1');
  const tools = await client.listTools();
  assert.equal(tools.length, 1);
  const state = await client.getAppState();
  assert.deepEqual(state, { connections: [] });

  assert.equal(calls[0].headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(calls[0].headers['Mcp-Session-Id'], undefined);
  const listCall = calls.find((c) => c.body.method === 'tools/list');
  assert.equal(listCall.headers['Mcp-Session-Id'], 'sess-1');
  const toolCall = calls.find((c) => c.body.method === 'tools/call');
  assert.equal(toolCall.body.params.name, 'getAppState');
});

test('ToonflowMcpClient 会话过期时自动重新握手并重试一次', async () => {
  let initCount = 0;
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'initialize') {
      initCount += 1;
      return sseReply(
        [{ jsonrpc: '2.0', id: body.id, result: {} }],
        { 'mcp-session-id': `sess-${initCount}` },
      );
    }
    if (body.method === 'notifications/initialized') return new Response('', { status: 202 });
    if (body.method === 'tools/list') {
      if (init.headers['Mcp-Session-Id'] === 'sess-1') return new Response('expired', { status: 404 });
      return sseReply([{ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'ls' }] } }]);
    }
    throw new Error(`unexpected ${body.method}`);
  };

  const client = new ToonflowMcpClient({ token: TOKEN, fetchImpl });
  await client.initialize();
  const tools = await client.listTools();
  assert.equal(initCount, 2);
  assert.equal(client.sessionId, 'sess-2');
  assert.equal(tools[0].name, 'ls');
});

test('ToonflowMcpClient 在工具返回 isError 时抛出服务端文本', async () => {
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'initialize') {
      return sseReply([{ jsonrpc: '2.0', id: body.id, result: {} }], { 'mcp-session-id': 's1' });
    }
    if (body.method === 'notifications/initialized') return new Response('', { status: 202 });
    return sseReply([{
      jsonrpc: '2.0',
      id: body.id,
      result: { isError: true, content: [{ type: 'text', text: '请先打开 Toonflow 桌面或网页' }] },
    }]);
  };
  const client = new ToonflowMcpClient({ token: TOKEN, fetchImpl });
  await assert.rejects(() => client.callTool('openProject', { args: {} }), /请先打开 Toonflow 桌面或网页/);
});

test('ToonflowMcpClient 拒绝过短的凭证', () => {
  assert.throws(() => new ToonflowMcpClient({ token: 'short' }), /访问凭证/);
});

test('buildStatus 汇总连接、页面与项目列表', async () => {
  const client = {
    getAppState: async () => ({
      connections: [{
        id: 'conn-1',
        state: {
          panel: 'canvas',
          directory: 'E:\\ws\\demo',
          canvasId: '画布1.json',
          projectList: [{ directory: 'E:\\ws\\demo', name: '演示项目' }],
        },
      }],
    }),
  };
  const status = await buildStatus({
    client,
    config: { dataDir: 'd', url: DEFAULT_URL, token: TOKEN, enabled: true, launcherPath: '', mobileLink: null },
  });
  assert.equal(status.connected, true);
  assert.equal(status.pageConnected, true);
  assert.equal(status.panel, 'canvas');
  assert.equal(status.directory, 'E:\\ws\\demo');
  assert.equal(status.canvasId, '画布1.json');
  assert.deepEqual(status.projects, [{ directory: 'E:\\ws\\demo', name: '演示项目' }]);

  const home = await buildStatus({
    client: { getAppState: async () => ({ connections: [{ id: 'c', state: { panel: 'home', projectList: [] } }] }) },
    config: { dataDir: 'd', url: DEFAULT_URL, token: TOKEN, enabled: true, launcherPath: '', mobileLink: null },
  });
  assert.equal(home.connected, true);
  assert.equal(home.pageConnected, false);

  const failed = await buildStatus({
    client: { getAppState: async () => { throw new Error('boom'); } },
    config: { dataDir: 'd', url: DEFAULT_URL, token: TOKEN, enabled: true, launcherPath: '', mobileLink: null },
  });
  assert.equal(failed.connected, false);
  assert.equal(failed.error, 'boom');
});

test('buildStatus 优先内嵌视图连接，避免宿主 home 连接误报', async () => {
  const state = {
    connections: [
      { id: 'host', state: { panel: 'home', projectList: [] } },
      { id: 'view', state: { panel: 'canvas', directory: 'E:\\ws\\demo', canvasId: '画布1.json', projectList: [] } },
    ],
  };
  const status = await buildStatus({
    client: { getAppState: async () => state },
    config: { dataDir: 'd', url: DEFAULT_URL, token: TOKEN, enabled: true, launcherPath: '', mobileLink: null },
    preferConnectionId: 'view',
  });
  assert.equal(status.connected, true);
  assert.equal(status.pageConnected, true);
  assert.equal(status.connectionId, 'view');
  assert.equal(status.panel, 'canvas');
  assert.equal(status.directory, 'E:\\ws\\demo');
  assert.equal(status.canvasId, '画布1.json');

  // Passing an already-fetched state avoids a second getAppState round-trip.
  let calls = 0;
  const viaState = await buildStatus({
    client: { getAppState: async () => { calls += 1; return state; } },
    config: { dataDir: 'd', url: DEFAULT_URL, token: TOKEN, enabled: true, launcherPath: '', mobileLink: null },
    state,
    preferConnectionId: 'view',
  });
  assert.equal(calls, 0);
  assert.equal(viaState.connectionId, 'view');
  assert.equal(viaState.pageConnected, true);
});

test('toonflow IPC 契约校验参数类型', () => {
  assert.deepEqual(validateIpcArgs('toonflow:status', []), []);
  assert.deepEqual(validateIpcArgs('toonflow:connect', []), []);
  assert.deepEqual(validateIpcArgs('toonflow:workspace-open', []), []);
  assert.deepEqual(validateIpcArgs('toonflow:open-studio', ['trumanMap']), ['trumanMap']);
  assert.deepEqual(validateIpcArgs('toonflow:open-studio', ['']), ['']);
  assert.throws(() => validateIpcArgs('toonflow:open-studio', []), /缺少第 1 个参数/);
  assert.throws(() => validateIpcArgs('toonflow:open-studio', [123]), /应为 string/);
  assert.deepEqual(validateIpcArgs('toonflow:tools', [[{ tool: 'getAppState', arguments: {} }]]), [[{ tool: 'getAppState', arguments: {} }]]);
  assert.deepEqual(
    validateIpcArgs('toonflow:tools', [[{ tool: 'importMuseMedia', arguments: {} }], { turnMedia: [{ src: 'musedeck-media://media/a.webp' }] }]),
    [[{ tool: 'importMuseMedia', arguments: {} }], { turnMedia: [{ src: 'musedeck-media://media/a.webp' }] }],
  );
  assert.throws(() => validateIpcArgs('toonflow:tools', [[], 'bad-context']), /第 2 个参数应为 object/);
  assert.deepEqual(validateIpcArgs('toonflow:open-project', ['E:\\ws\\demo']), ['E:\\ws\\demo']);
  assert.deepEqual(validateIpcArgs('toonflow:canvas', ['E:\\ws\\demo', '']), ['E:\\ws\\demo', '']);
  assert.deepEqual(validateIpcArgs('toonflow:canvas', ['E:\\ws\\demo', null]), ['E:\\ws\\demo', null]);
  assert.throws(() => validateIpcArgs('toonflow:open-project', [123]), /应为 string/);
  assert.throws(() => validateIpcArgs('toonflow:canvas', []), /缺少第 1 个参数/);
  assert.throws(() => validateIpcArgs('toonflow:tools', ['not-an-array']), /应为 object\[\]/);
  assert.throws(() => validateIpcArgs('series:catalog', []), /未注册的 IPC 通道/);
});

test('readDesktopRuntime 读取宿主端口，webUrlFor 回退默认端口', () => {
  const { root, dataDir } = makeDataDir();
  try {
    assert.equal(readDesktopRuntime(dataDir), null);
    assert.equal(webUrlFor(dataDir), 'http://127.0.0.1:56484/');
    fs.writeFileSync(path.join(dataDir, 'desktopRuntime.json'), JSON.stringify({ pid: 4321, port: 56500 }));
    assert.deepEqual(readDesktopRuntime(dataDir), { pid: 4321, port: 56500 });
    assert.equal(webUrlFor(dataDir), 'http://127.0.0.1:56500/');
    // Real install layout: stable/data -> stable/app/Resources/desktopRuntime.json
    const resourcesDir = path.join(root, 'app', 'Resources');
    fs.mkdirSync(resourcesDir, { recursive: true });
    fs.writeFileSync(path.join(resourcesDir, 'desktopRuntime.json'), JSON.stringify({ pid: 9001, port: 56600 }));
    assert.deepEqual(readDesktopRuntime(dataDir), { pid: 9001, port: 56600 });
    assert.equal(webUrlFor(dataDir), 'http://127.0.0.1:56600/');
    fs.writeFileSync(path.join(dataDir, 'desktopRuntime.json'), '{broken');
    assert.deepEqual(readDesktopRuntime(dataDir), { pid: 9001, port: 56600 });
    fs.rmSync(path.join(resourcesDir, 'desktopRuntime.json'));
    assert.equal(readDesktopRuntime(dataDir), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('pickConnection 优先已打开项目，否则回退首个连接', () => {
  const state = {
    connections: [
      { id: 'home', state: { panel: 'home' } },
      { id: 'proj', state: { panel: 'canvas', directory: 'E:\\ws\\demo' } },
    ],
  };
  assert.equal(pickConnection(state).id, 'proj');
  assert.equal(pickConnection(state, 'E:\\ws\\other').id, 'proj');
  assert.equal(pickConnection({ connections: [{ id: 'home', state: { panel: 'home' } }] }).id, 'home');
  assert.equal(pickConnection({ connections: [] }), null);
  assert.equal(pickConnection(null), null);

  // The embedded workbench connection wins over the host's hidden page.
  const twoPages = {
    connections: [
      { id: 'host', state: { panel: 'canvas', directory: 'E:\\ws\\old' } },
      { id: 'view', state: { panel: 'home' } },
    ],
  };
  assert.equal(pickConnection(twoPages, '', 'view').id, 'view');
  assert.equal(pickConnection(twoPages, '', 'gone').id, 'host');
  assert.equal(pickConnection(twoPages, 'E:\\ws\\old', 'view').id, 'host');
});

test('buildToolCall 自动补全 target 并保留显式参数', () => {
  const tools = [
    { name: 'addNode', inputSchema: { type: 'object', properties: { target: {}, args: {} } } },
    { name: 'openProject', inputSchema: { type: 'object', properties: { target: {}, args: {} } } },
    { name: 'getSettings', inputSchema: { type: 'object', properties: { target: {}, args: {} } } },
    { name: 'plainTool', inputSchema: { type: 'object', properties: { args: {} } } },
  ];
  const state = {
    connections: [
      { id: 'c1', state: { panel: 'canvas', directory: 'E:\\ws\\demo', canvasId: '画布1.json' } },
    ],
  };
  const add = buildToolCall('addNode', { type: 'image', position: { x: 1, y: 2 } }, { tools, state });
  assert.equal(add.name, 'addNode');
  assert.deepEqual(add.args, {
    target: { connectionId: 'c1', directory: 'E:\\ws\\demo' },
    args: { type: 'image', position: { x: 1, y: 2 } },
  });

  const open = buildToolCall('openProject', { target: { directory: 'E:\\ws\\other' }, args: { directory: 'E:\\ws\\other' } }, { tools, state });
  assert.deepEqual(open.args, {
    target: { connectionId: 'c1' },
    args: { directory: 'E:\\ws\\other' },
  });

  const plain = buildToolCall('plainTool', { foo: 1 }, { tools, state });
  assert.deepEqual(plain.args, { args: { foo: 1 } });

  // preferConnectionId routes openProject (and the follow-up canvas tools) to
  // the embedded workbench instead of the host's hidden page.
  const twoPages = {
    connections: [
      { id: 'host', state: { panel: 'canvas', directory: 'E:\\ws\\old', canvasId: 'old.json' } },
      { id: 'view', state: { panel: 'canvas', directory: 'E:\\ws\\demo', canvasId: '画布1.json' } },
    ],
  };
  const openView = buildToolCall('openProject', { directory: 'E:\\ws\\other' }, { tools, state: twoPages, preferConnectionId: 'view' });
  assert.deepEqual(openView.args, { target: { connectionId: 'view' }, args: { directory: 'E:\\ws\\other' } });
  const addView = buildToolCall('addNode', { type: 'image' }, { tools, state: twoPages, preferConnectionId: 'view' });
  assert.deepEqual(addView.args, {
    target: { connectionId: 'view', directory: 'E:\\ws\\demo' },
    args: { type: 'image' },
  });

  assert.throws(() => buildToolCall('', {}, { tools, state }), /缺少 Toonflow 工具名/);
  assert.throws(() => buildToolCall('nope', {}, { tools, state }), /未知的 Toonflow 工具/);
  assert.throws(() => buildToolCall('addNode', {}, { tools, state: { connections: [] } }), /页面尚未连接/);
});
