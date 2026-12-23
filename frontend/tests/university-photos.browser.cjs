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
const cardSelector = '#university-results article:has([data-university-title])'
const exploreTab = (page, name) => page.getByRole('navigation', {name: '探索分区'}).getByRole('button', {name, exact: true})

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
      {name: degree.name, url: degree.target.candidate_url, source_key: directorySource.key, unit: null, level: 'master', languages: ['English']},
      {name: 'Source-only research programme', url: null, source_key: directorySource.key, unit: null, level: 'master', languages: ['English']},
    ],
  }} : {}})
  const errors = []
  try {
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}, reducedMotion: 'reduce', serviceWorkers: 'block'})
    await context.addInitScript(() => {
      localStorage.setItem('lumio-language','zh-CN')
      localStorage.setItem('lumio-welcome','dismissed')
      localStorage.setItem('jingdong-workspace-layout-v3', JSON.stringify({assistantOpen:false}))
    })
    await context.routeWebSocket('**/*', socket => socket.close())
    await context.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort('blockedbyclient')
      if (url.pathname === media.image && failedImage) return route.abort('failed')
      if (url.pathname === '/api/catalogue/explore') return route.fulfill({json: exploreFixture(url.searchParams, university, extraResults)})
      if (url.pathname === '/api/catalogue/universities') return route.fulfill({json: {ok: true, data: [university]}})
      if (url.pathname === '/api/catalogue/universities/' + university.university_id) {
        return route.fulfill({json:{ok:true, data:{...university, enrichment:null, enrichment_status:'not_indexed'}}})
      }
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
    const [bootstrap] = await Promise.all([
      page.waitForResponse(response => response.url() === origin + '/api/bootstrap'),
      page.goto(origin, {waitUntil: 'domcontentloaded', timeout: 30_000}),
    ])
    assert.equal((await bootstrap.json()).data.mode, 'fixture')
    await page.getByRole('navigation', {name: '主导航'}).getByRole('button', {name: '探索', exact: true}).click()
    await page.locator(cardSelector).waitFor()
    await run(page, university)
    assert.deepEqual(fixture.unexpected, [])
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}

async function assertFullBleed(frame) {
  const bounds = await frame.evaluate(element => {
    const frame = element.getBoundingClientRect()
    const image = element.querySelector('.university-visual').getBoundingClientRect()
    return {width: frame.width, height: frame.height, imageWidth: image.width, imageHeight: image.height,
      left: image.left - frame.left, top: image.top - frame.top}
  })
  const minimumHeight = bounds.width <= 520 ? 266 : Math.max(258, Math.min(bounds.width * 0.34, 400))
  assert(bounds.height >= minimumHeight - 1, JSON.stringify(bounds))
  const profile = await frame.locator('..').boundingBox()
  assert(Math.abs(profile.width - bounds.width) <= 1, JSON.stringify(bounds))
  assert(Math.abs(bounds.imageWidth - bounds.width) <= 1, JSON.stringify(bounds))
  assert(Math.abs(bounds.imageHeight - bounds.height) <= 1, JSON.stringify(bounds))
  assert(Math.abs(bounds.left) <= 1 && Math.abs(bounds.top) <= 1, JSON.stringify(bounds))
}

async function assertCredit(page) {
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
    const card = page.locator(cardSelector)
    const image = card.locator('img')
    await image.evaluate(image => image.decode())
    assert.equal(await image.getAttribute('src'), media.image)
    assert.equal(await image.getAttribute('alt'), '')
    assert(Math.abs((await image.boundingBox()).width - (await card.boundingBox()).width) < 3)
    assert.equal(await card.getByRole('button', {name: '图片署名', exact: true}).count(), 0)
    await assertCredit(page)
    const search = page.getByRole('textbox', {name: '搜索大学、项目或城市'})
    await search.fill('Tidal Engineering')
    await card.getByText(degree.name, {exact: false}).waitFor()
    assert.equal(await page.locator('.university-profile').count(), 0, 'Credit disclosure must not open the university')
    const open = card.locator('[data-university-title]')
    await open.focus()
    await open.press('Enter')
    const profile = page.locator('.university-profile')
    await profile.getByRole('heading', {name: university.name_zh, exact: true}).waitFor()
    await assertFullBleed(profile.locator('.university-visual').locator('..'))
    const cover = profile.locator('summary').filter({hasText:'图片署名'})
    await cover.press('Enter')
    const attribution = cover.locator('..')
    assert.equal(await attribution.getByRole('link', {name:media.credit, exact:true}).getAttribute('href'), media.creatorUrl)
    assert.equal(await attribution.getByRole('link', {name:media.license, exact:true}).getAttribute('href'), media.licenseUrl)
    assert((await attribution.getByRole('link').evaluateAll(links => links.map(link => link.href))).includes(media.sourceUrl))
    await cover.press('Enter')
    await profile.locator('summary').filter({hasText:'学校概况、照片与来源'}).press('Enter')
    await profile.getByRole('link', {name: '官方课程信息', exact: true}).waitFor()
    await profile.getByRole('button', {name:'查看项目', exact:true}).click()
    const title = page.getByRole('region', {name: '匹配项目', exact: true}).getByRole('button', {name: degree.name, exact: true})
    await title.click()
    const detail = page.locator('.opportunity-detail')
    await detail.getByRole('heading', {name: degree.name, exact: true}).waitFor()
    await detail.getByRole('button', {name: '加入对比', exact: true}).waitFor()
    await page.getByRole('button', {name: '返回大学', exact: true}).click()
    await profile.getByRole('heading', {name: university.name_zh, exact: true}).waitFor()
    await title.and(page.locator(':focus')).waitFor()
    const scholarships = profile.getByRole('button', {name: '费用与资助', exact: true})
    await scholarships.click()
    assert.equal(await scholarships.getAttribute('aria-pressed'), 'true')
    await page.locator('#scholarships-title').waitFor()
    assert.equal(await title.isVisible(), false)
    await profile.getByRole('button', {name: '项目', exact: true}).click()
    await title.waitFor()
    await page.getByRole('button', {name: '浏览所有项目', exact: true}).click()
    await page.locator('#university-programme-directory').waitFor()
    await page.getByRole('button', {name: '返回大学列表', exact: true}).click()
    await open.and(page.locator(':focus')).waitFor()
    assert.equal(await search.inputValue(), 'Tidal Engineering')
    await card.getByRole('button', {name: university.name_zh, exact: true}).waitFor()
  })
})

test('photo cards and campus hero fit narrow and docked layouts', options, async () => {
  await withPhotos(async (page, university) => {
    for (const width of [1280, 760, 390]) {
      await page.setViewportSize({width, height: 1000})
      const card = page.locator(cardSelector)
      assert(Math.abs((await card.locator('img').boundingBox()).width - (await card.boundingBox()).width) < 3)
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Card overflows at ${width}`)
      await card.locator('[data-university-title]').click()
      const profile = page.locator('.university-profile')
      await profile.getByRole('heading', {name: university.name_zh, exact: true}).waitFor()
      await assertFullBleed(profile.locator('.university-visual').locator('..'))
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Hero overflows at ${width}`)
      if (width === 1280) {
        await page.getByRole('button', {name: '打开小渡', exact: true}).click()
        await page.locator('.workspace-shell.assistant-docked').waitFor()
        const dock = await page.locator('#agent-chat-panel').boundingBox()
        const hero = await profile.boundingBox()
        assert(dock && hero && hero.x + hero.width <= dock.x + 1, 'The open dock must sit beside the campus hero')
        await assertFullBleed(profile.locator('.university-visual').locator('..'))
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
      const card = page.locator(cardSelector)
      await card.getByText(university.name_zh.slice(0,2), {exact:true}).waitFor()
      assert.equal(await card.locator('img').count(), 0)
      await card.getByRole('button', {name: university.name_zh, exact: true}).waitFor()
      await card.locator('[data-university-title]').click()
      const profile = page.locator('.university-profile')
      await profile.locator('.university-visual-fallback').waitFor()
      await profile.getByText('暂无校园照片', {exact: true}).waitFor()
      await profile.getByRole('heading', {name: university.name_zh, exact: true}).waitFor()
      assert.equal(await profile.locator('summary').filter({hasText:'图片署名'}).isVisible(), false)
      await page.getByRole('button', {name: '返回大学列表', exact: true}).click()
      await card.waitFor()
    }, settings)
  })
}

test('Explore tabs keep matching programmes and independent awards reachable with their own search', options, async () => {
  await withPhotos(async page => {
    const search = page.getByRole('textbox', {name: '搜索大学、项目或城市'})
    const card = page.locator(cardSelector)
    assert.equal(await card.locator('p:has(svg)').textContent(), '英国')
    const match = card.getByText(degree.name, {exact: false})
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

    await exploreTab(page,'奖学金').click()
    const awardSearch = page.getByRole('searchbox', {name: '搜索奖学金'})
    assert.equal(await awardSearch.inputValue(), '')
    await awardSearch.fill('Independent')
    const awardDetails = page.getByRole('button', {name: independent.name + '详情', exact:true})
    await awardDetails.click()
    const sheet = page.getByRole('dialog', {name:'奖学金详情', exact:true})
    await sheet.getByRole('heading', {name:independent.name, exact:true}).waitFor()
    await sheet.getByRole('button', {name:'关闭奖学金详情', exact:true}).click()
    await awardDetails.and(page.locator(':focus')).waitFor()
    assert.equal(await awardSearch.inputValue(), 'Independent')
    assert.equal(await jointTitle.count(), 0)
    assert.equal(await page.locator(cardSelector).count(), 0)
    assert.equal(await page.getByRole('button', {name: '图片署名', exact: true}).count(), 1)
    await exploreTab(page,'大学').click()
    assert.equal(await search.inputValue(), 'Tidal')
    await match.waitFor()

    for (const query of ['United Kingdom', 'Manchester']) {
      await search.fill(query)
      await card.waitFor()
      await match.waitFor({state:'detached'})
      assert.equal(await match.count(), 0, `School or country query ${query} has no programme preview`)
    }
    await search.fill('Manchester Tidal')
    await match.waitFor()
    await card.locator('[data-university-title]').click()
    await page.locator('.university-profile').getByRole('button', {name:'项目', exact:true}).click()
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
    await directoryTitle.and(page.locator(':focus')).waitFor()
    assert.equal(await directorySearch.inputValue(), 'Tidal')
    await page.getByRole('button', {name: '返回大学列表', exact: true}).click()
    await search.fill('no results fixture only')
    await page.getByText('还没有符合这些筛选条件的大学。', {exact: true}).waitFor()
    await page.getByText('本页无结果', {exact:true}).waitFor()
    assert.equal(await page.locator(cardSelector).count(), 0)
    assert.equal(await jointTitle.count(), 0)
  }, {extraResults: true})
})
