const assert = require('node:assert/strict')
const {test} = require('node:test')
const {briefForm, briefError, sameBrief, savedBrief, englishWordCount} = require('../lib/writing-brief.ts')
const saved = {opportunity_id: null, target_label: 'Synthetic award', kind: 'custom', prompt: '  Explain your work.\nKeep evidence.  ', word_limit: 650, source_url: 'https://example.edu/'}

test('brief editing preserves exact prompt and distinguishes unset limits from explicit values', () => {
  assert.deepEqual(savedBrief(briefForm(saved)), saved)
  assert.equal(sameBrief(briefForm(saved), saved), true)
  assert.equal(sameBrief({...briefForm(saved), prompt: 'Changed'}, saved), false)
  assert.equal(savedBrief({...briefForm(saved), word_limit: ''}).word_limit, null)
  assert.equal(briefError({...briefForm(saved), word_limit: ''}), null)
  for (const word_limit of ['0', '20001', '1.5', '-1', 'NaN']) assert.ok(briefError({...briefForm(saved), word_limit}))
})

test('legacy blank briefs are unchanged but cannot be saved as actual briefs', () => {
  assert.equal(sameBrief(briefForm(), null), true)
  assert.ok(briefError(briefForm()))
  assert.equal(sameBrief({...briefForm(), prompt: 'Unsaved'}, null), false)
})

test('English count handles apostrophes, compounds and Chinese separately', () => {
  assert.equal(englishWordCount("I’m a first-year student. 我的目标"), 4)
  assert.equal(englishWordCount(''), 0)
  assert.equal(englishWordCount('你好 hello world'), 2)
})

test('source URL validation rejects script and credential URLs', () => {
  for (const source_url of ['javascript:alert(1)', 'https://user:secret@example.edu', 'invalid', 'https://example.edu/\\bad']) assert.ok(briefError({...briefForm(saved), source_url}))
})
