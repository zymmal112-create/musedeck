(function exposeCanvasLib(root) {
  'use strict';

  const MAX_REFS = 8;
  const MAX_PROMPT = 6000;
  const MAX_NODES = 200;
  const MAX_NODE_MEDIA = 24;
  const MIN_SCALE = 0.2;
  const MAX_SCALE = 2.5;
  const LOCAL_MEDIA_RE = /^musedeck-media:\/\/media\/[A-Za-z0-9._-]{1,160}$/i;
  const NODE_KINDS = ['image', 'video', 'text', 'asset'];
  const ASPECT_VALUES = ['auto', '1:1', '16:9', '9:16', '4:3', '3:4'];
  const DURATION_VALUES = ['auto', '5', '10'];
  const DEFAULT_NODE_SIZES = {
    image: { w: 320, h: 400 },
    video: { w: 320, h: 430 },
    text: { w: 300, h: 280 },
    asset: { w: 320, h: 320 },
  };

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function clampScale(scale) {
    const value = Number(scale);
    if (!Number.isFinite(value) || value <= 0) return 1;
    return clamp(value, MIN_SCALE, MAX_SCALE);
  }

  function normalizeNodeKind(kind) {
    return NODE_KINDS.includes(kind) ? kind : 'image';
  }

  function normalizeOutput(kind, raw) {
    const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const aspect = ASPECT_VALUES.includes(input.aspect) ? input.aspect : 'auto';
    const durationRaw = input.duration === undefined || input.duration === null ? '' : String(input.duration);
    const duration = normalizeNodeKind(kind) === 'video' && DURATION_VALUES.includes(durationRaw) ? durationRaw : 'auto';
    return { aspect, duration };
  }

  // Zoom while keeping the world point under `anchor` (viewport coordinates)
  // fixed on screen.
  function zoomViewport(viewport, factor, anchor) {
    const current = viewport || {};
    const scale = clampScale(current.scale === undefined ? 1 : current.scale);
    const x = Number.isFinite(Number(current.x)) ? Number(current.x) : 0;
    const y = Number.isFinite(Number(current.y)) ? Number(current.y) : 0;
    const ratio = Number(factor);
    if (!Number.isFinite(ratio) || ratio <= 0) return { x, y, scale };
    const nextScale = clampScale(scale * ratio);
    if (nextScale === scale) return { x, y, scale };
    const ax = anchor && Number.isFinite(Number(anchor.x)) ? Number(anchor.x) : 0;
    const ay = anchor && Number.isFinite(Number(anchor.y)) ? Number(anchor.y) : 0;
    const worldX = (ax - x) / scale;
    const worldY = (ay - y) / scale;
    return {
      x: ax - worldX * nextScale,
      y: ay - worldY * nextScale,
      scale: nextScale,
    };
  }

  // Fit a set of world-space boxes into a viewport area. Returns null when
  // there is nothing to fit.
  function fitViewport(boxes, area, padding = 48) {
    const list = (Array.isArray(boxes) ? boxes : []).filter((box) => box
      && Number.isFinite(Number(box.x))
      && Number.isFinite(Number(box.y))
      && Number.isFinite(Number(box.w))
      && Number.isFinite(Number(box.h))
      && Number(box.w) > 0
      && Number(box.h) > 0);
    if (!list.length || !area || !(Number(area.w) > 0) || !(Number(area.h) > 0)) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const box of list) {
      minX = Math.min(minX, Number(box.x));
      minY = Math.min(minY, Number(box.y));
      maxX = Math.max(maxX, Number(box.x) + Number(box.w));
      maxY = Math.max(maxY, Number(box.y) + Number(box.h));
    }
    const contentW = Math.max(1, maxX - minX);
    const contentH = Math.max(1, maxY - minY);
    const pad = Math.max(0, Number(padding) || 0);
    const width = Number(area.w);
    const height = Number(area.h);
    const usableW = Math.max(80, width - pad * 2);
    const usableH = Math.max(80, height - pad * 2);
    const scale = clampScale(Math.min(usableW / contentW, usableH / contentH, 1));
    const x = pad + (usableW - contentW * scale) / 2 - minX * scale;
    const y = pad + (usableH - contentH * scale) / 2 - minY * scale;
    return { x, y, scale };
  }

  function edgePath(x1, y1, x2, y2) {
    const dx = Math.max(48, Math.abs(x2 - x1) * 0.5);
    return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  }

  function edgeMidpoint(x1, y1, x2, y2) {
    return { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
  }

  function isLocalMediaUrl(value) {
    return typeof value === 'string' && LOCAL_MEDIA_RE.test(value) && !value.includes('..');
  }

  function isPlayableVideo(item) {
    if (!item || item.kind !== 'video' || item.posterOnly) return false;
    const src = typeof item.src === 'string' ? item.src : '';
    return /^(musedeck-media:\/\/|https?:\/\/)/i.test(src) && !/\.(webp|jpe?g|png|gif)(\?|#|$)/i.test(src);
  }

  // Generated media can be fed back into Muse as a reference only when a
  // local file exists (musedeck-media://...). Remote fallback URLs and
  // cover-only video records cannot be attached reliably.
  function mediaReferenceToken(item) {
    if (!item || typeof item !== 'object') return '';
    if (item.kind !== 'image' && item.kind !== 'video') return '';
    const src = typeof item.src === 'string' ? item.src : '';
    if (!isLocalMediaUrl(src)) return '';
    if (item.kind === 'video' && (item.posterOnly || !isPlayableVideo(item))) return '';
    return src;
  }

  function mediaDisplayName(item) {
    if (!item || typeof item !== 'object') return '生成媒体';
    if (item.name) return String(item.name);
    const src = typeof item.src === 'string' ? item.src : '';
    const tail = src.split('/').pop();
    return tail || (item.kind === 'video' ? '视频' : '图片');
  }

  function collectNodeReferences(node, edges, nodes) {
    const manualItems = (node && Array.isArray(node.references) ? node.references : [])
      .filter((ref) => ref && typeof ref.path === 'string' && ref.path)
      .map((ref) => ({
        source: 'manual',
        token: ref.path,
        name: ref.name || String(ref.path).split(/[\\/]/).pop() || '参考素材',
        kind: ref.kind === 'video' ? 'video' : 'image',
        size: Number(ref.size) || 0,
      }));
    const nodeMap = new Map((Array.isArray(nodes) ? nodes : []).map((entry) => [entry.id, entry]));
    const tokens = [];
    const seen = new Set();
    const addToken = (token) => {
      const key = String(token).toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      tokens.push(token);
      return true;
    };
    for (const item of manualItems) addToken(item.token);

    const linked = [];
    const textLinked = [];
    const incoming = (Array.isArray(edges) ? edges : []).filter((edge) => edge && node && edge.to === node.id);
    for (const edge of incoming) {
      const from = nodeMap.get(edge.from);
      if (!from) continue;
      if (normalizeNodeKind(from.kind) === 'text') {
        // Text nodes contribute their content to the downstream prompt rather
        // than becoming image/video attachments.
        const text = typeof from.text === 'string' ? from.text.trim() : '';
        textLinked.push({
          edgeId: edge.id,
          fromNodeId: from.id,
          fromTitle: from.title || '未命名文本',
          text,
          missing: !text,
        });
        continue;
      }
      const media = Array.isArray(from.media) ? from.media : [];
      const candidates = edge.fromMedia
        ? media.filter((item) => item && item.src === edge.fromMedia)
        : media;
      const refs = [];
      const seenEdge = new Set();
      for (const item of candidates) {
        const token = mediaReferenceToken(item);
        if (!token) continue;
        const key = token.toLowerCase();
        if (seenEdge.has(key)) continue;
        seenEdge.add(key);
        refs.push({
          token,
          name: mediaDisplayName(item),
          kind: item.kind === 'video' ? 'video' : 'image',
        });
        addToken(token);
      }
      linked.push({
        edgeId: edge.id,
        fromNodeId: from.id,
        fromTitle: from.title || '未命名节点',
        fromMedia: edge.fromMedia || '',
        refs,
        missing: refs.length === 0,
      });
    }
    return {
      manualItems,
      linked,
      textLinked,
      tokens,
      overflow: tokens.length > MAX_REFS,
      missingEdges: linked.filter((entry) => entry.missing),
      missingTextEdges: textLinked.filter((entry) => entry.missing),
    };
  }

  // Build the final Muse prompt from the node's own prompt, linked text nodes
  // and the node's output preferences. Always capped at MAX_PROMPT.
  function composeMusePrompt(node, info) {
    const kind = normalizeNodeKind(node && node.kind);
    const base = String((node && node.prompt) || '').replace(/\u0000/g, '').trim();
    const parts = [];
    if (base) parts.push(base);
    const textLinks = info && Array.isArray(info.textLinked) ? info.textLinked : [];
    for (const link of textLinks) {
      const content = String((link && link.text) || '').trim();
      if (!content) continue;
      const title = String((link && link.fromTitle) || '文本节点').trim() || '文本节点';
      parts.push(`【参考文本 · ${title}】\n${content}`);
    }
    const output = normalizeOutput(kind, node && node.output);
    const prefBits = [];
    if (output.aspect !== 'auto') prefBits.push(`画幅比例 ${output.aspect}`);
    if (kind === 'video' && output.duration !== 'auto') prefBits.push(`视频时长 ${output.duration} 秒`);
    if (prefBits.length) parts.push(`【输出要求】${prefBits.join('；')}`);
    const composed = parts.join('\n\n');
    return composed.length > MAX_PROMPT ? composed.slice(0, MAX_PROMPT) : composed;
  }

  // Layered left-to-right auto layout. Layers follow edge direction (longest
  // path from roots); cycles fall back to their processed predecessors and
  // are appended deterministically. Returns { [nodeId]: { x, y } }.
  function arrangeCanvas(nodes, edges, options = {}) {
    const list = (Array.isArray(nodes) ? nodes : []).filter((node) => node && node.id);
    if (!list.length) return {};
    const gapX = Number.isFinite(Number(options.gapX)) ? Number(options.gapX) : 96;
    const gapY = Number.isFinite(Number(options.gapY)) ? Number(options.gapY) : 36;
    const sizeOf = typeof options.sizeOf === 'function' ? options.sizeOf : null;
    const ids = new Set(list.map((node) => node.id));
    const nodeById = new Map(list.map((node) => [node.id, node]));
    const indegree = new Map();
    const outgoing = new Map();
    const incoming = new Map();
    for (const node of list) {
      indegree.set(node.id, 0);
      outgoing.set(node.id, []);
      incoming.set(node.id, []);
    }
    const seen = new Set();
    for (const edge of Array.isArray(edges) ? edges : []) {
      if (!edge || !ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to) continue;
      const key = `${edge.from}|${edge.to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      outgoing.get(edge.from).push(edge.to);
      incoming.get(edge.to).push(edge.from);
      indegree.set(edge.to, indegree.get(edge.to) + 1);
    }
    const layer = new Map();
    for (const node of list) layer.set(node.id, 0);
    const queue = list.filter((node) => indegree.get(node.id) === 0).map((node) => node.id);
    const processed = [];
    const processedSet = new Set();
    while (queue.length) {
      const id = queue.shift();
      processed.push(id);
      processedSet.add(id);
      for (const to of outgoing.get(id)) {
        layer.set(to, Math.max(layer.get(to), layer.get(id) + 1));
        indegree.set(to, indegree.get(to) - 1);
        if (indegree.get(to) === 0) queue.push(to);
      }
    }
    const remaining = list.map((node) => node.id).filter((id) => !processedSet.has(id));
    for (const id of remaining) {
      const ready = incoming.get(id).filter((pred) => processedSet.has(pred));
      const base = ready.length ? Math.max(...ready.map((pred) => layer.get(pred) + 1)) : 0;
      layer.set(id, Math.max(layer.get(id), base));
      processed.push(id);
      processedSet.add(id);
    }
    const byLayer = new Map();
    for (const node of list) {
      const level = layer.get(node.id) || 0;
      if (!byLayer.has(level)) byLayer.set(level, []);
      byLayer.get(level).push(node);
    }
    const columns = Array.from(byLayer.keys()).sort((a, b) => a - b);
    const positions = {};
    let cursorX = 0;
    for (const level of columns) {
      const column = byLayer.get(level).sort((a, b) => (
        (Number(a.y) || 0) - (Number(b.y) || 0)
        || (Number(a.x) || 0) - (Number(b.x) || 0)
        || String(a.id).localeCompare(String(b.id))
      ));
      let cursorY = 0;
      let columnWidth = 0;
      for (const node of column) {
        const fallback = DEFAULT_NODE_SIZES[normalizeNodeKind(node.kind)] || DEFAULT_NODE_SIZES.image;
        const size = (sizeOf && sizeOf(node)) || {};
        const width = Math.max(120, Number(size.w) || fallback.w);
        const height = Math.max(60, Number(size.h) || fallback.h);
        positions[node.id] = { x: Math.round(cursorX), y: Math.round(cursorY) };
        cursorY += height + gapY;
        columnWidth = Math.max(columnWidth, width);
      }
      cursorX += columnWidth + gapX;
    }
    return positions;
  }

  // Alignment snapping for a dragged box against other node boxes. Returns
  // the offset to apply plus the world coordinates of the guide lines.
  function snapToBoxes(box, others, options = {}) {
    const threshold = Number.isFinite(Number(options.threshold)) ? Number(options.threshold) : 6;
    if (!box) return { dx: 0, dy: 0, guideV: null, guideH: null };
    const xs = [box.x, box.x + box.w / 2, box.x + box.w];
    const ys = [box.y, box.y + box.h / 2, box.y + box.h];
    let bestDx = null;
    let guideV = null;
    let bestDy = null;
    let guideH = null;
    for (const other of Array.isArray(others) ? others : []) {
      if (!other) continue;
      const oxs = [other.x, other.x + other.w / 2, other.x + other.w];
      const oys = [other.y, other.y + other.h / 2, other.y + other.h];
      for (const x of xs) {
        for (const ox of oxs) {
          const delta = ox - x;
          if (Math.abs(delta) <= threshold && (bestDx === null || Math.abs(delta) < Math.abs(bestDx))) {
            bestDx = delta;
            guideV = ox;
          }
        }
      }
      for (const y of ys) {
        for (const oy of oys) {
          const delta = oy - y;
          if (Math.abs(delta) <= threshold && (bestDy === null || Math.abs(delta) < Math.abs(bestDy))) {
            bestDy = delta;
            guideH = oy;
          }
        }
      }
    }
    return { dx: bestDx || 0, dy: bestDy || 0, guideV, guideH };
  }

  function searchNodes(nodes, query) {
    const list = (Array.isArray(nodes) ? nodes : []).filter((node) => node && node.id);
    const q = String(query || '').trim().toLowerCase();
    if (!q) return list;
    return list.filter((node) => [node.title, node.prompt, node.text]
      .some((value) => String(value || '').toLowerCase().includes(q)));
  }

  // JSON snapshot undo/redo stack. Snapshots are serialized so later in-place
  // mutations can never leak into stored history entries.
  class CanvasHistory {
    constructor(limit = 80) {
      const cap = Math.round(Number(limit));
      this.limit = Number.isFinite(cap) && cap > 0 ? cap : 80;
      this.past = [];
      this.future = [];
    }

    push(snapshot) {
      let serialized;
      try {
        serialized = JSON.stringify(snapshot);
      } catch {
        return false;
      }
      if (!serialized) return false;
      this.past.push(serialized);
      while (this.past.length > this.limit) this.past.shift();
      this.future = [];
      return true;
    }

    canUndo() {
      return this.past.length > 0;
    }

    canRedo() {
      return this.future.length > 0;
    }

    undo(current) {
      if (!this.past.length) return null;
      this.future.push(JSON.stringify(current));
      const previous = this.past.pop();
      return JSON.parse(previous);
    }

    redo(current) {
      if (!this.future.length) return null;
      this.past.push(JSON.stringify(current));
      while (this.past.length > this.limit) this.past.shift();
      const next = this.future.pop();
      return JSON.parse(next);
    }

    clear() {
      this.past = [];
      this.future = [];
    }
  }

  function pickDefaultAccountId(accounts, runtime) {
    const list = (Array.isArray(accounts) ? accounts : []).filter((account) => account && account.kind !== 'agent');
    const map = runtime && typeof runtime === 'object' ? runtime : {};
    const open = list.find((account) => map[account.id] && map[account.id].state !== 'sleeping');
    const chosen = open || list[0] || null;
    return chosen ? chosen.id : '';
  }

  const api = {
    MAX_REFS,
    MAX_PROMPT,
    MAX_NODES,
    MAX_NODE_MEDIA,
    MIN_SCALE,
    MAX_SCALE,
    NODE_KINDS,
    ASPECT_VALUES,
    DURATION_VALUES,
    DEFAULT_NODE_SIZES,
    clampScale,
    normalizeNodeKind,
    normalizeOutput,
    zoomViewport,
    fitViewport,
    edgePath,
    edgeMidpoint,
    isLocalMediaUrl,
    isPlayableVideo,
    mediaReferenceToken,
    mediaDisplayName,
    collectNodeReferences,
    composeMusePrompt,
    arrangeCanvas,
    snapToBoxes,
    searchNodes,
    CanvasHistory,
    pickDefaultAccountId,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.MuseDeckCanvasLib = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
