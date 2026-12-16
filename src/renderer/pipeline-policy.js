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

  // Fixed sections that must appear before a pre-production station may hand
  // off. A fluent reply with a 【交接】 block is not enough: it can still skip
  // the storyboard prompt, the negative constraints, the G-structure verdict,
  // the subtitle layout or the cover copy. These checks only apply to the
  // stations below and never block aa/ff/gg.
  const REQUIRED_SECTIONS = Object.freeze({
    '爆款拆解': Object.freeze([
      { label: 'G编号+名称结构判定', test: (text) => /G[1-5][^\n]{0,6}(奇观|日常|身份|情绪|产品)/.test(text) },
    ]),
    '脚本创作': Object.freeze([
      { label: '逐镜提示词', test: (text) => text.includes('逐镜提示词') },
      { label: '首帧提示词', test: (text) => text.includes('首帧提示词') },
      { label: '负面约束', test: (text) => text.includes('负面约束') },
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
