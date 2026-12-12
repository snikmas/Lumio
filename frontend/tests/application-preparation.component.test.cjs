const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const bundle = require('./isolated-workspace.cjs')
const F = require('./navigation-catalogue-fixture.cjs')
const {reminderTime} = require('../lib/deadline-display.ts')

const appId = F.firstApplication.application.application_id
const otherId = F.secondApplication.application.application_id
const awardId = F.award.opportunity_id
const original = {
  document_id: 'transcript', display_name: 'Synthetic transcript', filename: 'copy.pdf',
  version: 3, metadata_version: 1, kind: 'transcript', mode: 'local', size: 128,
}
const deadline = '2027-11-25T23:30:00-05:00'
const timezone = 'Asia/Shanghai'

async function visit(t, hash, width) {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({viewport: {width, height: 844}, serviceWorkers: 'block', reducedMotion: 'reduce'})
  page.setDefaultTimeout(5000)
  const records = structuredClone([F.firstApplication, F.secondApplication])
  const errors = [], writes = []
  const source = records[0].application.draft.evidence[0]
  records[0].application.draft.requirements = [{
    requirement_id: 'transcript', text: 'Provide a transcript', evidence_ids: [source.evidence_id], evidence_state: 'supported',
  }]
  records[0].documents = [structuredClone(original)]
  for (const entry of records) entry.journey = F.journeyRecord(entry)
  const fixture = F.workspaceFixture({applications: records})
  const snapshot = structuredClone(F.award)
  snapshot.catalogue.requirements = [{
    requirement_id: 'proof', document_kind: 'transcript', evidence_ids: [], text: 'Certified transcript',
  }]
  const record = {
    funding_preparation_id: 'funding', revision: 3, snapshot, handoff_url: snapshot.target.candidate_url,
    reviewed_requirement_ids: [], document_links: [],
  }
  const funding = '/api/funding-preparations/' + awardId
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname
    assert.equal(url.origin, 'http://127.0.0.1:3000')
    if (path === '/') return route.fulfill({contentType: 'text/html', body: '<!doctype html><html lang=en><div id=root></div></html>'})
    if (!path.startsWith('/api/')) return route.fulfill({status: 204, body: ''})
    const ok = data => route.fulfill({json: {ok: true, data}})
    if (req.method() !== 'GET') {
      writes.push({path, data: req.postDataJSON()})
      if (path === funding + '/checklist/proof/documents/transcript') {
        record.document_links = [{requirement_id: 'proof', document_id: original.document_id, document_version: original.version}]
        record.revision++
        return ok(record)
      }
    }
    if (path === '/api/library') return ok({entries: [{...original, entry_type: 'original', application_ids: [appId]}]})
    if (path === '/api/documents') return ok([
      original, {...original, document_id: 'export', format: 'pdf'},
      {...original, document_id: 'sample', mode: 'fixture'}, {...original, document_id: 'wrong', kind: 'other'},
    ])
    if (path === '/api/funding-preparations') return ok([{opportunity_id: awardId,
      name: snapshot.name, intake: snapshot.target.intake, catalogue_present: true}])
    if (path === funding) return ok({record, available: true, source_status: 'current', handoff_url: record.handoff_url})
    if (path === '/api/plan') return ok(records.map(({application: a}) => ({
      application_id: a.application_id, version: a.version, target: a.draft.target, deadline: a.application_id === appId ? deadline : null,
      deadline_needs_review: false, deadline_source_needs_review: false, deadline_source: null,
      next_action: a.draft.next_action, blocker_count: 0,
    })))
    if (path === '/api/deadline-notifications') return ok({
      items: [{
        id: 'notice', event: 'application', due_at: deadline, source_calendar_timezone: null,
        source_url: source.url, title: 'Synthetic deadline', read: false, presentation_allowed: true,
        kind: 'deadline_due', days_remaining: 1, application_id: appId, saved_id: null, funding_opportunity_id: null,
      }], unread_count: 1, watched_saved_ids: [], quiet_now: false,
      settings: {timezone, quiet_hours_start: null, quiet_hours_end: null, urgent_override: false},
    })
    if (path === '/api/deadline-notifications/applications/' + appId) return ok({
      application_id: appId, target: records[0].application.draft.target, version: 1, deadline, deadline_timezone: null,
      deadline_evidence_id: source.evidence_id, deadline_needs_review: false, evidence: [source],
    })
    if (path.endsWith('/gmail') && path.startsWith('/api/applications/')) {
      return ok({drafts: [], attempts: [], threads: [], messages: [], associations: [], corrections: []})
    }
    return fixture.handle(route)
  })
  await page.goto('http://127.0.0.1:3000/#' + hash)
  await page.addStyleTag({content: bundle.css})
  await page.addScriptTag({content: bundle.script})
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(fixture.unexpected, [])
  })
  return {page, writes, records}
}

test('only a local matching original is offered and linked to the requested funding record', async t => {
  const {page, writes} = await visit(t, 'applications/plan', 390)
  await page.getByRole('button', {name: /Harbour Tuition Discount/}).click()
  await page.getByLabel('Link to document requirement').selectOption('proof')
  const select = page.getByLabel('Local original documents')
  await select.selectOption({index: 1})
  assert.deepEqual(await select.locator('option').evaluateAll(list => list.map(option => option.value)), ['', 'transcript:3'])
  assert.equal(writes.length, 0)
  await page.getByRole('button', {name: 'Save local link'}).click()
  await page.getByText(/Linked locally · Synthetic transcript · v3/).waitFor()
  assert.equal(writes.length, 1)
  const [{path, data}] = writes
  assert.equal(path, '/api/funding-preparations/' + awardId + '/checklist/proof/documents/transcript')
  assert.equal(data.funding_preparation_id, 'funding')
  assert.equal(data.expected_document_version, 3)
  assert.equal(data.expected_revision, 3)
})

test('unselected Plan rows expose progress and both deadline zones at phone width', async t => {
  const {page, writes} = await visit(t, 'applications/plan', 320)
  const rows = page.locator('.plan-row')
  const progress = page.getByRole('button', {name: 'Record application progress'})
  await progress.nth(1).waitFor()
  assert.equal(await progress.count(), 2)
  await rows.first().getByText('23:30 UTC-05:00').waitFor()
  await rows.first().getByText(/Nov 26, 2027.*12:30.*Asia\/Shanghai/).waitFor()
  await progress.nth(1).click()
  await rows.nth(1).getByLabel('Record type').waitFor()
  await rows.first().getByRole('button', {name: 'Recheck deadline'}).click()
  const input = page.locator('input[type=date]')
  await input.waitFor()
  assert.ok((await input.boundingBox()).width >= 220)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.deepEqual(writes, [])
  assert.equal(reminderTime('2027-11-25', timezone), '2027-11-25')
  assert.equal(reminderTime('2027-11-25T23:30:00', timezone), null)
})

for (const width of [390, 1440]) test('requirements shortcut puts the checklist on screen at ' + width, async t => {
  const {page} = await visit(t, 'applications/records/' + appId, width)
  await page.getByRole('button', {name: 'Review requirements and sources'}).press('Enter')
  const heading = page.getByRole('heading', {name: 'Application requirements and sources'})
  const box = await heading.boundingBox()
  assert.ok(box.y > 0 && box.y + box.height < 844, JSON.stringify(box))
  assert.ok(await heading.evaluate(el => document.activeElement.contains(el)))
})

test('inquiry edits are scoped, reversible and never inherit changed attachment versions', async t => {
  const {page, writes, records} = await visit(t, 'applications/records/' + appId, 390)
  const message = page.getByLabel('Exact message', {exact: true})
  const selector = page.getByRole('combobox', {name: 'Choose application'})
  const attachment = page.getByRole('checkbox', {name: /copy.pdf/})
  await message.fill('Private synthetic inquiry')
  await attachment.check()
  await selector.selectOption(otherId)
  await page.getByRole('heading', {name: /MSc Materials Design/}).waitFor()
  assert.equal(await message.inputValue(), '')
  await selector.selectOption(appId)
  await attachment.waitFor()
  assert.equal(await message.inputValue(), 'Private synthetic inquiry')
  assert.equal(await attachment.isChecked(), true)
  await page.getByRole('link', {name: 'Manage Gmail connection'}).click()
  await page.waitForURL('**/#settings')
  records[0].documents[0].version++
  await page.goBack()
  await page.getByRole('button', {name: 'Remove unavailable versions'}).waitFor()
  assert.equal(await message.inputValue(), 'Private synthetic inquiry')
  assert.equal(await attachment.isChecked(), false)
  assert.equal(await page.getByRole('button', {name: 'Review inquiry'}).isDisabled(), true)
  assert.equal(await page.evaluate(() => [sessionStorage, localStorage].some(storage =>
    Object.values(storage).some(value => value.includes('Private synthetic inquiry')))), false)
  await page.getByRole('button', {name: 'Discard unsaved inquiry edits'}).click()
  assert.equal(await message.inputValue(), '')
  assert.deepEqual(writes, [])
})

for (const width of [390, 1440]) test('reusing an original keeps its exact application and file version at ' + width, async t => {
  const {page, writes} = await visit(t, 'applications/records/' + otherId, width)
  await page.getByRole('button', {name: 'Link an existing document'}).click()
  await page.getByRole('navigation', {name: 'Profile sections'}).waitFor()
  await page.getByRole('region', {name: 'Application to link'}).getByText(/MSc Materials Design/).waitFor()
  const search = page.getByRole('searchbox', {name: 'Search documents'})
  await search.fill('copy.pdf')
  const file = page.locator('.document-row').filter({hasText: 'Synthetic transcript'})
  await file.getByText(/1 linked application$/).waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await file.getByRole('button', {name: 'Link to this application'}).press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByText(/Check that version 3 meets/).waitFor()
  assert.equal(await dialog.getByRole('combobox').inputValue(), otherId)
  assert.equal(await dialog.getByRole('combobox').isDisabled(), true)
  assert.deepEqual(writes, [])
})

test('notification settings show both calendar days for an instant that crosses midnight', async t => {
  const {page, writes} = await visit(t, 'settings/notifications', 320)
  const notice = page.getByRole('article').filter({hasText: 'Synthetic deadline'})
  await notice.getByText(/Nov 26, 2027.*12:30.*Asia\/Shanghai/).waitFor()
  await notice.getByText('Source time · 2027-11-25 23:30 UTC-05:00').waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.deepEqual(writes, [])
})

test('Chinese inquiry controls preserve original names and clearly offer discard', async t => {
  const {page, writes} = await visit(t, 'applications/records/' + appId, 390)
  await page.getByLabel('Exact message', {exact: true}).waitFor()
  await page.evaluate(() => {document.documentElement.lang = 'zh-CN'})
  await page.getByLabel('Exact message', {exact: true}).fill('Applicant text')
  const message = page.getByLabel('完整邮件正文', {exact: true})
  assert.equal(await message.inputValue(), 'Applicant text')
  await page.getByRole('checkbox', {name: /copy.pdf · 版本 3/}).waitFor()
  await page.getByRole('button', {name: '放弃未保存的邮件修改'}).click()
  assert.equal(await message.inputValue(), '')
  assert.deepEqual(writes, [])
})

test('a pending inquiry save survives changing records and completes once in the returning editor', async t => {
  const {page} = await visit(t, 'applications/records/' + appId, 390)
  const selector = page.getByRole('combobox', {name: 'Choose application'})
  const review = page.getByRole('button', {name: 'Review inquiry', exact: true})
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const writes = []
  await page.route('**/api/applications/' + appId + '/gmail/drafts', async route => {
    const body = route.request().postDataJSON()
    writes.push(body.action_id)
    started.resolve()
    await gate.promise
    await route.fulfill({json: {ok: true, data: {
      ...body, draft_id: body.action_id, revision: 1, digest: 'a'.repeat(64), application_id: appId,
      application_label: 'Synthetic application', account: null, approved_until: null,
    }}})
  })
  await page.getByLabel('Unresolved question', {exact: true}).fill('Which transcript?')
  await page.getByLabel('One exact recipient', {exact: true}).fill('admissions@example.invalid')
  await page.getByLabel('Subject', {exact: true}).fill('Transcript')
  await page.getByLabel('Exact message', {exact: true}).fill('Which transcript should I attach?')
  try {
    await review.click()
    await started.promise
    await selector.selectOption(otherId)
    await page.getByRole('heading', {name: /MSc Materials Design/}).waitFor()
    assert.ok(await review.isEnabled())
    await selector.selectOption(appId)
    await page.getByRole('checkbox', {name: /copy.pdf/}).waitFor()
    assert.ok(await review.isDisabled())
    await page.getByText('Saving inquiry…', {exact: true}).waitFor()
    await review.evaluate(button => button.form.requestSubmit())
  } finally {
    gate.resolve()
  }
  await page.getByRole('heading', {name: 'Review this email'}).waitFor()
  await page.getByRole('button', {name: 'Start a new inquiry'}).waitFor()
  assert.equal(await page.getByText(/Unsaved inquiry for this application/).count(), 0)
  assert.equal(writes.length, 1)
})
