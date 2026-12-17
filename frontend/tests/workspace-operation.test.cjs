const {test} = require('node:test')
const assert = require('node:assert/strict')
require('./component-loader.cjs')
const {WorkspaceOperation, sameApprovalScope} = require('../lib/workspace-operation.ts')

test('recovery keeps the same operation identity and only its owner may retry', () => {
  const operation = new WorkspaceOperation()
  const upload = async () => {}
  const other = async () => {}
  assert.ok(operation.begin(upload, 'assistant-upload', 'File', 'a'))
  assert.equal(operation.begin(upload, 'assistant-upload', 'File', 'a'), false)
  operation.acknowledge()
  assert.ok(operation.running)
  operation.settle(upload, true)
  assert.ok(operation.matches('a', 'assistant-upload'))
  assert.ok(!operation.matches('a', 'assistant'))
  assert.ok(!operation.matches('b', 'assistant-upload'))
  assert.ok(!operation.begin(other, 'workspace', 'Other'))
  assert.ok(operation.begin(upload, 'assistant-upload', 'File'))
  assert.equal(operation.recovery.id, 'a')
  operation.settle(other, false)
  assert.equal(operation.pending, upload)
  operation.settle(upload, false)
  assert.equal(operation.pending, null)
  assert.equal(operation.recovery, null)
})

test('approval is bound to session, route, context and consent revision', () => {
  const offered = {session_id:'a', route:'demo', context_revision:'1', consent_revision:3}
  assert.ok(sameApprovalScope(offered, {...offered}))
  assert.ok(!sameApprovalScope(offered, null))
  for (const key of Object.keys(offered)) assert.ok(!sameApprovalScope(offered, {...offered,[key]:'changed'}))
})
