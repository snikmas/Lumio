const test = require('node:test')
const assert = require('node:assert/strict')
const {chromium} = require('playwright')
const {degree, award, institution, workspaceFixture} = require('./navigation-catalogue-fixture.cjs')

const origin = process.env.JINGDONG_NAVIGATION_QA_URL
const programme = {...degree, name: '架空海洋工学 MSc 2027', name_en: 'Synthetic Ocean Engineering MSc 2027', name_zh: '合成海洋工程 MSc 2027'}
const scholarship = {...award, name: '架空テスト奨学金 ABC 2027', name_en: 'Synthetic Test Scholarship ABC 2027', name_zh: '合成测试奖学金 ABC 2027'}
const directoryProgramme = {name: '架空環境学 2027', name_en: 'Synthetic Environmental Studies 2027', name_zh: '合成环境学 2027',
  level: 'master', unit: null, languages: [], url: 'https://example.invalid/environment', source_key: 'courses'}
const directoryAward = {title: '架空支援奨学金 2027', title_en: 'Synthetic Support Scholarship 2027', title_zh: '合成资助奖学金 2027',
  url: 'https://example.invalid/support', source_url: 'https://example.invalid/funding'}
const plainProgramme = {...directoryProgramme, name: 'Synthetic Biology', name_en: 'Synthetic Biology',
  name_zh: '合成生物学', url: 'https://example.invalid/biology'}
const programmes = {sources: [{key: 'courses', url: 'https://example.invalid/courses', label: 'Synthetic courses',
  checked_on: '2026-11-27', coverage: 'partial', audience: 'general', scope: 'Synthetic source'}], programmes: [directoryProgramme, plainProgramme]}
const scholarships = {checked_on: '2026-11-27', sources: [{url: directoryAward.source_url, coverage: 'partial', note: 'Synthetic source'}], awards: [directoryAward]}

async function checkListing(row, name, url) {
  const summary = row.locator(':scope > details > summary')
  await summary.getByText(name, {exact: true}).waitFor()
  await summary.press('Enter')
  const link = row.getByRole('link', {name, exact: true})
  await link.waitFor()
  assert.equal(await link.getAttribute('href'), url)
  await summary.press('Space')
  assert.equal(await link.isVisible(), false)
}

async function language(page, from, next) {
  await page.getByRole('button', {name: from, exact: true}).click()
  await page.getByRole('menuitemradio', {name: next, exact: true}).click()
}

test('persisted bilingual names render in saved, compare, Explore and both directories after reload', {skip: !origin, timeout: 90_000}, async () => {
  const fixture = workspaceFixture({bookmarks: [programme, scholarship],
    programmeDirectories: {[institution.university_id]: programmes}, scholarshipDirectories: {[institution.university_id]: scholarships}})
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}, serviceWorkers: 'block'})
    const errors = []
    await context.addInitScript(() => {if (!localStorage.getItem('lumio-language')) localStorage.setItem('lumio-language', 'en')})
    await context.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      const ok = data => route.fulfill({json: {ok: true, data}})
      if (url.pathname === '/api/catalogue') return ok({entries: [programme, scholarship], next_offset: null, coverage: 'Synthetic names', preparation_by_id: {}})
      if (url.pathname.startsWith('/api/')) return fixture.handle(route)
      return route.continue()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(origin + '/#saved')
    const button = name => page.getByRole('button', {name, exact: true})
    for (const item of [programme, scholarship]) {
      await button(item.name_en).waitFor()
      await button(`Add ${item.name_en} to comparison`).click()
    }
    const comparison = page.getByRole('region', {name: 'Side by side', exact: true})
    await comparison.getByText(programme.name_en, {exact: true}).first().waitFor()
    await button(programme.name_en).click()
    await page.locator('h1[data-catalogue-title]').getByText(programme.name_en, {exact: true}).waitFor()
    const original = page.locator('.opportunity-detail details.academic-originals').first()
    await original.locator('summary').click()
    assert.equal(await original.locator('p').innerText(), programme.name)
    await language(page, 'Display language', '中文')
    await page.locator('h1[data-catalogue-title]').getByText(programme.name_zh, {exact: true}).waitFor()
    await page.reload()
    await page.locator('h1[data-catalogue-title]').getByText(programme.name_zh, {exact: true}).waitFor()
    assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN')
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('lumio-catalogue-comparison'))), [programme.opportunity_id, scholarship.opportunity_id])
    await page.getByRole('button', {name: '返回列表', exact: true}).click()
    const savedSearch = page.getByRole('searchbox', {name: '搜索收藏', exact: true})
    for (const query of [programme.name, programme.name_en, programme.name_zh]) {
      await savedSearch.fill(query)
      await button(programme.name_zh).waitFor()
      assert.equal(await button(scholarship.name_zh).count(), 0)
    }
    await savedSearch.fill('Unlisted synthetic programme')
    await page.getByText('无匹配的收藏', {exact: true}).waitFor()
    await button('清除搜索').click()
    assert.equal(await savedSearch.evaluate(el => document.activeElement === el), true)
    await button(scholarship.name_zh).waitFor()
    await button(programme.name_zh).click()
    await button('返回列表').click()
    assert.equal(await button(programme.name_zh).evaluate(el => document.activeElement === el), true)
    await page.goto(origin + '/#explore/universities')
    await button(institution.name_zh).click()
    await page.getByRole('region', {name: '专业与学位目录', exact: true}).waitFor()
    const programmeSearch = page.getByRole('searchbox', {name: '搜索项目', exact: true}).or(page.getByRole('searchbox', {name: 'Search programmes', exact: true}))
    const programmeRow = page.locator('li[data-programme-row]')
    for (const query of [directoryProgramme.name, directoryProgramme.name_en, directoryProgramme.name_zh]) {
      await programmeSearch.fill(query)
      await checkListing(programmeRow, directoryProgramme.name_zh, directoryProgramme.url)
    }
    await language(page, '显示语言', 'English')
    await checkListing(programmeRow, directoryProgramme.name_en, directoryProgramme.url)
    await programmeSearch.fill(plainProgramme.name)
    await checkListing(programmeRow, plainProgramme.name_en, plainProgramme.url)
    assert.equal(await programmeRow.locator('details.academic-originals').count(), 0)
    await page.locator('.university-profile').getByRole('button', {name: 'Scholarships', exact: true}).click()
    const directory = page.getByRole('region', {name: 'Scholarship directory', exact: true})
    for (const query of [directoryAward.title, directoryAward.title_en, directoryAward.title_zh]) {
      await directory.getByRole('searchbox').fill(query)
      await checkListing(directory.locator('li[data-award-row]'), directoryAward.title_en, directoryAward.url)
    }
    await page.getByRole('button', {name: 'Back to universities', exact: true}).click()
    await page.getByRole('navigation', {name: 'Explore sections'}).getByRole('button', {name: 'Scholarships', exact: true}).click()
    await button('Details for ' + directoryAward.title_en).click()
    await page.locator('h1[data-catalogue-title]').getByText(directoryAward.title_en, {exact: true}).waitFor()
    await page.locator('.opportunity-detail details.academic-originals summary').click()
    await page.locator('.opportunity-detail').getByText(directoryAward.title, {exact: true}).waitFor()
    assert.deepEqual(errors, [])
    assert.deepEqual(fixture.unexpected, [])
  } finally {
    await browser.close()
  }
})
