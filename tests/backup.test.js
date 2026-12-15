'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// Stub 'electron' before loading backup.js (see windows.test.js).
const fakeElectron = {
  app: { getPath: () => '' },
  BrowserWindow: class FakeBrowserWindow {},
  Menu: { buildFromTemplate: () => ({ popup() {} }) },
  nativeTheme: { shouldUseDarkColors: false },
  shell: { openExternal: async () => {} },
  WebContentsView: class FakeWebContentsView {},
  session: {
    fromPartition() {
      return {
        setProxy: async () => {},
        setUserAgent() {},
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
        on() {},
        cookies: { get: async () => [], set: async () => {}, flush() {} },
        clearStorageData: async () => {},
        clearCache: async () => {},
      };
    },
  },
};
const originalLoad = Module._load;
Module._load = function loadWithFakeElectron(request, parent, isMain) {
  if (request === 'electron') return fakeElectron;
  return originalLoad.call(this, request, parent, isMain);
};
let mergeBackupData;
let remapChatHistory;
let cookieForExport;
let cookieRestoreDetails;
try {
  ({ mergeBackupData, remapChatHistory, cookieForExport, cookieRestoreDetails } = require('../src/main/backup'));
} finally {
  Module._load = originalLoad;
}

test('备份合并重映射技能与群成员引用并处理 id 冲突', () => {
  const current = {
    skills: [{ id: 's1', name: '已有技能', description: '', group: '', content: 'x', source: '', createdAt: '', updatedAt: '' }],
    accounts: [],
    groups: [],
  };
  const imported = {
    accounts: [
      { id: 'newA', name: '甲', skillId: 's1' },
      { id: 'newB', name: '乙', skillId: 'missing' },
    ],
    skills: [
      { id: 's1', name: '导入技能', content: '做事的规则' },
      { id: 's2', name: '无内容技能', content: '   ' },
    ],
    groups: [
      { id: 'g1', name: '大群', memberIds: ['oldA', 'oldB'], createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'g2', name: '单人群', memberIds: ['oldA'] },
    ],
    idMap: { oldA: 'newA', oldB: 'newB' },
  };
  const merged = mergeBackupData(current, imported);
  assert.equal(merged.skillsToAppend.length, 1);
  assert.notEqual(merged.skillsToAppend[0].id, 's1');
  assert.equal(merged.accountsToAppend[0].skillId, merged.skillsToAppend[0].id);
  assert.equal(merged.accountsToAppend[1].skillId, '');
  assert.equal(merged.groupsToAppend.length, 1);
  assert.deepEqual(merged.groupsToAppend[0].memberIds, ['newA', 'newB']);
  assert.equal(merged.groupIdMap.g1, merged.groupsToAppend[0].id);
});

test('备份聊天记录会重映射会话键与消息里的成员引用', () => {
  const remapped = remapChatHistory({
    's:oldA': [
      { role: 'member', id: 'oldA', name: '甲', text: '回答' },
      { role: 'user', text: '提问' },
    ],
    's:oldAgent': [
      { role: 'member', id: 'oldAgent', name: 'Agent', text: 'Agent 回答' },
    ],
    'g:oldG': [
      { role: 'member', id: 'oldA', name: '甲', text: '甲发言' },
      { role: 'member', id: 'oldAgent', name: 'Agent', text: 'Agent 发言' },
    ],
    's:missing': [{ role: 'member', id: 'missing', text: '丢弃' }],
  }, {
    accountIdMap: { oldA: 'newA' },
    agentIdMap: { oldAgent: 'newAgent' },
    groupIdMap: { oldG: 'newG' },
  });

  assert.deepEqual(Object.keys(remapped).sort(), ['g:newG', 's:newA', 's:newAgent']);
  assert.equal(remapped['s:newA'][0].id, 'newA');
  assert.equal('id' in remapped['s:newA'][1], false);
  assert.equal(remapped['g:newG'][0].id, 'newA');
  assert.equal(remapped['g:newG'][1].id, 'newAgent');
  assert.equal(remapped['s:newAgent'][0].id, 'newAgent');
});

test('备份 Cookie 会保留 hostOnly 语义', () => {
  const hostOnly = {
    name: 'sid',
    value: 'secret',
    domain: 'muse.ai',
    hostOnly: true,
    path: '/',
    secure: true,
    httpOnly: true,
    session: false,
    expirationDate: 1234,
  };
  const exportedHostOnly = cookieForExport(hostOnly);
  assert.equal(exportedHostOnly.hostOnly, true);
  const hostDetails = cookieRestoreDetails(exportedHostOnly);
  assert.equal('domain' in hostDetails, false);
  assert.equal(hostDetails.url, 'https://muse.ai/');

  const domainCookie = cookieForExport({ ...hostOnly, domain: '.muse.ai', hostOnly: false });
  assert.equal(domainCookie.hostOnly, false);
  const domainDetails = cookieRestoreDetails(domainCookie);
  assert.equal(domainDetails.domain, '.muse.ai');
  assert.equal(domainDetails.url, 'https://muse.ai/');
});
