const assert = require('node:assert/strict')
const {test} = require('node:test')
const {render} = require('./component-loader.cjs')
const schemas = require('../lib/response-schemas/application.ts')
const {InspectionSummary} = require('../components/inspection-summary.tsx')
const F = require('./navigation-catalogue-fixture.cjs')

const assessment = {
  fees: [], potential_funding: [], fee_status: 'unknown', funding_status: 'unknown',
  applicant_eligibility: 'unknown', unknowns: ['Total costs unknown.'], next_actions: ['Verify source terms.'],
  limit: 'Partial review does not establish eligibility.',
  sources: [{evidence_id: 'evidence', url: 'https://example.invalid/criteria', excerpt: 'IELTS 7 required.', checked_at: '2026-12-16T00:00:00Z', mode: 'live'}],
  eligibility_checks: [{requirement_id: 'rule', criterion: 'IELTS 7 required.', applicable_scope: 'September 2027', evidence_ids: ['evidence'], evidence_state: 'supported', status: 'unknown', reason: 'Supply a score.', comparison: {kind: 'numeric', field: 'ielts_overall', minimum: '7', maximum: null}}],
}
const provenance = {mode: 'live', coverage: {scope: 'source_review', fees: 'unknown', funding: 'unknown', applicant_eligibility: 'criteria_review_only', empty_fields_are_absence_evidence: false}, assessment}

test('preparation and research schemas preserve typed source assessments', () => {
  const prepared = schemas.PreparationSchema.parse({ok: true, data: {provenance}})
  assert.equal(prepared.data.provenance.assessment.eligibility_checks[0].comparison.minimum, '7')
  const job = schemas.ResearchJobSchema.parse({...F.previewJob, preview: {...F.previewJob.preview, provenance}})
  assert.equal(job.preview.provenance.assessment.applicant_eligibility, 'unknown')
  const legacy = schemas.PreparationSchema.parse({ok: true, data: {draft: F.firstApplication.application.draft}})
  assert.equal(legacy.data.provenance, undefined)
  assert.throws(() => schemas.PreparationProvenanceSchema.parse({...provenance, assessment: {...assessment, applicant_eligibility: 'guaranteed'}}))
})

test('preview renders explicit unknowns, source links and the Wren comparison route', () => {
  const html = render(InspectionSummary, {provenance, openAssistant: () => {}})
  assert.match(html, /https:\/\/example.invalid\/criteria/)
  assert.match(html, /IELTS 7 required/)
  assert.match(html, /Wren|小渡/)
  assert.match(html, /unknown|未知/)
  assert.match(html, /<button/)
  assert.equal(render(InspectionSummary, {}), '')
})
