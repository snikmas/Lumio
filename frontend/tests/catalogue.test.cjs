const test = require('node:test')
const assert = require('node:assert/strict')
const {
  benefitTerms, feeTerms, filterOpportunities, filters, normalizeOpportunity,
  savedOpportunity, subjectLabel, universityMatchesQuery,
} = require('../lib/catalogue.ts')

// These assertions exercise the retained Simplified Chinese copy explicitly.
global.document = {documentElement: {lang: 'zh-CN'}}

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

test('China destination aliases stay distinct from Hong Kong', () => {
  const china = {...programme, target: {...programme.target, country: 'China'}}
  const hongKong = {...programme, target: {...programme.target, country: 'Hong Kong'}}
  for (const country of ['CN', 'China', '中国', 'Mainland China']) {
    assert.deepEqual(filterOpportunities([china, hongKong], [china, hongKong], [], {...filters, country}), [china])
  }
})

test('unknown award duration does not become whole-programme funding', () => {
  assert.equal(benefitTerms({description: 'Unknown duration', period: null}), '金额或比例待核实 · 期限待核实')
  assert.match(benefitTerms({description: 'One year', period: 'academic_year'}), /每学年/)
})

test('catalogue search matches the displayed Chinese name and sourced aliases', () => {
  for (const query of ['海汐大学', '旧港学院', ' ＴＩＤＥＬＩＮＥ ＣＯＬＬＥＧＥ ', '英国']) {
    assert.deepEqual(filterOpportunities(catalogue, catalogue, [university], {...filters, query}), catalogue)
  }
  for (const query of ['海汐大学', '旧港学院', ' ＴＩＤＥＬＩＮＥ ＣＯＬＬＥＧＥ ']) {
    assert.equal(universityMatchesQuery(university, query), true)
  }
  assert.deepEqual(filterOpportunities(catalogue, catalogue, [university], {...filters, query: 'MSc Data Science'}), [programme])
})

test('structured picker values match existing labels without establishing unknown intake', () => {
  const undated = {...programme, opportunity_id: 'undated', target: {...programme.target, intake: null}}
  const both = [programme, undated]
  const found = update => filterOpportunities(both, both, [university], {...filters, ...update})
  for (const country of ['GB', '英国', 'United Kingdom']) assert.deepEqual(found({country}), both)
  for (const intake of ['2027', 'September 2027', '2027年9月']) {
    assert.deepEqual(found({country: 'GB', subject: 'data-science', intake}), [programme])
  }
  assert.deepEqual(found({intake: 'October 2027'}), [])
  assert.deepEqual(found({intake: '待核实'}), [])
  assert.equal(subjectLabel('Computer Science'), '计算机科学')
  assert.equal(subjectLabel('Nursing'), '护理')
})

test('specific intake labels preserve edition identity', () => {
  const edition = {...discount, target: {...discount.target, intake: 'September 2027 (edition 4)'}}
  const both = [programme, edition]
  const found = intake => filterOpportunities(both, both, [university], {...filters, intake})
  assert.deepEqual(found('2027'), both)
  assert.deepEqual(found('September 2027'), both)
  assert.deepEqual(found('September 2027 (edition 4)'), [edition])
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

test('keyword search combines country, subject aliases and university names across fields', () => {
  for (const query of ['英国 数据科学', 'UK data science', '英国 CS', '海汐大学 英国 data-science']) {
    const item = query.includes('CS') ? {...programme, catalogue: {...programme.catalogue, subject: 'Computer Science'}} : programme
    assert.deepEqual(filterOpportunities([item], [item], [university], {...filters, query}), [item], query)
  }
  assert.deepEqual(filterOpportunities([programme], [programme], [university], {...filters, query: '英国 护理'}), [])
  const finance = {...programme, name: 'Financial Studies', catalogue: {...programme.catalogue, subject: 'Economics and Finance'}}
  assert.deepEqual(filterOpportunities([finance], [finance], [university], {...filters, query: 'AI'}), [])
})

test('shortlist date ordering uses sourced calendar dates and puts unknown dates last', () => {
  const {nextCatalogueDeadline, sortByCatalogueDeadline} = require('../lib/catalogue.ts')
  const evidence = [{evidence_id: 'date-source', mode: 'live'}]
  const deadline = (date, evidence_ids = ['date-source']) => ({label: 'Application', date, evidence_ids})
  const dated = (name, deadlines) => ({...programme, name, evidence, catalogue: {...programme.catalogue, deadlines}})
  const earliest = dated('Earliest', [deadline('2027-01-01'), deadline('2026-10-01'), deadline('2027-09-01')])
  const next = dated('Next', [deadline('2027-02-01')])
  const invalid = dated('Unknown', [deadline('2027-02-30'), deadline('2026-12-01', []), deadline(null)])
  assert.equal(nextCatalogueDeadline(earliest, '2026-11-19').date, '2027-01-01')
  assert.equal(nextCatalogueDeadline(earliest, '2028-01-01').date, '2027-09-01')
  assert.equal(nextCatalogueDeadline(invalid, '2026-11-19'), null)
  assert.deepEqual(sortByCatalogueDeadline([invalid, next, earliest], '2026-11-19'), [earliest, next, invalid])
})
