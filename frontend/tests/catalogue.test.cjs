const test = require('node:test')
const assert = require('node:assert/strict')
const {benefitTerms, feeTerms, filterOpportunities, filters, normalizeOpportunity, savedOpportunity} = require('../lib/catalogue.ts')

const university = {university_id: 'university', name: 'Tideline College', name_zh: '海汐大学', aliases: ['旧港学院']}
const programme = {
  opportunity_id: 'programme',
  university_id: university.university_id,
  name: 'MSc Data Science',
  target: {institution: university.name, country: 'United Kingdom', qualification: 'master', intake: 'September 2027'},
  catalogue: {subject: 'Data Science', funding_ids: ['discount', 'full'], programme_ids: [], funding_state: 'unknown'},
}
const discount = {
  ...programme,
  opportunity_id: 'discount',
  name: 'Tuition Discount',
  catalogue: {programme_ids: ['programme'], funding_ids: [], subject: 'Multiple', provider_category: 'university', benefit_type: 'tuition_discount', funding_state: 'partial_tuition'},
}
const full = {
  ...discount,
  opportunity_id: 'full',
  name: 'Research Award',
  catalogue: {...discount.catalogue, provider_category: 'government', benefit_type: 'full', funding_state: 'tuition_and_living'},
}
const catalogue = [programme, discount, full]

test('catalogue search matches the displayed Chinese name and sourced aliases', () => {
  for (const query of ['海汐大学', '旧港学院', ' ＴＩＤＥＬＩＮＥ ＣＯＬＬＥＧＥ ', '英国']) {
    assert.deepEqual(filterOpportunities(catalogue, catalogue, [university], {...filters, query}), catalogue)
  }
  assert.deepEqual(filterOpportunities(catalogue, catalogue, [university], {...filters, query: 'MSc Data Science'}), [programme])
})

test('linked programme and award filters do not mix terms across different awards', () => {
  assert.deepEqual(filterOpportunities(catalogue, catalogue, [university], {...filters, benefit: 'full', provider: 'university'}), [])
  assert.deepEqual(filterOpportunities(catalogue, catalogue, [university], {...filters, subject: 'Data Science', provider: 'university', benefit: 'tuition_discount'}), [programme, discount])
})

test('original currencies, periods and unknown amounts survive comparison formatting', () => {
  assert.equal(feeTerms({money: {currency: 'GBP', amount: '12345.00'}, period: 'academic_year', academic_year: '2027/2028'}), 'GBP 12345.00 · 每学年 · 2027/2028')
  assert.equal(feeTerms({money: {currency: 'EUR', amount: null}, period: 'semester'}), 'EUR · 金额待核实 · 每学期')
  assert.equal(feeTerms({money: {currency: 'GBP', amount: null}, period: 'once', evidence_state: 'unavailable', academic_year: '2027/2028'}), 'GBP · 金额待核实 · 2027/2028')
  assert.equal(feeTerms({money: {currency: 'GBP', amount: '0'}, period: 'once', evidence_state: 'supported'}), 'GBP 0 · 一次性')
  assert.equal(benefitTerms({tuition_percent: '20', period: 'programme'}), '学费 20% · 整个项目')
  assert.equal(benefitTerms({money: {currency: 'CAD', amount: '1000'}, period: 'once'}), 'CAD 1000 · 一次性')
  assert.equal(benefitTerms({}), '金额或比例待核实 · 期限待核实')
})

test('legacy bookmark retains its snapshot and source terms when the catalogue item is unavailable', () => {
  const snapshot = normalizeOpportunity({...programme, catalogue: null, evidence: [], fees: []})
  assert.strictEqual(savedOpportunity({snapshot, current: null}), snapshot)
  assert.equal(snapshot.catalogue.funding_state, 'unknown')
  assert.deepEqual(snapshot.catalogue.funding_ids, [])
})
