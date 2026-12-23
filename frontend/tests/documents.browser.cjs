const assert = require('node:assert/strict')
const {readFile} = require('node:fs/promises')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {workspaceFixture, firstApplication, secondApplication} = require('./navigation-catalogue-fixture.cjs')
const english = require('../lib/messages.en.json')
const origin = process.env.JINGDONG_DOCUMENTS_QA_URL
const options = {skip: !origin, timeout: 45_000}
const button = (view, name) => view.getByRole('button', {name, exact: true})
const nav = (page, name, language = 'zh-CN') => {
  const en = language === 'en'
  if (name === '文档') return page.getByRole('region', {name: en ? 'Documents' : '文档', exact: true})
    .getByRole('button', {name: en ? /^(View|Add document)$/ : /^(查看|添加文档)$/})
  const labels = en ? {'首页': 'Home', '我的资料': 'Profile', '申请': 'My applications'} : {'申请': '查看我的申请'}
  return button(page.getByRole('navigation', {name: en ? 'Main navigation' : '主导航'}), labels[name] || name)
}
const uploadInput = page => page.locator('#document-upload input[type=file]')
const original = {entry_type: 'original', document_id: '2a5be909-18bc-4773-8c62-000000000801',
  filename: 'synthetic-original.pdf', display_name: '成绩单原件', version: 1, metadata_version: 1,
  kind: 'transcript', size: 32, application_ids: []}
const exported = {...original, entry_type: 'export', document_id: '2a5be909-18bc-4773-8c62-000000000802',
  filename: 'synthetic-export-v1.txt', display_name: '文稿导出', format: 'txt', draft_id: 'synthetic-draft', draft_version: 1}

async function fixture(run, {entries = [original, exported], language = 'zh-CN', home = false, retainedChat = false} = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}, serviceWorkers: 'block', reducedMotion: 'reduce'})
    const chatId = '2a5be909-18bc-4773-8c62-000000000899'
    await context.addInitScript(({language, retainedChat, chatId, applicationId}) => {
      localStorage.setItem('lumio-language', language)
      if (retainedChat) {
        for (const storage of [localStorage, sessionStorage]) {
          storage.setItem('jingdong-chat-id', chatId)
          storage.setItem('jingdong-application-id', applicationId)
        }
      }
    }, {language, retainedChat, chatId, applicationId: firstApplication.application.application_id})
    const documents = structuredClone(entries)
    const records = structuredClone([firstApplication, secondApplication])
    const base = workspaceFixture({applications: records})
    const writes = [], downloads = [], uploadReceipts = new Map()
    const state = {documents, records, writes, downloads, base, libraryFailures: 0, libraryGate: null, uploadGate: null, unknownUpload: false}
    const copy = source => language === 'en' ? english[source] || source : source
    const chat = {session_id: chatId, title: 'Synthetic retained A', route: 'fixture', status: 'idle',
      reservation: false, selected_application_id: firstApplication.application.application_id,
      workflow_selection_required: false, context_revision: 'retained-A-1', cloud_consent: true, consent_revision: 1,
      workflow_summary: null, workflows: [], messages: [], preparation: null, actions: [], pending: [], error_code: null}
    const failures = new Set(documents.map(item => item.document_id))
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url())
      if (url.origin !== origin) return route.abort()
      if (!url.pathname.startsWith('/api/')) return route.continue()
      const path = url.pathname.slice(4)
      const ok = data => route.fulfill({json: {ok: true, data}})
      if (request.method() === 'GET') {
        if (path === '/applications') return ok(records.map(record => record.application))
        if (retainedChat && path === '/chats') return ok([chat])
        if (retainedChat && path === `/chats/${chatId}`) return ok(chat)
        if (retainedChat && path === `/chats/${chatId}/research-jobs`) return ok({jobs: [], limit: 50, has_more: false})
        if (path === '/documents') return ok(documents)
        if (path === '/library') {
          if (state.libraryGate) await state.libraryGate
          if (state.libraryFailures > 0) {
            state.libraryFailures--
            return route.fulfill({status: 503, json: {ok: false, error: {code: 'fixture_read_error', message: 'Synthetic library read failure'}}})
          }
          return ok({entries: documents})
        }
        if (path === '/writing') return ok({entries: [], total_count: 0, next_offset: null})
        if (path.endsWith('/download')) {
          const id = path.split('/')[2]; downloads.push(id)
          if (failures.has(id)) return route.fulfill({status: 404, json: {ok: false, error: {code: 'document_not_found', message: 'Synthetic missing file'}}})
          return route.fulfill({contentType: 'application/octet-stream', body: Buffer.from('Synthetic file bytes')})
        }
        if (path.endsWith('/preview')) return route.fulfill({status: 415, json: {ok: false}})
      } else if (path === '/documents') {
        const actionId = request.headers()['x-action-id']
        const filename = decodeURIComponent(request.headers()['x-document-name'])
        writes.push({path, actionId, filename, kind: request.headers()['x-document-kind'], bytes: request.postDataBuffer()})
        if (state.uploadGate) await state.uploadGate
        let document = uploadReceipts.get(actionId)
        if (!document) {
          document = {...original, document_id: `2a5be909-18bc-4773-8c62-${String(900 + uploadReceipts.size).padStart(12, '0')}`,
            filename, display_name: null, application_ids: [], kind: request.headers()['x-document-kind']}
          uploadReceipts.set(actionId, document)
          documents.push(document)
        }
        if (state.unknownUpload) {
          state.unknownUpload = false
          return route.abort('connectionreset')
        }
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
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(origin, {waitUntil: 'domcontentloaded', timeout: 60000})
    await page.getByRole('combobox', {name: language === 'en' ? 'Active application' : '当前申请', exact: true}).waitFor()
    assert.ok(base.requests.some(request => request.path === '/bootstrap'))
    await button(page, language === 'en' ? 'Minimize Wren' : '收起 小渡 助手').click()
    if (!home) await nav(page, '我的资料', language).click()
    await run(page, {...state, failures, copy, controls: state, chat})
    assert.deepEqual(base.unexpected, [])
    assert.deepEqual(errors, [])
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
  await uploadInput(page).setInputFiles({name: 'synthetic-handoff.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 Synthetic')})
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

for (const language of ['en', 'zh-CN']) for (const width of [390, 1440]) {
  test(`empty upload controls reject invalid and empty files before posting (${language}, ${width}px)`, options, async () => fixture(async (page, state) => {
    const {copy} = state, en = language === 'en'
    await page.setViewportSize({width, height: 780})
    await nav(page, '文档', language).click()
    await page.getByRole('heading', {name: en ? 'Your library is empty' : '文档库为空', exact: true}).waitFor()
    await button(page, copy('上传文档')).click()
    await page.getByText(copy('尚未选择文件'), {exact: true}).waitFor()
    const input = uploadInput(page)
    const save = button(page, copy('保存本地原件'))
    assert.ok(await save.isDisabled())
    await input.setInputFiles({name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic')})
    await save.click()
    await page.getByRole('alert').filter({hasText: en ? 'TXT files aren’t supported.' : '不支持 TXT 文件。'}).waitFor()
    await input.setInputFiles({name: 'empty.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(0)})
    await save.click()
    await page.getByRole('alert').filter({hasText: en ? 'This file is empty.' : '文件为空。'}).waitFor()
    assert.equal(state.writes.length, 0)
    await button(page, copy('开始写作')).click()
    await page.getByRole('heading', {name: en ? 'Statements' : '申请文稿', exact: true}).waitFor()
    assert.equal(state.writes.length, 0)
  }, {entries: [], language}))
}

async function chooserIsVisible(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const geometry = await uploadInput(page).evaluate(input => {
    const box = input.parentElement.getBoundingClientRect()
    const top = document.querySelector('main .topbar').getBoundingClientRect().bottom
    const chrome = [...document.querySelectorAll('.sidebar, .workspace-shell > button[aria-controls="agent-chat-panel"]')]
      .map(node => node.getBoundingClientRect()).filter(rect => rect.width && rect.height && rect.top > 0)
    const bottom = innerWidth <= 700 ? Math.min(innerHeight, ...chrome.map(rect => rect.top)) : innerHeight
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    return {focused: input === document.activeElement, top: box.top, bottom: box.bottom,
      clearTop: top, clearBottom: bottom, hit: hit === input || input.parentElement.contains(hit)}
  })
  assert.equal(geometry.focused, true)
  assert.ok(geometry.top - 5 >= geometry.clearTop - 1, JSON.stringify(geometry))
  assert.ok(geometry.bottom + 5 <= geometry.clearBottom + 1, JSON.stringify(geometry))
  assert.equal(geometry.hit, true, JSON.stringify(geometry))
}

const populatedLibrary = Array.from({length: 18}, (_, index) => ({...original,
  document_id: `2a5be909-18bc-4773-8c62-${String(1000 + index).padStart(12, '0')}`,
  filename: `synthetic-${index + 1}.pdf`, display_name: `合成文档 ${index + 1}`, application_ids: []}))
const pdf = {name: 'synthetic-selected.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 Synthetic only')}

for (const viewport of [{width: 390, height: 780}, {width: 320, height: 640}]) {
  for (const entries of [[], populatedLibrary]) {
    test(`upload opens before ${entries.length} files, focuses once and returns to the trigger after pointer or keyboard activation at ${viewport.width}px`, options, async () => fixture(async (page, state) => {
      await page.setViewportSize(viewport)
      await nav(page, '文档').click()
      const trigger = button(page, '上传文档')
      assert.equal(await trigger.count(), 1)
      for (const activate of [() => trigger.click(), () => trigger.press('Enter')]) {
        assert.equal(await trigger.getAttribute('aria-expanded'), 'false')
        await activate()
        assert.equal(await trigger.getAttribute('aria-expanded'), 'true')
        assert.equal(await page.locator('button[aria-controls="document-upload"]').count(), 1)
        const input = uploadInput(page)
        await chooserIsVisible(page)
        assert.equal(await input.count(), 1)
        await input.evaluate(node => node.dispatchEvent(new Event('cancel', {bubbles: true})))
        assert.equal(await input.count(), 1, 'native picker cancellation must leave the form open')
        assert.deepEqual(state.writes, [])
        await page.keyboard.press('Tab')
        assert.equal(await page.getByRole('combobox', {name: '文档类型', exact: true}).evaluate(node => node === document.activeElement), true)
        await page.keyboard.press('Shift+Tab')
        await chooserIsVisible(page)
        await activate()
        assert.equal(await input.count(), 1, 'a second activation must not toggle away selected work')
        await button(page, '取消上传').click()
        assert.equal(await input.count(), 0)
        assert.equal(await trigger.evaluate(node => node === document.activeElement), true)
      }
      await button(page, '上传文档').click()
      await chooserIsVisible(page)
      assert.deepEqual(state.writes, [])
    }, {entries}))
  }
}

for (const language of ['en', 'zh-CN']) {
  test(`Today B keeps its file, target and retained chat A through library failures and explicit link (${language})`, options, async () => fixture(async (page, state) => {
    const {copy, controls} = state
    const current = page.getByRole('combobox', {name: language === 'en' ? 'Active application' : '当前申请', exact: true})
    await current.selectOption({label: await current.locator('option').filter({hasText: 'MSc Materials Design'}).innerText()})
    await page.setViewportSize({width: 390, height: 780})
    controls.libraryFailures = 1
    const knowledge = page.getByRole('region', {name: language === 'en' ? 'Knowledge library' : '资料库', exact: true})
    await button(knowledge, copy('文档')).click()
    const target = page.getByRole('region', {name: copy('材料关联目标'), exact: true})
    await target.getByText(/MSc Materials Design/).waitFor()
    await page.getByRole('alert').filter({hasText: copy('无法读取文档库。')}).waitFor()
    await chooserIsVisible(page)
    assert.match(await target.innerText(), /September 2027|2027/)
    await button(page, copy('重新读取文档库')).click()
    await page.getByRole('alert').filter({hasText: copy('无法读取文档库。')}).waitFor({state: 'hidden'})
    await button(page, language === 'en' ? 'Cancel upload' : '取消上传').click()
    const headingTrigger = button(page, copy('上传文档'))
    assert.equal(await headingTrigger.evaluate(node => node === document.activeElement), true)
    assert.equal(await target.isVisible(), true)
    await headingTrigger.click()
    const input = uploadInput(page)
    await input.setInputFiles(pdf)
    const kind = page.getByRole('combobox', {name: copy('文档类型'), exact: true})
    await kind.selectOption('transcript')
    controls.libraryFailures = 1
    await kind.focus()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.getByRole('alert').filter({hasText: copy('无法读取文档库。')}).waitFor()
    assert.equal(await input.evaluate(node => node.files[0]?.name), pdf.name)
    assert.equal(await kind.inputValue(), 'transcript')
    assert.equal(await kind.evaluate(node => node === document.activeElement), true, 'refresh must not reclaim focus')
    await button(page, copy('重新读取文档库')).click()
    await page.getByRole('alert').filter({hasText: copy('无法读取文档库。')}).waitFor({state: 'hidden'})
    assert.equal(await input.evaluate(node => node.files[0]?.name), pdf.name)
    assert.match(await target.innerText(), /MSc Materials Design/)
    await button(page, copy('保存本地原件')).click()
    const dialog = page.getByRole('dialog', {name: copy('关联到申请'), exact: true})
    await dialog.waitFor()
    const select = dialog.getByRole('combobox', {name: copy('文档关联目标'), exact: true})
    assert.equal(await select.inputValue(), secondApplication.application.application_id)
    assert.equal(await select.isDisabled(), true)
    assert.equal(await dialog.evaluate(node => node.contains(document.activeElement)), true)
    assert.deepEqual(state.writes.map(item => item.path), ['/documents'])
    await button(dialog, copy('关闭')).click()
    assert.equal(state.writes.length, 1, 'closing the association must not link the stored file')
    const row = page.locator('.document-row').filter({hasText: pdf.name})
    await button(row, copy('关联到此申请')).click()
    await button(dialog, copy('确认关联')).click()
    await dialog.waitFor({state: 'hidden'})
    assert.deepEqual(state.writes.map(item => item.path), ['/documents', `/applications/${secondApplication.application.application_id}/documents`])
    assert.equal(state.chat.selected_application_id, firstApplication.application.application_id)
    assert.equal(state.chat.cloud_consent, true)
    assert.deepEqual(state.base.requests.filter(item => item.method !== 'GET'), [], 'handoff, retry and upload cannot mutate chat A')
    await button(page, copy('切换侧栏')).click()
    await nav(page, '首页', language).click()
    await page.setViewportSize({width: 1440, height: 1000})
    await nav(page, '我的资料', language).click()
    await nav(page, '文档', language).click()
    await page.getByRole('heading', {name: copy('文档库'), exact: true}).waitFor()
    assert.equal(await target.count(), 0, 'ordinary Documents navigation must not restore consumed B')
    assert.equal(await uploadInput(page).count(), 0)
  }, {entries: populatedLibrary, language, home: true, retainedChat: true}))
}

test('pending and uncertain uploads cannot be cancelled or replayed with a new identity', options, async () => fixture(async (page, state) => {
  await nav(page, '文档').click()
  await button(page, '上传文档').click()
  const input = uploadInput(page)
  await input.setInputFiles(pdf)
  let release
  state.controls.uploadGate = new Promise(resolve => {release = resolve})
  state.controls.unknownUpload = true
  try {
    const request = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/documents')
    await button(page, '保存本地原件').click()
    await request
    await page.waitForFunction(() => document.querySelector('#document-upload button[type=button]')?.disabled)
    assert.equal(await button(page, '取消上传').isDisabled(), true)
    assert.equal(await input.isDisabled(), true)
    await page.locator('#document-upload').evaluate(form => form.requestSubmit())
    assert.equal(state.writes.length, 1)
  } finally {release()}
  await page.getByRole('button', {name: '重试同一请求', exact: true}).waitFor()
  assert.equal(await button(page, '取消上传').isDisabled(), true)
  assert.equal(await input.evaluate(node => node.files[0]?.name), pdf.name)
  assert.equal(state.writes.length, 1)
  await button(page, '重试同一请求').click()
  await page.getByRole('status').filter({hasText: '原件已保存。'}).waitFor()
  await page.waitForFunction(() => !document.querySelector('#document-upload button[type=button]')?.disabled)
  assert.equal(state.writes.length, 2)
  assert.equal(state.writes[0].actionId, state.writes[1].actionId)
  assert.deepEqual(state.writes[0].bytes, state.writes[1].bytes)
  assert.equal(state.documents.filter(item => item.filename === pdf.name).length, 1)
  await button(page, '取消上传').click()
  assert.equal(await input.count(), 0)
  assert.equal(await button(page, '上传文档').evaluate(node => node === document.activeElement), true)
}))

test('a removed scoped application stays unavailable instead of linking to another record', options, async () => fixture(async (page, state) => {
  await nav(page, '申请').click()
  await button(page, '申请记录').click()
  await page.getByRole('combobox', {name: '选择申请', exact: true}).selectOption(secondApplication.application.application_id)
  await button(page, '上传文档并关联').click()
  await uploadInput(page).setInputFiles(pdf)
  state.records.splice(1, 1)
  await button(page, '保存本地原件').click()
  const dialog = page.getByRole('dialog', {name: '关联到申请', exact: true})
  await dialog.getByRole('alert').filter({hasText: '原申请暂时无法读取'}).waitFor()
  assert.equal(await button(dialog, '确认关联').isDisabled(), true)
  assert.deepEqual(state.writes.map(item => item.path), ['/documents'])
  await button(dialog, '关闭').click()
  await page.getByRole('region', {name: '材料关联目标', exact: true}).getByText('原申请暂时无法读取', {exact: true}).waitFor()
  assert.equal(state.documents.filter(item => item.filename === pdf.name).length, 1)
}))

test('document source stays a desktop sidebar and moves before files in a dock-narrowed container', options, async () => fixture(async page => {
  await nav(page, '文档').click()
  await button(page, '上传文档').click()
  const positions = () => uploadInput(page).evaluate(input => {
    const source = input.closest('aside').getBoundingClientRect(), library = document.querySelector('[aria-label="文档列表"]').getBoundingClientRect()
    return {source: {x: source.x, y: source.y, bottom: source.bottom}, library: {x: library.x, y: library.y}}
  })
  const desktop = await positions()
  assert.ok(desktop.source.x > desktop.library.x, JSON.stringify(desktop))
  await page.setViewportSize({width: 1200, height: 1000})
  await button(page, '打开小渡').click()
  await page.waitForFunction(() => document.querySelector('#agent-chat-panel')?.getAttribute('aria-hidden') === 'false')
  const narrow = await positions()
  assert.ok(narrow.source.bottom <= narrow.library.y, JSON.stringify(narrow))
  assert.equal(await uploadInput(page).count(), 1)
}, {entries: populatedLibrary}))

test('scoped loading never hides or remounts the selected upload form', options, async () => fixture(async (page, state) => {
  await nav(page, '申请').click()
  await button(page, '申请记录').click()
  await page.getByRole('combobox', {name: '选择申请', exact: true}).selectOption(secondApplication.application.application_id)
  let release
  state.controls.libraryGate = new Promise(resolve => {release = resolve})
  try {
    await button(page, '上传文档并关联').click()
    await page.getByRole('status').filter({hasText: '正在读取文档库…'}).waitFor()
    const target = page.getByRole('region', {name: '材料关联目标', exact: true})
    await target.getByText(/MSc Materials Design/).waitFor()
    await chooserIsVisible(page)
    const input = uploadInput(page)
    await input.setInputFiles(pdf)
    await page.getByRole('combobox', {name: '文档类型', exact: true}).selectOption('transcript')
    release()
    await page.getByRole('status').filter({hasText: '正在读取文档库…'}).waitFor({state: 'hidden'})
    assert.equal(await input.evaluate(node => node.files[0]?.name), pdf.name)
    assert.equal(await page.getByRole('combobox', {name: '文档类型', exact: true}).inputValue(), 'transcript')
    await button(page, '取消上传').click()
    assert.equal(await target.count(), 1)
    assert.deepEqual(state.writes, [])
  } finally {release()}
}, {entries: populatedLibrary}))

for (const language of ['en','zh-CN']) {
  test(`same-name uploads retain distinct references through linking · ${language}`, options, async () => {
    const second = {...original, document_id:'2a5be909-18bc-4773-8c62-000000000803'}
    await fixture(async page => {
      await nav(page, '文档', language).click()
      for (const file of [original, second]) {
        const reference = '#' + file.document_id.slice(-8)
        const row = page.locator('.document-row').filter({hasText:reference})
        await row.locator('summary').click()
        await button(row, language === 'en' ? english['关联到申请'] : '关联到申请').click()
        const dialog = page.getByRole('dialog')
        await dialog.getByText(reference,{exact:false}).waitFor()
        await button(dialog, language === 'en' ? english['关闭'] : '关闭').click()
      }
      await nav(page,'我的资料',language).click()
      const files=page.getByRole('region',{name:language==='en'?'Documents':'文档',exact:true})
      for (const file of [original,second]) {
        await files.getByRole('link',{name:new RegExp('#'+file.document_id.slice(-8))}).waitFor()
      }
    }, {entries:[original,second], language})
  })
}
