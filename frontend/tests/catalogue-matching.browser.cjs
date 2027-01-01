const {scholarships, programmesTab} = require('./catalogue-navigation.cjs')
const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {expandRow, returnFromCampus, universitySearch, catalogueTab, scholarshipSearch} = require('./explore-navigation.cjs')

const origin = process.env.JINGDONG_QA_URL
const options = {skip: !origin, timeout: 60_000}
const nursingIds = [
  '5f00bb40-8e09-5d16-860d-e8fa9512f052',
  '853fa0f0-661e-5059-8bb2-21b3a0067351',
  '1c4cde66-545b-5dd2-8fbc-dc4da1e02421',
]
const manchesterIds = [
  'cd190264-c4fc-5bee-bd44-9503cbce2bf9',
  'd646847c-7e28-5863-9e85-721b18b18ce6',
]

test('Chinese catalogue searches and the localized subject selector match stable records', options, async () => {
  assert.match(origin, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/)
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({viewport: {width: 1440, height: 960}, serviceWorkers: 'block'})
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort('blockedbyclient')
    )
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    await context.addInitScript(() => localStorage.setItem('lumio-language', 'zh-CN'))
    const [bootstrap] = await Promise.all([
      page.waitForResponse(response => response.url() === origin + '/api/bootstrap'),
      page.goto(origin),
    ])
    assert.equal((await bootstrap.json()).data.mode, 'fixture')
    const search = universitySearch(page)
    const explore = page.getByRole('navigation', {name: '主导航'}).getByRole('button', {name: '探索', exact: true})
    await explore.click()
    const filters = page.getByRole('complementary', {name: '筛选'})
    await page.getByRole('button', {name: '筛选', exact: true}).click()
    await filters.getByRole('checkbox', {name: '本科', exact: true}).check()
    await page.getByRole('combobox', {name: '每页数量', exact: true}).selectOption('96')

    const catalogue = await page.request.get(new URL('/api/catalogue?limit=100', page.url()).href)
    const entries = (await catalogue.json()).data.entries

    const directory = page.getByRole('region', {name: '专业与学位目录', exact: true})
    const localSearch = directory.getByRole('searchbox', {name: '搜索项目'})
    const summaries = directory.locator('li[data-programme-row] > details > summary')
    const localFilters = directory.locator('summary').filter({hasText: '项目筛选'})
    const level = directory.getByLabel('学位', {exact: true})
    async function fullDirectory() {
      await programmesTab(page)
      await summaries.first().waitFor()
      assert.equal(await localSearch.inputValue(), '')
      assert.equal(await page.getByRole('region', {name: '匹配项目'}).count(), 0)
      assert.equal(await page.getByRole('button', {name: /^(浏览所有项目|比较资助)$/}).count(), 0)
      await localFilters.press('Enter')
      assert.equal(await level.inputValue(), '')
      await localFilters.press('Enter')
    }

    async function exactMatches(query, apply) {
      const [response] = await Promise.all([
        page.waitForResponse(response => {
          const {pathname, searchParams} = new URL(response.url())
          return pathname === '/api/catalogue/explore' && searchParams.get('degree') === 'bachelor' &&
            (query ? searchParams.get('query') === query : searchParams.has('subject') && !searchParams.has('query'))
        }),
        apply(),
      ])
      const schools = (await response.json()).data.items
      const matches = []
      const expected = entries.filter(item => nursingIds.includes(item.opportunity_id))
      for (const id of new Set(expected.map(item => item.university_id))) {
        const school = schools.find(item => item.university?.university_id === id)
        assert.ok(school, `Missing nursing result ${id}`)
        matches.push(...school.matching_programmes.map(item => item.opportunity_id).filter(Boolean))
        await page.locator(`#university-${id}`).click()
        await fullDirectory()
        for (const item of expected.filter(item => item.university_id === id)) {
          await localSearch.fill(item.name)
          const row = await expandRow(directory.locator(`li[data-programme-row]:has(#title-${item.opportunity_id})`))
          await row.locator('#title-' + item.opportunity_id).waitFor()
        }
        await returnFromCampus(page)
        assert.equal(await search.inputValue(), query)
        await page.getByRole('button', {name: '移除筛选 本科', exact: true}).waitFor()
        if (!query) await page.getByRole('button', {name: '移除筛选 护理', exact: true}).waitFor()
      }
      assert.deepEqual(matches.sort(), [...nursingIds].sort())
    }

    for (const query of ['护理', 'Nursing']) {
      await search.fill('no matches expected')
      await page.getByText('还没有符合这些筛选条件的大学。', {exact: true}).waitFor()
      await exactMatches(query, () => search.fill(query))
    }
    await search.fill('')
    const subject = filters.getByRole('group', {name: '专业方向'})
    const nursing = subject.getByRole('checkbox', {name: '护理', exact: true})
    if (!await nursing.isVisible()) await subject.locator('summary').press('Enter')
    await exactMatches('', () => nursing.check())
    await filters.getByRole('button', {name: '清除全部', exact: true}).click()

    await catalogueTab(page, '奖学金').click()
    await scholarshipSearch(page).fill('Global Talent in Adult Nursing Scholarship')
    const scholarship = page.locator('article[id^="explore-award-"]').filter({hasText: /成人护理.*奖学金|Global Talent in Adult Nursing Scholarship/}).locator('button[id^="open-award-"]').first()
    await scholarship.click()
    await page.locator('.opportunity-detail').getByRole('heading', {name: /成人护理.*奖学金|Global Talent in Adult Nursing Scholarship/}).waitFor()
    await page.getByRole('button', {name: '关闭奖学金详情', exact: true}).click()
    assert.equal(await scholarshipSearch(page).inputValue(), 'Global Talent in Adult Nursing Scholarship')
    await catalogueTab(page).click()

    for (const query of ['曼彻斯特大学', 'Manchester']) {
      await search.fill(query)
      const university = page.getByRole('button', {name: '曼彻斯特大学', exact: true})
      await university.waitFor()
      assert.equal(await university.getAttribute('id'), 'university-63aeb941-3434-54bd-9add-4cd60040b76b')
      const cards = page.locator('article:has([data-university-title])')
      assert.equal(await cards.count(), 1)
      assert.equal(await cards.first().getByText('匹配项目', {exact: false}).count(), 0)
      await university.click()
      await fullDirectory()
      for (const id of manchesterIds) {
        const item = entries.find(entry => entry.opportunity_id === id)
        if (item.kind === 'scholarship') {
          await scholarships(page)
          await page.locator('#title-' + id).waitFor()
          await programmesTab(page)
        } else {
          const row = await expandRow(directory.locator(`li[data-programme-row]:has(#title-${id})`))
          await row.locator('#title-' + id).waitFor()
        }
      }
      await returnFromCampus(page)
    }

    await page.getByRole('button', {name: '筛选', exact: true}).click()
    await filters.getByRole('checkbox', {name: '硕士', exact: true}).check()
    const manchester = page.locator('article:has([data-university-title])').filter({hasText: '曼彻斯特大学'})
    await manchester.getByText(/^[\d,]+ 个项目$/).first().waitFor()
    await manchester.getByRole('button', {name: '曼彻斯特大学', exact: true}).click()
    await fullDirectory()
    const firstPage = await summaries.allTextContents()
    assert.ok(firstPage.length > 0)
    await directory.getByRole('button', {name: '显示更多项目', exact: true}).click()
    await summaries.nth(firstPage.length).waitFor()
    assert.deepEqual((await summaries.allTextContents()).slice(0, firstPage.length), firstPage)
    await localFilters.press('Enter')
    await level.selectOption('bachelor')
    await summaries.first().waitFor()
    assert.ok((await summaries.allTextContents()).every(title => title.includes('本科')))
    await directory.getByRole('button', {name: '重置项目筛选', exact: true}).click()
    assert.deepEqual(await summaries.allTextContents(), firstPage)
    await returnFromCampus(page)
    assert.equal(await search.inputValue(), 'Manchester')
    await page.getByRole('button', {name: '移除筛选 硕士', exact: true}).waitFor()
    await filters.getByRole('button', {name: '清除全部', exact: true}).click()

    await search.fill('Master of Clinical Psychology')
    await page.locator('article:has([data-university-title])').getByRole('button', {name: '梅西大学', exact: true}).click()
    await fullDirectory()
    await localSearch.fill('Master of Clinical Psychology')
    const restricted = await expandRow(directory.locator('li[data-programme-row]').filter({hasText: /Master of Clinical Psychology/}).first())
    const degreeLink = restricted.getByRole('link', {name: /临床心理学硕士|Master of Clinical Psychology/})
    assert.match(await degreeLink.getAttribute('href'), /^https:\/\/www\.massey\.ac\.nz\/.*master-of-clinical-psychology-/)
    await restricted.getByText('官网未列为国际生可申请项目', {exact: true}).waitFor()
  } finally {
    await browser.close()
  }
})
