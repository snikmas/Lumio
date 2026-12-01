const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {test} = require('node:test')
const {chromium} = require('playwright')

const origin = process.env.JINGDONG_QA_URL
assert.match(origin ?? '', /^http:\/\/(127\.0\.0\.1|localhost):\d+$/, 'Use an isolated fixture origin.')

function block(type, ...pieces) {
  return {type, runs: pieces.map(piece => typeof piece === 'string' ? {text: piece} : piece)}
}

function content(blocks) {
  return {
    text: blocks.map(item => item.runs.map(run => run.text).join('')).join('\n'),
    rich_text: {schema_version: 1, blocks},
  }
}

const topics = [
  ['数据', 'data'], ['证据', 'evidence'], ['方法', 'methods'], ['比较', 'comparisons'],
  ['试验', 'experiments'], ['范例', 'examples'], ['课程', 'coursework'], ['讨论', 'discussion'],
  ['记录', 'documentation'], ['图表', 'charts'], ['细节', 'details'], ['问题', 'questions'],
]
const markers = topics.map((_, index) => `MARK-${String(index + 1).padStart(2, '0')}`)
const paragraphs = topics.map(([chinese, english], index) => block(
  'paragraph',
  `${markers[index]} ${chinese}。我会在完成每项练习后记录判断过程，并在第二天独立检查理由。` +
  '这份记录会注明参考材料和下一次练习的重点。 ' +
  `In the session on ${english}, I will explain how I reached each conclusion and ` +
  'review the original material before the next session. I will keep each example reproducible.',
))
const first = content([
  block('heading1', 'REVISION-ALPHA 初版学业计划'),
  block('paragraph', '这是一份用于排版检查的双语示例。 ', {text: '明确目标 Bold goals', bold: true},
    ' / ', {text: '学习反思 Italic reflection', italic: true}, '。'),
  block('heading2', '学习方法 Study method'),
  block('bullet', '先收集公开资料。 Collect public reference material.'),
  block('bullet', '再记录来源。 Record the source.'),
  ...paragraphs.slice(0, 6),
  block('heading2', '独立复查 Independent review'),
  block('ordered', '先核对原始材料。 Read the original material.'),
  block('ordered', '再复查结论。 Review the conclusions.'),
  ...paragraphs.slice(6),
  block('heading2', 'ALPHA-FINISH 初版核验完成'),
])
const second = content([
  block('heading1', 'REVISION-BRAVO 二版新内容'),
  block('paragraph', 'The second revision is deliberately different. 第二版内容已经变化。'),
])

async function seed(page, requestPath, method, fields) {
  return page.evaluate(async ({requestPath, method, fields}) => {
    const {data: {csrf}} = await (await fetch('/api/bootstrap')).json()
    const response = await fetch('/api' + requestPath, {
      method,
      headers: {'Content-Type': 'application/json', 'X-CSRF-Token': csrf},
      body: JSON.stringify({action_id: crypto.randomUUID(), ...fields}),
    })
    const payload = await response.json()
    if (!response.ok || !payload.ok) throw Error(JSON.stringify(payload))
    return payload.data
  }, {requestPath, method, fields})
}

async function fixtureContext(browser, viewport, blockedHosts) {
  const context = await browser.newContext({viewport, serviceWorkers: 'block', acceptDownloads: true})
  await context.addInitScript(()=>localStorage.setItem('lumio-language','zh-CN'))
  await context.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin === origin || !['http:', 'https:'].includes(url.protocol)) return route.continue()
    blockedHosts.add(url.host)
    return route.abort()
  })
  const bootstrap = await context.request.get(origin + '/api/bootstrap')
  assert.equal((await bootstrap.json()).data.mode, 'fixture', 'Requires a disposable fixture workspace.')
  return context
}

async function openWriting(page) {
  await page.goto(origin)
  const navigation = page.getByRole('navigation', {name: '主导航'})
  const writing = navigation.getByRole('button', {name: '写作', exact: true})
  if (!(await writing.isVisible())) {
    await page.getByRole('button', {name: '切换侧栏', exact: true}).click()
  }
  await writing.click()
  await page.getByRole('navigation',{name:'Writing sections'}).waitFor()
  await page.getByRole('navigation',{name:'Writing sections'}).getByRole('button',{name:'New draft',exact:true}).click()
}

async function reopen(page, title) {
  await openWriting(page)
  await page.getByRole('button', {name: '我的文稿', exact: true}).click()
  await page.getByRole('button', {name: title + ' · v2', exact: true}).click()
  await page.getByRole('heading', {name: title + ' · v2', exact: true}).waitFor()
  await page.getByRole('textbox', {name: '文稿内容', exact: true}).getByText(/REVISION-BRAVO/).waitFor()
}

function inspectPdf(file, t) {
  let info
  let text
  try {
    info = execFileSync('pdfinfo', [file], {encoding: 'utf8'})
    text = execFileSync('pdftotext', ['-layout', file, '-'], {encoding: 'utf8'})
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    t.diagnostic(`Poppler was unavailable to inspect ${file}`)
    return
  }
  assert.match(info, /^Pages:\s+2$/m)
  const pages = text.split('\f').filter(page => page.trim())
  assert.equal(pages.length, 2)
  assert.match(pages[0], /REVISION-ALPHA\s+初版学业计划/)
  assert.match(pages[1], /ALPHA-FINISH\s+初版核验完成/)
  assert.doesNotMatch(text, /REVISION-BRAVO|二版新内容/)
  assert.deepEqual(text.match(/MARK-\d+/g), markers)
}

async function previewUpload(page, file, name, output) {
  const bytes = await fs.readFile(file)
  const suffix = path.extname(file)
  const filename = `${name}-${suffix.slice(1)}${suffix}`
  const mimeType = suffix === '.pdf' ? 'application/pdf'
    : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  const upload = page.getByRole('button', {name: '上传文档', exact: true})
  if (await upload.getAttribute('aria-expanded') !== 'true') await upload.click()
  await page.locator('input[type=file]').setInputFiles({name: filename, mimeType, buffer: bytes})
  await page.getByRole('button', {name: '保存本地原件', exact: true}).click()
  await page.getByRole('searchbox', {name: '搜索文档'}).fill(filename)

  const preview = page.getByRole('dialog', {name: '文档预览', exact: true})
  const next = preview.getByRole('button', {name: '下一页', exact: true})
  const pages = []
  for (const number of [1, 2]) {
    const received = page.waitForResponse(response => {
      const url = new URL(response.url())
      return /\/api\/documents\/[^/]+\/preview$/.test(url.pathname)
        && url.searchParams.get('page') === String(number)
    })
    if (number === 1) await page.getByRole('button', {name: filename, exact: true}).click()
    else await next.click()
    const response = await received
    assert(response.ok())
    assert.equal(response.headers()['content-type'], 'image/png')
    assert.equal(response.headers()['x-preview-pages'], '2')
    const image = preview.getByRole('img', {name: `${filename}，第 ${number} 页`, exact: true})
    await image.waitFor()
    assert.match(await image.getAttribute('src'), /^blob:/)
    const pixels = await image.evaluate(async element => {
      await element.decode()
      const blob = await fetch(element.currentSrc)
      return Array.from(new Uint8Array(await blob.arrayBuffer()))
    })
    const imageBytes = Buffer.from(pixels)
    assert.equal(imageBytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    pages.push(imageBytes)
    await fs.writeFile(path.join(output, `library-${suffix.slice(1)}-page-${number}.png`), imageBytes)
  }
  assert.notDeepEqual(pages[0], pages[1])
  assert.equal(await next.isDisabled(), true)
  assert.equal(await preview.locator('iframe, embed, object').count(), 0)
  const pending = page.waitForEvent('download')
  await preview.getByRole('link', {name: '下载原件', exact: true}).click()
  const download = await pending
  assert.equal(download.suggestedFilename(), filename)
  assert.deepEqual(await fs.readFile(await download.path()), bytes)
  await preview.getByRole('button', {name: '关闭', exact: true}).click()
  await preview.waitFor({state: 'hidden'})
}

test('Writing downloads and prints the selected two-page bilingual revision', {timeout: 90000}, async t => {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'lumio-writing-print-'))
  t.diagnostic(`Writing evidence: ${output}`)
  const browser = await chromium.launch({headless: true})
  const blockedHosts = new Set()
  try {
    const context = await fixtureContext(browser, {width: 1440, height: 1000}, blockedHosts)
    await context.addInitScript(() => {
      const native = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow')
      Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
        ...native,
        get() {
          const frame = native.get.call(this)
          if (frame && this.title === '打印已保存文稿') {
            frame.print = () => {
              window.writingPrintMarkup = frame.document.documentElement.outerHTML
            }
          }
          return frame
        },
      })
    })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await openWriting(page)
    const title = '双语学习计划 Bilingual Study Plan ' + crypto.randomUUID().slice(0, 8)
    const draft = await seed(page, '/writing', 'POST', {title, ...first})
    const v2 = await seed(page, '/writing/' + draft.draft_id, 'PUT', {expected_version: 1, ...second})
    assert.equal(v2.version, 2)
    await reopen(page, title)
    await page.screenshot({path: path.join(output, 'writing-desktop.png'), animations: 'disabled'})

    await page.getByRole('button', {name: '问小渡', exact: true}).click()
    await page.locator('.assistant-docked').waitFor()
    await page.waitForFunction(() => {
      const panel = document.querySelector('#agent-chat-panel')?.getBoundingClientRect()
      return panel && panel.width > 0 && panel.left >= 0 && Math.abs(panel.right - window.innerWidth) < 1
    })
    const editor = page.getByRole('textbox', {name: '文稿内容', exact: true})
    await editor.click()
    assert.equal(await editor.getAttribute('contenteditable'), 'true')
    await page.screenshot({path: path.join(output, 'writing-docked.png'), animations: 'disabled'})

    for (const width of [390, 320]) {
      const mobile = await fixtureContext(browser, {width, height: 844}, blockedHosts)
      const mobilePage = await mobile.newPage()
      mobilePage.setDefaultTimeout(15000)
      await reopen(mobilePage, title)
      assert(await mobilePage.evaluate(() => document.documentElement.scrollWidth === window.innerWidth))
      await mobilePage.screenshot({path: path.join(output, `writing-mobile-${width}.png`), animations: 'disabled'})
      for (const label of ['历史版本', '本地检查']) {
        const button = mobilePage.getByRole('button', {name: label, exact: true})
        await button.scrollIntoViewIfNeeded()
        const buttonReceivesPointer = await button.evaluate(element => {
          const bounds = element.getBoundingClientRect()
          const target = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
          return element.contains(target)
        })
        assert(buttonReceivesPointer, `${label} has an unobstructed hit target at ${width}px`)
        await button.click()
        await mobilePage.getByRole('dialog', {name: label, exact: true}).waitFor()
        await mobilePage.getByRole('button', {name: '关闭写作面板', exact: true}).click()
      }
      await mobilePage.screenshot({
        path: path.join(output, `writing-mobile-footer-${width}.png`),
        animations: 'disabled',
      })
      await mobile.close()
    }

    await page.locator('summary').filter({hasText: /^导出$/}).click()
    await page.getByRole('combobox', {name: '导出保存版本', exact: true}).selectOption('1')
    const downloads = new Map()
    for (const [label, format] of [['下载 DOCX', 'docx'], ['下载 PDF', 'pdf'], ['下载 TXT', 'txt']]) {
      const downloadEvent = page.waitForEvent('download').catch(() => null)
      const requested = page.waitForResponse(response => {
        const url = new URL(response.url())
        return url.pathname.endsWith('/writing/' + draft.draft_id + '/export')
          && url.searchParams.get('version') === '1' && url.searchParams.get('format') === format
      })
      await page.getByRole('button', {name: label, exact: true}).click()
      const response = await requested
      if (format === 'pdf' && response.status() === 409) {
        await page.getByText(/PDF 暂时无法生成/).waitFor()
        t.diagnostic('The fixture server reported one-click PDF unavailable. Continuing browser print.')
        continue
      }
      assert(response.ok())
      const download = await downloadEvent
      assert(download && download.suggestedFilename().endsWith('-v1.' + format))
      const file = path.join(output, 'v1-download.' + format)
      await download.saveAs(file)
      downloads.set(format, file)
      if (format === 'pdf') inspectPdf(file, t)
      if (format === 'txt') assert.equal(await fs.readFile(file, 'utf8'), first.text)
    }

    await page.getByRole('button', {name: '打印 / 另存为 PDF', exact: true}).click()
    await page.waitForFunction(() => Boolean(window.writingPrintMarkup))
    const markup = await page.evaluate(() => window.writingPrintMarkup)
    assert(markup.includes(title + ' · v1'))
    assert.match(markup, /<h1>REVISION-ALPHA 初版学业计划<\/h1>/)
    assert.doesNotMatch(markup, /REVISION-BRAVO|二版新内容/)
    for (const tag of ['strong', 'em', 'ol', 'ul']) assert(markup.includes(`<${tag}>`))
    await fs.writeFile(path.join(output, 'v1-print.html'), markup)

    // Print exactly the iframe markup passed to the browser's native print call.
    const printer = await context.newPage()
    await printer.setContent('<!doctype html>' + markup, {waitUntil: 'load'})
    await printer.emulateMedia({media: 'print'})
    await printer.evaluate(() => document.fonts.ready)
    const printed = path.join(output, 'v1-client-print.pdf')
    await printer.pdf({path: printed, preferCSSPageSize: true, printBackground: true})
    inspectPdf(printed, t)
    await printer.close()

    await page.getByRole('navigation', {name: '主导航'}).getByRole('button', {name: '文档', exact: true}).click()
    await page.getByRole('heading', {name: '文档库', exact: true}).waitFor()
    const uploadName = 'Synthetic bilingual v1 ' + crypto.randomUUID().slice(0, 8)
    await previewUpload(page, downloads.get('docx'), uploadName, output)
    await previewUpload(page, downloads.get('pdf') ?? printed, uploadName, output)
    assert.deepEqual(errors, [])
    t.diagnostic(`External requests blocked by the browser fixture: ${[...blockedHosts].join(', ') || 'none'}`)
  } finally {
    await browser.close()
  }
})
