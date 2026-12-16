(function exposePipelinePolicy(root) {
  'use strict';

  // The production line is paused after the pre-production package:
  // hh -> ss -> dd -> jj -> kk. aa/ff/gg must not be queued automatically.
  // Only an explicit user decision ("开始生成") may flip `paused`.
  const POLICY = Object.freeze({
    paused: true,
    lastStage: '标题钩子',
    resumeStage: '剪辑',
    preProductionStages: Object.freeze(['选题侦察', '爆款拆解', '脚本创作', '文案润色', '标题钩子']),
  });

  function shouldStopAfter(skillName, policy = POLICY) {
    if (!policy || !policy.paused) return false;
    // While paused, aa stays in planning mode: it may write 《制作方案》 but
    // must not hand off to ff before the user approves and authorizes
    // generation. Once resumed, aa's real output flows on to ff.
    return skillName === policy.lastStage || skillName === policy.resumeStage;
  }

  function isGenerationStage(skillName, policy = POLICY) {
    return Boolean(policy && skillName === policy.resumeStage);
  }

  // Fixed sections that must appear before a station may hand off. A fluent
  // reply with a 【交接】 block is not enough: it can still skip the storyboard
  // prompt, the negative constraints, the G-structure verdict, the subtitle
  // layout or the cover copy. aa's paused plan and ff's publishing turn have
  // their own gates; none of these rules ever start media generation.
  // aa's paused planning turn and its real generation report both mention the
  // plan; only the planning reply must carry the plan template. A report with
  // a video duration or "成片：" is a delivery, not a plan.
  function isAaPlanText(text) {
    const value = String(text || '');
    return value.includes('《制作方案》') && !/视频时长|成片：|已生成|自检报告|首帧已生成/.test(value);
  }

  const REQUIRED_SECTIONS = Object.freeze({
    '爆款拆解': Object.freeze([
      { label: 'G编号+名称结构判定', test: (text) => /G[1-5][^\n]{0,6}(奇观|日常|身份|情绪|产品)/.test(text) },
    ]),
    '脚本创作': Object.freeze([
      { label: '逐镜提示词', test: (text) => text.includes('逐镜提示词') },
      { label: '首帧提示词', test: (text) => text.includes('首帧提示词') },
      { label: '负面约束', test: (text) => text.includes('负面约束') },
      { label: '镜头卡', test: (text) => text.includes('镜头卡') },
      { label: '运镜起落幅', test: (text) => /运镜[^\n]{0,20}(起幅|起→落|起-落)/.test(text) },
      { label: '连续性八查', test: (text) => text.includes('连续性') },
    ]),
    '剪辑': Object.freeze([
      // aa's paused planning turn must carry the per-shot plan, the first-frame
      // gate and the acceptance gate. Real delivery replies do not contain
      // 《制作方案》 and are therefore not forced into this template.
      { label: '方案逐镜', test: (text) => !isAaPlanText(text) || /镜头\s*[1-9]|逐镜/.test(text) },
      { label: '首帧要求', test: (text) => !isAaPlanText(text) || text.includes('首帧') },
      { label: '风险清单', test: (text) => !isAaPlanText(text) || text.includes('风险') },
      { label: '验收标准', test: (text) => !isAaPlanText(text) || text.includes('验收') },
    ]),
    '发布运营': Object.freeze([
      // Never let ff publish, or write a publishing pack, without an explicit
      // 成片关 verdict. A refusal ("待成片/判废") also satisfies this rule.
      { label: '成片关结论', test: (text) => /成片关|待成片|判废/.test(text) },
    ]),
    '文案润色': Object.freeze([
      { label: '定稿台词', test: (text) => text.includes('定稿台词') },
      { label: '字幕排版', test: (text) => text.includes('字幕排版') },
      { label: '字幕安全区', test: (text) => text.includes('安全区') || /底部\s*20\s*%/.test(text) },
    ]),
    '标题钩子': Object.freeze([
      { label: 'Top1', test: (text) => text.includes('Top1') },
      { label: '封面字', test: (text) => text.includes('封面字') || text.includes('封面大字') },
      { label: '三处同一承诺', test: (text) => text.includes('三处同一承诺') },
    ]),
  });

  function missingSections(skillName, text) {
    const rules = REQUIRED_SECTIONS[skillName] || [];
    const value = String(text || '');
    return rules.filter((rule) => !rule.test(value)).map((rule) => rule.label);
  }

  const api = { POLICY, shouldStopAfter, isGenerationStage, missingSections };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.MuseDeckPipelinePolicy = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
