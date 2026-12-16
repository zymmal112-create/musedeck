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
    return Boolean(policy && policy.paused && skillName === policy.lastStage);
  }

  function isGenerationStage(skillName, policy = POLICY) {
    return Boolean(policy && skillName === policy.resumeStage);
  }

  const api = { POLICY, shouldStopAfter, isGenerationStage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.MuseDeckPipelinePolicy = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
