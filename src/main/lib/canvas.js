'use strict';

const path = require('node:path');
const { JsonStore } = require('./store');
const { mediaUrlFor, mediaFilenameFromUrl } = require('./mediaProtocol');

const CANVAS_VERSION = 2;
const MAX_NODES = 200;
const MAX_EDGES = 500;
const MAX_PROMPT = 6000;
const MAX_REFS = 8;
const MAX_NODE_MEDIA = 24;
const MAX_TEXT = 200000;
const MAX_TITLE = 60;
const MAX_ERROR = 500;
const MAX_MEDIA_URL = 2000;
const MIN_SCALE = 0.2;
const MAX_SCALE = 2.5;
const WORLD_LIMIT = 200000;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const NODE_KINDS = Object.freeze(['image', 'video', 'text', 'asset']);
const ASPECT_VALUES = Object.freeze(['auto', '1:1', '16:9', '9:16', '4:3', '3:4']);
const DURATION_VALUES = Object.freeze(['auto', '5', '10']);

function normalizeNodeKind(value) {
  return NODE_KINDS.includes(value) ? value : 'image';
}

function normalizeOutput(kind, raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const aspect = ASPECT_VALUES.includes(input.aspect) ? input.aspect : 'auto';
  const durationRaw = input.duration === undefined || input.duration === null ? '' : String(input.duration);
  const duration = kind === 'video' && DURATION_VALUES.includes(durationRaw) ? durationRaw : 'auto';
  return { aspect, duration };
}

function emptyCanvas() {
  return {
    version: CANVAS_VERSION,
    viewport: { x: 0, y: 0, scale: 1 },
    nodes: [],
    edges: [],
  };
}

function cleanString(value, max) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/\u0000/g, '').slice(0, max);
}

function cleanTitle(value, max = MAX_TITLE) {
  return cleanString(value, max * 2).replace(/\s+/g, ' ').trim().slice(0, max);
}

function finiteNumber(value, fallback, min, max) {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function safeMediaUrl(value) {
  const raw = cleanString(value, MAX_MEDIA_URL + 1).trim();
  if (!raw) return '';
  if (/^musedeck-media:\/\//i.test(raw)) {
    const name = mediaFilenameFromUrl(raw);
    return name ? mediaUrlFor(name) : '';
  }
  if (/^https?:\/\//i.test(raw)) return raw.length <= MAX_MEDIA_URL ? raw : '';
  return '';
}

function looksLikeCoverOnlyVideoSrc(src) {
  return /\.(webp|jpe?g|png|gif)(\?|#|$)/i.test(String(src || ''));
}

function normalizeMediaItem(item) {
  if (!item || typeof item !== 'object') return null;
  const kind = item.kind === 'video' ? 'video' : item.kind === 'image' ? 'image' : '';
  if (!kind) return null;
  const src = safeMediaUrl(item.src);
  const poster = safeMediaUrl(item.poster || item.thumb || '');
  const coverOnly = kind === 'video' && (Boolean(item.posterOnly) || !src || looksLikeCoverOnlyVideoSrc(src));
  const out = { kind };
  if (kind === 'image') {
    if (!src) return null;
    out.src = src;
    if (poster) out.poster = poster;
  } else {
    if (coverOnly) {
      out.posterOnly = true;
      const cover = poster || (src && looksLikeCoverOnlyVideoSrc(src) ? src : '');
      if (!cover) return null;
      out.poster = cover;
    } else {
      out.src = src;
      if (poster) out.poster = poster;
    }
  }
  const name = cleanTitle(item.name, 160);
  if (name) out.name = name;
  const width = finiteNumber(item.width, 0, 0, 100000);
  const height = finiteNumber(item.height, 0, 0, 100000);
  if (width > 0) out.width = Math.round(width);
  if (height > 0) out.height = Math.round(height);
  const duration = finiteNumber(item.duration, 0, 0, 86400);
  if (duration > 0) out.duration = duration;
  return out;
}

function referenceKind(pathToken) {
  const lower = String(pathToken || '').toLowerCase();
  if (/\.(png|jpe?g|webp|gif|bmp|avif)$/.test(lower)) return 'image';
  if (/\.(mp4|mov|webm|mkv|m4v|avi)$/.test(lower)) return 'video';
  return '';
}

function normalizeReference(ref) {
  if (!ref || typeof ref !== 'object') return null;
  const rawPath = cleanString(ref.path, 1200).trim();
  if (!rawPath) return null;
  const isMediaUrl = /^musedeck-media:\/\//i.test(rawPath);
  let token = rawPath;
  if (isMediaUrl) {
    const name = mediaFilenameFromUrl(rawPath);
    if (!name) return null;
    token = mediaUrlFor(name);
  } else if (!path.isAbsolute(rawPath)) {
    return null;
  }
  const derivedName = isMediaUrl
    ? mediaFilenameFromUrl(token)
    : (path.basename(token) || token);
  const kind = ref.kind === 'video' || ref.kind === 'image' ? ref.kind : (referenceKind(derivedName) || 'image');
  return {
    path: token,
    name: cleanTitle(ref.name, 160) || cleanTitle(derivedName, 160) || '参考素材',
    size: Math.round(finiteNumber(ref.size, 0, 0, 4 * 1024 * 1024 * 1024)),
    kind,
  };
}

function normalizeNode(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanString(raw.id, 80).trim();
  if (!ID_RE.test(id)) return null;
  const references = [];
  if (Array.isArray(raw.references)) {
    const seen = new Set();
    for (const entry of raw.references) {
      if (references.length >= MAX_REFS) break;
      const ref = normalizeReference(entry);
      if (!ref) continue;
      const key = ref.path.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      references.push(ref);
    }
  }
  const media = [];
  if (Array.isArray(raw.media)) {
    for (const entry of raw.media) {
      if (media.length >= MAX_NODE_MEDIA) break;
      const item = normalizeMediaItem(entry);
      if (item) media.push(item);
    }
  }
  const status = raw.status === 'done' || raw.status === 'error' ? raw.status : 'idle';
  const error = status === 'error' ? cleanString(raw.error, MAX_ERROR).trim() : '';
  const kind = normalizeNodeKind(raw.kind);
  return {
    id,
    kind,
    title: cleanTitle(raw.title, MAX_TITLE),
    x: Math.round(finiteNumber(raw.x, 0, -WORLD_LIMIT, WORLD_LIMIT)),
    y: Math.round(finiteNumber(raw.y, 0, -WORLD_LIMIT, WORLD_LIMIT)),
    prompt: cleanString(raw.prompt, MAX_PROMPT),
    accountId: cleanString(raw.accountId, 80).trim(),
    output: normalizeOutput(kind, raw.output),
    collapsed: raw.collapsed === true,
    references,
    status,
    error,
    text: cleanString(raw.text, MAX_TEXT),
    media,
    createdAt: Math.round(finiteNumber(raw.createdAt, 0, 0, 1e15)),
    updatedAt: Math.round(finiteNumber(raw.updatedAt, 0, 0, 1e15)),
  };
}

function normalizeEdge(raw, nodeIds, seenKeys) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanString(raw.id, 80).trim();
  const from = cleanString(raw.from, 80).trim();
  const to = cleanString(raw.to, 80).trim();
  if (!ID_RE.test(id) || !nodeIds.has(from) || !nodeIds.has(to) || from === to) return null;
  const fromMedia = safeMediaUrl(raw.fromMedia || '');
  const key = `${from}|${to}|${fromMedia.toLowerCase()}`;
  if (seenKeys.has(key)) return null;
  seenKeys.add(key);
  return { id, from, to, ...(fromMedia ? { fromMedia } : {}) };
}

function normalizeCanvas(input) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const viewportRaw = raw.viewport && typeof raw.viewport === 'object' ? raw.viewport : {};
  const viewport = {
    x: Math.round(finiteNumber(viewportRaw.x, 0, -1e6, 1e6)),
    y: Math.round(finiteNumber(viewportRaw.y, 0, -1e6, 1e6)),
    scale: finiteNumber(viewportRaw.scale, 1, MIN_SCALE, MAX_SCALE),
  };
  const nodes = [];
  const nodeIds = new Set();
  if (Array.isArray(raw.nodes)) {
    for (const entry of raw.nodes) {
      if (nodes.length >= MAX_NODES) break;
      const node = normalizeNode(entry);
      if (!node || nodeIds.has(node.id)) continue;
      nodeIds.add(node.id);
      nodes.push(node);
    }
  }
  const edges = [];
  const seenKeys = new Set();
  const seenEdgeIds = new Set();
  if (Array.isArray(raw.edges)) {
    for (const entry of raw.edges) {
      if (edges.length >= MAX_EDGES) break;
      const edge = normalizeEdge(entry, nodeIds, seenKeys);
      if (!edge || seenEdgeIds.has(edge.id)) continue;
      seenEdgeIds.add(edge.id);
      edges.push(edge);
    }
  }
  return { version: CANVAS_VERSION, viewport, nodes, edges };
}

class CanvasStore {
  constructor(filePath) {
    this.store = new JsonStore(filePath, {
      defaults: emptyCanvas(),
      normalize: normalizeCanvas,
    });
  }

  load() {
    return this.store.load();
  }

  save(data) {
    const normalized = normalizeCanvas(data);
    this.store.save(normalized);
    return normalized;
  }
}

module.exports = {
  CANVAS_VERSION,
  MAX_NODES,
  MAX_EDGES,
  MAX_PROMPT,
  MAX_REFS,
  MAX_NODE_MEDIA,
  MAX_TEXT,
  MIN_SCALE,
  MAX_SCALE,
  NODE_KINDS,
  ASPECT_VALUES,
  DURATION_VALUES,
  normalizeNodeKind,
  normalizeOutput,
  emptyCanvas,
  normalizeCanvas,
  CanvasStore,
};
