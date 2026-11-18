const assert = require('node:assert/strict')
const {randomUUID} = require('node:crypto')
const {mkdir, mkdtemp} = require('node:fs/promises')
const {tmpdir} = require('node:os')
const {join, resolve} = require('node:path')
const {chromium} = require('playwright')

// Start tests/browser_profile_fixture.py on a new workspace, then point
// JINGDONG_SCREENS_URL or JINGDONG_PROFILE_QA_URL to the matching frontend.
const title = '数据科学硕士申请 · Personal Statement (离线样例)'
const sections = [
  ['heading1', 'Personal Statement'],
  ['paragraph', 'I first became interested in urban data through a course project about public transit. ' +
    'My group compared published timetables with the routes students actually took to campus.'],
  ['heading2', '从课程项目到研究问题'],
  ['paragraph', '我负责整理公开的公交时刻表，并记录了缺失值和每次修改。' +
    '这个过程让我想进一步学习如何检验数据分析中的假设。'],
  ['bullet', 'Compare weekday and weekend observations.'],
  ['bullet', 'Keep a record of the data sources and their limitations.'],
]
const writingListPath = '/api/writing?limit=20&offset=0'
const button = (scope, name) => scope.getByRole('button', {name, exact: true})

async function readJSON(response) {
  assert.equal(response.ok(), true, `Fixture endpoint returned HTTP ${response.status()}.`)
  const envelope = await response.json()
  assert.equal(envelope.ok, true, 'Fixture endpoint reported a failed operation.')
  return envelope.data
}

async function seedWriting(context, origin) {
  const bootstrap = await context.request.get(`${origin}/api/bootstrap`, {maxRedirects: 0})
  assert.equal(bootstrap.headers()['x-lumio-test-fixture'], 'profile-offline', 'Start a fresh marked profile fixture.')
  const {mode, csrf} = await readJSON(bootstrap)
  assert.equal(mode, 'fixture', 'Capture requires the offline fixture provider.')
  const existing = await readJSON(await context.request.get(`${origin}${writingListPath}`, {maxRedirects: 0}))
  assert.equal(existing.total_count, 0, 'Use a fresh fixture with an empty Writing library.')

  const blocks = sections.map(([type, text]) => ({type, runs: [{text}]}))
  const saved = await readJSON(await context.request.post(`${origin}/api/writing`, {
    maxRedirects: 0,
    headers: {Origin: origin, 'X-CSRF-Token': csrf},
    data: {
      action_id: randomUUID(),
      title,
      text: sections.map(([, text]) => text).join('\n'),
      rich_text: {schema_version: 1, blocks},
    },
  }))
  assert.equal(saved.version, 1)
}

async function capture(origin, destination) {
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({
      viewport: {width: 1440, height: 1000},
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    })
    await seedWriting(context, origin)
    await context.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort('blockedbyclient'))
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    const pageErrors = []
    page.on('pageerror', error => pageErrors.push(error.message))

    const captureFrame = async filename => {
      const path = join(destination, filename)
      await page.screenshot({path, animations: 'disabled'})
      console.log(path)
    }
    const writing = button(page.getByRole('navigation', {name: '主导航'}), '写作')
    const openList = button(page, '我的文稿')
    const list = page.getByRole('dialog', {name: '本地文稿', exact: true})
    const draft = button(list, `${title} · v1`)
    const editor = page.getByRole('textbox', {name: '文稿内容', exact: true})
    const fixtureReady = page.getByRole('main').getByText('离线样例', {exact: true})

    await page.goto(origin)
    await fixtureReady.waitFor()
    await writing.click()
    await openList.click()
    await draft.click()
    await page.getByRole('heading', {name: `${title} · v1`, exact: true}).waitFor()
    await list.waitFor({state: 'hidden'})
    assert.equal(await editor.locator('h1').innerText(), 'Personal Statement')
    assert.equal(await editor.locator('li').count(), 2)
    await captureFrame('writing-wide.png')

    await page.setViewportSize({width: 1280, height: 900})
    await button(page, '问小渡').click()
    const dock = page.getByRole('complementary', {name: '小渡', exact: true})
    await dock.waitFor()
    await dock.getByRole('textbox').waitFor()
    const editorBounds = await editor.boundingBox()
    const dockBounds = await dock.boundingBox()
    assert.ok(editorBounds && dockBounds && editorBounds.x + editorBounds.width <= dockBounds.x,
      'Writing and the assistant must remain visible side by side.')
    await captureFrame('writing-docked.png')

    let failedReads = 0
    await page.route(url => `${url.pathname}${url.search}` === writingListPath, async route => {
      failedReads++
      await route.abort('failed')
    }, {times: 1})
    await page.reload()
    await fixtureReady.waitFor()
    await writing.click()
    await openList.click()
    const error = list.getByRole('alert')
    const retry = button(error, '重新读取')
    await retry.waitFor()
    assert.match(await error.innerText(), /连接中断/)
    assert.equal(failedReads, 1)
    await captureFrame('writing-read-error.png')

    await retry.click()
    await draft.waitFor()
    await error.waitFor({state: 'hidden'})
    await captureFrame('writing-read-recovered.png')
    await draft.click()
    assert.equal(await editor.locator('h1').innerText(), 'Personal Statement')
    assert.deepEqual(pageErrors, [])
  } finally {
    await browser.close()
  }
}

async function main() {
  const origin = process.env.JINGDONG_SCREENS_URL ?? process.env.JINGDONG_PROFILE_QA_URL
  assert.match(origin ?? '', /^http:\/\/127\.0\.0\.1:\d+$/,
    'Set JINGDONG_SCREENS_URL or JINGDONG_PROFILE_QA_URL to the marked loopback fixture frontend.')
  const output = process.argv[2]
  const destination = output ? resolve(output) : await mkdtemp(join(tmpdir(), 'lumio-release-screens-'))
  if (output) await mkdir(destination)
  await capture(origin, destination)
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
