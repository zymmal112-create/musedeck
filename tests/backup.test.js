'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeBackupData } = require('../src/main/backup');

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
