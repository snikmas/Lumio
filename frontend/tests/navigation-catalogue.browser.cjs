const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {
  award, blockedJob, chatId, checkedAt, degree, firstApplication, fourth, institution,
  otherUniversities, previewApplication, previewJob, retainedPreviewJob, second, secondApplication, third, workspaceFixture,
} = require('./navigation-catalogue-fixture.cjs')

// Point to an isolated frontend. The browser intercepts all API traffic, so no backend is needed.
const origin = process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL
const options = {skip: !origin, timeout: 60_000}
const button = (scope, name) => scope.getByRole('button', {name, exact: true})
const heading = (scope, name) => scope.getByRole('heading', {name, exact: true})
const side = (page, name) => button(page.getByRole('navigation', {name: '主导航'}), name)
const main = (page, name) => page.getByRole('main', {name, exact: true})
const search = page => page.getByLabel('搜索大学、项目、学科或资助', {exact: true})
const row = (page, item) => page.locator('.opportunity-row').filter({has: heading(page, item.name)})
const card = (page, university) => page.locator('.university-card').filter({has: heading(page, university.name)}).locator('.university-card-open')
const recordTitle = ({application: {draft: {target}}}) => `${target.institution} · ${target.programme}`
const selectedApplication = page => page.evaluate(() => sessionStorage.getItem('jingdong-application-id'))

async function withWorkspace(fixture, run, storage = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({viewport: {width: 1280, height: 850}, reducedMotion: 'reduce', serviceWorkers: 'block'})
    const errors = []
    await context.addInitScript(values => {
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
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', error => errors.push(error.message))
    try {
      await page.goto(origin)
      await page.getByText('离线样例', {exact: true}).waitFor()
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

test('Save the exact degree and its discount independently and retain both across Explore filters', options, async () => {
  const fixture = workspaceFixture()
  await withWorkspace(fixture, async page => {
    await side(page, '收藏').click()
    await heading(page, '还没有收藏').waitFor()
    await button(page, '去探索大学').click()
    await heading(page, '大学与资助').waitFor()
    await card(page, institution).click()
    await page.locator('.university-profile').getByRole('heading', {name: institution.name, exact: true}).waitFor()

    await button(row(page, degree), '查看详情').click()
    const details = page.locator('.opportunity-detail')
    await heading(details, degree.name).waitFor()
    await details.getByText(degree.target.campus, {exact: false}).first().waitFor()
    await details.getByText(degree.target.intake, {exact: false}).first().waitFor()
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
    await button(row(page, award), '查看详情').click()
    await heading(details, award.name).waitFor()
    await details.getByText(award.scholarship.conditions[0], {exact: true}).first().waitFor()
    await details.getByText(/20\s*%/).first().waitFor()
    assert.equal(await button(page, '开始准备这个项目').count(), 0)
    await button(details, '收藏这个条目').click()
    await button(details, '取消收藏').waitFor()

    await button(page, '返回大学').click()
    await button(row(page, degree), '取消收藏').click()
    await button(row(page, degree), '收藏').waitFor()
    assert.deepEqual([...fixture.saved.keys()], [award.opportunity_id])
    await button(row(page, award), '取消收藏').waitFor()
    await button(page, '返回大学列表').click()

    const restrictive = '无关的探索关键词'
    await search(page).fill(restrictive)
    await page.waitForFunction(() => document.querySelectorAll('.university-card-open').length === 0)
    await side(page, '收藏').click()
    await heading(page, '我的收藏').waitFor()
    await row(page, award).waitFor()
    assert.equal(await row(page, degree).count(), 0)
    assert.equal(await search(page).inputValue(), '')
    await search(page).fill('合成不匹配关键字')
    await heading(page, '没有符合筛选条件的收藏').waitFor()
    await button(page, '清除筛选').click()
    await row(page, award).waitFor()
    await side(page, '探索').click()
    assert.equal(await search(page).inputValue(), restrictive)
    await button(page, '清除筛选').click()
    await card(page, institution).click()
    await button(row(page, degree), '收藏').click()
    await button(row(page, degree), '取消收藏').waitFor()
    await side(page, '收藏').click()
    await row(page, award).waitFor()
    await row(page, degree).waitFor()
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
    await side(page, '收藏').click()
    const alert = main(page, '收藏').getByRole('alert').filter({hasText: '暂时无法读取收藏'})
    await alert.waitFor()
    assert.equal(await heading(page, '还没有收藏').count(), 0)
    assert.equal(await button(page, '清除筛选').count(), 0)
    fixture.failing.delete('/saved')
    await button(alert, '重试').click()
    await row(page, award).waitFor()
    await alert.waitFor({state: 'hidden'})
    assert.ok(fixture.requests.filter(({method, path}) => method === 'GET' && path === '/saved').length >= 2)
  })
})

test('Chinese university-name search preserves filters and scroll when returning from detail', options, async () => {
  await withWorkspace(workspaceFixture(), async page => {
    await side(page, '探索').click()
    const country = main(page, '探索').getByRole('combobox', {name: '国家或地区', exact: true})
    await country.selectOption(institution.country)
    await search(page).fill(institution.name_zh)
    await card(page, institution).waitFor()
    await page.waitForFunction(() => document.querySelectorAll('.university-card-open').length === 1)

    const sharedQuery = '海汐'
    await search(page).fill(sharedQuery)
    await page.waitForFunction(count => document.querySelectorAll('.university-card-open').length === count, otherUniversities.length + 1)
    const last = otherUniversities.at(-1)
    const lastCard = card(page, last)
    await lastCard.scrollIntoViewIfNeeded()
    const before = await page.evaluate(() => window.scrollY)
    assert.ok(before > 600, `Expected more than 600px of scroll, got ${before}px`)
    await lastCard.click()
    await page.locator('.university-profile').getByRole('heading', {name: last.name, exact: true}).waitFor()
    await button(page, '返回大学列表').click()
    await lastCard.waitFor()
    assert.equal(await country.inputValue(), institution.country)
    assert.equal(await search(page).inputValue(), sharedQuery)
    await page.waitForFunction(offset => Math.abs(window.scrollY - offset) < 25, before)
  })
})

test('Compare two to four saved options with currencies, fee periods and unknowns visible', options, async () => {
  await withWorkspace(workspaceFixture({bookmarks: [degree, second, third, fourth, award]}), async page => {
    await side(page, '收藏').click()
    const comparison = page.getByRole('region', {name: '项目对比', exact: true})
    const table = comparison.getByRole('table')
    const compare = item => button(row(page, item), '加入对比')
    await compare(degree).click()
    await heading(comparison, '对比（1/4）').waitFor()
    assert.equal(await table.count(), 0)
    await compare(second).click()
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
    await button(row(page, third), '移出对比').click()
    await compare(fourth).click()
    await table.getByRole('columnheader').filter({hasText: fourth.name}).waitFor()
    assert.equal(await table.getByRole('columnheader').count(), 5)
  })
})

test('Guide offers one example and one working action at each stage for a new student', options, async () => {
  await withWorkspace(workspaceFixture(), async page => {
    const openGuide = () => button(page.getByRole('main'), '指南与帮助').click()
    await openGuide()
    const stages = page.getByRole('tablist', {name: '申请阶段', exact: true})
    await stages.waitFor()
    assert.equal(await stages.getByRole('tab', {name: '找方向', exact: true}).getAttribute('aria-selected'), 'true')
    assert.equal(await stages.getByRole('tab').count(), 4)

    const ready = {
      我的资料: main(page, '我的资料').getByRole('combobox', {name: '意向国家或地区', exact: true}),
      探索: search(main(page, '探索')),
      文档: main(page, '文档').getByText('文档库为空。上传文档或保存一份写作文稿即可开始。', {exact: true}),
    }
    const destinations = [
      ['找方向', '填写申请意向', '我的资料'], ['选项目', '去探索大学', '探索'],
      ['查要求', '查找项目要求', '探索'], ['备材料', '打开文档库', '文档'],
    ]
    for (const [stage, action, destination] of destinations) {
      await stages.getByRole('tab', {name: stage, exact: true}).click()
      const panel = page.getByRole('tabpanel', {name: stage, exact: true})
      await panel.waitFor()
      assert.equal(await page.getByRole('tabpanel').count(), 1)
      assert.match(await panel.getByRole('heading', {level: 2}).innerText(), /[？吗]$/)
      assert.equal(await panel.getByRole('button').count(), 1)
      await button(panel, action).click()
      await ready[destination].waitFor()
      if (stage !== '备材料') await openGuide()
    }
  })
})

test('Home resume opens the intended record and Home, Applications and Guide next steps reach its Plan', options, async () => {
  const fixture = workspaceFixture({applications: [firstApplication, secondApplication]})
  const currentId = secondApplication.application.application_id
  await withWorkspace(fixture, async page => {
    const home = main(page, '首页')
    const resume = home.locator('.journey-current').filter({hasText: secondApplication.application.draft.target.programme})
    await button(resume, /^(继续申请|查看申请)$/).click()
    await heading(page, recordTitle(secondApplication)).waitFor()
    assert.equal(await selectedApplication(page), currentId)

    const tabs = page.getByRole('group', {name: '申请视图', exact: true})
    const currentPlan = page.locator('.plan-row').filter({hasText: secondApplication.application.draft.target.programme})
    async function requireCurrentPlan() {
      await heading(page, '我的计划').waitFor()
      assert.equal(await button(tabs, '计划与下一步').getAttribute('aria-pressed'), 'true')
      assert.equal(await selectedApplication(page), currentId)
      await currentPlan.getByText('当前申请', {exact: true}).waitFor()
    }

    await button(main(page, '申请'), '查看下一步').click()
    await requireCurrentPlan()

    await side(page, '首页').click()
    await resume.waitFor()
    const homeNextSteps = home.getByRole('button', {name: /查看下一步|核对下一步/})
    const homeNextStepCount = await homeNextSteps.count()
    assert.ok(homeNextStepCount > 0, 'Home offers a Plan action')
    for (let index = 0; index < homeNextStepCount; index += 1) {
      await homeNextSteps.nth(index).click()
      await requireCurrentPlan()
      if (index + 1 < homeNextStepCount) {
        await side(page, '首页').click()
        await resume.waitFor()
      }
    }

    await button(page, '指南与帮助').click()
    const requirements = page.getByRole('tab', {name: '查要求', exact: true})
    assert.equal(await requirements.getAttribute('aria-selected'), 'true')
    const guidePanel = page.getByRole('tabpanel', {name: '查要求', exact: true})
    await guidePanel.getByText(secondApplication.application.draft.target.programme, {exact: false}).waitFor()
    const planResponse = status => page.waitForResponse(response =>
      response.url() === `${origin}/api/plan` && response.request().method() === 'GET' && response.status() === status)
    fixture.failing.add('/plan')
    const failedRead = planResponse(503)
    await button(guidePanel, '查看下一步').click()
    await failedRead
    const failed = main(page, '申请').getByRole('alert').filter({hasText: '暂时无法读取最新计划。'})
    await failed.waitFor()
    assert.equal(await selectedApplication(page), currentId)
    assert.equal(await button(tabs, '计划与下一步').getAttribute('aria-pressed'), 'true')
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
    await button(planRow, '查看申请下一步').click()
    await heading(page, recordTitle(firstApplication)).waitFor()
    assert.equal(await selectedApplication(page), firstApplication.application.application_id)
    assert.equal(await button(tabs, '申请记录').getAttribute('aria-pressed'), 'true')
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
  assert.equal(after.workflow_summary.workflow_revision, saved.current_workflow_revision)
  assert.equal(saved.workflow_revision, previewJob.workflow_revision)
  assert.notEqual(after.context_revision, before.context_revision)
  assert.deepEqual(saved.allowed_actions, ['show'])
})

test('Blocked and preview research stay outside Plan until the student explicitly saves a preview', options, async () => {
  const fixture = workspaceFixture({activeJob: blockedJob})
  await withWorkspace(fixture, async page => {
    await side(page, '探索').click()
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

    await side(page, '申请').click()
    const tabs = page.getByRole('group', {name: '申请视图', exact: true})
    await button(tabs, '计划与下一步').click()
    await heading(page, '我的计划').waitFor()
    await main(page, '申请').getByText('保存一个项目后，在这里继续准备。', {exact: true}).waitFor()
    assert.equal(await page.locator('.plan-row').count(), 0)
    assert.equal(await selectedApplication(page), null)

    await side(page, '探索').click()
    const confirmSave = button(preview, '确认保存申请')
    await confirmSave.and(preview.locator('button:enabled')).waitFor()
    assert.equal(fixture.requests.some(({method}) => method !== 'GET'), false, 'Selecting a secondary preview must not activate or save it')
    await confirmSave.click()
    await preview.getByText('已保存申请', {exact: true}).waitFor()
    await button(preview, '查看已保存的申请').click()
    await heading(page, recordTitle(previewApplication)).waitFor()
    assert.equal(await selectedApplication(page), previewApplication.application.application_id)
    await button(tabs, '计划与下一步').click()
    await page.locator('.plan-row').filter({hasText: previewApplication.application.draft.target.programme}).waitFor()
    assert.equal(await page.locator('.plan-row').count(), 1)

    await side(page, '探索').click()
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
