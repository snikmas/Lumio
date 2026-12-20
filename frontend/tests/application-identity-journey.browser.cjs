const assert = require('node:assert/strict')
const {test} = require('node:test')
const F = require('./navigation-catalogue-fixture.cjs')
const {withReviewFixture, button, nav} = require('./review-preview.cjs')

const origin = process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL
const options = {skip: !origin, timeout: 45000}
const programme = 'Tideline Institute · MSc Tidal Engineering'
const waitingLabel = `${programme} · September 2027 · Admission application`
const admissionLabel = `${programme} · September 2028 · Admission application`
const awardLabel = `${programme} · September 2028 · Scholarship application: Harbour Tuition Discount`
const transcriptTask = 'Upload a certified transcript'
const numberTask = 'Check how to get an admission number'
const portal = 'https://navigation-fixture.example.invalid/award-portal'

function returningApplicant() {
  const records = structuredClone([F.firstApplication, F.secondApplication, F.previewApplication])
  const [waiting, admission, award] = records
  const waitingId = waiting.application.application_id
  const admissionId = admission.application.application_id
  const awardId = award.application.application_id
  const file = {
    entry_type: 'original', document_id: '2a5be909-18bc-4773-8c62-000000000801',
    filename: 'synthetic-transcript.pdf', display_name: 'Synthetic transcript', version: 1,
    metadata_version: 1, kind: 'transcript', size: 32, application_ids: [waitingId],
  }
  waiting.documents = [file]
  const awardDraft = award.application.draft
  awardDraft.scholarship_target_id = F.award.opportunity_id
  awardDraft.scholarships = [{
    scholarship_id: F.award.opportunity_id, name: F.award.name, applicable_scope: 'Engineering',
    evidence_ids: [awardDraft.evidence[0].evidence_id], evidence_state: 'supported',
    note: 'Synthetic award', application_url: portal, application_method: 'Separate application',
    benefits: [], conditions: [], consideration_state: 'unassessed',
  }]
  for (const record of records) {
    const draft = record.application.draft
    draft.target.programme = F.degree.name
    draft.application_kind = record === award ? 'scholarship' : 'admission'
    draft.next_action.description = record === waiting ? 'View receipt' : record === admission ? transcriptTask : numberTask
    if (record !== waiting) {
      draft.target.intake = 'September 2028'
      draft.requirements = [{
        requirement_id: record === admission ? '2a5be909-18bc-4773-8c62-000000000501' : '2a5be909-18bc-4773-8c62-000000000502',
        text: draft.next_action.description, evidence_ids: [draft.evidence[0].evidence_id], evidence_state: 'supported',
      }]
    }
    record.journey = {...F.journeyRecord(record), application_kind: draft.application_kind,
      scholarship_name: record === award ? F.award.name : null}
  }
  waiting.journey.stage = 'waiting'
  waiting.journey.submission = {state: 'institution_acknowledged', receipt: 'Synthetic receipt', recorded_at: F.checkedAt}
  const chat = {
    session_id: F.chatId, title: 'Earlier admission', route: 'fixture', status: 'idle', reservation: false,
    selected_application_id: waitingId, workflow_selection_required: false, context_revision: 'earlier-admission',
    cloud_consent: false, consent_revision: 0, workflow_summary: null, workflows: [], messages: [],
    preparation: null, actions: [], pending: [], error_code: null,
  }

  const library = Promise.withResolvers()
  async function intercept(route, url) {
    const request = route.request()
    const path = url.pathname.slice(4)
    const respond = async data => {
      await route.fulfill({json: {ok: true, data}})
      return true
    }
    if (request.method() === 'POST' && path === `/applications/${awardId}/documents`) {
      const payload = request.postDataJSON()
      assert.equal(payload.document_id, file.document_id)
      assert.equal(payload.expected_application_version, award.application.version)
      assert.equal(payload.expected_document_version, file.version)
      file.application_ids.push(awardId)
      award.documents.push(file)
      award.application.version++
      award.journey.version = award.application.version
      return respond({application_id: awardId, document_id: file.document_id, application_version: award.application.version})
    }
    if (request.method() !== 'GET') return false
    if (path === '/documents') return respond([file])
    if (path === '/library') {
      await library.promise
      return respond({entries: [file], total_count: 1})
    }
    if (path === '/chats') return respond([chat])
    if (path === `/chats/${F.chatId}`) return respond(chat)
    if (path === `/chats/${F.chatId}/research-jobs`) return respond(F.researchJobList([]))
    if (path === `/applications/${awardId}/funding-rules`) return respond({
      action: 'applying', application_version: award.application.version, reviews: [], rules: [], source_urls: [],
      conflicts: [], unknowns: [], linked_admission_id: admissionId, dependency: {
        consideration: 'separate_application', portal_url: portal, account: null,
        required_application_number: '2028 admission reference', prerequisite: null, deadline_text: null,
      },
    })
    if (path === '/plan') return respond(records.map(({application, journey}) => ({
      application_id: application.application_id, version: application.version, target: application.draft.target,
      application_kind: journey.application_kind, scholarship_name: journey.scholarship_name,
      deadline: null, deadline_needs_review: false, deadline_source_needs_review: false, deadline_source: null,
      next_action: application.draft.next_action, blocker_count: 0,
    })))
    return false
  }
  const fixture = F.workspaceFixture({applications: records, bookmarks: [F.fourth]})
  return {fixture, intercept, waitingId, admissionId, awardId, awardDraft,
    releaseLibrary: library.resolve, admissionRequirement: admission.application.draft.requirements[0].requirement_id}
}

async function readable(label) {
  await label.waitFor()
  const measure = () => label.evaluate(element => {
    if (!element.isConnected) return null
    const range = document.createRange()
    range.selectNodeContents(element)
    const bounds = range.getBoundingClientRect()
    return {width: bounds.width, left: bounds.left, right: bounds.right, viewport: document.documentElement.clientWidth,
      overflowX: element.scrollWidth - element.clientWidth, overflowY: element.scrollHeight - element.clientHeight}
  })
  // Home can remount when the initial application revision arrives during reload.
  const box = await measure() ?? await measure()
  assert.ok(box, 'Application identity detached twice during measurement')
  assert.ok(box.width > 0 && box.left >= 0 && box.right <= box.viewport + 1 && box.overflowX <= 1 && box.overflowY <= 1,
    `Clipped application identity: ${await label.textContent()} ${JSON.stringify(box)}`)
}

for (const width of [1440, 720, 390]) {
  test(`Different intakes and linked award retain distinct roadmap, action, file and chat at ${width}px`, options, async () => {
    const {fixture, intercept, waitingId, admissionId, awardId, awardDraft, releaseLibrary, admissionRequirement} = returningApplicant()
    await withReviewFixture(async (page, {requests, reload}) => {
      const roadmap = page.getByRole('region', {name: 'Your route'})
      const select = roadmap.getByRole('combobox', {name: 'Active application'})
      const recommendation = page.getByRole('region', {name: transcriptTask, exact: true})
      const overview = page.getByRole('region', {name: 'Application overview'})
      await overview.getByText(/2 ongoing admissions · 1 funding application · 1 saved option/).waitFor()
      await roadmap.getByText('2 preparing · 1 waiting', {exact: true}).waitFor()
      await select.press('Home')
      assert.equal(await select.inputValue(), waitingId)
      await readable(roadmap.locator('p').filter({hasText: waitingLabel}))
      const checkOther = button(page, `Also check · ${admissionLabel} · ${transcriptTask}`)
      await readable(checkOther)
      await select.press('ArrowDown')
      assert.equal(await select.inputValue(), admissionId)
      await readable(recommendation.getByText(admissionLabel, {exact: true}))
      assert.equal((await recommendation.innerText()).split('September 2028').length - 1, 1)
      await select.press('ArrowDown')
      assert.equal(await select.inputValue(), awardId)
      await reload()
      await readable(roadmap.locator('p').filter({hasText: awardLabel}))
      assert.equal(await select.inputValue(), awardId)
      const funding = page.getByRole('region', {name:numberTask, exact:true})
      await readable(funding.getByText(awardLabel,{exact:true}))
      await button(funding, 'Continue my application').waitFor()
      await checkOther.press('Enter')
      await page.waitForURL(`**/#applications/records/${admissionId}/requirement/${admissionRequirement}`)
      await page.waitForFunction(id => document.activeElement?.getAttribute('data-requirement-id') === id, admissionRequirement)
      if (width <= 960) {
        await page.locator('.mobile-menu').press('Enter')
        await page.getByRole('dialog').getByRole('navigation', {name:'Main navigation'}).waitFor()
      }
      await button(nav(page), 'Home').press('Enter')
      await readable(roadmap.locator('p').filter({hasText: awardLabel}))
      assert.equal(await select.inputValue(), awardId)

      await button(overview, awardLabel).press('Enter')
      const requirement = awardDraft.requirements[0].requirement_id
      await page.waitForURL(`**/#applications/records/${awardId}/requirement/${requirement}`)
      await page.waitForFunction(id => document.activeElement?.getAttribute('data-requirement-id') === id, requirement)
      await page.getByText('Funding steps and award conflicts', {exact: true}).press('Enter')
      await page.getByText(`Linked admission reference: ${admissionId}`, {exact: false}).waitFor()
      assert.equal(await page.getByRole('link', {name: /Open the recorded award portal/}).getAttribute('href'), portal)
      await button(page, 'View all application plans').press('Enter')
      const current = page.getByRole('article', {name: awardLabel, exact: true})
      await current.getByText('Current application', {exact: true}).waitFor()
      await current.getByText(numberTask, {exact: true}).waitFor()
      assert.equal(await current.getByRole('link', {name: 'Check official programme page'}).getAttribute('href'),
        awardDraft.target.candidate_url)
      await current.getByRole('button', {name: /September 2028.*Scholarship application/}).press('Enter')
      await button(page, 'Link an existing document').click()
      const target = page.getByRole('region', {name: 'Application to link', exact: true})
      try {
        await page.getByText('Loading document library…', {exact: true}).waitFor()
        await readable(target.getByText(awardLabel, {exact: true}))
        assert.equal(await button(page, 'Confirm link').count(), 0)
      } finally {
        releaseLibrary()
      }
      const row = page.locator('.document-row').filter({hasText: 'Synthetic transcript'})
      await button(row, 'Link to this application').press('Enter')
      const dialog = page.getByRole('dialog')
      await readable(dialog.locator('p').filter({hasText: awardLabel}))
      const locked = dialog.getByRole('combobox')
      assert.equal(await locked.inputValue(), awardId)
      assert.equal(await locked.isDisabled(), true)
      assert.deepEqual(requests.filter(request => request.method !== 'GET'), [])
      await button(dialog, 'Confirm link').press('Enter')
      await dialog.waitFor({state: 'hidden'})
      await row.getByText(/2 linked applications/).waitFor()
      await row.locator('summary').press('Enter')
      await button(row, 'View links').press('Enter')
      await dialog.getByText(awardLabel, {exact: true}).waitFor()
      assert.deepEqual(await dialog.getByRole('listitem').allTextContents(), [waitingLabel, awardLabel])
      await button(dialog, 'Close').press('Enter')
      if (width <= 960) {
        await page.locator('.mobile-menu').press('Enter')
        await page.getByRole('dialog').getByRole('navigation', {name:'Main navigation'}).waitFor()
      }
      await button(nav(page), 'Home').press('Enter')
      await readable(roadmap.locator('p').filter({hasText: awardLabel}))
      await readable(funding.getByText(awardLabel, {exact:true}))
      await readable(checkOther)
      if (await button(page, 'Minimize Wren').isVisible()) await button(page, 'Minimize Wren').press('Enter')
      await button(page, 'Open Wren').press('Enter')
      const conversation = page.getByRole('complementary', {name: 'Current conversation context'})
      await conversation.getByText(waitingLabel, {exact: true}).waitFor()
      await button(page, `New application chat ${awardLabel}`).waitFor()
      assert.deepEqual(requests.filter(request => request.method !== 'GET').map(({method, path}) => [method, path]),
        [['POST', `/applications/${awardId}/documents`]])
    }, {width, fixture, intercept, storage: {'jingdong-chat-id': F.chatId}})
  })
}
