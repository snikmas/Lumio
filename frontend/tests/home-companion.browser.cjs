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

async function selectMaterials(page) {
  await page.locator('.sample-marker').waitFor()
  await page.locator('.assistant-launcher').click()
  const input = page.locator('#assistant-input')
  await page.getByText('Engineering conversation only.', {exact: true}).waitFor()
  await input.fill(firstDraft)
  await page.getByRole('button', {name: /MSc Materials Design.*Waiting/}).click()
  await page.getByText('Current stage: Waiting', {exact: true}).waitFor()
  const start = page.getByRole('button', {name: /Continue with .*MSc Materials Design/})
  await page.getByText('Engineering conversation only.', {exact: true}).waitFor()
  assert.equal(await input.inputValue(), firstDraft)
  return {input, start}
}

test('Home keeps the old draft and source visible until a new chat is bound to the selected application',
  {skip: !origin, timeout: 60_000}, async () => visit(async (page, {bindingStarted, releaseBinding, mutations, revisions}) => {
    const {input, start} = await selectMaterials(page)
    assert.deepEqual(mutations, [])
    await start.click()
    await bindingStarted
    assert.equal(await page.locator('#assistant-chat').inputValue(), F.chatId)
    assert.equal(await input.inputValue(), firstDraft)
    assert.equal(mutations[0].body.reservation, true)
    assert.deepEqual(mutations[1].body, {
      action_id: mutations[1].body.action_id, expected_context: revisions.unbound, operation: 'select', application_id: secondId,
    })
    releaseBinding()
    await page.locator('.assistant-selected-application').filter({hasText: /MSc Materials Design/}).waitFor()
    assert.equal(await input.inputValue(), '')
    assert.equal(await page.getByText('Engineering conversation only.', {exact: true}).count(), 0)
    await page.getByText('History', {exact: true}).click()
    await page.locator('#assistant-chat').selectOption(F.chatId)
    await page.getByText('Engineering conversation only.', {exact: true}).waitFor()
    assert.equal(await input.inputValue(), firstDraft)
    assert.equal(mutations.length, 2)
  }))

test('Home retains the old chat and draft when binding a new conversation fails',
  {skip: !origin, timeout: 60_000}, async () => visit(async (page, {bindingStarted, releaseBinding}) => {
    const {input, start} = await selectMaterials(page)
    await start.click()
    await bindingStarted
    releaseBinding()
    await page.getByText(bindError, {exact: true}).first().waitFor()
    assert.equal(await page.locator('#assistant-chat').inputValue(), F.chatId)
    assert.equal(await input.inputValue(), firstDraft)
    await page.getByText('Engineering conversation only.', {exact: true}).waitFor()
  }, {failBinding: true}))


test('Home shows matching history and never rebinds the current chat when several conversations exist',
  {skip: !origin, timeout: 60_000}, async () => visit(async (page, {mutations}) => {
    const {input, start} = await selectMaterials(page)
    await start.click()
    const history = page.locator('#assistant-chat')
    await history.waitFor()
    assert.deepEqual(await history.locator('option:not([disabled])').evaluateAll(options => options.map(option => option.value)),
      [freshChatId, alternateChatId])
    assert.equal(await input.inputValue(), firstDraft)
    await history.selectOption(alternateChatId)
    await page.getByText('Materials follow-up only.', {exact: true}).waitFor()
    assert.equal(await input.inputValue(), '')
    assert.deepEqual(mutations, [])
  }, {multiple: true}))
