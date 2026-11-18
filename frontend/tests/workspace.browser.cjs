const assert = require('node:assert/strict')
const {test, before, after} = require('node:test')
const {chromium} = require('playwright')

// Run only against a separately started fixture workspace, never the live preview.
// Regression coverage: upload replay, stale selections and slow/recovered reads.
const origin = process.env.JINGDONG_QA_URL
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
  await page.locator('input[type=file]').setInputFiles({
    name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nSynthetic browser regression only\n%%EOF'),
  })
}

test('clarification, explicit save, upload, association, download and chat survive reload', {timeout: 60000}, async () => fixturePage(async page => {
  await navigate(page, '大学')
  await page.getByRole('button', {name: '创建准备对话', exact: true}).click()
  await page.locator('input[type=url]').fill('https://www.manchester.ac.uk/study/undergraduate/courses/2027/00558/bsc-computer-science-and-mathematics/')
  await page.getByRole('button', {name: '研究项目要求'}).click()
  await page.locator('.preparation-result input').fill('September 2027')
  await page.getByRole('button', {name: '确认回答', exact: true}).click()
  await page.getByRole('button', {name: '确认保存申请', exact: true}).click()
  await page.getByRole('button', {name: '查看已保存的申请', exact: true}).click()
  await page.locator('.application-stats').waitFor()
  await navigate(page, '文档')
  const filename = `synthetic-browser-${crypto.randomUUID()}.pdf`
  await chooseFile(page, filename)
  await uploadButton(page).click()
  const row = page.locator('.document-row').filter({hasText: filename})
  await row.waitFor()
  assert.equal(await uploadButton(page).isDisabled(), true, 'a confirmed upload must clear the file selection')
  assert.equal(await page.locator('input[type=file]').inputValue(), '')
  await row.getByRole('button', {name: '关联到所选申请', exact: true}).click()
  await row.getByText('1 个关联申请', {exact: false}).waitFor()
  const downloaded = page.waitForEvent('download')
  await row.getByRole('link', {name: '下载原件', exact: true}).click()
  assert.equal((await downloaded).suggestedFilename(), filename)
  await navigate(page, '打开 Lumio 助手')
  await page.locator('#assistant-input').fill('status')
  await navigate(page, '发送消息')
  await page.locator('.assistant-message-agent').first().waitFor()
  await page.reload()
  await navigate(page, '打开 Lumio 助手')
  await page.locator('.assistant-message-agent').first().waitFor()
  await navigate(page, '收起 Lumio 助手')
  await navigate(page, '申请')
  await page.locator('.application-stats').waitFor()
}))

test('documents attach to an explicit application without selecting a chat', {timeout: 30000}, async () => fixturePage(async page => {
  await navigate(page, '文档')
  assert.equal(await page.evaluate(() => sessionStorage.getItem('jingdong-chat-id')), null)
  const choices = page.getByLabel('文档关联目标')
  const applicationId = await choices.locator('option').nth(1).getAttribute('value')
  assert.ok(applicationId, 'the fixture journey must have a saved application')
  await choices.selectOption(applicationId)
  const filename = `direct-association-${crypto.randomUUID()}.pdf`
  await chooseFile(page, filename)
  await uploadButton(page).click()
  const row = page.locator('.document-row').filter({hasText: filename})
  await row.getByRole('button', {name: '关联到所选申请', exact: true}).click()
  await row.getByText('已关联到所选申请', {exact: true}).waitFor()
  assert.equal(await page.evaluate(() => sessionStorage.getItem('jingdong-chat-id')), null)
  await page.reload()
  await navigate(page, '文档')
  await row.getByText('已关联到所选申请', {exact: true}).waitFor()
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
  await page.locator('.connection-notice[role=alert]').waitFor({state: 'hidden', timeout: 10000})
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
  await navigate(page, '文档')
  await page.locator('.document-row').first().waitFor({timeout: 14000})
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
  await page.locator('.document-row').filter({hasText: filename}).waitFor()
  assert.equal(actions.length, 2)
  assert.equal(actions[0], actions[1])
  assert.equal(await page.locator('input[type=file]').inputValue(), '')
  assert.equal(await uploadButton(page).isDisabled(), true)
}))

test('a new chat has no inherited target and keeps its draft through keyboard resize and collapse', {timeout: 30000}, async () => fixturePage(async page => {
  await navigate(page, '打开 Lumio 助手')
  await navigate(page, '开始新对话')
  await page.locator('#assistant-chat').waitFor()
  await page.waitForFunction(() => document.querySelector('#assistant-chat')?.value)
  await page.locator('.assistant-target').getByText('尚未选择项目', {exact:true}).waitFor()
  await page.locator('#assistant-input').fill('Synthetic unsent draft')
  const divider = page.getByRole('separator', {name: '调整 Lumio 对话宽度；方向键调整，Home 最窄，End 最宽'})
  await divider.focus()
  await divider.press('Home')
  assert.equal(await divider.getAttribute('aria-valuenow'), '320')
  await divider.press('ArrowRight')
  assert.equal(await divider.getAttribute('aria-valuenow'), '320')
  await navigate(page, '收起 Lumio 助手')
  await navigate(page, '打开 Lumio 助手')
  assert.equal(await page.locator('#assistant-input').inputValue(), 'Synthetic unsent draft')
  await divider.focus()
  await divider.press('End')
  assert.equal(await divider.getAttribute('aria-valuenow'), await divider.getAttribute('aria-valuemax'))
  await page.locator('#assistant-input').press('Escape')
  await navigate(page, '打开 Lumio 助手')
  assert.equal(await page.locator('#assistant-input').inputValue(), 'Synthetic unsent draft')
}))


test('legacy retained task still requires explicit selection after browsing a saved application', {timeout: 45000}, async () => fixturePage(async page => {
  await navigate(page, '大学')
  await navigate(page, '打开 Lumio 助手')
  const previousChat = await page.locator('#assistant-chat').inputValue()
  await navigate(page, '开始新对话')
  await page.waitForFunction(previous => {
    const selected = document.querySelector('#assistant-chat')?.value
    return selected && selected !== previous
  }, previousChat)
  await navigate(page, '收起 Lumio 助手')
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
  await navigate(page, '打开 Lumio 助手')
  await page.locator('.assistant-target').getByText(/Manchester/).waitFor()
  await navigate(page, '收起 Lumio 助手')
  // Existing fixture applications were created in other chats. Loading one here
  // cannot implicitly choose this independent unsaved task as its preparation.
  await navigate(page, '申请')
  await page.locator('.task-selector select').selectOption({index: 1})
  await page.locator('.application-stats').waitFor()
  await page.getByRole('button', {name: '用于当前助手对话', exact: true}).click()
  await page.getByText('请用上方「更换」明确选择准备任务，再继续准备或保存。已选申请的记录仍可查看。').waitFor()
  await navigate(page, '收起 Lumio 助手')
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
