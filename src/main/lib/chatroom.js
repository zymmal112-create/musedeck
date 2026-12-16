'use strict';

const MAX_TURN_PROMPT = 4000;
const MAX_TRANSCRIPT = 1800;
const MAX_TOPIC = 800;
const MAX_ROLE = 2800;
const MAX_USER_MESSAGE = 2000;
const MAX_MESSAGE_TEXT = 1200;
const MAX_MEMBERS = 12;
const MAX_ROUNDS = 5;

function clamp(value, max) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim()
    .slice(0, max);
}

function formatTranscript(messages, maxChars = MAX_TRANSCRIPT) {
  const lines = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || message.role === 'system') continue;
    const text = clamp(message.text, MAX_MESSAGE_TEXT).replace(/\s+/g, ' ').trim();
    const mediaNote = Array.isArray(message.media) && message.media.length
      ? `（媒体：${message.media.map((item) => {
        if (item && item.kind === 'video') return `视频${item.duration ? `${Math.round(item.duration)}秒` : ''}`;
        if (item && item.kind === 'image') return '图片';
        return '文件';
      }).join('、')}）`
      : '';
    if (!text && !mediaNote) continue;
    const name = message.role === 'user' ? '我' : clamp(message.name, 40) || '成员';
    lines.push(`【${name}】${text}${mediaNote}`);
  }
  let out = lines.join('\n');
  if (out.length > maxChars) {
    out = `…${out.slice(-Math.max(0, maxChars - 1))}`;
  }
  return out;
}

function turnHeaderInstruction({ safeMode, topic, name, skillName, single, roundNow, roundTotal, notice }) {
  const header = safeMode === 'collab'
    ? [
      '你正在参加一个多账号协作流水线，按顺序与其它成员接力完成同一项任务。',
      `任务主题：${clamp(topic, MAX_TOPIC) || '（未填写）'}`,
      `你的身份：${name}${skillName ? `（技能：${skillName}）` : ''}`,
    ].join('\n')
    : safeMode === 'roundtable'
      ? [
        '你正在参加一个多账号圆桌讨论。',
        `议题：${clamp(topic, MAX_TOPIC) || '（未填写）'}`,
        `当前轮次：第 ${roundNow} / ${roundTotal} 轮`,
        `你的身份：${name}${skillName ? `（技能：${skillName}）` : ''}`,
      ].join('\n')
      : single
        ? `你正在和用户一对一聊天。\n你的身份：${name}${skillName ? `（技能：${skillName}）` : ''}`
        : `你正在参加一个多账号群聊。\n你的身份：${name}${skillName ? `（技能：${skillName}）` : ''}`;
  // The group announcement is shared context for every member, not just a
  // dashboard label. It carries handoff order, member capabilities and
  // acceptance rules, so it needs more than a one-line budget.
  const noticeText = !single ? clamp(notice, 1500) : '';
  const withNotice = noticeText ? `${header}\n群公告：${noticeText}` : header;
  const instruction = safeMode === 'collab'
    ? '请阅读前面成员已完成的内容，认真衔接并推进任务：不要重复已有部分，缺口处补上自己的判断，按你的技能职责完成本次内容，控制在 400 字以内。'
    : safeMode === 'roundtable'
      ? (roundNow <= 1
        ? '请直接给出你的观点，控制在 300 字以内，不要复述议题。'
        : '请阅读已有讨论，回应至少一位其他成员的观点，补充新的信息，不要重复别人说过的话。')
      : single
        ? '请阅读对话记录，针对最新一条消息给出你的回答，控制在 400 字以内。'
        : '请阅读群聊记录，针对最新一条消息向用户汇报（先给结论或成果，需要用户把关的写清审核点），控制在 400 字以内。如果这个问题需要其他成员的专业视角才能解决，在回答末尾用 @成员名 请他补充（一次最多点名2人，并简述需要他补充什么）；能自己解决就不要点名，避免全员空转。';
  return { header: withNotice, instruction };
}

function buildSystemText({
  mode = 'chat',
  topic = '',
  notice = '',
  member,
  skill,
  round = 1,
  rounds = 1,
  single = false,
} = {}) {
  const safeMode = mode === 'roundtable' || mode === 'collab' ? mode : 'chat';
  const name = clamp(member && member.name, 40) || '成员';
  const skillName = clamp(skill && skill.name, 40);
  const roundNow = Math.max(1, Math.min(MAX_ROUNDS, Number(round) || 1));
  const roundTotal = Math.max(roundNow, Math.min(MAX_ROUNDS, Number(rounds) || 1));
  const { header, instruction } = turnHeaderInstruction({ safeMode, topic, name, skillName, single, roundNow, roundTotal, notice });
  const roleText = clamp(skill && skill.content, 8000);
  return [roleText, header, instruction].filter(Boolean).join('\n\n');
}

function buildTurnPrompt({
  mode = 'chat',
  topic = '',
  notice = '',
  userMessage = '',
  member,
  skill,
  transcript,
  round = 1,
  rounds = 1,
  single = false,
} = {}) {
  const safeMode = mode === 'roundtable' || mode === 'collab' ? mode : 'chat';
  const name = clamp(member && member.name, 40) || '成员';
  const skillName = clamp(skill && skill.name, 40);
  const roundNow = Math.max(1, Math.min(MAX_ROUNDS, Number(round) || 1));
  const roundTotal = Math.max(roundNow, Math.min(MAX_ROUNDS, Number(rounds) || 1));
  const { header, instruction } = turnHeaderInstruction({ safeMode, topic, name, skillName, single, roundNow, roundTotal, notice });
  const latest = safeMode === 'chat' ? clamp(userMessage, MAX_USER_MESSAGE) : '';
  // Skill content gets whatever room the question leaves (up to MAX_ROLE),
  // reserving a slice for the transcript — long imported skills must not be
  // silently cut to a fixed small cap when the question itself is short.
  const overhead = [header, latest, instruction].filter(Boolean).join('\n\n').length;
  const roleBudget = Math.max(300, Math.min(MAX_ROLE, MAX_TURN_PROMPT - overhead - 300));
  const roleText = clamp(skill && skill.content, roleBudget);
  const fixed = [roleText, header, latest, instruction].filter(Boolean).join('\n\n').length;
  const budget = Math.max(200, MAX_TURN_PROMPT - fixed - 8);
  const transcriptText = formatTranscript(transcript, Math.min(MAX_TRANSCRIPT, budget));
  const parts = [
    roleText,
    header,
    transcriptText ? `${single && safeMode === 'chat' ? '对话记录' : '已有讨论'}：\n${transcriptText}` : '',
    latest ? `最新消息：\n${latest}` : '',
    instruction,
  ].filter(Boolean);
  return parts.join('\n\n').slice(0, MAX_TURN_PROMPT);
}

const HISTORY_ROLES = new Set(['user', 'member', 'system', 'error']);

// Media attached to a reply (generated video/image/file artifacts). Only
// bounded http(s) references and small data posters/thumbnails persist;
// blob URLs die with the page, so the collector already converts those to
// thumbnails before they reach history.
function sanitizeMedia(value) {
  if (!Array.isArray(value)) return undefined;
  const cleanUrl = (v, maxDataChars) => {
    const s = typeof v === 'string' ? v : '';
    if (/^https?:\/\//i.test(s)) return s.slice(0, 2048);
    if (maxDataChars > 0 && /^data:image\/(jpeg|png|webp);base64,/i.test(s) && s.length <= maxDataChars) return s;
    return '';
  };
  const boundedInt = (v, max) => Math.min(max, Math.max(0, Math.floor(Number(v) || 0)));
  const out = [];
  for (const item of value.slice(0, 4)) {
    if (!item || typeof item !== 'object') continue;
    const kind = item.kind === 'video' || item.kind === 'image' || item.kind === 'file' ? item.kind : null;
    if (!kind) continue;
    const entry = { kind };
    const src = cleanUrl(item.src, 0);
    if (src) entry.src = src;
    const thumb = cleanUrl(item.thumb, 90000);
    if (thumb) entry.thumb = thumb;
    const poster = cleanUrl(item.poster, 90000);
    if (poster) entry.poster = poster;
    if (kind === 'video') {
      entry.duration = Math.min(86400, Math.max(0, Number(item.duration) || 0));
      entry.width = boundedInt(item.width, 8192);
      entry.height = boundedInt(item.height, 8192);
    } else if (kind === 'image' && Number.isFinite(Number(item.duration))) {
      entry.duration = Math.min(86400, Math.max(0, Number(item.duration) || 0));
    }
    if (kind === 'file') {
      entry.name = clamp(item.name, 120) || '视频文件';
      if (!entry.src) continue;
    }
    if (kind !== 'file' && !entry.src && !entry.thumb && !entry.poster) continue;
    out.push(entry);
  }
  return out.length ? out : undefined;
}

function normalizeChatHistory(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [key, list] of Object.entries(input)) {
    if (!/^(g|s):[A-Za-z0-9_-]+$/.test(key) || !Array.isArray(list)) continue;
    const cleaned = [];
    for (const item of list.slice(-300)) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      if (!HISTORY_ROLES.has(item.role)) continue;
      const text = clamp(item.text, 4000);
      const media = sanitizeMedia(item.media);
      if (!text && !media) continue;
      cleaned.push({
        role: item.role,
        ...(typeof item.id === 'string' && item.id ? { id: item.id.slice(0, 64) } : {}),
        ...(item.name ? { name: clamp(item.name, 40) } : {}),
        ...(item.roleLabel ? { roleLabel: clamp(item.roleLabel, 40) } : {}),
        ...(item.estimated ? { estimated: true } : {}),
        ...(media ? { media } : {}),
        ...(Number.isFinite(item.ts) ? { ts: item.ts } : {}),
        text,
      });
    }
    if (cleaned.length) out[key] = cleaned;
    if (Object.keys(out).length >= 200) break;
  }
  return out;
}

function estimateTurns(members, rounds) {
  const count = Array.isArray(members) ? members.length : Number(members) || 0;
  const total = Math.max(1, Math.min(MAX_ROUNDS, Number(rounds) || 1));
  return Math.max(0, count) * total;
}

module.exports = {
  MAX_TURN_PROMPT,
  MAX_TRANSCRIPT,
  MAX_TOPIC,
  MAX_ROLE,
  MAX_USER_MESSAGE,
  MAX_MEMBERS,
  MAX_ROUNDS,
  clamp,
  formatTranscript,
  buildTurnPrompt,
  buildSystemText,
  estimateTurns,
  normalizeChatHistory,
  sanitizeMedia,
};
