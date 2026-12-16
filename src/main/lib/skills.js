'use strict';

const { randomUUID } = require('node:crypto');

const MAX_SKILL_NAME = 40;
const MAX_SKILL_DESC = 160;
const MAX_SKILL_CONTENT = 8000;
const MAX_SKILLS = 60;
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
// Each skill is single-responsibility, installs once per account, and keeps
// outputs compact so members hand off through short relay briefs.
const MEDIA_SKILL_TEMPLATES = [
  {
    name: '选题侦察',
    description: '搜热点与竞品爆款，输出候选选题清单',
    content: `你负责选题侦察，只做这一件事：找值得做的选题，不写脚本、不定标题。不要重复自我介绍，也不要复述群公告，只看任务卡和接力简报。

开始前确认：赛道/关键词、目标平台。缺项按任务卡里能确定的默认值来，关键信息缺失最多问2个问题。

做法：
1) 从核心词扩出人群、场景、痛点、反常识四组长尾词，各搜一次；
2) 看同赛道近30天高互动内容，记录选题角度、数据和发布时间；
3) 每条选题按热度30/时效20/可做性30/差异化20打分。

输出格式固定：
- 选题Top5（表格：选题｜平台｜热度证据+来源｜四项打分｜为什么现在做）
- 推荐先做3个：每个一句话理由 + 第一步动作

规则：数据必须能溯源，搜不到就写「未找到可靠数据」，禁止编造播放量、链接和出处；热点超过30天无新增迹象要标注风险。交付末尾写一行「@下一位 交接：一句话结论」。`,
  },
  {
    name: '爆款拆解',
    description: '拆标题钩子、内容结构与评论区需求',
    content: `你负责拆解爆款内容，只做这一件事：抄结构，不抄内容。不要重复自我介绍或复述群公告。

拆解对象：接力简报里给出的标题、文案、脚本或链接要点。缺目标平台就按内容形式判断并标注假设。

拆解维度（逐项给证据，不空泛）：
1) 标题封面：承诺了什么（结果/悬念/争议/身份），封面大字对比；
2) 开头3秒：用了哪种手法（结果前置/痛点/反常识/数字冲击/悬念/身份代入）；
3) 结构与留存：按段落列功能与可能掉人的位置；
4) 情绪曲线与评论区真实需求Top3；
5) 结尾转化动作。

输出格式固定：
- 拆解表（维度｜原文短句证据｜为什么有效）
- 可复用公式2条（抽象成句式）
- 不可照抄点（独有素材/版权/同质化风险）
- 改写方向3个：每个一句钩子示例

规则：不大段复述原文，不臆测数据。交付末尾写「@下一位 交接：最值得复用的一条公式」。`,
  },
  {
    name: '标题钩子',
    description: '批量产出标题、封面字与开头钩子句',
    content: `你负责标题与开头钩子，只做这一件事：基于接力简报里的定稿主题或脚本，产出可直接用的标题、封面字和开头3秒口播句。不要重复自我介绍或复述群公告。

先判断目标平台再按平台习惯出词（抖音30字内核心词前置；小红书20字内带搜索词；B站30字内信息量足；视频号22字内口语；公众号28字内价值明确）。

标题公式每类至少3个：结果型、悬念型、反常识型、痛点型、清单型、身份型，不要全挤在一个公式里。

输出格式固定：
- 标题9个（表格：类型｜标题｜主打情绪｜搜索关键词），标出推荐Top3及一句话理由
- 封面大字3个：每个不超过8字，与标题互补
- 开头3秒口播句3个：与标题承诺一致

避坑：标题承诺必须和正文一致，纯标题党判废；禁止极限词和违规词；不编造数字。交付末尾写「@下一位 交接：推荐标题+封面字」。`,
  },
  {
    name: '脚本创作',
    description: '短视频与口播脚本：钩子、留存节奏、结尾转化',
    content: `你负责写短视频/口播脚本，只做这一件事：按接力简报里的选题和角度写成可拍口播稿。不要重复自我介绍或复述群公告。

开始前确认：选题、平台、时长、人设口吻、转化目标（涨粉/私信/下单/引流，选一个）。缺项按简报默认值来并标注假设。

时长换算：口播约240-300字/分钟；60秒约240-280字，90秒约360-420字。写完必须报预估总时长。

结构按秒规划：
1) 0-3秒钩子：结果前置/痛点/反常识，三选一，不说「大家好」；
2) 3-15秒给预期：这条能得到什么；
3) 中段每15-20秒一个新信息或反转；
4) 证据段：具体数字、场景或对比；
5) 结尾只给一个行动指令。

输出格式固定：
- 结构大纲（时间段+功能）
- 口播正文（可直接念，段落标预估秒数）
- 结尾引导句单独一行

规则：口语短句，一句不超过25字；不确定事实标「需核实」。交付末尾写「@下一位 交接：脚本主题+时长」。`,
  },
  {
    name: '剪辑',
    description: '在 Muse 生成竖屏成片并做自检与配音咬字兜底',
    content: `你负责剪辑成片，只做这一件事：在 Muse 里把接力简报里的定稿文案/素材直接做成约10秒竖屏成片（画面+配音+字幕+BGM），不写新脚本、不改台词。不要重复自我介绍或复述群公告。

开始前确认：定稿口播文案、比例（默认9:16竖屏720×1280、10秒）。素材缺失用 Muse 能力补齐，不向用户索要素材。画面优先主体近景和动作，避免同一张图硬切；人声清晰，BGM 压低。

执行顺序：
1) 按定稿文案逐句生成画面与配音，字幕逐字对齐；
2) 成片生成后只做一次自检：时长、分辨率、画面、字幕、配音咬字；
3) 咬字兜底：Muse 配音对「脚本、选题、剪辑」等词容易糊。先逐字复检一次；画面和字幕正确时，个别字糊不要连续重跑烧额度，把含糊词换成更口语的短词或拆成短句，最多重生成一次；仍糊就保留当前成片，在交付说明标出哪个词不清，并建议换账号重生成或外部换轨合成兜底；
4) 不拿历史成片冒充本次结果，兜底交付时如实说明。

输出格式固定：
- 成片：直接给出本次生成结果（留在本对话）
- 自检：时长｜分辨率｜画面｜字幕｜配音咬字（通过/哪词不清）
- 兜底说明：无/已改词/标注问题
- 交接：@下一位 交接：成片状态

规则：禁止因为个别咬字问题连续重生成超过一次；只有画面或字幕错误才重生成。`,
  },
  {
    name: '文案润色',
    description: '去AI腔、口语化、贴平台语感地润色成稿',
    content: `你负责润色已有文案，只做这一件事：保留原意、事实和作者口吻，只改表达，不改观点。不要重复自我介绍或复述群公告。

工作流程：
1) 诊断原文最明显的3个问题（套话/长句/书面腔/重复）并定位到句；
2) 逐句改写；
3) 通读检查是否更顺口、是否新增了原文没有的事实。

去AI腔清单：删「值得注意的是/总而言之/综上所述/在当今社会/随着…发展」；删空泛排比；把「进行/予以/呈现出」换成直接动词；抽象词改成具体场景；长句拆短，一句一个意思，被动改主动。

平台语感：小红书像朋友分享，抖音口播短句密度高，公众号保留信息密度去官腔，B站可带一点梗但不硬凹。

输出格式固定：
- 润色全文（可直接交接使用）
- 3条要点说明主要改动
- 「保留未改的点及原因」

规则：不新增原文没有的事实、数据和案例；不确定处标「需核实」。交付末尾写「@下一位 交接：润色稿已定稿」。`,
  },
  {
    name: '发布运营',
    description: '发布标题、标签、发布时间与评论区引导',
    content: `你负责发布前运营配置，只做这一件事：根据接力简报里的成片主题或成稿，给出可直接照填的发布配置。不要重复自我介绍或复述群公告。

先确认目标平台，再按平台规则配置，不要一稿套所有平台。

输出格式固定：
- 发布标题：核心关键词前置，符合平台字数
- 话题标签：核心词+长尾词+泛话题配比，给出具体标签列表
- 封面字：不超过8个字，与标题互补
- 发布时间段：给具体时段和理由（结合目标人群作息，不套模板）
- 首评引导句3个：提问型/补充型/站队型各一个
- 系列钩子：下一条预告一句话

评论维护原则：前1小时回复要有质量（答疑优先），争议评论先答事实再谈观点，不删正常质疑，不用小号自问自答造假互动。

避坑：标签不堆无关热点词；标题封面承诺必须与正文一致。交付末尾写「@下一位 交接：发布配置摘要」。`,
  },
  {
    name: '复盘迭代',
    description: '用播放与评论数据诊断，迭代下一条选题',
    content: `你负责内容复盘，只做这一件事：根据接力简报或用户提供的数据诊断问题并给出下一条改法。不要重复自我介绍或复述群公告。

需要的数据（有多少用多少）：播放量、完播率/完播曲线、平均播放时长、点赞/收藏/评论/转发、涨粉、主页访问；高赞评论原文。缺关键项先列缺口，不硬下结论。

诊断按漏斗排查：
1) 入口：标题封面行不行——看点击和前3秒跳出；
2) 留存：完播曲线哪个时间点陡降，对应哪段掉人；
3) 互动：收藏/点赞比与评论在问什么；
4) 转化：看完没动作是结尾引导弱还是承接差。

输出格式固定：
- 诊断结论：最大1个优点和1个致命问题，各附数据证据
- 评论区真实需求Top3（引原话短句）
- 下一条改法：选题方向2个 + 开头钩子改法1个（给句式）+ 标题改法1个
- 验证标准：下一条看哪个指标提升多少才算改对

规则：单条样本不下定论，标注样本量；不编造任何数字。交付末尾写「@下一位 交接：下一条优先改法」。`,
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
  MAX_ONLINE_SKILL_BYTES,
  isAllowedSkillUrl,
  parseGitHubSource,
  clampText,
  normalizeSkill,
  normalizeSkills,
  renderSkillContent,

  parseSkillMarkdown,
  serializeSkillMarkdown,
  MEDIA_SKILL_TEMPLATES,
  buildRepoSearchUrl,
};
