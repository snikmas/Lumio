const {openRecord, backToResults, scholarships} = require('./catalogue-navigation.cjs')
const assert = require('node:assert/strict')
const {randomUUID} = require('node:crypto')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {catalogueTab, universitySearch} = require('./explore-navigation.cjs')

const origin = process.env.JINGDONG_QA_URL
const options = {skip: !origin, timeout: 65000}
const {chinese, names} = require('./academic-labels.cjs')
const button = (scope, name) => scope.getByRole('button', {name: chinese(name), exact: true})
const search = universitySearch
const detail = page => page.locator('.opportunity-detail')
const programmeRow = (page, title) => page.locator('.opportunity-row').filter({has: button(page, title)})
const universityCard = (page, title) => page.locator('.university-card').filter({has: page.getByRole('heading', {name: names[title] || title, exact: true})})
const compare = page => page.getByRole('region', {name: '项目对比', exact: true})
const comparisonRow = (page, label) => compare(page).getByRole('row').filter({has: page.getByRole('rowheader', {name: label, exact: true})})

async function run(fn, viewport = {width: 1440, height: 940}) {
  assert.match(origin, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/)
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({viewport, reducedMotion: 'reduce', serviceWorkers: 'block'})
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    const connection = await data(context, '/bootstrap')
    assert.equal(connection.mode, 'fixture')
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(10000)
    await page.goto(origin)
    await page.getByText('离线样例', {exact: true}).waitFor()
    const put = (path, body) => data(context, path, {
      method: 'PUT', headers: {Origin: origin, 'X-CSRF-Token': connection.csrf}, data: body,
    })
    await fn(page, context, put)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}

async function data(context, path, options) {
  const response = await context.request.fetch(`${origin}/api${path}`, {...options, maxRedirects: 0})
  assert(response.ok(), `${path}: HTTP ${response.status()}`)
  const body = await response.json()
  assert.equal(body.ok, true, path)
  return body.data
}

async function nav(page, label) {
  await page.getByText('离线样例', {exact: true}).waitFor()
  const menu = button(page, '切换侧栏')
  if (await menu.isVisible()) await menu.click()
  const navigation = page.getByRole('navigation', {name: '主导航'})
  await button(navigation, label).click()
  await page.getByRole('main', {name: label, exact: true}).waitFor()
}

async function grouped(page, text, name) {
  await search(page).fill(text)
  const card = universityCard(page, name)
  await card.waitFor()
  return card
}

async function programmes(page) {
  await nav(page, '探索')
  await catalogueTab(page).click()
}

async function openProgramme(page, title, query = title) {
  await openRecord(page, title, query)
  await detail(page).getByRole('heading', {name: chinese(title), exact: true}).waitFor()
}

async function chooseComparison(page, title, query = title) {
  await openRecord(page, title, query)
  await button(detail(page), '加入对比').click()
  await backToResults(page)
}

async function exactFocus(locator) {
  assert(await locator.evaluate(element => document.activeElement === element && element.matches(':focus-visible')))
}

test('EXP-01 identifies course pages, genuine directories, shared URLs and indexed award gaps', options, async () => run(async (page, context) => {
  const universities = await data(context, '/catalogue/universities')
  assert.equal(await page.getByRole('region', {name: '留学目的地地图'}).count(), 0)
  assert.equal(await page.getByRole('region', {name: '近期来源核查'}).count(), 0)

  await nav(page, '探索')
  const deakin = universities.find(item => item.name === 'Deakin University')
  const card = await grouped(page, 'Deakin', deakin.name)
  assert.equal(await card.getByText('官方课程页面', {exact: true}).count(), 0)
  await card.locator('button[id^="university-"]').click()
  const profile = page.locator('.university-profile')
  const shared = profile.locator(`a[href="${deakin.programme_directory_url}"]`)
  await shared.waitFor()
  assert.equal(await shared.count(), 1)
  await profile.getByText('课程与资助信息指向同一页面。', {exact: true}).waitFor()

  await button(page, '返回大学列表').click()
  const sheffield = universities.find(item => item.name === 'The University of Sheffield')
  const sheffieldCard = await grouped(page, 'Sheffield', sheffield.name)
  assert.equal(await sheffieldCard.getByText('官方课程页面（资助来源）', {exact: true}).count(), 0)
  assert(sheffield.scholarship_directory_count > 0)
  assert.equal(await sheffieldCard.getByText(`${sheffield.scholarship_directory_count} 条奖学金目录记录`, {exact: true}).count(), 0)
  await sheffieldCard.locator('button[id^="university-"]').click()
  await profile.getByRole('link', {name: '官方课程目录', exact: true}).waitFor()
  assert.equal(await profile.getByRole('link', {name: '官方课程目录', exact: true}).getAttribute('href'), sheffield.programme_directory_url)
  assert.equal(await profile.getByRole('link', {name: '官方课程页面（资助来源）', exact: true}).getAttribute('href'), sheffield.funding_directory_url)
  await scholarships(page)
  await page.getByRole('region', {name: '奖学金目录'}).waitFor()
}))

test('EXP-02 compares sourced IELTS thresholds and an unknown with a separate pending profile fact', options, async () => run(async (page, context) => {
  const englishPending = 'Synthetic applicant: IELTS result pending.'
  const profile = await data(context, '/profile')
  await context.route('**/api/profile', route => route.fulfill({json: {ok: true, data: {...profile, fields: {...profile.fields, background: englishPending}}}}))
  await nav(page, '我的资料')
  await page.getByText(englishPending, {exact: true}).first().waitFor()

  await programmes(page)
  await chooseComparison(page, 'Nursing (Adult) BSc')
  await chooseComparison(page, 'Bachelor of Nursing')
  await page.reload()
  await programmes(page)
  await compare(page).locator('summary').filter({hasText: /^展开详细对比/}).click()
  const row = comparisonRow(page, '语言要求')
  const southampton = row.getByRole('cell').nth(0)
  await southampton.getByText(/雅思总分 7\.0，阅读、听力及口语各 7\.0，写作 6\.5/).waitFor()
  const programmeHeaders = compare(page).getByRole('columnheader').locator('button[id^="compared-"]')
  assert.deepEqual(await programmeHeaders.allTextContents(), ['Nursing (Adult) BSc', 'Bachelor of Nursing'].map(chinese))
  const evidence = southampton.locator('summary')
  await evidence.press('Enter')
  assert.match(await evidence.textContent(), /核对日期 \d{4}-\d{2}-\d{2}/)
  const source = southampton.getByRole('link', {name: /官方来源/})
  assert.match(await source.getAttribute('href'), /southampton\.ac\.uk\/courses\/nursing-adult-degree-bsc$/)
  assert.equal((await row.getByRole('cell').nth(1).innerText()).trim(), '待核实')
  assert.equal(await row.getByText(englishPending).count(), 0)
}))

test('EXP-03 puts the assigned Southampton application and Princeton funding evidence next to the claims', options, async () => run(async (page, context) => {
  const entries = (await data(context, '/catalogue?limit=100')).entries
  await programmes(page)
  await openProgramme(page, 'Nursing (Adult) BSc')
  const southampton = entries.find(item => item.name === 'Nursing (Adult) BSc')
  const guide = southampton.evidence.find(source => source.url.endsWith('/study/undergraduate/apply'))
  assert(southampton.catalogue.application_evidence_ids.includes(guide.evidence_id))
  const application = detail(page).getByRole('link', {name: '官方申请参考 · apply', exact: true})
  assert.equal(await application.getAttribute('href'), guide.url)
  const guideEvidence = detail(page).locator('summary').filter({hasText: /^查看核对依据 · apply · 核对日期/})
  await guideEvidence.press('Enter')
  await detail(page).getByText(/may apply before completing qualifications or English evidence/).waitFor()
  await backToResults(page)

  await openProgramme(page, 'PhD Mathematics')
  const princeton = entries.find(item => item.name === 'PhD Mathematics')
  const refs = princeton.evidence.filter(source => princeton.catalogue.funding_evidence_ids.includes(source.evidence_id))
  assert.equal(refs.length, 2)
  const funding = detail(page).getByRole('link', {name: /^官方资助参考/})
  assert.deepEqual(await funding.evaluateAll(links => links.map(link => link.href).sort()), refs.map(ref => ref.url).sort())
  await detail(page).getByText(/不能用于推定 2027\/28 学年的减免前学费或津贴/).waitFor()
}))

test('EXP-04 compares confirmed budget with supported tuition and retains the award condition and unpriced costs', options, async () => run(async (page, context) => {
  const profile = await data(context, '/profile')
  let budget = {amount: '30000', currency: 'GBP', period: 'year'}
  const profileRoute = '**/api/profile'
  await context.route(profileRoute, route => route.fulfill({json: {ok: true, data: {...profile, fields: {...profile.fields, budget}}}}))
  await programmes(page)
  const msc = 'MSc Advanced Computer Science'
  const award = 'Manchester Alumni Loyalty Discount'
  await chooseComparison(page, msc)
  await chooseComparison(page, award)
  await compare(page).locator('summary').filter({hasText: /^展开详细对比/}).click()
  await catalogueTab(page).click()
  await search(page).fill(msc)
  const funding = comparisonRow(page, '资助')
  const tuition = comparisonRow(page, '学费与预算')
  await tuition.getByText(/GBP 41400 · 每学年/).waitFor()
  await tuition.getByText(/已确认预算 GBP 30,000 · 每年/).waitFor()
  await tuition.getByText(/超出预算 GBP 11,400（资助前/).waitFor()
  const fundingCells = funding.getByRole('cell')
  assert.equal(await fundingCells.count(), 2)
  for (const cell of await fundingCells.all()) {
    await cell.getByText(/学费 10%/).waitFor()
    const condition = cell.locator('li').filter({hasText: /在曼彻斯特大学或曼彻斯特都会大学的本科学习经历/}).first()
    const disclosure = condition.locator('summary')
    if (await disclosure.count()) await disclosure.click()
    await condition.waitFor()
    assert.match(await condition.innerText(), /在曼彻斯特大学或曼彻斯特都会大学的本科学习经历/)
  }
  await openProgramme(page, msc)
  for (const text of [/GBP 41400 · 每学年/, /GBP 0 · 一次性/, /生活与住宿/, /保险费与移民医疗附加费/, /^交通与旅行$/, /超出预算 GBP 11,400（资助前/]) {
    await detail(page).getByText(text).first().waitFor()
  }
  for (const [change, expected] of [[{currency: 'CNY'}, '学费与预算币种不同，无法直接比较。'], [{period: 'month'}, '学费与预算周期无法直接比较。']]) {
    budget = {amount: '30000', currency: 'GBP', period: 'year', ...change}
    await page.reload()
    await nav(page, '探索')
    await detail(page).getByText(expected, {exact: true}).waitFor()
    assert.equal(await detail(page).getByText(/超出预算 GBP 11,400/).count(), 0)
  }
}))

test('EXP-05 retains Melbourne February and alternative July deadline scope after reloading Compare', options, async () => run(async page => {
  await programmes(page)
  await chooseComparison(page, 'Bachelor of Arts')
  await chooseComparison(page, 'Nursing (Adult) BSc')
  await page.reload()
  await programmes(page)
  await compare(page).locator('summary').filter({hasText: /^展开详细对比/}).click()
  const melbourne = comparisonRow(page, '截止日期').getByRole('cell').first()
  const dates = [
    ['年初入学直接申请截止', '2026-11-30', '2027 年 2 月'],
    ['年中入学直接申请截止', '2027-05-31', '2027 年 7 月'],
  ]
  for (const [label, date, scope] of dates) {
    const deadline = melbourne.locator(':scope > div').filter({has: page.getByText(`${label} · ${date}`, {exact: true})})
    await deadline.waitFor()
    assert.match(await deadline.textContent(), new RegExp(scope))
  }
  await openProgramme(page, 'Bachelor of Arts')
  for (const [label, date, scope] of dates) {
    const deadline = detail(page).locator('.sourced-deadlines article').filter({has: page.getByRole('heading', {name: label, exact: true})})
    await deadline.getByText(date, {exact: true}).waitFor()
    assert.match(await deadline.textContent(), new RegExp(scope))
  }
}))

test('EXP-06 keyboard return restores the programme funding link and then the university', options, async () => run(async page => {
  await nav(page, '探索')
  const country = page.getByRole('combobox', {name: '国家或地区', exact: true})
  await country.selectOption('United Kingdom')
  const card = await grouped(page, 'Manchester', 'The University of Manchester')
  const universityOpener = card.locator('button[id^="university-"]')
  await universityOpener.press('Enter')
  const msc = 'MSc Advanced Computer Science'
  const award = 'Manchester Alumni Loyalty Discount'
  await button(page.locator('.university-profile'), '项目').click()
  const row = page.locator('li[data-programme-row]').filter({hasText: chinese(msc)})
  await row.locator(':scope > details > summary').press('Enter')
  const programme = button(row, msc)
  await programme.focus()
  const universityScroll = await page.evaluate(() => scrollY)
  await programme.press('Enter')
  await detail(page).getByRole('heading', {name: chinese(msc), exact: true}).waitFor()
  const funding = detail(page).getByRole('button', {name: new RegExp('^' + chinese(award) + ' ·')})
  await funding.focus()
  const programmeScroll = await page.evaluate(() => scrollY)
  assert(programmeScroll > 0)
  await funding.press('Enter')
  await detail(page).getByRole('heading', {name: chinese(award), exact: true}).waitFor()
  await button(page, '返回项目').press('Enter')
  await funding.waitFor()
  await exactFocus(funding)
  assert(Math.abs(await page.evaluate(() => scrollY) - programmeScroll) <= 3)
  await button(page, '返回大学').press('Enter')
  await programme.waitFor()
  await exactFocus(programme)
  assert(Math.abs(await page.evaluate(() => scrollY) - universityScroll) <= 3)

  await scholarships(page)
  const directAward = button(programmeRow(page, award), award)
  await directAward.press('Enter')
  await detail(page).getByRole('heading', {name: chinese(award), exact: true}).waitFor()
  assert.equal(await button(page, '返回项目').count(), 0)
  await button(page, '返回大学').press('Enter')
  await exactFocus(directAward)
  await button(page, '返回大学列表').press('Enter')
  await exactFocus(universityOpener)
  assert.equal(await country.inputValue(), 'United Kingdom')
  assert.equal(await search(page).inputValue(), 'Manchester')
}))

test('EXP-07 and CAT-01 fit the first photo card at 390×844 and retain keyboard filter editing', options, async () => run(async page => {
  await nav(page, '探索')
  const card = page.locator('.university-card').first()
  const title = card.getByRole('heading')
  const location = card.locator('.university-location')
  await title.waitFor()
  for (const locator of [title, location]) {
    const box = await locator.boundingBox()
    assert(box && box.y >= 0 && box.y + box.height <= 844, `Outside the initial viewport: ${await locator.textContent()}`)
  }
  assert.equal(await card.locator('img').count(), 1)
  assert(await search(page).isVisible())
  assert.equal(await page.locator('.coverage-note').count(), 0)
  const filters = page.getByRole('button', {name: /^筛选(?: · \d+)?$/})
  const degree = page.getByRole('combobox', {name: '学位', exact: true})
  const subject = page.getByRole('combobox', {name: '学科', exact: true})
  assert.equal(await degree.isVisible(), false)
  await filters.press('Enter')
  await degree.selectOption('bachelor')
  await page.keyboard.press('Escape')
  await exactFocus(filters)
  await filters.press('Enter')
  assert.equal(await degree.inputValue(), '')
  await degree.selectOption('bachelor')
  await subject.selectOption({label: '护理'})
  await button(page, '显示大学').press('Enter')
  await page.getByRole('button', {name: '筛选 · 2', exact: true}).waitFor()
  await button(page, '清除全部筛选').press('Enter')
  assert.equal(await filters.innerText(), '筛选')
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const rows = page.locator('.university-card h2')
  const matchingSchools = async query => {
    await search(page).fill('no results expected')
    await page.getByText('没有符合搜索条件的结果。', {exact: true}).waitFor()
    await search(page).fill(query)
    await rows.first().waitFor()
    return rows.allTextContents()
  }
  assert.deepEqual(await matchingSchools('护理'), await matchingSchools('Nursing'))
}, {width: 390, height: 844}))

test('EXP-08 retains per-record note drafts, saves explicitly and shows a concurrent revision conflict', options, async () => run(async (page, context, put) => {
  const entries = (await data(context, '/catalogue?limit=100')).entries
  const programme = entries.find(item => item.name === 'PhD Mathematics')
  const other = entries.find(item => item.name === 'Bachelor of Arts')
  const saved = await data(context, '/saved')
  for (const item of [programme, other]) {
    if (!saved.some(bookmark => bookmark.opportunity_id === item.opportunity_id)) {
      await put(`/saved/${item.opportunity_id}`, {action_id: randomUUID(), expected_revision: 0})
    }
  }
  const notePath = `/saved/${programme.opportunity_id}/note`
  const current = async () => (await data(context, '/saved')).find(item => item.opportunity_id === programme.opportunity_id)
  let original = await current()
  if (original.note) original = await put(notePath, {action_id: randomUUID(), expected_revision: original.revision, note: ''})

  await nav(page, '收藏')
  await button(page.locator('.opportunity-row').filter({has: page.getByRole('heading', {name: names[programme.name], exact: true})}), '查看详情').click()
  const disclosure = detail(page).locator('summary').filter({hasText: /^个人备注/})
  await disclosure.press('Enter')
  const editor = detail(page).getByRole('textbox', {name: '个人备注', exact: true})
  const question = 'Synthetic: Is summer funding included?'
  await editor.fill(question)
  await nav(page, '文档')
  await nav(page, '收藏')
  assert.equal(await editor.inputValue(), question)
  assert.equal((await current()).note, original.note)
  await button(detail(page), '保存备注').click()
  await detail(page).getByRole('status').filter({hasText: '备注已保存'}).waitFor()

  await page.reload()
  await nav(page, '收藏')
  await disclosure.press('Enter')
  assert.equal(await editor.inputValue(), question)
  const revision = (await current()).revision
  const localEdit = 'Synthetic: Check whether the summer stipend covers housing.'
  await editor.fill(localEdit)
  await nav(page, '文档')
  await nav(page, '收藏')
  assert.equal(await editor.inputValue(), localEdit)
  await button(page, '返回列表').click()
  const otherCard = page.locator('.opportunity-row').filter({has: page.getByRole('heading', {name: names[other.name], exact: true})})
  const otherNote = otherCard.locator('summary').filter({hasText: /^个人备注/})
  await otherNote.press('Enter')
  assert.notEqual(await otherCard.getByRole('textbox', {name: '个人备注', exact: true}).inputValue(), localEdit)
  await button(page.locator('.opportunity-row').filter({has: page.getByRole('heading', {name: names[programme.name], exact: true})}), '查看详情').click()
  assert.equal(await editor.inputValue(), localEdit)

  const secondTab = 'Synthetic: Ask the department about summer funding.'
  const concurrentEdit = await put(notePath, {action_id: randomUUID(), expected_revision: revision, note: secondTab})
  assert.notEqual(concurrentEdit.revision, revision)
  const rejected = page.waitForResponse(response => response.request().method() === 'PUT' && new URL(response.url()).pathname === `/api${notePath}`)
  await button(detail(page), '保存备注').click()
  const conflict = await rejected
  assert.equal(conflict.status(), 409)
  assert.equal((await conflict.json()).error.code, 'saved_conflict')
  await detail(page).getByRole('status').filter({hasText: '备注已在其他页面更新'}).waitFor()
  assert.equal(await editor.inputValue(), localEdit)
  await detail(page).getByText(`最新已保存备注 · ${secondTab}`, {exact: true}).waitFor()
  assert.equal((await current()).note, secondTab)
  await button(detail(page), '采用最新备注').click()
  assert.equal(await editor.inputValue(), secondTab)
}))
