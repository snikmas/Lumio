const assert = require('node:assert/strict')
const path = require('node:path')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')

const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const {Documents} = require('../components/documents-workspace.tsx')
  const {ProfileDocuments} = require('../components/profile-documents.tsx')
  const workspace = {
    applications: [], documents: [], busy: false, uncertain: false,
    async execute(run) {
      try {
        await run()
        window.result = 'saved'
      } catch (error) { window.result = error.code || error.message }
    },
  }
  const component = location.search === '?profile'
    ? React.createElement(ProfileDocuments, {
        workspace, profile: {version: 1, documents: []}, onProfile() {}, reloading: false,
      })
    : React.createElement(Documents, {workspace, openDraft() {}})
  createRoot(document.getElementById('root')).render(component)
`, path.join(__dirname, 'upload-recovery-entry.cjs'))

const file = {name: 'synthetic-private.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF example')}
const button = (page, name) => page.getByRole('button', {name, exact: true})

for (const [view, locale, width] of [['documents', 'en', 1440], ['profile', 'zh-CN', 390]]) {
  test(`${view} reuses only the interrupted upload after a reload`, async () => {
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({viewport: {width, height: 900}})
      page.setDefaultTimeout(6000)
      const writes = [], links = [], errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.route('**/*', route => {
        const request = route.request()
        const url = new URL(request.url())
        assert.equal(url.origin, 'https://upload.example.invalid')
        const ok = data => route.fulfill({json: {ok: true, data}})
        if (url.pathname === '/') return route.fulfill({
          contentType: 'text/html', body: `<!doctype html><html lang="${locale}"><div id="root"></div></html>`,
        })
        if (url.pathname === '/api/bootstrap') return ok({mode: 'fixture', route: 'fixture', csrf: 'synthetic'})
        if (url.pathname === '/api/library') return ok({entries: []})
        if (url.pathname.startsWith('/illustrations/')) return route.fulfill({status: 204, body: ''})
        if (url.pathname === '/api/documents') {
          assert.equal(request.method(), 'POST')
          const id = request.headers()['x-action-id']
          writes.push(id)
          if (writes.length === 1) return route.abort('connectionreset')
          return ok({document_id: id, filename: file.name, kind: 'other', version: 1, size: file.buffer.length})
        }
        if (url.pathname === '/api/profile/documents') {
          links.push(request.postDataJSON().document_id)
          return ok({version: 2, documents: [], fields: {
            education: '', background: '', degree_goal: null, subject_goal: '', destinations: [],
            intake_goal: '', study_preferences: '', budget: null,
          }})
        }
        assert.fail('Unexpected request ' + url.pathname)
      })
      async function submit(upload, result) {
        await page.goto(`https://upload.example.invalid/?${view}`)
        await page.addStyleTag({content: bundle.css})
        await page.addScriptTag({content: bundle.script})
        if (view === 'documents') await button(page, 'Upload document').click()
        await page.locator('input[type=file]').setInputFiles(upload)
        await button(page, view === 'documents' ? 'Save original locally' : '上传并关联资料').click()
        await page.waitForFunction(() => window.result)
        assert.equal(await page.evaluate(() => window.result), result)
      }
      await submit(file, 'outcome_unknown')
      const retained = await page.evaluate(() => Object.entries(sessionStorage))
      assert.equal(retained.length, 1)
      assert.match(retained[0][0], /^lumio-upload:[a-f0-9]{64}$/)
      assert.equal(retained[0][1], writes[0])
      await submit({...file, buffer: Buffer.from('%PDF changed')}, 'saved')
      assert.notEqual(writes[1], writes[0])
      await submit(file, 'saved')
      assert.equal(writes[2], writes[0])
      assert.equal(await page.evaluate(() => sessionStorage.length), 0)
      await submit(file, 'saved')
      assert.notEqual(writes[3], writes[0])
      assert.deepEqual(links, view === 'profile' ? writes.slice(1) : [])
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })
}
