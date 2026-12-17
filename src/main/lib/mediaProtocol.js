'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');

const MEDIA_SCHEME = 'musedeck-media';
const MEDIA_HOST = 'media';
const MEDIA_FILE_RE = /^[A-Za-z0-9._-]{1,160}$/;
const MIME_BY_EXT = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
};

function mediaUrlFor(filename) {
  const name = String(filename || '');
  if (!MEDIA_FILE_RE.test(name) || name.includes('..')) return '';
  return `${MEDIA_SCHEME}://${MEDIA_HOST}/${encodeURIComponent(name)}`;
}

function mediaFilenameFromUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return '';
  }
  if (parsed.protocol !== `${MEDIA_SCHEME}:`) return '';
  if (parsed.hostname !== MEDIA_HOST) return '';
  let name;
  try {
    name = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  } catch {
    return '';
  }
  if (!MEDIA_FILE_RE.test(name) || name.includes('..')) return '';
  return name;
}

function resolveMediaFile(mediaDir, url) {
  if (!mediaDir) return null;
  const name = mediaFilenameFromUrl(url);
  if (!name) return null;
  const root = path.resolve(mediaDir);
  const filePath = path.resolve(root, name);
  if (path.dirname(filePath) !== root) return null;
  return { name, filePath };
}

function contentTypeFor(name) {
  return MIME_BY_EXT[path.extname(String(name || '')).toLowerCase()] || 'application/octet-stream';
}

// <video> seeks with Range requests; answer 206 with a slice so controls work
// instead of forcing a full 200 response that Chromium cannot seek.
function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!match || !Number.isFinite(size) || size <= 0) return null;
  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return null;
  let start;
  let end;
  if (rawStart === '') {
    const suffix = Number(rawEnd);
    if (!Number.isInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? size - 1 : Number(rawEnd);
  }
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
  if (start < 0 || end < start || start >= size) return null;
  return { start, end: Math.min(end, size - 1) };
}

function fileResponse(resolved, request) {
  let stat;
  try {
    stat = fs.statSync(resolved.filePath);
  } catch {
    return new Response('Not Found', { status: 404 });
  }
  if (!stat.isFile()) return new Response('Not Found', { status: 404 });
  const headers = {
    'Content-Type': contentTypeFor(resolved.name),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };
  const wantsHead = String((request && request.method) || 'GET').toUpperCase() === 'HEAD';
  const range = wantsHead ? null : parseRange(request && request.headers && request.headers.get('Range'), stat.size);
  if (range) {
    headers['Content-Range'] = `bytes ${range.start}-${range.end}/${stat.size}`;
    headers['Content-Length'] = String(range.end - range.start + 1);
    const body = Readable.toWeb(fs.createReadStream(resolved.filePath, range));
    return new Response(body, { status: 206, headers });
  }
  headers['Content-Length'] = String(stat.size);
  const body = wantsHead ? null : Readable.toWeb(fs.createReadStream(resolved.filePath));
  return new Response(body, { status: 200, headers });
}

// Serves saved chat videos/images to the dashboard renderer via a privileged
// custom scheme so <video controls> can stream them with range requests.
function registerMediaProtocol({ protocol, mediaDir, logger }) {
  protocol.handle(MEDIA_SCHEME, async (request) => {
    try {
      const resolved = resolveMediaFile(mediaDir, request && request.url);
      if (!resolved) return new Response('Not Found', { status: 404 });
      return fileResponse(resolved, request);
    } catch (err) {
      if (logger) logger.warn('本地媒体读取失败', { error: err && err.message });
      return new Response('Not Found', { status: 404 });
    }
  });
}

module.exports = {
  MEDIA_SCHEME,
  MEDIA_HOST,
  MEDIA_FILE_RE,
  mediaUrlFor,
  mediaFilenameFromUrl,
  resolveMediaFile,
  contentTypeFor,
  parseRange,
  registerMediaProtocol,
};
