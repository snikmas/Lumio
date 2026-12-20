const test = require('node:test')
const assert = require('node:assert/strict')
const {chromium} = require('playwright')
const {assertPreviewReady} = require('./review-preview.cjs')
const {createFixture, exercise, viewStorage} = require('./scholarship-handoff-fixture.cjs')
const origin = process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL

// Parent-run only, after applying the reviewed source to the existing instance.
for (const scenario of [{entry: 'explore', action: 'panel', notes: true}, {entry: 'explore', action: 'row'}, {entry: 'institution'}]) {
  test(`served indexed scholarship keeps reviewed context (${scenario.entry}/${scenario.action ?? 'directory'})`, {skip: !origin, timeout: 45000}, async () => {
    assertPreviewReady(origin)
    const browser = await chromium.launch({headless: true})
    const {fixture, intercept} = createFixture()
    const errors = []
    try {
      const context = await browser.newContext({viewport: {width: 1600, height: 1000}, serviceWorkers: 'block', reducedMotion: 'reduce'})
      await context.addInitScript(value => {
        localStorage.setItem('lumio-language', 'en')
        localStorage.setItem('lumio-welcome', 'dismissed')
        sessionStorage.setItem('lumio-catalogue-view:explore', value)
      }, viewStorage)
      await context.route('**/*', async route => {
        const url = new URL(route.request().url())
        if (url.origin !== origin) return route.abort('blockedbyclient')
        if (!url.pathname.startsWith('/api/')) return route.continue()
        if (await intercept(route, url)) return
        return fixture.handle(route)
      })
      const page = await context.newPage()
      page.setDefaultTimeout(8000)
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(origin + '/#explore/scholarships', {waitUntil: 'domcontentloaded'})
      await exercise(page, {...scenario, fixture})
      assert.deepEqual(errors, [])
      assert.deepEqual(fixture.unexpected, [])
    } finally {await browser.close()}
  })
}
