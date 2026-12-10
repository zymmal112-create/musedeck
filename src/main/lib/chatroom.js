'use strict';

const MAX_TURN_PROMPT = 4000;
const MAX_TRANSCRIPT = 1800;
const MAX_TOPIC = 800;
const MAX_ROLE = 1200;
const MAX_USER_MESSAGE = 800;
const MAX_MESSAGE_TEXT = 1200;
const MAX_MEMBERS = 6;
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
    if (!text) continue;
    const name = message.role === 'user' ? '我' : clamp(message.name, 40) || '成员';
    lines.push(`【${name}】${text}`);
  }
  let out = lines.join('\n');
  if (out.length > maxChars) {
    out = `…${out.slice(-Math.max(0, maxChars - 1))}`;
  }
  return out;
}

// Built-in duty presets for collaboration mode: each member can take a
// defined role (or keep its bound skill). Kept short so the turn budget
// stays available for the shared transcript.
const ROLE_PRESETS = {
  host: {
    name: '主持人',
    prompt: '你负责主持协作：明确目标与分工、提醒进度、在意见不一致时给出裁决建议。发言简洁，先结论后理由。',
  },
  planner: {
    name: '策划',
    prompt: '你负责策划：先给出整体方案与结构大纲，拆解后续成员要完成的子任务和交付标准，不要直接写完全部细节。',
  },
  writer: {
    name: '写手',
    prompt: '你负责执笔：把已有大纲或要点扩写成具体、可用、可直接交付的内容，避免空话和重复前面已写过的部分。',
  },
  reviewer: {
    name: '审稿人',
    prompt: '你负责审稿：挑事实、逻辑与表达上的问题，给出逐条修改建议；不确定的信息标注“需要核实”，不要替作者重写全文。',
  },
  summarizer: {
    name: '总结员',
    prompt: '你负责总结定稿：整合各成员成果，去重、补缺、消解矛盾，给出最终可直接使用的版本或要点清单。',
  },
};

function rolePreset(key) {
  const preset = ROLE_PRESETS[String(key || '')];
  return preset ? { ...preset } : null;
}

function buildTurnPrompt({
  mode = 'chat',
  topic = '',
  userMessage = '',
  member,
  skill,
  transcript,
  round = 1,
  rounds = 1,
} = {}) {
  const safeMode = mode === 'roundtable' || mode === 'collab' ? mode : 'chat';
  const name = clamp(member && member.name, 40) || '成员';
  const skillName = clamp(skill && skill.name, 40);
  const roleText = clamp(skill && skill.content, MAX_ROLE);
  const roundNow = Math.max(1, Math.min(MAX_ROUNDS, Number(round) || 1));
  const roundTotal = Math.max(roundNow, Math.min(MAX_ROUNDS, Number(rounds) || 1));
  const posNow = Math.max(1, Math.min(MAX_MEMBERS, Number(round) || 1));
  const posTotal = Math.max(posNow, Math.min(MAX_MEMBERS, Number(rounds) || 1));
  const header = safeMode === 'collab'
    ? [
      '你正在参加一个多账号协作流水线，按顺序与其它成员接力完成同一项任务，各司其职、不要重复别人已完成的部分。',
      `任务主题：${clamp(topic, MAX_TOPIC) || '（未填写）'}`,
      `你的位置：第 ${posNow} / ${posTotal} 位成员`,
      `你的身份：${name}${skillName ? `（角色/技能：${skillName}）` : ''}`,
    ].join('\n')
    : safeMode === 'roundtable'
      ? [
        '你正在参加一个多账号圆桌讨论。',
        `议题：${clamp(topic, MAX_TOPIC) || '（未填写）'}`,
        `当前轮次：第 ${roundNow} / ${roundTotal} 轮`,
        `你的身份：${name}${skillName ? `（技能：${skillName}）` : ''}`,
      ].join('\n')
      : `你正在参加一个多账号群聊。\n你的身份：${name}${skillName ? `（技能：${skillName}）` : ''}`;
  const instruction = safeMode === 'collab'
    ? (posTotal <= 1
      ? '请直接完成任务并给出可用成果，控制在 400 字以内。'
      : posNow <= 1
        ? '请先给出整体方案大纲：目标、结构和后续成员要完成的部分，控制在 400 字以内，不要直接写完全部细节。'
        : posNow >= posTotal
          ? '请阅读前面成员的全部成果，做最终整合：修正矛盾、补上缺口，给出可直接使用的定稿要点，控制在 400 字以内。'
          : '请基于前面成员的成果，完成你负责的这一段具体内容，与已有部分衔接但不要重复，控制在 400 字以内。')
    : safeMode === 'roundtable'
      ? (roundNow <= 1
        ? '请直接给出你的观点，控制在 300 字以内，不要复述议题。'
        : '请阅读已有讨论，回应至少一位其他成员的观点，补充新的信息，不要重复别人说过的话。')
      : '请阅读群聊记录，针对最新一条消息给出你的回答，控制在 400 字以内。';
  const latest = safeMode === 'chat' ? clamp(userMessage, MAX_USER_MESSAGE) : '';
  const fixed = [roleText, header, latest, instruction].filter(Boolean).join('\n\n').length;
  const budget = Math.max(200, MAX_TURN_PROMPT - fixed - 8);
  const transcriptText = formatTranscript(transcript, Math.min(MAX_TRANSCRIPT, budget));
  const parts = [
    roleText,
    header,
    transcriptText ? `已有讨论：\n${transcriptText}` : '',
    latest ? `最新消息：\n${latest}` : '',
    instruction,
  ].filter(Boolean);
  return parts.join('\n\n').slice(0, MAX_TURN_PROMPT);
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
  ROLE_PRESETS,
  rolePreset,
  clamp,
  formatTranscript,
  buildTurnPrompt,
  estimateTurns,
};
