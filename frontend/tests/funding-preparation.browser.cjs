const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {award, firstApplication, secondApplication, workspaceFixture} = require('./navigation-catalogue-fixture.cjs')

// Synthetic intercepted API only; no applicant storage or external requests.
const origin = process.env.JINGDONG_FUNDING_QA_URL
const options = {skip: !origin, timeout: 45_000}
const id = 'e6df2755-7d2e-5c39-b605-5890b6bf1f32'
const source = 'https://example.invalid/synthetic-funding-call'
const requirementId = '10000000-0000-4000-8000-000000000007'
const document = {document_id: '10000000-0000-4000-8000-000000000008', version: 1, filename: 'synthetic-transcript.pdf', kind: 'transcript', mode: 'local'}
const button = (scope, name) => scope.getByRole('button', {name, exact: true})
const nav = (page, name) => button(page.getByRole('navigation', {name: '主导航'}), name)
const panel = page => page.getByRole('region', {name: '资助申请准备', exact: true})
const handoff = page => button(panel(page), '打开官方申请公告（新标签页）')
const title = app => `${app.application.draft.target.institution} · ${app.application.draft.target.programme}`

function fixture({bookmarked = false} = {}) {
  const snapshot = structuredClone(award)
  Object.assign(snapshot, {opportunity_id: id, university_id: null, name: 'Synthetic independent funding'})
  Object.assign(snapshot.catalogue, {scope: 'multi_university', requirements: [{requirement_id: requirementId, text: 'Saved certified transcript requirement', document_kind: 'transcript', evidence_ids: []}]})
  const base = workspaceFixture({
    applications: [firstApplication, secondApplication], bookmarks: bookmarked ? [snapshot] : [],
  })
  return {base, snapshot, current: structuredClone(snapshot), status: 'current', programmeCapability: false, fail: false, hold: null, writes: [], record: {
    funding_preparation_id: '10000000-0000-4000-8000-000000000009', revision: 3, snapshot,
    handoff_url: source, reviewed_requirement_ids: [requirementId],
    document_links: [{requirement_id: requirementId, document_id: document.document_id, document_version: 1}],
  }}
}

async function visit(state, run, {selectApplication = true, editable = false} = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({viewport: {width: 1280, height: 900}, serviceWorkers: 'block'})
    const errors = []
    if (selectApplication) {
      await context.addInitScript(id => sessionStorage.setItem('jingdong-application-id', id), firstApplication.application.application_id)
    }
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname
      if (request.url() === source && state.externalNavigations) {
        state.externalNavigations.push(request.headers())
        return route.fulfill({contentType: 'text/html', body: '<h1>Synthetic blank funding form</h1>'})
      }
      if (url.origin !== origin) return route.abort()
      if (!path.startsWith('/api/')) return route.continue()
      const success = data => route.fulfill({json: {ok: true, data}})
      if (path === '/api/catalogue') return success({entries: state.current ? [state.current] : [], next_offset: null,
        preparation_by_id: state.programmeCapability ? {[id]: {available: true, intake: 'Different edition'}} : {}})
      if (path === '/api/documents') return success([document])
      if (path === '/api/deadline-notifications') return success({items: [], unread_count: 0, watched_saved_ids: [], quiet_now: false,
        settings: {timezone: 'Asia/Shanghai', quiet_hours_start: null, quiet_hours_end: null, urgent_override: false}})
      if (path === '/api/funding-preparations') return success(state.record ? [{
        opportunity_id: id, name: state.record.snapshot.name, intake: state.record.snapshot.target.intake,
        catalogue_present: Boolean(state.current),
      }] : [])
      if (path === `/api/funding-preparations/${id}/handoff`) {
        assert.equal(url.searchParams.get('funding_preparation_id'), state.record.funding_preparation_id)
        assert.equal(url.searchParams.get('expected_revision'), String(state.record.revision))
        ++state.handoffChecks
        if (state.status === 'current') return success({handoff_url: source})
        return route.fulfill({status: 409, json: {ok: false, error: {code: 'funding_unavailable', message: 'expired'}}})
      }
      if (path.startsWith(`/api/funding-preparations/${id}`)) {
        if (request.method() === 'GET') {
          if (state.hold) await state.hold
          if (state.fail) return route.fulfill({status: 503, json: {ok: false, error: {code: 'offline', message: 'offline'}}})
          return success({available: state.status !== 'unavailable', source_status: state.status,
            catalogue_present: Boolean(state.current),
            handoff_url: state.status === 'current' ? source : null, record: state.record,
            refresh: state.status === 'changed' ? state.refresh : undefined})
        }
        state.writes.push({path, body: request.postDataJSON()})
        if (editable && path === `/api/funding-preparations/${id}`) {
          assert.ok(request.postDataJSON().action_id)
          state.record = {...state.creationRecord, revision: 1, reviewed_requirement_ids: [], document_links: []}
          return success(state.record)
        }
        if (editable && path === `/api/funding-preparations/${id}/checklist/${requirementId}/documents/${document.document_id}`) {
          const body = request.postDataJSON()
          assert.equal(body.funding_preparation_id, state.record.funding_preparation_id)
          assert.equal(body.expected_revision, state.record.revision)
          assert.equal(body.expected_document_version, document.version)
          state.record = {...state.record, revision: 2, document_links: state.creationRecord.document_links}
          return success(state.record)
        }
        if (state.refresh && path === `/api/funding-preparations/${id}/refresh`) {
          const previous = state.record
          state.record = {...previous, snapshot: state.current, revision: previous.revision + 1,
            reviewed_requirement_ids: [], document_links: [],
            history: [{...previous, replaced_at: '2026-11-18T12:00:00Z'}]}
          state.status = 'current'
          return success({funding_preparation_id: previous.funding_preparation_id, revision: state.record.revision})
        }
        throw new Error('Historical checklist must not write')
      }
      return state.base.handle(route)
    })
    const page = await context.newPage()
    page.setDefaultTimeout(7000)
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => {
      if (message.type() === 'error' && message.text().includes('Encountered two children with the same key')) errors.push(message.text())
    })
    if (state.timerTest) await page.clock.install({time: new Date('2027-01-22T22:59:59Z')})
    await page.goto(origin)
    await page.getByText('离线样例', {exact: true}).waitFor()
    await run(page)
    assert.deepEqual(errors, [])
    assert.deepEqual(state.base.unexpected, [])
    if (!state.refresh && !editable && !state.creationRecord) assert.deepEqual(state.writes, [])
  } finally { await browser.close() }
}

async function openFunding(page) {
  await nav(page, '探索').click()
  await page.locator('#title-' + id).click()
  await button(panel(page), '继续准备这项资助').click()
  await panel(page).getByText('准备记录编号', {exact: false}).waitFor()
}

test('bookmarked funding detail retains its opened preparation when refreshed', options, async () => {
  const state = fixture({bookmarked: true})
  await visit(state, async page => {
    await page.evaluate(id => sessionStorage.setItem('lumio-catalogue-view:explore', JSON.stringify({selected: id})), id)
    for (let attempt = 0; attempt < 2; attempt++) {
      await page.reload()
      await nav(page, '探索').click()
      await page.locator('.opportunity-detail summary').filter({hasText: /^个人备注$/}).waitFor()
      await button(panel(page), '继续准备这项资助').click()
      await handoff(page).waitFor()
      let release
      state.hold = new Promise(resolve => { release = resolve })
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await handoff(page).waitFor({state: 'hidden'})
      release()
      state.hold = null
      await handoff(page).waitFor()
      assert.equal(await panel(page).getByRole('checkbox').isChecked(), true)
    }
  })
})

for (const status of ['changed', 'stale', 'closed', 'unavailable']) {
  test(`${status} funding keeps original checklist and document while preserving prior application selection`, options, async () => {
    const state = fixture()
    state.status = status
    // Mutable current identity must not hide a stored funding preparation.
    Object.assign(state.current, {kind: 'programme'})
    state.current.target.intake = 'Different edition'
    state.current.catalogue.scope = 'programme'
    state.programmeCapability = status === 'changed'
    await visit(state, async page => {
      await nav(page, '申请').click()
      await page.getByRole('heading', {name: title(firstApplication), exact: true}).waitFor()
      await button(page, '计划与下一步').click()
      if (status === 'changed') {
        // Restore a funding reminder's explicit preparing selection against a reclassified
        // current entry whose ordinary programme capability is positively available.
        await page.evaluate(id => sessionStorage.setItem('lumio-catalogue-view:explore', JSON.stringify({selected: id, preparing: id})), id)
        await nav(page, '探索').click()
        await panel(page).getByText('准备记录编号', {exact: false}).waitFor()
      } else await openFunding(page)
      await panel(page).getByRole('alert').waitFor()
      assert.equal(await button(page, '开始准备这个项目').count(), 0)
      assert.equal(await page.locator('.preparation-panel').count(), 0)
      assert.match(await panel(page).textContent(), /原记录已复核 1 \/ 1/)
      const checkbox = panel(page).getByRole('checkbox', {name: 'Saved certified transcript requirement'})
      assert.equal(await checkbox.isChecked(), true)
      assert.equal(await checkbox.isDisabled(), true)
      assert.equal(await handoff(page).count(), 0)
      assert.equal(await panel(page).getByRole('link', {name: '下载原件'}).getAttribute('href'), `/api/documents/${document.document_id}/download`)
      await nav(page, '申请').click()
      assert.equal(await button(page, '计划与下一步').getAttribute('aria-pressed'), 'true')
      await page.locator('.plan-row[data-selected="true"]').getByRole('heading', {name: firstApplication.application.draft.target.institution}).waitFor()
      await button(page, '申请记录').click()
      await page.getByRole('heading', {name: title(firstApplication), exact: true}).waitFor()
      assert.equal(await page.getByRole('combobox', {name: '选择申请'}).inputValue(), firstApplication.application.application_id)
    })
  })
}

test('applicant explicitly reviews changed terms and opens historical document links', options, async () => {
  const state = fixture()
  state.status = 'changed'
  const requirement = state.current.catalogue.requirements[0]
  requirement.text = 'Updated certified transcript requirement'
  state.refresh = {
    review_token: 'a'.repeat(64), retained_requirement_ids: [], requirements: [requirement], requirement_evidence: {},
    changes: [{field: 'funding_note', previous: 'Previous funding terms', current: 'Updated funding terms'}],
    evidence_changes: [{previous: {url: source, excerpt: 'Previous official excerpt', applicable_scope: 'Worldwide'},
      current: {url: source, excerpt: 'Updated official excerpt', applicable_scope: 'Worldwide'}}],
  }
  await visit(state, async page => {
    const funding = panel(page)
    await openFunding(page)
    await funding.getByText('查看新旧资助要求', {exact: true}).click()
    await funding.getByText('当前要求　Updated certified transcript requirement').waitFor()
    await funding.getByText('当前　Updated funding terms').waitFor()
    await funding.getByText('查看变更的来源摘录', {exact: true}).click()
    await funding.getByText('Updated official excerpt', {exact: false}).waitFor()
    assert.deepEqual(state.writes, [])
    assert.equal(await handoff(page).count(), 0)
    await button(funding, '确认切换到当前要求').click()
    await handoff(page).waitFor()
    assert.equal(await funding.getByRole('checkbox', {name: requirement.text}).isChecked(), false)
    assert.equal(state.writes.length, 1)
    assert.equal(state.writes[0].body.funding_preparation_id, state.record.funding_preparation_id)
    assert.equal(state.writes[0].body.expected_revision, 3)
    assert.equal(state.writes[0].body.review_token, state.refresh.review_token)
    await funding.getByText('查看以前的准备记录（1）', {exact: true}).click()
    await funding.getByText(/^第 3 版/).click()
    await funding.getByText('已复核　Saved certified transcript requirement').waitFor()
    assert.equal(await funding.getByRole('link', {name: '下载原件'}).getAttribute('href'),
      `/api/documents/${document.document_id}/download`)
  })
})

test('source reload hides actionable handoff and blocks cached checklist until resolved', options, async () => {
  const state = fixture()
  await visit(state, async page => {
    await openFunding(page)
    await handoff(page).waitFor()
    let release
    state.hold = new Promise(resolve => { release = resolve })
    const request = page.waitForRequest(request => new URL(request.url()).pathname === `/api/funding-preparations/${id}`)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await request
    await handoff(page).waitFor({state: 'hidden'})
    assert.equal(await panel(page).getByRole('checkbox').isDisabled(), true)
    state.status = 'changed'
    release()
    await panel(page).getByRole('alert').waitFor()
    state.hold = null
    state.fail = true
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await panel(page).getByText('暂时无法刷新资助准备记录。当前显示上次读取的进度。').waitFor()
    assert.equal(await handoff(page).count(), 0)
    state.fail = false
    state.status = 'current'
    await button(panel(page), '重新读取').click()
    await handoff(page).waitFor()
  })
})

test('restored CDE selection reaches withdrawn preparation without current catalogue or Saved bookmark', options, async () => {
  const state = fixture()
  state.status = 'unavailable'
  state.current = null
  await visit(state, async page => {
    await page.evaluate(id => sessionStorage.setItem('lumio-catalogue-view:explore', JSON.stringify({selected: id, preparing: id})), id)
    await page.reload()
    await nav(page, '探索').click()
    await panel(page).getByText('准备记录编号', {exact: false}).waitFor()
    await panel(page).getByRole('alert').waitFor()
    assert.equal(await panel(page).getByRole('checkbox').isChecked(), true)
    assert.equal(await handoff(page).count(), 0)
  })
})

test('fresh Plan reaches a withdrawn checklist and linked original without bookmarking or selecting the award', options, async () => {
  const state = fixture()
  state.creationRecord = state.record
  state.record = null
  await visit(state, async page => {
    await nav(page, '探索').click()
    await page.locator('#title-' + id).click()
    const funding = panel(page)
    await button(funding, '开始准备这项资助').click()
    await funding.getByText('准备记录编号', {exact: false}).waitFor()
    assert.equal(await funding.count(), 1, 'Explore opens exactly one funding checklist')
    await funding.getByLabel('关联到材料要求').selectOption(requirementId)
    await funding.getByLabel('本地文档原件').selectOption(`${document.document_id}:${document.version}`)
    await button(funding, '保存本地关联').click()
    await funding.getByRole('link', {name: '下载原件'}).waitFor()
    assert.deepEqual(state.base.saved.size, 0)
  }, {selectApplication: false, editable: true})

  state.status = 'unavailable'
  state.current = null
  await visit(state, async page => {
    assert.equal(await page.evaluate(() => sessionStorage.getItem('lumio-catalogue-view:explore')), null)
    await nav(page, '申请').click()
    await button(page, '计划与下一步').click()
    const list = page.getByRole('region', {name: '资助申请准备记录', exact: true})
    await list.getByText('已从目录撤下', {exact: true}).waitFor()
    const openRecord = list.getByRole('button', {name: /^Synthetic independent funding/})
    assert.equal(await panel(page).count(), 0)
    await openRecord.click()
    const funding = panel(page)
    await funding.getByText('此资助已从当前目录撤下。', {exact: true}).waitFor()
    assert.equal(await funding.count(), 1, 'Plan opens exactly one funding checklist')
    assert.equal(await panel(list).count(), 1, 'the checklist belongs to the funding history list')
    assert.match(await funding.textContent(), new RegExp(state.record.funding_preparation_id))
    assert.equal(await funding.getByRole('checkbox').isDisabled(), true)
    assert.equal(await funding.getByRole('link', {name: '下载原件'}).getAttribute('href'), `/api/documents/${document.document_id}/download`)
    assert.equal(await handoff(page).count(), 0)
    await openRecord.click()
    await funding.waitFor({state: 'detached'})
  }, {selectApplication: false})
})

test('funding handoff checks current authority on click and refreshes across the cutoff in view', options, async () => {
  const state = fixture()
  state.timerTest = true
  state.handoffChecks = 0
  state.externalNavigations = []
  await visit(state, async page => {
    await openFunding(page)
    const reservedTab = page.context().waitForEvent('page')
    await handoff(page).click()
    const popup = await reservedTab
    await popup.getByRole('heading', {name: 'Synthetic blank funding form'}).waitFor()
    assert.equal(await popup.evaluate(() => window.opener), null)
    assert.equal(state.handoffChecks, 1)
    assert.equal(state.externalNavigations.length, 1)
    assert.equal(state.externalNavigations[0].referer, undefined)
    await popup.close()

    // Change authoritative status while the current control is still visible.
    await handoff(page).waitFor()
    state.status = 'closed'
    await handoff(page).click()
    await panel(page).getByText('暂时无法确认当前申请入口。', {exact: false}).waitFor()
    assert.equal(state.handoffChecks, 2)
    assert.equal(state.externalNavigations.length, 1)

    state.status = 'current'
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted: true})))
    await handoff(page).waitFor()
    state.status = 'closed'
    await page.clock.runFor(30_100)
    await panel(page).getByText('此轮资助申请已截止。', {exact: true}).waitFor()
    assert.equal(await handoff(page).count(), 0)
  })
})
