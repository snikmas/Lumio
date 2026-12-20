const assert = require('node:assert/strict')
const {chromium} = require('playwright')

// Point to an isolated frontend. The browser intercepts all API traffic, so no backend is needed.
const origin = process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL
const options = {skip: !origin, timeout: 60_000}
const button = (scope, name) => scope.getByRole('button', {name, exact: true})

const heading = (scope, name) => scope.getByRole('heading', {name, exact: true})
const side = (page, name) => button(page.getByRole('navigation', {name: '主导航'}), name)
const main = (page, name) => page.getByRole('main', {name, exact: true})
const search = page => page.getByRole('textbox', {name: '搜索大学、项目或城市', exact: true})
const card = (page, university) => button(page, university.name_zh || university.name)
const savedList = page => page.getByRole('region', {name: '收藏列表', exact: true})
const savedRow = (page, item) => savedList(page).locator(`[data-saved-id="${item.opportunity_id}"]`)
const remove = (page, item) => button(savedRow(page, item), `取消收藏：${item.name}`)
const emptySaved = page => heading(page, '收藏第一个选项')
const applicationTabs = page => page.getByRole('navigation', {name: '申请分区', exact: true})
const selectedApplication = page => page.evaluate(() => sessionStorage.getItem('jingdong-application-id'))

async function checkSavedFilters(page, award) {
  const savedSearch = savedList(page).getByRole('searchbox', {name: '搜索收藏', exact: true})
  assert.equal(await savedSearch.inputValue(), '')
  await savedSearch.fill('合成不匹配关键字')
  await savedList(page).getByRole('status').filter({hasText: '无匹配的收藏'}).waitFor()
  assert.equal(await savedRow(page, award).count(), 0)
  assert.equal(await emptySaved(page).count(), 0)
  await button(savedList(page), '清除搜索').click()
  await savedRow(page, award).waitFor()
  assert.equal(await savedSearch.inputValue(), '')
  assert.equal(await savedSearch.evaluate(el => el === document.activeElement), true)
  const types = page.getByRole('navigation', {name: '收藏类型'})
  await button(types, '项目 0').click()
  await savedList(page).getByText('尚未收藏项目。', {exact: true}).waitFor()
  assert.equal(await savedRow(page, award).count(), 0)
  await button(savedList(page), '查看全部收藏').click()
  await savedRow(page, award).waitFor()
}

async function checkSavedWatch(page, item, {enable = false} = {}) {
  const opener = button(savedRow(page, item), item.name)
  await opener.click()
  const details = page.locator('.opportunity-detail')
  await heading(details, item.name).waitFor()
  const watch = button(details, '日期提醒')
  if (enable) {
    const dates = details.locator('.sourced-deadlines')
    await heading(dates, '第二阶段申请接收截止').waitFor()
    const [deadline] = item.catalogue.deadlines
    await dates.getByText(deadline.date, {exact: true}).waitFor()
    await dates.getByText('查看日期原文与来源', {exact: true}).click()
    await dates.getByText(deadline.source_text, {exact: true}).waitFor()
    const link = dates.getByRole('link', {name: '官方日期来源', exact: true})
    assert.equal(await link.getAttribute('href'), item.evidence[0].url)
    await details.getByText('日期提醒已关闭。', {exact: true}).waitFor()
    await watch.click()
  }
  await details.getByText('已开启。仅提醒有来源的开放和截止日期。', {exact: true}).waitFor()
  assert.equal(await watch.getAttribute('aria-pressed'), 'true')
  await button(page, '返回列表').click()
  await opener.and(page.locator(':focus')).waitFor()
}

async function withWorkspace(fixture, run, storage = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({viewport: {width: 1280, height: 850}, reducedMotion: 'reduce', serviceWorkers: 'block'})
    const errors = []
    await context.addInitScript(values => {
      localStorage.setItem('lumio-language', 'zh-CN')
      localStorage.setItem('lumio-welcome', 'dismissed')
      for (const [key, value] of Object.entries(values)) sessionStorage.setItem(key, value)
    }, storage)
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort('blockedbyclient')
      if (url.pathname.startsWith('/api/')) return fixture.handle(route).catch(error => {
        errors.push(error.message)
        return route.abort('failed')
      })
      return route.continue()
    })
    await context.routeWebSocket('**/*', socket => socket.close())
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', error => errors.push(error.message))
    try {
      const [bootstrap] = await Promise.all([
        page.waitForResponse(response => response.url() === origin + '/api/bootstrap'),
        page.goto(origin, {waitUntil: 'domcontentloaded', timeout: 45_000}),
      ])
      assert.equal((await bootstrap.json()).data.mode, 'fixture')
      await page.getByRole('navigation', {name: '主导航'}).waitFor()
      await run(page)
    } catch (error) {
      if (fixture.unexpected.length || errors.length) {
        throw new Error(`${error.message}\nUnexpected API calls: ${fixture.unexpected.join(', ')}\nBrowser and fixture errors: ${errors.join('; ')}`, {cause: error})
      }
      throw error
    }
    assert.deepEqual(fixture.unexpected, [], 'Unexpected API calls must not reach a backend')
    assert.deepEqual(errors, [], 'Browser and fixture errors')
  } finally {
    await browser.close()
  }
}

module.exports = {
  applicationTabs, button, card, checkSavedFilters, checkSavedWatch, emptySaved, heading, main, options, origin, remove,
  savedList, savedRow, search, selectedApplication, side, withWorkspace,
}
