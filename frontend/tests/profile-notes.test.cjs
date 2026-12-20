const {test} = require('node:test')
const assert = require('node:assert/strict')
const {notesFacts} = require('../lib/profile-notes.ts')

test('graduation year and decimal grades stay separate from the degree subject', () => {
  for (const text of ['7.8/10', 'GPA 7.8/10']) {
    const facts = notesFacts('Spanish student finishing BEng in 2027', text)
    assert.equal(facts.degree, 'BEng')
    assert.equal(facts.field, null)
    assert.equal(facts.cgpa, '7.8/10')
  }
  for (const text of ['7,8/10', 'GPA 7,8/10']) {
    assert.equal(notesFacts('BEng in 2027', text).cgpa, '7,8/10')
  }
  const facts = notesFacts('BSc Mathematics, 2021–2025\nExchange semester in 2024.', 'Research assistant, 2025. GPA 3.7/4.0.')
  assert.equal(facts.field, 'Mathematics')
  assert.equal(facts.span, '2021–2025')
  assert.equal(facts.cgpa, '3.7/4.0')
  assert.equal(notesFacts('BEng\n上海大学', 'graduated in 2027').field, null)
})
