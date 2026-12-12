const assert = require('node:assert/strict')
const {readFileSync} = require('node:fs')
const {chromium} = require('playwright')
const {workspaceFixture} = require('./navigation-catalogue-fixture.cjs')
const {previewIdentity, assertSamePreview} = require('./preview-identity.cjs')

function assertPreviewReady(origin) {
  assert.match(origin, /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+$/, 'QA requires a caller-provided local origin')
  const readyPath = process.env.JINGDONG_QA_PREVIEW_READY_FILE
  if (!readyPath) return
  let ready
  try { ready = JSON.parse(readFileSync(readyPath, 'utf8')) }
  catch (error) { throw new Error(`Could not read the explicitly requested QA preview attestation ${readyPath}: ${error.message}`) }
  const head = ready.sourceHead ?? ready.source_head ?? ready.head
  const build = ready.buildId ?? ready.build_id ?? ready.build
  assert.ok(typeof head === 'string' && head.length > 0, 'Preview signal must identify the reviewed source head')
  assert.ok(typeof build === 'string' && build.length > 0, 'Preview signal must identify the serving build')
  if (ready.webUrl ?? ready.url) assert.equal(ready.webUrl ?? ready.url, origin)
  assert.match(ready.assetDigest ?? '', /^[a-f0-9]{64}$/, 'Preview attestation must include the served assetDigest')
  return ready
}

const button = (scope, name) => scope.getByRole('button', {name, exact:true})
const nav = page => page.getByRole('navigation', {name:'Main navigation', exact:true})

async function withReviewFixture(run, {fixture = workspaceFixture(), language = 'en', width = 1600,
  height = 1000, hash = '', storage = {}, intercept = () => false} = {}) {
  const origin = process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL
  const isolated = process.env.JINGDONG_QA_ISOLATED_COMPONENTS === '1' ? require('./isolated-workspace.cjs') : null
  const ready = assertPreviewReady(origin)
  assert.ok(!isolated || !ready, 'Component fixtures cannot attest a served Next build')
  const identity = isolated?.identity ?? await previewIdentity(origin)
  if (!isolated) assertSamePreview(identity, identity, ready?.assetDigest)
  const browser = await chromium.launch({headless:true})
  try {
    const context = await browser.newContext({viewport:{width,height}, serviceWorkers:'block', reducedMotion:'reduce'})
    await context.addInitScript(({language,storage}) => {
      localStorage.setItem('lumio-language', language)
      for (const [key,value] of Object.entries(storage)) {
        if (sessionStorage.getItem(key) === null) sessionStorage.setItem(key,value)
      }
    }, {language,storage})
    const requests = [], errors = []
    context.on('request', request => {
      const url = new URL(request.url())
      if (url.origin === origin && url.pathname.startsWith('/api/')) requests.push({
        method:request.method(), path:url.pathname.slice(4), payload:request.postDataJSON(),
      })
    })
    await context.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort('blockedbyclient')
      if (!url.pathname.startsWith('/api/')) {
        if (!isolated) return route.continue()
        if (url.pathname === '/') return route.fulfill({contentType:'text/html', body:'<!doctype html><html lang="en"><body><div id="root"></div></body></html>'})
        return route.fulfill({status:204, body:''})
      }
      if (await intercept(route,url,fixture)) return
      return fixture.handle(route)
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(`${origin}/${hash ? '#' + hash : ''}`, {waitUntil:'domcontentloaded'})
    async function mountIsolatedWorkspace() {
      if (!isolated) return
      await page.addStyleTag({content:isolated.css})
      await page.addScriptTag({content:isolated.script})
    }
    async function reload() {
      await page.reload({waitUntil:'domcontentloaded'})
      await mountIsolatedWorkspace()
    }
    await mountIsolatedWorkspace()
    await run(page, {fixture,requests,context,origin,reload})
    assert.deepEqual(fixture.unexpected, [])
    assert.deepEqual(errors, [])
    if (!isolated) assertSamePreview(identity, await previewIdentity(origin), ready?.assetDigest)
  } finally { await browser.close() }
}

module.exports = {assertPreviewReady, withReviewFixture, button, nav}
