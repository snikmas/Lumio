const assert = require('node:assert/strict')
const {readFile} = require('node:fs/promises')
const {test, before, after} = require('node:test')
const {chromium} = require('playwright')

// Run only against a separately started fixture workspace, never the live preview.
// Regression coverage: upload replay, stale selections and slow/recovered reads.
const origin = process.env.JINGDONG_QA_URL
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAFCAIAAAD38zoCAAAAFElEQVR4nGM0TQtmwAaYsIpSVwIAdSoA+Ni1l5sAAAAASUVORK5CYII=', 'base64')
if (!origin || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
  throw new Error('Set JINGDONG_QA_URL to an isolated loopback fixture frontend.')
}
let browser
before(async () => {browser = await chromium.launch({headless: true})})
after(async () => {await browser?.close()})

async function fixturePage(run) {
  const context = await browser.newContext({viewport: {width: 1440, height: 1000}})
  const page = await context.newPage()
  try {
    // Check the safe mode projection before loading the app or any records.
    // Never grant cloud consent in tests.
    const bootstrap = (await (await context.request.get(`${origin}/api/bootstrap`)).json()).data
    assert.equal(bootstrap.mode, 'fixture')
    await page.goto(origin)
    await page.getByText('离线样例', {exact:true}).waitFor()
    await run(page)
  } finally {await context.close()}
}
async function navigate(page, name) {
  if (name === '大学') {
    await page.getByRole('button', {name:'探索', exact:true}).click()
    await page.locator('.manual-research > summary').click()
  } else await page.getByRole('button', {name, exact: true}).click()
}
const uploadButton = page => page.getByRole('button', {name: '保存本地原件', exact: true})
async function chooseFile(page, name) {
  await openUpload(page)
  await page.locator('input[type=file]').setInputFiles({
    name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nSynthetic browser regression only\n%%EOF'),
  })
}
async function openUpload(page) {
  const upload = page.getByRole('button', {name: '上传文档', exact: true})
  if (await upload.getAttribute('aria-expanded') === 'false') await upload.click()
}
async function searchDocuments(page, query) {
  await page.getByRole('searchbox', {name: '搜索文档', exact: true}).fill(query)
  return page.locator('.document-row').filter({hasText: query})
}
const moreActions = row => row.locator('summary').click()
async function workspaceRead(page, path) {
  const response = await page.request.get(`${origin}/api${path}`)
  const result = await response.json()
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.data
}
async function workspaceMutation(page, path, method, fields) {
  return page.evaluate(async ({path, method, fields}) => {
    const {data} = await (await fetch('/api/bootstrap')).json()
    const response = await fetch(`/api${path}`, {
      method,
      headers: {'Content-Type': 'application/json', 'X-CSRF-Token': data.csrf},
      body: JSON.stringify({action_id: crypto.randomUUID(), ...fields}),
    })
    const result = await response.json()
    if (!response.ok || !result.ok) throw new Error(JSON.stringify(result))
    return result.data
  }, {path, method, fields})
}
async function seedDocumentApplication(page) {
  const source_url = 'https://www.manchester.ac.uk/study/undergraduate/courses/2027/00558/bsc-computer-science-and-mathematics/'
  const intake = 'September 2027'
  const existing = (await workspaceRead(page, '/applications')).find(({draft}) =>
    draft.target.candidate_url === source_url && draft.target.intake === intake)
  if (existing) return existing.application_id

  const {session_id} = await workspaceMutation(page, '/chats', 'POST', {title: 'Synthetic document attachment fixture'})
  const chatPath = `/chats/${session_id}`
  const run = async (preparation_operation, args) => {
    const view = await workspaceRead(page, chatPath)
    const {result} = await workspaceMutation(page, `${chatPath}/actions`, 'POST', {
      expected_context: view.context_revision, operation: 'preparation', preparation_operation, arguments: args,
    })
    assert.equal(result.ok, true, JSON.stringify(result.error))
    return result.data
  }
  await run('start', {source_url, intake})
  const {workflow_summary: {workflow_id, workflow_revision}} = await workspaceRead(page, chatPath)
  const {application_id} = await run('save', {workflow_id, workflow_revision})
  assert.ok(application_id, 'fixture must save an application without changing browser selections')
  await page.reload()
  return application_id
}
async function attachApplication(page, row, applicationId) {
  await moreActions(row)
  await row.getByRole('button', {name: '关联到申请', exact: true}).click()
  const dialog = page.getByRole('dialog', {name: '关联到申请', exact: true})
  const choices = dialog.getByLabel('文档关联目标')
  const target = applicationId || await choices.locator('option').nth(1).getAttribute('value')
  assert.ok(target, 'the fixture journey must have a saved application')
  await choices.selectOption(target)
  const label = await choices.locator('option:checked').textContent()
  await dialog.getByRole('button', {name: '确认关联', exact: true}).click()
  await dialog.waitFor({state: 'hidden'})
  return label
}
async function viewLinks(page, row, label) {
  await moreActions(row)
  await row.getByRole('button', {name: '查看关联', exact: true}).click()
  const links = page.getByRole('dialog', {name: '查看关联', exact: true})
  await links.getByText(label, {exact: true}).waitFor()
  await links.getByRole('button', {name: '关闭', exact: true}).click()
}

test('clarification, explicit save, upload, association, download and chat survive reload', {timeout: 60000}, async () => fixturePage(async page => {
  await navigate(page, '大学')
  await page.getByRole('button', {name: '创建准备对话', exact: true}).click()
  await page.locator('input[type=url]').fill('https://www.manchester.ac.uk/study/undergraduate/courses/2027/00558/bsc-computer-science-and-mathematics/')
  await page.getByRole('button', {name: '研究项目要求'}).click()
  await page.locator('.research-result input').fill('September 2027')
  await page.getByRole('button', {name: '确认回答', exact: true}).click()
  await page.getByRole('button', {name: '确认保存申请', exact: true}).click()
  await page.getByRole('button', {name: '查看已保存的申请', exact: true}).click()
  await page.locator('.application-stats').waitFor()
  await navigate(page, '文档')
  const filename = `synthetic-browser-${crypto.randomUUID()}.pdf`
  await chooseFile(page, filename)
  await uploadButton(page).click()
  const row = await searchDocuments(page, filename)
  await row.waitFor()
  assert.equal(await uploadButton(page).isDisabled(), true, 'a confirmed upload must clear the file selection')
  assert.equal(await page.locator('input[type=file]').inputValue(), '')
  await attachApplication(page, row)
  await row.getByText('1 个关联申请', {exact: false}).waitFor()
  await moreActions(row)
  const downloaded = page.waitForEvent('download')
  await row.getByRole('link', {name: '下载原件', exact: true}).click()
  assert.equal((await downloaded).suggestedFilename(), filename)
  await navigate(page, '问小渡')
  await page.locator('#assistant-input').fill('status')
  await navigate(page, '发送消息')
  await page.locator('.assistant-message-agent').first().waitFor()
  await page.reload()
  await navigate(page, '问小渡')
  await page.locator('.assistant-message-agent').first().waitFor()
  await navigate(page, '收起 小渡 助手')
  await navigate(page, '申请')
  await page.locator('.application-stats').waitFor()
}))

test('documents attach to an explicit application without selecting a chat', {timeout: 30000}, async () => fixturePage(async page => {
  const applicationId = await seedDocumentApplication(page)
  await navigate(page, '文档')
  assert.equal(await page.evaluate(() => sessionStorage.getItem('jingdong-chat-id')), null)
  assert.equal(await page.evaluate(() => sessionStorage.getItem('jingdong-application-id')), null)
  const filename = `direct-association-${crypto.randomUUID()}.pdf`
  await chooseFile(page, filename)
  await uploadButton(page).click()
  const row = await searchDocuments(page, filename)
  const label = await attachApplication(page, row, applicationId)
  await viewLinks(page, row, label)
  assert.equal(await page.evaluate(() => sessionStorage.getItem('jingdong-chat-id')), null)
  assert.equal(await page.evaluate(() => sessionStorage.getItem('jingdong-application-id')), null)
  await page.reload()
  await navigate(page, '文档')
  await searchDocuments(page, filename)
  await viewLinks(page, row, label)
  const detail = await workspaceRead(page, `/applications/${applicationId}`)
  assert.ok(detail.documents.some(document => document.filename === filename))
}))

test('verified image preview releases its blob and rename preserves the original download', {timeout: 30000}, async () => fixturePage(async page => {
  await navigate(page, '文档')
  const filename = `synthetic-preview-${crypto.randomUUID()}.png`
  await openUpload(page)
  await page.locator('input[type=file]').setInputFiles({name: filename, mimeType: 'image/png', buffer: png})
  await uploadButton(page).click()
  await searchDocuments(page, filename)
  const original = page.getByRole('button', {name: filename, exact: true})
  await original.click()
  const preview = page.getByRole('dialog', {name: '文档预览', exact: true})
  const image = preview.getByRole('img')
  await image.waitFor()
  const blob = await image.getAttribute('src')
  assert.match(blob, /^blob:/)
  await page.waitForFunction(url => document.querySelector(`img[src="${url}"]`)?.naturalWidth > 0, blob)
  assert.equal(await preview.getByRole('navigation', {name: '预览分页'}).count(), 0)
  await page.keyboard.press('Escape')
  await preview.waitFor({state: 'hidden'})
  await page.waitForFunction(async url => {
    try {await fetch(url); return false} catch {return true}
  }, blob)

  const row = page.locator('.document-row').filter({has: original})
  await moreActions(row)
  await row.getByRole('button', {name: '重命名', exact: true}).click()
  const alias = `合成资料 ${crypto.randomUUID()}`
  const rename = page.getByRole('dialog', {name: '重命名', exact: true})
  await rename.getByLabel('显示名称').fill(alias)
  await rename.getByRole('button', {name: '保存名称', exact: true}).click()
  await rename.waitFor({state: 'hidden'})
  const renamedRow = await searchDocuments(page, alias)
  await renamedRow.waitFor()
  assert.equal(await page.getByRole('navigation', {name: '文档库分页'}).count(), 0)
  await moreActions(renamedRow)
  const downloaded = page.waitForEvent('download')
  await renamedRow.getByRole('link', {name: '下载原件', exact: true}).click()
  const download = await downloaded
  assert.equal(download.suggestedFilename(), filename)
  assert.deepEqual(await readFile(await download.path()), png)
}))

test('a fixed export rename conflict preserves the typed name and retries against the refreshed alias', {timeout: 35000}, async () => fixturePage(async page => {
  const title = `合成冲突文稿 ${crypto.randomUUID()}`
  const {draft_id} = await workspaceMutation(page, '/writing', 'POST', {title, text: 'Synthetic conflict fixture.'})
  const fixed = await workspaceMutation(page, `/writing/${draft_id}/library`, 'POST', {version: 1, format: 'txt'})
  const path = `/documents/${fixed.document_id}/display-name`
  const otherName = `其他标签 ${crypto.randomUUID()}`
  const typedName = `我的标签 ${crypto.randomUUID()}`
  await navigate(page, '文档')
  const matching = await searchDocuments(page, title)
  const exportRow = matching.filter({hasText: '导出文件 · v1 · TXT'})
  await moreActions(exportRow)
  await exportRow.getByRole('button', {name: '重命名', exact: true}).click()
  const rename = page.getByRole('dialog', {name: '重命名', exact: true})
  const input = rename.getByLabel('显示名称')
  await input.fill(typedName)

  await workspaceMutation(page, path, 'PUT', {display_name: otherName, expected_metadata_version: fixed.metadata_version})
  const attemptedVersions = []
  await page.route(`**/api${path}`, route => {
    attemptedVersions.push(route.request().postDataJSON().expected_metadata_version)
    return route.continue()
  })
  await rename.getByRole('button', {name: '保存名称', exact: true}).click()
  await rename.getByText(`当前名称为「${otherName}」。你输入的名称已保留。`, {exact: true}).waitFor()
  assert.equal(await input.inputValue(), typedName)
  assert.deepEqual(attemptedVersions, [fixed.metadata_version])
  await rename.getByRole('button', {name: '确认保存名称', exact: true}).click()
  await rename.waitFor({state: 'hidden'})
  await (await searchDocuments(page, typedName)).waitFor()
  assert.deepEqual(attemptedVersions, [fixed.metadata_version, fixed.metadata_version + 1])
}))

test('preview pages are requested on demand and an unusable page offers the original', {timeout: 30000}, async () => fixturePage(async page => {
  await navigate(page, '文档')
  const filename = `synthetic-preview-pages-${crypto.randomUUID()}.pdf`
  await chooseFile(page, filename)
  await uploadButton(page).click()
  await searchDocuments(page, filename)
  const requested = []
  const literal = '<p>Synthetic plain text · 合成文字</p>'
  await page.route(/\/preview\?page=\d+$/, async route => {
    const number = Number(new URL(route.request().url()).searchParams.get('page'))
    requested.push(number)
    if (number === 1) {
      return route.fulfill({status: 200, contentType: 'image/png', headers: {'X-Preview-Pages': '3'}, body: png})
    }
    if (number === 3) {
      return route.fulfill({status: 200, contentType: 'text/plain; charset=utf-8',
        headers: {'X-Preview-Pages': '3'}, body: literal})
    }
    return route.fulfill({status: 200, contentType: 'text/html', body: '<p>Synthetic unsafe preview payload</p>'})
  })
  await page.getByRole('button', {name: filename, exact: true}).click()
  const preview = page.getByRole('dialog', {name: '文档预览', exact: true})
  await preview.getByRole('img').waitFor()
  assert.deepEqual(requested, [1])
  await preview.getByRole('button', {name: '下一页', exact: true}).click()
  await preview.getByText('此文件暂时无法预览。可下载后用本机应用打开。', {exact: true}).waitFor()
  assert.deepEqual(requested, [1, 2])
  assert.equal(await preview.getByText('Synthetic unsafe preview payload').count(), 0)
  assert.equal(await preview.getByRole('link', {name: '下载原件', exact: true}).count(), 1)
  await preview.getByRole('button', {name: '上一页', exact: true}).click()
  await preview.getByRole('img').waitFor()
  assert.deepEqual(requested, [1, 2, 1])
  await preview.getByRole('button', {name: '下一页', exact: true}).click()
  await preview.getByText('此文件暂时无法预览。可下载后用本机应用打开。', {exact: true}).waitFor()
  await preview.getByRole('button', {name: '下一页', exact: true}).click()
  await preview.getByText(literal, {exact: true}).waitFor()
  assert.deepEqual(requested, [1, 2, 1, 2, 3])
  assert.equal(await preview.locator('pre').textContent(), literal)
}))

test('the library opens the same draft and an attached fixed export keeps the earlier revision', {timeout: 40000}, async () => fixturePage(async page => {
  const applicationId = await seedDocumentApplication(page)
  const title = `合成文稿 ${crypto.randomUUID()}`
  const text = 'Synthetic first revision. 这是第一版。'
  const updated = 'Synthetic second revision. 这是第二版。'
  const draft = await workspaceMutation(page, '/writing', 'POST', {title, text})
  const path = `/writing/${draft.draft_id}`
  const fixed = await workspaceMutation(page, `${path}/library`, 'POST', {version: 1, format: 'txt'})

  await navigate(page, '文档')
  const matching = await searchDocuments(page, title)
  const exportRow = matching.filter({hasText: '导出文件 · v1 · TXT'})
  await attachApplication(page, exportRow, applicationId)
  await exportRow.getByText('1 个关联申请', {exact: false}).waitFor()
  await workspaceMutation(page, path, 'PUT', {expected_version: 1, text: updated})

  await page.reload()
  await navigate(page, '文档')
  await searchDocuments(page, title)
  const draftRow = matching.filter({hasText: '可编辑文稿 · v2'})
  await draftRow.waitFor()
  assert.equal(await matching.count(), 2)
  await exportRow.getByText('1 个关联申请', {exact: false}).waitFor()
  const detail = await workspaceRead(page, `/applications/${applicationId}`)
  assert.ok(detail.documents.some(document => document.document_id === fixed.document_id))
  await moreActions(exportRow)
  const saved = page.waitForEvent('download')
  await exportRow.getByRole('link', {name: '下载此版本', exact: true}).click()
  assert.equal(await readFile(await (await saved).path(), 'utf8'), text)
  await draftRow.getByRole('button', {name: '继续写作', exact: true}).click()
  await page.getByRole('heading', {name: `${title} · v2`, exact: true}).waitFor()
  const editor = page.getByRole('textbox', {name: '文稿内容', exact: true})
  assert.equal(await editor.innerText(), updated)
}))

test('missing or malformed restored selections do not hide saved collections', {timeout: 45000}, async () => fixturePage(async page => {
  for (const missing of ['00000000-0000-4000-8000-000000000000', 'invalid-selection']) {
    await page.evaluate(id => {
      sessionStorage.setItem('jingdong-chat-id', id)
      sessionStorage.setItem('jingdong-application-id', id)
    }, missing)
    await page.reload()
    await navigate(page, '文档')
    await page.locator('.document-row').first().waitFor()
    await page.waitForFunction(() => !sessionStorage.getItem('jingdong-chat-id') && !sessionStorage.getItem('jingdong-application-id'))
    await page.locator('.connection-notice[role=alert]').waitFor({state: 'hidden', timeout: 10000})
  }
}))

test('read failures recover automatically while operation failures remain visible', {timeout: 30000}, async () => fixturePage(async page => {
  let message = 'Synthetic read temporarily unavailable'
  await page.route('**/api/documents', route => route.fulfill({status: 503, json: {ok: false, error: {code: 'temporary_read_failure', message}}}))
  await page.reload()
  await page.getByRole('alert').filter({hasText: 'Synthetic read temporarily unavailable'}).waitFor()
  message = 'Synthetic read still unavailable'
  await page.getByRole('alert').filter({hasText: message}).waitFor({timeout: 10000})
  await page.unroute('**/api/documents')
  await page.getByRole('alert').filter({hasText: message}).waitFor({state: 'hidden', timeout: 10000})
  await page.getByRole('button', {name: '重新读取申请和文档'}).waitFor({state: 'hidden', timeout: 10000})
  await navigate(page, '文档')
  await page.route('**/api/documents', route => route.request().method() === 'POST'
    ? route.fulfill({status: 415, json: {ok: false, error: {code: 'unsupported_document', message: 'Synthetic upload refused'}}})
    : route.continue())
  await chooseFile(page, 'synthetic-refused.pdf')
  await uploadButton(page).click()
  await page.getByRole('alert').filter({hasText: 'Synthetic upload refused'}).waitFor()
  await page.waitForTimeout(4800)
  assert.equal(await page.getByRole('alert').filter({hasText: 'Synthetic upload refused'}).count(), 1)
  assert.notEqual(await page.locator('input[type=file]').inputValue(), '', 'failed upload retains the file for explicit retry')
}))

test('a slow read completes instead of being invalidated by the next poll', {timeout: 30000}, async () => fixturePage(async page => {
  await page.route('**/api/documents', async route => {
    await new Promise(resolve => setTimeout(resolve, 5100))
    await route.continue()
  })
  await page.reload()
  await page.getByText(/^[1-9]\d* 份本地原件$/).waitFor({timeout: 14000})
}))

test('an uncertain upload retry reuses its action and clears the successful file', {timeout: 30000}, async () => fixturePage(async page => {
  await navigate(page, '文档')
  const filename = `synthetic-retry-${crypto.randomUUID()}.pdf`
  const actions = []
  let offline = true
  await page.route('**/api/**', async route => {
    if (route.request().method() === 'POST' && route.request().url().endsWith('/documents')) actions.push(route.request().headers()['x-action-id'])
    if (offline) return route.abort('connectionreset')
    return route.continue()
  })
  await chooseFile(page, filename)
  await uploadButton(page).click()
  await page.getByRole('button', {name: '重试同一请求', exact: true}).waitFor()
  await page.waitForFunction(() => !document.querySelector('.connection-notice[role=status]'))
  offline = false
  await page.waitForTimeout(4800)
  assert.equal(await page.getByRole('button', {name: '重试同一请求', exact: true}).count(), 1, 'a recovered read must not hide an uncertain operation with the same error text')
  await page.getByRole('button', {name: '重新读取记录', exact: true}).click()
  assert.equal(await page.getByRole('button', {name: '重试同一请求', exact: true}).count(), 1, 'manual refresh must retain uncertain operation recovery controls')
  await page.getByRole('button', {name: '重试同一请求', exact: true}).click()
  await (await searchDocuments(page, filename)).waitFor()
  assert.equal(actions.length, 2)
  assert.equal(actions[0], actions[1])
  assert.equal(await page.locator('input[type=file]').inputValue(), '')
  assert.equal(await uploadButton(page).isDisabled(), true)
}))

test('a new chat has no inherited target and keeps its draft through keyboard resize and collapse', {timeout: 30000}, async () => fixturePage(async page => {
  await navigate(page, '问小渡')
  await navigate(page, '开始新对话')
  await page.waitForFunction(() => sessionStorage.getItem('jingdong-chat-id'))
  await page.locator('.assistant-target').getByText('通用咨询', {exact:true}).waitFor()
  await page.locator('#assistant-input').fill('Synthetic unsent draft')
  const divider = page.getByRole('separator', {name: '调整 小渡 对话宽度；方向键调整，Home 最窄，End 最宽'})
  await divider.focus()
  await divider.press('Home')
  assert.equal(await divider.getAttribute('aria-valuenow'), '320')
  await divider.press('ArrowRight')
  assert.equal(await divider.getAttribute('aria-valuenow'), '320')
  await navigate(page, '收起 小渡 助手')
  await navigate(page, '问小渡')
  assert.equal(await page.locator('#assistant-input').inputValue(), 'Synthetic unsent draft')
  await divider.focus()
  await divider.press('End')
  assert.equal(await divider.getAttribute('aria-valuenow'), await divider.getAttribute('aria-valuemax'))
  await page.locator('#assistant-input').press('Escape')
  await navigate(page, '问小渡')
  assert.equal(await page.locator('#assistant-input').inputValue(), 'Synthetic unsent draft')
}))


test('legacy retained task still requires explicit selection after browsing a saved application', {timeout: 45000}, async () => fixturePage(async page => {
  await navigate(page, '大学')
  await navigate(page, '问小渡')
  const previousChat = await page.evaluate(() => sessionStorage.getItem('jingdong-chat-id'))
  await navigate(page, '开始新对话')
  await page.waitForFunction(previous => {
    const selected = sessionStorage.getItem('jingdong-chat-id')
    return selected && selected !== previous
  }, previousChat)
  await navigate(page, '收起 小渡 助手')
  // Simulate an existing pre-queue task through its retained public API. New UI
  // research uses explicit job/artifact saves and is covered by research-jobs.browser.cjs.
  const legacy = await page.evaluate(async () => {
    const id = sessionStorage.getItem('jingdong-chat-id')
    const bootstrap = (await (await fetch('/api/bootstrap')).json()).data
    const chat = (await (await fetch(`/api/chats/${id}`)).json()).data
    return (await fetch(`/api/chats/${id}/actions`, {method:'POST', headers:{'Content-Type':'application/json','X-CSRF-Token':bootstrap.csrf}, body:JSON.stringify({
      action_id:crypto.randomUUID(), expected_context:chat.context_revision, operation:'preparation', preparation_operation:'start',
      arguments:{source_url:'https://www.manchester.ac.uk/study/undergraduate/courses/2027/00558/bsc-computer-science-and-mathematics/',intake:'September 2027'},
    })})).json()
  })
  assert.equal(legacy.ok, true)
  await page.getByRole('button', {name: '确认保存申请', exact: true}).waitFor()
  await navigate(page, '问小渡')
  await page.locator('.assistant-target').getByText(/Manchester/).waitFor()
  await navigate(page, '收起 小渡 助手')
  // Existing fixture applications were created in other chats. Loading one here
  // cannot implicitly choose this independent unsaved task as its preparation.
  await navigate(page, '申请')
  await page.locator('.task-selector select').selectOption({index: 1})
  await page.locator('.application-stats').waitFor()
  await page.getByRole('button', {name: '用于当前助手对话', exact: true}).click()
  await page.getByText('请用上方「更换」明确选择准备任务，再继续准备或保存。已选申请的记录仍可查看。').waitFor()
  await navigate(page, '收起 小渡 助手')
  await navigate(page, '大学')
  const selector = page.locator('.preparation-panel .task-selector select')
  await selector.locator('option[value=""]').waitFor({state: 'attached'})
  assert.equal(await selector.inputValue(), '')
  assert.equal(await page.getByRole('button', {name: '确认保存申请', exact: true}).isDisabled(), true)
  const taskId = await selector.locator('option').nth(1).getAttribute('value')
  await selector.selectOption(taskId)
  await page.waitForFunction(() => !document.querySelector('.preparation-panel .task-selector select option[value=""]'))
  assert.equal(await selector.inputValue(), taskId)
  assert.equal(await page.getByRole('button', {name: '确认保存申请', exact: true}).isDisabled(), false)
}))
