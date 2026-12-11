const assert = require('node:assert/strict')
const {test} = require('node:test')
require('./component-loader.cjs')
const schemas = require('../lib/response-schemas.ts')
const F = require('./navigation-catalogue-fixture.cjs')
const content = require('./catalogue-content-fixture.cjs')
const ok = data => Response.json({ok: true, data})
const denied = () => Response.json({ok: false, error: {code: 'session_expired', message: 'Reconnect.'}}, {status: 401})
const bootstrap = () => ok({csrf: 'synthetic', route: 'fixture', mode: 'fixture'})

function client(t, handler) {
  const previous = global.fetch
  const calls = []
  global.fetch = async (url, options) => {
    calls.push({url, options})
    return handler(url, options, calls)
  }
  t.after(() => {global.fetch = previous})
  for (const file of ['../lib/workspace-api.ts', '../lib/assistant-actions.ts']) delete require.cache[require.resolve(file)]
  return {...require('../lib/workspace-api.ts'), ...require('../lib/assistant-actions.ts'), calls}
}

function malformed(error) {
  assert.equal(error.code, 'malformed_response')
  assert.match(error.message, /invalid response/i)
  assert(!error.message.includes('PRIVATE_SENTINEL'))
  assert(!JSON.stringify(error).includes('PRIVATE_SENTINEL'))
  return true
}

test('supported catalogue, draft, research and content fixtures retain absent/null semantics', () => {
  const catalogue = schemas.CatalogueSchema.parse({entries: [F.degree, F.award], coverage: 'Synthetic', preparation_by_id: {}, next_offset: null})
  assert.equal(catalogue.entries[0].scholarship, null)
  assert.equal(catalogue.entries[1].scholarship.benefits[0].tuition_percent, '20')
  const detail = schemas.DetailSchema.parse(F.firstApplication)
  assert(!Object.hasOwn(detail.application.draft, 'fees'))
  assert(!Object.hasOwn(detail.application.draft, 'application_kind'))
  assert.equal(detail.application.draft.target.qualification, 'master')
  assert.equal(schemas.ResearchJobSchema.parse(F.previewJob).preview.draft.target.intake, F.previewJob.request.intake)
  assert.equal(schemas.UniversityContentDetailSchema.parse({university_id: 'synthetic', enrichment: content.enrichment}).enrichment.photos.length, 3)
  assert.deepEqual(schemas.ScholarshipDetailSchema.parse(content.detail).reviewed_facts, content.detail.reviewed_facts)
  assert.equal(schemas.PreparationSchema.parse({ok: true, kind: 'preview', error: null, data: {draft: F.firstApplication.application.draft}}).error, null)
  assert.equal(schemas.PreparationSchema.parse({ok: false, kind: 'failure', error: {code: 'failed', message: 'Synthetic'}, data: null}).data, null)
})

test('valid domain responses tolerate future keys and preserve known nested fields', async t => {
  const payload = {...F.degree, future: {private: 'PRIVATE_SENTINEL'}, catalogue: {...F.degree.catalogue, funding_evidence_ids: ['funding'], application_evidence_ids: ['application']}}
  const c = client(t, url => url === '/api/bootstrap' ? bootstrap() : ok(payload))
  const result = await c.api('/catalogue/example', schemas.OpportunitySchema)
  assert.equal(result.target.programme, payload.target.programme)
  assert.deepEqual(result.catalogue.funding_evidence_ids, ['funding'])
  assert.equal(result.future, undefined)
})

const chat = {
  session_id: F.chatId, title: 'Synthetic', route: 'fixture', reservation: false, status: 'idle', error_code: null,
  pending: [], selected_application_id: null, workflow_selection_required: false, context_revision: 'context',
  cloud_consent: false, consent_revision: 0, workflow_summary: null, messages: [], workflows: [], preparation: null, actions: [],
}
const malformedDomains = [
  ['application documents', schemas.DetailSchema, {...F.firstApplication, documents: [{document_id: 'doc', filename: 'PRIVATE_SENTINEL', kind: 'statement', size: '40', version: 1}]}],
  ['catalogue nested cost', schemas.OpportunitySchema, {...F.degree, fees: [{...F.degree.fees[0], money: {amount: 'PRIVATE_SENTINEL', currency: 5}}]}],
  ['chat messages', schemas.ChatSchema, {...chat, messages: [{id: 'message', role: 'assistant', text: {private: 'PRIVATE_SENTINEL'}}]}],
  ['AI choices', schemas.AISettingsSchema, {version: 1, route: 'fixture', scope: 'new_chats_only', choices: [{route: 'fixture', provider: 'fixture', provider_label: 'Synthetic', model: 'fixture', model_label: 'Synthetic', reasoning: 'none', selectable: 'PRIVATE_SENTINEL', availability: 'available', reason: ''}]}],
  ['research preview', schemas.ResearchJobSchema, {...F.previewJob, preview: {draft: {...F.previewJob.preview.draft, requirements: [{requirement_id: 'requirement', text: 'PRIVATE_SENTINEL', evidence_ids: 'bad', evidence_state: 'unknown'}]}}}],
  ['profile budget', schemas.ProfileDataSchema, {version: 0, documents: [], fields: {education: '', background: '', degree_goal: null, subject_goal: '', destinations: [], intake_goal: '', study_preferences: '', budget: {amount: 100, currency: 'PRIVATE_SENTINEL', period: 'year'}}}],
  ['writing rich text', schemas.WritingDraftSchema, {draft_id: 'draft', title: 'PRIVATE_SENTINEL', version: 1, text: 'Draft', rich_text: {schema_version: 1, blocks: [{type: 'paragraph', runs: [{text: 4}]}]}, versions: [], proposal: null}],
  ['portal package document', schemas.PortalPackageSchema, {package_id: 'package', application_id: 'application', application_version: 1, preparation_revision: 1, actor: 'applicant', scope: {}, instruction_language: 'English', facts: [], documents: [{document_id: 'doc', version: '1', sha256: 'synthetic', filename: 'PRIVATE_SENTINEL', slot: 'passport'}], warnings: [], destination: 'https://example.invalid', expires_at: '2026-12-12', digest: 'synthetic', human_steps: [], sources: []}],
  ['Gmail draft attachments', schemas.GmailDraftSchema, {draft_id: 'draft', revision: 1, digest: 'synthetic', application_id: 'app', application_label: 'Synthetic', application_version: 1, account: null, recipient: 'synthetic@example.invalid', subject: 'PRIVATE_SENTINEL', body: 'Synthetic', question: 'Synthetic', attachments: [{document_id: 'doc', version: 1, filename: 'Synthetic', sha256: 'synthetic', size: '40'}], approved_until: null}],
  ['preparation success without data', schemas.PreparationSchema, {ok: true, data: null}],
  ['preparation failure without error', schemas.PreparationSchema, {ok: false, data: {question: 'PRIVATE_SENTINEL'}}],
]
for (const [name, schema, payload] of malformedDomains) test(`rejects malformed ${name} before callers consume it`, async t => {
  const c = client(t, url => url === '/api/bootstrap' ? bootstrap() : ok(payload))
  await assert.rejects(c.api('/synthetic', schema), malformed)
})

for (const payload of [null, [], {ok: 'true', data: {session_id: 'PRIVATE_SENTINEL'}}, {ok: true}, {ok: false, error: {code: 1, message: 'PRIVATE_SENTINEL'}}, {ok: false, error: null}]) {
  test(`rejects malformed envelope ${JSON.stringify(payload)}`, async t => {
    const c = client(t, url => url === '/api/bootstrap' ? bootstrap() : Response.json(payload))
    await assert.rejects(c.api('/synthetic', schemas.SessionReceiptSchema), malformed)
  })
}

test('valid error envelopes retain the domain code/message and never return success data', async t => {
  const c = client(t, url => url === '/api/bootstrap' ? bootstrap() : Response.json({ok: false, error: {code: 'application_conflict', message: 'Reload the application.'}}, {status: 409}))
  await assert.rejects(c.api('/synthetic', schemas.SessionReceiptSchema), error => error.code === 'application_conflict' && error.message === 'Reload the application.')
})

test('a non-success HTTP status cannot pass a success envelope through', async t => {
  const c = client(t, url => url === '/api/bootstrap' ? bootstrap() : Response.json({ok: true, data: {session_id: 'PRIVATE_SENTINEL'}}, {status: 500}))
  await assert.rejects(c.api('/synthetic', schemas.SessionReceiptSchema), malformed)
})

for (const data of [{csrf: 1, route: 'fixture', mode: 'fixture'}, {csrf: 'synthetic', mode: 9}, {csrf: 'synthetic', mode: 'fixture', academic_names: {name: 3}}]) test('bootstrap validates its complete known projection before dispatch', async t => {
  const c = client(t, () => ok(data))
  await assert.rejects(c.api('/never-dispatched', schemas.SessionReceiptSchema), malformed)
  assert.deepEqual(c.calls.map(call => call.url), ['/api/bootstrap'])
})

test('supported bootstrap omission remains absent and failed bootstrap can be retried', async t => {
  let attempts = 0
  const c = client(t, () => ++attempts === 1 ? ok({csrf: null, mode: 'fixture'}) : ok({csrf: 'synthetic', mode: 'fixture'}))
  await assert.rejects(c.bootstrap(), malformed)
  const link = await c.bootstrap()
  assert(!Object.hasOwn(link, 'route'))
  assert.equal(link.mode, 'fixture')
})

test('GET reconnects once, then validates the retried payload', async t => {
  let reads = 0
  const c = client(t, url => url === '/api/bootstrap' ? bootstrap() : ++reads === 1 ? denied() : ok({session_id: 'reconnected'}))
  assert.deepEqual(await c.api('/read', schemas.SessionReceiptSchema, {method: 'get'}), {session_id: 'reconnected'})
  assert.deepEqual(c.calls.map(call => call.url), ['/api/bootstrap', '/api/read', '/api/bootstrap', '/api/read'])
})

test('a second GET 401 terminates without a retry loop', async t => {
  const c = client(t, url => url === '/api/bootstrap' ? bootstrap() : denied())
  await assert.rejects(c.api('/read', schemas.SessionReceiptSchema), error => error.code === 'session_expired')
  assert.equal(c.calls.filter(call => call.url === '/api/read').length, 2)
})

for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) test(`${method} 401 is never automatically replayed`, async t => {
  const c = client(t, url => url === '/api/bootstrap' ? bootstrap() : denied())
  await assert.rejects(c.api('/write', schemas.SessionReceiptSchema, c.json({action_id: 'retained'}, method)), error => error.code === 'session_expired')
  assert.deepEqual(c.calls.map(call => call.url), ['/api/bootstrap', '/api/write'])
  assert.equal(c.calls[1].options.headers.get('X-CSRF-Token'), 'synthetic')
})

test('invalid JSON reports a safe malformed-response error', async t => {
  const c = client(t, url => url === '/api/bootstrap' ? bootstrap() : new Response('{PRIVATE_SENTINEL'))
  await assert.rejects(c.api('/read', schemas.SessionReceiptSchema), malformed)
})

for (const interruptedBody of [false, true]) test(`mutation transport ${interruptedBody ? 'body interruption' : 'disconnect'} retains outcome_unknown`, async t => {
  const c = client(t, url => {
    if (url === '/api/bootstrap') return bootstrap()
    if (!interruptedBody) throw new TypeError('PRIVATE_SENTINEL')
    return new Response(new ReadableStream({start(controller) {controller.error(new TypeError('PRIVATE_SENTINEL'))}}))
  })
  await assert.rejects(c.api('/write', schemas.SessionReceiptSchema, c.json({action_id: 'retained'})), error => error.code === 'outcome_unknown' && !error.message.includes('PRIVATE_SENTINEL'))
  assert.equal(c.calls.filter(call => call.url === '/api/write').length, 1)
})

test('mutation recovery validates result.data with the original schema before caching it', async t => {
  let writes = 0, badReceipt = true
  const c = client(t, url => {
    if (url === '/api/bootstrap') return bootstrap()
    if (url === '/api/write') {writes++; throw new TypeError('Interrupted acknowledgement')}
    return ok({id: 'retained', state: 'done', result: {ok: true, data: badReceipt ? {session_id: 'PRIVATE_SENTINEL', route: 99} : {session_id: 'recovered', route: 'fixture'}}})
  })
  const attempt = c.assistantMutation('/write', schemas.ReservedChatSchema, '/receipt', 'retained', {})
  await assert.rejects(attempt.perform(() => {}), error => error.code === 'outcome_unknown')
  await assert.rejects(attempt.perform(() => {}), error => error.code === 'outcome_unknown' && !error.message.includes('PRIVATE_SENTINEL'))
  assert.equal(writes, 1)
  badReceipt = false
  assert.deepEqual(await attempt.perform(() => {}), {session_id: 'recovered', route: 'fixture'})
  const reads = c.calls.length
  assert.deepEqual(await attempt.perform(() => {}), {session_id: 'recovered', route: 'fixture'})
  assert.equal(c.calls.length, reads)
  assert.equal(writes, 1)
})

for (const invalidJson of [false, true]) test(`malformed mutation ${invalidJson ? 'JSON' : 'domain data'} keeps the same recoverable action`, async t => {
  let writes = 0
  const c = client(t, url => {
    if (url === '/api/bootstrap') return bootstrap()
    if (url === '/api/write') {
      writes++
      return invalidJson ? new Response('{PRIVATE_SENTINEL') : ok({session_id: 7})
    }
    return ok({id: 'retained', state: 'done', result: {ok: true, data: {session_id: 'recovered'}}})
  })
  const attempt = c.assistantMutation('/write', schemas.SessionReceiptSchema, '/receipt', 'retained', {})
  await assert.rejects(attempt.perform(() => {}), error => error.code === 'outcome_unknown' && /invalid response/i.test(error.message) && !error.message.includes('PRIVATE_SENTINEL'))
  assert.deepEqual(await attempt.perform(() => {}), {session_id: 'recovered'})
  assert.equal(writes, 1)
})

test('pending and failed receipts preserve recovery state and domain errors without writing', async t => {
  let failed = false
  const c = client(t, url => url === '/api/bootstrap' ? bootstrap() : ok({id: 'retained', state: failed ? 'done' : 'pending', result: failed ? {ok: false, error: {code: 'context_conflict', message: 'Reload.'}} : null}))
  const attempt = c.assistantMutation('/write', schemas.SessionReceiptSchema, '/receipt', 'retained', {}, {previouslyAttempted: true})
  await assert.rejects(attempt.perform(() => {}), error => error.code === 'outcome_unknown')
  failed = true
  await assert.rejects(attempt.perform(() => {}), error => error.code === 'context_conflict')
  assert(!c.calls.some(call => call.url === '/api/write'))
})

test('nullable Gmail metadata and omitted catalogue capability reasons remain supported', () => {
  const status = {state: 'disconnected', account: null, last_successful_check: null, revocation: null, local_removal: null, restore_notice: null}
  assert.deepEqual(schemas.GmailStatusSchema.parse(status), status)
  assert.equal(schemas.GmailThreadSchema.parse({thread_id: 'thread', account: 'synthetic@example.invalid', generation: 'synthetic', active: true, monitoring: 'monitoring', application_label: 'Synthetic', last_successful_check: null, error: null}).error, null)
  const capability = schemas.CapabilitySchema.parse({available: true, intake: 'September 2027'})
  assert(!Object.hasOwn(capability, 'reason'))
  assert.equal(schemas.GmailStatusSchema.safeParse({...status, restore_notice: 'false'}).success, false)
})


test('manual review contracts preserve supported incomplete identity and absent observed intake', () => {
  const fixtures = require('./fixtures/manual-review-responses.json')
  assert.equal(schemas.ManualReviewContextSchema.parse(fixtures.context).target.qualification, null)
  assert.equal(schemas.ManualReviewPreviewSchema.parse(fixtures.preview).findings[0].observed_intake, null)
  assert.equal(schemas.ManualReviewReceiptSchema.parse(fixtures.receipt).findings[0].observed_intake, null)
})
