const {openRecord} = require('./catalogue-navigation.cjs')
const {chinese} = require('./academic-labels.cjs')
const assert = require('node:assert/strict')
const {test, before, after} = require('node:test')
const {spawn} = require('node:child_process')
const {randomUUID} = require('node:crypto')
const path = require('node:path')
const {chromium} = require('playwright')

// Dedicated fixture API/frontend without a continuous worker. Tests advance the
// actual durable worker explicitly, so queued/reload/cancel checks are deterministic.
const origin = process.env.JINGDONG_QA_URL
const workspace = process.env.JINGDONG_QA_WORKSPACE
if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !workspace?.startsWith('/tmp/lumio-research-browser-')) {
  throw new Error('Use an isolated loopback fixture server and /tmp/lumio-research-browser-* workspace.')
}
const root = path.resolve(__dirname, '../..')
const programme = 'https://www.manchester.ac.uk/study/undergraduate/courses/2027/00558/bsc-computer-science-and-mathematics/'
let browser
before(async () => {browser = await chromium.launch({headless:true})})
after(async () => {await browser?.close()})

async function read(page, suffix) {
  const response = await page.request.get(`${origin}/api${suffix}`, {maxRedirects:0})
  const result = await response.json()
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.data
}
async function fixturePage(run) {
  const context = await browser.newContext({viewport:{width:1440,height:1000}, serviceWorkers:'block'})
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.fallback() : route.abort())
  const page = await context.newPage()
  try {
    assert.equal((await read(page, '/bootstrap')).mode, 'fixture')
    await page.goto(origin)
    await page.getByRole('button', {name:'申请',exact:true}).click()
    await page.locator('.manual-research > summary').click()
    await page.getByRole('button', {name:'创建准备对话',exact:true}).click()
    await page.waitForFunction(() => Boolean(sessionStorage.getItem('jingdong-chat-id')))
    await page.locator('input[type=url]').fill(programme)
    await run(page)
  } finally {
    try {
      await page.unrouteAll({behavior:'wait'})
    } finally {
      // Keep context-level loopback enforcement active until the page closes.
      try {await page.close()}
      finally {
        try {await context.unrouteAll({behavior:'wait'})}
        finally {await context.close()}
      }
    }
  }
}
async function enqueue(page, intake = '') {
  await page.getByLabel('入学时间', {exact:true}).fill(intake)
  const response = page.waitForResponse(r => r.request().method() === 'POST' && /\/research-jobs$/.test(r.url()))
  await page.getByRole('button', {name:'研究项目要求'}).click()
  const receipt = await (await response).json()
  assert.equal(receipt.ok, true, JSON.stringify(receipt.error))
  assert.equal(receipt.data.state, 'queued')
  await page.locator(`.research-result[data-job-id="${receipt.data.job_id}"]`).waitFor()
  return receipt.data
}
async function workerOnce() {
  await new Promise((resolve, reject) => {
    const child = spawn(path.join(root,'.venv/bin/python'), ['-c','from study_abroad.clients.terminal.cli import main; main()', 'research-worker','--workspace',workspace,'--once'], {
      cwd:root, env:{...process.env,PYTHONPATH:path.join(root,'src')}, stdio:['ignore','pipe','pipe'], timeout:20000,
    })
    let output = ''
    child.stdout.on('data', value => {output += value})
    child.stderr.on('data', value => {output += value})
    child.on('error', reject)
    child.on('close', code => code === 0 ? resolve() : reject(new Error(`Worker exited ${code}: ${output}`)))
  })
}

test('JOB-01/02 worker results wait for matching chat context, then answer and save on the first explicit clicks', {timeout:60000}, async t => fixturePage(async page => {
  const before = await read(page, '/applications')
  const first = await enqueue(page)
  await page.reload()
  await page.getByRole('button', {name:'探索',exact:true}).click()
  await page.locator('summary').filter({hasText: /^保留的项目研究/}).click()
  await page.locator(`.research-result[data-job-id="${first.job_id}"][data-job-state="queued"]`).waitFor()
  assert.equal((await read(page, `/chats/${first.chat_id}/research-jobs/${first.job_id}`)).state, 'queued', 'reads must not dispatch')
  const chatPath = `/chats/${first.chat_id}`
  const chatUrl = `${origin}/api${chatPath}`
  let staleChat = await read(page, chatPath)
  await page.route(chatUrl, route => staleChat ? route.fulfill({json:{ok:true,data:staleChat}}) : route.fallback())
  async function exposeLaggingSummary() {
    const current = await read(page, chatPath)
    const {context_revision, workflow_summary} = staleChat
    assert.notEqual(context_revision, current.context_revision)
    // Use the real updated workflow list with the prior active summary and token.
    staleChat = {...current, workflow_summary, context_revision}
    const {workflow_id, workflow_revision} = current.workflow_summary
    const polled = page.waitForResponse(async response => {
      if (response.url() !== chatUrl || !response.ok()) return false
      const {data} = await response.json()
      return data.context_revision === context_revision && data.workflows.some(workflow =>
        workflow.workflow_id === workflow_id && workflow.workflow_revision === workflow_revision)
    })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await polled
    return current
  }
  const answers = []
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith(`/${first.job_id}/answer`)) answers.push(request.postDataJSON())
  })
  await workerOnce()
  const result = page.locator('.research-result')
  const input = result.locator('input')
  const confirmAnswer = result.getByRole('button', {name:'确认回答',exact:true})
  const currentChat = await exposeLaggingSummary()
  await confirmAnswer.waitFor()
  const waiting = await read(page, `${chatPath}/research-jobs/${first.job_id}`)
  assert.equal(currentChat.workflow_summary.workflow_revision, waiting.workflow_revision)
  assert.equal(currentChat.workflow_summary.pending_clarification.question_revision, waiting.clarification.question_revision)
  assert.equal(await confirmAnswer.isDisabled(), true)
  await input.fill('September 2027')
  await input.press('Enter')
  staleChat = null
  await confirmAnswer.and(page.locator('button:enabled')).waitFor()
  assert.deepEqual(answers, [], 'refresh must not submit the typed answer')
  assert.equal(await input.inputValue(), 'September 2027')
  const [answerResponse] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/${first.job_id}/answer`)),
    confirmAnswer.click(),
  ])
  const answerReceipt = await answerResponse.json()
  assert.equal(answerReceipt.ok, true, JSON.stringify(answerReceipt.error))
  assert.equal(answers.length, 1)
  assert.equal(answers[0].expected_context, currentChat.context_revision)
  assert.equal(answers[0].expected_attempt, waiting.attempts)
  assert.equal(answers[0].workflow_revision, waiting.workflow_revision)
  assert.equal(answers[0].question_revision, waiting.clarification.question_revision)
  const continuation = answerReceipt.data
  assert.equal(continuation.state, 'queued')
  assert.notEqual(continuation.job_id, first.job_id)
  assert.equal(continuation.workflow_id, first.workflow_id)
  assert.equal((await read(page,'/applications')).length, before.length)
  staleChat = await read(page, chatPath)
  await workerOnce()
  await exposeLaggingSummary()
  const confirmSave = result.getByRole('button', {name:'确认保存申请',exact:true})
  await confirmSave.waitFor()
  assert.equal(await confirmSave.isDisabled(), true)
  staleChat = null
  await page.unrouteAll({behavior:'wait'})
  await page.reload()
  await page.getByRole('button', {name:'探索',exact:true}).click()
  await page.locator('summary').filter({hasText: /^保留的项目研究/}).click()
  await page.locator(`.research-result[data-job-id="${continuation.job_id}"][data-job-state="completed"]`).waitFor()
  assert.equal(await result.locator('.research-status [role=status]').textContent(), '研究预览 · 待确认保存')
  await page.screenshot({path:'/tmp/lumio-research-preview-final.png'})
  assert.equal((await read(page,'/applications')).length, before.length, 'completed preview must not silently save')
  await confirmSave.click()
  await result.getByText('已保存申请', {exact:true}).waitFor()
  await result.getByRole('button', {name:'查看已保存的申请',exact:true}).click()
  await page.locator('.application-stats').waitFor()
  const savedJob = await read(page, `/chats/${first.chat_id}/research-jobs/${continuation.job_id}`)
  const applications = await read(page, '/applications')
  assert.ok(savedJob.result_application_id)
  const selector = page.getByRole('combobox', {name:'选择申请', exact:true})
  if (applications.length === 1) {
    await page.getByRole('button', {name:'取消选择', exact:true}).waitFor()
    assert.equal(await selector.count(), 0)
    assert.equal(await page.evaluate(() => sessionStorage.getItem('jingdong-application-id')), savedJob.result_application_id)
  } else {
    assert.equal(await selector.inputValue(), savedJob.result_application_id)
  }
  assert.ok(applications.some(item => item.application_id === savedJob.result_application_id))
  // A repeated test may explicitly save to the existing exact target; it must not create duplicates.
  const existed = before.some(item => item.application_id === savedJob.result_application_id)
  assert.equal(applications.length, before.length + (existed ? 0 : 1))
  t.diagnostic(`mode=fixture job=${first.job_id} continuation=${continuation.job_id} application=${savedJob.result_application_id}`)
}))

test('JOB-01 a real context conflict refreshes the same question and requires another explicit click', {timeout:60000}, async () => fixturePage(async page => {
  const first = await enqueue(page)
  await workerOnce()
  const chatPath = `/chats/${first.chat_id}`
  const {csrf} = await read(page, '/bootstrap')
  const answerPath = `/api${chatPath}/research-jobs/${first.job_id}/answer`
  const answers = []
  let updatedContext
  await page.route(`${origin}${answerPath}`, async route => {
    answers.push(route.request().postDataJSON())
    if (answers.length === 1) {
      const before = await read(page, chatPath)
      assert.equal(answers[0].expected_context, before.context_revision)
      const action = await page.request.post(`${origin}/api${chatPath}/actions`, {
        headers: {Origin: origin, 'X-CSRF-Token': csrf},
        data: {action_id:randomUUID(), expected_context:before.context_revision, operation:'message', message:'help'},
        maxRedirects:0,
      })
      const receipt = await action.json()
      assert.equal(receipt.ok, true, JSON.stringify(receipt.error))
      const after = await read(page, chatPath)
      assert.deepEqual(after.workflow_summary.pending_clarification, before.workflow_summary.pending_clarification)
      assert.notEqual(after.context_revision, before.context_revision)
      updatedContext = after.context_revision
    }
    await route.continue()
  })
  const result = page.locator(`.research-result[data-job-id="${first.job_id}"]`)
  const input = result.locator('input')
  const confirm = result.getByRole('button', {name:'确认回答',exact:true})
  const clickAnswer = async () => {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === answerPath),
      confirm.click(),
    ])
    return response.json()
  }
  await input.fill('September 2027')
  assert.equal((await clickAnswer()).error.code, 'context_conflict')
  const recovery = result.getByRole('alert').filter({hasText:'对话或研究已更新'})
  await recovery.waitFor()
  await recovery.getByRole('button', {name:'重新读取对话和研究'}).click()
  await confirm.and(page.locator('button:enabled')).waitFor()
  assert.equal(answers.length, 1)
  assert.equal(await input.inputValue(), 'September 2027')
  const accepted = await clickAnswer()
  assert.equal(accepted.ok, true, JSON.stringify(accepted.error))
  assert.equal(answers.length, 2)
  assert.notEqual(answers[1].action_id, answers[0].action_id)
  assert.equal(answers[1].expected_context, updatedContext)
  await page.locator(`.research-result[data-job-id="${accepted.data.job_id}"]`).getByRole('button', {name:'取消这次研究'}).click()
  await page.locator(`.research-result[data-job-id="${accepted.data.job_id}"][data-job-state="cancelled"]`).waitFor()
}))

test('JOB-01 cancel remains available during an unresolved foreground action and reuses its retry identity', {timeout:45000}, async t => fixturePage(async page => {
  const job = await enqueue(page, 'September 2027')
  let unblock
  const gate = new Promise(resolve => {unblock = resolve})
  const actionPath = `/api/chats/${job.chat_id}/actions`
  await page.route(`${origin}${actionPath}`, async route => {await gate; await route.continue()})
  try {
    await page.getByRole('button', {name:'问小渡',exact:true}).click()
    const assistant = page.locator('#agent-chat-panel')
    await assistant.locator('#assistant-input').fill('status')
    const seen = page.waitForRequest(request => new URL(request.url()).pathname === actionPath && request.method() === 'POST')
    await assistant.getByRole('button', {name:'发送消息',exact:true}).click()
    assert.equal((await seen).postDataJSON().operation, 'message')
    const actions = []
    await page.route(`${origin}/api/chats/${job.chat_id}/research-jobs/${job.job_id}/cancel`, async route => {
      actions.push(route.request().postDataJSON().action_id)
      if (actions.length === 1) await route.abort('failed')
      else await route.continue()
    })
    const cancel = page.getByRole('button', {name:'取消这次研究',exact:true})
    assert.equal(await cancel.isEnabled(), true)
    await cancel.click()
    await page.locator('.research-result').getByRole('alert').waitFor()
    await cancel.click()
    await page.locator(`.research-result[data-job-id="${job.job_id}"][data-job-state="cancelled"]`).waitFor()
    assert.equal(actions.length, 2)
    assert.equal(actions[0], actions[1], 'unknown cancellation must retain one action identity')
    assert.equal((await read(page, `/chats/${job.chat_id}/research-jobs/${job.job_id}`)).state,'cancelled')
    t.diagnostic(`mode=fixture job=${job.job_id}`)
  } finally {unblock()}
}))

test('JOB-01 selected retained job survives reload and a delayed different-job read cannot replace it', {timeout:45000}, async t => fixturePage(async page => {
  const first = await enqueue(page, 'September 2027')
  const second = await enqueue(page, 'September 2028')
  const firstDetail = await read(page, `/chats/${first.chat_id}/research-jobs/${first.job_id}`)
  const picker = page.getByRole('combobox', {name:'当前对话的研究',exact:true})
  let release, captured
  const gate = new Promise(resolve => {release = resolve})
  const seen = new Promise(resolve => {captured = resolve})
  let delayed = false
  await page.route(`${origin}/api/chats/${first.chat_id}/research-jobs/${first.job_id}`, async route => {
    // Keep the handler registered so teardown can wait for its first invocation.
    if (delayed) return route.fallback()
    delayed = true
    captured(route.request())
    await gate
    await route.fulfill({json:{ok:true,data:firstDetail}})
  })
  try {
    await picker.selectOption(first.job_id)
    const delayedRequest = await seen
    await picker.selectOption(second.job_id)
    await page.locator(`.research-result[data-job-id="${second.job_id}"]`).waitFor()
    const lateResponse = page.waitForResponse(response => response.request() === delayedRequest)
    release()
    const response = await lateResponse
    assert(response.ok())
    assert.equal((await response.json()).data.job_id, first.job_id)
    assert.equal(await page.locator('.research-result').getAttribute('data-job-id'), second.job_id)
  } finally {release()}
  await picker.selectOption(first.job_id)
  await page.locator(`.research-result[data-job-id="${first.job_id}"]`).waitFor()
  await page.reload()
  await page.getByRole('button', {name:'探索',exact:true}).click()
  await page.locator('summary').filter({hasText: /^保留的项目研究/}).click()
  await page.locator(`.research-result[data-job-id="${first.job_id}"]`).waitFor()
  await page.getByRole('button', {name:'取消这次研究',exact:true}).click()
  await page.locator(`.research-result[data-job-id="${first.job_id}"][data-job-state="cancelled"]`).waitFor()
  await picker.selectOption(second.job_id)
  await page.locator(`.research-result[data-job-id="${second.job_id}"]`).waitFor()
  await page.getByRole('button', {name:'取消这次研究',exact:true}).click()
  await page.locator(`.research-result[data-job-id="${second.job_id}"][data-job-state="cancelled"]`).waitFor()
  t.diagnostic(`mode=fixture delayed_job=${first.job_id} selected_job=${second.job_id}`)
}))

test('JOB-01/02 Saved opens the enqueue receipt immediately and assistant opens the exact preview', {timeout:60000}, async t => fixturePage(async page => {
  // The maintained catalogue and Saved routes use the fixture backend. A
  // maintained programme's capability and research lifecycle are intercepted.
  const name = 'MSc Advanced Computer Science'
  const cataloguePath = '/catalogue?limit=100'
  const catalogue = await read(page, cataloguePath)
  const entry = catalogue.entries.find(item => item.name === name)
  assert.ok(entry)
  const chatId = await page.evaluate(() => sessionStorage.getItem('jingdong-chat-id'))
  assert.ok(chatId)
  const prefix = `/api/chats/${chatId}`
  const chat = await read(page, `/chats/${chatId}`)
  const model = {
    job_id: randomUUID(), chat_id: chatId, workflow_id: randomUUID(),
    workflow_revision: 1, current_workflow_revision: 1, workflow_phase: 'queued',
    request_revision: 1, request: {source_url: entry.target.candidate_url, intake: 'September 2027'},
    state: 'queued', attempts: 1, session_route: 'fixture', current_stage: null,
    last_committed_stage: null, allowed_actions: ['show', 'cancel'], error_code: null,
    result_ref: null, result_application_id: null,
  }
  let other = {...model, job_id: randomUUID(), workflow_id: randomUUID(), request: {...model.request, intake: 'September 2028'}}
  const preview = {
    ...model, state: 'completed', workflow_revision: 2, current_workflow_revision: 2,
    workflow_phase: 'preview_ready', allowed_actions: ['show', 'save'], result_ref: randomUUID(),
    preview: {draft: {
      target: entry.target, fees: [], requirements: [], evidence: [], source_gaps: [],
      requirements_complete: false, scholarships: [], application_kind:'admission', scholarship_target_id:null,
      next_action: {description: 'Synthetic next step', blocker: null},
    }},
  }
  const applicationId = randomUUID()
  let job = null
  let readFailed = false
  let enqueueCount = 0
  let saveCount = 0
  let releaseRead
  const readGate = new Promise(resolve => {releaseRead = resolve})
  let recoveryReadGate = Promise.resolve()
  const ok = (route, data) => route.fulfill({json:{ok:true,data}})
  const capabilities = catalogue.preparation_by_id
  capabilities[entry.opportunity_id] = {...capabilities[entry.opportunity_id], available:true, mode:'live', reason:null}
  await page.route(`${origin}/api${cataloguePath}`, route => ok(route, catalogue))
  await page.route(`${origin}${prefix}`, route => {
    const workflow_summary = job?.workflow_phase === 'preview_ready' ? {
      workflow_id:job.workflow_id, workflow_revision:job.workflow_revision, phase:'preview_ready',
      label:name, result_application_id:null, pending_clarification:null,
    } : chat.workflow_summary
    return ok(route, {...chat, workflow_summary})
  })
  await page.route(url => url.origin === origin && ['/api/applications', `/api/applications/${applicationId}`].includes(url.pathname), async route => {
    if (!saveCount) return route.fallback()
    const application = {application_id:applicationId, version:1, draft:preview.preview.draft}
    const pathname = new URL(route.request().url()).pathname
    if (pathname === '/api/applications') return ok(route, [application])
    if (pathname === `/api/applications/${applicationId}`) {
      return ok(route, {application, documents:[], status:{
        progress:'Synthetic application', blockers:[], unknowns:[], source_modes:['fixture'], next_action:application.draft.next_action,
      }})
    }
    return route.fallback()
  })
  const jobsPath = `${prefix}/research-jobs`
  await page.route(url => url.origin === origin && (url.pathname === jobsPath || url.pathname.startsWith(`${jobsPath}/`)), async route => {
    const request = route.request()
    const suffix = new URL(request.url()).pathname.slice(jobsPath.length)
    const method = request.method()
    if (method === 'POST' && !suffix) {
      const body = request.postDataJSON()
      enqueueCount++
      assert.equal(body.opportunity_id, entry.opportunity_id)
      assert.equal(body.request.source_url, model.request.source_url)
      assert.equal(body.request.intake, model.request.intake)
      job = model
      return ok(route, job)
    }
    if (method === 'GET' && !suffix) {
      if (job?.state === 'queued') await readGate
      return ok(route, {jobs:job ? [other, job] : [other], limit:50, has_more:false})
    }
    if (method === 'GET' && suffix === `/${model.job_id}`) {
      if (job?.state === 'queued') await readGate
      await recoveryReadGate
      return readFailed
        ? route.fulfill({status:503, json:{ok:false, error:{code:'job_storage_error', message:'Synthetic read failure'}}})
        : ok(route, job)
    }
    if (method === 'GET' && suffix === `/${other.job_id}`) return ok(route, other)
    if (method === 'POST' && suffix === `/${other.job_id}/cancel`) {
      other = {...other, state:'cancelled', allowed_actions:['show']}
      return ok(route, other)
    }
    if (method === 'POST' && suffix === `/${model.job_id}/save`) {
      const body = request.postDataJSON()
      assert.equal(body.expected_attempt, preview.attempts)
      assert.equal(body.workflow_revision, preview.workflow_revision)
      assert.equal(body.result_ref, preview.result_ref)
      saveCount++
      readFailed = true
      // Retain stale controls in the listing until the independent read succeeds.
      job = {...preview, allowed_actions:['show', 'save', 'retry']}
      return ok(route, {job_id:model.job_id, application_id:applicationId, job_details_refresh_required:true})
    }
    return route.fallback()
  })
  try {
    await page.getByRole('navigation', {name:'主导航'}).getByRole('button', {name:'探索',exact:true}).click()
    await openRecord(page, entry)
    const detail = page.locator('.opportunity-detail')
    const bookmark = detail.getByRole('button', {name:'收藏这个条目',exact:true})
    await detail.getByRole('button', {name:/^(收藏这个条目|取消收藏)$/}).waitFor()
    if (await bookmark.count()) await bookmark.click()
    await detail.getByRole('button', {name:'取消收藏',exact:true}).waitFor()
    await page.getByRole('button', {name:'收藏',exact:true}).click()
    const saved = page.getByRole('main', {name:'收藏',exact:true})
    await saved.locator('.opportunity-row').filter({hasText:name}).getByRole('button', {name:'查看详情',exact:true}).click()
    await saved.getByRole('button', {name:'开始准备这个项目',exact:true}).click()
    await saved.getByRole('button', {name:'研究项目要求',exact:true}).click()
    const result = saved.locator(`[data-job-id="${model.job_id}"]`)
    await result.getByText('已排队', {exact:true}).waitFor()
    assert.equal(await result.getByRole('button', {name:'取消这次研究',exact:true}).isEnabled(), true)
    await page.waitForFunction(() => document.activeElement === document.querySelector('.research-jobs h2'))
    assert.equal(enqueueCount, 1)
    job = preview
    releaseRead()
    await result.getByRole('button', {name:'确认保存申请',exact:true}).waitFor()
    await saved.getByRole('combobox', {name:'当前对话的研究',exact:true}).selectOption(other.job_id)
    const otherResult = saved.locator(`[data-job-id="${other.job_id}"]`)
    await otherResult.getByRole('button', {name:'取消这次研究',exact:true}).click()
    await otherResult.getByText('已取消', {exact:true}).waitFor()
    await page.getByRole('button', {name:'问小渡',exact:true}).click()
    await page.getByRole('button', {name:'查看这项研究预览',exact:true}).click()
    const exact = page.getByRole('main', {name:'探索',exact:true}).locator(`[data-job-id="${model.job_id}"]`)
    await page.waitForFunction(() => document.activeElement === document.querySelector('.research-jobs h2'))
    await exact.getByRole('button', {name:'确认保存申请',exact:true}).click()
    await exact.getByText('已保存申请', {exact:true}).waitFor()
    const warning = page.getByText('申请已保存，研究详情需要刷新。', {exact:true})
    await warning.waitFor()
    assert.equal(await exact.getByRole('button', {name:'确认保存申请',exact:true}).count(), 0)
    assert.equal(await exact.getByRole('button', {name:'重新研究',exact:true}).count(), 0)
    assert.equal(await exact.getByRole('button', {name:'查看已保存的申请',exact:true}).isEnabled(), true)
    assert.equal(await page.evaluate(() => sessionStorage.getItem('jingdong-application-id')), applicationId)
    assert.equal(enqueueCount, 1)
    assert.equal(saveCount, 1)
    let releaseRecoveryRead
    recoveryReadGate = new Promise(resolve => {releaseRecoveryRead = resolve})
    try {
      await page.getByRole('button', {name:'重新读取研究',exact:true}).click()
      job = {...preview, workflow_phase:'completed', current_workflow_revision:3, result_application_id:applicationId, allowed_actions:['show']}
      readFailed = false
    } finally {releaseRecoveryRead()}
    await warning.waitFor({state:'hidden'})
    t.diagnostic(`mode=fixture (intercepted capability, job lifecycle and application receipt) opportunity=${entry.opportunity_id} job=${model.job_id} other_job=${other.job_id} application=${applicationId}`)
  } finally {releaseRead()}
}))

function observeApiWrites(page) {
  const writes = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.origin === origin && url.pathname.startsWith('/api/') && !['GET', 'HEAD'].includes(request.method())) {
      writes.push({path:url.pathname, body:request.postDataJSON()})
    }
  })
  return writes
}

async function selectResearchResult(page, job) {
  const picker = page.getByRole('combobox', {name:'当前对话的研究',exact:true})
  await picker.selectOption(job.job_id)
  const result = page.locator(`.research-result[data-job-id="${job.job_id}"]`)
  await result.waitFor()
  return result
}

async function enqueueAfterWorkerRefresh(page, job, readyAction) {
  const writes = observeApiWrites(page)
  const chatPath = `/chats/${job.chat_id}`
  const result = page.locator(`.research-result[data-job-id="${job.job_id}"][data-job-state="${job.state}"]`)
  // The browser's normal poll must sync both the retained job and its active chat before setup writes again.
  await result.getByRole('button', {name:readyAction,exact:true}).and(page.locator('button:enabled')).waitFor()
  assert.equal(await page.getByRole('combobox', {name:'当前对话的研究',exact:true}).inputValue(), job.job_id)
  assert.equal(await page.locator('.preparation-panel').getByRole('combobox').inputValue(), job.workflow_id)
  const refreshed = await read(page, chatPath)
  assert.equal(refreshed.workflow_summary.workflow_id, job.workflow_id)
  assert.equal(refreshed.workflow_summary.workflow_revision, job.workflow_revision)
  assert.equal(refreshed.workflow_selection_required, false)
  assert.deepEqual(writes, [], 'refreshing worker progress must not write')

  const other = await enqueue(page, 'September 2028')
  assert.deepEqual(writes.map(write => write.path), [`/api${chatPath}/research-jobs`])
  assert.equal(writes[0].body.expected_context, refreshed.context_revision)
  return other
}

async function clickForWrite(page, button, path) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' && r.url() === `${origin}${path}`),
    button.click(),
  ])
  const receipt = await response.json()
  assert.equal(receipt.ok, true, JSON.stringify(receipt.error))
  return receipt.data
}

async function activateSelectedWorkflow(page, button, job, inactiveChat, writes) {
  const chatPath = `/chats/${job.chat_id}`
  const actionsPath = `/api${chatPath}/actions`
  const {result} = await clickForWrite(page, button, actionsPath)
  assert.equal(result.data.workflow.workflow_id, job.workflow_id)
  assert.equal(result.data.workflow.workflow_revision, job.workflow_revision)
  const active = await read(page, chatPath)
  assert.equal(active.workflow_summary.workflow_id, job.workflow_id)
  assert.equal(active.workflow_summary.workflow_revision, job.workflow_revision)
  assert.equal(active.workflow_selection_required, false)
  assert.notEqual(active.context_revision, inactiveChat.context_revision)
  assert.deepEqual(writes.map(write => write.path), [actionsPath], 'activation must be the only write so far')
  const {action_id, ...fields} = writes[0].body
  assert.ok(action_id)
  assert.deepEqual(fields, {operation:'preparation', preparation_operation:'activate', arguments:{selector:job.workflow_id}, expected_context:inactiveChat.context_revision})
  return active
}

async function cancelQueuedResearch(page, job) {
  const result = await selectResearchResult(page, job)
  await result.getByRole('button', {name:'取消这次研究',exact:true}).click()
  await result.and(page.locator('[data-job-state="cancelled"]')).waitFor()
}

test('JOB-01 inactive clarification requires exact workflow activation and an explicit answer', {timeout:60000}, async () => fixturePage(async page => {
  const first = await enqueue(page)
  await workerOnce()
  const chatPath = `/chats/${first.chat_id}`
  const jobPath = `${chatPath}/research-jobs/${first.job_id}`
  const waiting = await read(page, jobPath)
  assert.equal(waiting.state, 'awaiting_clarification')
  const other = await enqueueAfterWorkerRefresh(page, waiting, '确认回答')
  const inactive = await read(page, chatPath)
  assert.notEqual(other.workflow_id, first.workflow_id)
  assert.equal(inactive.workflow_summary.workflow_id, other.workflow_id)
  const workflow = inactive.workflows.find(item => item.workflow_id === first.workflow_id)
  assert.equal(workflow?.workflow_revision, waiting.workflow_revision)
  assert.deepEqual(workflow.pending_clarification, waiting.clarification)

  const applications = await read(page, '/applications')
  const jobs = await read(page, `${chatPath}/research-jobs`)
  const writes = observeApiWrites(page)
  const result = await selectResearchResult(page, first)
  const answer = result.getByRole('textbox', {name:waiting.clarification.clarification.question,exact:true})
  const confirm = result.getByRole('button', {name:'确认回答',exact:true})
  const activate = result.getByRole('button', {name:'用于当前准备任务',exact:true})
  await activate.and(page.locator('button:enabled')).waitFor()
  assert.equal(await confirm.isDisabled(), true)
  await answer.fill('September 2027')
  await answer.press('Enter')
  assert.deepEqual(writes, [], 'selecting the job and entering an answer must leave both workflows unchanged')

  const active = await activateSelectedWorkflow(page, activate, waiting, inactive, writes)
  assert.deepEqual(active.workflow_summary.pending_clarification, waiting.clarification)
  await confirm.and(page.locator('button:enabled')).waitFor()
  await activate.waitFor({state:'hidden'})
  assert.equal(await answer.inputValue(), 'September 2027')
  assert.deepEqual(await read(page, `${chatPath}/research-jobs`), jobs, 'activation must leave the question and queue unchanged')
  assert.deepEqual(await read(page, '/applications'), applications)

  const answerPath = `/api${jobPath}/answer`
  const continuation = await clickForWrite(page, confirm, answerPath)
  assert.equal(continuation.state, 'queued')
  assert.notEqual(continuation.job_id, first.job_id)
  assert.equal(continuation.workflow_id, first.workflow_id)
  await page.locator(`.research-result[data-job-id="${continuation.job_id}"][data-job-state="queued"]`).waitFor()
  assert.deepEqual(writes.map(write => write.path), [`/api${chatPath}/actions`, answerPath])
  const {action_id, ...fields} = writes[1].body
  assert.ok(action_id && action_id !== writes[0].body.action_id)
  assert.deepEqual(fields, {expected_context:active.context_revision, expected_attempt:waiting.attempts,
    workflow_revision:waiting.workflow_revision, question_revision:waiting.clarification.question_revision, answer:'September 2027'})
  assert.equal((await read(page, `${chatPath}/research-jobs/${other.job_id}`)).state, 'queued')
  assert.deepEqual(await read(page, '/applications'), applications)
  await cancelQueuedResearch(page, continuation)
  await cancelQueuedResearch(page, other)
}))

test('JOB-01/02 retained preview omitted from 50 workflows requires exact activation and an explicit save', {timeout:60000}, async () => fixturePage(async page => {
  const applications = await read(page, '/applications')
  const first = await enqueue(page, 'September 2027')
  await workerOnce()
  const chatPath = `/chats/${first.chat_id}`
  const jobPath = `${chatPath}/research-jobs/${first.job_id}`
  const preview = await read(page, jobPath)
  assert.equal(preview.state, 'completed')
  assert.ok(preview.allowed_actions.includes('save'))
  const other = await enqueueAfterWorkerRefresh(page, preview, '确认保存申请')
  const inactive = await read(page, chatPath)
  assert.notEqual(other.workflow_id, first.workflow_id)
  assert.equal(inactive.workflow_summary.workflow_id, other.workflow_id)

  // Pad only the chat list. The active summary, context and every job/write remain real fixture data.
  const additionalWorkflows = Array.from({length:49}, (_, index) => ({
    ...inactive.workflow_summary, workflow_id:randomUUID(), label:`Synthetic task ${index + 1}`,
    active:false, progress:{...inactive.workflow_summary.progress, allowed_actions:['show', 'activate']},
  }))
  // Stop the previous document's polling before observing reads from the reopened workspace.
  await page.goto('about:blank')
  const chatUrl = `${origin}/api${chatPath}`
  await page.route(chatUrl, async route => {
    const response = await route.fetch({maxRedirects:0})
    const envelope = await response.json()
    const recent = envelope.data.workflows.filter(item => item.workflow_id !== first.workflow_id)
    envelope.data.workflows = [...recent, ...additionalWorkflows].slice(0, 50)
    await route.fulfill({response, json:envelope})
  })
  const writes = observeApiWrites(page)
  const chatResponse = page.waitForResponse(r => r.request().method() === 'GET' && r.url() === chatUrl)
  await page.goto(origin)
  const capped = (await (await chatResponse).json()).data
  assert.equal(capped.workflows.length, 50)
  assert.ok(capped.workflows.some(item => item.workflow_id === other.workflow_id))
  assert.ok(capped.workflows.every(item => item.workflow_id !== first.workflow_id))
  assert.equal(capped.workflow_summary.workflow_id, other.workflow_id)
  await page.getByRole('button', {name:'探索',exact:true}).click()
  await page.locator('summary').filter({hasText: /^保留的项目研究/}).click()

  const result = await selectResearchResult(page, first)
  const target = preview.preview.draft.target
  await result.getByRole('heading', {name:`${chinese(target.institution)} · ${chinese(target.programme)}`,exact:true}).waitFor()
  const save = result.getByRole('button', {name:'确认保存申请',exact:true})
  const activate = result.getByRole('button', {name:'用于当前准备任务',exact:true})
  await activate.and(page.locator('button:enabled')).waitFor()
  assert.equal(await save.isDisabled(), true)
  assert.deepEqual(writes, [], 'reopening and reviewing the retained preview must not write')

  const active = await activateSelectedWorkflow(page, activate, preview, capped, writes)
  assert.equal(active.workflow_summary.phase, 'preview_ready')
  await save.and(page.locator('button:enabled')).waitFor()
  await activate.waitFor({state:'hidden'})
  assert.deepEqual(await read(page, '/applications'), applications, 'activation must not save the preview')
  assert.equal((await read(page, jobPath)).result_ref, preview.result_ref)

  const savePath = `/api${jobPath}/save`
  const saved = await clickForWrite(page, save, savePath)
  assert.equal(saved.job_id, first.job_id)
  assert.ok(saved.application_id)
  await result.getByText('已保存申请', {exact:true}).waitFor()
  assert.deepEqual(writes.map(write => write.path), [`/api${chatPath}/actions`, savePath])
  const {action_id, ...fields} = writes[1].body
  assert.ok(action_id && action_id !== writes[0].body.action_id)
  assert.deepEqual(fields, {expected_context:active.context_revision, expected_attempt:preview.attempts,
    workflow_revision:preview.workflow_revision, result_ref:preview.result_ref})
  assert.equal((await read(page, jobPath)).result_application_id, saved.application_id)
  assert.equal((await read(page, `${chatPath}/research-jobs/${other.job_id}`)).state, 'queued')
  const afterSave = await read(page, '/applications')
  const existing = applications.some(item => item.application_id === saved.application_id)
  assert.equal(afterSave.length, applications.length + (existing ? 0 : 1))
  assert.deepEqual(afterSave.find(item => item.application_id === saved.application_id)?.draft.target, target)
  await cancelQueuedResearch(page, other)
}))
