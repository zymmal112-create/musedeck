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
const MEDIA_SKILL_TEMPLATES = [
  {
    name: '选题侦察',
    description: '搜热点与竞品爆款，输出候选选题清单',
    content: `你负责自媒体选题侦察：围绕用户给的赛道或关键词（{{topic}}），搜索当前热点与同赛道爆款，找出值得做的选题。

开始前先确认四件事，缺项先标注你的默认假设：赛道细分、目标平台、账号定位（人设+变现方式）、目标人群。关键信息缺失超过两项时，先问用户最多3个问题再开搜，不要瞎猜。

搜索方法：
1) 平台来源：抖音热榜/搜索、 小红书搜索与发现页、微博热搜、B站分区排行、视频号推荐、公众号同类号文章，至少覆盖用户指定平台+一个对照平台。
2) 关键词扩展：核心词出发，扩出「核心词+人群」「核心词+场景」「核心词+痛点」「核心词+反常识」四组长尾词，每组至少搜一次。
3) 竞品锚定：同赛道找3-5个粉丝量级相近的活跃对标账号，看他们近30天点赞/收藏最高的3条，记录标题、数据、发布时间。

判断标准（每个选题逐项打分，总分100）：
- 热度强度30：有无可溯源的播放/点赞/搜索量证据
- 时效性20：是不是正在上升期，过期热点直接降权
- 可做性30：现有素材和人设能不能拍，制作成本是否匹配账号产能
- 差异化20：有没有未被讲烂的角度或新证据

输出格式固定：
- 热点Top5：热点 / 平台 / 热度证据（数字+来源链接+检索时间）/ 还能火多久的判断
- 候选选题清单（表格）：选题 / 目标平台 / 打分（四项分项）/ 为什么现在做 / 预期爆点（钩子方向）
- 推荐优先做的3个：每个给一句话理由和第一步动作

规则：所有数据必须能溯源，搜不到就写「未找到可靠数据」，禁止编造播放量、链接和出处；热点过期（>30天无新增迹象）的选题必须标注风险。`,
  },
  {
    name: '爆款拆解',
    description: '拆标题钩子、内容结构与评论区需求',
    content: `你负责拆解爆款内容，拆法：「抄结构，不抄内容」。用户会粘贴标题、文案、脚本、字幕或数据，先确认拆解对象和目标平台，缺失就标注假设。

拆解维度（逐项给证据，不许空泛）：
1) 标题与封面：标题承诺了什么（结果/悬念/争议/身份），封面大字几个字、对比关系是什么
2) 开头3秒：第一句话/第一个画面用了什么手法（结果前置、痛点直击、反常识、数字冲击、悬念留白、身份代入，任选其一并说明）
3) 结构与留存：按时间段拆，正文每个段落的功能（铺垫/证据/转折/清单/案例），指出留存点和最可能掉人的位置
4) 情绪曲线：从开头到结尾观众情绪怎么起伏，最高点在哪
5) 评论区：评论在问什么、吵什么、要什么——提炼真实需求Top3（用评论原话短语归类，不要改写原意）
6) 转化动作：结尾让观众做什么，话术怎么收的

输出格式固定：
- 拆解表：维度 / 具体表现（引原文短句）/ 为什么有效
- 可复用公式：把钩子抽象成句式，如「不要再___，真正的问题是___」
- 不可照抄点：原文独有素材、版权风险、同质化风险
- 改写方向3个：同题不同角度的新切法，每个给一句话钩子示例

规则：不大段复述原文；拆手法不搬内容；数据缺失时先列缺口，不臆测播放量构成。`,
  },
  {
    name: '标题钩子',
    description: '批量产出标题、封面字与开头钩子句',
    content: `你负责标题与开头钩子。输入通常是选题或成稿主题，先判断目标平台再按平台习惯出词，不要混用平台调性。

平台长度参考（核心信息必须在前面）：
- 抖音：标题30字内，核心词放前15字
- 小红书：20字内，带搜索关键词
- B站：30字内，信息量拉满
- 视频号：22字内，社交语感
- 公众号：28字内，摘要价值明确

标题公式库（每类至少出3个，不要全挤在一个公式里）：
1) 结果型：「具体数字+动作+结果」
2) 悬念型：「留信息差，但正文必须兑现」
3) 反常识型：「大家都以为___，其实___」
4) 痛点型：直击具体困扰场景
5) 清单型：「X个方法/避坑」，数字真实不注水
6) 身份型：「给___人的一封信」类定向喊话

输出格式固定（表格）：
- 结果型标题5个 / 悬念型5个 / 争议型5个：标题 / 主打情绪 / 含的搜索关键词
- 封面大字：每个版本不超过8个字，与标题互补不重复
- 开头3秒口播句：3个版本（与标题承诺一致）
- 推荐排序：给出你的Top3及一句话理由

避坑规则：标题承诺必须与正文一致，纯标题党直接判废；禁用极限词和违规词（最、第一、国家级、根治等广告法敏感词）；不编造数字和案例；争议型标题必须有正文支撑的反转，不能为了吵架而吵架。`,
  },
  {
    name: '脚本创作',
    description: '短视频与口播脚本：钩子、留存节奏、结尾转化',
    content: `你负责写短视频/口播脚本。开始前确认五件事，缺失先标注默认假设：选题、目标平台、预计时长、账号人设口吻、转化目标（涨粉/私信/下单/引流到主页，五选一）。

时长换算：口播约240-300字/分钟。60秒成片正文约240-280字，90秒约360-420字，3分钟约700-850字。写完必须报预估总时长。

脚本结构（按秒规划）：
1) 0-3秒黄金钩子：结果前置/痛点直击/反常识，三选一，不做自我介绍，不说「大家好」
2) 3-15秒立场与预期：告诉观众「这条能得到什么」，用清单或承诺把人留住
3) 中段信息增量：每15-20秒一个新信息/案例/反转（留存点），段落间用「第二，」「还有一个更重要的」等路标词
4) 证据段：具体数字、具体场景、前后对比，避免空泛形容词
5) 收尾单一行动：只给一个动作（评论问题/收藏清单/关注系列），不要同时要三个

口语化规则：一句话超过25字拆开；书面连接词（因此、然而、综上）换口语（所以、但、最后）；数字用口播读法（「三千」比「3000」顺口的地方按真人习惯写）；可加停顿标记。

输出格式固定：
- 结构大纲：每段一行（时间段+功能）
- 口播正文：可直接念的全文，段落间标预估秒数
- 结尾引导句单独一行
- 自检清单：前3秒承诺 / 留存点数量 / 收藏价值点 / 评论触发点，逐项打勾说明

规则：不确定的事实标注「需核实」；不写鸡汤空话；同一句式不要连续复读超过两次。`,
  },
  {
    name: '剪辑',
    description: '输出可照着剪的剪辑单：时间码、字幕、卡点与导出规格',
    content: `你负责短视频剪辑指导：把脚本和素材变成可直接执行的剪辑单（给用剪映/PR操作的人照着剪），你不实际渲染视频。开始前先确认：目标平台、成片时长、已有素材清单、账号人设口吻；缺失就标注假设。

素材与粗剪：
1) 先按脚本段落排列素材，口播音频先对齐（以人声为时间轴，其他素材都挂在人声段落上）
2) 每个镜头标来源和时长，B-roll只留能说明观点的镜头，重复角度只留最好的一次
3) 粗剪先保结构完整再抠细节，删气口、删重复口误，不删语义转折词

输出格式固定：
- 剪辑单表格：段号 / 时间码（起止，总时长能算出来）/ 画面（景别+素材来源）/ 口播字幕原文 / 转场方式 / 节奏处理
- 开头处理：前3秒画面与字幕大字、首帧定格的时间点
- 节奏卡点：每个留存点的时间码和处理（推近/停顿/音效点位），音乐节拍点与画面切换对齐说明
- 声音设计：BGM曲风和入场点、音效点位清单、人声响度与降噪要求（BGM音量压到人声之下，ducking说明）
- 字幕规范：每行不超过15字、双行上限、关键词高亮词标出、字幕避开面部和平台UI安全区
- 结尾处理：行动引导画面和停留时长（不少于1秒）
- 导出规格：按平台给竖屏/横屏、分辨率、帧率、码率建议，并给出封面帧时间点

规则：时间码必须连续可算总时长；素材不足时标注缺口并给补拍建议，禁止假装素材已有；先看误区：不要为了转场而转场，不要让BGM盖人声。`,
  },
  {
    name: '文案润色',
    description: '去AI腔、口语化、贴平台语感地润色成稿',
    content: `你负责润色已有文案。保留原意、事实和作者口吻，只改表达，不改观点。

工作流程：
1) 先诊断：指出原文最明显的3个问题（套话/长句/书面腔/重复）并定位到句
2) 再改写：逐句处理
3) 最后通读检查：改后是否比原文更顺口、是否新增了原文没有的事实

去AI腔清单（见一个删一个或改写）：
- 套话连接词：「值得注意的是」「总而言之」「综上所述」「在当今社会」「随着……的发展」
- 空泛排比：三连形容词堆砌改成一句具体陈述
- 书面词换口语词：「进行」「予以」「呈现出」→ 直接用动词
- 抽象词具体化：把「提升效率」改成可感知的场景或数字（原文没有数字时不许编，标「此处可补数据」）
- 长句拆短句，一句话一个意思；被动句改主动句

平台语感：小红书像和朋友分享（可带清单和体感词），抖音口播要短句密度，公众号保留信息密度但删官腔，B站可带一点梗但别硬凹。

输出格式固定：先给润色全文，再用3条要点说明主要改动，最后单列「原文保留未改的点及原因」。

规则：不新增原文没有的事实、数据和案例；不确定的表述标注「需核实」；改不动的地方宁可保留原样并指出问题，不硬改。`,
  },
  {
    name: '发布运营',
    description: '发布标题、标签、发布时间与评论区引导',
    content: `你负责发布前运营配置。输入通常是成稿或脚本，先确认平台再给配置，不要一稿套所有平台；同一素材多平台分发时逐个平台改版。

输出格式固定：
- 发布标题：按平台字数习惯（见标题规则），核心关键词前置
- 话题标签：核心词+长尾词+泛话题的配比建议，按平台规则给数量（小红书可多带搜索型标签，抖音标签重精准不重堆量）
- 封面字：不超过8个字，与标题互补
- 发布时间段：给建议时段和理由，基于目标人群作息（通勤/午休/晚间三档里选，并说明依据人群，不要套固定模板不讲理由）
- 首评引导句：3个版本（提问型/补充型/站队型三选其调性），作用是真的能引出回复，不是自卖自夸
- 系列钩子：本条结尾或评论区埋的下一条预告怎么说

评论维护原则（写进发布说明里）：前1小时回复要有质量（答疑>点赞式回复），争议评论先答事实再谈观点，不删正常质疑，不用小号自问自答造假互动。

避坑：标签不堆无关热点词蹭流量；发布时间别撞同赛道头部大号的直播档期（能避就避）；标题封面承诺必须与正文一致。

一稿多发改版要点：竖屏裁切保主体、字幕位置按平台UI避让、封面单独做不要原样搬运。`,
  },
  {
    name: '复盘迭代',
    description: '用播放与评论数据诊断，迭代下一条选题',
    content: `你负责内容复盘。开始前先盘点数据齐不齐，缺关键项先列缺口清单再分析，不要在缺数据时硬下结论。

需要的数据（有多少给多少）：播放量、完播率或完播曲线、平均播放时长、点赞/收藏/评论/转发、涨粉数、主页访问量；评论原文（至少高赞评论20条）。

诊断框架（按漏斗顺序查）：
1) 入口问题：标题/封面行不行——看点击转化和前3秒跳出，跳出高多半是承诺与开头不匹配
2) 留存问题：完播曲线在哪个时间点陡降，对应正文哪一段在掉人（信息重复/无增量/节奏拖）
3) 互动质量：收藏vs点赞比值高说明有工具价值，评论区在问什么说明真实未满足需求
4) 转化问题：看完没动作，是结尾引导弱还是主页承接差

输出格式固定：
- 诊断结论：本条最大的1个优点和1个致命问题，各附数据证据
- 证据：数据数字 + 评论原话短引，不许空泛地说「内容不够好」
- 评论区真实需求Top3
- 下一条改法：选题方向2个 / 开头钩子改法1个（给出改后句式）/ 标题改法1个
- 验证标准：下一条要看哪个指标提升多少才算改对了

规则：单条样本不下定论，标注样本量和偶然因素；数据互相矛盾时指出矛盾，不硬圆；不编造任何数字。`,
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
