const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const {test, before, after} = require('node:test')
const {chromium} = require('playwright')
const origin = process.env.JINGDONG_QA_URL
if (!origin || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw Error('Use an isolated fixture origin')
let browser
before(async () => {browser = await chromium.launch({headless: true})})
after(async () => {await browser?.close()})

const editor = page => page.getByRole('textbox', {name: '文稿内容', exact: true})
const button = (page, name) => page.getByRole('button', {name, exact: true})
const heading = (page, name) => page.getByRole('heading', {name, exact: true})
const editorText = page => editor(page).evaluate(node => node.innerText)
const openWriting = async page => {
  await button(page.getByRole('navigation', {name: '主导航'}), '写作').click()
  await page.getByRole('navigation',{name:'Writing sections'}).waitFor()
  await button(page.getByRole('navigation',{name:'Writing sections'}),'New draft').click()
}

async function run(fn) {
  const context = await browser.newContext({viewport: {width: 1440, height: 1000}})
  await context.addInitScript(()=>localStorage.setItem('lumio-language','zh-CN'))
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  try {
    const bootstrap = (await (await context.request.get(`${origin}/api/bootstrap`)).json()).data
    assert.equal(bootstrap.mode, 'fixture', 'Never run Writing tests against private/live data')
    await page.goto(origin)
    await openWriting(page)
    await fn(page)
  } finally {await context.close()}
}

async function request(page, path, method = 'GET', body) {
  return page.evaluate(async ({path, method, body}) => {
    const bootstrap = (await (await fetch('/api/bootstrap')).json()).data
    const response = await fetch('/api' + path, {
      method, headers: {'X-CSRF-Token': bootstrap.csrf, 'Content-Type': 'application/json'},
      ...(body ? {body: JSON.stringify(body)} : {}),
    })
    const envelope = await response.json()
    if (!response.ok || !envelope.ok) throw Error(JSON.stringify(envelope))
    return envelope.data
  }, {path, method, body})
}

async function draftByTitle(page, title) {
  const saved = (await request(page, '/writing')).entries.find(item => item.title === title)
  return request(page, `/writing/${saved.draft_id}`)
}

async function create(page, title, text) {
  await page.getByRole('textbox', {name: '文稿标题', exact: true}).fill(title)
  await editor(page).fill(text)
  await button(page, '保存原稿').click()
  await heading(page, `${title} · v1`).waitFor()
}

async function openChecks(page) {
  await page.getByRole('tab',{name:'Review',exact:true}).click()
  await button(page, '获取本地结构反馈与格式建议').click()
  return page.getByRole('region', {name: '本地反馈与建议预览'})
}

async function download(page, name) {
  const event = page.waitForEvent('download')
  await button(page, name).click()
  const file = await event
  return {name: file.suggestedFilename(), bytes: await fs.readFile(await file.path())}
}

test('Writing reopens retained versions and exports the chosen saved version', {timeout: 60000}, async () => run(async page => {
  const title = 'Synthetic writing ' + crypto.randomUUID()
  const text = '  我的动机来自一门课程。  \n\n\nI built a project and will verify its results.  '
  const cleaned = '我的动机来自一门课程。\n\nI built a project and will verify its results.'
  await create(page, title, text)
  const review = await openChecks(page)
  await review.waitFor()
  assert.equal(await review.getByTestId('writing-comparison').locator('pre').first().textContent(), text)
  assert.equal(await review.getByTestId('writing-comparison').locator('pre').last().textContent(), cleaned)
  await button(page, '接受格式建议并保存新版本').click()
  await page.getByText('这份格式建议已接受，版本记录已保留。', {exact: true}).waitFor()
  await heading(page, `${title} · v2`).waitFor()
  const detail = await draftByTitle(page, title)
  assert.equal(detail.original.text, text)
  assert.equal(detail.proposal.feedback.model_used, false)

  await page.locator('summary').filter({hasText: /^导出$/}).click()
  const version = page.getByRole('combobox', {name: '导出保存版本', exact: true})
  for (const [number, expected] of [[1, text], [2, cleaned]]) {
    await version.selectOption(String(number))
    const file = await download(page, '下载 TXT')
    assert.match(file.name, new RegExp(`-v${number}\\.txt$`))
    assert.equal(file.bytes.toString('utf8'), expected)
  }
  await version.selectOption('1')
  const docx = await download(page, '下载 DOCX')
  assert.match(docx.name, /-v1\.docx$/)
  assert.equal(docx.bytes.subarray(0, 2).toString(), 'PK')
  await button(page, '存入文档库').click()
  await page.getByText('v1 的 DOCX 已存入文档库。', {exact: true}).waitFor()
  const library = (await request(page, '/library')).entries
  assert.ok(library.some(entry => entry.entry_type === 'export' && entry.draft_id === detail.draft_id &&
    entry.draft_version === 1 && entry.format === 'docx'))

  await page.addInitScript(() => {
    if (window === window.top) return
    window.print = () => {
      window.top.__writingPrint = {title: document.title, content: document.querySelector('article')?.textContent}
    }
  })
  await button(page, '打印 / 另存为 PDF').click()
  await page.waitForFunction(() => Boolean(window.__writingPrint))
  const printed = await page.evaluate(() => window.__writingPrint)
  assert.equal(printed.title, `${title} · v1`)
  assert.match(printed.content, /I built a project/)
  assert.match(printed.content, /我的动机来自一门课程/)

  await page.reload()
  await openWriting(page)
  await button(page, '我的文稿').click()
  await button(page, `${title} · v2`).click()
  await heading(page, `${title} · v2`).waitFor()
  await button(page, '历史版本').click()
  for (const [number, expected] of [[1, detail.original], [2, detail]]) {
    await page.getByRole('combobox', {name: '查看历史版本', exact: true}).selectOption(String(number))
    await heading(page, `历史版本 v${number} · 只读`).waitFor()
    assert.deepEqual(await page.getByTestId('writing-history').locator('p').allTextContents(), expected.text.split('\n'))
  }
}))

test('Writing conflict preserves editor and prevents stale acceptance', {timeout: 60000}, async () => run(async page => {
  const title = 'Synthetic stale writing ' + crypto.randomUUID()
  const text = '  Original true account.  '
  const corrected = 'Corrected true account from another tab.'
  await create(page, title, text)
  await (await openChecks(page)).waitFor()
  const saved = await draftByTitle(page, title)
  await request(page, `/writing/${saved.draft_id}`, 'PUT', {action_id: crypto.randomUUID(), expected_version: 1, text: corrected})
  await button(page, '接受格式建议并保存新版本').click()
  await page.getByText('先回到文稿处理保存冲突。', {exact: true}).waitFor()
  assert.equal(await editorText(page), text)
  assert.equal((await request(page, `/writing/${saved.draft_id}`)).text, corrected)
  await button(page, '读取最新保存稿，保留编辑文字').click()
  await heading(page, `${title} · v2`).waitFor()
  assert.equal(await editorText(page), text)
  await button(page, '使用已读取的保存稿').click()
  assert.equal(await editorText(page), corrected)
  await openChecks(page)
  await page.getByText('没有可自动整理的格式变化。可依据自查问题手动修订。', {exact: true}).waitFor()
  assert.equal(await button(page, '接受格式建议并保存新版本').isDisabled(), true)
  await button(page, '拒绝这份建议').click()
  await page.getByText('这份建议已拒绝，文稿保持原样。', {exact: true}).waitFor()
  const retained = await request(page, `/writing/${saved.draft_id}`)
  assert.equal(retained.version, 2)
  assert.equal(retained.text, corrected)
  assert.equal(retained.original.text, text)
}))

test('Writing unsaved edits require explicit navigation discard', {timeout: 45000}, async () => run(async page => {
  await page.getByRole('textbox', {name: '文稿标题', exact: true}).fill('Synthetic uncommitted draft')
  await editor(page).fill('Keep these unsaved true words.')
  page.once('dialog', dialog => dialog.dismiss())
  await button(page.getByRole('navigation', {name: '主导航'}), '首页').click()
  assert.equal(await editorText(page), 'Keep these unsaved true words.')
  page.once('dialog', dialog => dialog.accept())
  await button(page.getByRole('navigation', {name: '主导航'}), '首页').click()
  await editor(page).waitFor({state: 'detached'})
}))

test('Writing replay preserves body edits made while a first save is uncertain', {timeout: 45000}, async () => run(async page => {
  const title = 'Synthetic first-save replay ' + crypto.randomUUID()
  const titleInput = page.getByRole('textbox', {name: '文稿标题', exact: true})
  const original = 'The original received by the local service.'
  const newer = 'The newer text still in the editor.'
  const attempts = []
  let firstCommitted = false
  await page.route('**/api/writing', async route => {
    if (route.request().method() !== 'POST') return route.continue()
    attempts.push(route.request().postDataJSON().action_id)
    if (attempts.length > 1) return route.continue()
    firstCommitted = (await route.fetch()).ok()
    await route.abort('failed')
  })
  await titleInput.fill(title)
  await editor(page).fill(original)
  await button(page, '保存原稿').click()
  const retry = button(page, '重试同一请求')
  await retry.waitFor()
  assert.equal(firstCommitted, true)
  assert.equal(await titleInput.isDisabled(), true)
  await editor(page).fill(newer)
  await retry.click()
  await heading(page, `${title} · v1`).waitFor()
  assert.equal(attempts.length, 2)
  assert.equal(attempts[0], attempts[1])
  assert.equal(await editorText(page), newer)
  assert.equal((await draftByTitle(page, title)).text, original)
}))

test('Writing ignores an older next-page response after returning to page zero', {timeout: 60000}, async () => run(async page => {
  const prefix = 'Synthetic pagination ' + crypto.randomUUID()
  for (let i = 0; i < 21; i++) {
    await request(page, '/writing', 'POST', {action_id: crypto.randomUUID(), title: `${prefix} ${i}`, text: 'Synthetic pagination draft.'})
  }
  await page.reload()
  await openWriting(page)
  await button(page, '我的文稿').click()
  const list = page.getByRole('region', {name: '本地文稿'})
  await button(list, `${prefix} 20 · v1`).waitFor()
  let release, started, delivered
  const held = new Promise(resolve => release = resolve)
  const intercepted = new Promise(resolve => started = resolve)
  const completed = new Promise(resolve => delivered = resolve)
  await page.route('**/api/writing?limit=20&offset=20', async route => {
    const response = await route.fetch()
    started()
    await held
    await route.fulfill({response})
    delivered()
  })
  try {
    await button(list, '下一页').click()
    await intercepted
    const newest = `${prefix} newest`
    await request(page, '/writing', 'POST', {action_id: crypto.randomUUID(), title: newest, text: 'Newest saved draft.'})
    await button(list, '上一页').click()
    await button(list, `${newest} · v1`).waitFor()
    release()
    await completed
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await button(list, '上一页').isDisabled(), true)
    assert.equal(await button(list, `${newest} · v1`).count(), 1)
    const expected = (await request(page, '/writing?limit=20&offset=0')).entries.map(item => `${item.title} · v${item.version}`)
    assert.deepEqual(await list.locator('ul button').allTextContents(), expected)
  } finally {
    release()
    await page.unroute('**/api/writing?limit=20&offset=20')
  }
}))

test('Writing saves formatting-only edits, supports undo and paste, and retains accepted styles', {timeout: 60000}, async () => run(async page => {
  const title = 'Synthetic rich writing ' + crypto.randomUUID()
  await create(page, title, '  我的研究 Research  ')
  await editor(page).evaluate(element => {
    element.focus()
    const range = document.createRange()
    range.selectNodeContents(element.querySelector('p') ?? element)
    const cursor = document.getSelection()
    cursor.removeAllRanges()
    cursor.addRange(range)
  })
  await button(page, '加粗').click()
  await editor(page).locator('b, strong').waitFor()
  await button(page, '撤销').click()
  assert.equal(await editor(page).locator('b, strong').count(), 0)
  await button(page, '重做').click()
  await editor(page).locator('b, strong').waitFor()
  await page.getByRole('combobox',{name:'段落样式'}).selectOption('heading1')
  await editor(page).locator('h1 b, h1 strong').waitFor()
  await button(page, '保存新修订').click()
  await heading(page, `${title} · v2`).waitFor()
  const saved = await draftByTitle(page, title)
  assert.equal(saved.original.text, saved.text)
  assert.equal(saved.rich_text.blocks[0].type, 'heading1')
  assert.ok(saved.rich_text.blocks[0].runs.some(run => run.bold))

  await (await openChecks(page)).waitFor()
  await button(page, '接受格式建议并保存新版本').click()
  await page.getByText('这份格式建议已接受，版本记录已保留。', {exact: true}).waitFor()
  await heading(page, `${title} · v3`).waitFor()
  assert.equal(await editor(page).locator('h1 strong').textContent(), '我的研究 Research')

  await editor(page).evaluate(element => {
    element.focus()
    const range = document.createRange()
    range.selectNodeContents(element)
    const cursor = document.getSelection()
    cursor.removeAllRanges()
    cursor.addRange(range)
    const clipboard = new DataTransfer()
    clipboard.setData('text/plain', '真实项目\nEnglish note\n第二项')
    clipboard.setData('text/html', '<h2>真实项目</h2><ol><li><em>English note</em></li><li>第二项</li></ol><script>BAD_CONTENT</script>')
    element.dispatchEvent(new ClipboardEvent('paste', {bubbles: true, cancelable: true, clipboardData: clipboard}))
  })
  await editor(page).locator('h2').waitFor()
  assert.equal(await editor(page).locator('ol em').textContent(), 'English note')
  assert.doesNotMatch(await editorText(page), /BAD_CONTENT/)
  await button(page, '保存新修订').click()
  await heading(page, `${title} · v4`).waitFor()
  const final = await draftByTitle(page, title)
  assert.deepEqual(final.rich_text.blocks.map(block => block.type), ['heading2', 'ordered', 'ordered'],
    await editor(page).evaluate(element => element.innerHTML))
  assert.equal(final.text, '真实项目\nEnglish note\n第二项')
}))

test('Writing keeps a browser-nested list and its surrounding heading runs', {timeout: 45000}, async () => run(async page => {
  const title = 'Synthetic nested writing ' + crypto.randomUUID()
  await page.getByRole('textbox', {name: '文稿标题', exact: true}).fill(title)
  await editor(page).evaluate(element => {
    const heading = document.createElement('h1')
    const wrapper = document.createElement('span')
    const list = document.createElement('ol')
    list.innerHTML = '<li><em>First list item</em></li><li>第二项</li>'
    wrapper.append(list)
    heading.append('研究开头', wrapper, 'Research close')
    element.replaceChildren(heading)
    element.dispatchEvent(new InputEvent('input', {bubbles: true}))
  })
  await button(page, '保存原稿').click()
  await heading(page, `${title} · v1`).waitFor()
  const {text, rich_text} = await draftByTitle(page, title)
  assert.equal(text, '研究开头\nFirst list item\n第二项\nResearch close')
  assert.deepEqual(rich_text.blocks, [
    {type: 'heading1', runs: [{text: '研究开头'}]},
    {type: 'ordered', runs: [{text: 'First list item', italic: true}]},
    {type: 'ordered', runs: [{text: '第二项'}]},
    {type: 'heading1', runs: [{text: 'Research close'}]},
  ])
}))

test('Writing IME finishes Chinese input before save and stays editable with assistant docked', {timeout: 60000}, async () => run(async page => {
  const title = 'Synthetic IME ' + crypto.randomUUID()
  await button(page, '打开小渡').click()
  await page.locator('.workspace-shell.assistant-docked').waitFor()
  await page.getByRole('textbox', {name: '文稿标题', exact: true}).fill(title)
  await editor(page).focus()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', {text: '中', selectionStart: 1, selectionEnd: 1})
  assert.equal(await button(page, '保存原稿').isDisabled(), true)
  await cdp.send('Input.insertText', {text: '中文写作'})
  await page.keyboard.insertText(' / English')
  await button(page, '保存原稿').click()
  await heading(page, `${title} · v1`).waitFor()
  assert.equal((await draftByTitle(page, title)).text, '中文写作 / English')
  const bounds = await editor(page).boundingBox()
  assert.ok(bounds.width > 280)

  await button(page, '收起 小渡 助手').click()
  await page.setViewportSize({width: 320, height: 900})
  const exportSummary = page.locator('summary').filter({hasText: /^导出$/})
  await exportSummary.click()
  const options = page.getByRole('combobox', {name: '导出保存版本', exact: true})
  const exportBounds = await options.boundingBox()
  assert.ok(exportBounds.x >= 0 && exportBounds.x + exportBounds.width <= 320)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  await options.focus()
  await page.keyboard.press('Escape')
  await options.waitFor({state: 'hidden'})
  assert.equal(await exportSummary.evaluate(element => element === document.activeElement), true)
}))

test('Writing explains missing save fields and keeps the empty body cue out of saved text', {timeout: 60000}, async () => run(async page => {
  const titleInput = page.getByRole('textbox', {name: '文稿标题', exact: true})
  const save = button(page, '保存原稿')
  await page.getByText('填写文稿标题并输入正文后，即可保存原稿。', {exact: true}).waitFor()
  await page.getByText('写下第一句话，或粘贴已有文稿…', {exact: true}).waitFor()
  const title = 'Synthetic save guidance ' + crypto.randomUUID()
  await titleInput.fill(title)
  await page.getByText('请在下方输入正文后保存。', {exact: true}).waitFor()
  assert.equal(await save.isDisabled(), true)
  await editor(page).fill('Synthetic body kept separate from the empty cue.')
  assert.equal(await page.getByText('写下第一句话，或粘贴已有文稿…', {exact: true}).count(), 0)
  assert.equal(await save.isEnabled(), true)
  await editor(page).fill('x'.repeat(20001))
  await page.getByText('正文超出 20000 字符，请至少减少 1 个字符。', {exact: true}).waitFor()
  assert.equal(await save.isDisabled(), true)
  await editor(page).fill('Synthetic body kept separate from the empty cue.')
  await save.click()
  await heading(page, `${title} · v1`).waitFor()
  assert.equal((await draftByTitle(page, title)).text, 'Synthetic body kept separate from the empty cue.')
  await page.getByText('当前版本已保存；修改正文后可保存新修订。', {exact: true}).waitFor()
}))

test('Writing draft-library failure has a visible retry that preserves the current editor', {timeout: 60000}, async () => run(async page => {
  await button(page.getByRole('navigation', {name: '主导航'}), '首页').click()
  let fail = true
  await page.route('**/api/writing?limit=20&offset=0', route => fail
    ? route.fulfill({status: 503, json: {ok: false, error: {code: 'writing_storage_error', message: 'Synthetic draft library unavailable'}}})
    : route.continue())
  await openWriting(page)
  await page.getByText('暂时无法读取我的文稿。当前编辑内容已保留，请检查本地服务后重试。', {exact: true}).waitFor()
  const title = 'Synthetic retained editor'
  const text = 'Synthetic unsaved words survive the library retry.'
  await page.getByRole('textbox', {name: '文稿标题', exact: true}).fill(title)
  await editor(page).fill(text)
  fail = false
  await button(page, '重新读取我的文稿').click()
  await button(page, '重新读取我的文稿').waitFor({state: 'hidden'})
  assert.equal(await page.getByRole('textbox', {name: '文稿标题', exact: true}).inputValue(), title)
  assert.equal(await editorText(page), text)
  assert.equal(await button(page, '保存原稿').isEnabled(), true)
  await button(page, '放弃未保存编辑').click()
}))
