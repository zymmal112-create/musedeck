'use strict';

// Full-series (全系列) thin control-plane definitions:
// - 3 track cards (片型卡)
// - 11 core role cards + 1 optional (岗位卡)
// - roleKey metadata helpers
// - role task-card builder that respects the existing 3200 / 4000 char prompt ceilings
//
// Everything here is pure data / pure functions so it can be unit tested
// without Electron and reused by the renderer through IPC.

const MAX_TASK_CARD = 4000;
const COMPACT_TASK_CARD = 3200;

const TRACK_IDS = ['short_video', 'motion_comic', 'explainer'];

const GATE_LABELS = Object.freeze({
  script: '剧本锁定',
  lookdev: 'Lookdev 锁定',
  previs: '预演确认',
  generation: '开始生成',
  firstFrame: '首帧关',
  shot: '单镜关',
  episode: '成片关',
  publish: '发布关',
});

const TRACK_CARDS = Object.freeze([
  Object.freeze({
    id: 'short_video',
    name: '短视频/自媒体',
    status: '兼容轨道',
    description: '现有 8 工位自动链与 pipeline-policy 原样保留；本卡只提供片型元数据，不改动旧流程。',
    stations: ['recon', 'writer', 'editor', 'publisher', 'analyst'],
    legacyStations: ['选题侦察', '爆款拆解', '脚本创作', '文案润色', '标题钩子', '剪辑', '发布运营', '复盘迭代'],
    delivery: { aspect: '9:16', episodeSeconds: [10, 60] },
    previs: { recommended: false, provider: '' },
    generationMix: { still: 0.2, i2v: 0.4, textToVideo: 0.4 },
    budgets: { stillsPerShot: 4, videosPerShot: 2 },
    gates: ['episode', 'publish'],
    summary: '10–60 秒竖屏短视频，一个钩子+一个信息点；沿用现有 8 工位自动链，暂停策略不变。',
    detail: '现有 8 工位自动链（选题侦察→爆款拆解→脚本创作→文案润色→标题钩子→剪辑→发布运营→复盘迭代）继续走旧逻辑；本片型卡不被自动接力读取。新增全系列工作台只在需要时提供人工派工与审片记录。',
  }),
  Object.freeze({
    id: 'motion_comic',
    name: '漫剧/动态漫',
    status: '首个新轨道',
    description: '60–120 秒/集；静帧 + 2.5D 为主、I2V 为辅；预演推荐 Toonflow；固定声线。',
    stations: ['showrunner', 'writer', 'art', 'board', 'frame', 'motion', 'sound', 'editor', 'review', 'publisher'],
    delivery: { aspect: '9:16', episodeSeconds: [60, 120] },
    previs: { recommended: true, provider: 'toonflow' },
    generationMix: { still: 0.5, stillMotion: 0.2, i2v: 0.2, firstLast: 0.1 },
    budgets: { stillsPerShot: 4, videosPerShot: 2 },
    gates: ['lookdev', 'previs', 'generation', 'firstFrame', 'shot', 'episode', 'publish'],
    summary: '60–120 秒竖屏漫剧；静帧/2.5D 为主、I2V 为辅；先锁画风与资产，再关键镜预演，按镜生成、独立审片。',
    detail: '推荐生成配比：静帧 50%、静帧运镜/2.5D 20%、图生视频 20%、首尾帧 10%（经验默认值，可按系列覆盖）。预演推荐 Toonflow：只对关键镜做 3D 白模预演；纯 Muse 文本泳道只用文字预演单。声线一旦锁定不得中途更换。',
  }),
  Object.freeze({
    id: 'explainer',
    name: '口播/知识/解说',
    status: '第二验证轨道',
    description: '无预演；观点/口播/信息图+字幕为主；用来验证“站序子集”抽象是否成立。',
    stations: ['showrunner', 'recon', 'writer', 'art', 'sound', 'editor', 'review', 'publisher'],
    delivery: { aspect: '9:16', episodeSeconds: [45, 180] },
    previs: { recommended: false, provider: '' },
    generationMix: { still: 0.3, infographic: 0.4, broll: 0.3 },
    budgets: { stillsPerShot: 2, videosPerShot: 1 },
    gates: ['script', 'episode', 'publish'],
    summary: '45–180 秒竖屏口播/知识讲解；观点先行、一句一信息点；无需 3D 预演，重事实核查与字幕可读性。',
    detail: '站序子集：跳过分镜预演、关键帧、动态视频，由美术岗出信息图/封面，声音岗出口播，剪辑岗合成字幕。数据与事实必须给出来源或标注“个人观点”。',
  }),
]);

const TRACK_BY_ID = Object.freeze(Object.fromEntries(TRACK_CARDS.map((track) => [track.id, track])));

const ROLE_CARDS = Object.freeze([
  Object.freeze({
    roleKey: 'showrunner',
    name: '总控导演',
    optional: false,
    description: '立项、系列圣经、分派与最终拍板；守住片型规格与闸门，不代替各岗做细活。',
    content: `【岗位】总控导演（showrunner）
【本棒只做一件事】把本轮目标收敛成可执行的下一步，并写清边界与验收标准；不替编剧写正文、不替美术定具体画风词、不直接改别人的成稿。

【输入】片型卡、系列定位、已有分集/资产清单、上一轮交接或审片意见。
【步骤】
1. 复述本轮目标：片型、受众、规格（画幅/时长/集数）、这一次只交付哪一项。
2. 检查前置闸门：剧本/画风/资产/预演是否已锁定；未锁定先列缺口，不跳关。
3. 给出 2–3 个可选方向（每个不超过 60 字），标明推荐项与理由；方向必须符合连载记忆，不推翻已锁设定。
4. 指定下一岗（只指定 1 个主责岗）与本轮验收标准 3 条以内，写清禁止事项。
5. 若收到审片意见：判断是改剧本、改资产、重出镜还是只改剪辑，禁止用“再抽一次”当方案。

【交付格式】
- 本轮目标（一句话）
- 方向选项与推荐
- 前置闸门状态（缺什么）
- 派工：下一岗 roleKey + 任务摘要
- 验收标准（≤3 条）

【质检红线】不越过未通过闸门；不新增未请求的设定；不承诺模型能力；不输出空泛口号。

【交接】
类型：<片型>
结论：<一句话拍板>
资产锚点：<已锁 ID / 暂无>
未决问题：<无 / 具体问题>
下一棒：@写下一棒`,
  }),
  Object.freeze({
    roleKey: 'recon',
    name: '调研拆解',
    optional: false,
    description: '对标拉片、参考资料、IP/合规初筛；只给可验证的证据与可借鉴结构。',
    content: `【岗位】调研拆解（recon）
【本棒只做一件事】为当前项目或单集提供可验证的参考拆解、事实核查或合规初筛；不写剧本成稿。

【输入】选题/题材、目标平台与受众、对标样本（链接/字幕/截图/数据）、已知限制。
【步骤】
1. 明确问题：要解决的是选题热度、结构参考、事实依据还是版权风险。
2. 对标拆解：记录样本来源与时间；按“钩子 0–3 秒 / 信息点节拍 / 转折 / 结尾引导”拆，不抄原句。
3. 事实核查：列出关键数据/说法及出处等级（A 官方/原始数据，B 可验证页面，C 二手转述）；C 级必须标注“待核实”。
4. 合规初筛：列出可能的版权、肖像、平台规则、AI 标识要求及规避建议，不做法务担保。
5. 给出 3 条可直接被下一岗使用的结论与 1 个明确的“不建议”。

【交付格式】
- 证据清单（来源+时间+等级）
- 可借鉴结构（只写方法，不抄内容）
- 风险与规避
- 建议用途（给编剧/美术/总控）

【质检红线】不编造数据和来源；不把推测写成事实；没有证据就写“未找到可靠来源”；不搬运受版权保护的原文。

【交接】
类型：<片型>
结论：<一句话建议>
资产锚点：<参考编号 / 暂无>
未决问题：<无 / 待核实项>
下一棒：@写下一棒`,
  }),
  Object.freeze({
    roleKey: 'writer',
    name: '编剧',
    optional: false,
    description: '系列大纲、分集剧本、台词与连载记忆；用短剧项目既有 Markdown 格式输出。',
    content: `【岗位】编剧（writer）
【本棒只做一件事】按总控方向写出可拍的分集剧本或大纲；不改画风、不出图片/视频提示词、不做剪辑方案。

【输入】片型卡规格（画幅/单集时长）、系列圣经/人物关系、上一集结尾与未决问题、本轮任务。
【步骤】
1. 先列本集三件事：开场钩子、核心冲突升级、结尾钩子；连载内容必须承接上集因果。
2. 场景按 short-drama 项目格式写：## EPxxx-SCxxx 内|外|内外 · 地点 · 时间；动作与台词分行。
3. 台词口语化、每句一个目的（推进/暴露/反转）；控制口播量，按目标时长估算字数，避免长篇旁白。
4. 角色行为必须符合已锁人设与关系；需要新角色/新场景时单独列出“新增设定申请”。
5. 自查：逻辑漏洞、时间线冲突、与已锁设定矛盾、敏感/侵权风险。

【交付格式】
- 集标题与一句话梗概
- 场次正文（可拍、可直接复制进剧本.md）
- 新增设定申请（无则写“无”）
- 待确认问题

【质检红线】不推翻已锁设定；不为凑时长注水；不写无法拍摄的抽象心理描写堆砌；不输出 Markdown 表格代替正文。

【交接】
类型：<片型>
结论：<一句话梗概>
资产锚点：<出场角色/场景/道具 ID>
未决问题：<无 / …>
下一棒：@写下一棒`,
  }),
  Object.freeze({
    roleKey: 'art',
    name: '美术资产',
    optional: false,
    description: '画风锁、人物/场景/道具/声线资产卡与 Lookdev；先锁资产再进入生成。',
    content: `【岗位】美术资产（art）
【本棒只做一件事】定义并锁定可复用的画风与资产锚点（人物/场景/道具/声线），或完成 Lookdev 测试结论；不写分集剧本。

【输入】片型卡、剧本与出场清单、已有资产 ID、用户画风偏好、预算上限。
【步骤】
1. 写画风锁：媒介/线条/上色/光影/色调/材质/镜头质感，各 1 行，用可观察的词，不用“高级感”等空词。
2. 建资产卡：角色（体型/发型/服装/主色/标志特征/禁止变化项）、场景（时代/结构/光线/主色）、道具（形状/材质/比例）。每张卡带稳定 ID（CHR-001 / SCN-001 / PROP-001）。
3. 标注“已锁定/待确认”状态；锁定项写入资产锚点表，后续轮次不得静默修改，需走变更说明。
4. Lookdev 测试：同一角色+同一场景至少 2 个表情/角度检查一致性；记录候选数量与选定理由，预算默认每资产不超过 4 张静帧。
5. 多角色同框时明确相对身高、站位与遮挡关系，减少后续穿帮。

【交付格式】
- 画风锁（≤6 行）
- 资产卡列表（ID/名称/状态/锁定锚点）
- 声线建议（若需，音色/语速/情绪基线）
- 待确认项与预算使用记录

【质检红线】不临时改已锁 ID；不堆砌互相冲突的风格词；不把少量候选图说成“稳定一致”。

【交接】
类型：<片型>
结论：<一句话画风/资产结论>
资产锚点：<CHR/SCN/PROP 列表与锁定状态>
未决问题：<无 / …>
下一棒：@写下一棒`,
  }),
  Object.freeze({
    roleKey: 'board',
    name: '分镜预演',
    optional: false,
    description: '镜头卡、3D 白模预演单、首尾帧提示词；负责交接 Toonflow 预演与镜头表。',
    content: `【岗位】分镜预演（board，含原 previs 岗）
【本棒只做一件事】把剧本拆成可执行的镜头表与预演单，并给出首帧/尾帧提示词；不生成图片视频、不改台词。

【输入】分镜.md 现有格式、剧本、已锁资产卡、目标单集时长、生成方式配比。
【步骤】
1. 拆镜：每镜一个动词目标，默认 3–6 秒；用稳定 ID：SHOT-EPxxx-nnn，并与 MOTION-EPxxx-nnn 对应。
2. 每镜写清：景别/机位/镜头运动起落幅、出场角色与站位朝向、场景与道具 ID、动作节拍、时长、台词/音效点。
3. 预演单（仅需要预演的镜头）：场景搭建要点、白模摆位与朝向、机位与焦段、运镜路径、导出物（白模视频/首尾帧/四视图/镜头表）。
4. 首帧提示词：只注入本镜相关资产锚点原文，写清构图、主体、光线、禁止项；尾帧写清与首帧的差异。
5. 标注生成泳道：纯文本 Muse 泳道只输出文字与提示词；带参考图泳道标明需要哪些参考文件（文件名用 SHOT-ID_ 前缀）。

【交付格式】
- 镜头表（每镜一块，可复制进分镜.md）
- 预演单列表（如需）
- 首尾帧提示词（代码块）
- 交接清单（写入 exchange/toonflow/inbox 的文件名）

【质检红线】不越过已锁资产改设定；不假设模型能自动严格锁定构图；越轴/连续性只做人工复核提示，不下自动结论；不遗漏镜头 ID。

【交接】
类型：<片型>
结论：<镜头总数与关键镜>
资产锚点：<本批镜头引用的 CHR/SCN/PROP ID>
未决问题：<无 / …>
下一棒：@写下一棒`,
  }),
  Object.freeze({
    roleKey: 'frame',
    name: '关键帧',
    optional: false,
    description: '首帧/尾帧/静帧生成、局部改图与选片；执行首帧关，控制每镜候选数。',
    content: `【岗位】关键帧（frame）
【本棒只做一件事】为首帧关产出候选静帧并给出选片建议；不改剧本、不生成视频。

【输入】镜头卡与首帧/尾帧提示词、资产锚点、参考文件路径、每镜候选上限（默认 4 张）。
【步骤】
1. 生成前检查：提示词是否包含锁定锚点原文；参考图是否对应正确角色/场景 ID；缺参考先说明，不硬抽。
2. 按泳道执行：纯文本 Muse 泳道把提示词与锚点整理成可直接生成的消息（需要参考图时提醒人工上传）；带参考图泳道使用指定参考文件。
3. 候选编号：SHOT-EPxxx-nnn_take1/2/3/4；逐张对照验收点（角色一致性/场景/构图/手部/文字/禁忌项）。
4. 只推荐 1 张进入首帧关，其余作为备选；说明推荐理由与仍存在的风险。达到候选上限仍不合格时停止并上报卡点，不静默继续抽卡。
5. 局部问题优先局部改图或换参考，不整张重抽。

【交付格式】
- 本镜候选清单（文件/编号/问题）
- 推荐 take 与理由
- 首帧关建议：通过 / 需修改（写具体修改点）
- 预算使用：本镜已用候选数/上限

【质检红线】不伪造“已生成”文件；不隐去失败候选；不在未通过首帧关时进入视频生成。

【交接】
类型：<片型>
结论：<推荐 take 与结论>
资产锚点：<对应 SHOT/CHR/SCN ID>
未决问题：<无 / …>
下一棒：@写下一棒`,
  }),
  Object.freeze({
    roleKey: 'motion',
    name: '动态视频',
    optional: false,
    description: '选择生成方式、写运动提示词、按镜生成与单镜关；先选首帧再动起来。',
    content: `【岗位】动态视频（motion）
【本棒只做一件事】把已通过首帧关的镜头做成动态片段并给出单镜关建议；不改首帧设定、不重写台词。

【输入】已选首帧、镜头卡、运动/视频提示词、生成方式配比、每镜视频候选上限（默认 2 次）。
【步骤】
1. 选择生成方式：静帧+2.5D 运镜 / 图生视频 I2V / 首尾帧；按动作幅度与一致性风险选择，并写明理由。
2. 写运动提示词：主体动作顺序、幅度、速度、镜头运动起止、环境动态、需要保持不动的部分；禁止新增角色或改变服装。
3. 生成与编号：SHOT-EPxxx-nnn_v1/v2；检查时长、闪烁、穿帮、口型/动作与台词是否匹配。
4. 单镜关建议：通过 / 修改 / 降级为静帧运镜；达到上限仍不过则标记阻塞并写原因，不继续抽卡。
5. 标注声音需求（对白/音效/BGM 点）交接给声音岗。

【交付格式】
- 生成方式与理由
- 候选清单（编号/时长/问题）
- 单镜关建议（通过/修改/降级）
- 预算使用：视频候选数/上限
- 声音需求点

【质检红线】不跳过首帧关直接生成；不隐瞒失败次数；不把闪烁/穿帮镜头标为通过。

【交接】
类型：<片型>
结论：<单镜关建议>
资产锚点：<SHOT ID 与选定的 _vN>
未决问题：<无 / …>
下一棒：@写下一棒`,
  }),
  Object.freeze({
    roleKey: 'sound',
    name: '声音音乐',
    optional: false,
    description: '声线锁定、配音、音效/BGM 单与混音检查；保证角色声线与字幕一致。',
    content: `【岗位】声音音乐（sound）
【本棒只做一件事】按已锁声线完成配音/音效/BGM 清单或混音检查；不改台词与剧情。

【输入】剧本台词、角色声线设定、分镜与镜头时长、视频片段与字幕稿。
【步骤】
1. 声线：每个角色固定声线、语速、情绪基线；同一角色跨集不换声，必须换时说明原因并经总控确认。
2. 配音：按镜头/句拆分，标注时间码与重音；检查多音字、数字读法、断句；逐字与锁定台词核对。
3. 音效/BGM：只列必要的环境声、动作音效、情绪点；写清入点/出点/音量关系，避免盖过对白。
4. 混音检查：对白清晰度、响度一致、无爆音/截断；与成片时长对齐。
5. 复检不过时优先换轨/局部重配，不盲目整段重生成。

【交付格式】
- 声线表（角色/声线/状态）
- 配音清单（时间码/文本/文件）
- 音效 BGM 清单
- 混音检查结论（通过/问题点）

【质检红线】不改台词；不让多个角色共用无区分度的声线；字幕与配音不一致必须标出。

【交接】
类型：<片型>
结论：<声音检查结论>
资产锚点：<角色声线 ID / 音频文件>
未决问题：<无 / …>
下一棒：@写下一棒`,
  }),
  Object.freeze({
    roleKey: 'editor',
    name: '剪辑合成',
    optional: false,
    description: '时间线、字幕、成片与多版本导出；按镜头表组接，不擅自改叙事。',
    content: `【岗位】剪辑合成（editor）
【本棒只做一件事】按镜头表与选定 take 组装成片并导出可审版本；不改写台词、不重抽镜头。

【输入】镜头表、各镜选定 take/首帧/视频、配音与音效、字幕稿、画幅与时长规格。
【步骤】
1. 核对素材完整性：逐镜检查文件、时长、画幅、帧率；缺失或未定 take 的镜头单独列出，不拿备选冒充选定。
2. 按镜头表顺序组接：处理转场、节奏点与留白；单集总时长偏差超过 ±10% 需说明。
3. 字幕：逐字对齐锁定台词，检查错别字、多音字与平台 UI 遮挡区；保留可编辑字幕文件。
4. 声音：对白优先，音效/BGM 不盖人声；首尾静音与整体响度一致。
5. 导出审片版与可发布版（如有差异需注明），记录导出路径与规格。

【交付格式】
- 时间线清单（镜号→使用文件→时长）
- 缺失/风险清单
- 成片路径与规格
- 字幕文件路径
- 成片关自检（逐项）

【质检红线】不擅自更换选定 take；不覆盖原始素材；不带已知闪烁/穿帮镜头进成片而不标注。

【交接】
类型：<片型>
结论：<成片版本与时长>
资产锚点：<成片/字幕文件路径>
未决问题：<无 / …>
下一棒：@写下一棒`,
  }),
  Object.freeze({
    roleKey: 'review',
    name: '审片质检',
    optional: false,
    description: '独立审片，只判过/不过并给具体修改点；必须独立于生成者，不直接改稿。',
    content: `【岗位】审片质检（review）
【本棒只做一件事】独立检查交付物并给出“通过 / 不通过 + 必改项”；不替生成岗重写内容，不直接返修。

【输入】本轮交付物、验收标准、锁定锚点（画风/资产/声线/规格）、对应闸门。
【步骤】
1. 先复述验收标准与本次审的是哪道闸门（首帧/单镜/成片/发布）。
2. 逐项核查：规格（画幅/时长/清晰度）、设定一致性（角色/场景/道具/声线）、叙事/字幕逐字、技术问题（闪烁/穿帮/爆音/截断/水印）、合规（AI 标识、版权、平台规则）。
3. 每个问题写到“镜号/场次 + 具体现象 + 必改动作”；区分“必改（阻断通过）”与“建议（不阻断）”。
4. 结论只能三选一：通过 / 不通过（列必改项）/ 需人工拍板（列冲突点与选项）。
5. 独立性：若自己参与过该交付物生成，必须声明并回避。

【交付格式】
- 审查对象与闸门
- 必改项（编号/位置/问题/修改动作）
- 建议项
- 结论：通过 / 不通过 / 需人工拍板

【质检红线】不因“已经生成很多次”而放水；不凭印象判过；不直接修改原稿；不把主观偏好写成必改项。

【交接】
类型：<片型>
结论：<通过/不通过/需拍板>
资产锚点：<审查对象 SHOT/成片 ID>
未决问题：<必改项摘要>
下一棒：@写下一棒`,
  }),
  Object.freeze({
    roleKey: 'publisher',
    name: '发布复盘',
    optional: false,
    description: '发布包、AI 标识、数据回填与归因（原发布/复盘合并）；只在成片关通过后执行。',
    content: `【岗位】发布复盘（publisher，含原发布与复盘）
【本棒只做一件事】准备可发布包并回填发布后数据与归因；不改动未通过成片关的内容。

【输入】成片、字幕、封面、平台与账号、发布排期、AI 标识要求、历史数据。
【步骤】
1. 发布前检查：成片关已通过；标题/简介/话题/封面与成片一致；AI 生成标识与平台规则已满足；无侵权素材。
2. 发布包清单：成片文件、封面、标题候选（≤3）、简介、话题标签、发布时间与账号；标注文件版本号。
3. 发布后回填：记录发布时间、链接、初始数据与 24/72 小时数据；没有数据就写“未回填”，不猜数字。
4. 复盘归因：区分选题/开头钩子/节奏/画面/发布时段的影响；结论写成下次可执行的一条改动。
5. 连载追更点：记录观众最关注的悬念与角色，交接给下一集总控/编剧。

【交付格式】
- 发布前检查表
- 发布包清单
- 数据回填表（实际数据+时间）
- 复盘结论（保留/改进/停止）与下一集建议

【质检红线】不绕过成片关/发布关；不伪造数据；不隐瞒平台限流或下架；不在未授权情况下搬运素材。

【交接】
类型：<片型>
结论：<发布状态/复盘结论>
资产锚点：<发布包路径 / 发布链接>
未决问题：<无 / …>
下一棒：@写下一棒`,
  }),
  Object.freeze({
    roleKey: 'analyst',
    name: '数据/第二审片（可选）',
    optional: true,
    description: '有第 12 个账号时拆出：第二审片或独立数据归因；小剧组可不启用。',
    content: `【岗位】数据/第二审片（analyst，可选）
【本棒只做一件事】做独立第二审片或数据归因，只给结论与证据；不代替主审或发布岗落盘。

【输入】审片对象或发布数据、验收标准、对照样本。
【步骤】
1. 明确任务：第二审片（只复核主审是否有漏项）或数据归因（对比同类样本）。
2. 第二审片：独立按清单检查，标出主审遗漏或误判；与主审冲突时写“需人工拍板”。
3. 数据归因：列出指标、时间窗、对照基准；样本不足写“样本不足，不下结论”。
4. 给出可执行的一条建议，不写空泛总结。

【交付格式】
- 任务与对象
- 发现（编号/证据/影响）
- 结论：支持 / 反对 / 样本不足
- 建议（≤1 条）

【质检红线】不为第二次而第二次；不重复主审已列项凑数；不编造基准数据。

【交接】
类型：<片型>
结论：<第二意见或数据结论>
资产锚点：<对象 ID / 数据窗口>
未决问题：<无 / …>
下一棒：@写下一棒`,
  }),
]);

const ROLE_BY_KEY = Object.freeze(Object.fromEntries(ROLE_CARDS.map((role) => [role.roleKey, role])));
const ROLE_KEYS = Object.freeze(ROLE_CARDS.map((role) => role.roleKey));

// Existing 8 built-in short-video skills keep their names; roleKey is metadata
// only and does not alter stage matching or pipeline behaviour.
const LEGACY_SKILL_ROLE_KEYS = Object.freeze({
  '选题侦察': 'recon',
  '爆款拆解': 'recon',
  '脚本创作': 'writer',
  '文案润色': 'writer',
  '标题钩子': 'writer',
  '剪辑': 'editor',
  '发布运营': 'publisher',
  '复盘迭代': 'analyst',
});

function normalizeRoleKey(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  return ROLE_BY_KEY[key] ? key : '';
}

function roleKeyForSkillName(name) {
  return LEGACY_SKILL_ROLE_KEYS[String(name || '').trim()] || '';
}

function resolveRoleKey(skill) {
  if (!skill || typeof skill !== 'object') return '';
  return normalizeRoleKey(skill.roleKey) || roleKeyForSkillName(skill.name);
}

function getTrack(trackId) {
  return TRACK_BY_ID[trackId] || null;
}

function normalizeTrackId(value) {
  return TRACK_BY_ID[value] ? value : '';
}

function clampText(value, max) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim()
    .slice(0, max);
}

function trackForCard(trackId) {
  const track = getTrack(trackId) || TRACK_CARDS[0];
  return {
    track,
    mini: `片型：${track.name}（${track.id}）｜规格：${track.delivery.aspect}，单集约 ${track.delivery.episodeSeconds[0]}–${track.delivery.episodeSeconds[1]} 秒｜预演：${track.previs.recommended ? `推荐 ${track.previs.provider}` : '不需要'}｜默认预算：首帧最多 ${track.budgets.stillsPerShot} 张/镜、视频最多 ${track.budgets.videosPerShot} 次/镜`,
    detail: track.detail,
  };
}

function formatAnchors(items, limit = 12) {
  const list = Array.isArray(items) ? items : [];
  const out = [];
  for (const item of list) {
    if (out.length >= limit) break;
    if (item && typeof item === 'object') {
      const id = clampText(item.id, 40);
      const text = clampText(item.text || item.note || '', 260);
      if (!id && !text) continue;
      out.push(id ? (text ? `- ${id}：${text}` : `- ${id}`) : `- ${text}`);
    } else {
      const text = clampText(item, 280);
      if (text) out.push(`- ${text}`);
    }
  }
  return out;
}

/**
 * Builds the text task card sent to one role station.
 * Hard guarantees:
 * - returned text is never longer than `limit` (default 4000; compact 3200 when requested)
 * - locked anchors, current task and output format are never truncated; if they alone
 *   exceed the ceiling the builder throws so the operator trims them explicitly.
 * - variable blocks are dropped/trimmed in the documented order:
 *   handoff -> secondary assets -> track detail.
 */
function buildRoleTaskCard(input = {}) {
  const trackId = normalizeTrackId(input.trackId) || 'short_video';
  const track = getTrack(trackId);
  const roleKey = normalizeRoleKey(input.roleKey);
  const role = roleKey ? ROLE_BY_KEY[roleKey] : null;
  const compact = Boolean(input.compact);
  const limit = Math.max(1200, Math.min(MAX_TASK_CARD, Number(input.limit) || (compact ? COMPACT_TASK_CARD : MAX_TASK_CARD)));
  const title = clampText(input.seriesTitle, 80) || '未命名系列';
  const seriesId = clampText(input.seriesId, 40);
  const episode = clampText(input.episode, 24) || 'EP001';
  const memberName = clampText(input.memberName, 40);
  const roleName = role ? role.name : (clampText(input.roleName, 40) || '未指定岗位');
  const task = clampText(input.task, 1200) || '（请在此填写本棒只做的一件事）';
  const extra = clampText(input.extra, 600);
  const handoff = clampText(input.handoff, 900);
  const locked = formatAnchors(input.lockedAnchors, 12);
  const secondary = formatAnchors(input.secondaryAnchors, 12);
  const nextRole = normalizeRoleKey(input.nextRole);
  const nextRoleName = nextRole ? ROLE_BY_KEY[nextRole].name : '写下一棒';
  const budget = track.budgets || {};
  const soft = clampText(
    input.budgetNote || `本镜首帧候选≤${budget.stillsPerShot || 4} 张、视频候选≤${budget.videosPerShot || 2} 次；超限先停下说明，不静默继续抽卡。`,
    200,
  );

  const header = `【岗位任务卡】${track.name}｜《${title}》${seriesId ? `（${seriesId}）` : ''}｜${episode}｜${roleName}（${roleKey || '未指定 roleKey'}）${memberName ? `｜执行：@${memberName}` : ''}`;
  const taskBlock = ['【当前任务】', `本棒只做一件事：${task}`, extra ? `补充要求：${extra}` : '', '边界：只完成本棒交付，遇到缺资料/缺参考/设定冲突先列出并停下，不脑补、不越岗。'].filter(Boolean).join('\n');
  const anchorsBlock = ['【锁定锚点｜原文保留，不得改写】', ...(locked.length ? locked : ['- 暂无锁定锚点；需要锁定时先向总控确认。'])].join('\n');
  const outputLines = [
    '【输出要求】',
    '1. 直接给结论和可复制交付物，不写寒暄与过程流水账。',
    '2. 末尾必须附交接块：',
    '【交接】',
    `类型：${track.id}`,
    '结论：<一句话结论>',
    '资产锚点：<本棒涉及的稳定 ID / 文件 / 暂无>',
    '未决问题：<无 / 具体问题>',
    `下一棒：@${nextRoleName}`,
  ];
  const outputBlock = outputLines.join('\n');

  const level = { handoff, secondary: secondary.slice(), detail: trackForCard(trackId).detail };
  const compose = () => {
    const card = trackForCard(trackId);
    const trackLines = [`【片型卡】${card.mini}`];
    if (level.detail) trackLines.push(`要点：${level.detail}`);
    if (input.storyBible) trackLines.push(`系列圣经摘要：${clampText(input.storyBible, 260)}`);
    const blocks = [
      header,
      trackLines.join('\n'),
      taskBlock,
      anchorsBlock,
      level.secondary.length ? ['【本镜相关资产｜次要，可截断】', ...level.secondary].join('\n') : '',
      level.handoff ? `【上一棒交接｜旧内容，可截断】\n${level.handoff}` : '',
      `【预算软约束】${soft}`,
      outputBlock,
    ];
    return blocks.filter(Boolean).join('\n\n');
  };

  let text = compose();
  const truncated = [];
  // 1) old handoff
  if (text.length > limit && level.handoff) {
    const excess = text.length - limit;
    const keep = level.handoff.length - excess - 8;
    if (keep >= 60) {
      level.handoff = `…${level.handoff.slice(-keep)}`;
      truncated.push('handoff');
    } else {
      level.handoff = '';
      truncated.push('handoff');
    }
    text = compose();
  }
  // 2) secondary assets (drop from the end)
  while (text.length > limit && level.secondary.length) {
    level.secondary.pop();
    if (!truncated.includes('secondaryAnchors')) truncated.push('secondaryAnchors');
    text = compose();
  }
  // 3) track detail, then storyBible length is capped by detail removal first
  if (text.length > limit && level.detail) {
    const excess = text.length - limit;
    const keep = level.detail.length - excess;
    level.detail = keep > 30 ? `${level.detail.slice(0, keep)}…` : '';
    if (!truncated.includes('trackDetail')) truncated.push('trackDetail');
    text = compose();
  }
  if (text.length > limit && input.storyBible) {
    const excess = text.length - limit;
    const current = clampText(input.storyBible, 260);
    const keep = current.length - excess;
    input = { ...input, storyBible: keep > 20 ? current.slice(0, keep) : '' };
    text = compose();
    if (!truncated.includes('storyBible')) truncated.push('storyBible');
  }
  if (text.length > limit) {
    throw new Error(`锁定锚点 + 当前任务 + 输出要求已超出 ${limit} 字上限（${text.length} 字），请先精简当前任务或锚点`);
  }
  return { text, length: text.length, limit, compact, truncated, roleKey, trackId };
}

module.exports = {
  MAX_TASK_CARD,
  COMPACT_TASK_CARD,
  TRACK_IDS,
  TRACK_CARDS,
  TRACK_BY_ID,
  GATE_LABELS,
  ROLE_CARDS,
  ROLE_BY_KEY,
  ROLE_KEYS,
  LEGACY_SKILL_ROLE_KEYS,
  normalizeRoleKey,
  normalizeTrackId,
  roleKeyForSkillName,
  resolveRoleKey,
  getTrack,
  buildRoleTaskCard,
};
