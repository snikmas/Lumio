const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {institution, degree, second, award, checkedAt, workspaceFixture} = require('./navigation-catalogue-fixture.cjs')
const manifest = require('../public/universities/attributions.json')
const {universityMedia} = require('../lib/university-media.ts')

// API calls are intercepted; campus images are existing public local assets.
const origin = process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL
const options = {skip: !origin, timeout: 60_000}
const knownId = '63aeb941-3434-54bd-9add-4cd60040b76b'
const campus = {...institution, university_id: knownId, name: 'The University of Manchester', name_zh: '曼彻斯特大学'}
const media = universityMedia[knownId]

const joint = {...second, university_id: null, name: 'Joint Tidal Engineering'}
const independent = {...award, university_id: null, name: 'Independent Tidal Award'}
const directorySource = {key: 'general', url: 'https://example.edu/directory', label: 'Official directory', coverage: 'partial',
  checked_on: checkedAt, scope: 'Fixture listings', audience: 'general'}

async function withPhotos(run, {failedImage = false, unknown = false, extraResults = false} = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless: true})
  const university = unknown ? institution : extraResults ? {...campus, city: '英国'} : campus
  const fixture = workspaceFixture({programmeDirectories: extraResults ? {[university.university_id]: {
    sources: [directorySource],
    programmes: [
      {name: degree.name, url: degree.target.candidate_url, source_key: directorySource.key, unit: null, level: 'master', languages: ['English']},
      {name: 'Source-only research programme', url: null, source_key: directorySource.key, unit: null, level: 'master', languages: ['English']},
    ],
  }} : {}})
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
          const entries = [{...degree, university_id: university.university_id, catalogue: extraResults ? {...degree.catalogue, funding_ids: []} : degree.catalogue}, ...(extraResults ? [joint, independent] : [])]
          return route.fulfill({json: {ok: true, data: {...data, entries, total_count: entries.length}}})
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

async function assertCredit(scope, page) {
  await scope.getByRole('button', {name: '图片署名', exact: true}).click()
  const credit = page.getByRole('dialog', {name: '图片署名'})
  assert.equal(await credit.getByRole('listitem').count(), scope === page ? manifest.length : 1)
  const entry = credit.getByRole('listitem').filter({hasText: campus.name}).filter({hasText: media.credit})
  assert.equal(await entry.getByRole('link', {name: media.credit, exact: true}).getAttribute('href'), media.creatorUrl || media.sourceUrl)
  assert.equal(await entry.getByRole('link', {name: media.license, exact: true}).getAttribute('href'), media.licenseUrl)
  assert((await entry.getByRole('link').evaluateAll(links => links.map(link => link.href))).includes(media.sourceUrl))
  await credit.getByRole('button', {name: '关闭', exact: true}).click()
}

test('compact cards and school detail keep photo credits and programme actions reachable', options, async () => {
  await withPhotos(async (page, university) => {
    const card = page.locator('.university-card')
    const image = card.locator('.university-card-open img')
    await image.evaluate(image => image.decode())
    assert.equal(await image.getAttribute('src'), media.image)
    assert.equal(await image.getAttribute('alt'), '')
    assert((await image.boundingBox()).width < 90)
    assert.equal(await card.getByRole('button', {name: '图片署名', exact: true}).count(), 0)
    await assertCredit(page, page)
    const search = page.getByRole('textbox', {name: '搜索大学、项目、学科或资助'})
    await search.fill('Tidal Engineering')
    await card.getByText(degree.name, {exact: true}).waitFor()
    assert.equal(await page.locator('.university-profile').count(), 0, 'Credit disclosure must not open the university')
    const open = card.locator('.university-card-open')
    await open.focus()
    await open.press('Enter')
    const profile = page.locator('.university-profile')
    await profile.getByRole('heading', {name: university.name_zh, exact: true}).waitFor()
    await assertFullBleed(profile.locator('.university-visual').locator('..'), 340)
    await assertCredit(profile, page)
    await profile.getByRole('link', {name: '官方课程信息', exact: true}).waitFor()
    const programme = page.locator('.opportunity-row').filter({has: page.getByRole('button', {name: degree.name, exact: true})})
    const title = programme.getByRole('button', {name: degree.name, exact: true})
    await title.click()
    const detail = page.locator('.opportunity-detail')
    await detail.getByRole('heading', {name: degree.name, exact: true}).waitFor()
    await detail.getByRole('button', {name: '加入对比', exact: true}).waitFor()
    await page.getByRole('button', {name: '返回大学', exact: true}).click()
    await profile.getByRole('heading', {name: university.name_zh, exact: true}).waitFor()
    assert(await title.evaluate(button => button === document.activeElement), 'Back restores the programme opener')
    const scholarships = profile.getByRole('button', {name: '奖学金', exact: true})
    await scholarships.click()
    assert.equal(await scholarships.getAttribute('aria-pressed'), 'true')
    await page.locator('#scholarships-title').waitFor()
    assert.equal(await title.isVisible(), false)
    await profile.getByRole('button', {name: '项目', exact: true}).click()
    await title.waitFor()
    await page.getByRole('button', {name: '浏览所有项目', exact: true}).click()
    await page.locator('#university-programme-directory').waitFor()
    await page.getByRole('button', {name: '返回大学列表', exact: true}).click()
    assert(await open.evaluate(button => button === document.activeElement), 'Back restores the school opener')
    assert.equal(await search.inputValue(), 'Tidal Engineering')
    await card.locator('.university-card-open').getByText(university.name_zh, {exact: true}).waitFor()
  })
})

test('photo cards and campus hero fit narrow and docked layouts', options, async () => {
  await withPhotos(async (page, university) => {
    for (const width of [1280, 760, 390]) {
      await page.setViewportSize({width, height: 1000})
      const card = page.locator('.university-card')
      assert((await card.locator('img').boundingBox()).width < 90)
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Card overflows at ${width}`)
      await card.locator('.university-card-open').click()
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
      await card.locator('img[src="/illustrations/world-land.svg"]').waitFor()
      await card.locator('.university-card-open').getByText(university.name_zh, {exact: true}).waitFor()
      await card.locator('.university-card-open').click()
      const profile = page.locator('.university-profile')
      await profile.locator('.university-visual-fallback').waitFor()
      await profile.getByText('暂无校园照片', {exact: true}).waitFor()
      await profile.getByRole('heading', {name: university.name_zh, exact: true}).waitFor()
      assert.equal(await profile.getByRole('button', {name: '图片署名', exact: true}).count(), settings.unknown ? 0 : 1)
      await page.getByRole('button', {name: '返回大学列表', exact: true}).click()
      await card.waitFor()
    }, settings)
  })
}

test('mixed searches preserve genuine matches and keep other programmes and independent awards reachable', options, async () => {
  await withPhotos(async page => {
    const search = page.getByRole('textbox', {name: '搜索大学、项目、学科或资助'})
    const card = page.locator('.university-card')
    assert.equal(await card.locator('.university-location').textContent(), '英国')
    const match = card.getByText(degree.name, {exact: true})
    assert.equal(await match.count(), 0)
    const verifyOtherResults = async () => {
      for (const [heading, record] of [['其他项目', joint], ['独立资助', independent]]) {
        const title = page.locator('section').filter({has: page.getByRole('heading', {name: heading, exact: true})})
          .getByRole('button', {name: record.name, exact: true})
        await title.click()
        await page.locator('.opportunity-detail').getByRole('heading', {name: record.name, exact: true}).waitFor()
        await page.getByRole('button', {name: '返回列表', exact: true}).click()
        assert(await title.evaluate(button => button === document.activeElement))
      }
    }
    await verifyOtherResults()
    await search.fill('Tidal')
    await match.waitFor()
    await verifyOtherResults()
    assert.equal(await page.locator('.catalogue-view-switch, .coverage-note').count(), 0)
    assert.equal(await page.locator('.opportunity-row').count(), 2)

    for (const query of ['United Kingdom', 'Manchester']) {
      await search.fill(query)
      await card.waitFor()
      assert.equal(await match.count(), 0, `School or country query ${query} has no programme preview`)
    }
    await search.fill('Manchester Tidal')
    await match.waitFor()
    await card.locator('.university-card-open').click()
    await page.getByRole('button', {name: '浏览所有项目', exact: true}).click()
    const directory = page.locator('section[aria-labelledby="university-programme-directory"]')
    assert.equal(await directory.getByRole('link', {name: /Source-only research programme/}).getAttribute('href'), directorySource.url)
    const directoryTitle = directory.getByRole('button', {name: degree.name, exact: true})
    const directorySearch = directory.locator('input[type=search]')
    await directorySearch.fill('Tidal')
    await directoryTitle.focus()
    await directoryTitle.press('Enter')
    await page.locator('.opportunity-detail').getByRole('heading', {name: degree.name, exact: true}).waitFor()
    await page.getByRole('button', {name: '返回大学', exact: true}).click()
    assert(await directoryTitle.evaluate(button => button === document.activeElement), 'Back restores the filtered directory row')
    assert.equal(await directorySearch.inputValue(), 'Tidal')
    await page.getByRole('button', {name: '返回大学列表', exact: true}).click()
    await search.fill('no results fixture only')
    await page.getByText('0 所大学', {exact: true}).waitFor()
    assert.equal(await page.locator('.university-card, .opportunity-row').count(), 0)
  }, {extraResults: true})
})
