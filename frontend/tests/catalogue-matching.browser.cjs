const {scholarships} = require('./catalogue-navigation.cjs')
const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {returnFromCampus, universitySearch, catalogueTab, scholarshipSearch} = require('./explore-navigation.cjs')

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
    await page.goto(origin)
    await page.getByText('离线样例', {exact: true}).waitFor()
    const search = universitySearch(page)
    const explore = page.getByRole('navigation', {name: '主导航'}).getByRole('button', {name: '探索', exact: true})
    await explore.click()
    const filters = page.getByRole('button', {name: /^筛选(?: · \d+)?$/})
    await filters.click()
    await page.getByRole('combobox', {name: '学位', exact: true}).selectOption('bachelor')
    await page.getByRole('button', {name: '显示大学', exact: true}).click()

    const catalogue = await page.request.get(new URL('/api/catalogue?limit=100', page.url()).href)
    const entries = (await catalogue.json()).data.entries

    async function exactMatches(expectedIds) {
      const universityIds = [...new Set(entries.filter(item => expectedIds.includes(item.opportunity_id)).map(item => item.university_id))]
      const matches = []
      for (const id of universityIds) {
        await page.locator(`[id="university-${id}"]`).click()
        const section = page.getByRole('region', {name: '匹配项目'})
        await section.waitFor()
        matches.push(...await section.locator('button[id^="explore-programme-"]').evaluateAll(
          buttons => buttons.map(button => button.id.slice('explore-programme-'.length)),
        ))
        await returnFromCampus(page)
      }
      assert.deepEqual(matches.sort(), [...expectedIds].sort())
    }

    for (const query of ['护理', 'Nursing']) {
      await search.fill('no matches expected')
      await page.getByText('没有符合搜索条件的结果。', {exact: true}).waitFor()
      await search.fill(query)
      await exactMatches(nursingIds)
    }
    await search.fill('')
    await filters.click()
    await page.getByRole('combobox', {name: '学科', exact: true}).selectOption({label: '护理'})
    await page.getByRole('button', {name: '显示大学', exact: true}).click()
    await exactMatches(nursingIds)
    await page.getByRole('button', {name: '清除全部筛选', exact: true}).click()

    await catalogueTab(page, '奖学金').click()
    await scholarshipSearch(page).fill('Global Talent in Adult Nursing Scholarship')
    const scholarship = page.getByRole('button', {name: /成人护理.*奖学金|Global Talent in Adult Nursing Scholarship/}).first()
    await scholarship.click()
    await page.locator('.opportunity-detail').getByRole('heading', {name: /成人护理.*奖学金|Global Talent in Adult Nursing Scholarship/}).waitFor()
    await page.getByRole('button', {name: '返回列表', exact: true}).click()
    assert.equal(await scholarshipSearch(page).inputValue(), 'Global Talent in Adult Nursing Scholarship')
    await catalogueTab(page).click()

    for (const query of ['曼彻斯特大学', 'Manchester']) {
      await search.fill(query)
      const university = page.getByRole('button', {name: '曼彻斯特大学', exact: true})
      await university.waitFor()
      assert.equal(await university.getAttribute('id'), 'university-63aeb941-3434-54bd-9add-4cd60040b76b')
      const cards = page.locator('.university-card')
      assert.equal(await cards.count(), 1)
      assert.equal(await cards.first().getByText('匹配项目', {exact: false}).count(), 0)
      await university.click()
      assert.equal(await page.getByRole('region', {name: '匹配项目'}).count(), 0)
      for (const id of manchesterIds) {
        const item = entries.find(entry => entry.opportunity_id === id)
        if (item.kind === 'scholarship') {
          await scholarships(page)
          await page.locator('#title-' + id).waitFor()
          await page.getByRole('button', {name: '项目', exact: true}).click()
        } else {
          const match = page.locator('#explore-programme-' + id + ', #title-' + id)
          const browse = page.getByRole('button', {name: '浏览所有项目', exact: true})
          await match.or(browse).filter({visible:true}).first().waitFor()
          if (!(await match.filter({visible:true}).count())) await browse.click()
          await match.filter({visible:true}).first().waitFor()
        }
      }
      await returnFromCampus(page)
    }

    await filters.click()
    await page.getByRole('combobox', {name: '学位', exact: true}).selectOption('master')
    await page.getByRole('button', {name: '显示大学', exact: true}).click()
    const manchester = page.locator('.university-card').filter({hasText: '曼彻斯特大学'})
    await manchester.getByText('匹配项目', {exact: false}).waitFor()
    await manchester.getByRole('button', {name: '曼彻斯特大学', exact: true}).click()
    const section = page.getByRole('region', {name: '匹配项目'})
    const firstPage = await section.locator('li').allTextContents()
    assert.ok(firstPage.length > 0)
    await section.getByRole('button', {name: '下一页项目', exact: true}).click()
    await section.locator('li').first().waitFor()
    assert.notDeepEqual(await section.locator('li').allTextContents(), firstPage)
    await section.getByRole('button', {name: '上一页项目', exact: true}).click()
    await section.locator('li').first().waitFor()
    assert.deepEqual(await section.locator('li').allTextContents(), firstPage)
    await returnFromCampus(page)
    await page.getByRole('button', {name: '清除全部筛选', exact: true}).click()

    await search.fill('Master of Clinical Psychology')
    await page.locator('.university-card').getByRole('button', {name: '梅西大学', exact: true}).click()
    const restricted = page.getByRole('region', {name: '匹配项目'}).getByRole('listitem')
      .filter({hasText: /Master of Clinical Psychology/}).first()
    await restricted.getByRole('link', {name: /Master of Clinical Psychology/}).waitFor()
    await restricted.getByText('官网未列为国际生可申请项目', {exact: true}).waitFor()
  } finally {
    await browser.close()
  }
})
