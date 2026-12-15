'use strict';

const { JsonStore, clone } = require('./store');
const { normalizeChatHistory } = require('./chatroom');

function sameHistory(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Authoritative chat history storage. The renderer only mirrors this state and
 * sends per-conversation operations; it never replaces the whole file.
 *
 * Operations:
 * - apply({ upsert, remove }): upsert maps conversation keys to complete
 *   message lists, remove is a list of keys. Non-empty lists replace the
 *   conversation; empty lists are equivalent to removal.
 * - merge(imported): append imported conversations and sort by timestamp,
 *   matching the backup import semantics.
 */
class ChatHistoryStore {
  constructor(filePath) {
    this.store = new JsonStore(filePath, {
      defaults: {},
      normalize: normalizeChatHistory,
    });
    this.history = {};
    this.revision = 0;
    this.loaded = false;
  }

  #ensureLoaded() {
    if (this.loaded) return;
    this.history = this.store.load();
    this.loaded = true;
  }

  load() {
    this.#ensureLoaded();
    return clone(this.history);
  }

  snapshot() {
    this.#ensureLoaded();
    return { history: clone(this.history), revision: this.revision };
  }

  #commit(next, changed) {
    if (!changed) return { changed: false, revision: this.revision };
    this.store.save(next);
    this.history = next;
    this.revision += 1;
    return { changed: true, revision: this.revision };
  }

  apply(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('聊天历史增量格式无效');
    }
    const upsert = patch.upsert === undefined ? {} : patch.upsert;
    const remove = patch.remove === undefined ? [] : patch.remove;
    if (!upsert || typeof upsert !== 'object' || Array.isArray(upsert)) {
      throw new Error('聊天历史增量 upsert 格式无效');
    }
    if (!Array.isArray(remove)) {
      throw new Error('聊天历史增量 remove 格式无效');
    }

    this.#ensureLoaded();
    const next = clone(this.history);
    for (const [key, list] of Object.entries(upsert)) {
      if (typeof key !== 'string') continue;
      if (Array.isArray(list) && list.length) next[key] = list;
      else delete next[key];
    }
    for (const key of remove) {
      if (typeof key === 'string') delete next[key];
    }
    const clean = normalizeChatHistory(next);
    return this.#commit(clean, !sameHistory(clean, this.history));
  }

  merge(imported) {
    this.#ensureLoaded();
    const next = clone(this.history);
    if (imported && typeof imported === 'object' && !Array.isArray(imported)) {
      for (const [key, list] of Object.entries(imported)) {
        if (!Array.isArray(list) || !list.length) continue;
        next[key] = [...(next[key] || []), ...list]
          .sort((left, right) => (Number(left && left.ts) || 0) - (Number(right && right.ts) || 0));
      }
    }
    const clean = normalizeChatHistory(next);
    const result = this.#commit(clean, !sameHistory(clean, this.history));
    return { ...result, history: clone(clean) };
  }

  prune(validKeys) {
    this.#ensureLoaded();
    const keep = validKeys instanceof Set ? validKeys : new Set(Array.isArray(validKeys) ? validKeys : []);
    const next = {};
    for (const [key, list] of Object.entries(this.history)) {
      if (keep.has(key)) next[key] = list;
    }
    const clean = normalizeChatHistory(next);
    return this.#commit(clean, !sameHistory(clean, this.history));
  }
}

module.exports = { ChatHistoryStore };
