const {openRecord} = require('./catalogue-navigation.cjs')
const {chinese, names} = require('./academic-labels.cjs')
const assert = require('node:assert/strict')
const {after, before, test} = require('node:test')
const {chromium} = require('playwright')
const {returnFromCampus, universitySearch} = require('./explore-navigation.cjs')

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

async function openWorkspaceGuide(page) {
  await page.locator('.workspace-menu > summary').click()
  await button(page.locator('.workspace-menu'), '指南与帮助').click()
}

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

  await openWorkspaceGuide(page)
  await page.getByRole('tab',{name:'After you apply',exact:true}).click()
  await button(page, 'Open application plan').click()
  await heading(page, '我的计划').waitFor()
  const tabs = page.getByRole('group', {name: '申请视图'})
  assert.equal(await button(tabs, '计划与下一步').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.evaluate(() => sessionStorage.getItem('jingdong-application-id')), first)
  await page.locator('.plan-row[data-selected="true"]').getByText('当前申请', {exact: true}).waitFor()

  const plan = await api(page, '/plan')
  const nextApplication = plan.find(item => item.application_id === second)
  assert.ok(nextApplication, 'the second fixture application appears in Plan')
  const {target} = nextApplication
  const row = page.locator('.plan-row[data-selected="false"]').filter({has: heading(page, chinese(target.institution))})
  await row.getByRole('button', {name: /^查看申请要求与材料/}).click()
  const overview = page.getByRole('region', {name: '已保存申请'})
  await heading(overview, `${chinese(target.institution)} · ${chinese(target.programme)}`).waitFor()
  assert.equal(await button(tabs, '申请记录').getAttribute('aria-pressed'), 'true')
  assert.equal(await selection.inputValue(), second)
}))

test('Explore and Saved retain independent query and detail state with a docked assistant', {timeout: 45_000}, async () => fixturePage(async page => {
  const programme = await manchesterProgramme(page)
  await nav(page, '探索').click()
  const search = universitySearch(page)
  const savedSearch = page.getByRole('textbox', {name: '搜索大学、项目、学科或资助', exact: true})
  const exploreQuery = 'Manchester'
  const savedQuery = programme.name
  await openRecord(page, programme, exploreQuery)
  const detail = page.locator('.opportunity-detail')
  if (await button(detail, '收藏这个条目').count()) await button(detail, '收藏这个条目').click()
  await button(detail, '取消收藏').waitFor()
  await button(detail, '加入对比').click()
  const back = button(page, '返回大学')
  await back.waitFor()
  await heading(page, chinese(programme.name)).waitFor()

  await nav(page, '收藏').press('Enter')
  await page.waitForURL('**/#saved')
  await savedSearch.waitFor({timeout: 15_000})
  assert.equal(await savedSearch.inputValue(), '')
  await savedSearch.fill(savedQuery)
  const savedRow = page.locator('.opportunity-row').filter({has: heading(page, names[programme.name])})
  await button(savedRow, '移出对比').waitFor()
  await nav(page, '探索').press('Enter')
  await back.waitFor()
  await heading(page, chinese(programme.name)).waitFor()
  await back.press('Enter')
  await returnFromCampus(page)
  assert.equal(await search.inputValue(), exploreQuery)

  await nav(page, '收藏').press('Enter')
  await page.waitForURL('**/#saved')
  await savedSearch.waitFor({timeout: 15_000})
  assert.equal(await savedSearch.inputValue(), savedQuery)
  await page.setViewportSize({width: 1280, height: 900})
  const main = page.getByRole('main')
  const undocked = (await main.boundingBox()).width
  await button(page, '问小渡').click()
  await page.locator('.workspace-shell.assistant-docked').waitFor()
  await page.waitForFunction(width => document.querySelector('main').getBoundingClientRect().width < width - 200, undocked)
  assert.equal(await main.evaluate(element => getComputedStyle(element).containerName), 'workspace')
  assert.equal(await savedSearch.inputValue(), savedQuery)
  await savedRow.waitFor()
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
  const row = page.locator('.opportunity-row').filter({has: heading(page, names[programme.name])})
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

test('desktop destinations survive refresh and Back can be cancelled without losing a profile edit', {timeout: 45000}, async () => fixturePage(async page => {
  await nav(page, '文档').click()
  await heading(page, '文档库').waitFor()
  assert.equal(new URL(page.url()).hash, '#documents')
  await page.reload()
  await heading(page, '文档库').waitFor()
  await nav(page, '我的资料').click()
  const field = textbox(page, '学习偏好与个人目标')
  await field.fill('Synthetic navigation edit')
  await confirmNavigation(page, () => page.evaluate(() => history.back()), false)
  await page.waitForURL('**/#profile')
  assert.equal(await field.inputValue(), 'Synthetic navigation edit')
  await confirmNavigation(page, () => page.evaluate(() => history.back()), true)
  await heading(page, '文档库').waitFor()
  await page.goForward()
  await heading(page, '我的资料').waitFor()
  assert.notEqual(await field.inputValue(), 'Synthetic navigation edit')
}))

test('Guide chapters keep their destinations and keyboard navigation on return', {timeout: 45000}, async () => fixturePage(async page => {
  await openWorkspaceGuide(page)
  const topic = name => page.getByRole('tab', {name, exact: true})
  await topic('Before you start').click()
  await button(page, 'Open profile').click()
  await page.getByRole('button',{name:'Edit facts',exact:true}).waitFor()
  await page.goBack()
  await topic('Before you start').waitFor()
  assert.equal(await topic('Before you start').getAttribute('aria-selected'), 'true')
  await topic('Before you start').focus()
  await page.keyboard.press('ArrowRight')
  assert.equal(await topic('Choosing programmes').getAttribute('aria-selected'), 'true')
  await button(page, 'Explore universities').click()
  await page.getByRole('navigation',{name:'Explore sections'}).waitFor()
  await page.goBack()
  await topic('Choosing programmes').waitFor()
  await topic('Choosing programmes').focus()
  await page.keyboard.press('End')
  assert.equal(await topic('After you apply').getAttribute('aria-selected'), 'true')
  await page.keyboard.press('Home')
  assert.equal(await topic('All chapters').getAttribute('aria-selected'), 'true')
  await page.keyboard.press('ArrowLeft')
  assert.equal(await topic('After you apply').getAttribute('aria-selected'), 'true')
}))

test('record fragments survive direct reload and Back/Forward restores each selected record and tab', {timeout: 60000}, async () => fixturePage(async page => {
  const first = await seedApplication(page, 'https://www.manchester.ac.uk/study/undergraduate/courses/2027/00558/bsc-computer-science-and-mathematics/', 'September 2027')
  const second = await seedApplication(page, 'https://www.comp.nus.edu.sg/programmes/ug/cs/', 'AY2027/28')
  await page.goto(`${origin}/#applications/records/${first}`)
  const selection = page.getByRole('combobox', {name: '选择申请', exact: true})
  await page.waitForFunction(id => document.querySelector('select[aria-label="选择申请"]')?.value === id || sessionStorage.getItem('jingdong-application-id') === id, first)
  assert.equal(await selection.inputValue(), first)
  await selection.selectOption(second)
  await page.waitForURL(`**/#applications/records/${second}`)
  await button(page.getByRole('group', {name: '申请视图'}), '计划与下一步').click()
  await page.waitForURL(`**/#applications/plan/${second}`)
  await page.goBack()
  await selection.waitFor()
  assert.equal(await selection.inputValue(), second)
  await page.goBack()
  await page.waitForURL(`**/#applications/records/${first}`)
  assert.equal(await selection.inputValue(), first)
  await page.goForward()
  await page.waitForURL(`**/#applications/records/${second}`)
  assert.equal(await selection.inputValue(), second)
  await page.reload()
  await selection.waitFor()
  assert.equal(await selection.inputValue(), second)
  // UUIDs are case insensitive at the API boundary; use the canonical record
  // ID for client-side equality checks as well.
  await page.goto(`${origin}/#applications/records/${second.toUpperCase()}`)
  await heading(page.getByRole('region', {name: '已保存申请'}), '下一步').waitFor()
  assert.equal(await selection.inputValue(), second)
}))

test('cancelled dirty Forward and Back preserve history after another accepted navigation', {timeout: 45000}, async () => fixturePage(async page => {
  await nav(page, '我的资料').click()
  await nav(page, '文档').click()
  await page.goBack()
  const field = textbox(page, '学习偏好与个人目标')
  await field.fill('Synthetic cancelled forward')
  await confirmNavigation(page, () => page.evaluate(() => history.forward()), false)
  await page.waitForURL('**/#profile')
  assert.equal(await field.inputValue(), 'Synthetic cancelled forward')
  await confirmNavigation(page, () => nav(page, '探索').click(), true)
  await heading(page, '探索').waitFor()
  await page.goBack()
  await field.fill('Synthetic cancelled back after branch')
  await confirmNavigation(page, () => page.evaluate(() => history.back()), false)
  await page.waitForURL('**/#profile')
  assert.equal(await field.inputValue(), 'Synthetic cancelled back after branch')
  await confirmNavigation(page, () => page.evaluate(() => history.forward()), true)
  await heading(page, '探索').waitFor()
  await page.goBack()
  assert.notEqual(await field.inputValue(), 'Synthetic cancelled back after branch')
}))

test('Writing fragment returns to its Documents origin and guards dirty same-page history', {timeout: 45000}, async () => fixturePage(async page => {
  const title = `Synthetic shell writing ${crypto.randomUUID()}`
  const draft = await api(page, '/writing', 'POST', {action_id: crypto.randomUUID(), title, text: 'Synthetic saved writing body.'})
  await nav(page, '文档').click()
  const row = page.locator('.document-row').filter({hasText: title})
  await button(row, '继续写作').click()
  await heading(page, `${title} · v1`).waitFor()
  await page.waitForURL(`**/#writing/${draft.draft_id}`)
  await textbox(page, '文稿内容').focus()
  await page.goBack()
  await heading(page, '文档库').waitFor()
  await page.getByRole('main').and(page.locator(':focus')).waitFor()
  await page.keyboard.press('Tab')
  assert.equal(await page.locator(':focus').getAttribute('aria-label'), '截止提醒')
  await page.goForward()
  await heading(page, `${title} · v1`).waitFor()
  await page.reload()
  await heading(page, `${title} · v1`).waitFor()
  await page.goto(`${origin}/#writing/${draft.draft_id.toUpperCase()}`)
  await heading(page, `${title} · v1`).waitFor()
  await button(page, '新文稿').click()
  await page.waitForURL('**/#writing')
  const body = textbox(page, '文稿内容')
  await textbox(page, '文稿标题').fill('Synthetic unsaved replacement')
  await body.fill('Synthetic unsaved body retained on Back.')
  await confirmNavigation(page, () => page.evaluate(() => history.back()), false)
  await page.waitForURL('**/#writing')
  assert.equal(await editorText(body), 'Synthetic unsaved body retained on Back.')
  await confirmNavigation(page, () => page.evaluate(() => history.back()), true)
  await heading(page, `${title} · v1`).waitFor()
  await page.goForward()
  assert.equal(await textbox(page, '文稿标题').inputValue(), '')
  assert.equal(await editorText(body), '')
}))

test('fragment parsing ignores unsupported IDs and destinations without requesting a malformed record', {timeout: 30000}, async () => fixturePage(async page => {
  const requests = []
  page.on('request', request => requests.push(new URL(request.url()).pathname))
  await page.goto(`${origin}/#applications/records/not-a-record`)
  await heading(page, '我的申请').waitFor()
  const selection = page.getByRole('combobox', {name: '选择申请', exact: true})
  await selection.waitFor()
  assert.equal(await selection.inputValue(), '')
  await page.goto(`${origin}/#writing/%2F..%2Fprivate`)
  await heading(page, '写作').waitFor()
  await textbox(page, '文稿标题').waitFor()
  await page.goto(`${origin}/#unsupported-destination`)
  await nav(page, '首页').and(page.locator('[aria-current="page"]')).waitFor()
  assert.ok(!requests.some(path => path.includes('not-a-record') || path.includes('private')))
}))
