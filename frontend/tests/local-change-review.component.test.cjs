// Real workspace, synthetic browser responses only. Every network request is intercepted.
const assert = require('node:assert/strict')
const {test} = require('node:test')
const {randomUUID} = require('node:crypto')
const {chromium} = require('playwright')
const bundle = require('./isolated-workspace.cjs')
const F = require('./navigation-catalogue-fixture.cjs')
const appId = F.firstApplication.application.application_id
const documentId = randomUUID()

function change(operation) {
  const linked = operation === 'undo_attach'
  return {
    role: 'ai', id: randomUUID(), text: 'Proposed local change.',
    local_change: {
      token: (linked ? 'b' : 'a').repeat(64),
      change: operation === 'note' ? {
        operation, opportunity_id: F.degree.opportunity_id, target: F.degree.name,
        revision: 85, source: F.degree.target.candidate_url, watched: false,
        previous_note: 'Original note', note: 'Updated note',
      } : {
        operation, target: F.degree.name, metadata_version: 1,
        document: {
          application_id: appId, application_version: linked ? 2 : 1,
          document_id: documentId, document_version: 3, kind: 'transcript',
          mode: 'local', association: linked ? 'attached' : 'unattached',
        },
      },
    },
  }
}

async function scenario(operation, width, run) {
  const fixture = F.workspaceFixture({applications: [F.firstApplication]})
  const publication = op => {
    const entry = change(op)
    entry.local_change.proposal_message_id = entry.id
    return entry
  }
  const chat = {
    session_id: F.chatId, title: 'Synthetic conversation', route: 'fixture', status: 'idle',
    reservation: false, error_code: null, pending: [], selected_application_id: appId,
    cloud_consent: false, consent_revision: 0, context_revision: 'f'.repeat(64),
    workflow_summary: null, workflow_selection_required: false, workflows: [],
    preparation: null, actions: [], messages: [publication(operation)],
  }
  const requests = [], errors = []
  const browser = await chromium.launch({headless: true})
  try {
    const page = await browser.newPage({viewport: {width, height: 850}, serviceWorkers: 'block'})
    page.setDefaultTimeout(6000)
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(chatId => {
      sessionStorage.setItem('jingdong-chat-id', chatId)
      localStorage.setItem('lumio-language', 'en')
      localStorage.setItem('lumio-welcome', 'dismissed')
    }, F.chatId)
    const origin = 'https://local-change.example.invalid'
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname
      assert.equal(url.origin, origin)
      const ok = data => route.fulfill({json: {ok: true, data}})
      if (path === '/') return route.fulfill({contentType: 'text/html', body: '<!doctype html><html lang="en"><div id="root"></div></html>'})
      if (path === '/api/chats') return ok([chat])
      if (path === `/api/chats/${F.chatId}`) return ok(chat)
      if (path === `/api/chats/${F.chatId}/research-jobs`) return ok({jobs: [], limit: 50, has_more: false})
      if (path === `/api/chats/${F.chatId}/actions`) {
        const body = request.postDataJSON(), {token, proposal_message_id} = chat.messages[0].local_change
        assert.equal(request.method(), 'POST')
        assert.deepEqual(body.arguments, {token, proposal_message_id})
        assert.equal(body.expected_context, chat.context_revision)
        assert.deepEqual(Object.keys(body).sort(), ['action_id', 'arguments', 'expected_context', 'operation'])
        requests.push(body)
        chat.context_revision = 'e'.repeat(64)
        chat.messages = [operation === 'attach' && requests.length === 1
          ? publication('undo_attach')
          : {id: randomUUID(), role: 'ai', text: 'Review finished.'}]
        return ok({session_id: F.chatId})
      }
      assert.equal(request.method(), 'GET')
      if (path.startsWith('/api/')) return fixture.handle(route)
      if (/\.(woff2|webp|png|jpg|svg)$/.test(path)) return route.fulfill({status: 204, body: ''})
      assert.fail(path)
    })
    await page.goto(origin + '/#documents')
    await page.addStyleTag({content: bundle.css})
    await page.addScriptTag({content: bundle.script})
    await page.getByRole('heading', {name: 'Document library', exact: true}).waitFor()
    if (!await page.locator('#assistant-input').isVisible()) {
      await page.locator('[aria-controls="agent-chat-panel"]:visible').first().click()
    }
    const card = page.getByRole('region', {name: 'Review local change'})
    await card.waitFor()
    assert.equal(requests.length, 0)
    assert.equal(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
    assert.match(await card.innerText(), /MSc Tidal Engineering/)
    await run(card, requests)
    await page.getByText('Review finished.', {exact: true}).waitFor()
    assert.equal(await card.count(), 0)
    assert.deepEqual(errors, [])
    assert.deepEqual(fixture.unexpected, [])
  } finally {await browser.close()}
}

test('a narrow Wren card submits only the reviewed document identity, then a separate Undo', async () => {
  await scenario('attach', 390, async (card, requests) => {
    assert.match(await card.innerText(), /Application · v1/)
    assert.match(await card.innerText(), /Documents · v3/)
    assert((await card.innerText()).includes(documentId))
    await card.getByRole('button', {name: 'Confirm · Link document'}).click()
    await card.getByRole('button', {name: 'Undo document link'}).click()
    assert.deepEqual(requests.map(r => r.operation), ['confirm_local_change', 'confirm_local_change'])
    assert.notEqual(requests[0].action_id, requests[1].action_id)
    assert.notEqual(requests[0].arguments.token, requests[1].arguments.token)
  })
})

test('a saved note shows both values and source before dismissal', async () => {
  await scenario('note', 1440, async (card, requests) => {
    const text = await card.innerText()
    assert(text.includes(F.degree.target.candidate_url))
    assert.match(text, /Original note/)
    assert.match(text, /Updated note/)
    assert.match(text, /v85/)
    await card.getByRole('button', {name: 'Dismiss'}).click()
    assert.deepEqual(requests.map(r => r.operation), ['dismiss_local_change'])
  })
})
