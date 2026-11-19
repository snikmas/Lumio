const assert = require('node:assert/strict')
const {test} = require('node:test')
const fs = require('node:fs')
const ts = require('typescript')

function load(path) {
  const source = fs.readFileSync(require.resolve(path), 'utf8')
  const compiled = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText
  const target = {exports: {}}
  new Function('module', 'exports', compiled)(target, target.exports)
  return target.exports
}
const {formatAssistantReply} = load('../lib/assistant-message-format.ts')
const {assistantHistoryLabel, assistantHistoryPreview} = load('../lib/assistant-history.ts')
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

test('history uses stored activity time without reordering or exposing identifiers', () => {
  const chats = [
    {session_id: 'b', title: 'Same title', created_at: '2026-11-18T01:00:00Z', updated_at: '2026-11-19T09:35:00Z'},
    {session_id: 'a', title: 'Same title', created_at: '2026-11-17T01:00:00Z'},
  ]
  const before = JSON.stringify(chats)
  const label = assistantHistoryLabel(chats[0], chats, 'Latest human question\nwith a line break')
  assert.match(label, /^Same title（2） · 最近活动 /)
  assert.match(label, /2026\/11\/19/)
  assert.match(label, / · Latest human question with a line break$/)
  assert.equal(JSON.stringify(chats), before)
  assert.match(assistantHistoryLabel(chats[1], chats), /创建于 /)
  assert.equal(assistantHistoryLabel({session_id: 'x', title: 'Old record', updated_at: 'invalid'}, []), 'Old record')
})

test('history previews use human text and hide internal preference confirmation tokens', () => {
  assert.equal(assistantHistoryPreview([{role: 'tool', text: '{"raw":"tool record"}'}]), undefined)
  assert.equal(assistantHistoryPreview([{role: 'human', text: 'Human question'}, {role: 'tool', text: '{"raw":"tool record"}'}]), 'Human question')
  assert.equal(assistantHistoryPreview([{role: 'human', text: 'confirm preference abcdef01234567890123'}]), '确认保存偏好变更')
  assert.equal(assistantHistoryPreview([{role: 'human', text: 'cancel preference change'}]), '暂不保存偏好变更')
})
