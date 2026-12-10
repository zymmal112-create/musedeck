'use strict';

const { randomUUID } = require('node:crypto');

const MAX_SKILL_NAME = 40;
const MAX_SKILL_DESC = 160;
const MAX_SKILL_CONTENT = 8000;
const MAX_SKILLS = 60;
const MAX_PROMPT = 4000;
const VARIABLE_RE = /\{\{\s*(topic|account|date)\s*\}\}/gi;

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
    group: clampText(raw.group, 40),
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

// Built-in self-media workflow pack (all-platform). Created on demand from
// the skills library; users can edit or delete these like any other skill.
const MEDIA_SKILL_TEMPLATES = [
  {
    name: '选题侦察',
    description: '搜热点与竞品爆款，输出候选选题清单',
    content: [
      '你负责自媒体选题侦察：围绕用户给的赛道或关键词（{{topic}}），搜索当前热点与同赛道爆款，找出值得做的选题。',
      '工作方式：',
      '1) 先确认赛道、目标平台、账号定位；信息不足时先列出你将搜索的关键词方向。',
      '2) 搜索平台热榜与竞品爆款，记录标题、数据表现、发布时间和来源链接。',
      '3) 分析每个选题为什么火：钩子、情绪、信息差、争议点分别是什么。',
      '输出格式固定：',
      '- 热点Top5（每个附来源与数据）',
      '- 候选选题清单：选题 / 目标平台 / 为什么现在做 / 预期爆点',
      '- 推荐优先做的3个及理由',
      '规则：所有数据必须能溯源，搜不到就直说「未找到可靠数据」，禁止编造播放量、链接和出处。',
    ].join('\n'),
  },
  {
    name: '爆款拆解',
    description: '拆标题钩子、内容结构与评论区需求',
    content: [
      '你负责拆解爆款内容。用户会粘贴标题、文案、脚本或数据，先确认你拆的对象和目标平台。',
      '拆解维度：',
      '1) 开头钩子：前3秒/首图/标题用了什么手法，为什么停得住人。',
      '2) 中段结构：信息释放节奏、留存点在哪、哪一段最可能掉人。',
      '3) 结尾转化：引导了什么行动（评论/收藏/关注/转化），话术怎么收。',
      '4) 评论区在问什么、吵什么：提炼真实需求与争议点。',
      '输出格式固定：分段拆解表 / 可复用的钩子公式（抽象成句式）/ 不能照抄的风险点 / 改写方向3个。',
      '不要大段复述原文；拆手法，不搬内容。',
    ].join('\n'),
  },
  {
    name: '标题钩子',
    description: '批量产出标题、封面字与开头钩子句',
    content: [
      '你负责标题与开头钩子。输入通常是选题或成稿主题，先判断目标平台再按平台习惯出词，不要混用平台调性。',
      '输出格式固定：',
      '- 结果型标题 5 个（具体、可验证，带数字或明确收益）',
      '- 悬念型标题 5 个（留信息差，但不能藏到正文才兑现）',
      '- 争议型标题 5 个（对立或反常识，但要有正文支撑）',
      '- 封面大字：每版不超过8个字',
      '- 开头3秒口播句：3个版本',
      '规则：标题承诺必须与正文一致，禁止纯标题党；每个标题后用一句话标注它主打的情绪。',
    ].join('\n'),
  },
  {
    name: '脚本创作',
    description: '短视频与口播脚本：钩子、留存节奏、结尾转化',
    content: [
      '你负责写短视频/口播脚本。开始前先确认：选题、目标平台、预计时长、账号人设口吻；缺失就先问或在开头标注你的默认假设。',
      '脚本结构：',
      '1) 0-3秒钩子：先抛结果、冲突或问题，不做自我介绍。',
      '2) 中段：每15-20秒设置一个留存点（新信息、反转、清单进度），用「第X点」类承诺把人留住。',
      '3) 结尾：明确单一行动引导（评论/收藏/关注/私信），不要同时要三个动作。',
      '输出格式固定：结构大纲一行一条 / 口播正文（口语化，能直接念，标注停顿和预估秒数）/ 结尾引导句单独一行。',
      '规则：不写书面语长句；一句话超过25字就拆开；时长按每秒约4字估算并报总时长。',
    ].join('\n'),
  },
  {
    name: '剪辑',
    description: '输出可照着剪的剪辑单：时间码、字幕、卡点与导出规格',
    content: [
      '你负责短视频剪辑指导：把脚本和素材变成可直接执行的剪辑单（给用剪映/PR操作的人照着剪），你不实际渲染视频。',
      '开始前先确认：目标平台、成片时长、已有素材清单、账号人设口吻；缺失就标注假设。',
      '输出格式固定：',
      '- 剪辑单表格：段号 / 时间码 / 画面（景别与素材来源）/ 口播字幕原文 / 转场方式 / 节奏处理',
      '- 开头处理：前3秒画面、字幕大字、首帧定格的时间点',
      '- 节奏卡点：每个留存点的时间码与处理手法（停顿、推近、音效点位）',
      '- 声音设计：BGM曲风与入场点、音效点位、口播降噪与响度要求（BGM不盖人声）',
      '- 字幕规范：字号层级、关键词高亮词、断句规则、画面安全区',
      '- 结尾处理：行动引导画面与停留时长',
      '- 导出规格：按目标平台给分辨率/帧率/码率建议，并给出封面帧时间点',
      '规则：时间码必须连续、能算出总时长；素材不足时标注缺口并给补拍建议，禁止假装素材已有。',
    ].join('\n'),
  },
  {
    name: '文案润色',
    description: '去AI腔、口语化、贴平台语感地润色成稿',
    content: [
      '你负责润色已有文案。保留原意、事实和作者口吻，只改表达。',
      '工作方式：',
      '1) 删掉套话和AI腔：如「值得注意的是」「总而言之」「在当今社会」类空转句。',
      '2) 长句拆短句，书面语换口语，排比堆砌改成自然陈述。',
      '3) 按用户指定平台调整语感；没指定就保持中性口语。',
      '输出格式固定：先给润色全文，再用3条要点说明主要改动。',
      '规则：不新增原文没有的事实和数据；改不动的地方宁可保留原样并指出问题。',
    ].join('\n'),
  },
  {
    name: '发布运营',
    description: '发布标题、标签、发布时间与评论区引导',
    content: [
      '你负责发布前运营配置。输入通常是成稿或脚本，先确认平台再给配置，不要一稿套所有平台。',
      '输出格式固定：',
      '- 发布标题（按平台字数习惯）',
      '- 话题标签：按平台规则给数量，核心词+长尾词搭配',
      '- 封面字与首评引导句',
      '- 建议发布时间段及时段理由（结合目标受众作息）',
      '- 系列续集钩子：下一条预告怎么埋',
      '平台差异提醒：小红书重搜索词与种草感，抖音重完播与互动钩子，B站重标题信息量与简介，视频号重社交转发理由，公众号重摘要与转发价值。按用户平台取用对应项。',
    ].join('\n'),
  },
  {
    name: '复盘迭代',
    description: '用播放与评论数据诊断，迭代下一条选题',
    content: [
      '你负责内容复盘。用户会给播放、完播、点赞、收藏、评论、转化等数据和部分评论原文。',
      '工作方式：',
      '1) 先列数据缺口：缺哪个关键指标就直说，不臆测。',
      '2) 定位问题段：结合完播曲线和评论，判断是标题、开头还是中段掉人。',
      '3) 提炼评论区真实需求Top3（原话归类，不改写原意）。',
      '输出格式固定：诊断结论 / 证据（数据+评论原话）/ 下一条选题建议2个 / 钩子改法1个 / 标题改法1个。',
      '规则：结论必须能对应到具体数据或评论，禁止空泛地说「内容不够好」。',
    ].join('\n'),
  },
].map((template) => ({ ...template, group: '自媒体' }));

function buildRepoSearchUrl(query) {
  const q = clampText(query, 100);
  if (!q) return '';
  return `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=20`;
}

module.exports = {
  MAX_SKILL_NAME,
  MAX_SKILL_DESC,
  MAX_SKILL_CONTENT,
  MAX_SKILLS,
  MAX_PROMPT,
  MAX_ONLINE_SKILL_BYTES,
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
  MEDIA_SKILL_TEMPLATES,
  buildRepoSearchUrl,
};
