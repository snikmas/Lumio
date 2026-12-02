const assert = require('node:assert/strict')
const {readFile} = require('node:fs/promises')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {workspaceFixture, firstApplication, secondApplication} = require('./navigation-catalogue-fixture.cjs')
const origin = process.env.JINGDONG_DOCUMENTS_QA_URL
const options = {skip: !origin, timeout: 45_000}
const button = (view, name) => view.getByRole('button', {name, exact: true})
const nav = (page, name) => name==='文档'?page.getByRole('navigation',{name:'Profile sections'}).getByRole('button',{name:'Documents',exact:true}):button(page.getByRole('navigation', {name: '主导航'}), name)
const original = {entry_type: 'original', document_id: '2a5be909-18bc-4773-8c62-000000000801',
  filename: 'synthetic-original.pdf', display_name: '成绩单原件', version: 1, metadata_version: 1,
  kind: 'transcript', size: 32, application_ids: []}
const exported = {...original, entry_type: 'export', document_id: '2a5be909-18bc-4773-8c62-000000000802',
  filename: 'synthetic-export-v1.txt', display_name: '文稿导出', format: 'txt', draft_id: 'synthetic-draft', draft_version: 1}

async function fixture(run, {entries = [original, exported]} = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}, serviceWorkers: 'block'})
    await context.addInitScript(()=>localStorage.setItem('lumio-language','zh-CN'))
    const documents = structuredClone(entries)
    const records = structuredClone([firstApplication, secondApplication])
    const base = workspaceFixture({applications: records})
    const writes = [], downloads = []
    const failures = new Set(documents.map(item => item.document_id))
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url())
      if (url.origin !== origin) return route.abort()
      if (!url.pathname.startsWith('/api/')) return route.continue()
      const path = url.pathname.slice(4)
      const ok = data => route.fulfill({json: {ok: true, data}})
      if (request.method() === 'GET') {
        if (path === '/documents') return ok(documents)
        if (path === '/library') return ok({entries: documents})
        if (path === '/writing') return ok({entries: [], total_count: 0, next_offset: null})
        if (path.endsWith('/download')) {
          const id = path.split('/')[2]; downloads.push(id)
          if (failures.has(id)) return route.fulfill({status: 404, json: {ok: false, error: {code: 'document_not_found', message: 'Synthetic missing file'}}})
          return route.fulfill({contentType: 'application/octet-stream', body: Buffer.from('Synthetic file bytes')})
        }
        if (path.endsWith('/preview')) return route.fulfill({status: 415, json: {ok: false}})
      } else if (path === '/documents') {
        const document = {...original, document_id: '2a5be909-18bc-4773-8c62-000000000803', filename: decodeURIComponent(request.headers()['x-document-name']), display_name: null}
        documents.push(document); writes.push({path, actionId: request.headers()['x-action-id']})
        return ok(document)
      } else if (/^\/applications\/[^/]+\/documents$/.test(path)) {
        const input = request.postDataJSON(), targetId = path.split('/')[2]
        const record = records.find(item => item.application.application_id === targetId)
        const document = documents.find(item => item.document_id === input.document_id)
        assert.equal(input.expected_application_version, record.application.version)
        assert.equal(input.expected_document_version, document.version)
        document.application_ids.push(targetId); record.documents.push(document); record.application.version++
        writes.push({path, input}); return ok({application_id: targetId})
      }
      return base.handle(route)
    })
    const page = await context.newPage(); page.setDefaultTimeout(8000)
    await page.goto(origin, {waitUntil: 'domcontentloaded', timeout: 60000}); await page.getByText('离线样例', {exact: true}).waitFor()
    await nav(page,'我的资料').click()
    await run(page, {documents, records, writes, downloads, failures})
    assert.deepEqual(base.unexpected, [])
  } finally {await browser.close()}
}

test('original and export downloads preserve the workspace on failure and retry the exact file', options, async () => fixture(async (page, state) => {
  await nav(page, '文档').click()
  for (const item of [original, exported]) {
    const row = page.locator('.document-row').filter({hasText: item.display_name})
    await row.locator('summary').click()
    const label = item.entry_type === 'export' ? '下载此版本' : '下载原件'
    await row.getByRole('link', {name: label, exact: true}).click()
    await row.getByRole('alert').waitFor()
    assert.equal(new URL(page.url()).pathname, '/')
    assert.equal(await page.getByRole('heading', {name: '文档库', exact: true}).count(), 1)
    state.failures.delete(item.document_id)
    const event = page.waitForEvent('download')
    await button(row, '重试下载').click()
    const file = await event
    assert.equal(file.suggestedFilename(), item.filename)
    assert.equal((await readFile(await file.path())).toString(), 'Synthetic file bytes')
    assert.equal(await row.getByRole('alert').count(), 0)
  }
  assert.deepEqual(state.downloads, [original.document_id, original.document_id, exported.document_id, exported.document_id])
}))

test('preview fallback download errors stay beside the download action', options, async () => fixture(async page => {
  await nav(page, '文档').click()
  await button(page, original.display_name).click()
  const dialog = page.getByRole('dialog', {name: '文档预览', exact: true})
  await dialog.getByText('此文件暂时无法预览。可下载后用本机应用打开。', {exact: true}).waitFor()
  await dialog.getByRole('link', {name: '下载原件', exact: true}).click()
  await dialog.getByRole('alert').waitFor()
  assert.equal(new URL(page.url()).pathname, '/')
  assert.equal(await button(dialog, '重试下载').count(), 1)
}))

test('application handoff retains its target through upload and requires explicit association', options, async () => fixture(async (page, state) => {
  await nav(page, '申请').click()
  await button(page, '申请记录').click()
  await page.getByRole('combobox', {name: '选择申请', exact: true}).selectOption(firstApplication.application.application_id)
  await button(page, '上传文档并关联').click()
  const target = page.getByRole('region', {name: '材料关联目标', exact: true})
  await target.waitFor()
  assert.equal(await target.getByText(/MSc Tidal Engineering/).count(), 1)
  await page.locator('input[type=file]').setInputFiles({name: 'synthetic-handoff.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 Synthetic')})
  await button(page, '保存本地原件').click()
  const dialog = page.getByRole('dialog', {name: '关联到申请', exact: true})
  await dialog.waitFor()
  const select = dialog.getByRole('combobox', {name: '文档关联目标', exact: true})
  assert.equal(await select.inputValue(), firstApplication.application.application_id)
  assert.equal(await select.isDisabled(), true)
  assert.deepEqual(state.writes.map(item => item.path), ['/documents'])
  await button(dialog, '确认关联').click()
  await dialog.waitFor({state: 'hidden'})
  assert.equal(state.writes.at(-1).path, `/applications/${firstApplication.application.application_id}/documents`)
  await nav(page, '首页').click(); await nav(page,'我的资料').click(); await nav(page, '文档').click()
  assert.equal(await target.count(), 0, 'ordinary navigation must not restore a consumed target')
}))

test('empty upload controls use Chinese copy and reject an invalid file before posting', options, async () => fixture(async (page, state) => {
  await nav(page, '文档').click(); await button(page, '上传文档').click()
  await page.getByText('尚未选择文件', {exact: true}).waitFor()
  await page.locator('input[type=file]').setInputFiles({name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic')})
  await button(page, '保存本地原件').click()
  await page.getByRole('alert').filter({hasText: '请选择非空的 PDF'}).waitFor()
  assert.equal(state.writes.length, 0)
  await button(page, '开始写作').click()
  await page.getByRole('heading', {name: 'Your writing', exact: true}).waitFor()
}, {entries: []}))
