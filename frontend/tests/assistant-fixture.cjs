const assert = require('node:assert/strict')
const {chromium} = require('playwright')

// Start tests/browser_assistant_fixture.py with a fresh /tmp workspace and a
// frontend pointed to its backend port. This guard runs before loading records.
const origin = process.env.JINGDONG_ASSISTANT_QA_URL
const assistantFixture = {origin, marker: 'assistant-synthetic-model-only'}
const settingsFixture = origin ? assistantFixture : {
  origin: process.env.JINGDONG_AI_SETTINGS_QA_URL,
  marker: 'ai-settings-no-model-calls',
}
const sol = 'codex-subscription:gpt-6.1-sol:high'
const luna = 'codex-subscription:gpt-6-luna:high'
const options = {skip: !origin, timeout: 60000}

async function withAssistant(run, {origin, marker} = assistantFixture) {
  assert.match(origin, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/)
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({baseURL: origin, viewport: {width: 1440, height: 1000}})
    const bootstrap = await context.request.get(`${origin}/api/bootstrap`)
    assert.equal(bootstrap.headers()['x-lumio-test-fixture'], marker)
    const {data: {csrf, mode}} = await bootstrap.json()
    assert.equal(mode, 'live')

    const api = async (path, method = 'GET', data) => {
      const response = await context.request.fetch(`${origin}/api${path}`, {
        method, headers: {Origin: origin, 'X-CSRF-Token': csrf}, data,
      })
      const envelope = await response.json()
      assert.equal(response.ok() && envelope.ok, true, JSON.stringify(envelope))
      return envelope.data
    }
    await context.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort('blockedbyclient'))
    await context.addInitScript(() => {
      localStorage.setItem('lumio-welcome', 'dismissed')
      if (!localStorage.getItem('lumio-language')) localStorage.setItem('lumio-language', 'zh-CN')
    })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await run(page, api)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}

function button(page, name) {
  return page.getByRole('button', {name, exact: true})
}

async function openAssistant(page) {
  const launcher = button(page, '打开小渡')
  await launcher.or(page.locator('#assistant-input')).filter({visible: true}).first().waitFor()
  if (await launcher.isVisible()) await launcher.click()
  await page.locator('#assistant-input').waitFor()
}

const selectedChat = page => page.evaluate(() => sessionStorage.getItem('jingdong-chat-id'))

async function grant(api, id) {
  const path = `/chats/${id}`
  const chat = await api(path)
  return api(`${path}/consent`, 'PUT', {
    granted: true, action_id: crypto.randomUUID(), expected_route: chat.route,
    expected_consent_revision: chat.consent_revision, expected_context: chat.context_revision,
  })
}

module.exports = {options, settingsFixture, sol, luna, withAssistant, button, openAssistant, selectedChat, grant}
