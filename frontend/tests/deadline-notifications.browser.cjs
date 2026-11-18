const assert = require('node:assert/strict')
const {after, before, test} = require('node:test')
const {chromium} = require('playwright')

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
  return {application_id, version: 1, draft: {target, next_action, requirements: [], scholarships: [], evidence: [], source_gaps: []}}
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

function fixture() {
  const award = {
    opportunity_id: awardId, university_id: null, kind: 'scholarship', name: '合成独立资助',
    target: {institution: '合成资助机构', programme: 'Synthetic scholarship', candidate_url: source, intake: '2027'},
    mode: 'fixture', fees: [], evidence: [], unknowns: [],
    catalogue: {scope: 'multi_university', subject: 'Data', checked_at: '2026-11-18', funding_state: 'unknown', funding_ids: [],
      programme_ids: [], requirements: [], costs: [], application_method: '官方申请', coverage_note: '', deadline: null},
  }
  const earlier = application(earlierId, '合成甲申请')
  const later = application(laterId, '合成乙申请')
  const review = application(reviewId, '合成复核申请')
  const unknown = application(unknownId, '合成未知日期申请')
  return {
    now: new Date(clock),
    settings: {timezone: 'Asia/Shanghai', quiet_hours_start: null, quiet_hours_end: null, urgent_override: false},
    watched: new Set(), dispositions: new Map(), writes: [], unexpected: [],
    notices: [], savedNotice: null, failRead: false, obsoleteWrite: false,
    apps: [earlier, review, later, unknown],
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
  const items = state.notices.concat(state.savedNotice && state.watched.has(awardId) ? [state.savedNotice] : [])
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
    if (path === paths) return state.failRead ? failure(503, 'offline') : success(inbox(state))
    if (path === '/api/bootstrap') return success({mode: 'fixture', route: 'fixture', csrf: 'deadline-fixture-csrf'})
    if (path === '/api/applications') return success(state.apps)
    if (path === '/api/plan') return success(state.rows)
    if (path.startsWith('/api/applications/')) {
      const selected = state.apps.find(app => path === `/api/applications/${app.application_id}`)
      if (selected) return success({
        application: selected, documents: [],
        status: {next_action: selected.draft.next_action, progress: '', blockers: [], unknowns: []},
      })
    }
    if (['/api/chats', '/api/documents', '/api/catalogue/universities'].includes(path)) return success([])
    if (path === '/api/settings/ai') return success({version: 1, route: 'fixture', choices: []})
    if (path === '/api/catalogue') return success({entries: [state.award], preparation_by_id: {}, next_offset: null})
    if (path === '/api/saved') return success(state.awardSaved ? [{
      opportunity_id: awardId, snapshot: state.award, current: state.award, revision: 1, note: '', status: 'current', stale: false,
    }] : [])
    if (path === `/api/funding-preparations/${awardId}`) return success({record: state.fundingRecord, available: true, source_status: 'current', handoff_url: state.fundingRecord?.handoff_url ?? null})
  }
  state.unexpected.push(`${method} ${path}`)
  return failure(404, 'unhandled_synthetic_endpoint')
}

async function visit(state, run, viewport = {width: 1280, height: 900}) {
  const context = await browser.newContext({viewport, timezoneId: 'America/Los_Angeles', serviceWorkers: 'block'})
  const errors = []
  try {
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      return url.pathname.startsWith('/api/') ? serveApi(route, state) : route.continue()
    })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(6000)
    await page.clock.setFixedTime(state.now)
    await page.goto(origin)
    await page.getByText('离线样例', {exact: true}).waitFor()
    await run(page)
    assert.deepEqual(state.unexpected, [])
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
}

const button = (scope, name) => scope.getByRole('button', {name, exact: true})
const heading = (scope, name) => scope.getByRole('heading', {name, exact: true})
const bell = page => page.getByRole('button', {name: /^截止提醒(?:，\d+ 条未读)?$/})
const inboxDialog = page => page.getByRole('dialog', {name: '截止提醒'})
const noticeList = scope => scope.getByRole('list', {name: '提醒列表'})

async function openInbox(page) {
  await bell(page).click()
  const dialog = inboxDialog(page)
  await dialog.waitFor()
  return dialog
}

test('inbox replaces earlier thresholds and opens the exact Plan record while retaining date semantics', options, async () => {
  const state = fixture()
  state.notices = [reminder('at-seven')]
  await visit(state, async page => {
    await button(page.getByRole('navigation', {name: '主导航'}), '申请').click()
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
    await heading(page, '我的计划').waitFor()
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
    await dialog.getByText('目前没有截止提醒。', {exact: false}).waitFor()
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
    await button(page.getByRole('navigation', {name: '主导航'}), '收藏').click()
    await button(page, '查看详情').click()
    const watch = button(page, '日期提醒')
    await watch.waitFor()
    assert.equal(await watch.getAttribute('aria-pressed'), 'false')
    await watch.click()
    await page.getByRole('button', {name: '日期提醒', pressed: true, exact: true}).waitFor()
    assert.deepEqual(state.writes.at(-1), {path: `${paths}/watch/${awardId}`, body: {watch: true}})
    await button(page, '返回列表').click()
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
    await dialog.getByText('目前没有截止提醒。', {exact: false}).waitFor()
    assert.deepEqual(state.writes.at(-1), {path: `${paths}/saved-open`, body: {action: 'dismiss'}})
    await page.reload()
    const reopened = await openInbox(page)
    await reopened.getByText('目前没有截止提醒。', {exact: false}).waitFor()
    await button(reopened, '关闭截止提醒').click()

    state.now = new Date('2026-11-20T16:30:00Z')
    await page.clock.setFixedTime(state.now)
    state.savedNotice = {...state.savedNotice, id: 'saved-closed', kind: 'opportunity_closed', due_at: '2026-11-19', days_remaining: -1}
    await openInbox(page)
    await reopened.getByText('已过本轮截止日期 · 未读', {exact: true}).waitFor()
    assert.equal(await noticeList(reopened).getByRole('listitem').count(), 1)
    await button(reopened, '关闭截止提醒').click()
    await button(page.getByRole('navigation', {name: '主导航'}), '收藏').click()
    await button(page, '查看详情').click()
    const watch = page.getByRole('button', {name: '日期提醒', pressed: true, exact: true})
    await watch.click()
    await page.getByRole('button', {name: '日期提醒', pressed: false, exact: true}).waitFor()
    assert.deepEqual(state.writes.at(-1), {path: `${paths}/watch/${awardId}`, body: {watch: false}})
    await openInbox(page)
    await reopened.getByText('目前没有截止提醒。', {exact: false}).waitFor()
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
    await heading(page, '大学与资助').waitFor()
    await heading(page, state.award.name).waitFor()
    const panel = page.getByRole('region', {name: '资助申请准备'})
    await panel.getByText('准备记录编号', {exact: false}).waitFor()
    assert.equal(await panel.locator('code').textContent(), state.fundingRecord.funding_preparation_id)
    await panel.getByRole('link', {name: '打开官方申请公告（新标签页）'}).waitFor()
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
    await dialog.getByRole('alert').getByText('开始时间和结束时间必须不同。').waitFor()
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
    await dialog.getByRole('alert').getByText('暂时无法读取截止提醒。').waitFor()
    assert.equal(await heading(dialog, '截止提醒').evaluate(node => document.activeElement === node), true)
    const bounds = await dialog.boundingBox()
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 320)
    state.failRead = false
    state.notices = [reminder('obsolete')]
    await button(dialog, '重新读取提醒').click()
    await noticeList(dialog).getByRole('listitem').filter({hasText: '合成乙申请'}).waitFor()
    state.obsoleteWrite = true
    await button(dialog, '移除此提醒').click()
    await dialog.getByRole('alert').getByText('提醒可能已更新。', {exact: false}).waitFor()
    await dialog.getByText('目前没有截止提醒。', {exact: false}).waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({state: 'hidden'})
    assert.equal(await bell(page).evaluate(node => document.activeElement === node), true)
  }, {width: 320, height: 700})
})
