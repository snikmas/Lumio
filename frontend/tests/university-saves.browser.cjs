const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {award, degree, institution, workspaceFixture} = require('./navigation-catalogue-fixture.cjs')

const origin = process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL
const button = (scope, name) => scope.getByRole('button', {name, exact: true})
const heading = (scope, name) => scope.getByRole('heading', {name, exact: true})
const nav = (page, name) => button(page.getByRole('navigation', {name: '主导航'}), name)

test('University saves retry in place and reopen separately from saved programmes and notes', {skip: !origin, timeout: 60_000}, async () => {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const source = 'https://example.invalid/scholarships'
  const otherAwards = Array.from({length: 25}, (_, index) => ({
    title: `Harbour Award ${index + 1}`, url: `${source}/${index + 1}`, source_url: source,
  }))
  const fixture = workspaceFixture({scholarshipDirectories: {
    [institution.university_id]: {
      sources: [], checked_on: null,
      awards: [...otherAwards, {title: award.name, url: award.target.candidate_url, source_url: source}],
    },
  }})
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({serviceWorkers: 'block'})
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort('blockedbyclient')
      if (url.pathname.startsWith('/api/')) return fixture.handle(route)
      return route.continue()
    })
    await page.goto(origin)
    await nav(page, '探索').click()

    const schoolId = institution.university_id
    const card = page.locator('.university-card').filter({hasText: institution.name_zh}).first()
    const cardBookmark = button(card, `收藏 ${institution.name_zh}`)
    fixture.failUniversitySaves.add(schoolId)
    await cardBookmark.click()
    const failure = page.getByRole('alert').filter({hasText: '未能更新大学收藏'})
    await failure.waitFor()
    assert.equal(await cardBookmark.getAttribute('aria-pressed'), 'false')
    assert.equal(fixture.savedUniversities.size, 0)
    fixture.failUniversitySaves.delete(schoolId)
    await button(failure, '重试').click()
    await card.locator('button[aria-pressed=true]').waitFor()
    assert.equal(fixture.savedUniversities.size, 1)
    assert.equal(fixture.requests.filter(request => request.method === 'PUT' && request.path === `/saved/universities/${schoolId}`).length, 2)

    await card.locator('.university-card-open').click()
    const profile = page.locator('.university-profile')
    await heading(profile, institution.name_zh).waitFor()
    assert.equal(await button(profile, `收藏 ${institution.name_zh}`).getAttribute('aria-pressed'), 'true')
    await button(page, degree.name).click()
    const detail = page.locator('.opportunity-detail')
    await button(detail, '收藏这个条目').click()
    await button(detail, '取消收藏').waitFor()
    await nav(page, '收藏').click()
    const savedSchools = page.getByRole('region', {name: '收藏的大学'})
    const opener = button(savedSchools, institution.name_zh)
    await opener.waitFor()
    const row = page.locator('.opportunity-row').filter({has: heading(page, degree.name)})
    const note = 'Confirm the campus before applying'
    await row.locator('summary').filter({hasText: /^个人备注/}).click()
    await row.getByRole('textbox', {name: '个人备注'}).fill(note)
    await button(row, '保存备注').click()
    await row.getByText('备注已保存').waitFor()

    await nav(page, '首页').click()
    await page.getByRole('group', {name: '申请概览'}).getByRole('button', {name: /^2\s*收藏$/}).waitFor()
    await nav(page, '收藏').click()
    await page.reload()
    await opener.click()
    await heading(profile, institution.name_zh).waitFor()
    const scholarships = button(profile, '奖学金')
    await scholarships.click()
    const search = page.getByRole('searchbox', {name: '搜索本校奖学金'})
    await search.fill('Harbour')
    await button(page, '显示更多奖学金').click()
    const directory = page.getByRole('region', {name: '奖学金目录'})
    const awardOpener = button(directory, award.name)
    await awardOpener.click()
    await heading(detail, award.name).waitFor()
    await button(page, '返回大学').click()
    assert.equal(await scholarships.getAttribute('aria-pressed'), 'true')
    assert.equal(await search.inputValue(), 'Harbour')
    assert.equal(await awardOpener.evaluate(element => element === document.activeElement), true)
    await button(page, '返回列表').click()
    assert.equal(await opener.evaluate(element => element === document.activeElement), true)
    await button(row, degree.name).click()
    await heading(detail, degree.name).waitFor()
    await detail.locator('summary').filter({hasText: /^个人备注/}).click()
    assert.equal(await detail.getByRole('textbox', {name: '个人备注'}).inputValue(), note)
    await button(page, '返回列表').click()
    await button(savedSchools, `取消收藏大学：${institution.name_zh}`).click()
    await savedSchools.waitFor({state: 'hidden'})
    await row.getByText(note, {exact: false}).first().waitFor()
    assert.equal(fixture.savedUniversities.size, 0)
    assert.equal(fixture.saved.get(degree.opportunity_id).note, note)
    assert.deepEqual(fixture.unexpected, [])
  } finally {
    await browser.close()
  }
})
