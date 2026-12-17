'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { summarizeMediaReadiness } = require('./toonflowGuide');
const { contentTypeFor, mediaFilenameFromUrl, mediaUrlFor } = require('./mediaProtocol');

// Built-in node kinds. Type IDs carry Toonflow's runtime prefix; available
// types are read from the live canvas before creating a node, so a renamed or
// future prefix still resolves as long as the bare name matches.
const MEDIA_KINDS = {
  image: { type: 'remote-imageGenerationNode', label: '图片生成', generateTool: 'node:generateImage', media: true },
  video: { type: 'remote-videoGenerationNode', label: '视频生成', generateTool: 'node:generateVideo', media: true },
  audio: { type: 'remote-audioGenerationNode', label: '音频生成', generateTool: 'node:generateAudio', media: true },
  text: { type: 'remote-textNode', label: '文本', generateTool: '', media: false },
};

// Asset nodes hold existing media files (Muse-generated images/videos/audio)
// inside the Toonflow workspace; their outputs feed generation nodes as
// {{ref N}} references without needing any Toonflow media provider.
const ASSET_KINDS = {
  image: { type: 'remote-imageNode', label: '图片素材', setTool: 'node:setImage', outputHandle: 'image' },
  video: { type: 'remote-videoNode', label: '视频素材', setTool: 'node:setVideo', outputHandle: 'video' },
  audio: { type: 'remote-audioNode', label: '音频素材', setTool: 'node:setAudio', outputHandle: 'audio' },
};

const KIND_BY_EXT = {
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.webp': 'image', '.gif': 'image',
  '.mp4': 'video', '.webm': 'video', '.mov': 'video',
  '.mp3': 'audio', '.wav': 'audio', '.m4a': 'audio', '.ogg': 'audio', '.aac': 'audio', '.flac': 'audio',
};

const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
const SAFE_FILE_RE = /^[A-Za-z0-9._-]{1,160}$/;

function kindForFile(name) {
  return KIND_BY_EXT[path.extname(String(name || '')).toLowerCase()] || '';
}

function sanitizeFileName(value) {
  const base = path.basename(String(value || '').replace(/\\/g, '/')).replace(/[^A-Za-z0-9._\-\u4e00-\u9fff]/g, '_').replace(/^\.+/, '');
  return base.slice(0, 120);
}

// Recent media saved from Muse replies (newest first). Only files that the
// media protocol can serve are listed, so `src` can be passed straight back.
function listMuseMedia(mediaDir, limit = 8) {
  const dir = String(mediaDir || '').trim();
  if (!dir) return [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const items = [];
  for (const entry of entries) {
    if (!entry || !entry.isFile()) continue;
    const name = String(entry.name || '');
    if (!SAFE_FILE_RE.test(name) || name.includes('..')) continue;
    const kind = kindForFile(name);
    if (!kind) continue;
    let stat = null;
    try { stat = fs.statSync(path.join(dir, name)); } catch { continue; }
    items.push({
      file: name,
      src: mediaUrlFor(name),
      kind,
      mimeType: contentTypeFor(name),
      size: stat.size,
      mtime: Math.round(stat.mtimeMs),
    });
  }
  items.sort((a, b) => b.mtime - a.mtime || a.file.localeCompare(b.file));
  const max = Math.max(1, Math.min(50, Math.floor(Number(limit)) || 8));
  return items.slice(0, max);
}

function resolveMuseMedia(args, { mediaDir = '', turnMedia = [] } = {}) {
  const dir = String(mediaDir || '').trim();
  if (!dir) throw new Error('Muse 媒体目录不可用，无法导入 Muse 生成的媒体');
  const recent = listMuseMedia(dir, 200);
  const byFile = new Map(recent.map((item) => [item.file, item]));
  const requested = typeof args.src === 'string' && args.src.trim()
    ? args.src.trim()
    : (typeof args.file === 'string' && args.file.trim()
      ? args.file.trim()
      : (typeof args.media === 'string' && args.media.trim() ? args.media.trim() : ''));
  if (requested) {
    let name = mediaFilenameFromUrl(requested);
    if (!name && SAFE_FILE_RE.test(requested) && !requested.includes('..')) name = requested;
    const hit = name ? byFile.get(name) : null;
    if (!hit) {
      const names = recent.slice(0, 8).map((item) => item.file).join('、') || '无';
      throw new Error(`找不到 Muse 媒体：${requested.slice(0, 120)}；最近可用：${names}`);
    }
    return hit;
  }
  const rawIndex = args.mediaIndex === undefined || args.mediaIndex === null || args.mediaIndex === ''
    ? NaN
    : Number(args.mediaIndex);
  if (Number.isFinite(rawIndex)) {
    const index = Math.floor(rawIndex);
    if (index < 0 || index >= recent.length) {
      throw new Error(`mediaIndex 超出范围：最近 Muse 媒体共 ${recent.length} 个（0 为最新）`);
    }
    return recent[index];
  }
  const kindFilter = ['image', 'video', 'audio'].includes(String(args.kind || '').trim().toLowerCase())
    ? String(args.kind).trim().toLowerCase()
    : '';
  const matchesKind = (item) => !kindFilter || item.kind === kindFilter;
  const turnItems = (Array.isArray(turnMedia) ? turnMedia : [])
    .map((item) => {
      const src = item && typeof item.src === 'string' ? item.src : '';
      const name = mediaFilenameFromUrl(src);
      return name ? byFile.get(name) || null : null;
    })
    .filter((item) => item && matchesKind(item));
  if (turnItems.length) return turnItems[0];
  const recentMatch = recent.find(matchesKind);
  if (recentMatch) return recentMatch;
  if (kindFilter) {
    const count = recent.filter(matchesKind).length;
    throw new Error(`Muse 媒体目录里还没有 ${kindFilter} 类型的媒体（共 ${recent.length} 个，${kindFilter} 0 个）：请先在对话中让 Muse 生成${kindFilter === 'image' ? '图片' : kindFilter === 'video' ? '视频' : '音频'}`);
  }
  throw new Error('Muse 媒体目录里还没有图片/视频/音频：请先在对话中让 Muse 生成媒体');
}

function messageOf(err) {
  return String((err && err.message) || err || '未知错误').slice(0, 400);
}

function normalizeKind(value) {
  const key = String(value || '').trim().toLowerCase();
  return MEDIA_KINDS[key] ? key : '';
}

function inferKindFromType(type) {
  const value = String(type || '');
  if (/imageGenerationNode/i.test(value)) return 'image';
  if (/videoGenerationNode/i.test(value)) return 'video';
  if (/audioGenerationNode/i.test(value)) return 'audio';
  if (/textNode/i.test(value)) return 'text';
  return '';
}

function typeName(entry) {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object') return String(entry.type || entry.id || entry.name || '');
  return '';
}

function typeLabel(entry, fallback = '') {
  if (entry && typeof entry === 'object' && entry.label) return String(entry.label);
  return fallback;
}

function resolveNodeType(requested, available) {
  const wanted = String(requested || '').trim();
  if (!wanted) return '';
  const names = (Array.isArray(available) ? available : []).map(typeName).filter(Boolean);
  if (!names.length) return wanted;
  if (names.includes(wanted)) return wanted;
  const bare = wanted.replace(/^remote-/, '');
  const hit = names.find((name) => name.replace(/^remote-/, '') === bare);
  return hit || '';
}

function nodeDigest(node) {
  if (!node || typeof node !== 'object') return null;
  const digest = {
    id: node.id || node.nodeId || '',
    label: node.label || node.name || '',
    type: node.type || '',
  };
  if (node.position && typeof node.position === 'object') digest.position = node.position;
  return digest;
}

function nextPosition(nodes) {
  const list = Array.isArray(nodes) ? nodes : [];
  const xs = [];
  const ys = [];
  for (const node of list) {
    const x = Number(node && node.position && node.position.x);
    const y = Number(node && node.position && node.position.y);
    if (Number.isFinite(x)) xs.push(x);
    if (Number.isFinite(y)) ys.push(y);
  }
  if (!xs.length) return { x: 120, y: 120 };
  return { x: Math.max(...xs) + 380, y: Math.min(...ys) };
}

async function readMediaReadiness(call) {
  let settings = null;
  let providers = null;
  const errors = [];
  try {
    settings = await call('getSettings', {});
  } catch (err) {
    errors.push(`getSettings: ${messageOf(err)}`);
  }
  try {
    providers = await call('appOperation', { name: 'listMediaProviders', parameters: {} });
  } catch (err) {
    errors.push(`listMediaProviders: ${messageOf(err)}`);
  }
  if (!settings && !providers) {
    return {
      ready: false,
      source: 'unknown',
      providers: [],
      hint: `无法读取 Toonflow 媒体供应商配置（${errors.join('；')}）；仍可用 Muse 出图/出片 + importMuseMedia 导入画布。`,
      museImport: {
        ready: true,
        tool: 'importMuseMedia',
        hint: 'Muse 在对话里出图/出片后，用 importMuseMedia 导入工作区并创建素材节点（不依赖 Toonflow 媒体供应商）。',
      },
    };
  }
  return summarizeMediaReadiness(settings, providers);
}

function createToonflowBridge({ call, sleep, now, preferConnectionId = '', mediaDir = '', turnMedia = [] } = {}) {
  if (typeof call !== 'function') throw new Error('createToonflowBridge 需要 call');
  const wait = typeof sleep === 'function' ? sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const clock = typeof now === 'function' ? now : () => Date.now();
  const preferred = String(preferConnectionId || '');
  const museMediaDir = String(mediaDir || '');
  const currentTurnMedia = Array.isArray(turnMedia) ? turnMedia : [];

  async function museStatus(rawArgs = {}) {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
    const state = await call('getAppState', {});
    const connections = Array.isArray(state && state.connections) ? state.connections : [];
    const conn = (preferred && connections.find((entry) => entry && entry.id === preferred))
      || connections.find((entry) => entry && entry.state && entry.state.directory)
      || connections.find((entry) => entry && entry.id)
      || null;
    const connState = (conn && conn.state) || {};
    const directory = typeof connState.directory === 'string' ? connState.directory : '';
    const requestedCanvas = typeof args.canvasId === 'string' && args.canvasId.trim() ? args.canvasId.trim() : '';
    const out = {
      connectionId: conn ? conn.id : '',
      connections: connections.length,
      panel: connState.panel || '',
      directory,
      canvasId: connState.canvasId || '',
      projects: (Array.isArray(connState.projectList) ? connState.projectList : []).slice(0, 20)
        .map((project) => ({ name: project.name || '', directory: project.directory || '' })),
      canvases: [],
      availableNodeTypes: [],
      canvas: null,
      nodes: [],
      media: null,
      museMedia: { total: 0, recent: [] },
    };
    if (directory) {
      try {
        const overview = await call('getCanvas', {
          include: ['canvases', 'nodeTypes'],
          limit: 100,
          ...(requestedCanvas ? { canvasId: requestedCanvas } : {}),
        });
        if (overview && typeof overview === 'object') {
          out.canvasId = overview.canvasId || overview.id || out.canvasId;
          out.canvas = {
            nodeCount: Number(overview.nodeCount) || 0,
            edgeCount: Number(overview.edgeCount) || 0,
            viewport: overview.viewport || null,
          };
          out.canvases = (Array.isArray(overview.canvases) ? overview.canvases : [])
            .map((canvas) => ({ id: canvas.id || '', name: canvas.name || '' }));
          out.availableNodeTypes = (Array.isArray(overview.availableNodeTypes) ? overview.availableNodeTypes : [])
            .map((entry) => ({ type: typeName(entry), label: typeLabel(entry) }))
            .filter((entry) => entry.type);
          out.canvasHasMore = Boolean(overview.hasMore);
        }
      } catch (err) {
        out.canvasError = messageOf(err);
      }
      if (args.includeNodes !== false && out.canvasId) {
        try {
          const found = await call('findCanvasNodes', {
            limit: 100,
            ...(out.canvasId ? { canvasId: out.canvasId } : {}),
          });
          const nodes = Array.isArray(found && found.nodes) ? found.nodes : [];
          out.nodes = nodes.slice(0, 60).map(nodeDigest).filter(Boolean);
          out.nodeTotal = Number(found && found.totalNodes) || nodes.length;
          out.nodesHasMore = Boolean(found && found.hasMore) || nodes.length > 60;
        } catch (err) {
          out.nodesError = messageOf(err);
        }
      }
    }
    const allMuseMedia = listMuseMedia(museMediaDir, 500);
    out.museMedia = {
      total: allMuseMedia.length,
      recent: allMuseMedia.slice(0, 8).map(({ file, src, kind, mimeType, size, mtime }) => ({
        file, src, kind, mimeType, size, mtime,
      })),
    };
    out.media = await readMediaReadiness(call);
    return out;
  }

  async function resolvePosition(args, canvasId) {
    if (args.position && typeof args.position === 'object'
      && Number.isFinite(Number(args.position.x)) && Number.isFinite(Number(args.position.y))) {
      return { x: Number(args.position.x), y: Number(args.position.y) };
    }
    let nodes = [];
    try {
      const found = await call('findCanvasNodes', { limit: 100, ...(canvasId ? { canvasId } : {}) });
      nodes = Array.isArray(found && found.nodes) ? found.nodes : [];
    } catch {
      // fall back to the default slot
    }
    // findCanvasNodes omits positions; read them via getCanvasNodes so new
    // nodes are laid out next to existing ones instead of stacking at 120,120.
    const hasPosition = (node) => Boolean(node && node.position
      && Number.isFinite(Number(node.position.x)) && Number.isFinite(Number(node.position.y)));
    if (nodes.length && nodes.some((node) => !hasPosition(node))) {
      const ids = nodes.map((node) => node && node.id).filter(Boolean).slice(0, 20);
      if (ids.length) {
        try {
          const detailed = await call('getCanvasNodes', {
            nodeIds: ids,
            fields: ['position'],
            ...(canvasId ? { canvasId } : {}),
          });
          const byId = new Map((Array.isArray(detailed && detailed.nodes) ? detailed.nodes : [])
            .map((node) => [node.id, node]));
          nodes = nodes.map((node) => {
            const hit = byId.get(node.id);
            return hit && hit.position ? { ...node, position: hit.position } : node;
          });
        } catch {
          // keep whatever positions findCanvasNodes returned
        }
      }
    }
    return nextPosition(nodes);
  }

  async function readCanvasOverview(canvasId) {
    let overview = null;
    try {
      overview = await call('getCanvas', {
        include: ['canvases', 'nodeTypes'],
        limit: 100,
        ...(canvasId ? { canvasId } : {}),
      });
    } catch {
      // Node type validation and auto-positioning are best-effort.
    }
    return overview;
  }

  async function addMediaNode(rawArgs = {}) {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
    const kindKey = normalizeKind(args.kind);
    const kind = kindKey ? MEDIA_KINDS[kindKey] : null;
    const requestedType = String(args.type || (kind && kind.type) || '').trim();
    if (!requestedType) throw new Error('addMediaNode 需要 kind（text/image/video/audio）或 type');
    const canvasId = typeof args.canvasId === 'string' && args.canvasId.trim() ? args.canvasId.trim() : '';
    const overview = await readCanvasOverview(canvasId);
    const available = Array.isArray(overview && overview.availableNodeTypes) ? overview.availableNodeTypes : [];
    const type = resolveNodeType(requestedType, available);
    if (!type) {
      const names = available.map(typeName).filter(Boolean);
      throw new Error(`未知节点类型：${requestedType}${names.length ? `；可用类型：${names.join('、')}` : ''}`);
    }
    const resolvedKindKey = normalizeKind(args.kind) || inferKindFromType(type);
    const resolvedKind = resolvedKindKey ? MEDIA_KINDS[resolvedKindKey] : null;
    const position = await resolvePosition(args, canvasId);
    const label = String(args.label || (resolvedKind && resolvedKind.label) || '').trim()
      || typeLabel(available.find((entry) => typeName(entry) === type), '节点');
    const added = await call('addNode', {
      type,
      position,
      label,
      ...(canvasId ? { canvasId } : {}),
    });
    const node = (added && added.node) || added || {};
    const nodeId = String(node.id || '').trim();
    if (!nodeId) throw new Error('addNode 没有返回节点 ID');
    const result = {
      node: { id: nodeId, type: node.type || type, label: node.label || label, position: node.position || position },
      kind: resolvedKindKey,
    };
    const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
    if (prompt) {
      const tool = resolvedKindKey === 'text' ? 'node:setText' : (resolvedKind && resolvedKind.media ? 'node:setPrompt' : '');
      if (tool) {
        try {
          await call('nodeTools', {
            nodeId,
            name: tool,
            args: tool === 'node:setText' ? { text: prompt } : { prompt },
          });
          result.prompt = { set: true };
        } catch (err) {
          result.prompt = { set: false, error: messageOf(err) };
        }
      }
    }
    if (resolvedKind && resolvedKind.media) {
      let config = null;
      try {
        const current = await call('nodeTools', { nodeId, name: 'node:getConfig', args: {} });
        config = {
          current: current && current.config ? current.config : null,
          models: (current && Array.isArray(current.models)) ? current.models : [],
          ...(current && Array.isArray(current.ratios) ? { ratios: current.ratios } : {}),
          ...(current && Array.isArray(current.matchingModes) ? { matchingModes: current.matchingModes } : {}),
        };
      } catch (err) {
        config = { error: messageOf(err), current: null, models: [] };
      }
      if (args.config && typeof args.config === 'object' && !Array.isArray(args.config)) {
        try {
          await call('nodeTools', { nodeId, name: 'node:setConfig', args: args.config });
          const updated = await call('nodeTools', { nodeId, name: 'node:getConfig', args: {} });
          config = {
            ...(config || {}),
            current: updated && updated.config ? updated.config : (config && config.current) || null,
            models: (updated && Array.isArray(updated.models)) ? updated.models : (config && config.models) || [],
            updated: true,
          };
        } catch (err) {
          config = { ...(config || {}), updated: false, error: messageOf(err) };
        }
      }
      result.config = config;
      if (!config || !Array.isArray(config.models) || !config.models.length) {
        result.media = await readMediaReadiness(call);
      }
    }
    return result;
  }

  // Bring a Muse-generated image/video/audio into the Toonflow workspace as an
  // asset node (remote-imageNode etc.) so it sits on the canvas and can be
  // wired into generation nodes as {{ref N}} input, no media provider needed.
  async function importMuseMedia(rawArgs = {}) {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
    const media = resolveMuseMedia(args, { mediaDir: museMediaDir, turnMedia: currentTurnMedia });
    const actualKind = kindForFile(media.file) || media.kind;
    const requestedKind = String(args.kind || '').trim().toLowerCase();
    if (requestedKind && !ASSET_KINDS[requestedKind]) {
      throw new Error('importMuseMedia 的 kind 只能是 image / video / audio');
    }
    if (requestedKind && requestedKind !== actualKind) {
      throw new Error(`媒体 ${media.file} 实际是 ${actualKind}（${media.mimeType}），与 kind=${requestedKind} 不一致；请改用 kind:"${actualKind}"`);
    }
    const kindKey = actualKind;
    const asset = ASSET_KINDS[kindKey];
    if (!asset) throw new Error(`不支持的媒体类型：${media.file}`);
    let bytes;
    try {
      bytes = fs.readFileSync(path.join(museMediaDir, media.file));
    } catch (err) {
      throw new Error(`读取 Muse 媒体失败：${messageOf(err)}`);
    }
    if (!bytes.length) throw new Error(`Muse 媒体文件为空：${media.file}`);
    if (bytes.length > MAX_IMPORT_BYTES) {
      throw new Error(`媒体文件超过 20MB 上限（${bytes.length} 字节）：${media.file}`);
    }
    const ext = path.extname(media.file).toLowerCase() || '.bin';
    let fileName = sanitizeFileName(args.name || args.fileName || '');
    if (!fileName) fileName = sanitizeFileName(media.file) || `muse-${Date.now()}${ext}`;
    if (!path.extname(fileName)) fileName += ext;
    let targetPath = String(args.path || '').trim().replace(/\\/g, '/').replace(/^\.?\//, '');
    if (targetPath) {
      if (targetPath.endsWith('/')) targetPath += fileName;
      else if (!path.extname(targetPath)) targetPath = `${targetPath.replace(/\/+$/, '')}/${fileName}`;
    } else {
      targetPath = `assets/muse/${fileName}`;
    }
    const segments = targetPath.split('/');
    if (targetPath.length > 300 || segments.some((seg) => !seg || seg === '.' || seg === '..')) {
      throw new Error('path 必须是工作区内的相对文件路径（不能包含 .. 或空段）');
    }
    const canvasId = typeof args.canvasId === 'string' && args.canvasId.trim() ? args.canvasId.trim() : '';
    const overview = await readCanvasOverview(canvasId);
    const available = Array.isArray(overview && overview.availableNodeTypes) ? overview.availableNodeTypes : [];
    const type = resolveNodeType(asset.type, available);
    if (!type) {
      const names = available.map(typeName).filter(Boolean);
      throw new Error(`未知节点类型：${asset.type}${names.length ? `；可用类型：${names.join('、')}` : ''}`);
    }
    const position = await resolvePosition(args, canvasId);
    const parentDir = path.posix.dirname(targetPath);
    if (parentDir && parentDir !== '.') {
      try {
        await call('workspaceFiles', { action: 'mkdir', path: parentDir, recursive: true });
      } catch {
        // The folder may already exist; writeBinary below is the real check.
      }
    }
    await call('workspaceFiles', {
      action: 'writeBinary',
      path: targetPath,
      base64: bytes.toString('base64'),
      exclusive: false,
    });
    const baseLabel = path.basename(targetPath, path.extname(targetPath));
    const label = String(args.label || '').trim() || `${asset.label}：${baseLabel}`;
    const added = await call('addNode', {
      type,
      position,
      label,
      ...(canvasId ? { canvasId } : {}),
    });
    const node = (added && added.node) || added || {};
    const nodeId = String(node.id || '').trim();
    if (!nodeId) throw new Error('addNode 没有返回节点 ID');
    const output = await call('nodeTools', {
      nodeId,
      name: asset.setTool,
      args: { path: targetPath, mimeType: media.mimeType },
      ...(canvasId ? { canvasId } : {}),
    });
    const result = {
      node: { id: nodeId, type: node.type || type, label: node.label || label, position: node.position || position },
      kind: kindKey,
      media: {
        file: media.file,
        src: media.src,
        mimeType: media.mimeType,
        bytes: bytes.length,
        workspacePath: targetPath,
      },
      output,
    };
    const connectTargets = (Array.isArray(args.connectTo) ? args.connectTo : [args.connectTo])
      .map((value) => String(value || '').trim())
      .filter(Boolean)
      .slice(0, 12);
    if (connectTargets.length) {
      const targetHandle = String(args.targetHandle || 'in').trim() || 'in';
      const connections = connectTargets.map((target) => ({
        source: nodeId,
        sourceHandle: asset.outputHandle,
        target,
        targetHandle,
      }));
      try {
        result.connected = await call('connectNodes', { connections, ...(canvasId ? { canvasId } : {}) });
      } catch (err) {
        result.connectError = messageOf(err);
      }
    }
    return result;
  }

  async function generateNode(rawArgs = {}) {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
    const nodeId = String(args.nodeId || '').trim();
    if (!nodeId) throw new Error('generateNode 需要 nodeId');
    let nodeInfo = null;
    try {
      const info = await call('getCanvasNodes', { nodeIds: [nodeId], fields: ['label', 'type'] });
      nodeInfo = (info && Array.isArray(info.nodes) && info.nodes[0]) || null;
    } catch {
      // type fallback comes from args
    }
    const nodeType = String((nodeInfo && nodeInfo.type) || args.type || '');
    const kindKey = normalizeKind(args.kind) || inferKindFromType(nodeType);
    const kind = kindKey ? MEDIA_KINDS[kindKey] : null;
    if (!kind || !kind.generateTool) {
      throw new Error(`节点 ${nodeId} 不是可生成的图片/视频/音频节点${nodeType ? `（类型：${nodeType}）` : ''}`);
    }
    let promptInfo = null;
    let prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
    if (prompt) {
      try {
        await call('nodeTools', { nodeId, name: 'node:setPrompt', args: { prompt } });
        promptInfo = { set: true };
      } catch (err) {
        promptInfo = { set: false, error: messageOf(err) };
      }
    } else {
      try {
        const data = await call('getCanvasNodes', { nodeIds: [nodeId], fields: ['data'], dataKeys: ['prompt'] });
        const current = data && Array.isArray(data.nodes) && data.nodes[0] && data.nodes[0].data
          ? data.nodes[0].data.prompt
          : '';
        if (typeof current === 'string') prompt = current;
      } catch {
        // plan still carries an empty prompt
      }
    }
    let config = null;
    try {
      const current = await call('nodeTools', { nodeId, name: 'node:getConfig', args: {} });
      config = {
        current: current && current.config ? current.config : null,
        models: (current && Array.isArray(current.models)) ? current.models : [],
        ...(current && Array.isArray(current.ratios) ? { ratios: current.ratios } : {}),
        ...(current && Array.isArray(current.matchingModes) ? { matchingModes: current.matchingModes } : {}),
      };
    } catch (err) {
      config = { error: messageOf(err), current: null, models: [] };
    }
    if (args.config && typeof args.config === 'object' && !Array.isArray(args.config)) {
      try {
        await call('nodeTools', { nodeId, name: 'node:setConfig', args: args.config });
        const updated = await call('nodeTools', { nodeId, name: 'node:getConfig', args: {} });
        config = {
          ...(config || {}),
          current: updated && updated.config ? updated.config : (config && config.current) || null,
          models: (updated && Array.isArray(updated.models)) ? updated.models : (config && config.models) || [],
          updated: true,
        };
      } catch (err) {
        config = { ...(config || {}), updated: false, error: messageOf(err) };
      }
    }
    const plan = {
      nodeId,
      kind: kindKey,
      label: (nodeInfo && nodeInfo.label) || '',
      generateTool: kind.generateTool,
      prompt,
      config: config ? config.current : null,
      models: config ? config.models : [],
      ...(config && config.ratios ? { ratios: config.ratios } : {}),
      ...(config && config.matchingModes ? { matchingModes: config.matchingModes } : {}),
      modelReady: Boolean(config && config.current && config.current.modelId),
      ...(promptInfo && promptInfo.set === false ? { promptError: promptInfo.error } : {}),
      ...(config && config.error ? { configError: config.error } : {}),
    };
    if (args.approved !== true) {
      return {
        status: 'needs-approval',
        approved: false,
        plan,
        message: '生成会消耗算力：先把 plan 完整展示给用户并取得明确同意，再带 approved:true 调用 generateNode；用户未同意时不要生成。',
      };
    }
    if (config && config.updated === false && args.config) {
      throw new Error(`setConfig 失败：${config.error || '配置不合法'}`);
    }
    const startedAt = clock();
    const started = await call('nodeTools', { nodeId, name: kind.generateTool, args: {} });
    const defaultTimeout = kindKey === 'video' ? 420 : 180;
    const timeoutSec = Math.min(570, Math.max(1, Number(args.timeoutSec) || defaultTimeout));
    const pollMs = Math.min(10000, Math.max(50, Number(args.pollMs) || 1500));
    const deadline = startedAt + timeoutSec * 1000;
    let status = started && typeof started === 'object' && typeof started.status === 'string' ? started : null;
    let polls = 0;
    while (true) {
      polls += 1;
      const current = String((status && status.status) || '').toLowerCase();
      const terminal = current === 'succeeded' || current === 'failed' || current === 'cancelled'
        || (current === 'idle' && polls >= 3);
      if (terminal) {
        const waitedMs = Math.max(0, clock() - startedAt);
        const outputs = (status && status.outputs) || {};
        if (current === 'succeeded') return { status: 'succeeded', outputs, polls, waitedMs, plan };
        return {
          status: current || 'failed',
          error: (status && status.error) || (current === 'idle' ? '生成状态仍为空闲，请检查节点是否真正提交' : '生成失败'),
          outputs,
          polls,
          waitedMs,
          plan,
        };
      }
      if (clock() >= deadline) {
        return {
          status: current || 'running',
          timedOut: true,
          polls,
          waitedMs: Math.max(0, clock() - startedAt),
          outputs: (status && status.outputs) || {},
          plan,
          message: '仍在生成：稍后用 nodeTools 的 node:getGenerationStatus 查询，或再调用 generateNode（approved:true）等待；不要重复提交生成。',
        };
      }
      await wait(pollMs);
      try {
        status = await call('nodeTools', { nodeId, name: 'node:getGenerationStatus', args: {} });
      } catch (err) {
        status = { status: 'unknown', error: messageOf(err) };
      }
    }
  }

  return { museStatus, addMediaNode, importMuseMedia, generateNode };
}

module.exports = {
  ASSET_KINDS,
  MEDIA_KINDS,
  createToonflowBridge,
  inferKindFromType,
  kindForFile,
  listMuseMedia,
  nextPosition,
  resolveMuseMedia,
  resolveNodeType,
};
