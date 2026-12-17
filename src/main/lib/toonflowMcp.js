'use strict';

/**
 * Minimal client for Toonflow's official local MCP server (Streamable HTTP).
 * Pure Node (no Electron imports) so every part is unit-testable.
 *
 * Config discovery order:
 *   1. <data>/mcpRuntime<port>.json  { pid, url, token }  (written while MCP is on)
 *   2. <data>/settings.json          settings.mcp { enabled, token }
 * Default data dir: %LOCALAPPDATA%\local.toonflow.desktop\stable\data
 */

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_URL = 'http://127.0.0.1:10588/mcp';
const DATA_SUBDIR = ['local.toonflow.desktop', 'stable', 'data'];

function toonflowDataDir(env = process.env) {
  if (env.MUSEDECK_TOONFLOW_DATA_DIR) return env.MUSEDECK_TOONFLOW_DATA_DIR;
  const local = env.LOCALAPPDATA || '';
  if (!local) return '';
  return path.join(local, ...DATA_SUBDIR);
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function launcherPathFor(dataDir) {
  if (!dataDir) return '';
  const candidate = path.join(dataDir, '..', 'app', 'Resources', 'app', 'startupLauncher.exe');
  return fs.existsSync(candidate) ? candidate : '';
}

/** Read the running desktop host descriptor: { pid, port }. Never throws. */
function readDesktopRuntime(dataDir) {
  if (!dataDir) return null;
  // The electrobun host writes it next to Resources (stable/app/Resources);
  // older builds / tests may place it directly in the data directory.
  const candidates = [
    path.join(dataDir, '..', 'app', 'Resources', 'desktopRuntime.json'),
    path.join(dataDir, 'desktopRuntime.json'),
  ];
  let runtime = null;
  for (const file of candidates) {
    runtime = readJsonSafe(file);
    if (runtime && typeof runtime === 'object') break;
  }
  if (!runtime || typeof runtime !== 'object') return null;
  const port = Number(runtime.port);
  const pid = Number(runtime.pid);
  if (!Number.isFinite(port) || port <= 0) return null;
  return { pid: Number.isFinite(pid) && pid > 0 ? pid : 0, port };
}

/** Web workspace URL served by the desktop host (default 56484). */
function webUrlFor(dataDir, fallbackPort = 56484) {
  const runtime = readDesktopRuntime(dataDir);
  const port = runtime ? runtime.port : fallbackPort;
  return `http://127.0.0.1:${port}/`;
}

/**
 * Pick the connection a tool call should target. Precedence: explicit
 * directory match, then the page MuseDeck embeds (so the user actually sees
 * the work), then any connection with an open project, then the first one.
 */
function pickConnection(state, preferDirectory, preferConnectionId) {
  const connections = ((state && state.connections) || []).filter((c) => c && c.state);
  if (!connections.length) return null;
  if (preferDirectory) {
    const hit = connections.find((c) => c.state.directory === preferDirectory);
    if (hit) return hit;
  }
  if (preferConnectionId) {
    const hit = connections.find((c) => c.id === preferConnectionId);
    if (hit) return hit;
  }
  return connections.find((c) => c.state.directory) || connections[0];
}

/**
 * Normalize an agent-issued tool call into Toonflow's `{ target?, args }`
 * envelope. Agents write plain arguments (`{directory: "..."}`); the bridge
 * injects the live connectionId/workspace so agents never guess volatile IDs.
 */
function buildToolCall(toolName, rawArgs, { tools, state, preferConnectionId } = {}) {
  const name = String(toolName || '').trim();
  if (!name) throw new Error('缺少 Toonflow 工具名');
  const schema = Array.isArray(tools) ? tools.find((t) => t && t.name === name) : null;
  if (!schema) throw new Error(`未知的 Toonflow 工具：${name}`);
  const raw = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
  const needsTarget = Boolean(schema.inputSchema && schema.inputSchema.properties && schema.inputSchema.properties.target);
  let envelope;
  if (raw.target && typeof raw.target === 'object' && raw.args && typeof raw.args === 'object' && !Array.isArray(raw.args)) {
    envelope = { target: { ...raw.target }, args: raw.args };
  } else {
    envelope = { args: raw };
  }
  if (needsTarget) {
    const hint = envelope.target && typeof envelope.target.directory === 'string' ? envelope.target.directory : '';
    const conn = pickConnection(state, hint, preferConnectionId);
    if (!conn) throw new Error('Toonflow 页面尚未连接：请先打开 Toonflow 工作台');
    if (name === 'openProject') {
      envelope.target = { connectionId: conn.id };
    } else {
      const target = { ...(envelope.target || {}), connectionId: conn.id };
      if (!target.directory && conn.state && conn.state.directory) target.directory = conn.state.directory;
      envelope.target = target;
    }
  } else {
    delete envelope.target;
  }
  return { name, args: envelope };
}

function readMobileLink(settings) {
  const link = settings && settings.mobileLink;
  if (!link || typeof link !== 'object') return null;
  return {
    enabled: Boolean(link.enabled),
    port: Number.isFinite(Number(link.port)) ? Number(link.port) : 0,
    directories: Array.isArray(link.directories) ? link.directories.filter((d) => typeof d === 'string') : [],
    devices: Array.isArray(link.devices) ? link.devices.length : 0,
  };
}

/**
 * Pure discovery: never throws, never touches the network.
 * Returns { dataDir, url, token, source, enabled, launcherPath, mobileLink }.
 */
function discoverConfig({ env = process.env, dir } = {}) {
  const dataDir = dir || toonflowDataDir(env);
  const out = {
    dataDir,
    url: DEFAULT_URL,
    token: '',
    source: 'none',
    enabled: false,
    launcherPath: launcherPathFor(dataDir),
    mobileLink: null,
  };
  if (!dataDir || !fs.existsSync(dataDir)) return out;

  // Runtime files first: they carry the actual port (ranges after 10588 are possible).
  try {
    const runtimeFiles = fs.readdirSync(dataDir)
      .filter((name) => /^mcpRuntime\d*\.json$/.test(name))
      .sort((a, b) => (a === 'mcpRuntime10588.json' ? -1 : b === 'mcpRuntime10588.json' ? 1 : a.localeCompare(b)));
    for (const name of runtimeFiles) {
      const j = readJsonSafe(path.join(dataDir, name));
      if (j && typeof j.url === 'string' && typeof j.token === 'string' && j.token.length >= 32
        && /^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(j.url)) {
        out.url = j.url;
        out.token = j.token;
        out.source = 'runtime';
        out.enabled = true;
        break;
      }
    }
  } catch { /* ignore */ }

  const settings = readJsonSafe(path.join(dataDir, 'settings.json'));
  if (settings) {
    out.mobileLink = readMobileLink(settings);
    const mcp = settings.settings && settings.settings.mcp;
    if (mcp && typeof mcp.token === 'string' && mcp.token.length >= 32) {
      if (!out.token) {
        out.url = DEFAULT_URL;
        out.token = mcp.token;
        out.source = 'settings';
      }
      out.enabled = mcp.enabled === true;
    }
  }
  return out;
}

/** Parse an SSE response body into the JSON messages it carries. */
function parseSseMessages(text) {
  const messages = [];
  let data = [];
  const flush = () => {
    if (!data.length) return;
    const raw = data.join('\n');
    data = [];
    try { messages.push(JSON.parse(raw)); } catch { /* ignore non-JSON keepalives */ }
  };
  for (const line of String(text || '').split(/\r?\n/)) {
    if (line === '') { flush(); continue; }
    if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
  }
  flush();
  return messages;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class ToonflowMcpClient {
  constructor({ url = DEFAULT_URL, token, fetchImpl, timeoutMs = 15000, clientInfo } = {}) {
    if (!token || String(token).length < 32) throw new Error('未找到 Toonflow MCP 访问凭证（请确认 Toonflow 已开启 MCP）');
    this.url = url || DEFAULT_URL;
    this.token = String(token);
    this.fetchImpl = fetchImpl || globalThis.fetch;
    this.timeoutMs = timeoutMs;
    this.clientInfo = clientInfo || { name: 'musedeck', version: '1.0.0' };
    this.sessionId = '';
    this.nextId = 1;
  }

  async _post(body) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${this.token}`,
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    const init = { method: 'POST', headers, body: JSON.stringify(body) };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      init.signal = AbortSignal.timeout(this.timeoutMs);
    }
    const res = await this.fetchImpl(this.url, init);
    const session = res.headers && typeof res.headers.get === 'function' ? res.headers.get('mcp-session-id') : '';
    if (session) this.sessionId = session;
    const text = await res.text();
    return { status: res.status, text, contentType: (res.headers && res.headers.get && res.headers.get('content-type')) || '' };
  }

  _messagesOf(reply) {
    if (String(reply.contentType).includes('text/event-stream')) return parseSseMessages(reply.text);
    try { return [JSON.parse(reply.text)]; } catch { return []; }
  }

  /** Perform the MCP initialize handshake + initialized notification. */
  async initialize() {
    this.sessionId = '';
    const id = this.nextId++;
    const reply = await this._post({
      jsonrpc: '2.0',
      id,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: this.clientInfo,
      },
    });
    if (reply.status < 200 || reply.status >= 300) throw new Error(`Toonflow MCP 握手失败（HTTP ${reply.status}）`);
    const msg = this._messagesOf(reply).find((m) => m && m.id === id);
    if (!msg || msg.error) throw new Error((msg && msg.error && msg.error.message) || 'Toonflow MCP 握手无响应');
    await this._post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return msg.result || {};
  }

  async _ensureSession() {
    if (this.sessionId) return;
    await this.initialize();
  }

  async _request(method, params, { retry = true } = {}) {
    await this._ensureSession();
    const id = this.nextId++;
    const body = { jsonrpc: '2.0', id, method };
    if (params !== undefined) body.params = params;
    const reply = await this._post(body);
    // Expired/unknown session: re-handshake once and retry.
    if (retry && (reply.status === 400 || reply.status === 404)) {
      this.sessionId = '';
      return this._request(method, params, { retry: false });
    }
    if (reply.status < 200 || reply.status >= 300) throw new Error(`Toonflow MCP 请求失败（HTTP ${reply.status}）`);
    const msg = this._messagesOf(reply).find((m) => m && (m.id === id || m.result !== undefined || m.error !== undefined));
    if (!msg) throw new Error('Toonflow MCP 无响应');
    if (msg.error) throw new Error(msg.error.message || 'Toonflow MCP 返回错误');
    return msg.result;
  }

  async listTools() {
    const result = await this._request('tools/list', {});
    return (result && Array.isArray(result.tools)) ? result.tools : [];
  }

  /** Call a tool. Throws on JSON-RPC error or tool-level isError. */
  async callTool(name, args = {}) {
    const result = await this._request('tools/call', { name, arguments: args });
    const content = (result && Array.isArray(result.content)) ? result.content : [];
    const text = content.map((part) => (part && typeof part.text === 'string' ? part.text : '')).join('\n').trim();
    if (result && result.isError) throw new Error(text || `Toonflow 工具 ${name} 执行失败`);
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = null; }
    }
    return { text, data };
  }

  async getAppState() {
    const { data } = await this.callTool('getAppState', {});
    if (!data || !Array.isArray(data.connections)) throw new Error('Toonflow getAppState 返回格式异常');
    return data;
  }

  _pickConnection(state, directory) {
    const connections = (state && state.connections) || [];
    if (!connections.length) return null;
    if (directory) {
      const hit = connections.find((c) => c && c.state && c.state.directory === directory);
      if (hit) return hit;
    }
    return connections[0];
  }

  /** Open a workspace in the connected Toonflow page, then wait until state reflects it. */
  async openProject(directory) {
    if (typeof directory !== 'string' || !directory.trim()) throw new Error('缺少项目目录');
    const before = await this.getAppState();
    const conn = this._pickConnection(before, '');
    if (!conn) throw new Error('Toonflow 页面未连接：请保持 Toonflow 窗口打开（最小化即可）');
    await this.callTool('openProject', { target: { connectionId: conn.id }, args: { directory } });
    for (let i = 0; i < 10; i += 1) {
      await delay(300);
      const state = await this.getAppState();
      const cur = this._pickConnection(state, '');
      if (cur && cur.state && cur.state.directory === directory) return { state, connectionId: cur.id };
    }
    return { state: await this.getAppState(), connectionId: conn.id };
  }

  /** Read the canvas overview plus the first page of nodes. */
  async readCanvas(directory, canvasId) {
    const state = await this.getAppState();
    const conn = this._pickConnection(state, directory);
    if (!conn) throw new Error('Toonflow 页面未连接：请保持 Toonflow 窗口打开（最小化即可）');
    const target = { connectionId: conn.id, directory };
    const args = canvasId ? { canvasId } : {};
    const overview = await this.callTool('getCanvas', { target, args });
    const canvas = overview.data || {};
    const resolvedId = canvas.canvasId || canvas.id || canvasId || '';
    let nodes = [];
    if (resolvedId) {
      try {
        const found = await this.callTool('findCanvasNodes', { target, args: { canvasId: resolvedId, limit: 100 } });
        nodes = (found.data && Array.isArray(found.data.nodes)) ? found.data.nodes : [];
      } catch { /* node listing is best-effort; overview still useful */ }
    }
    return { connectionId: conn.id, canvas, nodes };
  }
}

/**
 * Best-effort status snapshot. Never throws.
 */
async function buildStatus({ client, config, pageConnected, state, preferConnectionId } = {}) {
  const out = {
    dataDir: config.dataDir,
    url: config.url,
    tokenPresent: Boolean(config.token),
    enabled: Boolean(config.enabled),
    launcherPath: config.launcherPath,
    mobileLink: config.mobileLink,
    connected: false,
    pageConnected: Boolean(pageConnected),
    projects: [],
    error: '',
  };
  if (!client && !state) return out;
  try {
    const appState = state || await client.getAppState();
    const connections = ((appState && appState.connections) || []).filter((c) => c && c.state);
    // Prefer the embedded workbench connection; the host's hidden page often
    // sits on "home" and used to make status report pageConnected:false.
    const conn = (preferConnectionId && connections.find((c) => c.id === preferConnectionId))
      || pickConnection(appState, '', preferConnectionId)
      || (appState.connections || [])[0];
    out.connected = true;
    out.pageConnected = Boolean(conn && conn.state && conn.state.panel !== 'home' && conn.state.panel !== 'settings') || out.pageConnected;
    if (conn && conn.state) {
      out.connectionId = conn.id || '';
      out.panel = conn.state.panel || '';
      out.directory = conn.state.directory || '';
      out.canvasId = conn.state.canvasId || '';
      out.projects = Array.isArray(conn.state.projectList)
        ? conn.state.projectList.map((p) => ({ directory: p.directory, name: p.name }))
        : [];
    }
  } catch (err) {
    out.error = err && err.message ? err.message : String(err);
  }
  return out;
}

module.exports = {
  DEFAULT_URL,
  toonflowDataDir,
  discoverConfig,
  parseSseMessages,
  launcherPathFor,
  readDesktopRuntime,
  webUrlFor,
  pickConnection,
  buildToolCall,
  ToonflowMcpClient,
  buildStatus,
};
