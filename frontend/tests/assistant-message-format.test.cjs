const assert = require('node:assert/strict')
const {test} = require('node:test')
const {formatAssistantReply} = require('../lib/assistant-message-format.ts')

const source = {url: 'https://source.example.invalid/retained', provenance: 'maintained'}

test('assistant replies preserve paragraph, list and emphasis structure', () => {
  const blocks = formatAssistantReply('First **important** paragraph.\nSecond line.\n\n- *One*\n- Two\n\n3. Third\n4. Fourth')
  assert.deepEqual(blocks.map(block => block.kind), ['paragraph', 'list', 'list'])
  assert.deepEqual(blocks[0].children[1], {kind: 'strong', children: [{kind: 'text', text: 'important'}]})
  assert.deepEqual(blocks[1].items[0], [{kind: 'emphasis', children: [{kind: 'text', text: 'One'}]}])
  assert.equal(blocks[2].ordered, true)
  assert.equal(blocks[2].start, 3)
})

test('only this reply’s structured non-fixture HTTP sources become links', () => {
  const text = '[retained](https://source.example.invalid/retained) [unsupported](https://unsupported.example.invalid/) [script](javascript:alert)'
  assert.equal(formatAssistantReply(text)[0].children.filter(part => part.kind === 'source').length, 0)
  const links = formatAssistantReply(text, [source])[0].children.filter(part => part.kind === 'source')
  assert.deepEqual(links, [{kind: 'source', text: 'retained', href: source.url}])
  for (const citation of [{...source, provenance: 'fixture'}, {url: 'javascript:alert', provenance: 'live'}]) {
    assert.equal(formatAssistantReply(text, [citation])[0].children.filter(part => part.kind === 'source').length, 0)
  }
})

test('raw HTML and unsupported syntax remain literal text', () => {
  const text = '<img src=x onerror="alert(1)">\nhttps://unsupported.example.invalid/\n# Heading'
  assert.deepEqual(formatAssistantReply(text), [{kind: 'paragraph', children: [{kind: 'text', text}]}])
})

test('underscores within identifiers preserve a retained preference summary verbatim', () => {
  const text = 'Proposed preference change: {"degree_goal": "phd", "study_preferences": "Synthetic retained preference"}'
  assert.deepEqual(formatAssistantReply(text), [{kind: 'paragraph', children: [{kind: 'text', text}]}])
  assert.deepEqual(formatAssistantReply('_emphasized_')[0].children, [{kind: 'emphasis', children: [{kind: 'text', text: 'emphasized'}]}])
})
