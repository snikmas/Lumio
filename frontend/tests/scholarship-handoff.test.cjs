const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const {indexedScholarshipContext} = require('../lib/catalogue-content.ts')
const {createFixture, exercise, viewStorage, indexed, listing} = require('./scholarship-handoff-fixture.cjs')

test('indexed context rejects another award, institution, title, official page or programme', () => {
  assert.equal(indexedScholarshipContext(indexed, listing), listing)
  assert.equal(indexedScholarshipContext(indexed, {...listing, title: listing.title.toUpperCase(), url: listing.url + '/'}).id, listing.id)
  for (const patch of [{opportunity_id: 'other'}, {university_id: 'other'}, {title: 'Other award'}, {url: listing.url + '/other'}]) {
    assert.equal(indexedScholarshipContext(indexed, {...listing, ...patch}), undefined)
  }
  assert.equal(indexedScholarshipContext({...indexed, kind: 'programme'}, listing), undefined)
  assert.equal(indexedScholarshipContext(indexed), undefined)
})

// Mount the real Discovery host, useCatalogueLocation, directory, OpportunityView,
// bookmark/note hooks and display components. HTTP is intercepted in memory;
// no application service or listening port is created or visited.
const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const {Discovery} = require('../components/discovery-workspace.tsx')
  const {useCatalogueViewState} = require('../lib/catalogue-view-state.ts')
  const workspace = {connection: {mode: 'fixture', academic_names: {}}, research: {jobs: []}, chat: null,
    busy: false, uncertain: false, execute: async action => {await action(); return true}}
  function Harness() {
    const [view, update] = useCatalogueViewState('explore')
    return React.createElement(React.Fragment, null,
      React.createElement('nav', {'aria-label': 'Explore sections'}, ...['Universities', 'Scholarships'].map(label =>
        React.createElement('button', {key: label, onClick: () => update({tab: label === 'Universities' ? 'universities' : 'scholarships', selected: null, selectedUniversityId: null, preparing: null})}, label))),
      React.createElement(Discovery, {workspace, onPrepare() {}}))
  }
  createRoot(document.getElementById('root')).render(React.createElement(Harness))
`, path.join(__dirname, 'scholarship-handoff-entry.cjs'))

for (const scenario of [{entry: 'explore', action: 'panel', notes: true}, {entry: 'explore', action: 'row'}, {entry: 'institution'}]) {
  test(`real interactive indexed-award handoff retains context and resets it (${scenario.entry}/${scenario.action ?? 'directory'})`, {timeout: 30000}, async () => {
    const browser = await chromium.launch({headless: true})
    const {fixture, intercept} = createFixture()
    const errors = []
    try {
      const context = await browser.newContext({viewport: {width: 1440, height: 1000}, serviceWorkers: 'block'})
      await context.addInitScript(value => {
        localStorage.setItem('lumio-language', 'en')
        sessionStorage.setItem('lumio-catalogue-view:explore', value)
      }, viewStorage)
      await context.route('**/*', async route => {
        const url = new URL(route.request().url())
        if (url.pathname === '/') return route.fulfill({contentType: 'text/html', body: '<!doctype html><html lang="en"><body><div id="root"></div></body></html>'})
        if (!url.pathname.startsWith('/api/')) return route.fulfill({contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>'})
        if (await intercept(route, url)) return
        return fixture.handle(route)
      })
      const page = await context.newPage()
      page.setDefaultTimeout(4000)
      page.on('pageerror', error => errors.push(error.message))
      await page.goto('https://scholarship-handoff.example.invalid/')
      await page.addStyleTag({content: bundle.css})
      await page.addScriptTag({content: bundle.script})
      await exercise(page, {...scenario, fixture})
      assert.deepEqual(errors, [])
      assert.deepEqual(fixture.unexpected, [])
    } finally {await browser.close()}
  })
}
