const {scholarships} = require('./catalogue-navigation.cjs')
const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')

const origin = process.env.JINGDONG_QA_URL
const options = {skip: !origin, timeout: 60_000}
const nursingIds = [
  '5f00bb40-8e09-5d16-860d-e8fa9512f052',
  '853fa0f0-661e-5059-8bb2-21b3a0067351',
  '1c4cde66-545b-5dd2-8fbc-dc4da1e02421',
  '982c73c3-f09a-5700-805b-77890a1fa66e',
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
    const catalogue = await page.evaluate(async () => (await (await fetch('/api/catalogue?limit=100')).json()).data.entries)
    const schools = [...new Set(nursingIds.map(id => catalogue.find(item => item.opportunity_id === id).university_id))].sort()
    const shownSchools = async count => {
      const cards = page.locator('.university-card button[id^="university-"]')
      await page.waitForFunction(count => document.querySelectorAll('.university-card').length === count, count)
      return cards.evaluateAll(buttons => buttons.map(button => button.id.slice('university-'.length)).sort())
    }
    const search = page.getByLabel('搜索大学、项目、学科或资助', {exact: true})
    const explore = page.getByRole('navigation', {name: '主导航'}).getByRole('button', {name: '探索', exact: true})
    await explore.click()
    const degree = page.getByRole('combobox', {name: '学位', exact: true})
    await degree.selectOption('bachelor')
    for (const query of ['护理', 'Nursing']) {
      await search.fill('no matches expected')
      assert.deepEqual(await shownSchools(0), [])
      await search.fill(query)
      assert.deepEqual(await shownSchools(schools.length), schools)
    }
    await search.fill('')
    const subject = page.getByRole('combobox', {name: '学科', exact: true})
    await subject.selectOption({label: '护理'})
    assert.deepEqual(await shownSchools(schools.length), schools)
    await subject.selectOption('')
    await degree.selectOption('')

    const university = page.getByRole('button', {name: '曼彻斯特大学', exact: true})
    for (const query of ['曼彻斯特大学', 'Manchester']) {
      await search.fill('no matches expected')
      await university.waitFor({state: 'hidden'})
      await search.fill(query)
      await university.waitFor()
      assert.equal(await university.getAttribute('id'), 'university-63aeb941-3434-54bd-9add-4cd60040b76b')
      assert.equal(await page.locator('.university-card').count(), 1)
      await university.click()
      for (const id of manchesterIds) {
        const item = catalogue.find(entry => entry.opportunity_id === id)
        if (item.kind === 'scholarship') await scholarships(page)
        else await page.getByRole('button', {name: '项目', exact: true}).click()
        await page.locator('#title-' + id).waitFor()
      }
      await page.getByRole('button', {name: '返回大学列表', exact: true}).click()
    }
  } finally {
    await browser.close()
  }
})
