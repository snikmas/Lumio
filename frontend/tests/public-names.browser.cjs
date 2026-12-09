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
      if (url.pathname === '/api/catalogue/explore') {
        const isAward = url.searchParams.get('tab') === 'scholarships'
        const items = isAward ? [{...directoryAward, id: 'synthetic-award', opportunity_id: null, university_id: institution.university_id,
          university_name: institution.name, country: institution.country}] : [{university: institution, programme_contributed_match: true,
          matching_programme_count: 1, matching_programmes: [{...directoryProgramme, levels: ['master'], source_url: programmes.sources[0].url, opportunity_id: null}]}]
        return ok({items, total: items.length, offset: 0, limit: 25, facets: {degrees: ['master'], subjects: []}})
      }
      if (url.pathname.startsWith('/api/')) return fixture.handle(route)
      return route.continue()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(origin + '/#saved')
    await page.getByRole('heading', {name: programme.name_en, exact: true}).waitFor()
    const rows = page.locator('.opportunity-row')
    await rows.filter({has: page.getByRole('heading', {name: programme.name_en, exact: true})}).getByRole('button', {name: 'Add to comparison', exact: true}).click()
    await rows.filter({has: page.getByRole('heading', {name: scholarship.name_en, exact: true})}).getByRole('button', {name: 'Add to comparison', exact: true}).click()
    const comparison = page.getByRole('region', {name: 'Programme comparison', exact: true})
    await comparison.getByText(programme.name_en, {exact: true}).first().waitFor()
    await page.locator('#title-' + programme.opportunity_id).click()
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
    const savedSearch = page.getByRole('textbox', {name: '搜索大学、项目、学科或资助', exact: true})
    for (const query of [programme.name, programme.name_en, programme.name_zh]) {
      await savedSearch.fill(query)
      await page.getByRole('heading', {name: programme.name_zh, exact: true}).waitFor()
      assert.equal(await page.getByRole('heading', {name: scholarship.name_zh, exact: true}).count(), 0)
    }
    await page.goto(origin + '/#explore')
    await page.locator('#university-' + institution.university_id).click()
    await page.getByRole('button', {name: '浏览所有项目', exact: true}).click()
    const programmeSearch = page.locator('#directory-query')
    for (const query of [directoryProgramme.name, directoryProgramme.name_en, directoryProgramme.name_zh]) {
      await programmeSearch.fill(query)
      await page.getByRole('link', {name: directoryProgramme.name_zh, exact: true}).waitFor()
    }
    await language(page, '显示语言', 'English')
    await page.getByRole('link', {name: directoryProgramme.name_en, exact: true}).waitFor()
    await programmeSearch.fill(plainProgramme.name)
    const plainRow = page.locator('[data-programme-row]').filter({has: page.getByRole('link', {name: plainProgramme.name_en, exact: true})})
    await plainRow.waitFor()
    assert.equal(await plainRow.locator('details.academic-originals').count(), 0)
    await page.locator('.university-profile').getByRole('button', {name: 'Scholarships', exact: true}).click()
    const directory = page.getByRole('region', {name: 'Scholarship directory', exact: true})
    for (const query of [directoryAward.title, directoryAward.title_en, directoryAward.title_zh]) {
      await directory.getByRole('searchbox').fill(query)
      await directory.getByRole('link', {name: directoryAward.title_en, exact: true}).waitFor()
    }
    await page.getByRole('button', {name: 'Back to universities', exact: true}).click()
    await page.getByRole('navigation', {name: 'Explore sections'}).getByRole('button', {name: 'Scholarships', exact: true}).click()
    await page.getByRole('button', {name: directoryAward.title_en, exact: true}).click()
    await page.locator('h1[data-catalogue-title]').getByText(directoryAward.title_en, {exact: true}).waitFor()
    await page.locator('.opportunity-detail details.academic-originals summary').click()
    await page.locator('.opportunity-detail').getByText(directoryAward.title, {exact: true}).waitFor()
    assert.deepEqual(errors, [])
    assert.deepEqual(fixture.unexpected, [])
  } finally {
    await browser.close()
  }
})
