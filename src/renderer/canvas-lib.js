(function exposeCanvasLib(root) {
  'use strict';

  const MAX_REFS = 8;
  const MAX_PROMPT = 6000;
  const MIN_SCALE = 0.2;
  const MAX_SCALE = 2.5;
  const LOCAL_MEDIA_RE = /^musedeck-media:\/\/media\/[A-Za-z0-9._-]{1,160}$/i;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function clampScale(scale) {
    const value = Number(scale);
    if (!Number.isFinite(value) || value <= 0) return 1;
    return clamp(value, MIN_SCALE, MAX_SCALE);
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
    const incoming = (Array.isArray(edges) ? edges : []).filter((edge) => edge && node && edge.to === node.id);
    for (const edge of incoming) {
      const from = nodeMap.get(edge.from);
      if (!from) continue;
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
      tokens,
      overflow: tokens.length > MAX_REFS,
      missingEdges: linked.filter((entry) => entry.missing),
    };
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
    MIN_SCALE,
    MAX_SCALE,
    clampScale,
    zoomViewport,
    fitViewport,
    edgePath,
    edgeMidpoint,
    isLocalMediaUrl,
    isPlayableVideo,
    mediaReferenceToken,
    mediaDisplayName,
    collectNodeReferences,
    pickDefaultAccountId,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.MuseDeckCanvasLib = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
