const assert = require('node:assert/strict')
const {randomUUID} = require('node:crypto')
const {test} = require('node:test')
const {chromium} = require('playwright')

// From the repository root, start the offline fixture with a fresh workspace:
// PYTHONPATH=src .venv/bin/python tests/browser_profile_fixture.py --workspace "/tmp/lumio-profile-qa-${UID}-$$"
// In a second terminal from the repository root, start an isolated copy of Next:
// qa_frontend=$(mktemp -d /tmp/lumio-profile-frontend-XXXXXX)
// cp -R frontend/{app,components,lib,public,package.json,pnpm-lock.yaml,next.config.mjs,postcss.config.mjs,proxy.ts,tsconfig.json} "$qa_frontend/"
// ln -s "$PWD/frontend/node_modules" "$qa_frontend/node_modules"
// (cd "$qa_frontend" && JINGDONG_BACKEND_PORT=8798 pnpm dev --port 3058)
// From frontend/, run this spec:
// JINGDONG_PROFILE_QA_URL=http://127.0.0.1:3058 node --test --test-isolation=none tests/profile.browser.cjs
const origin = process.env.JINGDONG_PROFILE_QA_URL
const education = 'Synthetic legacy education'
const initialPreference = 'Synthetic initial preference'
const assistantPreference = 'Synthetic assistant preference'
const preferenceRequest = `Please remember that my degree goal is PhD and my study preference is ${assistantPreference}.`
const unknownSchool = '合成测试中学'
const customSubject = '计算语言学与教育测量'

const button = (scope, name) => scope.getByRole('button', {name, exact: true})
const combo = (scope, name) => scope.getByRole('combobox', {name, exact: true})
const textbox = (scope, name) => scope.getByRole('textbox', {name, exact: true})
const navigation = page => page.getByRole('navigation', {name: '主导航'})
const saveButton = page => button(page, '确认并保存资料')

async function data(response) {
  const result = await response.json()
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.data
}

async function readProfile(page) {
  return data(await page.request.get(`${origin}/api/profile`))
}

async function reviewPreference(page, control, operation, status) {
  const [response] = await Promise.all([
    page.waitForResponse(reply => reply.request().method() === 'POST' &&
      /\/api\/chats\/[^/]+\/actions$/.test(reply.url())),
    control.click(),
  ])
  const body = response.request().postDataJSON()
  const receipt = await data(response)
  const chat = await data(await page.request.get(response.url().replace(/\/actions$/, '')))
  const proposal = chat.messages.find(message => message.id === receipt.proposal_message_id)
  assert.equal(body.operation, operation)
  assert.match(body.expected_context, /^[a-f0-9]{64}$/)
  assert.equal(body.message, undefined)
  assert.equal(receipt.receipt_id, body.action_id)
  assert.equal(receipt.status, status)
  assert.ok(proposal)
  assert.equal(proposal.preference_review_status, status)
  assert.deepEqual(chat.actions.find(action => action.id === body.action_id)?.result, {ok: true, data: receipt})
  assert.deepEqual(body.arguments, {
    proposal_message_id: proposal.id,
    token: JSON.parse(proposal.text).data.proposal.token,
  })
  return receipt
}

async function openProfile(page) {
  await button(navigation(page), '我的资料').click()
  await combo(page, '就读或毕业学校').waitFor()
}

async function fixturePage(run) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}, serviceWorkers: 'block'})
    context.setDefaultTimeout(10000)
    await context.route('**/*', route => route.request().url().startsWith(`${origin}/`)
      ? route.continue()
      : route.abort())
    const page = await context.newPage()
    const response = await page.request.get(`${origin}/api/bootstrap`)
    assert.equal(response.headers()['x-lumio-test-fixture'], 'profile-offline')
    const bootstrap = await data(response)
    assert.equal(bootstrap.mode, 'fixture')
    const current = await readProfile(page)
    await data(await page.request.put(`${origin}/api/profile`, {
      headers: {Origin: origin, 'X-CSRF-Token': bootstrap.csrf},
      data: {
        action_id: randomUUID(), confirmed: true, expected_version: current.version,
        fields: {
          education, degree_goal: 'master', study_preferences: initialPreference,
          school: null, prior_major: null, intended_subject: null,
          destination_choices: [], intake_choice: {kind: 'undecided'},
        },
      },
    }))
    await page.goto(origin)
    await openProfile(page)
    await run(page)
  } finally {
    await browser.close()
  }
}

async function saveProfile(page) {
  await saveButton(page).click()
  await page.getByText('资料已保存。已有申请不会自动改写。', {exact: true}).waitFor()
  return (await readProfile(page)).fields
}

async function selectAfterComposition(page, input, text, option, label) {
  await input.fill('')
  const ime = await page.context().newCDPSession(page)
  try {
    await ime.send('Input.imeSetComposition', {text, selectionStart: text.length, selectionEnd: text.length})
    await input.dispatchEvent('keydown', {key: 'Enter', isComposing: true, keyCode: 229})
    assert.equal(await input.getAttribute('aria-expanded'), 'false', 'suggestions stay closed during composition')
    assert.equal(await input.locator('..').getByRole('status').textContent(), '', 'no search status during composition')
    await ime.send('Input.insertText', {text})
  } finally {
    await ime.detach()
  }
  await option.waitFor()
  await input.press('ArrowDown')
  await input.press('Enter')
  assert.equal(await input.inputValue(), label)
}

const profileBrowserOptions = {skip: !origin, timeout: 90000}

test('desktop Profile keeps explicit save and draft status visible while editing the long form', profileBrowserOptions, async () => fixturePage(async page => {
  const original = await readProfile(page)
  const preference = textbox(page, '学习偏好与个人目标')
  const text = 'Synthetic desktop preference edited below education'
  await preference.fill(text)
  await preference.evaluate(element => element.scrollIntoView({block: 'start'}))
  const save = saveButton(page)
  const saveRect = await save.boundingBox()
  const editorRect = await preference.boundingBox()
  assert.ok(saveRect && saveRect.y >= 0 && saveRect.y + saveRect.height < 1000, 'save stays in the desktop viewport')
  assert.ok(editorRect && editorRect.y > saveRect.y + saveRect.height, 'sticky controls do not cover the editor')
  const status = page.locator('.profile-form').getByRole('status').filter({hasText: '有未保存的修改'})
  assert.equal(await status.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return rect.top >= 0 && rect.bottom <= innerHeight
  }), true)
  assert.equal((await readProfile(page)).version, original.version, 'typing must not save automatically')
  const fields = await saveProfile(page)
  assert.equal(fields.study_preferences, text)
}))

test('upload and link retains its first receipt through a second-tab profile edit', profileBrowserOptions, async () => fixturePage(async page => {
  const secondTab = await page.context().newPage()
  const filename = `synthetic-profile-conflict-${randomUUID()}.pdf`
  const text = 'Synthetic edit made after the original was uploaded'
  try {
    await secondTab.goto(origin)
    await openProfile(secondTab)
    await textbox(secondTab, '教育背景').fill(text)
    const initial = await readProfile(page)
    let originalUploads = 0
    const linkRequests = []
    page.on('request', request => {
      if (request.method() !== 'POST') return
      if (request.url() === `${origin}/api/documents`) originalUploads++
      if (request.url() === `${origin}/api/profile/documents`) linkRequests.push(request.postDataJSON())
    })
    await page.route(`${origin}/api/profile/documents`, async route => {
      if (route.request().method() === 'POST') {
        await saveButton(secondTab).click()
        await secondTab.getByText('资料已保存。已有申请不会自动改写。', {exact: true}).waitFor()
        const edit = await readProfile(secondTab)
        assert.equal(edit.version, initial.version + 1)
      }
      await route.continue()
    }, {times: 1})
    await page.locator('.profile-documents input[type=file]').setInputFiles({
      name: filename, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nSynthetic profile original\n%%EOF'),
    })
    const rejected = page.waitForResponse(response => response.request().method() === 'POST' &&
      response.url().endsWith('/api/profile/documents') && response.status() === 409)
    await button(page, '上传并关联资料').click()
    assert.equal((await (await rejected).json()).error.code, 'profile_conflict')
    await page.getByText(`「${filename}」原件已保存在文档库。`, {exact: true}).waitFor()
    await page.getByText(`已读取最新资料（版本 ${initial.version + 1}）。请核对后重试关联。`, {exact: true}).waitFor()
    assert.equal(await textbox(page, '教育背景').inputValue(), text)
    const originals = async () => (await data(await page.request.get(`${origin}/api/documents`))).filter(doc => doc.filename === filename)
    const [first] = await originals()
    assert.ok(first?.document_id)

    await button(page, '重试关联此原件').click()
    await page.getByText('原件已保存到文档库并关联资料。', {exact: true}).waitFor()
    await page.reload()
    await openProfile(page)
    await page.getByRole('link', {name: filename, exact: true}).waitFor()
    assert.equal((await readProfile(page)).fields.education, text)
    assert.deepEqual((await originals()).map(doc => doc.document_id), [first.document_id])
    assert.deepEqual((await readProfile(page)).documents.filter(doc => doc.filename === filename)
      .map(doc => [doc.document_id, doc.version]), [[first.document_id, first.version]])
    assert.equal(originalUploads, 1)
    assert.deepEqual(linkRequests.map(body => [body.document_id, body.expected_version]), [
      [first.document_id, initial.version], [first.document_id, initial.version + 1],
    ])
    assert.notEqual(linkRequests[0].action_id, linkRequests[1].action_id)
  } finally {await secondTab.close()}
}))

test('profile references, custom choices, and structured targets survive save and reopen', profileBrowserOptions, async () => fixturePage(async page => {
  const sources = page.getByRole('link', {name: '参考数据来源', exact: true})
  await sources.waitFor()
  assert.equal(await sources.getAttribute('href'), '/profile-reference-sources.txt')
  const attribution = await page.request.get(`${origin}/profile-reference-sources.txt`)
  assert.equal(attribution.ok(), true)
  assert.match(await attribution.text(), /版本 \d{4}-\d{2}-\d{2}\.\d+/)

  const school = combo(page, '就读或毕业学校')
  const major = combo(page, '原专业')
  const subject = combo(page, '意向专业')
  const schoolOption = page.getByRole('option', {name: /^郑州大学(?:\s|$)/})
  const resultStatus = school.locator('..').getByRole('status')
  const statusElement = await resultStatus.elementHandle()
  assert.equal(await resultStatus.textContent(), '')

  await page.setViewportSize({width: 320, height: 740})
  const narrative = textbox(page, '教育背景')
  await narrative.fill('在郑州大学和郑州轻工业大学学习的合成教育背景。')
  const schoolId = await school.getAttribute('id')
  const majorOffset = () => major.evaluate((element, id) =>
    element.getBoundingClientRect().top - document.getElementById(id).getBoundingClientRect().top, schoolId)
  const closedOffset = await majorOffset()
  await school.focus()
  await schoolOption.waitFor()
  const suggestion = page.getByText('根据原有教育背景找到的候选学校。请选择要保留的学校。', {exact: true})
  await suggestion.waitFor()
  assert.equal(await majorOffset(), closedOffset, 'visible suggestions must not push the next field down')
  await school.press('Tab')
  await major.and(page.locator(':focus')).waitFor()
  await suggestion.waitFor({state: 'hidden'})
  assert.equal(await resultStatus.textContent(), '')
  await narrative.fill(education)
  await page.setViewportSize({width: 1440, height: 1000})

  for (const query of ['郑州大学', '郑大', 'ZZU', 'zhengzhou univeristy']) {
    await school.fill(query)
    await schoolOption.waitFor()
  }
  await school.fill('zhengzhou')
  const schools = page.getByRole('listbox')
  await schools.getByRole('option', {name: /郑州轻工业大学/}).waitFor()
  await schools.getByRole('option', {name: /郑州航空工业管理学院/}).waitFor()
  assert.match(await schoolOption.innerText(), /河南.*郑州/)
  const manualSchool = button(page, '手动保留校名')
  assert.ok((await manualSchool.boundingBox()).y >= (await schools.boundingBox()).y + (await schools.boundingBox()).height,
    'matching schools appear before the manual retain action')
  assert.equal(await resultStatus.textContent(), `找到 ${await schools.getByRole('option').count()} 条匹配结果。`)
  assert.equal(await resultStatus.evaluate((element, original) => element === original, statusElement), true)
  await school.fill(unknownSchool)
  assert.equal(await resultStatus.textContent(), '本地索引中没有匹配结果。')
  assert.equal(await resultStatus.evaluate((element, original) => element === original, statusElement), true)

  await school.fill('zhengzhou')
  await school.press('Escape')
  await schools.waitFor({state: 'hidden'})
  assert.equal(await school.inputValue(), 'zhengzhou')
  assert.equal(await resultStatus.textContent(), '')

  const originalVersion = (await readProfile(page)).version
  await selectAfterComposition(page, school, '郑大', schoolOption, '郑州大学')
  assert.equal(await resultStatus.textContent(), '')

  await major.fill('080901')
  const majorOption = page.getByRole('option', {name: /计算机科学与技术/})
  assert.match(await majorOption.innerText(), /080901/)
  await major.press('Escape')
  await selectAfterComposition(page, major, '计算机科学与技术', majorOption, '计算机科学与技术')
  assert.equal((await readProfile(page)).version, originalVersion, 'IME or keyboard selection must not submit the profile')
  await subject.fill('计算机科学')
  await page.getByRole('option', {name: '计算机科学', exact: true}).click()
  const destination = combo(page, '意向国家或地区')
  for (const label of ['英国', '加拿大']) {
    await destination.fill(label)
    await destination.press('ArrowDown')
    await destination.press('Enter')
    assert.equal(await page.getByRole('option', {name: label, exact: true}).getAttribute('aria-selected'), 'true')
  }
  await destination.press('Escape')
  const removeCanada = page.getByRole('button', {name: /移除.*加拿大/})

  await combo(page, '目标学位').selectOption('master')
  const intake = combo(page, '预计入学时间')
  await intake.selectOption('year')
  const year = page.getByLabel('入学年份', {exact: true})
  await year.fill('203')
  await saveButton(page).press('Enter')
  await page.getByText(/请输入.*四位年份/).waitFor()
  await year.and(page.locator(':focus')).waitFor()
  assert.equal((await readProfile(page)).version, originalVersion, 'partial intake must not save')
  await intake.selectOption('month')
  await year.fill('2031')
  await combo(page, '入学月份').selectOption('9')
  const fields = await saveProfile(page)
  assert.equal(fields.education, education)
  assert.deepEqual(fields.school, {kind: 'reference', entity_id: 'cn-school-10459', label: '郑州大学'})
  assert.deepEqual(fields.prior_major, {kind: 'reference', entity_id: 'cn-major-080901', label: '计算机科学与技术'})
  assert.deepEqual(fields.intended_subject, {kind: 'reference', entity_id: 'computing', label: '计算机科学'})
  assert.deepEqual(fields.destination_choices.map(choice => choice.code).sort(), ['CA', 'GB'])
  assert.deepEqual(fields.intake_choice, {kind: 'month', year: 2031, month: 9})

  await page.reload()
  await openProfile(page)
  assert.equal(await school.inputValue(), '郑州大学')
  assert.equal(await major.inputValue(), '计算机科学与技术')
  assert.equal(await subject.inputValue(), '计算机科学')
  assert.equal(await textbox(page, '教育背景').inputValue(), education)
  await page.getByRole('button', {name: /移除.*英国/}).waitFor()
  await removeCanada.waitFor()
  await removeCanada.click()
  assert.equal(await year.inputValue(), '2031')
  const schoolError = page.getByText('请选择匹配结果，或手动保留已输入的内容。', {exact: true})
  for (const [query, expectedStatus] of [
    ['zhengzhou', /找到 [1-9]\d* 条匹配结果。/],
    [unknownSchool, /本地索引中没有匹配结果。/],
  ]) {
    await school.fill(query)
    await schoolError.waitFor({state: 'hidden'})
    assert.match(await resultStatus.textContent(), expectedStatus)
    await saveButton(page).click()
    await schoolError.waitFor()
    await school.and(page.locator(':focus')).waitFor()
    assert.equal(await school.inputValue(), query)
    assert.equal(await schoolError.getAttribute('role'), 'alert')
    assert.equal(await school.getAttribute('aria-describedby'), await schoolError.getAttribute('id'))
    assert.equal(await resultStatus.textContent(), '')
  }
  assert.deepEqual((await readProfile(page)).fields.school, fields.school)
  await school.fill(`${unknownSchool} `)
  await schoolError.waitFor({state: 'hidden'})
  assert.equal(await resultStatus.textContent(), '本地索引中没有匹配结果。')
  const customVersion = (await readProfile(page)).version
  await school.press('Tab')
  await manualSchool.and(page.locator(':focus')).waitFor()
  await manualSchool.press('Enter')
  assert.equal((await readProfile(page)).version, customVersion, 'explicit manual selection must not submit the profile')
  await subject.fill(customSubject)
  await button(page, '手动保留意向专业').click()
  await intake.selectOption('undecided')
  const customFields = await saveProfile(page)
  assert.deepEqual(customFields.school, {kind: 'custom', label: unknownSchool})
  assert.deepEqual(customFields.intended_subject, {kind: 'custom', label: customSubject})
  assert.deepEqual(customFields.intake_choice, {kind: 'undecided'})
  assert.deepEqual(customFields.destination_choices.map(choice => choice.code), ['GB'])
  assert.equal(customFields.education, education)
  await page.reload()
  await openProfile(page)
  assert.equal(await school.inputValue(), unknownSchool)
  assert.equal(await subject.inputValue(), customSubject)
  assert.equal(await intake.inputValue(), 'undecided')
  await page.getByRole('button', {name: /移除.*英国/}).waitFor()
  assert.equal(await removeCanada.count(), 0)
}))

async function leaveProfile(page, accept) {
  const confirmed = page.waitForEvent('dialog').then(async dialog => {
    const type = dialog.type()
    const message = dialog.message()
    if (accept) await dialog.accept()
    else await dialog.dismiss()
    assert.equal(type, 'confirm')
    assert.match(message, /资料还有未保存的编辑/)
  })
  await Promise.all([confirmed, button(navigation(page), '首页').click()])
}

test('first chat uses offline replies and an explicit preference proposal can be dismissed', profileBrowserOptions, async () => fixturePage(async page => {
  const original = await readProfile(page)
  await button(page, '问小渡').click()
  const transcript = page.getByRole('region', {name: '聊天记录'})
  const proposal = transcript.getByRole('region', {name: '确认偏好变更', exact: true})
  async function send(text) {
    await page.locator('#assistant-input').fill(text)
    await button(page, '发送消息').click()
  }

  await send('hi')
  await transcript.getByText(/^你好，我是小渡。这里是离线体验/).waitFor()
  await send('我第一次准备申请国外硕士，还没选国家，应该先做什么？')
  await transcript.getByText(/离线体验暂时无法回答.*按目标学位和学科筛选本地项目/).waitFor()
  await send('查看已保存的申请')
  await transcript.getByText(/^本机还没有保存的申请/).waitFor()
  assert.equal(await proposal.count(), 0)
  assert.equal((await readProfile(page)).version, original.version)

  await send(preferenceRequest)
  await proposal.getByText('博士', {exact: true}).waitFor()
  await proposal.getByText(assistantPreference, {exact: true}).waitFor()
  assert.equal(await proposal.count(), 1)
  assert.equal(await transcript.getByText(/Proposed preference change:/).count(), 0)
  assert.equal((await readProfile(page)).version, original.version)
  await transcript.getByText(/^对话详情/).click()
  await transcript.getByText('技术诊断（原始记录）', {exact: true}).click()
  await transcript.getByText('工具结果 · update_preferences', {exact: true}).click()
  await transcript.getByText(/"operation":\s*"update_preferences"/).waitFor()
  assert.equal(await transcript.getByText(/confirm preference [a-f0-9]{20}/).count(), 0)
  assert.equal(await transcript.getByText(/"token":/).count(), 0)
  await transcript.getByText(/^对话详情/).click()

  const dismissed = await reviewPreference(page, button(proposal, '暂不保存'), 'dismiss_preference', 'dismissed')
  assert.equal(dismissed.saved, false)
  await transcript.getByText('已取消偏好变更。', {exact: true}).waitFor()
  await proposal.getByText('未保存', {exact: true}).waitFor()
  assert.equal(await transcript.getByText('暂不保存偏好变更', {exact: true}).count(), 0)
  assert.equal(await button(proposal, '确认保存偏好').count(), 0)
  const unchanged = await readProfile(page)
  assert.equal(unchanged.version, original.version)
  assert.equal(unchanged.fields.study_preferences, initialPreference)
  assert.equal(unchanged.fields.degree_goal, 'master')
}))

test('a retained preference summary remains visible when its review card cannot be rendered', profileBrowserOptions, async () => fixturePage(async page => {
  await page.route(/\/api\/chats\/[^/?]+$/, async route => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const result = await response.json()
    const tool = result.data?.messages.find(item => item.role === 'tool' && item.name === 'update_preferences')
    if (tool) {
      const receipt = JSON.parse(tool.text)
      delete receipt.data.proposal.token
      delete receipt.data.proposal.expected_version
      delete receipt.data.proposal.confirmation
      tool.text = JSON.stringify(receipt)
    }
    await route.fulfill({response, json: result})
  })
  await button(page, '问小渡').click()
  await page.locator('#assistant-input').fill(preferenceRequest)
  await button(page, '发送消息').click()
  const transcript = page.getByRole('region', {name: '聊天记录'})
  await transcript.getByText(/^Proposed preference change:.*"degree_goal": "phd"/).waitFor()
  assert.equal(await transcript.getByRole('region', {name: '确认偏好变更'}).count(), 0)
}))

test('profile stay and assistant conflict preserve the local draft until explicit save', profileBrowserOptions, async () => fixturePage(async page => {
  const draft = textbox(page, '学习偏好与个人目标')
  const degree = combo(page, '目标学位')
  await draft.fill('Synthetic local draft')
  await draft.evaluate(element => element.setSelectionRange(10, 10))
  await leaveProfile(page, false)
  await draft.and(page.locator(':focus')).waitFor()
  assert.equal(await draft.evaluate(element => element.selectionStart), 10)
  assert.equal(await draft.inputValue(), 'Synthetic local draft')
  await draft.press('End')
  await draft.pressSequentially(' edited')
  const edited = 'Synthetic local draft edited'
  assert.equal(await draft.inputValue(), edited)

  await button(page, '问小渡').click()
  const assistantInput = page.locator('#assistant-input')
  await assistantInput.fill(preferenceRequest)
  await button(page, '发送消息').click()
  const proposal = page.getByRole('region', {name: '确认偏好变更', exact: true})
  await proposal.getByText(assistantPreference, {exact: true}).waitFor()
  const beforeReview = await readProfile(page)
  assert.equal(beforeReview.fields.study_preferences, initialPreference)
  const confirmed = await reviewPreference(page, button(proposal, '确认保存偏好'), 'confirm_preference', 'confirmed')
  assert.equal(confirmed.saved, true)
  assert.equal(confirmed.version, beforeReview.version + 1)
  await page.getByText('偏好已保存。', {exact: true}).waitFor()
  await button(page, '收起 小渡 助手').click()

  const conflict = page.getByRole('region', {name: '资料更新冲突', exact: true})
  await conflict.waitFor()
  await conflict.getByText('查看最新保存的资料', {exact: true}).click()
  await conflict.getByText(assistantPreference, {exact: true}).waitFor()
  await conflict.getByText('博士', {exact: true}).waitFor()
  await conflict.getByText(education, {exact: true}).waitFor()
  assert.equal(await draft.inputValue(), edited)
  assert.equal(await degree.inputValue(), 'master')
  assert.equal(await saveButton(page).isDisabled(), true)
  await button(conflict, '保留我的修改并核对最新资料').click()
  await conflict.waitFor({state: 'hidden'})
  assert.equal(await draft.inputValue(), edited)
  assert.equal(await degree.inputValue(), 'phd')
  const saved = await saveProfile(page)
  assert.equal(saved.study_preferences, edited)
  assert.equal(saved.degree_goal, 'phd')
  assert.equal(saved.education, education)

  await draft.fill('Synthetic discarded change')
  await leaveProfile(page, true)
  await openProfile(page)
  assert.equal(await draft.inputValue(), edited)
  assert.equal(await degree.inputValue(), 'phd')
}))
