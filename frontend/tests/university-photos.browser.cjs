const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {institution, degree, second, award, checkedAt, workspaceFixture} = require('./navigation-catalogue-fixture.cjs')
const {universityMedia, universityPhotoCredits} = require('../lib/university-media.ts')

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

function exploreFixture(params, university, extraResults) {
  const query = (params.get('query') ?? '').toLowerCase().trim().split(/\s+/).filter(Boolean)
  const matches = text => query.every(token => text.toLowerCase().includes(token))
  const programme = item => ({
    name: item.name, opportunity_id: item.opportunity_id, levels: ['master'],
    url: item.target.candidate_url, source_url: null, source_key: null, applicant_scope: null,
  })
  const items = []
  if (params.get('tab') === 'scholarships') {
    if (extraResults && matches(independent.name)) items.push({
      id: independent.opportunity_id, title: independent.name, opportunity_id: independent.opportunity_id,
      url: independent.target.candidate_url, source_url: null, university_id: null, university_name: null,
      country: independent.target.country, applicant_scope: null, not_expected_for_new_entrants_in: null,
      closes_on: null, checked_on: checkedAt,
    })
  } else {
    const identity = `${university.name} ${university.country}`
    const programmeMatch = query.length > 0 && !matches(identity) && matches(`${identity} ${degree.name}`)
    if (matches(identity) || programmeMatch) items.push({
      university, matching_programmes: programmeMatch ? [programme(degree)] : [],
      matching_programme_count: Number(programmeMatch), programme_contributed_match: programmeMatch,
    })
    if (extraResults && matches(joint.name)) items.push({
      university: null, matching_programmes: [programme(joint)], matching_programme_count: 1, programme_contributed_match: true,
    })
  }
  return {ok: true, data: {items, total: items.length, offset: 0, limit: 25,
    facets: {degrees: ['master'], subjects: ['Engineering'], countries: [university.country]}}}
}

async function withPhotos(run, {failedImage = false, unknown = false, extraResults = false} = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless: true})
  const university = unknown ? institution : extraResults ? {...campus, city: '英国'} : campus
  const fixture = workspaceFixture({programmeDirectories: extraResults ? {[university.university_id]: {
    sources: [directorySource],
    programmes: [
      {name: degree.name, url: degree.target.candidate_url, campus: degree.target.campus, source_key: directorySource.key, unit: null, level: 'master', languages: ['English']},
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
      if (url.pathname === '/api/catalogue/explore') return route.fulfill({json: exploreFixture(url.searchParams, university, extraResults)})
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
    await page.goto(origin, {waitUntil: 'domcontentloaded', timeout: 30_000})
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
  await page.getByRole('button', {name: '图片署名', exact: true}).click()
  const credit = page.getByRole('dialog', {name: '图片署名'})
  assert.equal(await credit.getByRole('listitem').count(), universityPhotoCredits.length)
  const entry = credit.getByRole('listitem').filter({hasText: campus.name}).filter({hasText: media.credit})
  assert.equal(await entry.getByRole('link', {name: media.credit, exact: true}).getAttribute('href'), media.creatorUrl || media.sourceUrl)
  assert.equal(await entry.getByRole('link', {name: media.license, exact: true}).getAttribute('href'), media.licenseUrl)
  assert((await entry.getByRole('link').evaluateAll(links => links.map(link => link.href))).includes(media.sourceUrl))
  await credit.getByRole('button', {name: '关闭', exact: true}).click()
}

test('photo-led cards and school detail keep photo credits and programme actions reachable', options, async () => {
  await withPhotos(async (page, university) => {
    const card = page.locator('.university-card')
    const image = card.locator('img')
    await image.evaluate(image => image.decode())
    assert.equal(await image.getAttribute('src'), media.image)
    assert.equal(await image.getAttribute('alt'), '')
    assert(Math.abs((await image.boundingBox()).width - (await card.boundingBox()).width) < 3)
    assert.equal(await card.getByRole('button', {name: '图片署名', exact: true}).count(), 0)
    await assertCredit(page, page)
    const search = page.getByRole('searchbox', {name: '搜索大学或项目'})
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
    await profile.locator('summary').filter({hasText: '学校概况、照片与来源'}).press('Enter')
    await profile.getByRole('link', {name: '官方课程信息', exact: true}).waitFor()
    await profile.locator('summary').filter({hasText: '学校概况、照片与来源'}).press('Space')
    const summary = profile.locator('li[data-programme-row] > details > summary').filter({hasText: degree.name})
    await summary.press('Enter')
    const title = profile.locator(`#title-${degree.opportunity_id}`)
    await title.click()
    const detail = page.locator('.opportunity-detail')
    await detail.getByRole('heading', {name: degree.name, exact: true}).waitFor()
    await detail.getByRole('button', {name: '加入对比', exact: true}).waitFor()
    await page.getByRole('button', {name: '返回大学', exact: true}).click()
    await profile.getByRole('heading', {name: university.name_zh, exact: true}).waitFor()
    await title.and(page.locator(':focus')).waitFor()
    const scholarships = profile.getByRole('button', {name: '奖学金', exact: true})
    await scholarships.click()
    assert.equal(await scholarships.getAttribute('aria-pressed'), 'true')
    await page.locator('#scholarships-title').waitFor()
    assert.equal(await title.isVisible(), false)
    await profile.getByRole('button', {name: '项目', exact: true}).click()
    await title.waitFor()
    assert.equal(await page.getByRole('button', {name: '浏览所有项目', exact: true}).count(), 0)
    await page.locator('#university-programme-directory').waitFor()
    await page.getByRole('button', {name: '返回大学列表', exact: true}).click()
    await open.and(page.locator(':focus')).waitFor()
    assert.equal(await search.inputValue(), 'Tidal Engineering')
    await card.locator('.university-card-open').getByText(university.name_zh, {exact: true}).waitFor()
  })
})

test('photo cards and campus hero fit narrow and docked layouts', options, async () => {
  await withPhotos(async (page, university) => {
    for (const width of [1280, 760, 390]) {
      await page.setViewportSize({width, height: 1000})
      const card = page.locator('.university-card')
      assert(Math.abs((await card.locator('img').boundingBox()).width - (await card.boundingBox()).width) < 3)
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
      assert.equal(await profile.getByRole('button', {name: '图片署名', exact: true}).count(), 0)
      await page.getByRole('button', {name: '返回大学列表', exact: true}).click()
      await card.waitFor()
    }, settings)
  })
}

test('Explore tabs keep matching programmes and independent awards reachable with their own search', options, async () => {
  await withPhotos(async page => {
    const search = page.getByRole('searchbox', {name: '搜索大学或项目'})
    const card = page.locator('.university-card')
    assert.equal(await card.locator('.university-location').textContent(), '英国')
    const match = card.getByText(degree.name, {exact: true})
    assert.equal(await match.count(), 0)

    async function openAndReturn(title, record) {
      await title.click()
      await page.locator('.opportunity-detail').getByRole('heading', {name: record.name, exact: true}).waitFor()
      await page.getByRole('button', {name: '返回列表', exact: true}).click()
      await title.and(page.locator(':focus')).waitFor()
    }

    const jointTitle = page.getByRole('button', {name: joint.name, exact: true})
    await openAndReturn(jointTitle, joint)
    assert.equal(await page.getByRole('button', {name: independent.name, exact: true}).count(), 0)
    await search.fill('Tidal')
    await match.waitFor()
    await openAndReturn(jointTitle, joint)

    await page.getByRole('tab', {name: '奖学金', exact: true}).click()
    const awardSearch = page.getByRole('searchbox', {name: '搜索奖学金'})
    assert.equal(await awardSearch.inputValue(), '')
    await awardSearch.fill('Independent')
    await openAndReturn(page.getByRole('button', {name: independent.name, exact: true}), independent)
    assert.equal(await awardSearch.inputValue(), 'Independent')
    assert.equal(await jointTitle.count(), 0)
    assert.equal(await page.locator('.university-card').count(), 0)
    assert.equal(await page.getByRole('button', {name: '图片署名', exact: true}).count(), 1)
    await page.getByRole('tab', {name: '大学', exact: true}).click()
    assert.equal(await search.inputValue(), 'Tidal')
    await match.waitFor()

    for (const query of ['United Kingdom', 'Manchester']) {
      await search.fill(query)
      await card.waitFor()
      assert.equal(await match.count(), 0, `School or country query ${query} has no programme preview`)
    }
    await search.fill('Manchester Tidal')
    await match.waitFor()
    await card.locator('.university-card-open').click()
    const directory = page.locator('section[aria-labelledby="university-programme-directory"]')
    const summaries = directory.locator('li[data-programme-row] > details > summary')
    await summaries.filter({hasText: 'Source-only research programme'}).click()
    assert.equal(await directory.getByRole('link', {name: /Source-only research programme/}).getAttribute('href'), directorySource.url)
    const directorySearch = directory.locator('input[type=search]')
    assert.equal(await directorySearch.inputValue(), '')
    await directorySearch.fill('Tidal')
    assert.equal(await summaries.count(), 1)
    await summaries.filter({hasText: degree.name}).press('Enter')
    const directoryTitle = directory.getByRole('button', {name: degree.name, exact: true})
    await directoryTitle.focus()
    await directoryTitle.press('Enter')
    await page.locator('.opportunity-detail').getByRole('heading', {name: degree.name, exact: true}).waitFor()
    await page.getByRole('button', {name: '返回大学', exact: true}).click()
    await directoryTitle.and(page.locator(':focus')).waitFor()
    assert.equal(await directorySearch.inputValue(), 'Tidal')
    await page.getByRole('button', {name: '返回大学列表', exact: true}).click()
    assert.equal(await search.inputValue(), 'Manchester Tidal')
    await search.fill('no results fixture only')
    await page.getByText('0 条结果', {exact: true}).waitFor()
    assert.equal(await page.locator('.university-card').count(), 0)
    assert.equal(await jointTitle.count(), 0)
  }, {extraResults: true})
})
