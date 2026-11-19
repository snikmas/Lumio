const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {institution, degree, workspaceFixture} = require('./navigation-catalogue-fixture.cjs')
const {universityMedia} = require('../lib/university-media.ts')

// API calls are intercepted; campus images are existing public local assets.
const origin = process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL
const options = {skip: !origin, timeout: 60_000}
const knownId = '63aeb941-3434-54bd-9add-4cd60040b76b'
const campus = {...institution, university_id: knownId, name: 'The University of Manchester', name_zh: '曼彻斯特大学'}
const media = universityMedia[knownId]

async function withPhotos(run, {failedImage = false, unknown = false} = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless: true})
  const fixture = workspaceFixture()
  const university = unknown ? institution : campus
  const errors = []
  try {
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}, reducedMotion: 'reduce'})
    await context.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort('blockedbyclient')
      if (url.pathname === media.image && failedImage) return route.abort('failed')
      if (url.pathname === '/api/catalogue/universities') return route.fulfill({json: {ok: true, data: [university]}})
      if (url.pathname === '/api/catalogue') {
        // Reuse the fixture's complete catalogue envelope, retaining only this synthetic programme.
        const capture = {...route, request: () => route.request(), fulfill: async result => {
          const data = result.json.data
          return route.fulfill({json: {ok: true, data: {...data, entries: [{...degree, university_id: university.university_id}], total_count: 1}}})
        }}
        return fixture.handle(capture)
      }
      if (url.pathname.startsWith('/api/')) return fixture.handle(route)
      return route.continue()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(origin)
    await page.getByText('离线样例', {exact: true}).waitFor()
    await page.getByRole('navigation', {name: '主导航'}).getByRole('button', {name: '探索', exact: true}).click()
    await page.locator('.university-card').waitFor()
    await run(page, university)
    assert.deepEqual(fixture.unexpected, [])
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}

async function assertFullBleed(frame, minimumHeight) {
  const bounds = await frame.evaluate(element => {
    const frame = element.getBoundingClientRect()
    const image = element.querySelector('.university-visual').getBoundingClientRect()
    return {width: frame.width, height: frame.height, imageWidth: image.width, imageHeight: image.height,
      left: image.left - frame.left, top: image.top - frame.top}
  })
  assert(bounds.height >= minimumHeight, JSON.stringify(bounds))
  assert(Math.abs(bounds.imageWidth - bounds.width) <= 1, JSON.stringify(bounds))
  assert(Math.abs(bounds.imageHeight - bounds.height) <= 1, JSON.stringify(bounds))
  assert(Math.abs(bounds.left) <= 1 && Math.abs(bounds.top) <= 1, JSON.stringify(bounds))
}

async function assertCredit(scope) {
  const credit = scope.locator('.university-image-credit')
  await credit.getByText('图片来源与许可', {exact: true}).click()
  await credit.getByRole('link', {name: media.credit, exact: true}).waitFor()
  assert.equal(await credit.getByRole('link', {name: '原始图片', exact: true}).getAttribute('href'), media.sourceUrl)
  assert.equal(await credit.getByRole('link', {name: media.license, exact: true}).getAttribute('href'), media.licenseUrl)
}

test('campus photos fill cards and detail heroes while credits and programme actions stay reachable', options, async () => {
  await withPhotos(async (page, university) => {
    const card = page.locator('.university-card')
    const image = card.locator('.university-visual img')
    await image.evaluate(image => image.decode())
    assert.equal(await image.getAttribute('src'), media.image)
    assert.equal(await image.getAttribute('alt'), media.imageAlt)
    await assertFullBleed(card.locator('.university-card-open'), 350)
    await assertCredit(card)
    assert.equal(await page.locator('.university-profile').count(), 0, 'Credit disclosure must not open the university')
    const open = card.getByRole('button', {name: `查看大学详情 · ${university.name_zh}`, exact: true})
    await open.focus()
    await open.press('Enter')
    const profile = page.locator('.university-profile')
    await profile.getByRole('heading', {name: university.name_zh, exact: true}).waitFor()
    await assertFullBleed(profile.locator('.university-visual').locator('..'), 340)
    await assertCredit(profile)
    await profile.getByRole('link', {name: '官方课程信息', exact: true}).waitFor()
    const programme = page.locator('.opportunity-row').filter({has: page.getByRole('button', {name: degree.name, exact: true})})
    for (const action of ['收藏', '加入对比', '查看详情', '开始准备']) {
      await programme.getByRole('button', {name: action, exact: true}).waitFor()
    }
    await programme.getByRole('button', {name: '查看详情', exact: true}).click()
    await page.locator('.opportunity-detail').getByRole('heading', {name: degree.name, exact: true}).waitFor()
    await page.getByRole('button', {name: '返回大学', exact: true}).click()
    await profile.getByRole('heading', {name: university.name_zh, exact: true}).waitFor()
    await page.getByRole('button', {name: '返回大学列表', exact: true}).click()
    await card.getByRole('heading', {name: university.name_zh, exact: true}).waitFor()
  })
})

test('photo cards and campus hero fit narrow and docked layouts', options, async () => {
  await withPhotos(async (page, university) => {
    for (const width of [1280, 760, 390]) {
      await page.setViewportSize({width, height: 1000})
      const card = page.locator('.university-card')
      await assertFullBleed(card.locator('.university-card-open'), 350)
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Card overflows at ${width}`)
      await card.getByRole('button', {name: `查看大学详情 · ${university.name_zh}`, exact: true}).click()
      const profile = page.locator('.university-profile')
      await profile.getByRole('heading', {name: university.name_zh, exact: true}).waitFor()
      await assertFullBleed(profile.locator('.university-visual').locator('..'), 340)
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Hero overflows at ${width}`)
      if (width === 1280) {
        await page.getByRole('button', {name: '问小渡', exact: true}).click()
        await page.locator('.workspace-shell.assistant-docked').waitFor()
        const dock = await page.locator('#agent-chat-panel').boundingBox()
        const hero = await profile.boundingBox()
        assert(dock && hero && hero.x + hero.width <= dock.x + 1, 'The open dock must sit beside the campus hero')
        await assertFullBleed(profile.locator('.university-visual').locator('..'), 340)
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Docked hero overflows')
        await page.getByRole('button', {name: '收起 小渡 助手', exact: true}).click()
      }
      await page.getByRole('button', {name: '返回大学列表', exact: true}).click()
    }
  })
})

for (const [scenario, settings] of [['unknown university', {unknown: true}], ['failed campus image', {failedImage: true}]]) {
  test(`${scenario} keeps a readable fallback on cards and university detail`, options, async () => {
    await withPhotos(async (page, university) => {
      const card = page.locator('.university-card')
      await card.locator('.university-visual-fallback').waitFor()
      await card.getByText('暂无校园照片', {exact: true}).waitFor()
      await card.getByRole('heading', {name: university.name_zh, exact: true}).waitFor()
      await card.getByRole('button', {name: `查看大学详情 · ${university.name_zh}`, exact: true}).click()
      const profile = page.locator('.university-profile')
      await profile.locator('.university-visual-fallback').waitFor()
      await profile.getByText('暂无校园照片', {exact: true}).waitFor()
      await profile.getByRole('heading', {name: university.name_zh, exact: true}).waitFor()
      assert.equal(await profile.locator('.university-image-credit').count(), settings.unknown ? 0 : 1)
      await page.getByRole('button', {name: '返回大学列表', exact: true}).click()
      await card.waitFor()
    }, settings)
  })
}
