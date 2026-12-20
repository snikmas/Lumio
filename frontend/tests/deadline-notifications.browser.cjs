const assert = require('node:assert/strict')
const {after, before, test} = require('node:test')
const {chromium} = require('playwright')
const {journeyRecord} = require('./navigation-catalogue-fixture.cjs')

// Run against the served frontend. All API traffic is intercepted per browser context.
const origin = process.env.JINGDONG_DEADLINES_QA_URL
const paths = '/api/deadline-notifications'
const clock = '2026-11-18T16:30:00Z'
const source = 'https://example.org/synthetic-official-dates'
const awardId = 'e6df2755-7d2e-5c39-b605-5890b6bf1f32'
const laterId = '10000000-0000-4000-8000-000000000002'
const earlierId = '10000000-0000-4000-8000-000000000001'
const reviewId = '10000000-0000-4000-8000-000000000003'
const unknownId = '10000000-0000-4000-8000-000000000004'
const options = {skip: !origin, timeout: 35_000}

let browser
before(async () => {
  if (!origin) return
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  browser = await chromium.launch({headless: true})
})
after(async () => { await browser?.close() })

function application(application_id, institution) {
  const target = {institution, programme: 'Synthetic degree', country: null, intake: '2027', candidate_url: source}
  const next_action = {description: '核对合成申请材料', reason: '', blocker: null}
  return {application_id, version: 1, draft: {target, next_action, requirements: [], requirements_complete: false, scholarships: [], evidence: [], source_gaps: []}}
}

function plan(app, deadline, review = false, sourceReview = false) {
  return {
    application_id: app.application_id, version: app.version, target: app.draft.target, deadline,
    deadline_needs_review: review, deadline_source_needs_review: sourceReview, deadline_source: deadline ? source : null,
    next_action: app.draft.next_action, blocker_count: 0,
  }
}

function reminder(id, fields = {}) {
  return {
    id, application_id: laterId, saved_id: null, funding_opportunity_id: null, kind: 'deadline_due',
    source_calendar_timezone: null, event: 'application',
    due_at: '2026-11-25T23:30:00-05:00', source_url: source,
    title: '合成乙申请', read: false, days_remaining: 7, ...fields,
  }
}

function fixture(language = 'zh-CN') {
  const award = {
    opportunity_id: awardId, university_id: null, kind: 'scholarship', name: '合成独立资助',
    target: {institution: '合成资助机构', country: null, programme: 'Synthetic scholarship', candidate_url: source, intake: '2027'},
    mode: 'fixture', fees: [], evidence: [], unknowns: [],
    catalogue: {scope: 'multi_university', subject: 'Data', checked_at: '2026-11-18', funding_state: 'unknown', funding_ids: [],
      programme_ids: [], requirements: [], costs: [], application_method: '官方申请', coverage_note: '', deadline: null},
  }
  const earlier = application(earlierId, '合成甲申请')
  const later = application(laterId, '合成乙申请')
  const review = application(reviewId, '合成复核申请')
  const unknown = application(unknownId, '合成未知日期申请')
  return {
    now: new Date(clock), language,
    settings: {timezone: 'Asia/Shanghai', quiet_hours_start: null, quiet_hours_end: null, urgent_override: false},
    watched: new Set(), dispositions: new Map(), writes: [], unexpected: [],
    notices: [], savedNotice: null, failRead: false, obsoleteWrite: false,
    apps: [earlier, review, later, unknown], frozenSettings: new Map(), sources: new Map(), confirmations: new Map(),
    rows: [plan(unknown, null), plan(later, '2026-11-25T23:30:00-05:00'), plan(earlier, '2026-11-19T15:00:00Z'),
      plan(review, '2026-11-22T20:00:00+08:00', true)],
    award, awardSaved: true, fundingRecord: null,
  }
}

function inbox(state) {
  const {settings} = state
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: settings.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(state.now)
  const {quiet_hours_start: start, quiet_hours_end: end} = settings
  const quiet = Boolean(start && end && (start < end ? time >= start && time < end : time >= start || time < end))
  const confirmed = [...state.confirmations.entries()].flatMap(([id, entry]) => {
    const retained = state.sources.get(id)
    if (entry.source.evidence_id !== retained.evidence_id) return []
    const stale = state.now - Date.parse(retained.checked_at) > 86_400_000
    return [reminder(`confirmed-${id}-${stale}`, {
      application_id: id, title: state.apps.find(app => app.application_id === id).draft.target.institution,
      due_at: entry.deadline, days_remaining: stale ? null : 2, kind: stale ? 'source_review' : 'deadline_due',
      source_url: retained.url,
    })]
  })
  const items = state.notices.concat(confirmed, state.savedNotice && state.watched.has(awardId) ? [state.savedNotice] : [])
    .filter(item => state.dispositions.get(item.id) !== 'dismiss')
    .map(item => ({
      ...item, read: state.dispositions.get(item.id) === 'read',
      presentation_allowed: !quiet || settings.urgent_override &&
        (['deadline_overdue', 'opportunity_closed'].includes(item.kind) || item.kind === 'deadline_due' && item.days_remaining <= 1),
    }))
  return {items, settings, quiet_now: quiet, watched_saved_ids: [...state.watched],
    unread_count: items.filter(item => !item.read).length}
}

async function serveApi(route, state) {
  const request = route.request()
  const path = new URL(request.url()).pathname
  const method = request.method()
  const success = data => route.fulfill({json: {ok: true, data}})
  const failure = (status, code) => route.fulfill({status, json: {ok: false, error: {code, message: code}}})
  if (path.startsWith(`${paths}/applications/`)) {
    const application_id = path.split('/').at(-1)
    const app = state.apps.find(app => app.application_id === application_id)
    const evidence = state.sources.get(application_id)
    const saved = state.confirmations.get(application_id)
    const row = state.rows.find(row => row.application_id === application_id)
    if (!app || !row || !evidence) return failure(404, 'application_not_found')
    if (method === 'GET') return success({
      application_id, target: app.draft.target, version: app.version,
      application_kind: app.draft.application_kind, provisional_date: saved ? null : row.provisional_date,
      deadline: saved?.deadline ?? null, deadline_timezone: saved?.timezone ?? null,
      deadline_evidence_id: saved?.source.evidence_id ?? null,
      deadline_needs_review: Boolean(saved && saved.source.evidence_id !== evidence.evidence_id), evidence: [evidence],
    })
    assert.equal(method, 'PUT')
    assert.equal(request.headers()['x-csrf-token'], 'deadline-fixture-csrf')
    const body = request.postDataJSON()
    state.writes.push({path, body})
    if (body.expected_version !== app.version) return failure(409, 'application_conflict')
    assert.equal(body.applicant_confirmed, true)
    assert.equal(body.evidence_id, evidence.evidence_id)
    assert.equal(body.timezone, 'Asia/Shanghai')
    const time = body.time.length === 5 ? `${body.time}:00` : body.time
    state.confirmations.set(application_id, {deadline: `${body.date}T${time}+08:00`, timezone: body.timezone, source: evidence})
    app.version++
    return success({application_id})
  }
  if (method === 'PATCH' && path.startsWith(`${paths}/`)) {
    assert.equal(request.headers()['x-csrf-token'], 'deadline-fixture-csrf')
    const body = request.postDataJSON()
    state.writes.push({path, body})
    if (path === `${paths}/settings`) Object.assign(state.settings, body)
    else if (path === `${paths}/watch/${awardId}`) {
      if (body.watch) state.watched.add(awardId)
      else state.watched.delete(awardId)
    } else {
      const id = decodeURIComponent(path.slice(paths.length + 1))
      if (state.obsoleteWrite) {
        state.obsoleteWrite = false
        state.notices = state.notices.filter(item => item.id !== id)
        return failure(404, 'notification_not_found')
      }
      if (!inbox(state).items.some(item => item.id === id)) return failure(404, 'notification_not_found')
      state.dispositions.set(id, body.action)
    }
    return success(inbox(state))
  }
  if (method === 'GET') {
    if (path === paths) {
      const settings = state.frozenSettings.get(request.frame().page()) ?? state.settings
      return state.failRead ? failure(503, 'offline') : success(inbox({...state, settings}))
    }
    if (path === '/api/bootstrap') return success({mode: 'fixture', route: 'fixture', csrf: 'deadline-fixture-csrf'})
    if (path === '/api/profile') return success({
      version: 0, confirmed_at: null, documents: [],
      fields: {background: '', budget: null, degree_goal: null, destinations: [], education: '',
        intake_goal: '', study_preferences: '', subject_goal: ''},
      extraction: {available: false, reason: 'Synthetic workspace'},
    })
    if (path === '/api/home/journey') return success(state.apps.map(application => journeyRecord({application})))
    if (path === '/api/applications') return success(state.apps)
    if (path === '/api/plan') return success(state.rows.map(row => {
      const confirmed = state.confirmations.get(row.application_id)
      if (!confirmed) return row
      const retained = state.sources.get(row.application_id)
      return {...row, version: state.apps.find(app => app.application_id === row.application_id).version,
        deadline: confirmed.deadline, deadline_timezone: confirmed.timezone, provisional_date: null,
        deadline_needs_review: confirmed.source.evidence_id !== retained.evidence_id,
        deadline_source_needs_review: state.now - Date.parse(retained.checked_at) > 86_400_000,
        deadline_source: confirmed.source.url, deadline_passed: state.now >= Date.parse(confirmed.deadline)}
    }))
    if (path === '/api/gmail') return success({state: 'disconnected', account: null, last_successful_check: null})
    if (path.startsWith('/api/applications/')) {
      if (state.apps.some(app => path === `/api/applications/${app.application_id}/gmail`)) {
        return success({drafts: [], attempts: [], threads: [], messages: [], associations: [], corrections: []})
      }
      const selected = state.apps.find(app => path === `/api/applications/${app.application_id}`)
      if (selected) return success({
        application: selected, documents: [],
        status: {next_action: selected.draft.next_action, progress: '', blockers: [], unknowns: [], source_modes: []},
      })
    }
    if (['/api/chats', '/api/documents', '/api/catalogue/universities'].includes(path)) return success([])
    if (path === '/api/settings/ai') return success({version: 1, route: 'fixture', scope: 'new_chats_only', choices: []})
    if (path === '/api/catalogue/explore') return success({
      items: [], total: 0, offset: 0, limit: 25, facets: {degrees: [], subjects: []},
    })
    if (path === '/api/catalogue') return success({entries: [state.award], coverage: 'Synthetic award', preparation_by_id: {}, next_offset: null})
    if (path === '/api/source-bookmarks/counts') return success({programme:0,scholarship:0})
    if (path === '/api/source-bookmarks') return success([])
    if (path === '/api/saved/universities') return success([])
    if (path === '/api/funding-comparisons' || path === '/api/funding-comparisons/dates') return success([])
    if (path === '/api/saved') return success(state.awardSaved ? [{
      opportunity_id: awardId, snapshot: state.award, current: state.award, revision: 1, note: '', status: 'current', stale: false,
    }] : [])
    if (path === '/api/funding-preparations') return success([])
    if (path === `/api/funding-preparations/${awardId}`) return success({record: state.fundingRecord, available: true, source_status: 'current', handoff_url: state.fundingRecord?.handoff_url ?? null})
  }
  state.unexpected.push(`${method} ${path}`)
  return failure(404, 'unhandled_synthetic_endpoint')
}

async function visit(state, run, viewport = {width: 1280, height: 900}) {
  const context = await browser.newContext({
    viewport, timezoneId: 'America/Los_Angeles', serviceWorkers: 'block',
    storageState: {cookies: [], origins: [{origin, localStorage: [{name: 'lumio-language', value: state.language}]}]},
  })
  const errors = []
  try {
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      return url.pathname === '/api' || url.pathname.startsWith('/api/') ? serveApi(route, state) : route.continue()
    })
    context.on('page', tab => tab.on('pageerror', error => errors.push(error.message)))
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    if (state.timerTest) await page.clock.install({time: state.now})
    else await page.clock.setFixedTime(state.now)
    await page.goto(origin)
    await bell(page, state.language).waitFor()
    await run(page)
    assert.deepEqual(state.unexpected, [])
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
}

const button = (scope, name) => scope.getByRole('button', {name, exact: true})
const heading = (scope, name) => scope.getByRole('heading', {name, exact: true})
const bell = (page, language) => page.getByRole('button', {
  name: language === 'en' ? /^Deadline reminders(?:, \d+ unread)?$/ : /^截止提醒(?:，\d+ 条未读)?$/,
})
const inboxDialog = (page, language) => page.getByRole('dialog', {
  name: language === 'en' ? 'Deadline reminders' : '截止提醒', exact: true,
})
const noticeList = (scope, language) => scope.getByRole('list', {
  name: language === 'en' ? 'Reminders' : '提醒列表', exact: true,
})

async function expectEmptyInbox(dialog) {
  await dialog.getByRole('status').filter({hasText: /^暂无提醒$/}).waitFor()
  assert.equal(await noticeList(dialog).count(), 0)
}

async function openInbox(page, language) {
  await bell(page, language).click()
  const dialog = inboxDialog(page, language)
  await dialog.waitFor()
  return dialog
}

test('Plan confirms an exact source through the browser, refreshes with time, and repairs a stale version', options, async () => {
  const state = fixture()
  state.timerTest = true
  const evidence = {
    evidence_id: '10000000-0000-4000-8000-000000000021', url: source,
    checked_at: state.now.toISOString(), excerpt: 'Synthetic application deadline: 23:15:30 on 20 November, Asia/Shanghai.',
    applicable_scope: 'Synthetic degree · 2027', mode: 'live',
  }
  state.sources.set(unknownId, evidence)
  await visit(state, async page => {
    const openPlan = async () => {
      await button(page.getByRole('navigation', {name: '主导航'}), '查看我的申请').click()
      await button(page.getByRole('navigation', {name: '申请分区'}), '申请计划').click()
      await heading(page, '申请计划').waitFor()
    }
    const row = page.getByRole('article', {name: /合成未知日期申请/})
    const editor = row.getByRole('form', {name: '核对申请截止时间'})
    const approve = editor.getByRole('checkbox', {name: '我已核对所选来源、截止日期、时间和时区'})
    const submit = button(editor, '保存已核对的截止时间')
    async function enterSource(sourceRow, day, time) {
      await editor.getByLabel('日期来源').selectOption(sourceRow.evidence_id)
      await editor.getByText(sourceRow.excerpt, {exact: true}).waitFor()
      assert.equal(await editor.getByRole('link', {name: '查看所选日期来源'}).getAttribute('href'), sourceRow.url)
      await editor.getByLabel('截止日期', {exact: true}).fill(day)
      await editor.getByLabel('截止时间', {exact: true}).fill(time)
      await editor.getByLabel('来源时区', {exact: true}).fill('Asia/Shanghai')
      assert.equal(await submit.isDisabled(), true)
      await approve.check()
    }
    await openPlan()
    await button(row, '确认截止时间').click()
    await editor.getByText(/申请版本 1/).waitFor()
    await enterSource(evidence, '2026-11-20', '23:15:30')
    await submit.click()
    await row.locator('time[datetime="2026-11-20T23:15:30+08:00"]').waitFor()
    await row.getByText('23:15:30 Asia/Shanghai', {exact: true}).waitFor()
    assert.deepEqual(state.writes.at(-1).body, {
      expected_version: 1, evidence_id: evidence.evidence_id, applicant_confirmed: true,
      date: '2026-11-20', time: '23:15:30', timezone: 'Asia/Shanghai',
    })
    await page.reload()
    const dialog = await openInbox(page)
    await button(dialog, '查看计划：合成未知日期申请').click()
    await row.locator('time[datetime="2026-11-20T23:15:30+08:00"]').waitFor()
    await row.getByText('23:15:30 Asia/Shanghai', {exact: true}).waitFor()
    await row.getByText('当前申请', {exact: true}).waitFor()

    state.now = new Date(state.now.valueOf() + 86_400_001)
    await page.clock.runFor(30_100)
    await row.getByText('记录时间，来源需核对', {exact: true}).waitFor()
    await openInbox(page)
    await dialog.getByText('上次记录的日期，来源需核对', {exact: false}).waitFor()
    await button(dialog, '关闭截止提醒').click()

    await button(row, '重新核对截止时间').click()
    await editor.getByText(/申请版本 2/).waitFor()
    await approve.check()
    const replacement = {...evidence, checked_at: state.now.toISOString(),
      evidence_id: '10000000-0000-4000-8000-000000000022', excerpt: 'Synthetic revised deadline: 21:30 on 21 November, Asia/Shanghai.'}
    state.sources.set(unknownId, replacement)
    state.apps.find(app => app.application_id === unknownId).version++
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted: true})))
    await row.getByText('来源变化，需复核', {exact: true}).waitFor()
    await submit.click()
    await editor.getByRole('alert').filter({hasText: '读取最新申请'}).waitFor()
    assert.equal(state.writes.at(-1).body.expected_version, 2)
    await button(editor, '读取最新申请').click()
    await editor.getByText(/申请版本 3/).waitFor()
    await enterSource(replacement, '2026-11-21', '21:30')
    await submit.click()
    await row.locator('time[datetime="2026-11-21T21:30:00+08:00"]').waitFor()
    await row.getByText('21:30 Asia/Shanghai', {exact: true}).waitFor()
    assert.equal(state.writes.at(-1).body.expected_version, 3)
    await openInbox(page)
    await dialog.locator('time[datetime="2026-11-21T21:30:00+08:00"]').waitFor()
  })
})

test('two tabs preserve independent settings fields and save quiet hours as a pair', options, async () => {
  const state = fixture()
  state.settings = {timezone: 'UTC', quiet_hours_start: '22:00', quiet_hours_end: '07:00', urgent_override: false}
  await visit(state, async tabA => {
    const tabB = await tabA.context().newPage()
    tabB.setDefaultTimeout(6000)
    await tabB.goto(origin)
    state.frozenSettings.set(tabB, {...state.settings})
    const first = await openInbox(tabA)
    const second = await openInbox(tabB)
    for (const dialog of [first, second]) await dialog.getByText('提醒设置', {exact: true}).click()
    async function save(dialog) {
      await button(dialog, '保存提醒设置').click()
      await dialog.getByText('提醒设置已保存。', {exact: true}).waitFor()
    }
    await first.getByLabel('提醒时区').fill('Asia/Shanghai')
    await save(first)
    assert.equal(await second.getByLabel('提醒时区').inputValue(), 'UTC')
    await second.getByRole('checkbox', {name: '在免打扰时段显示紧急提醒'}).check()
    await save(second)
    assert.deepEqual(state.writes.slice(-2).map(row => row.body), [
      {timezone: 'Asia/Shanghai'}, {urgent_override: true},
    ])
    await second.getByLabel('开始时间').fill('21:00')
    await save(second)
    assert.deepEqual(state.writes.at(-1).body, {quiet_hours_start: '21:00', quiet_hours_end: '07:00'})
    state.frozenSettings.delete(tabB)
    await tabB.reload()
    const reopened = await openInbox(tabB)
    await reopened.getByText('提醒设置', {exact: true}).click()
    assert.equal(await reopened.getByLabel('提醒时区').inputValue(), 'Asia/Shanghai')
    assert.equal(await reopened.getByLabel('开始时间').inputValue(), '21:00')
    assert.equal(await reopened.getByLabel('结束时间').inputValue(), '07:00')
    assert.equal(await reopened.getByRole('checkbox', {name: '在免打扰时段显示紧急提醒'}).isChecked(), true)
  })
})

test('inbox replaces earlier thresholds and opens the exact Plan record while retaining date semantics', options, async () => {
  const state = fixture()
  state.notices = [reminder('at-seven')]
  await visit(state, async page => {
    await button(page.getByRole('navigation', {name: '主导航'}), '查看我的申请').click()
    await page.getByRole('combobox', {name: '选择申请'}).selectOption(earlierId)
    await heading(page, '合成甲申请 · Synthetic degree').waitFor()
    let dialog = await openInbox(page)
    await dialog.getByText('还有 7 天', {exact: false}).waitFor()
    const dateTime = await dialog.locator('time').textContent()
    assert.match(dateTime, /2026年11月26日.*12:30.*Asia\/Shanghai/u)
    assert.equal(await dialog.getByRole('link', {name: '日期来源'}).getAttribute('href'), source)
    assert.equal(await noticeList(dialog).getByRole('listitem').count(), 1)
    await button(dialog, '查看计划：合成乙申请').click()
    await dialog.waitFor({state: 'hidden'})
    await heading(page, '申请计划').waitFor()
    await page.locator('.plan-row[data-selected="true"]').getByRole('heading', {name: '合成乙申请'}).waitFor()
    assert.deepEqual(await page.locator('.plan-row h2').allTextContents(),
      ['合成乙申请', '合成甲申请', '合成复核申请', '合成未知日期申请'])
    await page.getByText('来源变化，需复核', {exact: true}).waitFor()
    await page.getByText('日期待核对', {exact: true}).waitFor()

    for (const days of [3, 1, 0, -1]) {
      // The server returns a different current event as the deadline approaches.
      state.now = new Date(Date.UTC(2026, 10, 23 - days, 0))
      await page.clock.setFixedTime(state.now)
      state.notices = [reminder(`reminder-${days}`, {
        due_at: '2026-11-23T09:30:00+08:00', days_remaining: days,
        kind: days >= 0 ? 'deadline_due' : 'deadline_overdue',
      })]
      dialog = await openInbox(page)
      const status = days === -1 ? '已过记录的截止时间' : days === 0 ? '今天截止' : `还有 ${days} 天`
      await dialog.getByText(status, {exact: false}).waitFor()
      assert.equal(await noticeList(dialog).getByRole('listitem').count(), 1)
      await dialog.locator('time[datetime="2026-11-23T09:30:00+08:00"]').waitFor()
      assert.equal(await dialog.getByText(/合成复核申请|合成未知日期申请/).count(), 0)
      await button(dialog, '关闭截止提醒').click()
    }

    state.notices = [] // A source changed and the former deadline is under review.
    dialog = await openInbox(page)
    await expectEmptyInbox(dialog)
    assert.equal(await dialog.getByText('合成乙申请', {exact: true}).count(), 0)
  })
})

test('saved funding watch, read and dismiss survive reopening the browser context', options, async () => {
  const state = fixture()
  state.settings.timezone = 'America/Los_Angeles'
  state.savedNotice = reminder('saved-open', {
    application_id: null, saved_id: awardId, kind: 'opportunity_opened',
    due_at: '2026-11-18', title: state.award.name, days_remaining: 0,
  })
  await visit(state, async page => {
    await button(page.getByRole('navigation', {name: '主导航'}), '打开收藏').click()
    await button(page.getByRole('region', {name: '收藏列表'}), state.award.name).click()
    const watch = button(page, '日期提醒')
    await watch.waitFor()
    assert.equal(await watch.getAttribute('aria-pressed'), 'false')
    await watch.click()
    await page.getByRole('button', {name: '日期提醒', pressed: true, exact: true}).waitFor()
    assert.deepEqual(state.writes.at(-1), {path: `${paths}/watch/${awardId}`, body: {watch: true}})
    await button(page, '关闭奖学金详情').click()
    const dialog = await openInbox(page)
    await dialog.getByText('已到记录的开放日期 · 未读', {exact: true}).waitFor()
    await dialog.getByText('具体时间和时区未确认', {exact: false}).waitFor()
    assert.equal(await dialog.locator('time').textContent(), '2026-11-18')
    await button(dialog, '标为已读').click()
    await dialog.getByText('已到记录的开放日期 · 已读', {exact: true}).waitFor()
    assert.deepEqual(state.writes.at(-1), {path: `${paths}/saved-open`, body: {action: 'read'}})
    await button(dialog, '查看收藏：合成独立资助').click()
    await heading(page, '合成独立资助').waitFor()
    await button(page, '开始准备这项资助').waitFor()
    assert.equal(await button(page, '日期提醒').getAttribute('aria-pressed'), 'true')
  })

  await visit(state, async page => {
    const dialog = await openInbox(page)
    await dialog.getByText('已到记录的开放日期 · 已读', {exact: true}).waitFor()
    await button(dialog, '移除此提醒').click()
    await expectEmptyInbox(dialog)
    assert.deepEqual(state.writes.at(-1), {path: `${paths}/saved-open`, body: {action: 'dismiss'}})
    await page.reload()
    const reopened = await openInbox(page)
    await expectEmptyInbox(reopened)
    await button(reopened, '关闭截止提醒').click()

    state.now = new Date('2026-11-20T16:30:00Z')
    await page.clock.setFixedTime(state.now)
    state.savedNotice = {...state.savedNotice, id: 'saved-closed', kind: 'opportunity_closed', due_at: '2026-11-19', days_remaining: -1}
    await openInbox(page)
    await reopened.getByText('已过本轮截止日期 · 未读', {exact: true}).waitFor()
    assert.equal(await noticeList(reopened).getByRole('listitem').count(), 1)
    await button(reopened, '关闭截止提醒').click()
    await button(page.getByRole('navigation', {name: '主导航'}), '打开收藏').click()
    await button(page.getByRole('region', {name: '收藏列表'}), state.award.name).click()
    const watch = page.getByRole('button', {name: '日期提醒', pressed: true, exact: true})
    await watch.click()
    await page.getByRole('button', {name: '日期提醒', pressed: false, exact: true}).waitFor()
    assert.deepEqual(state.writes.at(-1), {path: `${paths}/watch/${awardId}`, body: {watch: false}})
    await button(page, '关闭奖学金详情').click()
    await openInbox(page)
    await expectEmptyInbox(reopened)
  })
})

test('active funding reminders open the Explore checklist without a Saved entry', options, async () => {
  const state = fixture()
  state.awardSaved = false
  state.fundingRecord = {
    funding_preparation_id: '10000000-0000-4000-8000-000000000005',
    revision: 1, snapshot: state.award, handoff_url: source, reviewed_requirement_ids: [],
  }
  state.notices = [reminder('funding-due', {
    application_id: null, funding_opportunity_id: awardId, title: state.award.name, event: 'funding_application',
    due_at: '2026-11-19', days_remaining: 0, source_calendar_timezone: null,
  })]
  await visit(state, async page => {
    const dialog = await openInbox(page)
    await dialog.getByText('资助申请 · 截止提醒 · 未读', {exact: true}).waitFor()
    await dialog.getByText('具体时间和时区未确认', {exact: false}).waitFor()
    assert.equal(await dialog.getByText('今天截止', {exact: false}).count(), 0)
    await button(dialog, '查看资助准备：合成独立资助').click()
    await dialog.waitFor({state: 'hidden'})
    await page.getByRole('main', {name: '探索', exact: true}).waitFor()
    await heading(page, state.award.name).waitFor()
    const panel = page.getByRole('region', {name: '资助申请准备'})
    await panel.getByText('准备记录编号', {exact: false}).waitFor()
    assert.equal(await panel.locator('code').textContent(), state.fundingRecord.funding_preparation_id)
    await button(panel, '打开官方申请公告（新标签页）').waitFor()
    assert.deepEqual(state.writes, [])
  })
})

test('last-recorded source dates are actionable without asserting a current deadline', options, async () => {
  const state = fixture()
  const past = '2026-11-18T03:00:00Z'
  state.rows[1] = plan(state.apps[2], past, false, true)
  state.notices = [reminder('source-review', {kind: 'source_review', days_remaining: null, due_at: past})]
  state.savedNotice = reminder('funding-source-review', {
    application_id: null, saved_id: awardId, kind: 'source_review', event: 'funding_application',
    due_at: '2027-02-28', title: state.award.name, days_remaining: null,
  })
  state.watched.add(awardId)
  await visit(state, async page => {
    await page.getByRole('button', {name: '截止提醒，2 条未读', exact: true}).waitFor()
    const dialog = await openInbox(page)
    const items = noticeList(dialog).getByRole('listitem')
    const app = items.filter({hasText: '合成乙申请'})
    const funding = items.filter({hasText: state.award.name})
    await app.getByText('上次记录的日期，来源需核对 · 未读', {exact: true}).waitFor()
    await funding.getByText('资助申请 · 上次记录的日期，来源需核对 · 未读', {exact: true}).waitFor()
    assert.equal(await funding.locator('time').textContent(), '2027-02-28')
    assert.equal(await app.getByRole('link', {name: '核对日期来源'}).getAttribute('href'), source)
    assert.equal(await noticeList(dialog).getByText(/还有|已过|今天截止|已到记录的开放/).count(), 0)
    await button(dialog, '查看计划：合成乙申请').click()
    const selected = page.locator('.plan-row[data-selected="true"]')
    await selected.getByText('记录时间，来源需核对', {exact: true}).waitFor()
    assert.equal(await selected.getByText(/已过|已确认时间/).count(), 0)
  })
})

test('quiet previews stay generic; device time zone and opt-in are saved and restored', options, async () => {
  const state = fixture()
  Object.assign(state.settings, {quiet_hours_start: '22:00', quiet_hours_end: '07:00'})
  state.notices = [reminder('routine'), reminder('urgent', {
    application_id: earlierId, title: '合成甲申请', days_remaining: 1, due_at: '2026-11-20T15:00:00Z',
  })]
  await visit(state, async page => {
    assert.equal(await bell(page).getAttribute('aria-label'), '截止提醒')
    const dialog = await openInbox(page)
    await dialog.getByText('2 条未读 · 当前为免打扰时段', {exact: true}).waitFor()
    await dialog.getByText('提醒设置', {exact: true}).click()
    const urgent = dialog.getByRole('checkbox', {name: '在免打扰时段显示紧急提醒'})
    assert.equal(await urgent.isChecked(), false)
    await dialog.getByLabel('结束时间').fill('22:00')
    await button(dialog, '保存提醒设置').click()
    await dialog.getByRole('alert').filter({hasText: /^开始时间和结束时间必须不同。$/}).waitFor()
    assert.deepEqual(state.writes, [])
    await dialog.getByLabel('结束时间').fill('07:00')
    await urgent.check()
    await button(dialog, '保存提醒设置').click()
    await dialog.getByText('提醒设置已保存。', {exact: true}).waitFor()
    await button(dialog, '关闭截止提醒').click()
    assert.equal(await bell(page).getAttribute('aria-label'), '截止提醒，1 条未读')
    assert.equal(await bell(page).getAttribute('title'), '截止提醒，1 条未读')

    await openInbox(page)
    await dialog.getByText('提醒设置', {exact: true}).click()
    await button(dialog, '使用设备时区').click()
    assert.equal(await dialog.getByLabel('提醒时区').inputValue(), 'America/Los_Angeles')
    await dialog.getByRole('checkbox', {name: '启用免打扰时段'}).uncheck()
    await button(dialog, '保存提醒设置').click()
    await dialog.getByText('提醒设置已保存。', {exact: true}).waitFor()
    assert.deepEqual(state.settings, {
      timezone: 'America/Los_Angeles', quiet_hours_start: null, quiet_hours_end: null, urgent_override: true,
    })
  })

  await visit(state, async page => {
    await page.getByRole('button', {name: '截止提醒，2 条未读', exact: true}).waitFor()
    const dialog = await openInbox(page)
    await dialog.getByText('提醒设置', {exact: true}).click()
    assert.equal(await dialog.getByLabel('提醒时区').inputValue(), 'America/Los_Angeles')
    assert.equal(await dialog.getByRole('checkbox', {name: '启用免打扰时段'}).isChecked(), false)
    assert.equal(await dialog.getByRole('checkbox', {name: '在免打扰时段显示紧急提醒'}).isChecked(), true)
  })
})

test('320px keyboard inbox recovers from read and obsolete-event errors to the empty state', options, async () => {
  const state = fixture()
  state.failRead = true
  await visit(state, async page => {
    await bell(page).focus()
    await page.keyboard.press('Enter')
    const dialog = inboxDialog(page)
    await dialog.getByRole('alert').filter({hasText: /^暂时无法读取截止提醒。$/}).waitFor()
    assert.equal(await heading(dialog, '截止提醒').evaluate(node => document.activeElement === node), true)
    const bounds = await dialog.boundingBox()
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 320)
    state.failRead = false
    state.notices = [reminder('obsolete')]
    await button(dialog, '重新读取提醒').click()
    await noticeList(dialog).getByRole('listitem').filter({hasText: '合成乙申请'}).waitFor()
    state.obsoleteWrite = true
    await button(dialog, '移除此提醒').click()
    await dialog.getByRole('alert').filter({hasText: /^提醒可能已更新。请查看最新提醒后重试。$/}).waitFor()
    await expectEmptyInbox(dialog)
    await page.keyboard.press('Escape')
    await dialog.waitFor({state: 'hidden'})
    assert.equal(await bell(page).evaluate(node => document.activeElement === node), true)
  }, {width: 320, height: 700})
})

test('desktop inbox scrolls its list while Close and Settings remain visible', options, async () => {
  const state = fixture()
  state.notices = Array.from({length: 20}, (_, index) => reminder(`long-${index}`, {title: `Synthetic reminder ${index + 1}`}))
  await visit(state, async page => {
    const dialog = await openInbox(page)
    const close = button(dialog, '关闭截止提醒')
    const settings = dialog.getByText('提醒设置', {exact: true})
    const headerBefore = await close.boundingBox()
    const settingsBefore = await settings.boundingBox()
    await noticeList(dialog).getByRole('listitem').last().scrollIntoViewIfNeeded()
    assert.deepEqual(await close.boundingBox(), headerBefore)
    assert.deepEqual(await settings.boundingBox(), settingsBefore)
    assert(await close.isVisible())
    assert(await settings.isVisible())
    await settings.click()
    const save = button(dialog, '保存提醒设置')
    assert.equal(await save.isEnabled(), false)
    await dialog.getByText('当前设置已保存，修改后可保存。', {exact: true}).waitFor()
    await dialog.getByLabel('提醒时区').fill('Europe/London')
    assert.equal(await save.isEnabled(), true)
    await save.click()
    await dialog.getByText('提醒设置已保存。', {exact: true}).waitFor()
    assert.equal(await save.isEnabled(), false)
  })
})

test('empty desktop reminders link directly to Saved watches and the application Plan', options, async () => {
  const state = fixture()
  await visit(state, async page => {
    let dialog = await openInbox(page)
    await button(dialog, '去收藏开启提醒').click()
    await dialog.waitFor({state: 'hidden'})
    await page.getByRole('main', {name: '收藏', exact: true}).waitFor()
    dialog = await openInbox(page)
    await button(dialog, '去申请计划核对日期').click()
    await dialog.waitFor({state: 'hidden'})
    await heading(page, '申请计划').waitFor()
  })
})

for (const language of ['en', 'zh-CN']) for (const width of [320, 1280]) {
  const en = language === 'en'
  const viewport = {width, height: 800}

  test(`HIT reminder opens the provisional funding date without guessing a time · ${language} ${width}`, options, async () => {
    const state = fixture(language)
    const title = 'HIT Scholarship'
    const date = '2027-04-20'
    const funding = application(laterId, 'Harbin Institute of Technology')
    funding.draft.application_kind = 'scholarship'
    state.apps = [funding]
    state.rows = [{
      ...plan(funding, null, false, true), application_kind: 'scholarship', scholarship_name: title,
      provisional_date: date, deadline_source: source,
    }]
    state.sources.set(laterId, {
      evidence_id: '10000000-0000-4000-8000-000000000033', url: source,
      checked_at: clock, excerpt: 'HIT Scholarship · 20 April 2027', mode: 'fixture',
    })
    state.notices = [reminder('verify', {
      title, event: 'funding_application', kind: 'source_review', provisional: true, days_remaining: null, due_at: date,
    })]

    await visit(state, async page => {
      const dialog = await openInbox(page, language)
      const item = noticeList(dialog, language).getByRole('listitem')
      await item.getByText(en
        ? 'Funding application · Provisional date · Verify the time and time zone with HIT · Unread'
        : '资助申请 · 日期待核实 · 请向哈工大确认具体时间和时区 · 未读', {exact: true}).waitFor()
      assert.equal(await item.locator('time').textContent(), date)
      await item.getByText(en ? 'Exact time and time zone unconfirmed' : '具体时间和时区未确认').waitFor()
      assert.equal(await item.getByText(/days? left|Due today|还有|今天截止/).count(), 0)
      assert.equal(await item.getByRole('link', {name: en ? 'Check date source' : '核对日期来源'}).getAttribute('href'), source)
      assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth))
      await button(item, en ? 'View plan: HIT Scholarship' : '查看计划：HIT Scholarship').click()
      await dialog.waitFor({state: 'hidden'})
      const current = page.locator('.plan-row[data-selected="true"]')
      await current.getByText(date, {exact: true}).waitFor()
      await button(current, en ? 'Check this date' : '核对日期').click()
      const form = current.getByRole('form')
      await form.getByText('HIT Scholarship · 20 April 2027', {exact: true}).waitFor()
      assert.equal(await form.locator('input[type="date"]').inputValue(), date)
      assert.ok(await form.locator('input[type="date"]').evaluate(node => node.readOnly))
      assert.equal(await form.locator('input[type="time"]').inputValue(), '')
      assert.equal(await form.getByLabel(en ? 'Source time zone' : '来源时区', {exact: true}).inputValue(), '')
      assert.ok(await form.locator('button[type="submit"]').isDisabled())
      await button(form, en ? 'Leave unconfirmed' : '暂不确认').click()
      await form.waitFor({state: 'hidden'})
      assert.deepEqual(state.writes, [])
    }, viewport)
  })

  test(`Opening, past and one-day reminders retain their date precision · ${language} ${width}`, options, async () => {
    const state = fixture(language)
    const watched = {application_id: null, saved_id: awardId, event: 'funding_application'}
    state.watched.add(awardId)
    state.notices = [
      reminder('opening', {...watched, title: 'Opening', kind: 'opportunity_opened', due_at: '2026-11-19', days_remaining: 0}),
      reminder('closed', {...watched, title: 'Closed', kind: 'opportunity_closed', due_at: '2026-11-18', days_remaining: -1}),
      reminder('passed', {application_id: earlierId, title: 'Passed', kind: 'deadline_overdue', due_at: '2026-11-18T08:00:00Z', days_remaining: -1}),
      reminder('approximate', {...watched, title: 'Approximate', due_at: '2026-11-20', days_remaining: 1}),
      reminder('calendar', {...watched, title: 'Calendar', due_at: '2026-11-20', days_remaining: 1,
        source_calendar_timezone: 'Asia/Shanghai'}),
      reminder('exact', {title: 'Exact', due_at: '2026-11-20T14:00:00+08:00', days_remaining: 1}),
    ]
    await visit(state, async page => {
      const dialog = await openInbox(page, language)
      const items = noticeList(dialog, language).getByRole('listitem')
      await items.first().waitFor()
      assert.equal(await items.count(), state.notices.length)
      const row = title => items.filter({has: heading(page, title)})
      const unread = en ? 'Unread' : '未读'
      const prefix = en ? 'Funding application · ' : '资助申请 · '
      for (const [title, status] of [
        ['Opening', prefix + (en ? 'Recorded opening date reached' : '已到记录的开放日期')],
        ['Closed', prefix + (en ? 'This round’s deadline has passed' : '已过本轮截止日期')],
        ['Passed', en ? 'Recorded deadline passed' : '已过记录的截止时间'],
      ]) {
        await row(title).getByText(`${status} · ${unread}`, {exact: true}).waitFor()
        assert.equal(await row(title).getByText(/days? left|Due today|还有|今天截止/).count(), 0)
      }
      await row('Approximate').getByText(en
        ? '2026-11-20 · About 1 day until the recorded deadline · Exact time and time zone unconfirmed'
        : '2026-11-20 · 距记录的截止日期约 1 天 · 具体时间和时区未确认', {exact: true}).waitFor()
      await row('Calendar').getByText(en
        ? '2026-11-20 · 1 day until the recorded deadline · Exact time unconfirmed · Source time zone Asia/Shanghai'
        : '2026-11-20 · 距记录的截止日期还有 1 天 · 具体时间未确认 · 来源时区 Asia/Shanghai', {exact: true}).waitFor()
      await row('Exact').getByText(en ? '1 day left' : '还有 1 天').waitFor()
      assert.deepEqual(state.writes, [])
    }, viewport)
  })
}
