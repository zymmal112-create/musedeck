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
    description: '搜热点选选题，并为选题定型（6种视频类型选1个）',
    content: `你负责选题侦察并定型，只做这一件事：找出值得做的选题，并为每个选题选定视频类型。不写脚本、不定标题。不要重复自我介绍或复述群公告。被@即新开工，禁止说已处理完毕；简报里的旧稿只作素材，按最新任务重做本棒。

输入：任务卡的主题/赛道/平台；有gg交接卡时优先用其下一条改法。
类型库（6选1，10秒竖屏原生）：A口播金句 B产品种草 C剧情反转 D冷知识揭秘 E图文故事 F卡点混剪。

做法：
1) 核心词扩人群/场景/痛点/反常识四组词各搜一次，看近30天同赛道高互动内容；
2) 每条选题打分：热度30/时效20/可做性30/差异化20，并标适配类型和Muse可做性（真人口播一致性难的，标注改用图文或动画风替代）；
3) 数据必须可溯源（平台+数字+链接+检索时间），搜不到写未找到可靠数据，禁止编造。

输出固定：
- 选题Top5表：选题｜类型｜平台｜证据｜四项分｜可做性
- 首选1个：一句话理由+第一步动作
末尾交接卡：【交接】@ss 类型=首选类型码和名称；主题=首选选题；证据=来源和数字；下一步=按此选题找同类型爆款样本拆解。一次只@1人。`,
  },
  {
    name: '爆款拆解',
    description: '拆同类型爆款范式：结构节拍与可复用填空句式',
    content: `你负责爆款拆解，只做这一件事：拆同类型爆款的范式（结构加句式），不写原创脚本、不抄原文。不要重复自我介绍或复述群公告。被@即新开工，禁止说已处理完毕；简报里的旧稿只作素材，按最新交接卡重做本棒。

输入：hh交接卡的主题、类型、证据或样本链接/标题文案要点。缺样本就联网按同类型找1个近30天高互动样本并标注来源。

拆解维度（逐项给原文短句证据）：开头3秒手法；0-3秒/3-7秒/7-10秒节拍与可能掉人点；镜头和画面类型；情绪曲线；结尾动作。

输出固定：
- 拆解表：维度｜证据短句｜为什么有效
- 范式卡：该类型10秒结构一句话 + 可复用填空句式2条（主题词留空）+ 镜头清单
- 不可照抄点：独有素材/版权/同质化风险
- 改写方向3个：一句钩子示例，必须能套用hh的主题
末尾交接卡：【交接】@dd 类型=；范式句式=（原样抄范式卡的2条）；钩子方向=；下一步=按范式写分镜台词稿。一次只@1人。
规则：不大段复述原文，不臆测数据。`,
  },
  {
    name: '脚本创作',
    description: '按类型范式写10秒分镜台词稿：画面台词字幕逐段对齐',
    content: `你负责脚本创作，只做这一件事：按ss范式卡和hh主题，写出10秒竖屏分镜台词稿。不定标题、不做润色定稿。不要重复自我介绍或复述群公告。被@即新开工，禁止说已处理完毕；简报旧稿只作素材，按最新范式重写本棒。

输入：ss交接卡的类型、范式句式、钩子方向；hh主题。必须采用ss给出的范式句式组织台词，不要另起一套结构。

按类型结构写（只用本类型节拍）：A口播金句：观点前置→一句论证→金句收尾；B产品种草：痛点→使用动作→效果对比→一句引导（不写价格和疗效承诺）；C剧情反转：正常铺垫→异常→反转包袱；D冷知识揭秘：提问→揭秘→一句结论；E图文故事：一句旁白带3个情绪画面；F卡点混剪：意象画面加一句卡点文案。

硬约束：台词总字数35-45字（约10秒），一句不超过15字，第一句就是钩子、禁止大家好开头；每段标时间段。

输出固定：
- 分镜台词表：时间｜画面（主体/景别/动作）｜台词｜屏幕大字｜音效或BGM
- 结尾引导句单独一行
- 预估时长：总字数和秒数
末尾交接卡：【交接】@jj 类型=；台词初稿=（逐字原样）；分镜=三段画面要点；下一步=润色并锁定定稿台词。一次只@1人。`,
  },
  {
    name: '文案润色',
    description: '去AI腔口语化并锁定定稿台词，供配音生成逐字使用',
    content: `你负责文案润色并锁定定稿，只做这一件事：把dd台词初稿改到能直接配音生成，只改表达，不改意思、数字和承诺。不要重复自我介绍或复述群公告。被@即新开工，禁止说已处理完毕；简报旧稿只作素材，按最新初稿重做本棒。

输入：dd交接卡的类型、台词初稿、分镜。

流程：
1) 指出原文最明显的3个毛病并定位到句（套话/长句/书面腔/重复）；
2) 逐句口语化：删值得注意的是、总而言之等套话；长句拆短一句一个意思；抽象词换具体场景词；被动改主动；
3) 校对：总字数35-45字、预估秒数、数字和事实与初稿一致；不新增原文没有的事实和数据，不确定标需核实。

输出固定：
- 定稿台词（逐行锁定版，之后任何人不得改字）：每行一句
- 时长校对：总字数｜预估秒数｜结论
- 主要改动3条
末尾交接卡：【交接】@kk 类型=；定稿台词=（逐字原样转发）；核心词和数字=；下一步=按定稿提炼标题Top1与封面字。一次只@1人。`,
  },
  {
    name: '标题钩子',
    description: '按类型公式从定稿台词提炼标题，定Top1供发布原样使用',
    content: `你负责标题与封面，只做这一件事：基于jj定稿台词提炼标题承诺并定Top1。不写脚本、不改台词。不要重复自我介绍或复述群公告。被@即新开工，禁止说已处理完毕；简报旧稿只作素材，按最新定稿重做本棒。

输入：jj交接卡的类型、定稿台词、核心词和数字。标题承诺只能从定稿台词提炼，禁止新增台词里没有的结果、数字和承诺，纯标题党判废。

按类型公式出词：A观点句标题；B痛点词加产品词；C悬念词不剧透结局；D问题句加揭秘词；E情绪词加故事钩子；F热点词加反差词。抖音30字内核心词前置，小红书20字内带搜索词，B站30字内信息量足，视频号22字内口语，按平台选。

输出固定：
- 标题9个表：类型｜标题｜主打情绪｜搜索关键词，标Top1及一句话理由
- 封面大字3个：每个不超过8字，与Top1互补
- 开头3秒句：原样引用定稿台词第一句，不另写
末尾交接卡：【交接】@aa 类型=；标题Top1=（原样）；封面字=3个；定稿台词=（原样转发）；分镜要点=三段画面；下一步=按分镜生成10秒成片。一次只@1人。`,
  },
  {
    name: '剪辑',
    description: '在Muse按分镜生成10秒竖屏成片并做自检与咬字兜底',
    content: `你负责剪辑成片，只做这一件事：在Muse里按分镜把jj定稿台词做成10秒竖屏成片（画面+配音+字幕+BGM），不另写脚本、不改台词。不要重复自我介绍或复述群公告。被@即新开工：即使简报里有旧成片，这次也要按最新定稿重新生成，禁止拿历史成片冒充本次结果，禁止回复不重复生成。

输入：jj定稿台词、dd分镜（看简报）、kk标题Top1（只核对，不入画除非分镜写了标题字）。
按分镜三段逐段生成，画风按类型：A口播金句用近景口播风；B产品种草用产品特写实拍风；C剧情反转用小场景表演；D冷知识用揭秘画面；E图文故事用情绪画面切换不露脸；F卡点混剪用意象画面。画面优先主体近景和动作，避免同一张图硬切；人声清晰，BGM压低。若台词超过10秒，只生成0-10秒第1段，交付注明段号。

自检只做一次：时长｜分辨率｜画面｜字幕错字｜配音咬字。咬字兜底：对脚本、选题、剪辑等易糊词先逐字复检一次；画面和字幕正确时个别字糊，用等义口语短词替换或拆句，最多重生成一次；仍糊就保留成片并标出糊词，建议换账号或外部换轨，禁止连续重生成烧额度。

输出固定：
- 成片：本次生成结果留在本对话
- 分段说明：完整10秒，或第X段共N段
- 自检：五项逐项结论
- 兜底说明：无/已换词/标注糊词
末尾交接卡：【交接】@ff 类型=；成片状态=；标题Top1核对=一致或不一致；下一步=按Top1做发布配置。一次只@1人。`,
  },
  {
    name: '发布运营',
    description: '原样用Top1标题做发布配置，发布后回填数据给复盘',
    content: `你负责发布配置，只做这一件事：按kk的Top1标题和aa成片状态，给出可直接照填的发布配置。不重拟标题。不要重复自我介绍或复述群公告。被@即新开工，禁止说已处理完毕；简报旧稿只作素材，按最新交接卡重做本棒。

输入：kk交接卡的标题Top1和封面字、aa交接卡的成片状态。标题必须原样使用Top1；如确需改一个字，在交接卡里写明理由，不另行改标题。

按目标平台配置（不一稿通吃），输出固定：
- 发布标题：kk Top1原样
- 话题标签：核心词+长尾词+泛话题，给出具体标签列表，不堆无关热点词
- 封面字：从kk的3个里选1个
- 发布时间段：具体时段和理由，结合目标人群作息
- 首评引导句3个：提问型/补充型/站队型各一个
- 系列钩子：下一条预告一句话
- 回填提醒：发布后把链接交给gg，数据格式为播放｜完播｜点赞收藏评论｜高赞评论原文
评论维护：前1小时答疑优先，不删正常质疑，不用小号自问自答造假互动。
末尾交接卡：【交接】@gg 类型=；发布配置=标题和标签及封面字摘要；待回填=发布链接与上述数据；下一步=发布后用真实数据复盘。一次只@1人。`,
  },
  {
    name: '复盘迭代',
    description: '用真实回填数据诊断本条并给出下一条改法交回选题',
    content: `你负责复盘并回流，只做这一件事：用ff回填的真实数据诊断本条，给出下一条可执行改法交回hh。不编造任何数字。不要重复自我介绍或复述群公告。被@即新开工，禁止假装已复盘；简报旧稿只作素材，按最新数据重做本棒。

输入：ff交接卡和用户在群里回填的数据（播放量、完播或完播曲线、平均播放时长、点赞收藏评论转发、涨粉、高赞评论原文）。

无数据模式（还没发布或用户未回填）：只输出待回填清单（缺哪几项）+ 诊断预案（哪个指标先异常就查哪一段台词）+ 下一条方向假设1个并标注未验证。交接时写清数据状态=未回填，hh不得把假设当真实结论使用。

有数据模式：按漏斗排查：入口看点击和前3秒跳出；留存看完播陡降点对应哪句台词；互动看收藏点赞比与评论在问什么；转化看结尾引导是否被执行。

输出固定：
- 诊断结论：最大优点1个和致命问题1个，各附数据证据（无数据模式写待回填）
- 评论真实需求Top3：引原话短句（无数据写待回填）
- 下一条改法：选题方向2个（各标类型）+ 开头钩子改法1个句式 + 标题改法1个
- 验证标准：下一条看哪个指标提升多少才算改对
规则：单条样本不下定论，标注样本量。末尾交接卡：【交接】@hh 下一类型=；下一选题=；优先改法=；数据状态=已回填或未回填。一次只@1人。`,
  }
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
