'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ChatHistoryStore } = require('../src/main/lib/chatHistory');

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-history-'));
  const file = path.join(dir, 'chat-history.json');
  return {
    dir,
    file,
    store: new ChatHistoryStore(file),
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('聊天历史按会话增量插入、删除并落盘，重复提交不增加版本', () => {
  const { file, store, cleanup } = tempStore();
  try {
    const first = store.apply({
      upsert: {
        's:a': [{ role: 'user', text: '你好', ts: 1 }],
        'g:g': [{ role: 'member', name: '甲', text: '收到', ts: 2 }],
      },
    });
    assert.equal(first.changed, true);
    assert.equal(first.revision, 1);
    assert.deepEqual(store.load(), {
      's:a': [{ role: 'user', text: '你好', ts: 1 }],
      'g:g': [{ role: 'member', name: '甲', text: '收到', ts: 2 }],
    });

    const second = store.apply({
      upsert: { 's:a': [{ role: 'user', text: '更新', ts: 3 }] },
      remove: ['g:g'],
    });
    assert.equal(second.changed, true);
    assert.equal(second.revision, 2);
    assert.deepEqual(store.load(), {
      's:a': [{ role: 'user', text: '更新', ts: 3 }],
    });

    const repeated = store.apply({
      upsert: { 's:a': [{ role: 'user', text: '更新', ts: 3 }] },
      remove: ['g:g'],
    });
    assert.equal(repeated.changed, false);
    assert.equal(repeated.revision, 2);

    const reopened = new ChatHistoryStore(file);
    assert.deepEqual(reopened.load(), {
      's:a': [{ role: 'user', text: '更新', ts: 3 }],
    });
  } finally {
    cleanup();
  }
});

test('聊天历史增量会清理非法键、非法角色并截断超长会话', () => {
  const { store, cleanup } = tempStore();
  try {
    const messages = Array.from({ length: 305 }, (_value, index) => ({
      role: 'user',
      text: `m${index}`,
      ts: index,
    }));
    store.apply({
      upsert: {
        'bad key': [{ role: 'user', text: '丢弃', ts: 1 }],
        's:ok': [
          { role: 'assistant', text: '非法角色', ts: 1 },
          { role: 'user', text: '', ts: 2 },
          ...messages,
        ],
      },
    });
    const history = store.load();
    assert.deepEqual(Object.keys(history), ['s:ok']);
    assert.equal(history['s:ok'].length, 300);
    assert.equal(history['s:ok'][0].text, 'm5');
    assert.equal(history['s:ok'][299].text, 'm304');
  } finally {
    cleanup();
  }
});

test('备份导入按时间合并而不是覆盖现有聊天，且结果可再次导出', () => {
  const { store, cleanup } = tempStore();
  try {
    store.apply({
      upsert: {
        's:a': [
          { role: 'user', text: '旧消息', ts: 1 },
          { role: 'member', name: '甲', text: '旧回复', ts: 3 },
        ],
      },
    });
    const merged = store.merge({
      's:a': [{ role: 'member', name: '甲', text: '导入回复', ts: 2 }],
      's:b': [{ role: 'user', text: '导入新会话', ts: 4 }],
    });
    assert.equal(merged.changed, true);
    assert.equal(merged.revision, 2);
    assert.deepEqual(merged.history['s:a'].map((m) => m.text), ['旧消息', '导入回复', '旧回复']);
    assert.deepEqual(merged.history['s:b'].map((m) => m.text), ['导入新会话']);
    assert.equal(store.snapshot().revision, 2);
  } finally {
    cleanup();
  }
});

test('聊天历史增量拒绝非法数据结构', () => {
  const { store, cleanup } = tempStore();
  try {
    assert.throws(() => store.apply(null), /格式无效/);
    assert.throws(() => store.apply({ upsert: [] }), /upsert 格式无效/);
    assert.throws(() => store.apply({ remove: 's:a' }), /remove 格式无效/);
  } finally {
    cleanup();
  }
});

test('聊天历史可按有效会话集合清理失效账号、Agent 与群聊记录', () => {
  const { store, cleanup } = tempStore();
  try {
    store.apply({
      upsert: {
        's:a': [{ role: 'user', text: '甲', ts: 1 }],
        's:agent': [{ role: 'user', text: 'Agent', ts: 2 }],
        'g:g': [{ role: 'user', text: '群', ts: 3 }],
      },
    });
    const result = store.prune(new Set(['s:a', 'g:g']));
    assert.equal(result.changed, true);
    assert.equal(result.revision, 2);
    assert.deepEqual(Object.keys(store.load()).sort(), ['g:g', 's:a']);
    assert.equal(store.prune(['s:a', 'g:g']).changed, false);
  } finally {
    cleanup();
  }
});
