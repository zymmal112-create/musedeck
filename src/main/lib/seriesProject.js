'use strict';

// Read-only projection of a short-drama project directory plus the one
// schema-validated sidecar that MuseDeck is allowed to write.
//
// Layout (all paths relative to the project root):
//   short-drama.json                 original project format (read only)
//   剧集/EPxxx/*.md                  five source documents (read only)
//   exchange/toonflow/inbox/         files written by MuseDeck for Toonflow
//   exchange/toonflow/outbox/        files exported by Toonflow or a human
//   .musedeck/state.json             sidecar owned by MuseDeck (single writer)
//
// Unknown IDs, malformed sidecars and out-of-root paths are rejected instead of
// being guessed.

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { getTrack, GATE_LABELS, normalizeRoleKey, normalizeTrackId } = require('./series');

const SIDECAR_REL = path.join('.musedeck', 'state.json');
const EXCHANGE_REL = path.join('exchange', 'toonflow');
const INBOX_REL = path.join(EXCHANGE_REL, 'inbox');
const OUTBOX_REL = path.join(EXCHANGE_REL, 'outbox');
const MAX_SIDECAR_BYTES = 2 * 1024 * 1024;
const MAX_INBOX_CONTENT = 200 * 1024;
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_REVIEWS = 300;
const MAX_ATTACHMENTS = 500;
const MAX_INBOX_LOG = 300;
const MAX_REVIEW_NOTE = 1000;
const MAX_GATE_NOTE = 300;

const DOC_NAMES = ['剧本.md', '视觉设定.md', '分镜.md', '图片提示词.md', '视频提示词.md'];
const EPISODE_DIR = '剧集';
const INBOX_EXT = new Set(['.md', '.txt', '.csv', '.json']);
const GATE_STATUSES = new Set(['pending', 'approved', 'changes']);
const VERDICTS = new Set(['pass', 'fail', 'changes']);
const TARGET_TYPES = new Set(['shot', 'asset', 'episode']);

function clampText(value, max) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim()
    .slice(0, max);
}

function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    let read = 0;
    while ((read = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(chunk.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function requireProjectDir(projectDir) {
  if (typeof projectDir !== 'string' || !projectDir.trim()) throw new Error('缺少项目目录');
  const resolved = path.resolve(projectDir.trim());
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error(`项目目录不存在：${resolved}`);
  }
  if (!stat.isDirectory()) throw new Error('项目路径不是目录');
  return resolved;
}

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function readJsonFile(filePath) {
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_SIDECAR_BYTES) throw new Error('JSON 文件过大');
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

function sendJsonAtomic(filePath, value) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
}

function listEpisodes(projectDir) {
  // defined before configureProject uses it at call time (function hoisting)
  const epRoot = path.join(projectDir, EPISODE_DIR);
  let entries = [];
  try {
    entries = fs.readdirSync(epRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && /^EP\d+$/i.test(entry.name))
    .map((entry) => entry.name.toUpperCase())
    .sort();
}

function parseShotIds(markdown) {
  const shots = [];
  const seen = new Set();
  const re = /^##\s+(SHOT-[A-Za-z0-9-]+)\s*(?:[·:：-]\s*(.*))?$/gm;
  let match;
  while ((match = re.exec(String(markdown || '')))) {
    const id = match[1].toUpperCase();
    if (seen.has(id)) continue;
    seen.add(id);
    shots.push({ id, title: clampText(match[2] || '', 80) });
  }
  return shots;
}

function parseAnchorIds(text) {
  const ids = new Set();
  const re = /\b((?:CHR|SCN|PROP|VOICE|IMG|MOTION)-[A-Za-z0-9-]+)\b/g;
  let match;
  while ((match = re.exec(String(text || '')))) ids.add(match[1].toUpperCase());
  return [...ids].sort();
}

function readEpisode(projectDir, episode) {
  const dir = path.join(projectDir, EPISODE_DIR, episode);
  const docs = {};
  for (const name of DOC_NAMES) {
    const filePath = path.join(dir, name);
    try {
      const stat = fs.statSync(filePath);
      if (stat.isFile()) docs[name] = { exists: true, size: stat.size, mtimeMs: stat.mtimeMs };
      else docs[name] = { exists: false };
    } catch {
      docs[name] = { exists: false };
    }
  }
  let shots = [];
  let anchors = [];
  try {
    shots = parseShotIds(fs.readFileSync(path.join(dir, '分镜.md'), 'utf8'));
  } catch { /* missing storyboard */ }
  for (const name of ['视觉设定.md', '图片提示词.md', '视频提示词.md']) {
    try {
      anchors.push(...parseAnchorIds(fs.readFileSync(path.join(dir, name), 'utf8')));
    } catch { /* missing doc */ }
  }
  return {
    episode,
    docs,
    shots,
    anchors: [...new Set(anchors)].sort(),
  };
}

// Read-only inspection used when registering a project and when refreshing the
// workbench. Never writes to the project.
function inspectProject(projectDirInput) {
  const projectDir = requireProjectDir(projectDirInput);
  const manifestPath = path.join(projectDir, 'short-drama.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('该目录不是 short-drama 项目：缺少 short-drama.json（可先用 short-drama 的 project_tool.py init 创建）');
  }
  let manifest;
  try {
    manifest = readJsonFile(manifestPath);
  } catch (err) {
    throw new Error(`short-drama.json 无法解析：${err.message}`);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('short-drama.json 格式无效');
  }
  const seriesId = clampText(manifest.project_id, 40) || `DIR-${sha256Buffer(Buffer.from(projectDir.toLowerCase())).slice(0, 10).toUpperCase()}`;
  const title = clampText(manifest.title, 80) || path.basename(projectDir);
  const format = manifest.format && typeof manifest.format === 'object' ? manifest.format : {};
  const episodes = listEpisodes(projectDir).map((episode) => readEpisode(projectDir, episode));
  const knownIds = new Set();
  for (const ep of episodes) {
    knownIds.add(ep.episode);
    for (const shot of ep.shots) knownIds.add(shot.id);
    for (const id of ep.anchors) knownIds.add(id);
  }
  const sidecarInfo = readSidecar(projectDir, { seriesId, trackId: '' });
  return {
    projectDir,
    seriesId,
    title,
    language: clampText(manifest.language, 20),
    format: {
      aspectRatio: clampText(format.aspect_ratio, 20),
      episodeCount: Number(format.episode_count) || episodes.length,
      targetSeconds: Number(format.target_seconds_per_episode) || 0,
      promptLanguage: clampText(format.prompt_language, 20),
    },
    episodes,
    knownIds: [...knownIds].sort(),
    sidecar: sidecarInfo.ok ? sidecarInfo.sidecar : null,
    sidecarError: sidecarInfo.ok ? '' : sidecarInfo.error,
    exchange: scanExchange(projectDir, sidecarInfo.ok ? sidecarInfo.sidecar : null),
  };
}

function defaultSidecar({ seriesId = '', trackId = 'motion_comic', activeEpisode = '' } = {}) {
  return {
    schemaVersion: 1,
    seriesId,
    trackId,
    activeEpisode,
    gates: {},
    reviews: [],
    selections: [],
    attachments: [],
    inboxLog: [],
  };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// Strict schema validation: anything unexpected means the sidecar is treated
// as corrupt so the caller can send it to manual confirmation instead of
// silently overwriting operator data.
function validateSidecar(raw) {
  if (!isPlainObject(raw)) return { ok: false, error: 'sidecar 不是对象' };
  if (raw.schemaVersion !== 1) return { ok: false, error: `不支持的 sidecar 版本：${raw.schemaVersion}` };
  if (typeof raw.seriesId !== 'string' || raw.seriesId.length > 40) return { ok: false, error: 'sidecar seriesId 无效' };
  if (typeof raw.trackId !== 'string' || raw.trackId.length > 40) return { ok: false, error: 'sidecar trackId 无效' };
  if (typeof raw.activeEpisode !== 'string' || raw.activeEpisode.length > 24) return { ok: false, error: 'sidecar activeEpisode 无效' };
  if (!isPlainObject(raw.gates)) return { ok: false, error: 'sidecar gates 无效' };
  for (const [key, gate] of Object.entries(raw.gates)) {
    if (!isPlainObject(gate) || !GATE_STATUSES.has(gate.status)) return { ok: false, error: `闸门状态无效：${key}` };
    if (typeof gate.note !== 'string' || gate.note.length > MAX_GATE_NOTE) return { ok: false, error: `闸门备注无效：${key}` };
    if (typeof gate.updatedAt !== 'string') return { ok: false, error: `闸门时间无效：${key}` };
  }
  for (const key of ['reviews', 'selections', 'attachments', 'inboxLog']) {
    if (!Array.isArray(raw[key])) return { ok: false, error: `sidecar ${key} 不是数组` };
  }
  if (raw.reviews.length > MAX_REVIEWS) return { ok: false, error: 'sidecar reviews 超出上限' };
  if (raw.attachments.length > MAX_ATTACHMENTS) return { ok: false, error: 'sidecar attachments 超出上限' };
  if (raw.inboxLog.length > MAX_INBOX_LOG) return { ok: false, error: 'sidecar inboxLog 超出上限' };
  for (const review of raw.reviews) {
    if (!isPlainObject(review) || typeof review.id !== 'string' || !VERDICTS.has(review.verdict)) return { ok: false, error: 'sidecar 审片记录无效' };
    if (typeof review.note !== 'string' || typeof review.episode !== 'string' || typeof review.shotId !== 'string') return { ok: false, error: 'sidecar 审片记录字段无效' };
  }
  for (const attachment of raw.attachments) {
    if (!isPlainObject(attachment) || typeof attachment.id !== 'string' || typeof attachment.file !== 'string' || typeof attachment.sha256 !== 'string') return { ok: false, error: 'sidecar 附件记录无效' };
    if (!TARGET_TYPES.has(attachment.targetType) || typeof attachment.targetId !== 'string') return { ok: false, error: 'sidecar 附件目标无效' };
  }
  for (const selection of raw.selections) {
    if (!isPlainObject(selection) || typeof selection.shotId !== 'string' || typeof selection.file !== 'string') return { ok: false, error: 'sidecar 选片记录无效' };
  }
  for (const item of raw.inboxLog) {
    if (!isPlainObject(item) || typeof item.name !== 'string' || typeof item.sha256 !== 'string') return { ok: false, error: 'sidecar inbox 记录无效' };
  }
  return { ok: true, sidecar: raw };
}

function sidecarPath(projectDir) {
  return path.join(projectDir, SIDECAR_REL);
}

function readSidecar(projectDir, defaults = {}) {
  const filePath = sidecarPath(projectDir);
  if (!fs.existsSync(filePath)) {
    return { ok: true, exists: false, sidecar: defaultSidecar(defaults) };
  }
  try {
    const raw = readJsonFile(filePath);
    const checked = validateSidecar(raw);
    if (!checked.ok) return { ok: false, exists: true, error: checked.error };
    return { ok: true, exists: true, sidecar: checked.sidecar };
  } catch (err) {
    return { ok: false, exists: true, error: `sidecar 解析失败：${err.message}` };
  }
}

function writeSidecar(projectDir, sidecar) {
  const checked = validateSidecar(sidecar);
  if (!checked.ok) throw new Error(`sidecar 校验失败：${checked.error}`);
  sendJsonAtomic(sidecarPath(projectDir), sidecar);
  return sidecar;
}

// Single mutation entry: every write re-reads the sidecar, refuses corrupt
// files instead of overwriting them, applies fn and validates before saving.
function mutateSidecar(projectDir, fn, defaults = {}) {
  const current = readSidecar(projectDir, defaults);
  if (!current.ok) {
    throw new Error(`${current.error}；为避免覆盖人工数据，请先手动修复或移走 .musedeck/state.json`);
  }
  const draft = JSON.parse(JSON.stringify(current.sidecar));
  const next = fn(draft) || draft;
  return writeSidecar(projectDir, next);
}

function humans(projectDir) {
  return requireProjectDir(projectDir);
}

function ensureSidecar(projectDir, defaults = {}) {
  const dir = humans(projectDir);
  const current = readSidecar(dir, defaults);
  if (!current.ok) {
    throw new Error(`${current.error}；为避免覆盖人工数据，请先手动修复或移走 .musedeck/state.json`);
  }
  if (!current.exists) {
    writeSidecar(dir, current.sidecar);
    return current.sidecar;
  }
  return current.sidecar;
}

// Creates the sidecar when missing and keeps only the thin routing fields
// (trackId / activeEpisode) in sync with the registry. Never touches an
// existing valid sidecar's gates / reviews / attachments.
function configureProject(projectDirInput, { seriesId = '', trackId = '', activeEpisode = '' } = {}) {
  const projectDir = humans(projectDirInput);
  const normalizedTrack = normalizeTrackId(trackId);
  const current = readSidecar(projectDir, { seriesId, trackId: normalizedTrack || 'motion_comic', activeEpisode });
  if (!current.ok) {
    throw new Error(`${current.error}；为避免覆盖人工数据，请先手动修复或移走 .musedeck/state.json`);
  }
  const epExists = activeEpisode && listEpisodes(projectDir).includes(activeEpisode);
  let changed = !current.exists;
  const next = current.sidecar;
  if (seriesId && !next.seriesId) { next.seriesId = clampText(seriesId, 40); changed = true; }
  if (normalizedTrack && next.trackId !== normalizedTrack) { next.trackId = normalizedTrack; changed = true; }
  if (epExists && next.activeEpisode !== activeEpisode) { next.activeEpisode = activeEpisode; changed = true; }
  if (next.activeEpisode && !listEpisodes(projectDir).includes(next.activeEpisode)) {
    next.activeEpisode = listEpisodes(projectDir)[0] || '';
    changed = true;
  }
  if (changed) writeSidecar(projectDir, next);
  return next;
}

function exchangePaths(projectDir) {
  return {
    root: path.join(projectDir, EXCHANGE_REL),
    inbox: path.join(projectDir, INBOX_REL),
    outbox: path.join(projectDir, OUTBOX_REL),
  };
}

function ensureExchangeDirs(projectDir) {
  const paths = exchangePaths(projectDir);
  fs.mkdirSync(paths.inbox, { recursive: true });
  fs.mkdirSync(paths.outbox, { recursive: true });
  const readme = path.join(paths.root, 'README.md');
  if (!fs.existsSync(readme)) {
    fs.writeFileSync(readme, [
      '# Toonflow exchange 文件桥',
      '',
      '- `inbox/`：MuseDeck 写入，交给 Toonflow 或人工在画布/预演中使用。',
      '- `outbox/`：Toonflow 或人工导出，MuseDeck 扫描后显示在“待归档”，由人确认挂接到镜号/资产。',
      '- 文件名以稳定 ID 开头：`SHOT-EP001-001_start.png`、`CHR-001_ref.png`、`EP001_export.mp4`。',
      '- 不自动逆向 Toonflow 工作区格式；本目录是唯一约定的交接点。',
      '',
    ].join('\n'), 'utf8');
  }
  return paths;
}

function safeInboxName(rawName) {
  const original = String(rawName || '').trim();
  if (!original || /[\\/]/.test(original) || original.includes('..')) throw new Error('文件名无效（不能包含路径分隔符或 ..）');
  const base = original
    .replace(/[:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base || base === '.' || base === '..' || base.startsWith('.')) throw new Error('文件名无效');
  const ext = path.extname(base).toLowerCase();
  if (!INBOX_EXT.has(ext)) throw new Error('inbox 仅支持 .md / .txt / .csv / .json 文本文件');
  if (base.length > 96) throw new Error('文件名过长（最多 96 字符）');
  return base;
}

function uniquePath(dir, name) {
  let candidate = path.join(dir, name);
  if (!fs.existsSync(candidate)) return candidate;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 2; i < 1000; i += 1) {
    candidate = path.join(dir, `${stem}-${i}${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  throw new Error('同名文件过多，无法写入');
}

function writeInboxFile(projectDirInput, { name, content } = {}) {
  const projectDir = humans(projectDirInput);
  const safeName = safeInboxName(name);
  const text = String(content === null || content === undefined ? '' : content);
  if (!text.trim()) throw new Error('inbox 内容不能为空');
  if (Buffer.byteLength(text, 'utf8') > MAX_INBOX_CONTENT) throw new Error('inbox 内容超过 200 KB 上限');
  const sidecar = ensureSidecar(projectDir);
  const paths = ensureExchangeDirs(projectDir);
  const targetPath = uniquePath(paths.inbox, safeName);
  fs.writeFileSync(targetPath, text, 'utf8');
  const entry = {
    id: randomUUID(),
    name: path.basename(targetPath),
    sha256: sha256Buffer(Buffer.from(text, 'utf8')),
    createdAt: new Date().toISOString(),
  };
  const updated = mutateSidecar(projectDir, (draft) => {
    draft.inboxLog.push(entry);
    if (draft.inboxLog.length > MAX_INBOX_LOG) draft.inboxLog.splice(0, draft.inboxLog.length - MAX_INBOX_LOG);
    return draft;
  }, { seriesId: sidecar.seriesId, trackId: sidecar.trackId, activeEpisode: sidecar.activeEpisode });
  return { file: path.basename(targetPath), path: targetPath, entry, sidecar: updated };
}

function parseHintId(fileName) {
  const match = /^((?:SHOT|CHR|SCN|PROP|VOICE|IMG|MOTION)-[A-Za-z0-9-]+|EP\d+)[_-]/i.exec(fileName);
  return match ? match[1].toUpperCase() : '';
}

function listFilesWithHashes(dir, attachments, knownIds) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const attachedByHash = new Map();
  for (const attachment of attachments) {
    if (!attachedByHash.has(attachment.sha256)) attachedByHash.set(attachment.sha256, []);
    attachedByHash.get(attachment.sha256).push(attachment);
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue;
    const filePath = path.join(dir, entry.name);
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }
    const sha256 = sha256File(filePath);
    const attached = attachedByHash.get(sha256) || [];
    const hintId = parseHintId(entry.name);
    files.push({
      name: entry.name,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      sha256,
      hintId,
      hintKnown: hintId ? knownIds.has(hintId) : false,
      attached: attached.map((item) => ({ id: item.id, targetType: item.targetType, targetId: item.targetId })),
    });
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  return files;
}

function scanExchange(projectDir, sidecar = null) {
  const paths = exchangePaths(projectDir);
  const attachments = sidecar && Array.isArray(sidecar.attachments) ? sidecar.attachments : [];
  let knownIds = new Set();
  if (sidecar && sidecar.knownIds) knownIds = new Set(sidecar.knownIds);
  else {
    for (const ep of listEpisodes(projectDir).map((episode) => readEpisode(projectDir, episode))) {
      knownIds.add(ep.episode);
      for (const shot of ep.shots) knownIds.add(shot.id);
      for (const id of ep.anchors) knownIds.add(id);
    }
  }
  const outbox = listFilesWithHashes(paths.outbox, attachments, knownIds);
  const inbox = listFilesWithHashes(paths.inbox, [], new Set()).map(({ attached, hintKnown, ...rest }) => rest);
  return {
    inbox,
    outbox,
    pending: outbox.filter((file) => file.attached.length === 0),
  };
}

function knownIdSet(projectDir) {
  const ids = new Set();
  for (const episode of listEpisodes(projectDir)) {
    const ep = readEpisode(projectDir, episode);
    ids.add(ep.episode);
    for (const shot of ep.shots) ids.add(shot.id);
    for (const id of ep.anchors) ids.add(id);
  }
  return ids;
}

function classifyId(projectDir, targetType, targetId) {
  const id = clampText(targetId, 60).toUpperCase();
  if (!id) throw new Error('缺少挂接目标 ID');
  if (targetType === 'episode') {
    if (!listEpisodes(projectDir).includes(id)) throw new Error(`分集不存在：${id}`);
    return id;
  }
  const ids = knownIdSet(projectDir);
  if (!ids.has(id)) throw new Error(`目标 ID 不在项目文档中：${id}（不做模糊匹配，请先在分镜/视觉设定中写入稳定 ID）`);
  if (targetType === 'shot' && !id.startsWith('SHOT-')) throw new Error(`镜头 ID 应以 SHOT- 开头：${id}`);
  if (targetType === 'asset' && id.startsWith('SHOT-')) throw new Error(`资产 ID 不能是镜头 ID：${id}`);
  return id;
}

function attachOutboxFile(projectDirInput, { file, targetType, targetId, note = '' } = {}) {
  const projectDir = humans(projectDirInput);
  const name = path.basename(String(file || '').trim());
  if (!name || name !== String(file || '').trim() || name === '.' || name === '..') throw new Error('文件名无效');
  if (!TARGET_TYPES.has(targetType)) throw new Error('挂接类型应为 shot / asset / episode');
  const paths = exchangePaths(projectDir);
  const filePath = path.join(paths.outbox, name);
  if (!isInside(paths.outbox, filePath) || !fs.existsSync(filePath)) throw new Error(`outbox 中找不到文件：${name}`);
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) throw new Error('只能挂接文件');
  if (stat.size > MAX_ATTACHMENT_BYTES) throw new Error('文件过大，无法归档');
  const resolvedId = classifyId(projectDir, targetType, targetId);
  const sidecar = ensureSidecar(projectDir);
  const sha256 = sha256File(filePath);
  const duplicate = sidecar.attachments.find((item) => item.sha256 === sha256 && item.file === name
    && item.targetType === targetType && item.targetId === resolvedId);
  if (duplicate) return { attachment: duplicate, duplicate: true, sidecar };
  const attachment = {
    id: randomUUID(),
    file: name,
    sha256,
    size: stat.size,
    targetType,
    targetId: resolvedId,
    note: clampText(note, 200),
    attachedAt: new Date().toISOString(),
  };
  const updated = mutateSidecar(projectDir, (draft) => {
    draft.attachments.push(attachment);
    if (draft.attachments.length > MAX_ATTACHMENTS) draft.attachments.splice(0, draft.attachments.length - MAX_ATTACHMENTS);
    return draft;
  });
  return { attachment, duplicate: false, sidecar: updated };
}

function detachAttachment(projectDirInput, attachmentId) {
  const projectDir = humans(projectDirInput);
  const id = clampText(attachmentId, 60);
  let removed = null;
  const updated = mutateSidecar(projectDir, (draft) => {
    const index = draft.attachments.findIndex((item) => item.id === id);
    if (index < 0) throw new Error('归档记录不存在');
    [removed] = draft.attachments.splice(index, 1);
    draft.selections = draft.selections.filter((item) => item.file !== removed.file);
    return draft;
  });
  return { removed, sidecar: updated };
}

function setGate(projectDirInput, { gate, status, note = '', trackId = '' } = {}) {
  const projectDir = humans(projectDirInput);
  if (!GATE_LABELS[gate]) throw new Error(`未知闸门：${gate}`);
  if (!GATE_STATUSES.has(status)) throw new Error('闸门状态应为 pending / approved / changes');
  const sidecar = ensureSidecar(projectDir, { trackId: normalizeTrackId(trackId) || 'motion_comic' });
  const track = getTrack(sidecar.trackId);
  if (track && !track.gates.includes(gate)) {
    throw new Error(`片型「${track.name}」不包含闸门「${GATE_LABELS[gate]}」`);
  }
  const updated = mutateSidecar(projectDir, (draft) => {
    draft.gates[gate] = { status, note: clampText(note, MAX_GATE_NOTE), updatedAt: new Date().toISOString() };
    return draft;
  });
  return { gate, entry: updated.gates[gate], sidecar: updated };
}

function addReview(projectDirInput, { episode = '', shotId = '', verdict, roleKey = '', note = '' } = {}) {
  const projectDir = humans(projectDirInput);
  if (!VERDICTS.has(verdict)) throw new Error('审片结论应为 pass / fail / changes');
  const text = clampText(note, MAX_REVIEW_NOTE);
  if (!text) throw new Error('审片意见不能为空');
  const ep = clampText(episode, 24).toUpperCase() || ensureSidecar(projectDir).activeEpisode;
  if (!ep) throw new Error('缺少分集编号');
  const shot = clampText(shotId, 60).toUpperCase();
  const epInfo = readEpisode(projectDir, ep);
  if (!fs.existsSync(path.join(projectDir, EPISODE_DIR, ep))) throw new Error(`分集不存在：${ep}`);
  if (shot && !epInfo.shots.some((item) => item.id === shot)) {
    throw new Error(`镜头 ${shot} 不在 ${ep} 的分镜.md 中（不做模糊匹配）`);
  }
  const normalizedRole = roleKey ? normalizeRoleKey(roleKey) : '';
  if (roleKey && !normalizedRole) throw new Error(`未知 roleKey：${roleKey}`);
  const review = {
    id: randomUUID(),
    episode: ep,
    shotId: shot,
    verdict,
    roleKey: normalizedRole,
    note: text,
    createdAt: new Date().toISOString(),
  };
  const updated = mutateSidecar(projectDir, (draft) => {
    draft.reviews.push(review);
    if (draft.reviews.length > MAX_REVIEWS) draft.reviews.splice(0, draft.reviews.length - MAX_REVIEWS);
    return draft;
  });
  return { review, sidecar: updated };
}

function selectTake(projectDirInput, { episode = '', shotId, file } = {}) {
  const projectDir = humans(projectDirInput);
  const shot = clampText(shotId, 60).toUpperCase();
  if (!shot) throw new Error('缺少镜头 ID');
  const ep = clampText(episode, 24).toUpperCase() || ensureSidecar(projectDir).activeEpisode;
  const epInfo = readEpisode(projectDir, ep);
  if (!epInfo.shots.some((item) => item.id === shot)) throw new Error(`镜头 ${shot} 不在 ${ep} 的分镜.md 中`);
  const name = path.basename(String(file || '').trim());
  if (!name || name !== String(file || '').trim()) throw new Error('文件名无效');
  const outboxFile = path.join(exchangePaths(projectDir).outbox, name);
  if (!fs.existsSync(outboxFile)) throw new Error(`outbox 中找不到文件：${name}`);
  const selection = { episode: ep, shotId: shot, file: name, sha256: sha256File(outboxFile), selectedAt: new Date().toISOString() };
  const updated = mutateSidecar(projectDir, (draft) => {
    draft.selections = draft.selections.filter((item) => item.shotId !== shot);
    draft.selections.push(selection);
    return draft;
  });
  return { selection, sidecar: updated };
}

function saveInboxFromParsed(projectDirInput, { fileName, content }) {
  return writeInboxFile(projectDirInput, { name: fileName, content });
}

module.exports = {
  SIDECAR_REL,
  EXCHANGE_REL,
  INBOX_REL,
  OUTBOX_REL,
  DOC_NAMES,
  GATE_STATUSES,
  VERDICTS,
  defaultSidecar,
  validateSidecar,
  readSidecar,
  writeSidecar,
  mutateSidecar,
  ensureSidecar,
  configureProject,
  inspectProject,
  ensureExchangeDirs,
  exchangePaths,
  writeInboxFile,
  scanExchange,
  attachOutboxFile,
  detachAttachment,
  setGate,
  addReview,
  selectTake,
  parseHintId,
  saveInboxFromParsed,
};
