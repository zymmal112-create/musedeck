(function exposeChatHistorySync(root) {
  'use strict';

  const MAX_HISTORY = 300;

  function snapshotHistory(groupMessages, activeKey, activeMessages) {
    const merged = { ...(groupMessages || {}) };
    if (activeKey) merged[activeKey] = activeMessages || [];
    const snapshot = {};
    for (const [key, list] of Object.entries(merged)) {
      if (!Array.isArray(list) || !list.length) continue;
      snapshot[key] = list.slice(-MAX_HISTORY).map((message) => ({ ...message }));
    }
    return snapshot;
  }

  // Only changed conversations cross IPC. The renderer never overwrites keys
  // it did not touch, so a stale snapshot cannot erase another conversation.
  function diffHistory(previous, next) {
    const before = previous || {};
    const after = next || {};
    const upsert = {};
    for (const [key, list] of Object.entries(after)) {
      if (JSON.stringify(before[key] || []) !== JSON.stringify(list)) upsert[key] = list;
    }
    const remove = Object.keys(before).filter((key) => !(key in after));
    return { upsert, remove };
  }

  function mergeMessages(current, incoming) {
    return [
      ...(Array.isArray(current) ? current : []),
      ...(Array.isArray(incoming) ? incoming : []),
    ].sort((left, right) => (Number(left && left.ts) || 0) - (Number(right && right.ts) || 0));
  }

  const api = { snapshotHistory, diffHistory, mergeMessages, MAX_HISTORY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.MuseDeckChatHistorySync = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
