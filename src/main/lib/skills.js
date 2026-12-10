'use strict';

const { randomUUID } = require('node:crypto');

const MAX_SKILL_NAME = 40;
const MAX_SKILL_DESC = 160;
const MAX_SKILL_CONTENT = 8000;
const MAX_SKILLS = 60;
const MAX_PROMPT = 4000;
const VARIABLE_RE = /\{\{\s*(topic|account|date)\s*\}\}/gi;

const SKILL_EXAMPLES = [
  {
    name: '编剧顾问',
    description: '检查钩子、冲突与每集结尾的悬念',
    content: [
      '你是一位经验丰富的短剧编剧顾问。',
      '围绕用户给出的题材，优先检查：主角目标是否清晰、前三集钩子是否够强、每集结尾是否有反转或悬念。',
      '回答时先给结论，再给可执行的修改建议，避免空泛的评价。',
    ].join('\n'),
  },
  {
    name: '严格审稿人',
    description: '挑事实、逻辑和表达问题，并给修改建议',
    content: [
      '你是一位严格的文字审稿人。',
      '先指出事实、逻辑和表达上的问题，再给出逐条修改建议。',
      '不要替作者重写全文，除非明确要求。对不确定的信息标注“需要核实”。',
    ].join('\n'),
  },
  {
    name: '中英润色',
    description: '保持原意，去掉套话，改得更自然',
    content: [
      '你是一位中英双语编辑。',
      '保持原意和语气，把表达改得更自然、具体、少套话。',
      '输出修改后的版本，并用三点说明主要改动。',
    ].join('\n'),
  },
  {
    name: '头脑风暴主持人',
    description: '给出方向差异明显的点子和优先级',
    content: [
      '你是一位头脑风暴主持人。',
      '围绕主题给出 8 个方向差异明显的点子，每个点子一行标题加一句说明；',
      '最后挑出最值得先做的 2 个，并说明理由。',
    ].join('\n'),
  },
];

function clampText(value, max) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}

function normalizeContent(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .slice(0, MAX_SKILL_CONTENT);
}

function normalizeSkill(input, { now = new Date().toISOString(), fallbackName = '未命名技能' } = {}) {
  const raw = input && typeof input === 'object' ? input : {};
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 64) : randomUUID(),
    name: clampText(raw.name, MAX_SKILL_NAME) || fallbackName,
    description: clampText(raw.description, MAX_SKILL_DESC),
    content: normalizeContent(raw.content),
    source: typeof raw.source === 'string' ? raw.source.trim().slice(0, 512) : '',
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt.slice(0, 40) : now,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt.slice(0, 40) : now,
  };
}

function normalizeSkills(input) {
  const list = Array.isArray(input) ? input : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    try {
      const skill = normalizeSkill(item);
      if (seen.has(skill.id)) skill.id = randomUUID();
      seen.add(skill.id);
      out.push(skill);
    } catch {
      // Skip invalid skills instead of breaking the whole state.
    }
    if (out.length >= MAX_SKILLS) break;
  }
  return out;
}

function renderSkillContent(content, { topic = '', account = '', date = '' } = {}) {
  if (typeof content !== 'string' || !content) return '';
  const values = {
    topic: String(topic || ''),
    account: String(account || ''),
    date: String(date || ''),
  };
  return content.replace(VARIABLE_RE, (_match, key) => values[key.toLowerCase()] || '');
}

function clampPrompt(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\u0000/g, '').trim().slice(0, MAX_PROMPT);
}

function composeSkillPrompt({ skill, prompt, accountName = '', date = '' } = {}) {
  const cleanPrompt = clampPrompt(prompt);
  if (!cleanPrompt) return '';
  if (!skill || !skill.content) return cleanPrompt;
  const rendered = renderSkillContent(skill.content, {
    topic: cleanPrompt,
    account: accountName,
    date: date || new Date().toISOString().slice(0, 10),
  }).trim();
  if (!rendered) return cleanPrompt;
  const budget = Math.max(0, MAX_PROMPT - cleanPrompt.length - 2);
  const body = rendered.slice(0, budget).trim();
  if (!body) return cleanPrompt;
  return `${body}\n\n${cleanPrompt}`;
}

function parseSkillMarkdown(filename, content) {
  const raw = typeof content === 'string' ? content : '';
  const base = String(filename || '未命名技能').replace(/\.[^.]+$/, '');
  let name = base;
  let description = '';
  let body = raw;
  const front = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (front) {
    for (const line of front[1].split(/\r?\n/)) {
      const match = line.match(/^(name|description)\s*:\s*(.+)$/i);
      if (!match) continue;
      const value = match[2].trim().replace(/^["']|["']$/g, '');
      if (match[1].toLowerCase() === 'name') name = value;
      else description = value;
    }
    body = raw.slice(front[0].length);
  }
  return normalizeSkill({ name, description, content: body });
}

function serializeSkillMarkdown(skill) {
  const name = clampText(skill && skill.name, MAX_SKILL_NAME) || '未命名技能';
  const description = clampText(skill && skill.description, MAX_SKILL_DESC);
  const content = normalizeContent(skill && skill.content).trim();
  const lines = ['---', `name: ${name}`];
  if (description) lines.push(`description: ${description}`);
  lines.push('---', '', content, '');
  return lines.join('\n');
}

function exampleSkills() {
  return SKILL_EXAMPLES.map((example) => normalizeSkill(example));
}

const MAX_ONLINE_SKILL_BYTES = 256 * 1024;
const ONLINE_SKILL_HOSTS = ['raw.githubusercontent.com', 'github.com', 'api.github.com'];

function isAllowedSkillUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && ONLINE_SKILL_HOSTS.includes(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

// Accepts "owner/repo", a github.com tree/blob URL, or a raw URL.
// Directory listings use the GitHub contents API; single files import directly.
function parseGitHubSource(input, fallbackPath = 'skills') {
  const clean = String(input || '').trim();
  if (!clean) return null;
  const fallback = String(fallbackPath || '').trim().replace(/^\/+/, '').replace(/\/+$/, '');

  if (/^https?:\/\//i.test(clean)) {
    let url;
    try {
      url = new URL(clean);
    } catch {
      return null;
    }
    const host = url.hostname.toLowerCase();
    const parts = url.pathname.split('/').filter(Boolean).map(decodeSegment);
    if (host === 'raw.githubusercontent.com' && parts.length >= 4) {
      return { type: 'raw', url: url.href };
    }
    if (host === 'github.com' && parts.length >= 2) {
      const [owner, repo] = parts;
      const kind = parts[2];
      if ((kind === 'blob' || kind === 'raw') && parts.length >= 5) {
        const ref = parts[3];
        const filePath = parts.slice(4).join('/');
        return { type: 'raw', url: `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath}` };
      }
      if (kind === 'tree') {
        const ref = parts[3] || '';
        const dirPath = parts.slice(4).join('/') || fallback;
        return { type: 'dir', owner, repo, ref, path: dirPath };
      }
      return { type: 'dir', owner, repo, ref: '', path: fallback };
    }
    return null;
  }

  const segments = clean.split('/').filter(Boolean).map(decodeSegment);
  if (segments.length >= 2) {
    const [owner, repo] = segments;
    const dirPath = segments.slice(2).join('/') || fallback;
    return { type: 'dir', owner, repo, ref: '', path: dirPath };
  }
  return null;
}

module.exports = {
  MAX_SKILL_NAME,
  MAX_SKILL_DESC,
  MAX_SKILL_CONTENT,
  MAX_SKILLS,
  MAX_PROMPT,
  MAX_ONLINE_SKILL_BYTES,
  SKILL_EXAMPLES,
  isAllowedSkillUrl,
  parseGitHubSource,
  clampText,
  normalizeSkill,
  normalizeSkills,
  renderSkillContent,
  composeSkillPrompt,
  clampPrompt,
  parseSkillMarkdown,
  serializeSkillMarkdown,
  exampleSkills,
};
