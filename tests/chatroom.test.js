'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildTurnPrompt,
  buildSkillInstallPrompt,
  buildSystemText,
  formatTranscript,
  estimateTurns,
  normalizeChatHistory,
  sanitizeMedia,
  extractHandoff,
  hasHandoff,
  buildBriefText,
  updateBriefFromReply,
  normalizeSharedBrief,
  stageForSkill,
  MAX_COMPACT_PROMPT,
  MAX_NOTICE,
  MAX_TURN_PROMPT,
} = require('../src/main/lib/chatroom');

test('会话记录忽略系统消息并压缩空白', () => {
  const text = formatTranscript([
    { role: 'system', text: '系统提示' },
    { role: 'user', text: ' 你好\n世界 ' },
    { role: 'member', name: '编剧', text: '第一行\n\n第二行' },
  ]);
  assert.doesNotMatch(text, /系统提示/);
  assert.match(text, /【我】你好 世界/);
  assert.match(text, /【编剧】第一行 第二行/);
});

test('圆桌提示词包含议题、角色、轮次和已有讨论', () => {
  const prompt = buildTurnPrompt({
    mode: 'roundtable',
    topic: '短剧前三集怎么留钩子',
    round: 2,
    rounds: 3,
    member: { name: '审稿号' },
    skill: { name: '严格审稿人', content: '你是一位严格的审稿人。' },
    transcript: [
      { role: 'member', name: '编剧号', text: '第一集结尾要有一个反转。' },
    ],
  });
  assert.ok(prompt.includes('短剧前三集怎么留钩子'));
  assert.ok(prompt.includes('第 2 / 3 轮'));
  assert.ok(prompt.includes('严格审稿人'));
  assert.ok(prompt.includes('【编剧号】第一集结尾要有一个反转。'));
  assert.ok(prompt.length <= MAX_TURN_PROMPT);
});

test('群聊提示词包含最新消息，超长记录保留尾部', () => {
  const transcript = Array.from({ length: 40 }, (_, index) => ({
    role: 'member',
    name: `成员${index}`,
    text: `${index === 39 ? '最新观点' : `旧内容${index}`}${'补充'.repeat(60)}`,
  }));
  const prompt = buildTurnPrompt({
    mode: 'chat',
    member: { name: '主力号' },
    userMessage: '请总结大家的共识',
    transcript,
  });
  assert.ok(prompt.includes('请总结大家的共识'));
  assert.ok(prompt.includes('最新观点'));
  assert.ok(prompt.length <= MAX_TURN_PROMPT);
});

test('群公告进入群聊提示词，单聊不携带', () => {
  const notice = '【内容流水线】hh 选题 → ss 拆解 → dd 脚本；交付时 @ 下一位。';
  const groupPrompt = buildTurnPrompt({
    mode: 'chat',
    notice,
    member: { name: 'ss' },
    userMessage: '开始今天的选题',
    transcript: [],
  });
  assert.ok(groupPrompt.includes('群公告：'));
  assert.ok(groupPrompt.includes(notice));

  const singlePrompt = buildTurnPrompt({
    mode: 'chat',
    single: true,
    notice,
    member: { name: 'ss' },
    userMessage: '你好',
    transcript: [],
  });
  assert.ok(!singlePrompt.includes('群公告'));
});

test('公告同时进入 Webhook/Agent 的系统提示词', () => {
  const notice = '【交接规则】交付时 @ 下一位。';
  const system = buildSystemText({
    mode: 'chat',
    notice,
    member: { name: 'ss' },
    skill: { name: '爆款拆解', content: '负责拆解爆款。' },
  });
  assert.ok(system.includes('群公告：'));
  assert.ok(system.includes(notice));
});

test('单独会话提示词是一对一上下文且长消息不被截断', () => {
  const longMessage = '检查点'.repeat(500);
  const prompt = buildTurnPrompt({
    mode: 'chat',
    single: true,
    member: { name: '主力号' },
    userMessage: longMessage,
    transcript: [{ role: 'user', text: '上一轮问题' }],
  });
  assert.ok(prompt.includes('一对一'));
  assert.ok(!prompt.includes('多账号群聊'));
  assert.ok(prompt.includes('对话记录'));
  assert.ok(prompt.includes(longMessage));
  assert.ok(prompt.length <= MAX_TURN_PROMPT);
});

test('长技能在短问题下完整保留且总长不超限', () => {
  const longSkill = '技能要点'.repeat(625);
  const prompt = buildTurnPrompt({
    mode: 'chat',
    single: true,
    member: { name: '主力号' },
    skill: { name: '长技能', content: longSkill },
    userMessage: '你好',
    transcript: [],
  });
  assert.ok(prompt.includes(longSkill));
  assert.ok(prompt.length <= MAX_TURN_PROMPT);
});

test('协作流水线使用通用衔接指令，职责由所选技能决定', () => {
  const base = {
    mode: 'collab',
    topic: '写一份产品发布文案',
    member: { name: '成员A' },
    skill: { name: '策划技能', content: '你负责制定方案大纲。' },
    transcript: [{ role: 'member', name: '上一位', text: '已完成的大纲要点' }],
  };
  for (const round of [1, 2, 4]) {
    const prompt = buildTurnPrompt({ ...base, round, rounds: 4 });
    assert.ok(prompt.includes('协作流水线'));
    assert.ok(prompt.includes('认真衔接并推进任务'));
    assert.ok(prompt.includes('策划技能'));
    assert.ok(prompt.includes('你负责制定方案大纲'));
    assert.ok(prompt.includes('已完成的大纲要点'));
    assert.ok(!prompt.includes('第 1 / 4 位'));
    assert.ok(prompt.length <= MAX_TURN_PROMPT);
  }
});

test('一次性技能安装消息包含职责与公告，并声明之后只发任务卡', () => {
  const prompt = buildSkillInstallPrompt({
    member: { name: 'aa' },
    skill: { name: '剪辑', content: '你负责在 Muse 生成竖屏成片，咬字只复检一次。' },
    notice: 'hh → ss → dd → aa，交付时 @ 下一位。',
  });
  assert.ok(prompt.includes('一次性技能安装'));
  assert.ok(prompt.includes('aa'));
  assert.ok(prompt.includes('剪辑'));
  assert.ok(prompt.includes('咬字只复检一次'));
  assert.ok(prompt.includes('hh → ss → dd → aa'));
  assert.ok(prompt.includes('不再重复这些规则'));
});

test('已安装技能的常规回合只发精简接力卡，不重复技能全文和公告', () => {
  const notice = '【流水线】hh → ss → dd → aa；交付时 @ 下一位。';
  const skill = { name: '剪辑', content: `你负责剪辑。${'长规则'.repeat(500)}` };
  const prompt = buildTurnPrompt({
    mode: 'collab',
    topic: '10秒竖屏成片',
    notice,
    member: { name: 'aa' },
    skill,
    userMessage: '按上一棒脚本生成成片',
    transcript: Array.from({ length: 12 }, (_, index) => ({
      role: 'member',
      name: `成员${index}`,
      text: `第${index}棒交付摘要${'补充'.repeat(60)}`,
    })),
    skillInstalled: true,
  });
  assert.ok(prompt.includes('协作流水线'));
  assert.ok(prompt.includes('aa'));
  assert.ok(prompt.includes('剪辑'));
  assert.ok(prompt.includes('按上一棒脚本生成成片'));
  assert.ok(prompt.includes('按已安装技能'));
  assert.ok(prompt.includes('接力简报'));
  assert.ok(!prompt.includes('你负责剪辑'));
  assert.ok(!prompt.includes('群公告'));
  assert.ok(!prompt.includes(notice));
  assert.ok(prompt.length <= MAX_COMPACT_PROMPT);
});

test('流水线精简卡不回灌成员自己的旧消息，避免已处理完毕空转', () => {
  const prompt = buildTurnPrompt({
    mode: 'collab',
    topic: '10秒竖屏成片',
    member: { name: 'aa' },
    skillName: '剪辑',
    userMessage: '@aa 按新定稿重新生成成片',
    transcript: [
      { role: 'member', name: 'jj', text: '定稿台词：你还在熬夜剪片吗？这一步交给AI。' },
      { role: 'member', name: 'aa', text: '结论：这条与上一条复检结论相同，已处理完毕，不重复生成。' },
      { role: 'member', name: 'kk', text: '标题Top1：别再熬夜剪片了，封面字：10秒出片。' },
    ],
    skillInstalled: true,
  });
  assert.ok(prompt.includes('禁止回复已处理完毕'));
  assert.ok(prompt.includes('定稿台词：你还在熬夜剪片吗'));
  assert.ok(prompt.includes('标题Top1：别再熬夜剪片了'));
  assert.ok(!prompt.includes('已处理完毕，不重复生成'));
  assert.ok(!prompt.includes('【aa】'));
});

test('一对一已安装技能时保留最新长问题但总长仍受控', () => {
  const longMessage = '请按这条要求处理：' + '细节'.repeat(900);
  const prompt = buildTurnPrompt({
    mode: 'chat',
    single: true,
    member: { name: '主力号' },
    skill: { name: '通用', content: '长技能'.repeat(600) },
    userMessage: longMessage,
    transcript: [{ role: 'user', text: '上一轮问题' }],
    skillInstalled: true,
  });
  assert.ok(prompt.includes('一对一对话'));
  assert.ok(prompt.includes('最新消息'));
  assert.ok(prompt.includes('请按这条要求处理'));
  assert.ok(prompt.includes('上一轮问题'));
  assert.ok(!prompt.includes('长技能长技能'));
  assert.ok(prompt.length <= MAX_COMPACT_PROMPT);
});

test('群公告最多保留 MAX_NOTICE 字，避免安装消息再次超长', () => {
  const notice = '公告规则'.repeat(500);
  const prompt = buildTurnPrompt({
    mode: 'chat',
    notice,
    member: { name: 'ss' },
    userMessage: '开始',
    transcript: [],
  });
  assert.ok(prompt.includes(notice.slice(0, MAX_NOTICE)));
  assert.ok(!prompt.includes(notice.slice(0, MAX_NOTICE + 1)));
});

test('聊天历史保留本地已保存视频地址，blob 地址被丢弃', () => {
  const local = 'musedeck-media://media/m-acct-abc-0-def.mp4';
  const media = sanitizeMedia([
    { kind: 'video', src: local, duration: 10, width: 720, height: 1280 },
    { kind: 'video', src: 'blob:https://muse.ai/dead', poster: 'data:image/jpeg;base64,AAAA' },
    { kind: 'video', src: 'blob:https://muse.ai/dead' },
  ]);
  assert.equal(media.length, 2);
  assert.equal(media[0].src, local);
  assert.equal(media[1].src, undefined);
  assert.equal(media[1].poster, 'data:image/jpeg;base64,AAAA');
});

test('聊天历史归一化过滤无效条目并截断超长文本', () => {
  const history = normalizeChatHistory({
    'g:abc': [
      { role: 'member', name: 'A', text: '你好', id: 'x1', ts: 1 },
      { role: 'bad', text: '丢弃' },
      'junk',
      { role: 'user', text: 'x'.repeat(5000) },
    ],
    'bad-key': [{ role: 'user', text: '丢弃' }],
    's:acc1': [],
  });
  assert.equal(history['g:abc'].length, 2);
  assert.equal(history['g:abc'][0].text, '你好');
  assert.ok(history['g:abc'][1].text.length <= 4000);
  assert.equal(history['bad-key'], undefined);
  assert.equal(history['s:acc1'], undefined);
  assert.deepEqual(normalizeChatHistory(null), {});
});

test('聊天历史保留经清洗的媒体附件，坏链接与超限数据被丢弃', () => {
  const poster = 'data:image/jpeg;base64,' + 'A'.repeat(200);
  const history = normalizeChatHistory({
    'g:abc': [
      {
        role: 'member', name: 'aa', text: '视频已生成',
        media: [
          { kind: 'video', duration: 10, width: 720, height: 1280, poster, src: 'https://cdn.example/v.mp4' },
          { kind: 'file', name: '../evil.mp4', src: 'javascript:alert(1)' },
          { kind: 'image', thumb: 'blob:https://muse.ai/dead' },
          { kind: 'bogus', src: 'https://cdn.example/x' },
        ],
      },
      { role: 'member', name: 'aa', text: '', media: [{ kind: 'image', thumb: poster }] },
    ],
  });
  const items = history['g:abc'];
  assert.equal(items.length, 2);
  assert.equal(items[0].media.length, 1);
  assert.equal(items[0].media[0].kind, 'video');
  assert.equal(items[0].media[0].duration, 10);
  assert.equal(items[0].media[0].poster, poster);
  assert.equal(items[1].media[0].kind, 'image');

  assert.equal(sanitizeMedia('nope'), undefined);
  assert.equal(sanitizeMedia([{ kind: 'video', poster: 'data:image/jpeg;base64,' + 'A'.repeat(200000) }]), undefined);
  const transcript = formatTranscript(items);
  assert.match(transcript, /视频10秒/);
});

test('轮次估算按人数乘以轮数', () => {
  assert.equal(estimateTurns(4, 3), 12);
  assert.equal(estimateTurns([], 3), 0);
  assert.equal(estimateTurns(2, 99), 10);
});

test('交接块可解析下一棒，也容忍缺少标记的下一棒字段', () => {
  const full = extractHandoff('正文\n【交接】\n下一棒：@dd\n类型：C 剧情反转\n锁定：台词');
  assert.equal(full.next, 'dd');
  assert.match(full.block, /类型：C 剧情反转/);
  assert.equal(extractHandoff('下一棒：ss\n结论：可以').next, 'ss');
  assert.equal(extractHandoff('下一棒：@写死的下一棒\n类型：E').next, '');
  assert.equal(extractHandoff('本棒完成').block, '');
});

test('只写“下一棒：@xx”也算完成，不能误触发补完', () => {
  assert.equal(hasHandoff('正文\n下一棒：@ss\n类型：E'), true);
  assert.equal(hasHandoff('正文\n【交接】\n下一棒：@dd'), true);
  assert.equal(hasHandoff('按 ss 技能开工：先读技能说明、查记忆'), false);
  assert.equal(hasHandoff('本棒完成'), false);
});

test('共享简报只拼接各棒锁定字段，不包含原始聊天', () => {
  const brief = {
    type: 'F 卡点混剪',
    topic: '海边悬崖',
    platform: '抖音',
    spec: '10秒 720x1280',
    next: 'dd',
    stages: { hh: '选题结论', ss: '三段范式', dd: '分镜台词' },
  };
  const text = buildBriefText(brief);
  assert.match(text, /类型=F 卡点混剪/);
  assert.match(text, /【选题】选题结论/);
  assert.match(text, /【拆解】三段范式/);
  assert.match(text, /【脚本】分镜台词/);
  assert.match(text, /下一棒：dd/);
  assert.ok(text.length > 30);
});

test('流水线已安装技能时只发共享简报，不再回灌聊天记录', () => {
  const prompt = buildTurnPrompt({
    mode: 'chat',
    topic: '群聊',
    member: { name: 'dd' },
    skillName: '脚本创作',
    skillInstalled: true,
    sharedBrief: {
      topic: '雨后山谷', type: 'E 图文故事', next: 'dd',
      stages: { hh: '选题：雨后山谷溪流', ss: '范式：一句旁白带三个画面' },
    },
    transcript: [
      { role: 'member', name: 'hh', text: '这是一段不应出现在提示里的原始聊天' },
    ],
    userMessage: '@dd 继续',
  });
  assert.match(prompt, /共享简报/);
  assert.match(prompt, /选题：雨后山谷溪流/);
  assert.match(prompt, /按已安装技能只做你这一棒/);
  assert.doesNotMatch(prompt, /不应出现在提示里的原始聊天/);
  assert.doesNotMatch(prompt, /接力简报/);
  assert.ok(prompt.length <= MAX_COMPACT_PROMPT);
});

test('新任务第一棒不带旧聊天，只发本轮需求', () => {
  const prompt = buildTurnPrompt({
    mode: 'chat',
    topic: '群聊',
    member: { name: 'hh' },
    skillName: '选题侦察',
    skillInstalled: true,
    taskStart: true,
    transcript: [
      { role: 'member', name: 'gg', text: '上一条成片的复盘意见不应出现' },
    ],
    userMessage: '做一条海边悬崖的卡点混剪',
  });
  assert.match(prompt, /做一条海边悬崖的卡点混剪/);
  assert.doesNotMatch(prompt, /上一条成片的复盘意见/);
  assert.ok(prompt.length <= MAX_COMPACT_PROMPT);
});

test('本棒回复写入共享简报，新任务会清空上一条成片的锁定数据', () => {
  const first = updateBriefFromReply(undefined, {
    text: '选题完成\n【交接】\n下一棒：@ss\n类型：F 卡点混剪\n结论：海边悬崖',
    memberName: 'hh',
    skillName: '选题侦察',
    fallbackNext: 'ss',
  });
  assert.equal(first.stages.hh.includes('海边悬崖'), true);
  assert.equal(first.type, 'F 卡点混剪');
  assert.equal(first.next, 'ss');

  const second = updateBriefFromReply(first, {
    text: '拆解完成\n【交接】\n下一棒：@dd\n类型：F 卡点混剪\n锁定：三段范式',
    memberName: 'ss',
    skillName: '爆款拆解',
    fallbackNext: 'dd',
  });
  assert.equal(second.stages.ss.includes('三段范式'), true);
  assert.equal(second.stages.hh.includes('海边悬崖'), true);
  assert.equal(second.next, 'dd');

  const restarted = updateBriefFromReply(second, {
    text: '新选题\n【交接】\n下一棒：@ss\n类型：A 口播金句',
    memberName: 'hh',
    skillName: '选题侦察',
    taskStart: true,
  });
  assert.equal(Boolean(restarted.stages.ss), false);
  assert.equal(Boolean(restarted.stages.dd), false);
  assert.ok(restarted.stages.hh);
});

test('共享简报归一化丢掉未知棒次并保留最新锁定字段', () => {
  const brief = normalizeSharedBrief({
    topic: '测试',
    type: 'A',
    stages: { hh: '一', ss: '二', unknown: '丢弃', aa: '三' },
    next: 'dd',
  });
  assert.deepEqual(Object.keys(brief.stages).sort(), ['aa', 'hh', 'ss']);
  assert.equal(brief.stages.unknown, undefined);
  assert.equal(normalizeSharedBrief('bad'), undefined);
  assert.equal(stageForSkill('剪辑').key, 'aa');
  assert.equal(stageForSkill('不存在', 'gg').key, 'gg');
});
