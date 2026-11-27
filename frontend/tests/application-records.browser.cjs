const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {
  award: savedAward, chatId, firstApplication, previewJob, workspaceFixture,
  assertResearchSave, researchChatProjection, researchJobList, journeyRecord,
} = require('./navigation-catalogue-fixture.cjs')

// Run against an isolated frontend. All API data and mutations are intercepted.
const origin = process.env.JINGDONG_APPLICATION_RECORDS_QA_URL
const options = {skip: !origin, timeout: 45_000}
const awardName = 'Synthetic Doctoral Stipend'
const scholarshipLabel = `Tideline Institute · Synthetic PhD Mathematics · 2027 年 9 月 · 奖学金申请：${awardName}`
const scope = 'Mathematics PhD, September 2027'
const feeURL = 'https://example.invalid/math-fees'
const fundingURL = 'https://example.invalid/math-funding'
const award = {
  scholarship_id: 'stipend', name: awardName, applicable_scope: scope, evidence_ids: ['funding'],
  evidence_state: 'supported', consideration_state: 'needs_review', application_url: null,
  benefits: [{description: 'Annual stipend', money: {currency: 'USD', amount: null}, tuition_percent: null, period: 'academic_year'}],
  conditions: ['Subject to satisfactory academic progression'],
  application_method: 'Review the individual offer letter for the funded years.',
  note: 'Amount to be confirmed in the offer.',
}
const draft = {
  ...firstApplication.application.draft,
  target: {...firstApplication.application.draft.target, programme: 'Synthetic PhD Mathematics', qualification: 'phd'},
  application_kind: 'admission', scholarship_target_id: null, scholarships: [award],
  requirements: [
    {requirement_id: 'transcript', text: 'Supply an application transcript.', applicable_scope: 'Prospective applicants',
      evidence_state: 'supported', evidence_ids: ['admissions-source']},
    {requirement_id: 'exam', text: 'Pass the doctoral general examination.', applicable_scope: 'Enrolled students',
      evidence_state: 'uncertain', evidence_ids: ['admissions-source']},
  ],
  fees: [{fee_id: 'fee', description: 'Application fee', money: {currency: 'USD', amount: '90'}, period: 'once',
    academic_year: null, student_category: 'International applicants', fee_category: null, note: 'Synthetic application fee.',
    applicable_scope: scope, evidence_state: 'supported', evidence_ids: ['fee-source']}],
  evidence: [
    {evidence_id: 'admissions-source', url: 'https://example.invalid/math', excerpt: 'Applicants provide a transcript. Enrolled students take the general examination.'},
    {evidence_id: 'fee-source', url: feeURL, excerpt: 'A USD 90 application fee applies.'},
    {evidence_id: 'funding', url: fundingURL, excerpt: 'A stipend may be included when progression conditions apply.'},
  ].map(source => ({...source, mode: 'fixture', applicable_scope: scope, checked_at: '2026-11-19T08:00:00Z'})),
}
const thirdId = '2a5be909-18bc-4773-8c62-000000000301'
const scholarshipId = '2a5be909-18bc-4773-8c62-000000000302'
const proposal = {
  document_id: '2a5be909-18bc-4773-8c62-000000000303', version: 1, filename: 'scan-001.pdf',
  display_name: 'Math research proposal.pdf', size: 120, kind: 'other', application_ids: [], metadata_version: 2,
}
const fundingOnly = {
  document_id: '2a5be909-18bc-4773-8c62-000000000304', version: 1, filename: 'funding-only.pdf',
  display_name: 'funding-only.pdf', size: 120, kind: 'transcript', application_ids: [], metadata_version: 1, mode: 'local',
}
const fundingName = 'Synthetic independent funding'
const requirement = {requirement_id: 'transcript-requirement', document_kind: 'transcript',
  text: 'Synthetic funding transcript requirement', evidence_ids: []}
const fundingPath = `/funding-preparations/${savedAward.opportunity_id}`

const button = (view, name) => view.getByRole('button', {name, exact: true})
const nav = (page, name) => button(page.getByRole('navigation', {name: '主导航'}), name)
const select = (view, name) => view.getByRole('combobox', {name, exact: true})

async function appFixture(run, {savedPair = false, fundingChecklist = false, reviewStatus = false} = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({viewport: {width: 1440, height: 900}, serviceWorkers: 'block'})
    await context.addInitScript(id => sessionStorage.setItem('jingdong-chat-id', id), chatId)
    const fixture = workspaceFixture({activeJob: previewJob})
    const documents = structuredClone([proposal, fundingOnly])
    const currentJob = {...previewJob, request: {source_url: draft.target.candidate_url, intake: draft.target.intake}, preview: {draft}}
    const records = new Map()
    const funding = {
      funding_preparation_id: 'funding-record', revision: 1, reviewed_requirement_ids: [], document_links: [],
      snapshot: {...savedAward, name: fundingName, catalogue: {...savedAward.catalogue, requirements: [requirement]}},
    }
    let assistantTarget = null
    let bindingRevision = 1
    function researchChat() {
      const chat = researchChatProjection([currentJob], currentJob.workflow_id, bindingRevision, assistantTarget)
      if (!assistantTarget || assistantTarget === currentJob.result_application_id) return chat
      // A saved record without a matching task leaves the existing workflow bound.
      const context = [assistantTarget, true, chat.active_workflow_id, chat.workflow_binding_revision,
        chat.workflow_summary.workflow_revision, null, 0]
      const context_revision = createHash('sha256').update(`[${context.map(value => JSON.stringify(value)).join(', ')}]`).digest('hex')
      return {...chat, workflow_selection_required: true, context_revision}
    }
    const writes = []
    function save(id, data, docs = []) {
      records.set(id, {application: {application_id: id, version: 1, draft: data},
        status: {...firstApplication.status, source_modes: ['fixture']}, documents: docs})
    }
    if (savedPair) {
      save(thirdId, draft)
      save(scholarshipId, {...draft, application_kind: 'scholarship', scholarship_target_id: award.scholarship_id})
    }
    if (reviewStatus) {
      const status = records.get(thirdId).status
      const issue = 'Requirement evidence is uncertain: IELTS overall 7.0'
      status.blockers = [issue]
      status.unknowns = [issue, 'Fees have not been assessed.']
      status.progress = 'Saved preparation; 1 of 2 supplied initial requirements have supported evidence. Applicant fulfilment and submission readiness are unassessed.'
      status.next_action = {description: 'Review the listed source gaps and missing evidence with the applicant.', reason: '', blocker: issue}
    }

    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin) return route.abort()
      if (!url.pathname.startsWith('/api/')) return route.continue()
      const path = url.pathname.slice('/api'.length)
      const method = request.method()
      const ok = data => route.fulfill({json: {ok: true, data}})
      if (method === 'GET') {
        if (path.startsWith('/deadline-notifications/applications/')) {
          const application = records.get(path.split('/').at(-1)).application
          return ok({application_id: application.application_id, version: application.version, target: application.draft.target,
            deadline: null, deadline_timezone: null, deadline_evidence_id: null, deadline_needs_review: false, evidence: application.draft.evidence})
        }
        if (path === '/documents') return ok(documents)
        if (path === '/library') return ok({entries: documents.map(document => ({...document, entry_type: 'original'})), total_count: documents.length})
        if (path === '/home/journey') return ok([...records.values()].map(journeyRecord))
        if (path === '/applications') return ok([...records.values()].map(detail => detail.application))
        if (path === '/plan') return ok([...records.values()].map(({application}) => ({
          application_id: application.application_id, version: application.version, target: draft.target,
          application_kind: application.draft.application_kind,
          scholarship_name: application.draft.scholarship_target_id ? awardName : null,
          deadline: null, deadline_needs_review: false, deadline_source_needs_review: false, deadline_source: null,
          next_action: draft.next_action, blocker_count: 0,
        })))
        if (path === '/funding-preparations') return ok(fundingChecklist ? [{
          opportunity_id: savedAward.opportunity_id, name: fundingName, catalogue_present: true,
        }] : [])
        if (fundingChecklist && path === fundingPath) return ok({
          record: funding, available: true, source_status: 'current', catalogue_present: true, handoff_url: null,
        })
        if (path === `/chats/${chatId}`) return ok({
          session_id: chatId, title: 'Synthetic review', route: 'fixture', status: 'idle', reservation: false,
          error_code: null, pending: [], cloud_consent: false, consent_revision: 0,
          messages: [], preparation: null, actions: [], ...researchChat(),
        })
        if (path === `/chats/${chatId}/research-jobs`) return ok(researchJobList([currentJob]))
        if (path === `/chats/${chatId}/research-jobs/${currentJob.job_id}`) return ok(currentJob)
        const record = records.get(path.split('/').at(-1))
        if (path.startsWith('/applications/') && record) return ok(record)
      } else {
        const input = request.postDataJSON()
        writes.push({path, input})
        if (fundingChecklist && path === `${fundingPath}/checklist/${requirement.requirement_id}/documents/${fundingOnly.document_id}`) {
          assert.equal(input.funding_preparation_id, funding.funding_preparation_id)
          assert.equal(input.expected_revision, funding.revision)
          assert.equal(input.expected_document_version, fundingOnly.version)
          funding.revision++
          funding.document_links = [{requirement_id: requirement.requirement_id,
            document_id: fundingOnly.document_id, document_version: input.expected_document_version}]
          return ok(funding)
        }
        if (path === `/applications/${scholarshipId}/documents`) {
          const record = records.get(scholarshipId)
          const stored = documents[0]
          assert.equal(input.document_id, stored.document_id)
          assert.equal(input.expected_document_version, stored.version)
          assert.equal(input.expected_application_version, record.application.version)
          stored.application_ids = [scholarshipId]
          record.documents = [stored]
          record.application.version++
          return ok({application_id: scholarshipId, application_version: record.application.version, document_id: stored.document_id})
        }
        if (path === `/chats/${chatId}/actions` && input.operation === 'select') {
          assert.equal(input.expected_context, researchChat().context_revision)
          assert.ok(records.has(input.application_id))
          assistantTarget = input.application_id
          return ok({session_id: chatId})
        }
        if (path === `/chats/${chatId}/research-jobs/${currentJob.job_id}/save`) {
          assertResearchSave(input, currentJob, researchChat())
          save(thirdId, draft, [fundingOnly])
          assistantTarget = thirdId
          bindingRevision++
          Object.assign(currentJob, {allowed_actions: ['show'], workflow_phase: 'completed',
            current_workflow_revision: currentJob.workflow_revision + 1, result_application_id: thirdId})
          return ok({...currentJob, application_id: thirdId})
        }
      }
      return fixture.handle(route)
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    await page.goto(origin, {waitUntil: 'domcontentloaded', timeout: 30_000})
    await page.getByText('离线样例', {exact: true}).waitFor()
    await run(page, writes)
    assert.deepEqual(fixture.unexpected, [])
  } finally {await browser.close()}
}

test('a named scholarship is the only attachment and assistant write target', options, async () => appFixture(async (page, writes) => {
  await nav(page, '文档').click()
  const row = page.locator('.document-row').filter({hasText: proposal.display_name})
  await row.locator('summary').click()
  await button(row, '关联到申请').click()
  const dialog = page.getByRole('dialog', {name: '关联到申请', exact: true})
  await select(dialog, '文档关联目标').selectOption({label: scholarshipLabel})
  await button(dialog, '确认关联').click()
  await dialog.waitFor({state: 'hidden'})
  await page.reload()
  await nav(page, '申请').click()
  await select(page, '选择申请').selectOption(thirdId)
  await page.getByText('尚未关联文档。', {exact: true}).waitFor()
  await select(page, '选择申请').selectOption(scholarshipId)
  const attached = page.getByRole('link', {name: /Math research proposal\.pdf/})
  assert.equal(await attached.getAttribute('href'), `/api/documents/${proposal.document_id}/download`)
  await attached.getByText(/scan-001\.pdf.*版本 1/).waitFor()
  await button(page, '查看全部申请计划').click()
  await page.locator('.plan-row[aria-label*="奖学金申请"]').getByText(awardName, {exact: false}).waitFor()
  await button(page, '问小渡').click()
  const assistant = page.locator('#agent-chat-panel')
  await button(assistant, '更换').click()
  await select(assistant, '选择工作目标').selectOption({label: scholarshipLabel})
  const selectedTarget = assistant.locator('.assistant-session').getByText(`已选申请 · ${scholarshipLabel}`, {exact: true})
  await selectedTarget.waitFor()
  await assistant.locator('.assistant-target').getByText('请明确选择准备任务', {exact: true}).waitFor()
  await page.reload()
  await button(page, '问小渡').click()
  await selectedTarget.waitFor()
  assert.equal(await page.evaluate(() => sessionStorage.getItem('jingdong-application-id')), scholarshipId)
  assert.deepEqual(writes.map(({path}) => path), [`/applications/${scholarshipId}/documents`, `/chats/${chatId}/actions`])
  assert.equal(writes[1].input.application_id, scholarshipId)
}, {savedPair: true}))

async function verifyDraft(view) {
  const supported = view.getByRole('region', {name: '有来源支持的要求', exact: true})
  const uncertain = view.getByRole('region', {name: '适用范围或证据待核对', exact: true})
  await supported.getByText('Supply an application transcript.', {exact: true}).waitFor()
  await uncertain.getByText('Pass the doctoral general examination.', {exact: true}).waitFor()
  await uncertain.getByText('适用范围：Enrolled students', {exact: true}).waitFor()
  assert.equal(await uncertain.getByText(/材料满足情况尚待确认/).count(), 0)
  await view.getByText(/Application fee · USD 90/).waitFor()
  const funding = view.getByRole('region', {name: '候选资助'})
  await funding.getByText(awardName, {exact: true}).waitFor()
  await funding.getByText(/金额待核实（USD）/).waitFor()
  await funding.getByText(award.conditions[0], {exact: true}).waitFor()
  await funding.getByText(award.application_method, {exact: false}).waitFor()
  await funding.getByText('个人资助以正式录取或资助通知为准。', {exact: true}).waitFor()
  await funding.locator('summary').filter({hasText: /样例来源/}).click()
  await funding.getByText('A stipend may be included when progression conditions apply.', {exact: true}).waitFor()
  assert.equal(await funding.getByRole('link', {name: '样例来源链接', exact: true}).getAttribute('href'), fundingURL)
  assert.equal(await funding.getByRole('link', {name: '官方来源', exact: true}).count(), 0)
}

test('a job preview and reopened application retain requirement scope, fees and funding terms', options, async () => appFixture(async (page, writes) => {
  await nav(page, '探索').click()
  await page.locator('summary').filter({hasText: '保留的项目研究'}).click()
  const preview = page.locator(`[data-job-id="${previewJob.job_id}"]`)
  await verifyDraft(preview)
  const confirmSave = button(preview, '确认保存申请')
  await confirmSave.and(preview.locator('button:enabled')).waitFor()
  assert.deepEqual(writes, [], 'Loading the matching preview must not submit the save')
  await confirmSave.click()
  await button(preview, '查看已保存的申请').click()
  await verifyDraft(page.locator('.application-layout'))
  await page.reload()
  await nav(page, '申请').click()
  await select(page, '选择申请').selectOption(thirdId)
  const unaliased = page.getByRole('link', {name: /funding-only\.pdf/})
  assert.equal(await unaliased.getAttribute('href'), `/api/documents/${fundingOnly.document_id}/download`)
  await unaliased.getByText('版本 1', {exact: true}).waitFor()
  await verifyDraft(page.locator('.application-layout'))
  assert.deepEqual(writes.map(({path}) => path), [`/chats/${chatId}/research-jobs/${previewJob.job_id}/save`])
}))

test('Documents scopes its association status when only a funding checklist knows the link', options, async () => appFixture(async (page, writes) => {
  async function openChecklist() {
    await nav(page, '申请').click()
    await button(page, '计划与下一步').click()
    await button(page, fundingName).click()
    return page.getByRole('region', {name: '资助申请准备', exact: true})
  }
  const checklist = await openChecklist()
  await select(checklist, '关联到材料要求').selectOption(requirement.requirement_id)
  await select(checklist, '本地文档原件').selectOption(`${fundingOnly.document_id}:${fundingOnly.version}`)
  await button(checklist, '保存本地关联').click()
  await checklist.getByText(/本地已关联.*funding-only\.pdf.*v1/).waitFor()
  await page.reload()
  const reopened = await openChecklist()
  await reopened.getByText(/本地已关联.*funding-only\.pdf.*v1/).waitFor()
  assert.equal(await reopened.getByRole('link', {name: '下载原件'}).getAttribute('href'),
    `/api/documents/${fundingOnly.document_id}/download`)
  await nav(page, '文档').click()
  const row = page.locator('.document-row').filter({hasText: fundingOnly.filename})
  await row.locator('summary').click()
  await button(row, '查看关联').click()
  const dialog = page.getByRole('dialog', {name: '查看关联', exact: true})
  await dialog.getByText(/尚未关联我的资料或已保存的项目申请/).waitFor()
  await dialog.getByText(/独立资助/).waitFor()
  assert.equal(await dialog.getByText('此文件尚无关联。', {exact: true}).count(), 0)
  assert.equal(writes.length, 1)
}, {fundingChecklist: true}))

test('application tasks open requirements, exact deadline and document destinations with consistent localized issues', options, async () => appFixture(async (page, writes) => {
  await nav(page, '申请').click()
  await select(page, '选择申请').selectOption(thirdId)
  const main = page.getByRole('main', {name: '申请', exact: true})
  await main.getByText('请逐项核对下方待处理事项，补充缺少的来源或材料。', {exact: true}).waitFor()
  assert.equal(await main.locator('.stat').filter({hasText: '待处理事项'}).locator('strong').innerText(), '2')
  await main.locator('summary').filter({hasText: '人工核对与待处理事项'}).click()
  const issues = main.locator('details').filter({hasText: '人工核对与待处理事项'}).locator('li')
  assert.deepEqual(await issues.allTextContents(), ['申请要求的来源待核对：IELTS overall 7.0', '申请费用尚未核实。'])
  await button(main, '核对要求与来源').click()
  assert.equal(await main.locator('[aria-label="申请要求与来源"]').evaluate(el => el === document.activeElement), true)
  const deadlineRead = page.waitForResponse(response => response.url().endsWith(`/deadline-notifications/applications/${thirdId}`))
  await button(main, '核对截止时间').click()
  await deadlineRead
  await main.getByRole('form', {name: '核对申请截止时间'}).waitFor()
  // Switching applications must not leave the first application's editor active.
  await select(page, '选择申请').selectOption(scholarshipId)
  await main.getByRole('heading', {name: /Synthetic PhD Mathematics/}).waitFor()
  assert.equal(await main.getByRole('form', {name: '核对申请截止时间'}).count(), 0)
  await button(main, '关联已有文档').click()
  await page.getByRole('main', {name: '文档', exact: true}).waitFor()
  await page.getByText(awardName, {exact: false}).first().waitFor()
  assert.equal(await page.evaluate(() => sessionStorage.getItem('jingdong-application-id')), scholarshipId)
  await nav(page, '申请').click()
  await button(page, '上传文档并关联').click()
  await page.locator('#document-upload input[type="file"]').waitFor()
  await page.getByRole('region', {name: '材料关联目标'}).getByText(awardName, {exact: false}).waitFor()
  assert.equal(await page.evaluate(() => sessionStorage.getItem('jingdong-application-id')), scholarshipId)
  assert.deepEqual(writes, [], 'Reading tasks and opening attachment tools must not mutate a record')
}, {savedPair: true, reviewStatus: true}))
