const test = require('node:test')
const assert = require('node:assert/strict')
const {publicName, originalName, publicNameSearch} = require('../lib/public-names.ts')
const {filterOpportunities, filters, normalizeOpportunity, normalizeSaved, savedOpportunity} = require('../lib/catalogue.ts')

const item = {
  opportunity_id: 'synthetic-award', university_id: null, kind: 'scholarship',
  name: '架空テスト奨学金 ABC 2027', name_en: 'Synthetic Test Scholarship ABC 2027', name_zh: '合成测试奖学金 ABC 2027',
  target: {candidate_url: 'https://example.invalid/award', country: 'Japan', intake: null},
  fees: [{money: {amount: '1234', currency: 'JPY'}, period: 'once'}], evidence: [],
}

test('switching public display language retains exact original and identity', () => {
  const before = structuredClone(item)
  assert.equal(publicName(item, 'en'), 'Synthetic Test Scholarship ABC 2027')
  assert.equal(publicName(item, 'zh-CN'), '合成测试奖学金 ABC 2027')
  assert.equal(originalName(item), '架空テスト奨学金 ABC 2027')
  assert.deepEqual(item, before)
  const listing = {title: item.name, title_en: item.name_en, title_zh: item.name_zh}
  assert.equal(publicName(listing, 'en'), item.name_en)
  assert.equal(publicName(listing, 'zh-CN'), item.name_zh)
  assert.equal(publicNameSearch(listing), publicNameSearch(item))
})

test('legacy names and saved snapshots survive normalization without changing facts', () => {
  const legacy = {...item, name_en: null, name_zh: null}
  assert.equal(publicName(legacy, 'en'), item.name)
  assert.equal(publicName(legacy, 'zh-CN'), item.name)
  const saved = normalizeSaved({snapshot: item, current: null})
  assert.equal(savedOpportunity(saved).name_zh, item.name_zh)
  assert.deepEqual(saved.snapshot.target, item.target)
  assert.deepEqual(saved.snapshot.fees, item.fees)
  assert.equal(saved.snapshot.opportunity_id, item.opportunity_id)
})

test('saved/compare catalogue filters search every persisted name variant', () => {
  const entry = normalizeOpportunity(item)
  for (const query of [item.name, item.name_en, item.name_zh, 'Ｓｙｎｔｈｅｔｉｃ']) {
    assert.deepEqual(filterOpportunities([entry], [entry], [], {...filters, query}), [entry])
  }
  assert.deepEqual(filterOpportunities([entry], [entry], [], {...filters, query: 'unrelated'}), [])
})
