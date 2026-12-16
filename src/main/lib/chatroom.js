'use strict';

// Full prompts (Agent APIs and accounts without an installed skill) may carry
// the whole skill; Muse accounts that already installed their skill use the
// much smaller compact card below.
const MAX_TURN_PROMPT = 4000;
// Routine group/single relays that already installed their skill only get a
// short handoff card; keep it comfortably below what an AI can parse in one go.
const MAX_COMPACT_PROMPT = 1500;
const MAX_TRANSCRIPT = 1200;
const MAX_TOPIC = 200;
const MAX_ROLE = 2800;
const MAX_USER_MESSAGE = 2000;
const MAX_MESSAGE_TEXT = 400;
const MAX_NOTICE = 1500;
const MAX_MEMBERS = 12;
const MAX_ROUNDS = 5;
const COMPACT_TRANSCRIPT = 460;
const COMPACT_MESSAGE_TEXT = 160;
const COMPACT_LAST_MESSAGE_TEXT = 620;

function clamp(value, max) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim()
    .slice(0, max);
}

// Keeps both the opening ask and the trailing instruction when a message has
// to be shortened, instead of silently dropping the actionable tail.
function clipMiddle(value, max) {
  const text = value === null || value === undefined ? '' : String(value).trim();
  if (text.length <= max) return text;
  if (max <= 1) return text.slice(0, max);
  const head = Math.max(1, Math.floor((max - 1) * 0.62));
  const tail = Math.max(0, max - 1 - head);
  return `${text.slice(0, head)}…${tail ? text.slice(-tail) : ''}`;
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

function formatCompactTranscript(messages, maxChars = COMPACT_TRANSCRIPT, excludeName = '') {
  const excluded = String(excludeName || '').trim();
  const list = (Array.isArray(messages) ? messages : [])
    .filter((message) => message && message.role !== 'system' && message.role !== 'error')
    // In group/collab cards, drop the recipient's own earlier messages: seeing
    // its own last completion back makes members reply "already handled" and
    // stall the chain instead of re-executing the newest handoff.
    .filter((message) => !excluded || message.role === 'user' || clamp(message.name, 20) !== excluded);
  const lines = [];
  const tail = list.slice(-5);
  for (let index = 0; index < tail.length; index += 1) {
    const message = tail[index];
    // The immediately previous handoff carries the most useful detail; older
    // turns stay one-line summaries so the card remains easy to parse.
    const limit = index === tail.length - 1 ? COMPACT_LAST_MESSAGE_TEXT : COMPACT_MESSAGE_TEXT;
    const text = clamp(message.text, limit).replace(/\s+/g, ' ').trim();
    const mediaNote = Array.isArray(message.media) && message.media.length ? '（含媒体）' : '';
    if (!text && !mediaNote) continue;
    const name = message.role === 'user' ? '用户' : clamp(message.name, 20) || '成员';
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
  const noticeText = !single ? clamp(notice, MAX_NOTICE) : '';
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

function compactHeaderInstruction({ safeMode, topic, name, skillName, single, roundNow, roundTotal }) {
  const identity = `${name}${skillName ? `（${skillName}）` : ''}`;
  let header;
  if (safeMode === 'collab') {
    header = `协作流水线｜主题：${clamp(topic, 120) || '见任务卡'}\n你：${identity}`;
  } else if (safeMode === 'roundtable') {
    header = `圆桌讨论｜第 ${roundNow}/${roundTotal} 轮｜议题：${clamp(topic, 120) || '见任务卡'}\n你：${identity}`;
  } else if (single) {
    header = `一对一对话\n你：${identity}`;
  } else {
    header = `群聊接力\n你：${identity}`;
  }
  let instruction;
  if (safeMode === 'collab') {
    instruction = '按已安装技能只做你这一棒：被@即新开工，按最新定稿重新执行，禁止回复已处理完毕。直接给固定格式结果，末尾交接卡只@下一棒1人（写死账号名），无需交接写「本棒完成」。';
  } else if (safeMode === 'roundtable') {
    instruction = roundNow <= 1
      ? '直接给出你的观点，300字内，不复述议题。'
      : '回应至少一位成员的观点并补充新信息，不重复别人。';
  } else if (single) {
    instruction = '直接回答最新消息，400字内。';
  } else {
    instruction = '按已安装技能处理最新消息：被@即新开工，按最新定稿重新执行，禁止回复已处理完毕；先给结果，需要下一棒时末尾交接卡@下一棒1人（写死账号名）；自己能做完就不点名，400字内。';
  }
  return { header, instruction };
}

// One-time "plugin skill installation" message sent to a Muse account page
// before its first task (and again only when its skill / notice / chat page
// changes). Routine turns then carry just the compact handoff card.
function buildSkillInstallPrompt({ member, skill, notice = '', single = false } = {}) {
  const name = clamp(member && member.name, 40) || '成员';
  const skillName = clamp(skill && skill.name, 40);
  const skillText = clamp(skill && skill.content, 2400);
  const noticeText = !single ? clamp(notice, MAX_NOTICE) : '';
  const parts = [];
  parts.push(`【一次性技能安装】你是「${name}」${skillName ? `，从现在起固定使用专属技能「${skillName}」` : ''}。下面是你的长期职责说明；之后的消息只发精简任务卡，不再重复这些规则。`);
  if (skillText) parts.push(skillText);
  if (noticeText) parts.push(`【团队工作流规则】\n${noticeText}`);
  parts.push('以上规则长期有效。若本条后面附有任务卡，直接按技能执行任务，无需回复“已安装”。');
  return parts.join('\n\n');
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
  skillName: explicitSkillName = '',
  transcript,
  round = 1,
  rounds = 1,
  single = false,
  skillInstalled = false,
} = {}) {
  const safeMode = mode === 'roundtable' || mode === 'collab' ? mode : 'chat';
  const name = clamp(member && member.name, 40) || '成员';
  const skillName = clamp(explicitSkillName, 40) || clamp(skill && skill.name, 40);
  const roundNow = Math.max(1, Math.min(MAX_ROUNDS, Number(round) || 1));
  const roundTotal = Math.max(roundNow, Math.min(MAX_ROUNDS, Number(rounds) || 1));

  if (skillInstalled) {
    const { header, instruction } = compactHeaderInstruction({
      safeMode, topic, name, skillName, single, roundNow, roundTotal,
    });
    const latest = clamp(userMessage, 1500);
    const transcriptLabel = single ? '对话记录：' : '接力简报：';
    // Reserve separators/labels so the instruction at the tail is never cut
    // off by the compact ceiling.
    const remaining = Math.max(220,
      MAX_COMPACT_PROMPT - header.length - instruction.length - transcriptLabel.length - 32);
    const latestBudget = single ? Math.min(880, Math.max(160, remaining - 180)) : Math.min(400, Math.max(140, remaining - 240));
    const latestText = latest ? clipMiddle(latest, latestBudget) : '';
    const transcriptBudget = Math.max(100, remaining - (latestText ? latestText.length + 8 : 0));
    let transcriptText = formatCompactTranscript(transcript, transcriptBudget, single ? '' : name);
    const compose = (brief) => [
      header,
      brief ? `${transcriptLabel}\n${brief}` : '',
      latestText ? `最新消息：\n${latestText}` : '',
      instruction,
    ].filter(Boolean).join('\n\n');
    let out = compose(transcriptText);
    if (out.length > MAX_COMPACT_PROMPT && transcriptText) {
      const excess = out.length - MAX_COMPACT_PROMPT + 1;
      transcriptText = transcriptText.length > excess + 80 ? transcriptText.slice(excess) : '';
      out = compose(transcriptText);
    }
    return out.length > MAX_COMPACT_PROMPT ? out.slice(0, MAX_COMPACT_PROMPT) : out;
  }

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
const LOCAL_MEDIA_RE = /^musedeck-media:\/\/media\/[A-Za-z0-9._-]{1,120}$/i;

// Media attached to a reply (generated video/image/file artifacts). Bounded
// http(s) and locally saved media URLs plus small data posters/thumbnails
// persist; blob URLs die with the page, so the collector converts them to
// thumbnails / downloads them to disk before they reach history.
function sanitizeMedia(value) {
  if (!Array.isArray(value)) return undefined;
  const cleanUrl = (v, maxDataChars) => {
    const s = typeof v === 'string' ? v : '';
    if (LOCAL_MEDIA_RE.test(s)) return s;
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
  MAX_COMPACT_PROMPT,
  MAX_TRANSCRIPT,
  MAX_TOPIC,
  MAX_ROLE,
  MAX_USER_MESSAGE,
  MAX_NOTICE,
  MAX_MEMBERS,
  MAX_ROUNDS,
  clamp,
  formatTranscript,
  formatCompactTranscript,
  buildSkillInstallPrompt,
  buildTurnPrompt,
  buildSystemText,
  estimateTurns,
  normalizeChatHistory,
  sanitizeMedia,
};
