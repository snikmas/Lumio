const assert = require('node:assert/strict')
const {after, before, test} = require('node:test')
const {chromium} = require('playwright')

// Run against a fresh loopback workspace started with --provider fixture.
const origin = process.env.JINGDONG_QA_URL
if (!origin || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
  throw Error('Set JINGDONG_QA_URL to an isolated loopback fixture frontend.')
}

let browser
before(async () => { browser = await chromium.launch({headless: true}) })
after(async () => { await browser?.close() })

async function fixturePage(run, viewport = {width: 1440, height: 1000}) {
  const context = await browser.newContext({viewport, reducedMotion: 'reduce'})
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    const boot = await context.request.get(`${origin}/api/bootstrap`)
    assert.ok(boot.ok())
    assert.equal((await boot.json()).data.mode, 'fixture')
    await context.route('**/*', route => route.request().url().startsWith(`${origin}/`)
      ? route.continue()
      : route.abort())
    await page.goto(origin)
    await page.getByText('离线样例', {exact: true}).waitFor()
    await run(page)
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
}

const button = (scope, name) => scope.getByRole('button', {name, exact: true})
const heading = (page, name) => page.getByRole('heading', {name, exact: true})
const nav = (page, name) => button(page.getByRole('navigation', {name: '主导航'}), name)
const textbox = (page, name) => page.getByRole('textbox', {name, exact: true})

async function confirmNavigation(page, activate, accept) {
  const handled = page.waitForEvent('dialog').then(async dialog => {
    const type = dialog.type()
    if (accept) await dialog.accept()
    else await dialog.dismiss()
    assert.equal(type, 'confirm')
  })
  await Promise.all([handled, activate()])
}

async function requireEditorFocus(page, editor, value, caret) {
  await editor.and(page.locator(':focus')).waitFor()
  assert.equal(await editorText(editor), value)
  assert.equal(await editor.evaluate(element => element.isContentEditable
    ? getSelection()?.anchorOffset
    : element.selectionStart), caret)
}

const editorText = editor => editor.evaluate(element => element.isContentEditable ? element.textContent : element.value)

async function setCaret(editor, offset) {
  await editor.evaluate((element, position) => {
    if (element.isContentEditable) {
      const firstText = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()
      if (!firstText) throw Error('Writing editor contains no text for caret placement')
      getSelection().collapse(firstText, position)
    } else {
      element.setSelectionRange(position, position)
    }
  }, offset)
}

async function checkBeforeUnload(page, expected) {
  const blocked = await page.evaluate(() => {
    const event = new Event('beforeunload', {cancelable: true})
    window.dispatchEvent(event)
    return event.defaultPrevented
  })
  assert.equal(blocked, expected)
}

test('Cancelling navigation restores the Profile caret, and cancelling reload keeps the draft', {timeout: 45_000}, async () => fixturePage(async page => {
  await nav(page, '我的资料').click()
  const editor = textbox(page, '学习偏好与个人目标')
  const saved = await editor.inputValue()
  const draft = `Synthetic unsaved preference ${saved}`
  await editor.click()
  await editor.fill(draft)
  await setCaret(editor, 3)
  await checkBeforeUnload(page, true)

  await confirmNavigation(page, () => nav(page, '首页').click(), false)
  await requireEditorFocus(page, editor, draft, 3)
  assert.equal(await nav(page, '我的资料').getAttribute('aria-current'), 'page')

  const reloadDialog = page.waitForEvent('dialog').then(async dialog => {
    const type = dialog.type()
    await dialog.dismiss()
    assert.equal(type, 'beforeunload')
  })
  await Promise.all([reloadDialog, page.evaluate(() => setTimeout(() => location.reload(), 0))])
  assert.equal(await editor.inputValue(), draft)

  await confirmNavigation(page, () => nav(page, '首页').click(), true)
  await nav(page, '我的资料').click()
  assert.equal(await editor.inputValue(), saved)
  await checkBeforeUnload(page, false)
}))

test('Writing cancellation closes mobile navigation, returns the caret, and preserves both fields', {timeout: 45_000}, async () => fixturePage(async page => {
  const menu = button(page, '切换侧栏')
  await menu.click()
  await nav(page, '写作').click()
  const title = textbox(page, '文稿标题')
  const editor = textbox(page, '文稿内容')
  const draft = '合成测试草稿 My application draft.'
  await title.fill('Synthetic unsaved writing')
  await editor.fill(draft)
  await setCaret(editor, 4)
  await checkBeforeUnload(page, true)

  await menu.press('Enter')
  await confirmNavigation(page, () => nav(page, '首页').press('Enter'), false)
  await requireEditorFocus(page, editor, draft, 4)
  assert.equal(await title.inputValue(), 'Synthetic unsaved writing')
  assert.equal(await menu.getAttribute('aria-expanded'), 'false')

  await menu.click()
  await confirmNavigation(page, () => nav(page, '首页').click(), true)
  await menu.click()
  await nav(page, '写作').click()
  assert.equal(await title.inputValue(), '')
  assert.equal(await editorText(editor), '')
  await checkBeforeUnload(page, false)
}, {width: 390, height: 850}))

async function api(page, path, method = 'GET', body) {
  const result = await page.evaluate(async ({path, method, body}) => {
    const boot = (await (await fetch('/api/bootstrap')).json()).data
    const response = await fetch(`/api${path}`, {
      method,
      headers: {'X-CSRF-Token': boot.csrf, 'Content-Type': 'application/json'},
      body: body ? JSON.stringify(body) : undefined,
    })
    return response.json()
  }, {path, method, body})
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.data
}

async function manchesterProgramme(page) {
  const catalogue = await api(page, '/catalogue?limit=100')
  const item = catalogue.entries.find(item => item.kind === 'programme' && item.target.institution.includes('Manchester'))
  assert.ok(item, 'fixture catalogue contains a Manchester programme')
  return item
}

async function seedApplication(page, source_url, intake) {
  const action_id = () => crypto.randomUUID()
  const {session_id} = await api(page, '/chats', 'POST', {action_id: action_id(), title: 'Synthetic navigation fixture'})
  const chatPath = `/chats/${session_id}`
  const run = (view, preparation_operation, args) => api(page, `${chatPath}/actions`, 'POST', {
    action_id: action_id(),
    expected_context: view.context_revision,
    operation: 'preparation',
    preparation_operation,
    arguments: args,
  })
  await run(await api(page, chatPath), 'start', {source_url, intake})
  const review = await api(page, chatPath)
  const {workflow_id, workflow_revision} = review.workflow_summary
  const saved = await run(review, 'save', {workflow_id, workflow_revision})
  assert.equal(saved.result.ok, true, JSON.stringify(saved.result.error))
  return saved.result.data.application_id
}

test('Guide opens Plan with selection intact, then a different Plan row opens its own application', {timeout: 60_000}, async () => fixturePage(async page => {
  const first = await seedApplication(page, 'https://www.manchester.ac.uk/study/undergraduate/courses/2027/00558/bsc-computer-science-and-mathematics/', 'September 2027')
  const second = await seedApplication(page, 'https://www.comp.nus.edu.sg/programmes/ug/cs/', 'AY2027/28')
  assert.ok(first && second && first !== second)

  await page.reload()
  await nav(page, '申请').click()
  const selection = page.getByRole('combobox', {name: '选择申请', exact: true})
  await selection.selectOption(first)
  await heading(page, '下一步').waitFor()

  await button(page, '指南与帮助').click()
  await heading(page, '指南与帮助').waitFor()
  await button(page, '查看下一步').click()
  await heading(page, '我的计划').waitFor()
  const tabs = page.getByRole('group', {name: '申请视图'})
  assert.equal(await button(tabs, '计划与下一步').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.evaluate(() => sessionStorage.getItem('jingdong-application-id')), first)
  await page.locator('.plan-row[data-selected="true"]').getByText('当前申请', {exact: true}).waitFor()

  const plan = await api(page, '/plan')
  const nextApplication = plan.find(item => item.application_id === second)
  assert.ok(nextApplication, 'the second fixture application appears in Plan')
  const {target} = nextApplication
  const row = page.locator('.plan-row[data-selected="false"]').filter({has: heading(page, target.institution)})
  await button(row, '查看申请下一步').click()
  const overview = page.getByRole('region', {name: '已保存申请'})
  await heading(overview, `${target.institution} · ${target.programme}`).waitFor()
  assert.equal(await button(tabs, '申请记录').getAttribute('aria-pressed'), 'true')
  assert.equal(await selection.inputValue(), second)
}))

test('Explore and Saved retain independent query and detail state with a docked assistant', {timeout: 45_000}, async () => fixturePage(async page => {
  const programme = await manchesterProgramme(page)
  await nav(page, '探索').click()
  await button(page, '项目与资助').click()
  const search = page.getByLabel('搜索大学、项目、学科或资助', {exact: true})
  const exploreQuery = 'Manchester'
  const savedQuery = programme.name
  await search.fill(exploreQuery)
  const row = page.locator('.opportunity-row').filter({has: heading(page, programme.name)})
  await row.waitFor()
  if (await button(row, '收藏').count()) await button(row, '收藏').click()
  await button(row, '取消收藏').waitFor()
  await button(row, '加入对比').click()
  await button(row, '查看详情').click()
  const back = button(page, '返回列表')
  await back.waitFor()
  await heading(page, programme.name).waitFor()

  await nav(page, '收藏').click()
  assert.equal(await search.inputValue(), '')
  await search.fill(savedQuery)
  await button(row, '移出对比').waitFor()
  await nav(page, '探索').click()
  await back.waitFor()
  await heading(page, programme.name).waitFor()
  await back.click()
  assert.equal(await search.inputValue(), exploreQuery)

  await nav(page, '收藏').click()
  assert.equal(await search.inputValue(), savedQuery)
  await page.setViewportSize({width: 1280, height: 900})
  const main = page.getByRole('main')
  const undocked = (await main.boundingBox()).width
  await button(page, '问小渡').click()
  await page.locator('.workspace-shell.assistant-docked').waitFor()
  await page.waitForFunction(width => document.querySelector('main').getBoundingClientRect().width < width - 200, undocked)
  assert.equal(await main.evaluate(element => getComputedStyle(element).containerName), 'workspace')
  assert.equal(await search.inputValue(), savedQuery)
  await row.waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
}))

test('Saved retains its note while catalogue context fails and recovers on explicit retry', {timeout: 45_000}, async () => fixturePage(async page => {
  const programme = await manchesterProgramme(page)
  const path = `/saved/${programme.opportunity_id}`
  const bookmarks = await api(page, '/saved')
  const bookmark = bookmarks.find(item => item.opportunity_id === programme.opportunity_id)
    ?? await api(page, path, 'PUT', {action_id: crypto.randomUUID(), expected_revision: 0})
  const note = 'Synthetic shortlist note retained during catalogue failure.'
  await api(page, `${path}/note`, 'PUT', {action_id: crypto.randomUUID(), expected_revision: bookmark.revision, note})

  const catalogueUrl = url => url.pathname === '/api/catalogue'
  let unavailable = true
  await page.route(catalogueUrl, route => unavailable
    ? route.fulfill({status: 503, json: {ok: false, error: {code: 'synthetic_catalogue_failure', message: 'Catalogue unavailable'}}})
    : route.continue())
  await nav(page, '收藏').click()
  const row = page.locator('.opportunity-row').filter({has: heading(page, programme.name)})
  const noteToggle = row.locator('summary').filter({hasText: /^个人备注/})
  const noteEditor = textbox(row, '个人备注')
  const error = page.getByRole('alert').filter({hasText: '暂时无法读取补充目录信息'})
  await error.waitFor()
  await noteToggle.click()
  assert.equal(await noteEditor.inputValue(), note)
  const draft = `${note} Still being edited.`
  await noteEditor.fill(draft)
  await noteToggle.click()
  await noteEditor.waitFor({state: 'hidden'})

  unavailable = false
  const recovered = page.waitForResponse(response => catalogueUrl(new URL(response.url())) && response.ok())
  await button(error, '重试').click()
  await (await recovered).finished()
  await error.waitFor({state: 'hidden'})
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await noteToggle.click()
  assert.equal(await noteEditor.inputValue(), draft)
}))
