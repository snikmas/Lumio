const assert = require('node:assert/strict')
const {test} = require('node:test')
const {
  award, blockedJob, chatId, checkedAt, degree, firstApplication, fourth, institution,
  otherUniversities, previewApplication, previewJob, retainedPreviewJob, second, secondApplication, third, workspaceFixture,
} = require('./navigation-catalogue-fixture.cjs')

const {
  applicationTabs, button, card, checkSavedFilters, checkSavedWatch, emptySaved, heading, main, options, origin, remove,
  savedList, savedRow, search, selectedApplication, side, withWorkspace,
} = require('./navigation-catalogue-workspace.cjs')

const openWorkspaceGuide = page => side(page, '指南').click()
const campus = page => page.locator('.university-profile')
const scholarships = page => button(campus(page), '费用与资助').click()
const programmesTab = page => campus(page).getByRole('button', {name: /^(项目|Programmes)$/}).click()
const row = (page, item) => page.locator('.opportunity-row, [data-programme-row]').filter({has: heading(page, item.name)})
const recordTitle = ({application: {draft: {target}}}) => `${target.institution} · ${target.programme}`

test('University scholarships can be searched and opened with their source', options, async () => {
  const url = 'https://navigation-fixture.example.invalid/funding'
  const awards = Array.from({length: 28}, (_, i) => ({
    title: 'Engineering Scholarship ' + (i + 1), url: url + '/' + (i + 1), source_url: url,
  }))
  Object.assign(awards[27], {applicant_scope: 'uk_home_fee_status', closes_on: '2026-11-23', not_expected_for_new_entrants_in: '2027/28'})
  const directory = {awards, checked_on: '2026-11-24', sources: [{url, note: 'Faculty scholarships.', coverage: 'partial'}]}
  await withWorkspace(workspaceFixture({scholarshipDirectories: {[institution.university_id]: directory}}), async page => {
    await side(page, '探索').click()
    const university = card(page, institution)
    const listing = page.getByRole('article').filter({has: university})
    await listing.waitFor()
    assert.equal(await listing.getByText('28 条奖学金目录记录').count(), 0)
    await university.click()
    await scholarships(page)
    const section = page.getByRole('region', {name: '奖学金目录', exact: true})
    await section.getByRole('link', {name: awards[0].title, exact: true}).waitFor()
    await section.getByRole('button', {name: '显示更多奖学金'}).click()
    await section.getByRole('link', {name: awards[27].title, exact: true}).waitFor()
    await section.getByRole('searchbox').fill('28')
    assert.equal(await section.getByRole('link', {name: awards[27].title}).getAttribute('href'), awards[27].url)
    assert.equal(await section.getByRole('link', {name: '查看收录来源'}).count(), 0)
    await section.getByText('校方预计 2027/28 学年不向新生提供此奖项。').waitFor()
    await button(page, '显示语言').click()
    await page.getByRole('menuitemradio', {name: 'English', exact: true}).click()
    const english = page.getByRole('region', {name: 'Scholarship directory', exact: true})
    await english.getByText('UK home fee status required').waitFor()
    await english.getByText('Recorded deadline: 2026-11-23').waitFor()
    await english.getByText('The university does not expect to offer this award to new entrants in 2027/28.').waitFor()
    assert.equal(await english.getByRole('searchbox', {name: 'Search this university’s scholarships'}).inputValue(), '28')
    assert.equal(await english.getByRole('link', {name: awards[27].title}).getAttribute('href'), awards[27].url)
    await programmesTab(page)
    await page.getByRole('region', {name: 'Programmes', exact: true}).waitFor()
  })
})

test('Programmes are browsable by faculty, degree and language with scoped official sources', options, async () => {
  const sourceUrl = 'https://navigation-fixture.example.invalid/international-courses'
  const source = {key: 'test-international', label: 'International course search', url: sourceUrl,
    checked_on: '2026-11-19', audience: 'international', coverage: 'partial', scope: 'Partial sample of international master’s programmes.'}
  const french = {name: 'Histoire de l’art', level: 'master', unit: 'Faculty of Arts',
    languages: ['French'], url: `${sourceUrl}/art-history`, source_key: source.key}
  const marine = {name: 'Études marines', level: 'master', additional_levels: ['phd'], campus: 'Coastal Campus', unit: 'Institute for Marine Studies',
    languages: ['French', 'Spanish'], url: null, source_key: source.key}
  const literalUnit = `${french.unit} / School of Mathematics`
  const others = Array.from({length: 24}, (_, index) => ({...french, name: `History ${index + 1}`, languages: ['English'],
    unit: index === 0 ? `${french.unit} / ${marine.unit}` : index === 1 ? literalUnit : french.unit}))
  const unitSource = {key: 'structure', label: 'Academic structure', checked_on: '2026-11-19', coverage: 'complete',
    url: 'https://navigation-fixture.example.invalid/structure', scope: 'All units in the synthetic official registry.'}
  const academic_units = {sources: [unitSource], units: [
    {name: 'Arts College', kind: 'college', url: null, source_key: unitSource.key},
    {name: french.unit, kind: 'faculty', url: `${unitSource.url}/arts`, source_key: unitSource.key, parent: 'Arts College'},
    {name: marine.unit, kind: 'institute', url: `${unitSource.url}/marine`, source_key: unitSource.key},
    {name: 'School of Mathematics', kind: 'school', url: null, source_key: unitSource.key, parent: french.unit},
    {name: literalUnit, kind: 'school', url: null, source_key: unitSource.key},
  ]}
  const fixture = workspaceFixture({programmeDirectories: {[institution.university_id]: {sources: [source], programmes: [french, marine, ...others], academic_units}}})
  await withWorkspace(fixture, async page => {
    await side(page, '探索').click()
    const path = `/catalogue/universities/${institution.university_id}/programme-directory`
    const universityCard = page.getByRole('article').filter({has: card(page, institution)})
    await universityCard.waitFor()
    assert.equal(await universityCard.getByText('26 条项目目录记录', {exact: true}).count(), 0)
    assert.equal(await universityCard.getByText('30 个项目匹配', {exact: true}).count(), 0)
    assert.equal(fixture.requests.filter(request => request.path.endsWith('/programme-directory')).length, 0)
    fixture.failing.add(path)
    await card(page, institution).click()
    await programmesTab(page)
    const directory = page.getByRole('region', {name: '专业与学位目录'})
    await directory.getByRole('alert').waitFor()
    fixture.failing.delete(path)
    await button(directory, '重试').click()

    await directory.getByRole('status').getByText('显示 24 个，共 30 个匹配项目').waitFor()
    await button(directory, '显示更多项目').click()
    await directory.getByRole('status').getByText('显示 30 个，共 30 个匹配项目').waitFor()
    await directory.locator('[data-programme-row]').getByText(marine.unit, {exact: true}).waitFor()
    assert.equal(await directory.getByText('官方来源与收录范围（1）', {exact: true}).count(), 0)
    await directory.getByText('仅显示部分项目。', {exact: true}).waitFor()

    await directory.getByText('院系、学院与研究机构（5）', {exact: true}).press('Enter')
    const school = directory.getByRole('link', {name: 'School of Mathematics · 查看来源', exact: true})
    assert.equal(await school.getAttribute('href'), unitSource.url)
    assert.equal(await directory.getByRole('button', {name: /浏览 School of Mathematics/}).count(), 0)
    await directory.getByRole('button', {name: '浏览 Institute for Marine Studies 的 2 个项目'}).press('Enter')
    await directory.getByRole('status').getByText('显示 2 个，共 2 个匹配项目').waitFor()
    assert.equal(await directory.getByRole('searchbox', {name: '搜索项目'}).evaluate(el => el === document.activeElement), true)
    await directory.getByText('学术机构来源与收录范围', {exact: true}).press('Enter')
    await directory.getByText(unitSource.scope, {exact: true}).waitFor()
    await directory.getByRole('button', {name: '浏览 Arts College 的 24 个项目'}).click()
    await directory.getByRole('status').getByText('显示 24 个，共 24 个匹配项目').waitFor()
    assert.equal(await directory.getByRole('link', {name: 'History 1', exact: true}).count(), 1)
    assert.equal(await directory.getByRole('link', {name: 'History 2', exact: true}).count(), 0)

    await directory.locator('summary').filter({hasText:'项目筛选'}).press('Enter')
    await directory.getByLabel('院系', {exact: true}).selectOption(marine.unit)
    await directory.getByLabel('学位', {exact: true}).selectOption('master')
    await directory.getByLabel('授课语言', {exact: true}).selectOption('Spanish')
    await directory.getByRole('searchbox', {name: '搜索项目'}).fill('etudes marines')
    const link = directory.getByRole('link', {name: 'Études marines · 查看来源', exact: true})
    assert.equal(await link.getAttribute('href'), sourceUrl)
    await directory.getByLabel('学位', {exact: true}).selectOption('phd')
    await link.waitFor()
    await directory.getByText('校区 · Coastal Campus', {exact: true}).waitFor()
    assert.equal(await directory.getByRole('link', {name: french.name, exact: true}).count(), 0)
    await directory.getByRole('searchbox', {name: '搜索项目'}).fill('No match')
    await directory.getByRole('status').getByText('没有符合当前筛选的项目。').waitFor()
    await button(directory, '重置项目筛选').click()
    assert.equal(await directory.getByRole('link', {name: french.name, exact: true}).getAttribute('href'), french.url)
    await directory.getByRole('searchbox', {name: '搜索项目'}).fill(degree.name)
    await button(row(page, degree), degree.name).waitFor()

    await page.setViewportSize({width: 390, height: 850})
    assert.equal(await directory.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true)
  })
})

test('Save the exact degree and its discount independently and retain both across Explore filters', options, async () => {
  const fixture = workspaceFixture()
  await withWorkspace(fixture, async page => {
    await side(page, '打开收藏').click()
    await emptySaved(page).waitFor()
    await button(page, '去探索大学').click()
    await button(page.getByRole('navigation', {name: '探索分区'}), '大学').waitFor()
    await card(page, institution).click()
    await programmesTab(page)
    await page.locator('.university-profile').getByRole('heading', {name: institution.name_zh, exact: true}).waitFor()

    await button(row(page, degree), degree.name).click()
    const details = page.locator('.opportunity-detail')
    await heading(details, degree.name).waitFor()
    await details.getByText(degree.target.campus, {exact: false}).first().waitFor()
    await details.getByText('2027 年 9 月', {exact: false}).first().waitFor()
    await details.getByText(checkedAt.slice(0, 10), {exact: false}).first().waitFor()
    await details.locator(`a[href="${degree.target.candidate_url}"]`).first().waitFor()
    await button(details, '收藏这个条目').click()
    await button(details, '取消收藏').waitFor()
    await button(page, '开始准备这个项目').click()
    const form = page.locator('.preparation-panel')
    await form.getByRole('textbox', {name: '官方项目链接', exact: true}).waitFor()
    await page.waitForFunction(url => document.querySelector('.preparation-panel input[type="url"]')?.value === url, degree.target.candidate_url)
    assert.equal(await form.getByRole('textbox', {name: '官方项目链接', exact: true}).inputValue(), degree.target.candidate_url)
    assert.equal(await form.getByRole('textbox', {name: '入学时间', exact: true}).inputValue(), degree.target.intake)

    await button(page, '返回大学').click()
    await scholarships(page)
    await button(row(page, award), award.name).click()
    await heading(details, award.name).waitFor()
    const conditions = details.getByRole('listitem').filter({hasNotText: /20\s*%/})
    await button(conditions, '查看来源原文').click()
    await conditions.getByText(award.scholarship.conditions[0], {exact: true}).waitFor()
    await details.getByText(/20\s*%/).first().waitFor()
    assert.equal(await button(page, '开始准备这个项目').count(), 0)
    await button(details, '收藏这个条目').click()
    await button(details, '取消收藏').waitFor()

    await button(page, '关闭奖学金详情').click()
    await programmesTab(page)
    await button(row(page, degree), degree.name).click()
    await button(details, '取消收藏').click()
    await button(details, '收藏这个条目').waitFor()
    await button(page, '返回大学').click()
    assert.deepEqual([...fixture.saved.keys()], [award.opportunity_id])
    await button(page, '返回大学列表').click()

    const restrictive = '无关的探索关键词'
    await search(page).fill(restrictive)
    await page.getByText('还没有符合这些筛选条件的大学。', {exact: true}).waitFor()
    assert.equal(await main(page, '探索').getByRole('article').count(), 0)
    await side(page, '打开收藏').click()
    await heading(savedList(page), '收藏').waitFor()
    await savedRow(page, award).waitFor()
    assert.equal(await savedRow(page, degree).count(), 0)
    await checkSavedFilters(page, award)
    await side(page, '探索').click()
    assert.equal(await search(page).inputValue(), restrictive)
    await button(page, '显示全部大学').click()
    assert.equal(await search(page).inputValue(), '')
    await card(page, institution).click()
    await programmesTab(page)
    await button(row(page, degree), degree.name).click()
    await button(details, '收藏这个条目').click()
    await button(details, '取消收藏').waitFor()
    await side(page, '打开收藏').click()
    await savedRow(page, award).waitFor()
    await savedRow(page, degree).waitFor()
    assert.deepEqual(fixture.requests.filter(({method}) => method !== 'GET').map(({method, path}) => [method, path]), [
      ['PUT', `/saved/${degree.opportunity_id}`], ['PUT', `/saved/${award.opportunity_id}`],
      ['DELETE', `/saved/${degree.opportunity_id}`], ['PUT', `/saved/${degree.opportunity_id}`],
    ])
  })
})

test('Saved distinguishes failed reads from an empty shortlist and reads bookmarks even when catalogue fails', options, async () => {
  const fixture = workspaceFixture({bookmarks: [award]})
  fixture.failing.add('/saved')
  fixture.failing.add('/catalogue')
  await withWorkspace(fixture, async page => {
    await side(page, '打开收藏').click()
    const alert = main(page, '收藏').getByRole('alert').filter({hasText: '暂时无法读取收藏'})
    await alert.waitFor()
    assert.equal(await emptySaved(page).count(), 0)
    assert.equal(await button(page, '查看全部收藏').count(), 0)
    assert.equal(await button(page, '清除搜索').count(), 0)
    fixture.failing.delete('/saved')
    await button(alert, '重试').click()
    await savedRow(page, award).waitFor()
    await alert.waitFor({state: 'hidden'})
    assert.ok(fixture.requests.filter(({method, path}) => method === 'GET' && path === '/saved').length >= 2)
  })
})

test('Chinese university-name search preserves filters and scroll when returning from detail', options, async () => {
  await withWorkspace(workspaceFixture(), async page => {
    await side(page, '探索').click()
    await page.setViewportSize({width: 1366, height: 768})
    const filters = page.getByRole('complementary', {name: '筛选'})
    await filters.locator('summary').filter({hasText:'国家或地区'}).click()
    const country = filters.getByRole('checkbox', {name: '英国', exact: true})
    await country.check()
    await page.getByText(`找到 ${otherUniversities.length + 1} 所大学`, {exact: true}).waitFor()
    await button(filters, '关闭筛选').click()
    await search(page).fill(institution.name_zh)
    const universities = main(page, '探索').getByRole('article')
    await page.getByText('找到 1 所大学', {exact: true}).waitFor()
    await card(page, institution).waitFor()
    assert.equal(await universities.count(), 1)

    const sharedQuery = '海汐'
    await search(page).fill(sharedQuery)
    await page.getByText(`找到 ${otherUniversities.length + 1} 所大学`, {exact: true}).waitFor()
    assert.equal(await universities.count(), otherUniversities.length + 1)
    const last = otherUniversities.at(-1)
    const lastCard = card(page, last)
    await lastCard.scrollIntoViewIfNeeded()
    const before = await page.evaluate(() => window.scrollY)
    assert.ok(before > 0, `Expected the last card to require scrolling, got ${before}px`)
    await lastCard.click()
    await page.locator('.university-profile').getByRole('heading', {name: last.name_zh, exact: true}).waitFor()
    await button(page, '返回大学列表').click()
    await lastCard.waitFor()
    assert.equal(await lastCard.evaluate(el => el === document.activeElement), true)
    await button(page, '移除筛选 英国').waitFor()
    assert.equal(await search(page).inputValue(), sharedQuery)
    await page.waitForFunction(offset => Math.abs(window.scrollY - offset) < 25, before)
  })
})

test('Compare two to four saved options with currencies, fee periods and unknowns visible', options, async () => {
  await withWorkspace(workspaceFixture({bookmarks: [degree, second, third, fourth, award]}), async page => {
    await side(page, '打开收藏').click()
    const comparison = page.getByRole('region', {name: '并排对比', exact: true})
    const table = comparison.getByRole('table')
    const compare = item => button(savedRow(page, item), `加入对比：${item.name}`)
    await compare(degree).click()
    await comparison.getByText('1 项已选中，最多 4 项', {exact: true}).waitFor()
    await comparison.getByText('再选择一项进行对比。', {exact: true}).waitFor()
    assert.equal(await button(page, '查看对比').count(), 0)
    assert.equal(await table.getByRole('columnheader').count(), 2)
    await compare(second).click()
    await button(page, '查看对比').click()
    assert.equal(await comparison.evaluate(el => el === document.activeElement), true)
    await table.waitFor()
    await table.getByRole('columnheader').filter({hasText: degree.name}).waitFor()
    await table.getByRole('columnheader').filter({hasText: second.name}).waitFor()
    await table.getByText(/GBP.*12,?345.*(?:每学年|academic_year)/).waitFor()
    await table.getByText(/EUR.*(?:(?:金额)?[未待]核实|未知).*(?:每学期|semester)/).waitFor()
    assert.equal(await table.getByRole('columnheader').count(), 3)

    await compare(third).click()
    await compare(award).click()
    await table.getByRole('columnheader').filter({hasText: award.name}).waitFor()
    assert.equal(await table.getByRole('columnheader').count(), 5)
    assert.equal(await compare(fourth).isEnabled(), false)
    await button(savedRow(page, third), `移出对比：${third.name}`).click()
    await compare(fourth).click()
    await table.getByRole('columnheader').filter({hasText: fourth.name}).waitFor()
    assert.equal(await table.getByRole('columnheader').count(), 5)
  })
})

test('Guide offers one example and one working action at each stage for a new student', options, async () => {
  await withWorkspace(workspaceFixture(), async page => {
    const guide = main(page, '指南')
    const chapters = [
      ['申请前的准备', '让材料可以重复使用', '打开个人资料', button(main(page, '我的资料'), '编辑个人资料')],
      ['选择项目', '逐条阅读具体要求', '探索大学', search(main(page, '探索'))],
      ['撰写申请文书', '用经历支撑你的观点', '打开写作工作区', main(page, '写作').getByRole('region', {name: '文稿编辑'})],
      ['奖学金与预算', '单独记录奖学金日期', '探索奖学金', main(page, '探索').getByRole('searchbox', {name: '搜索奖学金'})],
      ['递交申请后', '及时更新申请记录', '打开申请计划', main(page, '申请').getByText('还没有申请。', {exact: true})],
    ]
    await openWorkspaceGuide(page)
    await heading(guide, '留学申请指南').waitFor()
    assert.equal(await guide.getByRole('button', {name: /^0\d /}).count(), chapters.length)
    for (const [index, [chapter, example, action, destination]] of chapters.entries()) {
      if (index) {
        await openWorkspaceGuide(page)
        await button(guide, '全部章节').click()
      }
      await guide.getByRole('button', {name: new RegExp(`^0${index + 1} ${chapter} `)}).click()
      const article = guide.getByRole('article')
      await heading(article, example).waitFor()
      assert.equal(await article.count(), 1)
      assert.equal(await article.getByRole('heading', {level: 2}).count(), 4)
      assert.equal(await article.getByRole('button').count(), 1)
      await button(article, action).click()
      await destination.waitFor()
      if (index === 0) {
        await destination.click()
        await main(page, '我的资料').getByRole('combobox', {name: '意向国家或地区', exact: true}).waitFor()
        await button(main(page, '我的资料'), '取消').click()
        await button(page.getByRole('region', {name: '文档', exact: true}), '添加文档').click()
        await heading(main(page, '文档'), '文档库为空').waitFor()
        await button(main(page, '文档'), '上传文档').waitFor()
      }
    }
  })
})

test('Home programme selection and Guide reach the intended application plan', options, async () => {
  const fixture = workspaceFixture({applications: [firstApplication, secondApplication]})
  const currentId = secondApplication.application.application_id
  await withWorkspace(fixture, async page => {
    const home = main(page, '首页')
    const journey = home.getByRole('region', {name: '申请路线'})
    const programme = journey.getByRole('combobox', {name: '当前申请'})
    const selected = home.getByRole('listitem').filter({hasText: secondApplication.application.draft.target.programme})
    const roadmap = button(selected, '查看路线图')
    await roadmap.waitFor()
    assert.equal(await programme.inputValue(), currentId)
    assert.equal(await roadmap.getAttribute('aria-pressed'), 'true')
    await programme.selectOption(firstApplication.application.application_id)
    assert.equal(await roadmap.getAttribute('aria-pressed'), 'false')
    await roadmap.click()
    assert.equal(await programme.inputValue(), currentId)
    await selected.getByRole('button', {name: new RegExp(secondApplication.application.draft.target.programme)}).click()
    await heading(page, recordTitle(secondApplication)).waitFor()
    await button(page, '查看全部申请计划').click()

    const tabs = applicationTabs(page)
    const currentPlan = page.locator('.plan-row').filter({hasText: secondApplication.application.draft.target.programme})
    async function requireCurrentPlan() {
      await heading(page, '申请计划').waitFor()
      assert.equal(await button(tabs, '申请计划').getAttribute('aria-current'), 'page')
      assert.equal(await selectedApplication(page), currentId)
      await currentPlan.getByText('当前申请', {exact: true}).waitFor()
    }

    await requireCurrentPlan()

    await openWorkspaceGuide(page)
    const guide = main(page, '指南')
    await guide.getByRole('button', {name: /^05 递交申请后/}).click()
    const guidePanel = guide.getByRole('article')
    await heading(guidePanel, '及时更新申请记录').waitFor()
    assert.equal(await selectedApplication(page), currentId)
    const planResponse = status => page.waitForResponse(response =>
      response.url() === `${origin}/api/plan` && response.request().method() === 'GET' && response.status() === status)
    fixture.failing.add('/plan')
    const failedRead = planResponse(503)
    await button(guidePanel, '打开申请计划').click()
    await failedRead
    const failed = main(page, '申请').getByRole('alert').filter({hasText: '暂时无法读取最新计划。'})
    await failed.waitFor()
    assert.equal(await selectedApplication(page), currentId)
    assert.equal(await button(tabs, '申请计划').getAttribute('aria-current'), 'page')
    assert.equal(await page.locator('.plan-row').count(), 0)
    fixture.failing.delete('/plan')
    const retriedRead = planResponse(200)
    await button(failed, '重新读取计划').click()
    await retriedRead
    await requireCurrentPlan()
    const planRow = page.locator('.plan-row').filter({hasText: firstApplication.application.draft.target.programme})
    await planRow.waitFor()
    await planRow.getByText('日期待核对', {exact: true}).waitFor()
    await failed.waitFor({state: 'hidden'})
    await planRow.getByRole('button', {name: /^查看申请要求与材料：/}).click()
    await heading(page, recordTitle(firstApplication)).waitFor()
    assert.equal(await selectedApplication(page), firstApplication.application.application_id)
    assert.equal(await button(tabs, '申请记录').getAttribute('aria-current'), 'page')
  }, {'jingdong-application-id': currentId})
})

test('Research fixture projects the inactive preview and binds its save to the current chat context', async () => {
  const fixture = workspaceFixture({activeJob: blockedJob})
  const chatPath = `/chats/${chatId}`
  const jobPath = `${chatPath}/research-jobs/${previewJob.job_id}`
  const api = (path, payload) => fixture.handle({
    request: () => ({
      url: () => `http://127.0.0.1/api${path}`,
      method: () => payload ? 'POST' : 'GET',
      postDataJSON: () => payload ?? null,
    }),
    fulfill: ({json}) => {
      assert.equal(json.ok, true)
      return json.data
    },
  })

  const before = await api(chatPath)
  assert.equal(before.active_workflow_id, blockedJob.workflow_id)
  assert.equal(before.workflow_summary.workflow_id, blockedJob.workflow_id)
  const secondary = before.workflows.find(workflow => workflow.workflow_id === previewJob.workflow_id)
  assert.equal(secondary.active, false)
  assert.equal(secondary.phase, previewJob.workflow_phase)
  assert.equal(secondary.workflow_revision, previewJob.current_workflow_revision)
  assert.deepEqual(secondary.progress.allowed_actions, ['show', 'activate'])
  assert.deepEqual((await api(jobPath)).allowed_actions, ['show', 'save'])
  const {jobs} = await api(`${chatPath}/research-jobs`)
  assert.ok(jobs.every(job => !('preview' in job)))
  assert.match(before.context_revision, /^[a-f0-9]{64}$/)

  const payload = {action_id: previewJob.job_id, expected_context: before.context_revision,
    expected_attempt: previewJob.attempts, workflow_revision: previewJob.workflow_revision, result_ref: previewJob.result_ref}
  await assert.rejects(api(`${jobPath}/save`, {...payload, expected_context: '0'.repeat(64)}), {code: 'ERR_ASSERTION'})
  assert.deepEqual(await api('/applications'), [])
  const saved = await api(`${jobPath}/save`, payload)
  const after = await api(chatPath)
  assert.equal(after.active_workflow_id, previewJob.workflow_id)
  assert.equal(after.workflow_binding_revision, before.workflow_binding_revision + 1)
  assert.equal(after.selected_application_id, saved.application_id)
  assert.equal((await api('/chats'))[0].selected_application_id, saved.application_id)
  assert.equal(after.workflow_summary.workflow_revision, saved.current_workflow_revision)
  assert.equal(saved.workflow_revision, previewJob.workflow_revision)
  assert.notEqual(after.context_revision, before.context_revision)
  assert.deepEqual(saved.allowed_actions, ['show'])
})

test('Blocked and preview research stay outside Plan until the student explicitly saves a preview', options, async () => {
  const fixture = workspaceFixture({activeJob: blockedJob})
  await withWorkspace(fixture, async page => {
    await side(page, '探索').click()
    const retained = page.locator('details').filter({has: page.locator('summary').filter({hasText: /^保留的项目研究/})}).first()
    assert.equal(await retained.getAttribute('open'), null)
    await retained.locator(':scope > summary').click()
    const blocked = page.locator(`[data-job-id="${blockedJob.job_id}"]`)
    await blocked.getByText('研究受阻', {exact: true}).waitFor()
    await blocked.getByText(blockedJob.failure.message, {exact: true}).waitFor()
    assert.equal(await button(blocked, '确认保存申请').count(), 0)
    assert.equal(await button(blocked, '查看已保存的申请').count(), 0)

    const research = page.getByRole('combobox', {name: '当前对话的研究', exact: true})
    await research.selectOption(previewJob.job_id)
    const preview = page.locator(`[data-job-id="${previewJob.job_id}"]`)
    await preview.getByText('研究预览 · 待确认保存', {exact: true}).waitFor()
    await heading(preview, recordTitle(previewApplication)).waitFor()
    assert.equal(await button(preview, '查看已保存的申请').count(), 0)

    await side(page, '查看我的申请').click()
    const tabs = applicationTabs(page)
    await button(tabs, '申请计划').click()
    await heading(page, '申请计划').waitFor()
    await main(page, '申请').getByText('还没有申请。', {exact: true}).waitFor()
    assert.equal(await page.locator('.plan-row').count(), 0)
    assert.equal(await selectedApplication(page), null)

    await side(page, '探索').click()
    await retained.locator(':scope > summary').click()
    const confirmSave = button(preview, '确认保存申请')
    await confirmSave.and(preview.locator('button:enabled')).waitFor()
    assert.equal(fixture.requests.some(({method}) => method !== 'GET'), false, 'Selecting a secondary preview must not activate or save it')
    await confirmSave.click()
    await preview.getByText('已保存申请', {exact: true}).waitFor()
    await button(preview, '查看已保存的申请').click()
    await heading(page, recordTitle(previewApplication)).waitFor()
    assert.equal(await selectedApplication(page), previewApplication.application.application_id)
    await button(tabs, '申请计划').click()
    await page.locator('.plan-row').filter({hasText: previewApplication.application.draft.target.programme}).waitFor()
    assert.equal(await page.locator('.plan-row').count(), 1)

    await side(page, '探索').click()
    await retained.locator(':scope > summary').click()
    await research.selectOption(retainedPreviewJob.job_id)
    const historical = page.locator(`[data-job-id="${retainedPreviewJob.job_id}"]`)
    await historical.getByText('历史研究预览', {exact: true}).waitFor()
    assert.equal(await button(historical, '确认保存申请').count(), 0)
    assert.equal(await button(historical, '查看已保存的申请').count(), 0)
    assert.deepEqual(fixture.requests.filter(({method}) => method !== 'GET').map(({method, path}) => [method, path]), [
      ['POST', `/chats/${chatId}/research-jobs/${previewJob.job_id}/save`],
    ])
  }, {'jingdong-chat-id': chatId})
})

test('Saved cancellation explicitly protects saved notes, unsaved text and watched dates', options, async () => {
  const fixture = workspaceFixture({bookmarks: [degree], watched: [degree.opportunity_id]})
  fixture.saved.get(degree.opportunity_id).note = 'Keep my funding questions'
  await withWorkspace(fixture, async page => {
    await side(page, '打开收藏').click()
    const item = savedRow(page, degree)
    await button(item, 'Keep my funding questions').waitFor()
    await checkSavedWatch(page, degree)
    await button(item, 'Keep my funding questions').click()
    const editor = item.getByRole('textbox', {name: `备注：${degree.name}`, exact: true})
    const draft = 'My unsaved scholarship questions'
    await editor.fill(draft)
    await remove(page, degree).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByText('Keep my funding questions', {exact: true}).waitFor()
    await dialog.getByText(draft, {exact: true}).waitFor()
    await dialog.getByText(/关闭它的日期提醒/).waitFor()
    assert.equal(fixture.requests.some(request => request.method === 'DELETE'), false)
    await button(dialog, '保留收藏').click()
    assert.equal(await editor.inputValue(), draft)
    assert.equal(fixture.saved.size, 1)
    await remove(page, degree).click()
    await button(dialog, '确认取消收藏').click()
    await emptySaved(page).waitFor()
    assert.equal(fixture.saved.size, 0)
    assert.equal(fixture.requests.filter(request => request.method === 'DELETE').length, 1)
    await button(page, '撤销取消收藏').click()
    await savedRow(page, degree).waitFor()
    await checkSavedWatch(page, degree)
    assert.equal(fixture.saved.get(degree.opportunity_id).note, 'Keep my funding questions')
    assert.equal(await savedRow(page, degree).getByRole('textbox', {name: `备注：${degree.name}`, exact: true}).inputValue(), draft)
    await button(savedRow(page, degree), '保存备注').click()
    await savedRow(page, degree).getByText('备注已保存', {exact: true}).waitFor()
    assert.equal(fixture.saved.get(degree.opportunity_id).note, draft)
  })
})

test('An updated Saved revision cannot be removed through an older confirmation', options, async () => {
  const fixture = workspaceFixture({bookmarks: [degree]})
  await withWorkspace(fixture, async page => {
    await side(page, '打开收藏').click()
    await button(savedRow(page, degree), '+ 备注').click()
    await savedRow(page, degree).getByRole('textbox', {name: `备注：${degree.name}`, exact: true}).fill('Preserved draft')
    await remove(page, degree).click()
    const updated = fixture.saved.get(degree.opportunity_id)
    updated.note = 'Changed in another tab'
    updated.revision = 2
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('alert').filter({hasText: /收藏已在其他页面更新/}).waitFor()
    assert.equal(await button(dialog, '确认取消收藏').isEnabled(), false)
    assert.equal(fixture.requests.some(request => request.method === 'DELETE'), false)
    await button(dialog, '保留收藏').click()
    await remove(page, degree).click()
    await dialog.getByText(updated.note, {exact: true}).waitFor()
    await button(dialog, '确认取消收藏').click()
    await emptySaved(page).waitFor()
  })
})

test('Saved cards expose sourced dates, tuition, watch controls and deadline ordering', options, async () => {
  const early = structuredClone(degree)
  const late = structuredClone(second)
  for (const [item, date] of [[early, '2027-01-03'], [late, '2027-06-01']]) {
    item.catalogue.applicable_scope = 'Named intake only'
    item.catalogue.deadlines = [{label: 'Stage2 application receipt', date, time: null, timezone: null,
      event: 'application', evidence_state: 'supported',
      source_text: 'Synthetic calendar date', applicable_scope: 'Named intake only', evidence_ids: [item.evidence[0].evidence_id]}]
  }
  const fixture = workspaceFixture({bookmarks: [late, fourth, early]})
  await withWorkspace(fixture, async page => {
    await page.clock.setFixedTime(new Date('2026-12-20T00:00:00Z'))
    await side(page, '打开收藏').click()
    await savedRow(page, early).getByText('GBP 12345 · 每学年', {exact: false}).waitFor()
    await savedRow(page, early).getByText('入学申请截止 · 2027-01-03 · 时区待核实').waitFor()
    await savedRow(page, late).getByText('入学申请截止 · 2027-06-01 · 时区待核实').waitFor()
    await savedRow(page, fourth).getByText('日期待核实', {exact: true}).waitFor()
    await checkSavedWatch(page, early, {enable: true})
    const watches = fixture.requests.filter(request => request.method === 'PATCH')
    assert.deepEqual(watches.map(request => [request.path, request.payload.watch]), [
      [`/deadline-notifications/watch/${early.opportunity_id}`, true],
    ])
    const ordered = savedList(page).locator('[data-saved-id] [id^="title-"]')
    assert.deepEqual(await ordered.allTextContents(), [early.name, late.name, fourth.name])
  })
})

test('ordinary removal has one-click Undo and never replaces a newer resave', options, async () => {
  const fixture = workspaceFixture({bookmarks: [degree], watched: [degree.opportunity_id]})
  fixture.saved.get(degree.opportunity_id).note = 'Saved note to restore'
  await withWorkspace(fixture, async page => {
    await side(page, '打开收藏').click()
    const onlyCard = savedRow(page, degree)
    for (const width of [1440, 390]) {
      await page.setViewportSize({width, height: 1000})
      await onlyCard.waitFor()
      const card = await onlyCard.boundingBox()
      const list = await onlyCard.locator('..').boundingBox()
      assert(Math.abs(card.width - list.width) < 2, 'A single saved card spans the available list width')
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    }
    await page.setViewportSize({width: 1440, height: 1000})
    await remove(page, degree).click()
    await emptySaved(page).waitFor()
    assert.equal(await page.getByRole('dialog').count(), 0)
    await button(page, '撤销取消收藏').click()
    await savedRow(page, degree).getByText('Saved note to restore', {exact: true}).waitFor()
    await checkSavedWatch(page, degree)
    await remove(page, degree).click()
    await emptySaved(page).waitFor()
    fixture.saved.set(degree.opportunity_id, {opportunity_id: degree.opportunity_id, snapshot: degree, current: degree,
      note: 'A newer tab saved this', revision: 99, status: 'saved', stale: false})
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await savedRow(page, degree).getByText('A newer tab saved this', {exact: true}).waitFor()
    assert.equal(await button(page, '撤销取消收藏').isEnabled(), false)
    assert.equal(fixture.saved.get(degree.opportunity_id).revision, 99)
  })
})

test('several removed bookmarks each keep a working Undo receipt', options, async () => {
  const fixture = workspaceFixture({bookmarks: [degree, second]})
  fixture.saved.get(degree.opportunity_id).note = 'First note'
  fixture.saved.get(second.opportunity_id).note = 'Second note'
  await withWorkspace(fixture, async page => {
    await side(page, '打开收藏').click()
    await remove(page, degree).click()
    await savedRow(page, degree).waitFor({state: 'hidden'})
    await remove(page, second).click()
    await emptySaved(page).waitFor()
    const undo = item => button(page.getByRole('status').filter({hasText: `已取消收藏 ${item.name}。`}), '撤销取消收藏')
    await undo(degree).click()
    await savedRow(page, degree).getByText('First note', {exact: true}).waitFor()
    await undo(second).click()
    await savedRow(page, second).getByText('Second note', {exact: true}).waitFor()
    assert.equal(fixture.saved.size, 2)
  })
})

test('Undo survives reload using only its handle and public label in browser storage', options, async () => {
  const fixture = workspaceFixture({bookmarks: [degree], watched: [degree.opportunity_id]})
  const note = 'Synthetic saved note stays on the backend'
  fixture.saved.get(degree.opportunity_id).note = note
  await withWorkspace(fixture, async page => {
    await side(page, '打开收藏').click()
    await remove(page, degree).click()
    await emptySaved(page).waitFor()
    const stored = await page.evaluate(() => JSON.parse(sessionStorage.getItem('lumio-bookmark-undo')))
    assert.equal(stored.length, 1)
    assert.deepEqual(Object.keys(stored[0]).sort(), ['label', 'opportunity_id', 'undo_expires_at', 'undo_id'])
    assert.equal(JSON.stringify(stored).includes(note), false)
    await page.reload()
    await side(page, '打开收藏').click()
    await button(page, '撤销取消收藏').click()
    await savedRow(page, degree).getByText(note, {exact: true}).waitFor()
    await checkSavedWatch(page, degree)
    assert.equal(fixture.saved.get(degree.opportunity_id).note, note)
  })
})

test('Undo rejects malformed or expired stored handles and tolerates blocked storage', options, async () => {
  const invalid = [null, {}, {opportunity_id: degree.opportunity_id, label: degree.name,
    undo_id: degree.opportunity_id, undo_expires_at: '2000-01-01T00:00:00Z'},
    {opportunity_id: 'invalid', label: degree.name, undo_id: degree.opportunity_id, undo_expires_at: '2099-01-01T00:00:00Z'}]
  await withWorkspace(workspaceFixture({bookmarks: [degree]}), async page => {
    await side(page, '打开收藏').click()
    await savedRow(page, degree).waitFor()
    assert.equal(await button(page, '撤销取消收藏').count(), 0)
    await page.evaluate(() => {
      Object.defineProperty(window, 'sessionStorage', {configurable: true, get() {throw new Error('Synthetic blocked storage')}})
    })
    await remove(page, degree).click()
    await emptySaved(page).waitFor()
    await button(page, '撤销取消收藏').click()
    await savedRow(page, degree).waitFor()
  }, {'lumio-bookmark-undo': JSON.stringify(invalid)})
})


test('Explore shares the destination, keeps each search and returns to the same award with Lumio open', options, async () => {
  const source = 'https://navigation-fixture.example.invalid/directory-award'
  const title = 'Tidal Graduate Scholarship'
  const directory = {checked_on: '2026-11-24', sources: [], awards: [{title, url: source, source_url: source}]}
  const fixture = workspaceFixture({activeJob: previewJob, scholarshipDirectories: {[institution.university_id]: directory}})
  await withWorkspace(fixture, async page => {
    await side(page, '探索').click()
    await button(page, '显示语言').click()
    await page.getByRole('menuitemradio', {name: 'English', exact: true}).click()
    await page.getByText('Offline sample workspace. Replies are not live advice.', {exact: true}).waitFor()
    await button(page, 'Minimize Wren').click()
    await button(page, 'Open Wren').click()
    const companion = page.locator('#agent-chat-panel')
    await companion.waitFor()
    const explore = main(page, 'Explore')
    assert.equal(await button(explore, 'Records out of sync. Show recovery options').count(), 0)
    const sections = explore.getByRole('navigation', {name: 'Explore sections'})
    const query = explore.getByRole('textbox', {name: 'Search universities, programmes or cities'})
    const panel = explore.getByRole('complementary', {name: 'Filters', exact: true})
    const country = name => panel.getByRole('checkbox', {name, exact: true})
    await query.fill('Tidal')
    await page.setViewportSize({width: 1366, height: 768})
    await panel.waitFor()
    const contentBox = await explore.boundingBox()
    const panelBox = await panel.boundingBox()
    assert.ok(panelBox.x >= contentBox.x && panelBox.x + panelBox.width <= contentBox.x + contentBox.width)
    await panel.getByRole('checkbox', {name: 'Master’s', exact: true}).check()
    await panel.locator('summary').filter({hasText:'Subject'}).click()
    await panel.getByRole('checkbox', {name: 'Engineering', exact: true}).check()
    assert.equal(await panel.getByRole('checkbox',{checked:true}).count(),2)
    await panel.locator('summary').filter({hasText:'Destination'}).click()
    const map = button(panel, 'Open map')
    await map.click()
    const destination = button(page.getByRole('dialog'), institution.country)
    await destination.focus()
    assert.equal(await destination.getAttribute('aria-pressed'), 'false')
    await destination.press('Escape')
    await map.and(page.locator(':focus')).waitFor()
    assert.equal(await country(institution.country).isChecked(), false)
    await map.click()
    await destination.press('Enter')
    await page.getByRole('dialog').waitFor({state: 'hidden'})
    assert.equal(await country(institution.country).isChecked(), true)
    await button(panel, 'Close filters').click()
    await explore.getByText('1 university found', {exact: true}).waitFor()
    assert.equal(await button(explore, 'Filters 3').getAttribute('aria-expanded'), 'false')
    await button(sections, 'Scholarships').click()
    const awardQuery = explore.getByRole('searchbox', {name: 'Search scholarships'})
    assert.equal(await awardQuery.inputValue(), '')
    await panel.waitFor()
    assert.equal(await panel.getAttribute('id'), 'award-filters')
    await awardQuery.fill('Tidal Graduate')
    await button(explore, 'Remove filter: United Kingdom').waitFor()
    await button(explore, 'Remove filter: Postgraduate').waitFor()
    const details = button(explore, title)
    await details.click()
    const sheet = page.getByRole('dialog', {name: 'Scholarship details'})
    await heading(sheet, title).waitFor()
    assert.equal(await sheet.getByRole('link', {name: 'Official scholarship source'}).getAttribute('href'), source)
    await button(sheet, 'Close scholarship details').press('Enter')
    await details.and(page.locator(':focus')).waitFor()
    assert.equal(await awardQuery.inputValue(), 'Tidal Graduate')
    await panel.locator('summary').filter({hasText:'Destination'}).click()
    assert.equal(await country(institution.country).isChecked(), true)
    await country(institution.country).uncheck()
    await country('Canada').check()
    await explore.getByText('No award matches these filters yet.', {exact: true}).waitFor()
    await button(sections, 'Universities').click()
    assert.equal(await query.inputValue(), 'Tidal')
    await button(explore, 'Remove filter Canada').waitFor()
    await button(explore, 'Remove filter Engineering').click()
    await panel.locator('summary').filter({hasText:'Destination'}).click()
    assert.equal(await country('Canada').isChecked(), true)
    assert.equal(await query.inputValue(), 'Tidal')
    await button(panel, 'Reset').click()
    assert.equal(await country('Canada').isChecked(), false)
    assert.equal(await query.inputValue(), '')
    assert.equal(await explore.getByRole('group', {name: 'Active filters'}).count(), 0)
    await button(panel, 'Close filters').click()
    await button(sections, 'Scholarships').click()
    assert.equal(await awardQuery.inputValue(), 'Tidal Graduate')
    assert.equal(await companion.isVisible(), true)
    assert.equal(await page.evaluate(() => sessionStorage.getItem('jingdong-chat-id')), chatId)
    await button(sections, 'Universities').click()
    await query.waitFor()
    await page.setViewportSize({width: 390, height: 844})
    await query.waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
  }, {'jingdong-chat-id': chatId})
})

test('Explore can retry a failed search and official-link preparation is available from Applications', options, async () => {
  const fixture = workspaceFixture()
  fixture.failing.add('/catalogue/explore')
  await withWorkspace(fixture, async page => {
    await side(page, '探索').click()
    const alert = page.getByRole('alert').filter({hasText: '无法读取大学搜索结果。'})
    await alert.waitFor()
    assert.equal(await page.getByText('还没有符合这些筛选条件的大学。').count(), 0)
    fixture.failing.delete('/catalogue/explore')
    await alert.getByRole('button').click()
    await card(page, institution).waitFor()
    assert.equal(await page.locator('.manual-research').count(), 0)
    await side(page, '查看我的申请').click()
    await page.locator('.manual-research > summary').click()
    const input = page.getByRole('textbox', {name: '官方项目链接'})
    const url = 'https://navigation-fixture.example.invalid/course'
    await input.fill(url)
    const toggle = page.locator('.manual-research > summary')
    await toggle.click()
    await toggle.click()
    assert.equal(await input.inputValue(), url)
    await button(page, '创建准备对话').waitFor()
  })
})
