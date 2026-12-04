const assert = require('node:assert/strict')
const {test} = require('node:test')
const {workspaceSection, workspaceFamily, applicationProgress} = require('../lib/workspace-shell.ts')

test('existing deep links retain the correct primary section', () => {
  assert.equal(workspaceSection('收藏'), '探索')
  assert.equal(workspaceSection('文档'), '申请')
  assert.equal(workspaceSection('审阅'), '申请')
  for (const page of ['首页', '探索', '申请', '写作', '指南', '我的资料', '设置']) {
    assert.equal(workspaceSection(page), page)
  }
})

test('account progress counts real recorded requirements across applications', () => {
  assert.deepEqual(applicationProgress([]), {complete: 0, total: 0})
  assert.deepEqual(applicationProgress([{requirements: []}]), {complete: 0, total: 0})
  assert.deepEqual(applicationProgress([
    {requirements: [{complete: true}, {complete: false}]},
    {requirements: [{complete: true}]},
  ]), {complete: 2, total: 3})
})


test('removed settings families resolve to general Settings while supported local views survive', () => {
  for (const value of ['agent', 'notifications', 'matches', 'experience', undefined]) {
    assert.equal(workspaceFamily('settings', value), '')
  }
  assert.equal(workspaceFamily('settings', 'help'), 'help')
  assert.equal(workspaceFamily('explore', 'matches'), 'matches')
  assert.equal(workspaceFamily('explore', 'tracker'), 'tracker')
  assert.equal(workspaceFamily('profile', 'experience'), 'experience')
  assert.equal(workspaceFamily('profile', 'help'), '')
})
