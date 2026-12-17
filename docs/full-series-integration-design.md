# MuseDeck 全系列模式集成设计（v0.4：验证结论 + P1 薄封装落地 + pilot 清单）

> **历史归档（v2.3.33）**：全系列工作台（`series:*` IPC、岗位卡/任务卡、sidecar `.musedeck/state.json`、`exchange/toonflow` 文件桥）已在 v2.3.33 整体移除；Toonflow 侧改为官方本地 MCP 直连（`src/main/lib/toonflowMcp.js` + 左侧「Toonflow 直连」页）。本文档仅保留作设计过程与实测记录，不再代表当前功能。

> 版本：v0.4（2026-12-16）｜v0.2 收敛架构 + P0 直接验证结论 + P1 实现状态；本轮复核：P1 已提交推送（v2.3.30）、#5/#8 代码层验证完成、新增 pilot 执行清单（第 10 节）
> 目标：不重复造轮子，用最小改动让 MuseDeck 覆盖全品类/全连载内容，并接上现成的无限画布与 3D 白模预演能力。

---

## 0.1 P0 直接验证结论（2026-12-16，均已实际查证）

| # | 验证项 | 结论（只写查到的） | 对设计的影响 |
|---|---|---|---|
| 1 | Muse 对话页能否手动附加文件 | **能**。页面有隐藏的 `<input type="file" multiple>`，发送区有「附加文件」按钮（`aria-label="附加文件"`），另有「文件库」入口。官方 `/support` 只是联系表单，`/terms` 是 Meta 补充条款；没有可编程上传 API | 泳道 A 仍是 **MuseDeck 群聊只发文本**，参考图/文件由人在 Muse 页面手动附加；不把“自动上传给 Muse”写进任何功能 |
| 2 | Toonflow 接口 | **官方带 MCP**（仓库 `packages/mcp`）：默认关闭；在设置→MCP 打开后监听 `http://127.0.0.1:10588/mcp`（后续端口顺延，首选端口可配），要求 `Authorization: Bearer <访问凭证>`（≥32 字符）；stdio 入口只是连接已运行的 Toonflow；桌面网关用随机本机端口 + Host/Origin 校验；独立 server 的 3000 端口无鉴权（仅限本机）。工具含 `getAppState`、画布读写（`getCanvas`/`switchCanvas`/节点操作）、workspace/agent/media/skills/plugins；业务工具参数为 `target {connectionId, directory, canvasId} + args`；画布渲染需要 Toonflow 窗口打开，workspace 类工具不依赖前端 | 文件夹协议仍是 MVP 主通路（零耦合、人工可完成）；P2 可把官方 MCP 作为自动适配器，但需处理“Toonflow 在运行 + 设置已开 + 凭证”三个前提 |
| 3 | 本机 Toonflow 状态 | 已安装但**当前未运行**（2026-12-16 复核：无 Toonflow 进程）；安装目录 `%LOCALAPPDATA%\local.toonflow.desktop\stable\app\Resources\app\` 下 `mcp\` 含 `index.js`/`stdio.js`/`README.md`/`package.json`（`@toonflow/mcp`，工具含 `getAppState`、画布节点读写、`listAppOperations`/`appOperation`（31 项管理操作）、`runAgent`、`workspaceFiles`（Base64 ≤20MiB）、文档读写、插件市场，以其 README 与实际 `tools/list` 为准）；`tools\` 有 `canvas`/`workspace`/`ffmpeg` 等 `*.tool.js`；启动程序在该目录 `startupLauncher.exe`；已有 workspace `demo-manju`（仅空画布 `画布1.json`，79B）、`tech-test-15s`（含 short-drama 五份文档），均无已导出媒体文件；未发现 `mcpRuntime*.json`（MCP 未开启时不生成） | “打开 Toonflow”按此路径自动探测，可手动配置；MCP 实测（开关/端口/鉴权/工具行为）留到 P2 前补做；导出格式随 pilot 清单第 3 步实测 |
| 4 | `short-drama` 脚本本机可用性 | **通过**。`project_tool.py init` → `scaffold-episode` → `export` → `verify` 全链路成功（生成 `<项目>/剧集/EP001/{剧本,视觉设定,分镜,图片提示词,视频提示词}.md` 与 `short-drama.json`，导出校验 `verified`） | 直接沿用项目目录与脚本，不重写项目脚手架 |
| 5 | 剪映官方与社区接口 | 官方 `capcut.cn` 有「Skill 广场」（剪映专业版内 1000+ skills）和官方「插件/MCP」入口页（面向豆包/TRae/ChatGPT(Codex)/其他，宣传“挑镜头、调节奏、加字幕”）；开放平台 wiki 链接 302 读不到细节。社区：`capcut-mate`（Apache-2.0，★2305，剪映小助手/API）、`capcut-mate-skill`（MIT）、`pyJianYingDraft`（Apache-2.0，★5297，Python 生成剪映草稿，支持剪映 10.8）、`cutcli-cookbook`（MIT） | 成片接口**不写死在 MVP**；P3 首选“人工剪映 + 可选 `pyJianYingDraft`/`capcut-mate` 生成草稿”，官方 MCP 细节读通后再评估 |

---

## 0. 相对 v0.1 的关键修订

| v0.1 的问题 | v0.2 的处理 |
|---|---|
| MuseDeck 内自建 Series Board 无限画布 | **MVP 不自建画布**；Toonflow 就是画布/预演/生成工作室；MuseDeck 只做清单/表格视图 + 文件桥 |
| 自建 12 岗通用技能卡，与“复用现成 skills”矛盾 | 复用本机已有 `short-drama` 技能集与脚本作为方法底座；Muse 账号只做**压缩后的岗位卡**；11 个核心岗（发布+复盘合并、预演执行并入分镜预演），预留 1 个位置 |
| Markdown + JSON 双份事实源，要求 LLM 输出 JSON 回写 | **单一事实源**：沿用现有短剧项目目录或 Toonflow 工作区；不另建全量数据库；机器字段只能是受校验的 sidecar，且只有一个写入入口 |
| 12 站自动接力，默认全自动推进 | 改为**人工点按/确认的工位派发**；旧短视频 8 站自动链保持原样，不动 |
| 假设预演图能自动喂给 Muse 做构图锁定 | 明确两条泳道：Muse 纯文本泳道 vs 本地/画布带参考图泳道；不假设 MuseDeck 能向 Muse 上传图片 |
| 预算自动精确计数、越轴自动判定、“严格保持参考图” | 全部降级为**软约束**：人工自报 + 捕获媒体交叉核对；越轴只做人工复核提示；构图锁靠后端模型能力 + 首帧关人工审 |
| 先建 8 张片型卡、4 个 Phase 的大工程 | **先做 P0 人肉 pilot**，只落地 3 张片型卡（兼容 + 漫剧 + 口播），只自动化真实反复出现的动作 |
| 把 Toonflow MCP/A2A、工作区格式当作可用接口 | 一律标为**待验证**；先用零耦合的 exchange 文件夹协议（人工可完成），MCP 只做后续增强（v0.3 已查证：官方 MCP 确实存在，细节见 0.1 与第 7 节；A2A 仍未查证） |

---

## 1. 一句话方案

**MuseDeck = 控制面（多账号调度 + 岗位任务卡 + 审片/闸门 + 文件桥）；Toonflow = 生产面（无限画布 + 3D 白模预演 + 按镜生成）；`short-drama` 等现成 skills = 方法底座；剪映/FFmpeg = 最终成片。MuseDeck 不造画布、不造 3D、不造数据库。**

```
[用户]
  │ 选片型 / 点「派工」 / 审批闸门
  ▼
┌──────────────────────────────┐        exchange/（inbox/outbox + manifest + 文件）
│ MuseDeck（控制面，Electron）   │ ◄───────────────────────────────►  Toonflow / Nomi / 本地 Agent
│ 账号/配额/群聊/技能库（已有）    │                                    （无限画布 / 3D 白模预演 /
│ 片型卡 → 岗位任务卡（新增薄层）  │                                     带参考图生成 / 导出）
│ 审片记录 + 预算提示（新增薄层）  │
│ 系列/镜头清单视图（只读投影）    │ ──────►  剪映 / FFmpeg（成片）
└──────────────────────────────┘
        │ 文本任务卡 / 媒体采集（已有能力）
        ▼
  Muse 账号群（写剧本/分镜/提示词/审片/出片）
```

---

## 2. 职责边界（谁做什么）

| 层 | 负责 | 不负责 |
|---|---|---|
| **MuseDeck 控制面** | 账号隔离/代理/额度；群聊与技能安装；片型卡→岗位任务卡；审批与审片记录；项目清单/镜头表只读视图；exchange 文件桥；可选 MCP 客户端 | 不做画布编辑器、不做 3D 预演、不做视频合成、不做全量业务数据库 |
| **Toonflow 生产面** | 无限画布、3D 白模预演、角色/场景资产、按镜/多参考生成、插件；已有本机安装与 workspace | 不负责多账号 Muse 调度 |
| **现成 skills** | 短剧/漫剧方法、模板、项目脚手架、校验脚本；第三方 skill 作为方法来源 | 不把超长 skill 原样塞进 Muse 账号（会被 8000 字上限截断） |
| **本地 Agent（Agent API）** | 需要读写本地文件、挂参考图/预演图、跑脚本的工位 | 不替代 Muse 的创意/审片/并行能力 |
| **剪映 / FFmpeg** | 字幕、混音、剪辑、导出 | — |

---

## 3. 复用清单（不造轮子）

### 3.1 本机已有、直接复用

- **`short-drama` 技能集**（`.agents/skills/short-drama-*`，Toonflow 的 `data/skills/` 下也已安装同名技能）：项目脚手架 `project_tool.py init/configure/scaffold-episode/export/verify`、`creator_markdown_check.py`、五份创作文档格式、制作形态与参考图用途等。**已实测 `init → scaffold-episode → export → verify` 全通过**。→ 直接沿用其项目目录与校验脚本，不在 MuseDeck 里重写一套。
- **Toonflow**（已安装，MIT；本机有 `E:\Downloads\video\workspaces\demo-manju`、`tech-test-15s` 等 workspace）：无限画布、3D 白模预演、资产、按镜生成、插件市场；**官方 MCP 已验证存在**（见 0.1 与第 7 节），当前未运行、MCP 开关默认关闭。
- **MuseDeck 已有能力**：多账号会话隔离/代理、群聊接力与交接块提取、技能库与 GitHub 导入、媒体采集 `musedesk-media://`、额度读取、加密备份、IPC 契约。
- **剪映专业版 / FFmpeg**：成片。剪映官方 Skill 广场、官方 MCP 入口页与社区 `pyJianYingDraft` / `capcut-mate` 见 0.1 第 5 条；细节未完全查证，不作为 MVP 依赖。

### 3.2 可复用/可借鉴的第三方（按需，不一股脑引入）

| 来源 | 用途 | 注意 |
|---|---|---|
| 漫剧老李 skill 集、OnlyShot、your-best-AIGC-Director、Drama Skills 等 | 写岗位卡时提炼方法/质检清单/失败模式 | **不能整包导入** Muse 账号（8000 字上限）；只压缩成 1500–4000 字的岗位卡；核对 license 与素材版权 |
| ComfyUI-AI-Drama-Studio / Comfy-H3-Director | 需要本地带参考图生成时的参考实现 | 依赖本机 ComfyUI 与 GPU；部分仓库未标 license 或写作尚早，不要直接作为主线 |
| Nomi（AGPL-3.0） | 另一个无限画布，提供本地 MCP | 只在验证 MCP 后考虑；不要把 AGPL 代码打包进 MIT 的 MuseDeck |
| 本地 Agent API（MuseDeck 已有 `agentProvider`） | 本地文件/预演/带参考图生成类工位 | 先验证现有 provider 是否满足；不要新造 Agent 运行时 |

### 3.3 明确不做（MVP）

- 不做内建无限画布、节点编辑器；
- 不做内建 3D 白模/预演渲染器；
- 不做自研资产数据库与双写同步；
- 不做全自动 12 站接力/自动预算扣费；
- 不做自有模型网关、TTS/口型/剪辑引擎。

---

## 4. 全系列模式（最小抽象）

### 4.1 只先落地 3 张片型卡

| 片型 id | 名称 | 状态 | 说明 |
|---|---|---|---|
| `short_video` | 短视频/自媒体 | 兼容轨道 | **现有 8 工位与 `pipeline-policy.js` 原样保留**，仅作为片型卡元数据 |
| `motion_comic` | 漫剧/动态漫 | 首个新轨道 | 60–120s/集；预演推荐 Toonflow；静帧+2.5D 为主、I2V 为辅；固定声线 |
| `explainer` | 口播/知识/解说 | 第二验证轨道 | 无预演；观点/字幕/口播/信息图；用来验证“站序子集”抽象是否成立 |

其他片型（真人短剧、广告、MV、绘本、AI 电影、条漫）等 P0 pilot 之后再写卡，避免未经验证的配置堆砌。

片型卡最小字段（其余用默认值）：

```json
{
  "id": "motion_comic",
  "name": "漫剧/动态漫",
  "stations": ["showrunner", "writer", "art", "board", "frame", "motion", "sound", "editor", "review", "publisher"],
  "delivery": { "aspect": "9:16", "episodeSeconds": [60, 120] },
  "previs": { "recommended": true, "provider": "toonflow" },
  "generationMix": { "still": 0.5, "stillMotion": 0.2, "i2v": 0.2, "firstLast": 0.1 },
  "budgets": { "stillsPerShot": 4, "videosPerShot": 2 },
  "gates": ["lookdev", "previs", "generation", "firstFrame", "shot", "episode", "publish"]
}
```

> 生成配比与预算是**可编辑默认值/经验值**，不是硬规则；每个系列可覆盖。

### 4.2 岗位（11 核心 + 1 可选，不再写满 12）

| key | 岗位名 | 说明 |
|---|---|---|
| `showrunner` | 总控导演 | 立项、系列圣经、分派、最终拍板（可兼发布） |
| `recon` | 调研拆解 | 对标拉片、参考、IP/合规初筛（小剧组可并入总控/编剧） |
| `writer` | 编剧 | 系列大纲、分集剧本、台词、连载记忆 |
| `art` | 美术资产 | 画风锁、角色/场景/道具/声线资产卡、Lookdev |
| `board` | 分镜预演 | 镜头卡 + 预演单 + 关键帧提示词 + 交接 Toonflow 预演（原 `previs` 岗并入） |
| `frame` | 关键帧 | 首帧/尾帧/静帧生成、局部改图、选片、首帧关 |
| `motion` | 动态视频 | 生成方式选择、运动提示词、单镜关 |
| `sound` | 声音音乐 | 声线、配音、音效/BGM 单、混音检查 |
| `editor` | 剪辑合成 | 时间线、字幕、成片、多版本导出 |
| `review` | 审片质检 | 独立审片，只判过/不过（必须独立于生成者） |
| `publisher` | 发布复盘 | 发布包、AI 标识、数据回填与归因（原发布/复盘合并） |
| `analyst` | 数据/第二审片（可选） | 有第 12 个账号时才拆开 |

- **技能匹配逻辑坑**：现有代码靠技能名/成员名匹配阶段（`STAGE_ORDER`、`PIPELINE_NEXT`）。新增 `roleKey` 元数据作为稳定键，名称仅显示；旧 `自媒体` 卡按映射表补 `roleKey`，不改名称。
- **小剧组预设**（P1 再考虑）：4–6 人的合并岗位卡（如“总控编剧”“美术分镜”“生成后期”“审片运营”），避免每个系列必须凑 11 个账号。

### 4.3 上下文预算（必须按现有代码上限设计）

现有硬上限：`MAX_SKILL_CONTENT = 8000`、`MAX_SKILLS = 60`、`MAX_TURN_PROMPT = 4000`、`MAX_COMPACT_PROMPT = 3200`、`MAX_SHARED_BRIEF = 6000`、`MAX_BRIEF_PROMPT = 2400`、群公告约 1500、群成员 `MAX_MEMBERS = 12`。

- 已落地的岗位卡（`src/main/lib/series.js`，可“安装全部岗位卡到技能库”）每张约 410–680 字，远低于 8000 上限，也完整保留 `【交接】/下一棒` 约定；长篇方法留在 `short-drama` 技能里按需读取（原先 2500–4000 字的估算偏大）；
- 每轮任务卡（`buildRoleTaskCard`）：固定块（头部 + 本棒只做一件事 + 锁定锚点 + 输出/交接格式）+ 可截断块（片型卡细节 150–250 字 + 次要资产 + 上一棒交接摘要）；只注入**本镜相关**的资产锚点（不是全量圣经）；
- 上限：硬上限 4000 字、紧凑模式 3200 字；超预算时截断顺序：上一棒交接 → 次要资产 → 片型卡细节；绝不截断锁定锚点原文与当前任务；固定块本身就超限时直接报错，不静默截断；
- 不带参考图的纯文本工位才给 Muse 账号；重上下文/重文件的工位走 Toonflow 或 Agent API。

---

## 5. 单一事实源与项目结构

**原则：项目文件是唯一事实源；MuseDeck 只做扫描索引/只读投影/写入一个入口。**

- 首选沿用 **`short-drama` 项目结构**（`short-drama.json` + 五份 Markdown 文档 + `制作成果/`），用它的 `project_tool.py` / `creator_markdown_check.py` 创建与校验；不新建一套数据库。
- 需要机器状态（闸门、选定 take、审片结论、归档附件）时：
  - 只放在一个受 schema 校验的 sidecar：`<project>/.musedeck/state.json`（`schemaVersion: 1`；`seriesId/trackId/activeEpisode/gates/reviews/selections/attachments/inboxLog`）；
  - **唯一写入者**是 `src/main/lib/seriesProject.js`（经 IPC）；Muse 账号只能输出文本/媒体，不直接写权威 JSON；
  - sidecar 解析失败、schemaVersion 不符或字段非法时**拒绝写入并报错**，不覆盖原文件；未知镜号/资产 ID、非法审片结论一律拒绝，不做模糊猜测；
  - 扫描项目本身只读（`inspectProject` 不创建 `.musedeck/`）；表格/清单页只是项目文件的视图，不缓存第二份权威数据。
- 媒体归属：Muse 回复中采集到的图片/视频、以及 `exchange/toonflow/outbox/` 里的导出物都先进“待归档”，由人点选挂到真实存在的镜号/资产/分集 ID；文件名只当提示（识别 `SHOT-…`/`CHR-…`/`EP…` 等稳定 ID，识别不到不猜）。
- 状态存 `series` 映射尽量薄：`state.json` 只存 `{id, title, projectDir, trackId, groupId, activeEpisode, createdAt}` 索引（最多 50 条、按目录去重、未知 trackId 回退 `short_video`），其余每次按需扫描目录得到。
- 备份：大媒体不进加密备份；提供“导出系列包（zip）”单独做。

### 5.1 exchange 文件桥（零耦合，先于 MCP）

```
<project>/exchange/toonflow/
  inbox/    ← MuseDeck 写：任务卡 .md、预演单/镜头表 .csv/.json/.txt（单个 ≤200KB）
  outbox/   ← Toonflow 或人手放：SHOT-EP001-001_start.png / CHR-001_v3.png / EP001_previs.mp4 ...
```

- 已落地的 inbox 规则：只接受 `.md/.txt/.csv/.json`、≤200KB；文件名禁止路径分隔符/`..`/隐藏文件（防目录穿越）；同名文件由 `uniquePath` 自动改名，不覆盖已有文件；任务卡可由“写入 exchange/inbox”按钮直接落盘为 `task-EP001-<role>.md`；写入记录进 sidecar `inboxLog`（保留最近 300 条）。
- outbox / 待归档规则：列出 outbox 里尚未挂接的文件（sha256 + 大小，忽略隐藏文件）；用文件名里的稳定 ID 作提示（`SHOT-…`/`CHR-…`/`SCN-…`/`PROP-…`/`VOICE-…`/`IMG-…`/`MOTION-…`/`EP…`），**必须人工填写/确认目标 ID 才能归档**；目标 ID 必须真实出现在项目文档或分集目录里（`shot` 必须以 `SHOT-` 开头、`asset` 不能是镜头 ID），否则拒绝写入；
- 归档动作：**不移动/不复制文件**，只在 sidecar `attachments` 追加 `{id, file, sha256, size, targetType, targetId, note, attachedAt}`（单文件 ≤2GB，保留最近 500 条）；同一文件+sha256+同一目标重复挂接返回 duplicate 而不重复登记；outbox 文件仍在原处，便于后续交给 Toonflow/剪映；
- 选定 take：只能从已归档到某镜头的附件里选，并校验 outbox 文件仍在，写入 sidecar `selections`（`episode/shotId/file/sha256/selectedAt`）；解除附件归档记录时同步清掉同文件名的选定（不删文件）；
- 不逆向 Toonflow 内部工作区格式（版本更新会坏）；官方 MCP 已验证存在（见第 7 节），P2 再在此协议背后加自动适配器。

---

## 6. 推进方式：人工点按的工位派发

- **旧短视频 8 站自动链完全保留**（`pipeline-policy.js` 的暂停/恢复、固定段落检查、群接力逻辑不动）。
- 新全系列轨道 **MVP 不自动 12 站接力**：
  - 工作台显示当前阶段与“下一岗”按钮；点按后 MuseDeck 生成岗位任务卡，发到系列群并 @ 对应账号（或走 Toonflow/本地 Agent）；
  - 群成员回复照常走现有采集与 `【交接】` 提取；任务卡附带“本棒只做一件事”的边界；
  - 审批闸门 = 简单状态（`pending/approved/changes`）存项目 sidecar；需要人工确认的节点：立项、Lookdev 锁定、预演确认、开始生成、成片、发布；
  - 返修由人把审片意见作为下一张任务卡派回责任岗（不自动循环，不自动重抽）。
- **预算软约束**：
  - 在任务卡里写明“本镜首帧最多 4 张、视频最多 2 次”；
  - MuseDeck 用回复中捕获的媒体数量作“候选计数”参考（注明可能漏计失败/删除的生成）；
  - 超限只提示人确认是否继续，不做自动扣费/自动停链（除非后续 pilot 证明计数可靠）；
  - 成本代理指标：每轮前后额度差（若 Muse 页面可读）+ 捕获媒体数 + 人工记录，指标口径写进 UI 说明。
- **不要依赖 LLM 自律**：岗位卡里的“输出固定格式”只是期望值；所有关键判定（通过/不通过、选定 take、放行）由人点按并落盘。

---

## 7. 无限画布集成（用 Toonflow，不自建）

- **分工**：
  - Toonflow：自由摆放参考、比稿、搭景、白模预演、多参考生成、按镜出片；
  - MuseDeck：系列/分集/镜头清单（表格/卡片，不追求无限画布）、交接/审片记录、exchange 桥、打开 Toonflow 的按钮。
- **桥接步骤**（不依赖任何未验证接口）：
  1. MuseDeck 把预演单/镜头表/参考图写入 `exchange/toonflow/inbox/`；
  2. 按钮“打开 Toonflow”启动应用：默认探测 `%LOCALAPPDATA%\local.toonflow.desktop\stable\app\Resources\app\startupLauncher.exe`；“设置路径”可选任意 exe 并存入 `settings.toonflowPath`（不传目录参数，打开工作区仍由人在 Toonflow 里选）；
  3. 人工（或 Toonflow 内 Agent）在画布/预演里完成后导出到 `outbox/`，或直接拖回 MuseDeck 的“待归档”；
  4. 人工确认挂接到镜号/资产。
- **官方 MCP 已验证存在（P0 查证结果，见 0.1 第 2 条）**：
  - 传输：本地 HTTP（`127.0.0.1:10588/mcp` 起，端口被占顺延，首选端口在 设置→MCP 配置）；`Authorization: Bearer <访问凭证>`（≥32 字符）；桌面网关用随机本机端口并校验 Host/Origin；stdio 入口只是连到已运行的 Toonflow；
  - 开关默认关闭，凭证与端口都在 Toonflow 设置里；本机 `data/settings.json` 当前没有 mcp 配置，Toonflow 也未运行；
  - 工具分两层：通用工具（`getAppState`、`getCanvas`/`switchCanvas`/节点操作、workspace/agent/media/skills/plugins 管理）+ 业务工具（统一 `target {connectionId, directory, canvasId}` + `args`）；画布渲染需要 Toonflow 窗口已打开，workspace 类工具不需要前端；
  - 因此 P2 的自动适配器应只走官方 MCP（不逆向内部格式），且必须处理“Toonflow 在运行 + 用户已打开 MCP 开关 + 凭证配对”三个前提；开关没开/连不上时无缝退回文件夹桥。是否真能建节点/导入资产/触发导出，留待 P2 前在开启 MCP 后逐工具实测；
- 不自研画布的另一个理由：MuseDeck 渲染层无构建工具、体积与测试成本高；真正缺的是“选片/审片/状态”视图，用现有表格组件就能做。

---

## 8. 3D 白模预演集成（Toonflow 为预演引擎）

### 8.1 分工与产出

| 项 | 做什么 | 谁做 |
|---|---|---|
| 预演单 | 镜头卡里写清：场景/资产 ID/角色站位朝向/机位/景别/焦段/运镜起落幅/动作节拍/时长/导出物 | `board` 岗（Muse 文本输出） |
| 3D 白模预演 | 搭景、摆人、排机位、录白模视频、导出首尾帧/四视图/镜头表 | 人在 Toonflow 里完成（或 Toonflow 内 Agent） |
| 回填 | 导出文件放 `exchange/toonflow/outbox/`；MuseDeck 显示“待归档”，人挂到镜号 | 人 + MuseDeck |
| 首帧/视频使用 | 有参考图能力的后端用预演图/视频做参考；纯 Muse 文本泳道只用预演单文字描述与人眼对照 | 见 8.3 |
| L0 2D 机位图 | 非核心；先直接手画或复用现成 skills/HTML 模板，不自研渲染器 | — |

### 8.2 两条生成泳道（必须明确，不能含糊）

| | 泳道 A：纯 Muse 账号 | 泳道 B：混合/本地 |
|---|---|---|
| 输入给生成端 | 文本任务卡 + 资产锚点文字（MuseDeck 群聊/接力只发文本；已查证 Muse 页面本身支持手动多选附加文件和「文件库」，但没有可编程上传入口） | 本地文件/参考图/预演图/预演视频直传（Toonflow / ComfyUI / 支持多参考的模型 API / 本地 Agent） |
| 预演的作用 | 人看、写提示词、审片对照；需要参考图时人在 Muse 对话页手动附加，或把预演单文字写进提示词 | 构图/机位/运镜参考直接进模型（多参考/编辑/视频参考，视模型能力） |
| 降抽卡上限 | 中（仍靠文字 + 一致描述 + 人工选片） | 高（本设计的主要价值所在） |
| 适配场景 | 剧本/分镜/提示词/审片/低预算 | 关键帧、局部改图、重头动作镜、角色/场景强一致需求 |

### 8.3 严谨性边界（写清避免过度承诺）

- “严格保持预演图构图/机位”只是**提示词约定 + 人工首帧关**，不是硬保证；是否真锁得住取决于所选模型是否支持参考图/控制信号，需按后端列能力清单实测。
- 越轴/连续性检查只做**人工复核提示**，不做自动判定（简易几何数据不足以保证正确）。
- 预演不是所有片型的必选项：口播/条漫/绘本与低成本快产可跳过；漫剧也建议只对关键镜做。
- 预演的价值要用 pilot 数据验证（首帧通过率、平均重试次数是否下降），不靠概念。

---

## 9. 安全、合规、隐私

- **本地服务**：若加 bridge/MCP 服务，只 bind `127.0.0.1` + 随机 token + Origin/Host 校验 + 请求体上限；防止 DNS rebinding/CSRF；默认关闭，使用时手动开。
- **文件边界**：`musedesk-media://` 等协议只允许白名单根目录（现有媒体目录 + 系列项目目录），规范化路径并拒绝 `..`/符号链接越界；exchange 导入做大小与类型限制。
- **IPC**：所有新增通道走 `ipcContract.js` 校验；state 新字段可选、向后兼容。
- **第三方 skills/插件**：导入前看源码与许可；可能带脚本、联网、读 key，先隔离目录/最小权限；不自动执行未审查脚本。
- **云端外泄**：系列剧本/设定进 Muse 账号即上传云端；敏感 IP 自行决定哪些工位不走 Muse。
- **许可**：Toonflow MIT 可放心用；Nomi AGPL 不打包；部分短剧项目/素材是非商用许可（CC BY-NC-SA）；第三方 skill 与样本版权逐个核对；`ComfyUI-AI-Drama-Studio` 无明确 license 不用于商业。
- **内容合规**：AI 微短剧 AI 标识等要求写进发布闸门（可参考 OnlyShot 的合规清单）。

---

## 10. 路线图（先验证，再薄自动化）

### P0：验证 + 人肉 pilot
- 技术查证（第 11 节 #1–#4）已完成，结论见 0.1；
- #5（技能截断行为）与 #8（额度读取通路）已在代码层确认，结论见第 11 节；
- **仍需 pilot 实测的部分**：#1 的单次生成上限（张数/时长）、#3 的实际导出格式、#6 的 11 人接力耗时/额度/失败率、#7 的参考图一致性收益、#8 的每轮额度差值记录——用现有工具手工跑通一条 30–60 秒漫剧/口播小样，按下方清单记录真实耗时与卡点。

**Pilot 执行清单（一次跑完 #1/#3/#6/#7/#8 + P1 验收；约半天，消耗少量 Muse 额度）：**

1. 准备：用 `short-drama` 脚手架建 1 个 30–60 秒漫剧小样项目（2 角色 + 2 场景），在全系列工作台登记；装好岗位卡（可先只用小剧组子集派工，不必凑满 11 人）。
2. #1：Muse 对话页手动附加 1 张参考图 + 1 个文本文件各发一轮，记录单次可生成的图片张数上限与视频时长上限（页面无报错为限；超限时的报错文案也记下）。
3. #3：在 Toonflow 打开该 workspace，在画布里导出 1 张预演首帧和 1 段白模视频到 `exchange/toonflow/outbox/`，记录导出格式（png/mp4 等）、分辨率与文件名规律（是否含稳定 ID）。
4. #6/#7/#8：选 3 个镜头做 A/B——同镜分别走「纯文本首帧」（泳道 A）与「预演图/资产图参考首帧」（泳道 B），各派工 1 次（`board`→`frame`）；每镜在派工前读一次账号额度（账号卡显示或点 `quota:refresh`），完成后立刻再读一次，差值与重试次数填入下表。
5. 收尾：把 outbox 导出物在工作台挂到对应镜号、选定 take、过审片闸门；判断“手动一小集比 P0 省时且不增加混乱”是否成立——成立进 P2，不成立先修流程再谈自动化（MCP 自动适配、软预算面板、资产清单页都以本表数据为准）。

| 记录项 | 镜头 1 | 镜头 2 | 镜头 3 |
|---|---|---|---|
| 泳道（A 纯文本 / B 参考图） | | | |
| 首帧重试次数 | | | |
| 视频重试次数 | | | |
| 本镜耗时（分钟） | | | |
| 额度差（派工前 → 完成后） | | | |
| 失败原因（自由文本） | | | |

### P1：薄封装（已落地并提交推送：v2.3.30，提交 `e57ec8b`；旧短视频 8 站与 `pipeline-policy.js` 未动）
1. **片型卡 3 张 + 11 核心 + 1 可选岗位卡**：`src/main/lib/series.js`（`TRACK_CARDS`/`ROLE_CARDS`/`GATE_LABELS`）；技能库新增 `roleKey` 元数据（`skills.js` 支持 front matter `role_key` 读写，旧 8 工位按名称映射，技能名不变）；`series:install-roles` 可一键装进技能库「全系列」分组（受 `MAX_SKILLS=60` 限制）；
2. **系列项目登记**：`state.json` 新增薄 `series` 索引（`validation.js` 校验，`toonflowPath` 设置项）；`src/main/lib/seriesProject.js` 的 `inspectProject` 只读扫描 `short-drama.json` + `剧集/EPxxx/五份文档`，提取分集、镜头（`SHOT-…`）与资产锚点 ID；
3. **岗位任务卡生成器**：`buildRoleTaskCard` 固定块 + 可截断块，硬上限 4000 / 紧凑 3200，超限顺序“上一棒交接 → 次要资产 → 片型细节”，固定块超限直接报错；IPC `series:task-card` 支持 `shotIds` 校验（镜号必须在该集 `分镜.md` 里）；
4. **exchange 文件桥**：`<project>/exchange/toonflow/{inbox,outbox}`；inbox 写入白名单/限额；outbox 扫描 + 文件名提示 ID + 人工选目标 + sidecar 归档 + 选定 take；“打开 Toonflow”（默认路径探测 + `settings.toonflowPath` 可配置）与“打开项目目录”；
5. **闸门 + 审片记录**：sidecar 严格校验（损坏/版本不符拒绝写入不覆盖），闸门只接受该片型声明的闸门，审片只接受项目里真实存在的镜号且意见非空；
6. **UI**：左侧导航新增「全系列工作台」（`index.html` 的 `#nav-series`/`#pane-series` + 独立 `src/renderer/series-ui.js` + `styles.css` 的 `.series-*` 样式）；`app.js` 只加导航/面板切换的几行；`ipcContract.js`/`preload.js` 新增 17 个 `series:*` 通道；
7. **验证**：`npm test` 191 项全绿（含新增 `tests/series.test.js` 9 项、`tests/seriesIpc.test.js` 4 项：契约一致、端到端 IPC、损坏 sidecar 拒绝登记且不覆盖、非法目录/片型/未登记系列报错）；`npm run smoke` 退出码 0、`consoleErrors` 为空，并在冒烟中实际点击「全系列工作台」、登记临时 short-drama 项目、生成 3200 上限任务卡、截图 `smoke-series.png`。
验收仍待：人肉 pilot 对比“手动一小集比 P0 省时且不增加混乱”（执行清单与记录表见上方 P0 的 pilot 执行清单）。代码已于 v2.3.30 提交并推送到 `origin/main`（`e57ec8b`，工作区干净、无未推送提交）。

### P2：按 pilot 数据决定自动化
- 若预演/带参考图生成确为主路径：在 Toonflow 里打开 MCP 开关、配好凭证，逐工具实测官方 MCP（创建节点/导入资产/触发导出/读取选中项）后做自动适配器，保留文件夹桥兜底；补能力清单、预演单模板优化；
- 若候选计数可靠：加软预算提示面板；
- 若资产复用频繁：再加轻量资产清单只读页；
- 仍不急于自研画布；如要让 Toonflow 直接读项目目录，可试 MCP `workspace` 类工具（不依赖前端）。

### P3：可选
- 小剧组合并岗位卡；第 4+ 张片型卡；批量多集；
- 剪映草稿/FFmpeg 自动合成：先读通剪映官方 MCP 入口页与开放平台文档，再评估 `pyJianYingDraft`（生成草稿）/`capcut-mate`（剪映小助手 API）；
- 其他 MCP 后端（Nomi 等，先验证 MCP 与许可）。

---

## 11. P0 验证清单（半天到一天可完成）

| # | 验证项 | 方法 | 结果（2026-12-16） |
|---|---|---|---|
| 1 | Muse 页面是否支持上传参考图/文件？ | 检查真实 Muse 页面 + 官方 support/terms | **支持手动附加文件**（多选 input + 「附加文件」按钮 +「文件库」）；无可编程上传 API；一次生成几张/多长仍待对话实测（pilot 清单第 2 步） |
| 2 | Toonflow 是否有本地监听端口/CLI/深链/MCP/A2A？ | 读官方仓库 `packages/mcp` 源码与 README，看本机设置 | **有官方 MCP**（默认关，`127.0.0.1:10588/mcp` 起，Bearer ≥32 字符；桌面网关随机端口 + Host/Origin）；A2A 未查证；本机当前未运行、未配 MCP。工具清单以本机安装目录 `mcp\README.md` 复核（`getAppState`、画布节点读写、`listAppOperations`/`appOperation` 31 项、`runAgent`、`workspaceFiles`、文档读写等），实际可用以开启后 `tools/list` 返回为准，未实测 |
| 3 | Toonflow 工作区最小文件结构、导出物格式 | 看已有 workspace 与导出 | 已复核：`demo-manju` 仅空画布 `画布1.json`（79B），`tech-test-15s` 含 short-drama 五份文档；两个 workspace 均无已导出媒体文件，导出格式（png/mp4、分辨率、文件名规律）随 pilot 清单第 3 步实际导出一次后记录 |
| 4 | 现有 `short-drama` 脚本能否在本机稳定运行 | `py -3 .../project_tool.py init/scaffold-episode/export/verify` | **通过**（生成五份文档，verify `verified`） |
| 5 | 第三方 skill 导入 MuseDeck 是否被 8000 字截断 | 代码审查 `skills.js` 截断逻辑 + 现有单测（`tests/skills.test.js` 已覆盖超限截断） | **已确认：静默截断**。`normalizeContent` 对超 8000 字内容直接 `slice(0, 8000)`，无报错、无提示——整包导入 OnlyShot/漫剧老李等长技能会丢尾部规则。规避不变：只导入压缩岗位卡；v2.3.32 起导入/保存超限时技能带 `contentTruncated` 标记、技能列表显示「⚠ 内容过长已截断」提示（标记每次 normalize 时按原文长度重算，缩短重存后自动清除；存量已截断技能因原文已丢失无法追溯标记）；Muse 侧安装超长技能的实际表现随 pilot 第 1 步顺带看一眼即可 |
| 6 | 群聊 11 人自动接力的实际耗时/额度/失败率 | pilot 实测 | 未做，等 pilot（清单第 4 步：3 镜 × 双泳道，记录表在第 10 节；自动接力本身在全系列轨道仍是人工点按派工，不在此测自动链） |
| 7 | 参考图对首帧一致性的实际提升 | 同镜 文生图 vs 预演图/资产图参考 | 未做，等 pilot（清单第 4 步 A/B 对照：同镜纯文本 vs 参考图首帧，比较一次通过率与重试次数） |
| 8 | Muse 额度读取能否拿到每轮前后差值 | 代码审查额度通路 + pilot 记录 | **通路已确认**：`lib/quota.js` 解析 network/DOM 的额度（percent/label/status），`quota:refresh` IPC 与周期 `refreshAll` 可读当前值，账号卡有显示；但无“每轮自动记差值”功能——差值随 pilot 清单第 4 步派工前后各读一次手工记录。若 pilot 证明手工读数稳定，再考虑 P2 软预算面板自动记账 |

补充：#5 已在代码层确认静默截断（行为有单测锁定，不会悄悄变化）；#8 通路已确认，只差 pilot 按清单记录差值。余下未决项（#1 上限、#3 导出格式、#6/#7 pilot 数据）全部收敛为第 10 节一次 pilot 可跑完的清单，不再散落为单独任务。

---

## 12. 明确不做清单（MVP 护栏）

- 不内建无限画布/节点编辑器/自由画笔；
- 不内建 3D 白模、不内建 L0 渲染器；
- 不新建全量数据库或双写同步；
- 不自动 12 站接力、不自动扣费/自动重抽；
- 不把第三方 skill 整包塞进 Muse 账号；
- 不依赖未验证的 MCP/API 作为唯一通路；
- 不把“自动上传参考图给 Muse”写入设计假设。
