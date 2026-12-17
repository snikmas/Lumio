const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const F = require('./navigation-catalogue-fixture.cjs')

const origin = process.env.JINGDONG_QA_URL
const freshChatId = '2a5be909-18bc-4773-8c62-000000000291'
const alternateChatId = '2a5be909-18bc-4773-8c62-000000000292'
const firstId = F.firstApplication.application.application_id
const secondId = F.secondApplication.application.application_id
const firstDraft = 'A private unsent draft about Tidal Engineering.'
const bindError = 'Synthetic application binding failed.'

function projection(detail, stage) {
  const {application_id, version, draft} = detail.application
  return {
    application_id, version, target: draft.target, stage, closed: false, requirements: [], tasks: [],
    submission: stage === 'waiting'
      ? {state: 'institution_acknowledged', receipt: 'Synthetic receipt for Materials Design', recorded_at: F.checkedAt}
      : null,
    follow_up_at: null, result: null,
  }
}

async function visit(run, {failBinding = false, multiple = false} = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({viewport: {width: 1440, height: 950}, serviceWorkers: 'block'})
    await context.addInitScript(chatId => {
      sessionStorage.setItem('jingdong-chat-id', chatId)
      localStorage.setItem('lumio-language', 'en')
    }, F.chatId)
    const fixture = F.workspaceFixture({applications: [F.firstApplication, F.secondApplication]})
    const records = [projection(F.firstApplication, 'prepare'), projection(F.secondApplication, 'waiting')]
    const revisions = {existing: '1'.repeat(64), unbound: '2'.repeat(64), bound: '3'.repeat(64)}
    let created = false
    let confirmed = null
    let signalBinding
    let releaseBinding
    const bindingStarted = new Promise(resolve => {signalBinding = resolve})
    const bindingReleased = new Promise(resolve => {releaseBinding = resolve})
    const mutations = []
    const summary = (session_id, title) => ({session_id, title, route: 'fixture', status: 'idle'})
    const original = {...summary(F.chatId, 'Existing Engineering conversation'), selected_application_id: firstId}
    const fresh = summary(freshChatId, 'Materials application questions')
    const alternate = {...summary(alternateChatId, 'Materials follow-up questions'), selected_application_id: secondId}
    const chat = (item, applicationId, contextRevision, messages) => ({
      ...item, selected_application_id: applicationId, context_revision: contextRevision, messages,
      reservation: false, error_code: null, pending: [], cloud_consent: false, consent_revision: 0,
      workflow_selection_required: false, workflow_summary: null, workflows: [], actions: [], preparation: null,
    })
    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin) return route.abort()
      if (!url.pathname.startsWith('/api/')) return route.continue()
      const path = url.pathname.slice(4)
      const method = request.method()
      const ok = data => route.fulfill({json: {ok: true, data}})
      if (path === '/home/journey') return ok(records)
      if (path === '/chats' && method === 'GET') {
        const selected = url.searchParams.get('application_id')
        const main = {...fresh, selected_application_id: multiple ? secondId : confirmed}
        if (selected) {
          assert.equal(selected, secondId)
          return ok(multiple ? [main, alternate] : confirmed ? [main] : [])
        }
        return ok(multiple ? [main, alternate, original] : created ? [main, original] : [original])
      }
      if (path === '/chats' && method === 'POST') {
        mutations.push({path, body: request.postDataJSON()})
        created = true
        return ok({session_id: freshChatId})
      }
      if (path === `/chats/${F.chatId}`) {
        return ok(chat(original, firstId, revisions.existing, [{role: 'ai', text: 'Engineering conversation only.'}]))
      }
      if (path === `/chats/${freshChatId}`) {
        const application = multiple ? secondId : confirmed
        return ok(chat(fresh, application, application ? revisions.bound : revisions.unbound, []))
      }
      if (path === `/chats/${alternateChatId}`) {
        return ok(chat(alternate, secondId, revisions.bound, [{role: 'ai', text: 'Materials follow-up only.'}]))
      }
      if (path === `/chats/${freshChatId}/actions` && method === 'POST') {
        const body = request.postDataJSON()
        mutations.push({path, body})
        signalBinding()
        await bindingReleased
        if (failBinding) return route.fulfill({status: 409, json: {ok: false, error: {code: 'context_conflict', message: bindError}}})
        confirmed = body.application_id
        return ok({})
      }
      if (path.endsWith('/research-jobs')) return ok(F.researchJobList([]))
      return fixture.handle(route)
    })
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    await page.goto(origin, {waitUntil: 'domcontentloaded', timeout: 30_000})
    try {await run(page, {bindingStarted, releaseBinding, mutations, revisions})}
    finally {releaseBinding()}
    assert.deepEqual(fixture.unexpected, [])
  } finally {await browser.close()}
}

test('Home selection retains the current conversation without a continuation banner',
  {skip: !origin, timeout: 60_000}, async () => visit(async (page, {mutations}) => {
    await page.locator('.sample-marker').waitFor()
    await page.locator('.assistant-launcher').click()
    await page.getByText('Engineering conversation only.', {exact: true}).waitFor()
    const input = page.locator('#assistant-input')
    await input.fill(firstDraft)
    await page.getByRole('button', {name: /Waiting.*MSc Materials Design/}).click()
    const panel = page.locator('#agent-chat-panel')
    assert.equal(await panel.getByRole('button', {name: /^Continue with /}).count(), 0)
    assert.equal(await panel.getByText(/^Current stage:/).count(), 0)
    assert.equal(await page.evaluate(() => sessionStorage.getItem('jingdong-chat-id')), F.chatId)
    assert.equal(await input.inputValue(), firstDraft)
    assert.deepEqual(mutations, [])
    await panel.getByRole('button',{name:/^New application chat .*MSc Materials Design.*September 2027/}).waitFor()
    await panel.getByRole('button', {name: 'Change', exact: true}).click()
    await panel.locator('#assistant-target-select').waitFor()
  }))

test('history switches explicit conversations and restores the original draft',
  {skip: !origin, timeout: 60_000}, async () => visit(async (page, {mutations}) => {
    await page.locator('.assistant-launcher').click()
    await page.getByText('Engineering conversation only.', {exact: true}).waitFor()
    const input = page.locator('#assistant-input')
    await input.fill(firstDraft)
    const panel = page.locator('#agent-chat-panel')
    await panel.getByLabel('History',{exact:true}).click()
    await panel.locator(`[data-chat-id="${alternateChatId}"]`).click()
    await page.getByText('Materials follow-up only.', {exact: true}).waitFor()
    assert.equal(await input.inputValue(), '')
    await panel.getByLabel('History',{exact:true}).click()
    await panel.locator(`[data-chat-id="${F.chatId}"]`).press('Enter')
    await page.getByText('Engineering conversation only.', {exact: true}).waitFor()
    assert.equal(await input.inputValue(), firstDraft)
    assert.deepEqual(mutations, [])
  }, {multiple: true}))
