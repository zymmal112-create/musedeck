'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { snapshotHistory, diffHistory, mergeMessages } = require('../src/renderer/chat-history-sync');

test('渲染层历史快照合并当前会话、排除空会话并限制 300 条', () => {
  const messages = Array.from({ length: 305 }, (_value, index) => ({
    role: 'user',
    text: `m${index}`,
    ts: index,
  }));
  const history = {
    's:old': [{ role: 'user', text: '旧', ts: 1 }],
    's:empty': [],
    's:current': [{ role: 'user', text: '旧当前', ts: 1 }],
  };
  const snapshot = snapshotHistory(history, 's:current', messages);
  assert.deepEqual(Object.keys(snapshot).sort(), ['s:current', 's:old']);
  assert.equal(snapshot['s:current'].length, 300);
  assert.equal(snapshot['s:current'][0].text, 'm5');
  assert.equal(snapshot['s:current'][299].text, 'm304');
  assert.equal(history['s:current'].length, 1, '不应修改原会话数组');
  assert.notEqual(snapshot['s:old'][0], history['s:old'][0], '快照应复制消息对象');
});

test('聊天历史增量只发送被改动或删除的会话', () => {
  const previous = {
    's:a': [{ role: 'user', text: '旧', ts: 1 }],
    's:b': [{ role: 'user', text: '不变', ts: 2 }],
  };
  const next = {
    's:a': [{ role: 'user', text: '新', ts: 3 }],
    's:b': previous['s:b'],
    's:c': [{ role: 'user', text: '新增', ts: 4 }],
  };
  const diff = diffHistory(previous, next);
  assert.deepEqual(Object.keys(diff.upsert).sort(), ['s:a', 's:c']);
  assert.deepEqual(diff.remove, []);

  const removed = diffHistory(previous, { 's:a': previous['s:a'] });
  assert.deepEqual(removed.upsert, {});
  assert.deepEqual(removed.remove, ['s:b']);

  assert.deepEqual(diffHistory(previous, previous), { upsert: {}, remove: [] });
});

test('备份导入合并按时间排序且不修改入参', () => {
  const current = [
    { role: 'user', text: '一', ts: 1 },
    { role: 'member', text: '三', ts: 3 },
  ];
  const incoming = [
    { role: 'member', text: '二', ts: 2 },
    { role: 'user', text: '四', ts: 4 },
  ];
  const merged = mergeMessages(current, incoming);
  assert.deepEqual(merged.map((message) => message.text), ['一', '二', '三', '四']);
  assert.equal(current.length, 2);
  assert.equal(incoming.length, 2);
});
