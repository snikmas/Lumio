const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const bundle = require('./isolated-workspace.cjs')
const F = require('./navigation-catalogue-fixture.cjs')

const route = {
  institution: 'Harbin Institute of Technology', faculty: 'Faculty of Computing',
  programme: 'Computer Science and Technology', intake: '2027',
  award: 'HIT International Students Scholarship', duration_years: '2.5',
  destination: 'https://example.invalid/portal', registration_url: 'https://example.invalid/register',
  registration_note: 'Synthetic registration guidance', fact_labels: {}, documents: [],
  warnings: [], sources: [], human_steps: [],
}
const guide = 'https://example.invalid/scholarship'
const admission = F.firstApplication.application.application_id
const funding = F.secondApplication.application.application_id

async function visit(t, width, locale) {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({viewport: {width, height: 844}, reducedMotion: 'reduce'})
  page.setDefaultTimeout(5000)
  const records = structuredClone([F.firstApplication, F.secondApplication])
  records[0].hit_admission_language = 'English'
  for (const [index, record] of records.entries()) {
    const draft = record.application.draft
    Object.assign(draft.target, {institution: route.institution, programme: route.programme, intake: '2027'})
    draft.application_kind = index ? 'scholarship' : 'admission'
    record.show_hit_portal = true
    record.journey = F.journeyRecord(record)
  }
  const fixture = F.workspaceFixture({applications: records})
  const rows = records.map(({application}, index) => ({
    application_id: application.application_id, application_kind: application.draft.application_kind,
    target: application.draft.target, version: 1, deadline: null, deadline_timezone: null,
    provisional_date: index ? '2027-04-20' : '2027-05-31',
    deadline_needs_review: false, deadline_source_needs_review: true,
    deadline_source: index ? guide : 'https://example.invalid/masters',
    next_action: application.draft.next_action, blocker_count: 0,
  }))
  const writes = [], errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', async intercepted => {
    const request = intercepted.request(), url = new URL(request.url()), path = url.pathname
    assert.equal(url.origin, 'http://127.0.0.1:3000')
    if (path === '/') return intercepted.fulfill({contentType: 'text/html', body: '<html lang=en><div id=root></div></html>'})
    if (!path.startsWith('/api/')) return intercepted.fulfill({status: 204, body: ''})
    const ok = data => intercepted.fulfill({json: {ok: true, data}})
    if (request.method() !== 'GET') writes.push({path, body: request.postDataJSON()})
    if (path === '/api/plan') return ok(rows)
    if (path === '/api/deadline-notifications/applications/' + funding) return ok({
      ...rows[1], deadline_evidence_id: null,
      evidence: [{...records[1].application.draft.evidence[0], url: guide, excerpt: 'Funding guide · 20 April 2027'}],
    })
    if (path === '/api/deadline-notifications') return ok({
      items: [{
        id: 'check', event: 'funding_application', due_at: '2027-04-20', source_calendar_timezone: null,
        source_url: guide, title: route.award, read: false, presentation_allowed: true,
        kind: 'source_review', provisional: true, days_remaining: null,
        application_id: funding, saved_id: null, funding_opportunity_id: null,
      }], unread_count: 1, watched_saved_ids: [], quiet_now: false,
      settings: {timezone: 'Asia/Shanghai', quiet_hours_start: null, quiet_hours_end: null, urgent_override: false},
    })
    if (path === '/api/portal-pilot/route') return ok(route)
    if (path === '/api/portal-pilot/applications') return ok({application_id: funding, revision: 1})
    if (path.endsWith('/gmail') && path.startsWith('/api/applications/')) {
      return ok({drafts: [], attempts: [], threads: [], messages: [], associations: [], corrections: []})
    }
    return fixture.handle(intercepted)
  })
  await page.addInitScript(language => localStorage.setItem('lumio-language', language), locale)
  await page.goto('http://127.0.0.1:3000/#applications/plan/' + admission)
  await page.addStyleTag({content: bundle.css})
  await page.addScriptTag({content: bundle.script})
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(fixture.unexpected, [])
  })
  return {page, writes}
}

for (const width of [320, 1440]) for (const language of ['en', 'zh-CN']) {
  test('HIT provisional dates and separate scholarship without profile ' + language + ' ' + width, async t => {
    const {page, writes} = await visit(t, width, language)
    const en = language === 'en'
    const rows = page.locator('.plan-row')
    const first = rows.first()
    await first.getByText('2027-04-20', {exact: true}).waitFor()
    await rows.nth(1).getByText('2027-05-31', {exact: true}).waitFor()
    assert.equal(await first.locator('.plan-source').getAttribute('href'), guide)
    await first.getByRole('button', {name: en ? 'Check this date' : '核对日期', exact: true}).click()
    const form = first.locator('form')
    await form.getByText('Funding guide · 20 April 2027').waitFor()
    assert.equal(await form.locator('input[type=date]').inputValue(), '2027-04-20')
    assert.equal(await form.locator('input[type=time]').inputValue(), '')
    assert.equal(await form.locator('input:not([type])').inputValue(), '')
    assert.equal(await form.locator('select').count(), 0)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await form.getByRole('button', {name: en ? 'Leave unconfirmed' : '暂不确认'}).click()
    await page.goto('http://127.0.0.1:3000/#settings/notifications')
    const notice = page.getByRole('article').filter({hasText: '2027-04-20'})
    await notice.getByText(en ? /Provisional date/ : /日期待核实/).waitFor()
    assert.equal(await notice.locator('a').getAttribute('href'), guide)
    await page.goto('http://127.0.0.1:3000/#applications/records/' + admission)
    const shortcut = page.getByText(en ? 'Prepare the linked scholarship separately' : '单独准备关联的奖学金申请', {exact: true})
    await shortcut.waitFor()
    assert.ok((await shortcut.boundingBox()).y < 844)
    await shortcut.press('Enter')
    const section = shortcut.locator('..')
    await section.getByRole('checkbox').check()
    assert.deepEqual(writes, [])
    await section.getByRole('button', {name: en ? 'Prepare linked scholarship' : '准备关联奖学金申请', exact: true}).click()
    await page.waitForURL('**/#applications/records/' + funding)
    assert.equal(writes.length, 1)
    assert.equal(writes[0].body.linked_admission_id, admission)
    assert.equal(writes[0].body.instruction_language, 'English')
    assert.equal(writes[0].body.resume_existing, true)
    assert.equal(writes[0].body.application_kind, 'scholarship')
  })
}
