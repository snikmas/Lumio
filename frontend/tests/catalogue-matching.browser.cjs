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
    const shownIds = async count => {
      await page.waitForFunction(
        count => document.querySelectorAll('.opportunity-row').length === count, count,
      )
      const titles = page.locator('.opportunity-row').getByRole('heading').getByRole('button')
      return titles.evaluateAll(buttons => buttons.map(button => button.id.slice('title-'.length)).sort())
    }
    const grouped = page.getByRole('button', {name: '大学卡片', exact: true})
    const programmes = page.getByRole('button', {name: '项目与资助', exact: true})
    const search = page.getByLabel('搜索大学、项目、学科或资助', {exact: true})
    const explore = page.getByRole('navigation', {name: '主导航'}).getByRole('button', {name: '探索', exact: true})
    await explore.click()
    await programmes.click()
    const degree = page.getByRole('combobox', {name: '学位', exact: true})
    await degree.selectOption('bachelor')
    for (const query of ['护理', 'Nursing']) {
      await search.fill('no matches expected')
      assert.deepEqual(await shownIds(0), [])
      await search.fill(query)
      assert.deepEqual(await shownIds(4), [...nursingIds].sort())
    }
    await search.fill('')
    const subject = page.getByRole('combobox', {name: '学科', exact: true})
    await subject.selectOption({label: '护理'})
    assert.deepEqual(await shownIds(4), [...nursingIds].sort())
    await subject.selectOption('')
    await degree.selectOption('')

    const university = page.getByRole('button', {name: '查看大学详情 · 曼彻斯特大学', exact: true})
    for (const query of ['曼彻斯特大学', 'Manchester']) {
      await grouped.click()
      await search.fill('no matches expected')
      await university.waitFor({state: 'hidden'})
      await search.fill(query)
      await university.waitFor()
      assert.equal(await university.getAttribute('id'), 'university-63aeb941-3434-54bd-9add-4cd60040b76b')
      assert.equal(await page.locator('.university-card').count(), 1)
      await programmes.click()
      assert.deepEqual(await shownIds(2), [...manchesterIds].sort())
    }
  } finally {
    await browser.close()
  }
})
