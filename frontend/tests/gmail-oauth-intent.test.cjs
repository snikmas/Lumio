// Actual Settings component; delayed synthetic API responses only, no listener or Google access.
const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')

const root = path.resolve(__dirname, '..')
const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const {GmailSettings} = require('../components/gmail-pilot.tsx')
  createRoot(document.getElementById('root')).render(React.createElement(GmailSettings))
`, path.join(root, 'tests/gmail-oauth-intent-entry.cjs'))

function gate() {
  let release
  const pending = new Promise(resolve => {release = resolve})
  return {pending, release}
}

for (const width of [390, 1440]) test(`expected address stays bound through delayed connect/status at ${width}px`, async t => {
  const connectResponse = gate(), connectArrived = gate()
  const statusResponse = gate(), statusArrived = gate()
  const cancelResponse = gate(), cancelArrived = gate()
  const browser = await chromium.launch({headless:true})
  t.after(async () => {
    connectResponse.release(); statusResponse.release(); cancelResponse.release()
    await browser.close()
  })
  const page = await browser.newPage({viewport:{width, height:1000}, serviceWorkers:'block'})
  page.setDefaultTimeout(5000)
  const errors = [], preparedAccounts = [], cancelledFlows = []
  page.on('pageerror', error => errors.push(error.message))
  let active = null, sequence = 0, delayStatus = true, delayCancel = true
  function prepare(account) {
    const id = `11111111-1111-4111-8111-${String(++sequence).padStart(12, '0')}`
    active = {id, account, expires_at:Date.now()/1000+300,
      authorization_url:`https://accounts.google.com/o/oauth2/v2/auth?state=synthetic-flow-${sequence}`}
    return active
  }
  const status = () => ({state:'disconnected', account:null, last_successful_check:null,
    oauth_flow:active ? {id:active.id, expires_at:active.expires_at} : null})
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url())
    assert.equal(url.origin, 'http://127.0.0.1:3000', 'All network is intercepted')
    const ok = data => route.fulfill({json:{ok:true,data}})
    if (url.pathname === '/') return route.fulfill({contentType:'text/html',
      body:'<!doctype html><html lang=en><body><div id=root></div></body></html>'})
    if (url.pathname === '/api/bootstrap') return ok({csrf:'synthetic', route:'fixture', mode:'fixture'})
    if (url.pathname === '/api/gmail' && request.method() === 'GET') {
      if (active?.id.endsWith('000000000001') && delayStatus) {
        statusArrived.release()
        await statusResponse.pending
        delayStatus = false
      }
      return ok(status())
    }
    if (url.pathname === '/api/gmail/connect' && request.method() === 'POST') {
      assert.equal(request.headers()['x-csrf-token'], 'synthetic')
      const account = request.postDataJSON().account
      preparedAccounts.push(account)
      const flow = prepare(account)
      if (preparedAccounts.length === 1) {
        connectArrived.release()
        await connectResponse.pending
      }
      return ok({authorization_url:flow.authorization_url, flow_id:flow.id, expires_at:flow.expires_at})
    }
    if (url.pathname === '/api/gmail/cancel' && request.method() === 'POST') {
      assert.equal(request.headers()['x-csrf-token'], 'synthetic')
      const id = request.postDataJSON().flow_id
      cancelledFlows.push(id)
      if (delayCancel) {
        delayCancel = false
        cancelArrived.release()
        await cancelResponse.pending
      }
      if (active?.id === id) active = null
      return ok(status())
    }
    assert.fail(`Unexpected request: ${request.method()} ${url.pathname}`)
  })
  await page.goto('http://127.0.0.1:3000/')
  await page.addStyleTag({content:bundle.css})
  await page.addScriptTag({content:bundle.script})
  const settings = page.getByRole('region', {name:'Gmail connection'})
  const input = settings.getByLabel('Expected Gmail address')
  const connect = settings.getByRole('button', {name:'Connect Gmail', exact:true})
  const link = settings.getByRole('link', {name:'Continue in Google’s browser consent screen'})
  await settings.getByText(/^Not connected/).waitFor()
  await input.fill('first@example.invalid')
  await connect.click()
  await connectArrived.pending
  const first = active

  async function attemptedEditIsBlocked() {
    assert.equal(await input.isDisabled(), true)
    // Native focus/keyboard interaction, never a forced DOM value assignment.
    await input.focus()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.type('second@example.invalid')
    assert.equal(await input.inputValue(), 'first@example.invalid')
    assert.equal(await link.count(), 0)
    assert.deepEqual(preparedAccounts, ['first@example.invalid'])
    assert.deepEqual(cancelledFlows, [])
  }
  await attemptedEditIsBlocked() // POST /connect is still held.
  connectResponse.release()
  await statusArrived.pending
  await attemptedEditIsBlocked() // POST finished, follow-up GET /gmail is still held.
  statusResponse.release()
  await link.waitFor()
  await page.waitForFunction(() => !document.querySelector('input[type=email]').disabled)
  assert.equal(await link.getAttribute('href'), first.authorization_url)
  assert.equal(await input.inputValue(), first.account)

  // Editing becomes available after the whole preparation settles and cancels only its old flow.
  await input.fill('second@example.invalid')
  await cancelArrived.pending
  assert.equal(await link.count(), 0)
  assert.deepEqual(cancelledFlows, [first.id])
  const peerFlow = prepare('peer@example.invalid') // another view replaces the server flow meanwhile
  cancelResponse.release()
  await page.waitForFunction(() => !document.querySelector('input[type=email]').disabled)
  assert.equal(active.id, peerFlow.id, 'Old cancellation must not remove a newer flow')
  assert.equal(await input.inputValue(), 'second@example.invalid')

  await connect.click()
  await link.waitFor()
  const second = active
  assert.equal(second.account, 'second@example.invalid')
  assert.equal(await link.getAttribute('href'), second.authorization_url)
  assert.deepEqual(preparedAccounts, ['first@example.invalid', 'second@example.invalid'])

  // A replaced link disappears without cancelling the replacement.
  const newer = prepare('newer@example.invalid')
  await settings.getByRole('button', {name:'Refresh connection'}).click()
  await link.waitFor({state:'hidden'})
  assert.equal(active.id, newer.id)
  assert.deepEqual(cancelledFlows, [first.id])

  await connect.click()
  await link.waitFor()
  const last = active
  assert.equal(last.account, await input.inputValue())
  assert.equal(await link.getAttribute('href'), last.authorization_url)
  await settings.getByRole('button', {name:'Cancel Google connection'}).click()
  await link.waitFor({state:'hidden'})
  await page.waitForFunction(() => !document.querySelector('input[type=email]').disabled)
  assert.equal(active, null)
  assert.deepEqual(cancelledFlows, [first.id, last.id])
  assert.deepEqual(errors, [])
})
