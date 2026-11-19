const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {blockedJob, chatId, workspaceFixture} = require('./navigation-catalogue-fixture.cjs')
// Intercept every API and remote request: this exercises the local form without a model.
const origin = process.env.JINGDONG_MANUAL_REVIEW_QA_URL
const options = {skip: !origin, timeout: 60_000}
const button = (scope, name) => scope.getByRole('button', {name, exact: true})
const applicationId = '2a5be909-18bc-4773-8c62-000000000801'
const reviewId = '2a5be909-18bc-4773-8c62-000000000802'
const source = 'https://navigation-fixture.example.invalid/official-admissions'

for (const scenario of [
  {name: 'unsupported retained job has no manual entry', eligible: false},
  {name: 'undergraduate lost receipt recovered after reload', qualification: 'bachelor', method: 'ai_assisted_operator', recover: true},
  {name: 'doctoral explicit human review and idempotent retry', qualification: 'phd', method: 'human'},
  {name: 'partial saved identity only fills missing core fields', qualification: 'phd', method: 'ai_assisted_operator', existing: true, partial: true},
  {name: 'Princeton provisional exact version conflict and repreview', qualification: 'phd', method: 'ai_assisted_operator', existing: true},
]) test(`manual review: ${scenario.name}`, options, async () => {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless: true})
  const job = {...blockedJob, manual_review_available: scenario.eligible !== false, request: {...blockedJob.request, source_url: source, application_id: scenario.existing ? applicationId : null}}
  const fixture = workspaceFixture({activeJob: job})
  const target = {institution: 'Synthetic University', programme: 'Computer Science', qualification: scenario.qualification, intake: null}
  const state = {version: scenario.existing ? 3 : null, receipts: [], previews: [], saves: [], record: null}
  const manualPath = `/api/chats/${chatId}/research-jobs/${job.job_id}/manual-review`
  const nextAction = {description: '当期申请资格未确认', reason: '有限记录', blocker: null}
  const draft = () => ({target: {...target, country: 'Synthetic', candidate_url: source}, requirements: [], evidence: [], fees: [], scholarships: [], source_gaps: ['Exact intake unknown'], requirements_complete: false, application_kind: 'admission', scholarship_target_id: null, next_action: nextAction})
  const context = () => ({job_id: job.job_id, expected_attempt: job.attempts, target_application_id: scenario.existing ? applicationId : null, target_application_version: scenario.existing ? state.version : null, target: scenario.existing ? {...target, ...(scenario.partial ? {institution: null, qualification: null} : {}), target_id: 'must-not-leak', candidate_url: source, country: 'Synthetic'} : null, allowed_source_hosts: ['navigation-fixture.example.invalid'], manual_reviews: state.receipts, warnings: [], target_identity_source: scenario.existing ? 'saved_application' : 'operator_entered_unverified'})
  const errors = []
  try {
    const contextBrowser = await browser.newContext({viewport: {width: 1280, height: 900}, serviceWorkers: 'block'})
    await contextBrowser.addInitScript(id => sessionStorage.setItem('jingdong-chat-id', id), chatId)
    await contextBrowser.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url()), payload = request.postDataJSON()
      const ok = data => route.fulfill({json: {ok: true, data}})
      if (url.origin !== origin) return route.abort('blockedbyclient')
      if (url.pathname === manualPath) return ok(context())
      if (url.pathname === `${manualPath}/preview`) {
        assert.equal(payload.operator_kind, scenario.method)
        assert.deepEqual(Object.keys(payload.target).sort(), ['institution', 'intake', 'programme', 'qualification'])
        if (scenario.existing) assert.equal(payload.target.intake, null)
        assert.equal(payload.expected_application_version, scenario.existing ? state.version : null)
        assert.equal(payload.target_application_id, scenario.existing ? applicationId : null)
        state.previews.push(payload)
        return ok({...context(), preview_token: 'exact-fixture-token', draft: draft(), findings: payload.findings, unknowns: payload.unknowns})
      }
      if (url.pathname === `${manualPath}/save`) {
        state.saves.push(payload)
        assert.equal(payload.preview_token, 'exact-fixture-token')
        assert.ok(payload.action_id)
        if (scenario.existing && state.saves.length === 1) {
          state.version++
          return route.fulfill({status: 409, json: {ok: false, error: {code: 'version_conflict', message: '原申请版本已更新，请重新读取保存目标并预览。'}}})
        }
        if (!state.receipts.length) {
          state.version = (state.version || 0) + 1
          state.receipts.push({review_id: reviewId, job_id: job.job_id, application_id: applicationId, application_version: state.version, operator_kind: payload.operator_kind, checked_on: payload.checked_on, saved_at: '2026-11-19T08:00:00Z', findings: payload.findings, unknowns: payload.unknowns})
          const result = draft()
          result.evidence = payload.findings.map((f, i) => ({evidence_id: `source-${i}`, url: f.url, excerpt: f.excerpt, mode: 'manual', checked_at: payload.checked_on, applicable_scope: f.applicable_scope}))
          state.record = {application_id: applicationId, version: state.version, draft: result}
          if (!scenario.existing) return route.abort('failed') // Outcome unknown, persisted before response loss.
        }
        return ok(state.receipts.at(-1))
      }
      if (url.pathname === '/api/applications') return ok(state.record ? [state.record] : [])
      if (url.pathname === `/api/applications/${applicationId}` && state.record) return ok({application: state.record, documents: [], manual_reviews: state.receipts, status: {progress: '有限核对', blockers: [], unknowns: [], next_action: nextAction, source_modes: ['manual']}})
      if (url.pathname.startsWith('/api/')) return fixture.handle(route).catch(error => {errors.push(error.message); return route.abort('failed')})
      return route.continue()
    })
    const page = await contextBrowser.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', error => errors.push(error.message))
    async function openRetainedJob() {
      await button(page.getByRole('navigation', {name: '主导航'}), '探索').click()
      const summary = page.locator('summary').filter({hasText: /^保留的项目研究/})
      await summary.waitFor()
      if (await summary.locator('..').getAttribute('open') === null) await summary.click()
      const card = page.locator(`.research-result[data-job-id="${job.job_id}"]`)
      await card.waitFor()
      return card
    }
    async function open() {
      const card = await openRetainedJob()
      const review = card.locator('details').filter({has: page.locator('summary').filter({hasText: '补充官方来源核对'})}).first()
      await review.locator('summary').click()
      await review.getByText('允许的官方域名：', {exact: false}).waitFor()
      return review
    }
    await page.goto(origin)
    if (scenario.eligible === false) {
      const card = await openRetainedJob()
      assert.equal(await card.locator('summary').filter({hasText: '补充官方来源核对'}).count(), 0)
      assert.equal(state.previews.length, 0)
      assert.equal(state.saves.length, 0)
      return
    }
    let review = await open()
    assert.equal(await review.getByLabel('请选择实际核对方式').inputValue(), '', 'No human signoff default')
    if (!scenario.existing) {
      await review.getByLabel('大学名称', {exact: true}).fill(target.institution)
      await review.getByLabel('项目名称', {exact: true}).fill(target.programme)
      await review.getByLabel('学位层次', {exact: true}).selectOption(scenario.qualification)
    } else {
      await review.getByText('当前版本 3', {exact: false}).waitFor()
      assert.equal(await review.getByLabel('项目名称', {exact: true}).getAttribute('readonly'), '')
      if (scenario.partial) {
        assert.equal(await review.getByLabel('大学名称', {exact: true}).isEditable(), true)
        await review.getByLabel('大学名称', {exact: true}).fill(target.institution)
        await review.getByLabel('学位层次', {exact: true}).selectOption('phd')
      } else assert.equal(await review.getByLabel('大学名称', {exact: true}).getAttribute('readonly'), '')
    }
    await review.getByLabel('请选择实际核对方式').selectOption(scenario.method)
    await review.getByLabel('查阅官方页面的日期').fill('2026-11-19')
    await review.getByLabel('该条事实或要求').fill('Official overview only; exact intake remains unknown.')
    await review.getByLabel('该条官方来源网址').fill(source)
    await review.getByLabel('支持该条的官方原文摘录').fill('Synthetic official overview, without a current intake.')
    await review.getByLabel('证据适用程度').selectOption('general_background')
    await review.getByLabel('适用范围（项目、层次、批次及限制）').fill(`${scenario.qualification}, programme background only`)
    await review.getByLabel('仍未确认的内容（每行一项）').fill('Exact intake not established\nPersonal eligibility not evaluated')
    if (scenario.existing) {
      await button(review, '再添加一条发现').click()
      const intake = review.locator('fieldset').filter({has: page.locator('legend').filter({hasText: '有限发现 2'})})
      await intake.getByLabel('发现类型').selectOption('intake')
      await intake.getByLabel('该条事实或要求').fill('Earlier official cycle only, not this applicant intention.')
      await intake.getByLabel('该条官方来源网址').fill(source)
      await intake.getByLabel('支持该条的官方原文摘录').fill('The synthetic official source describes Fall 2026.')
      await intake.getByLabel('适用范围（项目、层次、批次及限制）').fill('Doctoral programme, Fall 2026 only; no 2027 confirmation')
      await intake.getByLabel('原文明确记载的批次').fill('Fall 2026')
    }
    if (scenario.recover) {
      await page.setViewportSize({width: 390, height: 844})
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Mobile form must not overflow')
      await page.screenshot({path: '/tmp/lumio-manual-review-mobile.png', fullPage: true})
      await page.setViewportSize({width: 1280, height: 900})
      await page.screenshot({path: '/tmp/lumio-manual-review-desktop.png', fullPage: true})
    }
    await button(review, '预览这次来源核对').click()
    await review.getByRole('region', {name: '来源核对保存预览'}).waitFor()
    if (scenario.existing) await review.getByText('来源明确记载的批次：Fall 2026', {exact: true}).waitFor()
    assert.equal(state.saves.length, 0)
    const confirm = () => button(review, scenario.existing ? '确认追加到这份申请' : '确认保存为新申请')
    await confirm().click()
    await review.getByRole('alert').waitFor()
    if (scenario.recover) {
      await page.reload()
      review = await open()
      await button(review.getByRole('region', {name: '手动补充的来源记录'}), '打开这份已保存申请').click()
      assert.equal(state.saves.length, 1)
    } else {
      if (scenario.existing) {
        await button(review, '重新读取保存目标').click()
        await review.getByText('当前版本 4', {exact: false}).waitFor()
        await button(review, '预览这次来源核对').click()
        await review.getByRole('region', {name: '来源核对保存预览'}).waitFor()
        await confirm().click()
        assert.notEqual(state.saves[0].action_id, state.saves[1].action_id)
        assert.equal(state.saves[1].expected_application_version, 4)
      } else {
        await button(review, '使用同一回执重试保存').click()
        assert.equal(state.saves[0].action_id, state.saves[1].action_id)
      }
      await review.getByText('来源核对记录已保存', {exact: true}).waitFor()
      await button(review.getByRole('status'), '打开这份已保存申请').click()
    }
    const history = page.getByRole('region', {name: '手动补充的来源记录'})
    await history.getByText(scenario.method === 'human' ? '本人已查阅官方原文' : 'AI 辅助录入，未作人工核验声明', {exact: true}).waitFor()
    await history.getByText('Exact intake not established', {exact: true}).waitFor()
    assert.equal(await history.locator(`a[href="${source}"]`).count(), scenario.existing ? 2 : 1)
    assert.equal(await (await openRetainedJob()).getAttribute('data-job-state'), 'failed')
    assert.deepEqual(fixture.unexpected, [])
    assert.deepEqual(errors, [])
    assert.equal(fixture.requests.some(r => r.method === 'POST' && r.path.endsWith('/actions')), false, 'Form must not invoke model')
  } finally {await browser.close()}
})
