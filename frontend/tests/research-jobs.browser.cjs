const assert = require('node:assert/strict')
const {test, before, after} = require('node:test')
const {spawn} = require('node:child_process')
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
  const response = await page.request.get(`${origin}/api${suffix}`)
  const result = await response.json()
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.data
}
async function fixturePage(run) {
  const context = await browser.newContext({viewport:{width:1440,height:1000}})
  const page = await context.newPage()
  try {
    assert.equal((await read(page, '/bootstrap')).mode, 'fixture')
    await page.goto(origin)
    await page.getByRole('button', {name:'探索',exact:true}).click()
    await page.locator('.manual-research > summary').click()
    await page.getByRole('button', {name:'创建准备对话',exact:true}).click()
    await page.locator('input[type=url]').fill(programme)
    await run(page)
  } finally {await context.close()}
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

test('queued research survives reload, clarifies through a queued continuation, then explicitly saves', {timeout:60000}, async () => fixturePage(async page => {
  const before = await read(page, '/applications')
  const first = await enqueue(page)
  await page.reload()
  await page.getByRole('button', {name:'探索',exact:true}).click()
  await page.locator(`.research-result[data-job-id="${first.job_id}"][data-job-state="queued"]`).waitFor()
  assert.equal((await read(page, `/chats/${first.chat_id}/research-jobs/${first.job_id}`)).state, 'queued', 'reads must not dispatch')
  await workerOnce()
  const result = page.locator('.research-result')
  await result.locator('input').fill('September 2027')
  const answerResponse = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/${first.job_id}/answer`))
  await result.getByRole('button', {name:'确认回答',exact:true}).click()
  const continuation = (await (await answerResponse).json()).data
  assert.equal(continuation.state, 'queued')
  assert.notEqual(continuation.job_id, first.job_id)
  assert.equal(continuation.workflow_id, first.workflow_id)
  assert.equal((await read(page,'/applications')).length, before.length)
  await workerOnce()
  await result.getByRole('button', {name:'确认保存申请',exact:true}).waitFor()
  await page.reload()
  await page.getByRole('button', {name:'探索',exact:true}).click()
  await page.locator(`.research-result[data-job-id="${continuation.job_id}"][data-job-state="completed"]`).waitFor()
  assert.equal(await result.getByRole('status').textContent(), '研究预览 · 待确认保存')
  await page.screenshot({path:'/tmp/lumio-research-preview-final.png'})
  assert.equal((await read(page,'/applications')).length, before.length, 'completed preview must not silently save')
  await result.getByRole('button', {name:'确认保存申请',exact:true}).click()
  await result.getByText('已保存申请', {exact:true}).waitFor()
  await result.getByRole('button', {name:'查看已保存的申请',exact:true}).click()
  await page.locator('.application-stats').waitFor()
  const savedJob = await read(page, `/chats/${first.chat_id}/research-jobs/${continuation.job_id}`)
  const applications = await read(page, '/applications')
  assert.ok(savedJob.result_application_id)
  assert.equal(await page.getByRole('combobox', {name:'选择申请', exact:true}).inputValue(), savedJob.result_application_id)
  assert.ok(applications.some(item => item.application_id === savedJob.result_application_id))
  // A repeated test may explicitly save to the existing exact target; it must not create duplicates.
  const existed = before.some(item => item.application_id === savedJob.result_application_id)
  assert.equal(applications.length, before.length + (existed ? 0 : 1))
}))

test('cancel remains available during an unresolved foreground action and reuses its retry identity', {timeout:45000}, async () => fixturePage(async page => {
  const job = await enqueue(page, 'September 2027')
  let unblock
  const gate = new Promise(resolve => {unblock = resolve})
  const actionPath = `/api/chats/${job.chat_id}/actions`
  await page.route(`**${actionPath}`, async route => {await gate; await route.continue()})
  await page.getByRole('button', {name:'问小渡',exact:true}).click()
  const assistant = page.locator('#agent-chat-panel')
  await assistant.locator('#assistant-input').fill('status')
  const seen = page.waitForRequest(request => new URL(request.url()).pathname === actionPath && request.method() === 'POST')
  await assistant.getByRole('button', {name:'发送消息',exact:true}).click()
  assert.equal((await seen).postDataJSON().operation, 'message')
  const actions = []
  await page.route(`**/research-jobs/${job.job_id}/cancel`, async route => {
    actions.push(route.request().postDataJSON().action_id)
    if (actions.length === 1) await route.abort('failed')
    else await route.continue()
  })
  try {
    const cancel = page.getByRole('button', {name:'取消这次研究',exact:true})
    assert.equal(await cancel.isEnabled(), true)
    await cancel.click()
    await page.locator('.research-result').getByRole('alert').waitFor()
    await cancel.click()
    await page.locator(`.research-result[data-job-id="${job.job_id}"][data-job-state="cancelled"]`).waitFor()
    assert.equal(actions.length, 2)
    assert.equal(actions[0], actions[1], 'unknown cancellation must retain one action identity')
    assert.equal((await read(page, `/chats/${job.chat_id}/research-jobs/${job.job_id}`)).state,'cancelled')
  } finally {unblock()}
}))

test('selected retained job survives reload and a delayed different-job read cannot replace it', {timeout:45000}, async () => fixturePage(async page => {
  const first = await enqueue(page, 'September 2027')
  const second = await enqueue(page, 'September 2028')
  const picker = page.getByRole('combobox', {name:'当前对话的研究',exact:true})
  let release, captured
  const gate = new Promise(resolve => {release = resolve})
  const seen = new Promise(resolve => {captured = resolve})
  await page.route(`**/research-jobs/${first.job_id}`, async route => {
    const response = await route.fetch()
    captured(); await gate; await route.fulfill({response})
  }, {times:1})
  await picker.selectOption(first.job_id)
  await seen
  await picker.selectOption(second.job_id)
  await page.locator(`.research-result[data-job-id="${second.job_id}"]`).waitFor()
  release()
  await page.waitForResponse(r => r.url().endsWith(`/research-jobs/${first.job_id}`))
  assert.equal(await page.locator('.research-result').getAttribute('data-job-id'), second.job_id)
  await picker.selectOption(first.job_id)
  await page.locator(`.research-result[data-job-id="${first.job_id}"]`).waitFor()
  await page.reload()
  await page.getByRole('button', {name:'探索',exact:true}).click()
  await page.locator(`.research-result[data-job-id="${first.job_id}"]`).waitFor()
  await page.getByRole('button', {name:'取消这次研究',exact:true}).click()
  await page.locator(`.research-result[data-job-id="${first.job_id}"][data-job-state="cancelled"]`).waitFor()
  await picker.selectOption(second.job_id)
  await page.locator(`.research-result[data-job-id="${second.job_id}"]`).waitFor()
  await page.getByRole('button', {name:'取消这次研究',exact:true}).click()
  await page.locator(`.research-result[data-job-id="${second.job_id}"][data-job-state="cancelled"]`).waitFor()
}))
