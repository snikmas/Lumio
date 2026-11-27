const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const F = require('./navigation-catalogue-fixture.cjs')
const origin = process.env.JINGDONG_QA_URL
const options = {skip: !origin, timeout: 60_000}
const button = (page, name) => page.getByRole('button', {name, exact: true})

async function visit(run, {returning = false, failRecords = false, savedItems = false} = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless: true})
  try {
    const application = structuredClone(F.firstApplication)
    application.status.next_action.description = 'Choose the academic qualification route and review its remaining requirements before preparing a UCAS application.'
    const fixture = F.workspaceFixture({
      applications: [application],
      activeJob: returning ? F.previewJob : null,
      bookmarks: savedItems ? [F.degree] : [],
    })
    if (savedItems) fixture.savedUniversities.set(F.institution.university_id, {
      university_id: F.institution.university_id,
      saved_at: F.checkedAt,
    })
    const context = await browser.newContext({viewport: {width: 1440, height: 950}, serviceWorkers: 'block'})
    if (returning) await context.addInitScript(({app, chat}) => {
      sessionStorage.setItem('jingdong-application-id', app)
      sessionStorage.setItem('jingdong-chat-id', chat)
    }, {app: application.application.application_id, chat: F.chatId})
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (!url.pathname.startsWith('/api/')) return route.continue()
      const failure = () => route.fulfill({status: 503, json: {ok: false, error: {code: 'synthetic_unavailable', message: '合成读取失败'}}})
      if (failRecords && url.pathname === '/api/applications') return failure()
      return fixture.handle(route)
    })
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    await page.goto(origin, {waitUntil: 'domcontentloaded', timeout: 30_000})
    await page.getByText('离线样例', {exact: true}).waitFor()
    await run(page, {recover: () => {failRecords = false}, requests: fixture.requests})
    assert.deepEqual(fixture.unexpected, [])
  } finally {await browser.close()}
}

test('Home elevates the selected application and exact retained research above exploration', options, async () => visit(async page => {
  const resume = page.getByRole('region', {name: '继续当前准备', exact: true})
  await resume.getByText('请先确认用于申请的学历，并核对该学历对应的其余要求，再准备 UCAS 申请。', {exact: true}).waitFor()
  await resume.getByText('2027 年 9 月', {exact: true}).waitFor()
  assert((await resume.boundingBox()).y < (await page.locator('.home-hero').boundingBox()).y)
  await resume.getByText('研究结果待确认', {exact: false}).waitFor()
  await button(resume, '继续准备这份申请').click()
  await page.getByRole('heading', {name: '我的申请', exact: true}).waitFor()
  assert.equal(await page.getByLabel('选择申请', {exact: false}).inputValue(), F.firstApplication.application.application_id)
  await button(page.getByRole('navigation', {name: '主导航'}), '首页').click()
  await button(resume, '继续这项研究').click()
  await page.getByRole('main', {name: '探索', exact: true}).waitFor()
  await page.locator(`[data-job-id="${F.previewJob.job_id}"]`).waitFor()
}, {returning: true}))

test('Home keeps its journey and record recovery after destinations move to Explore', options, async () => visit(async (page, {recover}) => {
  await button(page, '重新读取申请和文档').waitFor()
  assert.equal(await page.getByRole('region', {name: '留学目的地地图'}).count(), 0)
  assert.deepEqual(await page.locator('.journey-stops .journey-caption').allTextContents(), ['填写学位和入学季', '收藏想申请的项目', '记录暂未读到', '记录暂未读到', '查看还缺哪些材料'])
  recover()
  await button(page, '重新读取申请和文档').click()
  await button(page, '继续准备这份申请').waitFor()
}, {failRecords: true}))

test('Home counts saved universities alongside saved programmes independently of Explore', options, async () => visit(async (page, {requests}) => {
  const journey = page.getByRole('region', {name: '申请旅程地图'})
  await journey.getByText('2 个已收藏条目', {exact: true}).waitFor()
  assert.equal(requests.some(({path}) => path === '/catalogue/universities'), false)
}, {savedItems: true}))
