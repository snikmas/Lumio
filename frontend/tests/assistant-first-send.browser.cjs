const {chinese} = require('./academic-labels.cjs')
const assert = require('node:assert/strict')
const {test} = require('node:test')
const {setTimeout: delay} = require('node:timers/promises')
const {options, withAssistant, button, openAssistant, selectedChat, grant} = require('./assistant-fixture.cjs')

const assistant = page => page.locator('#agent-chat-panel')
const send = page => button(assistant(page), '发送消息')
const approve = page => button(assistant(page), '允许并发送')
const decline = page => button(assistant(page), '暂不发送')
const retry = page => button(assistant(page), '重试同一请求')
const input = page => assistant(page).locator('#assistant-input')
const prompt = description => `Synthetic ${description} ${crypto.randomUUID()}`
const pathOf = request => new URL(request.url()).pathname
const submitted = (page, question) => assistant(page).getByLabel('聊天记录').getByText(question, {exact: true})
const answer = page => assistant(page).locator('article.assistant-message-agent .assistant-message-body p').first()

async function start(page, question) {
  await page.goto('/')
  await openAssistant(page)
  await input(page).fill(question)
}

async function callsFor(api, question) {
  return (await api('/_test/assistant-calls')).filter(call => call.message === question)
}

async function assertOneTurn(page, api, question) {
  await answer(page).waitFor()
  await page.waitForFunction(() => !document.querySelector('#assistant-input').value)
  const id = await selectedChat(page)
  assert.ok(id)
  const chat = await api(`/chats/${id}`)
  assert.deepEqual(chat.messages.filter(item => item.role === 'human').map(item => item.text), [question])
  assert.deepEqual(await callsFor(api, question), [{message: question, route: chat.route}])
  assert.equal((await api('/chats')).filter(item => item.session_id === id).length, 1)
  return chat
}

function observeWrites(page) {
  const writes = []
  page.on('request', request => {
    const path = pathOf(request)
    if (path.startsWith('/api/chats') && request.method() !== 'GET') {
      writes.push({path, method: request.method(), body: request.postDataJSON()})
    }
  })
  return writes
}

async function eventually(read, description) {
  const deadline = Date.now() + 10000
  while (Date.now() < deadline) {
    const value = await read()
    if (value) return value
    await delay(100)
  }
  assert.fail(`Timed out waiting for ${description}`)
}

test('first Send reserves one local chat and declining keeps its draft outside history', options, async () => {
  await withAssistant(async (page, api) => {
    const question = prompt('first question')
    const before = (await api('/chats')).map(chat => chat.session_id)
    const writes = observeWrites(page)
    await start(page, question)
    await assistant(page).getByPlaceholder('你想处理什么？').waitFor()
    assert.equal(await selectedChat(page), null)
    await send(page).dblclick()
    await approve(page).waitFor()
    const id = await selectedChat(page)
    const chat = await api(`/chats/${id}`)
    const model = (await api('/settings/ai')).choices.find(choice => choice.route === chat.route)
    const notice = assistant(page).getByRole('region', {name: '允许本次对话使用云端模型？'})
    const disclosure = await notice.innerText()
    for (const concept of ['消息', '工具结果', '申请偏好', '申请任务信息', '文档原件保留在本机', model.provider_label, model.model_label]) {
      assert.ok(disclosure.includes(concept), `Expected the approval notice to disclose ${concept}`)
    }
    assert.equal(chat.cloud_consent, false)
    assert.deepEqual(chat.messages, [])
    assert.deepEqual(writes.map(write => write.path), ['/api/chats'])
    assert.equal(writes[0].body.reservation, true)
    assert.equal(await input(page).inputValue(), question)
    await decline(page).click()
    await approve(page).waitFor({state: 'hidden'})
    assert.equal(await input(page).inputValue(), question)
    assert.deepEqual(await callsFor(api, question), [])
    assert.deepEqual((await api('/chats')).map(item => item.session_id), before)

    await send(page).click()
    await approve(page).dblclick()
    assert.equal((await assertOneTurn(page, api, question)).session_id, id)
    assert.deepEqual(writes.map(write => write.path), ['/api/chats', `/api/chats/${id}/consent`, `/api/chats/${id}/actions`])
    assert.equal(writes[1].body.expected_route, chat.route)
    assert.equal(writes[1].body.expected_consent_revision, chat.consent_revision)
  })
})

for (const stage of ['reservation', 'approval']) {
  test(`a committed ${stage} with a lost response recovers through its durable receipt`, options, async () => {
    await withAssistant(async (page, api) => {
      const question = prompt(`lost ${stage}`)
      const writes = observeWrites(page)
      let receiptPath
      let lostAction
      let allowReceipt = false
      let receiptReads = 0
      await page.route(/\/api\/chats(?:\/|$)/, async route => {
        const request = route.request()
        const path = pathOf(request)
        if (request.method() === 'GET') {
          if (path === receiptPath) {
            receiptReads++
            return allowReceipt ? route.continue() : route.abort('connectionreset')
          }
          return route.continue()
        }

        const target = {
          reservation: request.method() === 'POST' && path === '/api/chats',
          approval: request.method() === 'PUT' && path.endsWith('/consent'),
        }[stage]
        if (!target || lostAction) return route.continue()
        lostAction = request.postDataJSON().action_id
        const scope = stage === 'approval' ? path.replace(/\/consent$/, '') : path
        receiptPath = `${scope}/actions/${lostAction}`
        const response = await route.fetch()
        if (!response.ok()) return route.fulfill({response})
        return route.abort('connectionreset')
      })

      await start(page, question)
      await send(page).click()
      if (stage !== 'reservation') await approve(page).click()
      await retry(page).waitFor()
      assert.equal(await input(page).inputValue(), question)
      assert.ok(lostAction)
      assert.equal((await api(receiptPath.replace(/^\/api/, ''))).id, lostAction)
      assert.deepEqual(await callsFor(api, question), [])
      allowReceipt = true
      await retry(page).click()
      if (stage === 'reservation') await approve(page).click()
      await assertOneTurn(page, api, question)
      assert.ok(receiptReads > 0, 'the browser recovered from the action receipt')
      assert.equal(writes.filter(write => write.body?.action_id === lostAction).length, 1)
      assert.equal(writes.length, 3)
    })
  })
}

async function loseMessageAcknowledgement(page, question, withholdInlineReceipt) {
  let messageAction
  let inlineReceiptAvailable = !withholdInlineReceipt
  await page.route(/\/api\/chats\/[^/]+(?:\/actions(?:\/[^/]+)?)?$/, async route => {
    const request = route.request()
    const path = pathOf(request)
    if (!messageAction && request.method() === 'POST' && path.endsWith('/actions')) {
      const body = request.postDataJSON()
      if (body.operation === 'message' && body.message === question) {
        messageAction = {id: body.action_id, chatPath: path.replace(/\/actions$/, ''), receiptPath: `${path}/${body.action_id}`}
        const response = await route.fetch()
        if (!response.ok()) return route.fulfill({response})
        return route.abort('connectionreset')
      }
    }
    if (!messageAction || inlineReceiptAvailable || request.method() !== 'GET') return route.continue()
    if (path === messageAction.chatPath) {
      const response = await route.fetch()
      if (!response.ok()) return route.fulfill({response})
      const envelope = await response.json()
      envelope.data.actions = envelope.data.actions.filter(item => item.id !== messageAction.id)
      return route.fulfill({response, json: envelope})
    }
    if (path === messageAction.receiptPath) {
      // Keep the chat projection stale until the retry or reload has obtained
      // its exact receipt. Otherwise an ordinary refresh can win the race.
      const response = await route.fetch()
      await route.fulfill({response})
      if (response.ok()) inlineReceiptAvailable = true
      return
    }
    return route.continue()
  })
}

function findMessageWrite(writes, question) {
  return writes.find(write => write.body?.operation === 'message' && write.body.message === question)
}

async function assertRecoveredMessage(page, api, question, writes) {
  const chat = await assertOneTurn(page, api, question)
  const path = `/api/chats/${chat.session_id}`
  assert.deepEqual(writes.map(({method, path}) => `${method} ${path}`), [
    'POST /api/chats', `PUT ${path}/consent`, `POST ${path}/actions`,
  ])
  const ids = writes.map(write => write.body.action_id)
  assert.ok(ids.every(id => typeof id === 'string' && id))
  assert.equal(new Set(ids).size, 3)
  assert.equal(findMessageWrite(writes, question)?.body.action_id, ids[2])
  const receipt = chat.actions.find(item => item.id === ids[2])
  assert.equal(receipt?.operation, 'message')
  assert.equal(receipt?.result?.ok, true)
  await retry(page).waitFor({state: 'hidden'})
  return chat
}

test('ordinary chat refresh reconciles a lost message acknowledgement without another write', options, async () => {
  await withAssistant(async (page, api) => {
    const question = prompt('automatic recovery after lost send')
    const writes = observeWrites(page)
    const reads = []
    page.on('request', request => {if (request.method() === 'GET') reads.push(pathOf(request))})
    await loseMessageAcknowledgement(page, question, false)
    await start(page, question)
    await send(page).click()
    const lostResponse = page.waitForEvent('requestfailed', request => {
      const write = findMessageWrite(writes, question)
      return write && request.method() === 'POST' && pathOf(request) === write.path &&
        request.postDataJSON().action_id === write.body.action_id
    })
    const readChatReceipt = page.waitForResponse(async response => {
      const write = findMessageWrite(writes, question)
      if (!write || !response.ok() || response.request().method() !== 'GET' ||
          pathOf(response.request()) !== write.path.replace(/\/actions$/, '')) return false
      const {data: {actions}} = await response.json()
      return actions.some(item => item.id === write.body.action_id && item.result?.ok)
    })
    await approve(page).click()
    await lostResponse
    await readChatReceipt
    await assertRecoveredMessage(page, api, question, writes)
    const write = findMessageWrite(writes, question)
    assert.ok(!reads.includes(`${write.path}/${write.body.action_id}`), 'ordinary refresh should use the inline receipt')
  })
})

for (const recovery of ['retry', 'reload']) {
  test(`${recovery} reads the exact lost-message receipt without dispatching again`, options, async () => {
    await withAssistant(async (page, api) => {
      const question = prompt(`${recovery} after lost send`)
      const writes = observeWrites(page)
      await loseMessageAcknowledgement(page, question, true)
      await start(page, question)
      await send(page).click()
      await approve(page).click()
      await retry(page).waitFor()
      assert.equal(await input(page).inputValue(), question)
      assert.equal((await callsFor(api, question)).length, 1)
      const write = findMessageWrite(writes, question)
      assert.ok(write)
      const receiptPath = `${write.path}/${write.body.action_id}`
      const id = await selectedChat(page)
      const readReceipt = page.waitForResponse(response => response.ok() && response.request().method() === 'GET' && pathOf(response.request()) === receiptPath)
      if (recovery === 'retry') {
        await retry(page).click()
      } else {
        await page.reload()
        await openAssistant(page)
      }
      const {data: receipt} = await (await readReceipt).json()
      assert.equal(receipt.id, write.body.action_id)
      assert.equal(receipt.result?.ok, true)
      assert.equal((await assertRecoveredMessage(page, api, question, writes)).session_id, id)
    })
  })
}

test('a recovered approval remains revocable and requires confirmation before a newly entered question', options, async () => {
  await withAssistant(async (page, api) => {
    const question = prompt('reloaded approval')
    const writes = observeWrites(page)
    await page.route('**/api/chats/*/consent', async route => {
      const response = await route.fetch()
      if (!response.ok()) return route.fulfill({response})
      return route.abort('connectionreset')
    }, {times: 1})

    await start(page, question)
    await send(page).click()
    await approve(page).click()
    await retry(page).waitFor()
    const id = await selectedChat(page)
    const firstGrant = writes.find(write => write.path.endsWith('/consent'))
    assert.equal((await api(`/chats/${id}`)).cloud_consent, true)
    assert.deepEqual(await callsFor(api, question), [])

    const receiptPath = `/api/chats/${id}/actions/${firstGrant.body.action_id}`
    const readReceipt = page.waitForResponse(response => pathOf(response.request()) === receiptPath && response.ok())
    await page.reload()
    await readReceipt
    await page.locator('.workspace-menu > summary').click()
    await button(page, '设置').click()
    const privacy = page.locator('.settings-section').filter({has: page.getByRole('heading', {name: '对话隐私', exact: true})})
    await privacy.getByText('当前对话：已允许云端处理', {exact: true}).waitFor()
    await privacy.getByText('继续发送前需再次确认授权。', {exact: true}).waitFor()
    const revoke = button(privacy, '撤销此对话授权')
    await revoke.waitFor()
    assert.equal(await revoke.isEnabled(), true)

    await openAssistant(page)
    await input(page).fill(question)
    await send(page).click()
    await approve(page).waitFor()
    assert.deepEqual(await callsFor(api, question), [])
    assert.equal(writes.filter(write => write.path.endsWith('/consent')).length, 1)
    await approve(page).click()
    assert.equal((await assertOneTurn(page, api, question)).session_id, id)
    const grants = writes.filter(write => write.path.endsWith('/consent'))
    assert.equal(grants.length, 2)
    assert.notEqual(grants[0].body.action_id, grants[1].body.action_id)
  })
})

test('retrying an undelivered reservation sends the same action ID once more', options, async () => {
  await withAssistant(async (page, api) => {
    const question = prompt('undelivered reservation')
    const writes = observeWrites(page)
    let missing = true
    await page.route('**/api/chats', route => {
      if (route.request().method() !== 'POST' || !missing) return route.continue()
      missing = false
      return route.abort('connectionreset')
    })
    await start(page, question)
    await send(page).click()
    await retry(page).waitFor()
    assert.equal(await input(page).inputValue(), question)
    await retry(page).click()
    await approve(page).click()
    await assertOneTurn(page, api, question)
    const reservations = writes.filter(write => write.path === '/api/chats')
    assert.equal(reservations.length, 2)
    assert.deepEqual(reservations[0].body, reservations[1].body)
  })
})

test('a lost approval invalidated by revocation cannot dispatch the draft on recovery', options, async () => {
  await withAssistant(async (page, api) => {
    const question = prompt('revoked approval')
    const writes = observeWrites(page)
    let drop = true
    await page.route('**/api/chats/*/consent', async route => {
      if (!drop || route.request().postDataJSON()?.granted !== true) return route.continue()
      drop = false
      const response = await route.fetch()
      if (!response.ok()) return route.fulfill({response})
      const id = await selectedChat(page)
      await api(`/chats/${id}/consent`, 'PUT', {granted: false})
      return route.abort('connectionreset')
    })
    await start(page, question)
    await send(page).click()
    await approve(page).click()
    await retry(page).click()
    await retry(page).waitFor({state: 'hidden'})
    assert.equal(await input(page).inputValue(), question)
    assert.deepEqual(await callsFor(api, question), [])
    assert.equal(writes.filter(write => write.path.endsWith('/actions')).length, 0)
    await send(page).click()
    await approve(page).click()
    await assertOneTurn(page, api, question)
    const grants = writes.filter(write => write.path.endsWith('/consent'))
    assert.equal(grants.length, 2)
    assert.notEqual(grants[0].body.action_id, grants[1].body.action_id)
    assert.ok(grants[1].body.expected_consent_revision > grants[0].body.expected_consent_revision)
  })
})

for (const {control, endpoint, preservesConsent} of [
  {control: '停止生成', endpoint: 'stop', preservesConsent: true},
  {control: '撤销此对话授权', endpoint: 'consent', preservesConsent: false},
  {control: '取消此对话全部工作并撤销授权', endpoint: 'cancel-work', preservesConsent: false},
]) {
  test(`${control} remains operable while a model turn is in progress`, options, async () => {
    await withAssistant(async (page, api) => {
      const question = prompt('delayed question')
      await start(page, question)
      await send(page).click()
      await approve(page).click()
      await eventually(async () => (await callsFor(api, question)).length === 1, 'synthetic inference to start')
      const id = await selectedChat(page)
      const path = `/chats/${id}`
      const before = await api(path)
      try {
        const response = page.waitForResponse(result => new URL(result.url()).pathname === `/api${path}/${endpoint}` && result.request().method() !== 'GET')
        await button(assistant(page), control).click()
        assert.equal((await response).ok(), true)
        assert.equal((await api(path)).cloud_consent, preservesConsent)
      } finally {
        await api('/_test/assistant-release', 'POST', {message: question})
      }
      await eventually(async () => {
        const chat = await api(path)
        return chat.actions.find(item => item.operation === 'message' && item.state !== 'pending')
      }, 'the original action to settle')
      assert.equal((await callsFor(api, question)).length, 1)
      const view = await api(path)
      assert.equal(view.messages.filter(item => item.text === question).length, 1)
      assert.equal(view.cloud_consent, preservesConsent)
      if (preservesConsent) assert.equal(view.consent_revision, before.consent_revision)
      else assert.ok(view.consent_revision > before.consent_revision)

      await page.reload()
      await openAssistant(page)
      const nextQuestion = prompt('after stop')
      if (!preservesConsent && view.pending.length) {
        // Revocation can retain an interrupted reply for deliberate recovery.
        await button(assistant(page), '明确继续').click()
      } else {
        await input(page).fill(nextQuestion)
        await send(page).click()
      }
      if (preservesConsent) {
        await eventually(async () => (await callsFor(api, nextQuestion)).length === 1, 'next turn to use retained consent')
        assert.equal(await approve(page).count(), 0)
      } else {
        await button(assistant(page), view.pending.length ? '允许并继续' : '允许并发送').waitFor()
        assert.deepEqual(await callsFor(api, nextQuestion), [])
        assert.equal((await callsFor(api, question)).length, 1)
      }
    })
  })
}

for (const failure of [
  {name: 'quota', code: 'subscription_quota_exceeded', text: '所选模型的额度已用完'},
  {name: 'unavailable', code: 'subscription_model_unavailable', text: '当前模型不可用'},
]) {
  test(`${failure.name} preserves the question and exposes a recovery control`, options, async () => {
    await withAssistant(async (page, api) => {
      const question = prompt(`${failure.name} question`)
      await start(page, question)
      await send(page).click()
      await approve(page).click()
      await assistant(page).getByText(failure.text, {exact: false}).first().waitFor()
      const view = await api(`/chats/${await selectedChat(page)}`)
      assert.equal(view.error_code, failure.code)
      assert.equal(await input(page).inputValue(), question)
      await submitted(page, question).waitFor()
      await button(assistant(page), '停止生成').waitFor()
      await button(assistant(page), failure.name === 'quota' ? '明确继续' : '打开模型设置').waitFor()
      assert.deepEqual(await callsFor(api, question), [{message: question, route: view.route}])
    })
  })
}

test('browsing other universities preserves the explicitly prepared programme and intake', options, async () => {
  await withAssistant(async (page, api) => {
    const {session_id: id} = await api('/chats', 'POST', {action_id: crypto.randomUUID(), title: 'Synthetic selected programme'})
    const path = `/chats/${id}`
    await grant(api, id)
    const {context_revision} = await api(path)
    await api(`${path}/actions`, 'POST', {
      action_id: crypto.randomUUID(), expected_context: context_revision, operation: 'preparation', preparation_operation: 'start',
      arguments: {
        source_url: 'https://www.manchester.ac.uk/study/undergraduate/courses/2027/00558/bsc-computer-science-and-mathematics/',
        intake: 'September 2027',
      },
    })
    const original = await api(path)
    assert.match(original.workflow_summary.label, /Manchester/)
    assert.equal(original.preparation.data.draft.target.intake, 'September 2027')
    await page.addInitScript(id => sessionStorage.setItem('jingdong-chat-id', id), id)
    await page.goto('/')
    await openAssistant(page)
    const selected = assistant(page).locator('.assistant-target')
    await selected.getByText(/曼彻斯特大学/).first().waitFor()
    const target = await selected.innerText()
    await page.getByRole('navigation', {name: '主导航'}).getByRole('button', {name: '探索', exact: true}).click()
    const cards = page.locator('.university-card').filter({hasNotText: '曼彻斯特大学'}).getByRole('button', {name: /查看大学详情/})
    const titles = new Set()
    for (const index of [0, 1]) {
      await cards.nth(index).click()
      const heading = page.locator('.university-profile').getByRole('heading').first()
      titles.add(await heading.innerText())
      assert.equal(await selected.innerText(), target)
      assert.equal(await selectedChat(page), id)
      assert.equal((await api(path)).context_revision, original.context_revision)
      await button(page, '返回大学列表').click()
    }
    assert.equal(titles.size, 2)
  })
})

for (const pinned of [false, true]) {
  test(`programme context is visible and sent once ${pinned ? 'with a different pinned application' : 'in a new chat'}`, options, async () => {
    await withAssistant(async (page, api) => {
      const catalogue = await api('/catalogue?limit=100')
      const programme = catalogue.entries.find(item => item.name === 'MSc Advanced Computer Science' && item.target.institution.includes('Manchester'))
      assert.ok(programme)
      let applicationId = null
      if (pinned) {
        const create = async title => (await api('/chats', 'POST', {action_id: crypto.randomUUID(), title})).session_id
        const action = async (id, operation, fields) => api(`/chats/${id}/actions`, 'POST', {
          action_id: crypto.randomUUID(), operation, expected_context: (await api(`/chats/${id}`)).context_revision, ...fields,
        })
        const seed = await create('Synthetic BSc application seed')
        await grant(api, seed)
        await action(seed, 'preparation', {preparation_operation: 'start', arguments: {
          source_url: 'https://www.manchester.ac.uk/study/undergraduate/courses/2027/00558/bsc-computer-science-and-mathematics/',
          intake: 'September 2027',
        }})
        const workflow = (await api(`/chats/${seed}`)).workflow_summary
        const saved = await action(seed, 'preparation', {preparation_operation: 'save', arguments: {
          workflow_id: workflow.workflow_id, workflow_revision: workflow.workflow_revision,
        }})
        applicationId = saved.result.data.application_id
        const id = await create('Synthetic pinned admission')
        await action(id, 'select', {application_id: applicationId})
        assert.equal((await api(`/chats/${id}`)).selected_application_id, applicationId)
        await page.addInitScript(id => sessionStorage.setItem('jingdong-chat-id', id), id)
      }

      const writes = observeWrites(page)
      await page.goto('/')
      await button(page.getByRole('navigation', {name: '主导航'}), '探索').click()
      await page.getByRole('textbox', {name: '搜索大学、项目、学科或资助'}).fill('Manchester')
      await button(page, '项目与资助').click()
      await button(page, chinese(programme.name)).click()
      const contextual = button(page, '打开助手').first()
      await contextual.click()
      const panel = assistant(page)
      const reference = panel.locator('.assistant-read-scope')
      await reference.getByText(chinese(programme.name), {exact: true}).waitFor()
      if (pinned) await panel.locator('.assistant-target').getByText(/录取申请/).waitFor()
      const question = prompt('requirements for this programme')
      await input(page).fill(question)
      await send(page).click()
      await panel.getByRole('region', {name: '允许本次对话使用云端模型？'}).getByText(new RegExp(chinese(programme.name))).waitFor()
      await approve(page).click()
      await assertOneTurn(page, api, question)
      await reference.waitFor({state: 'hidden'})
      const id = await selectedChat(page)
      const sent = writes.find(write => write.body.operation === 'message')
      assert.deepEqual(sent.body.catalogue_reference, {opportunity_id: programme.opportunity_id, filters: {query: 'Manchester'}})
      assert.equal((await api(`/chats/${id}`)).selected_application_id, applicationId)

      await button(panel, '收起 小渡 助手').click()
      await contextual.click()
      await reference.waitFor()
      await button(panel, '收起 小渡 助手').click()
      await openAssistant(page)
      assert.equal(await reference.count(), 0)
      const unrelated = prompt('unrelated question')
      await input(page).fill(unrelated)
      await send(page).click()
      await eventually(async () => (await callsFor(api, unrelated)).length === 1, 'unrelated turn')
      assert.equal(writes.find(write => write.body.message === unrelated).body.catalogue_reference, undefined)
    })
  })
}


test('explicit application switches, scoped history and collapse preserve the original draft', options, async () => {
  await withAssistant(async (page, api) => {
    const [first, second] = await api('/_test/application-pair', 'POST')
    async function chatFor(applicationId) {
      const {session_id: id} = await api('/chats', 'POST', {action_id: crypto.randomUUID(), title: 'Synthetic programme'})
      const {context_revision} = await api(`/chats/${id}`)
      await api(`/chats/${id}/actions`, 'POST', {
        action_id: crypto.randomUUID(), expected_context: context_revision, operation: 'select', application_id: applicationId,
      })
      return id
    }
    const a = {id: await chatFor(first), applicationId: first}
    const otherChatForA = await chatFor(first)
    const b = {applicationId: second}
    const detail = await api('/applications/' + second)
    if (detail.journey) {
      await api('/applications/' + second + '/lifecycle', 'PUT', {
        action_id: crypto.randomUUID(), expected_version: detail.journey.version,
        operation: 'institution_acknowledged', value: 'Synthetic acknowledgement',
      })
      assert.equal((await api('/applications/' + first)).journey.stage, 'prepare')
      assert.equal((await api('/applications/' + second)).journey.stage, 'waiting')
    } else {
      // Exercise Home's optional detail contract when running against the older backend.
      const stages = new Map([[first, 'prepare'], [second, 'waiting']])
      await page.route(url => url.pathname.startsWith('/api/applications/') && stages.has(url.pathname.split('/').at(-1)), async route => {
        const response = await route.fetch()
        const envelope = await response.json()
        const id = envelope.data.application.application_id
        envelope.data.journey = {application_id: id, stage: stages.get(id)}
        await route.fulfill({response, json: envelope})
      })
    }
    await page.addInitScript(({a}) => {
      sessionStorage.setItem('jingdong-chat-id', a.id)
      sessionStorage.setItem('jingdong-application-id', a.applicationId)
      localStorage.setItem('lumio-language', 'en')
    }, {a})
    await page.goto('/#applications')
    const selectRecord = page.locator('.task-selector select')
    await selectRecord.selectOption(a.applicationId)
    await button(page, 'Ask Lumio').click()
    const panel = assistant(page)
    await panel.getByPlaceholder('Which documents do I still need?').waitFor()
    assert.equal(await panel.getByText(/Select a preparation task using Change/).count(), 0)
    const draft = prompt('transcript draft')
    await input(page).fill(draft)
    const writes = observeWrites(page)
    await selectRecord.selectOption(b.applicationId)
    const resume = panel.getByRole('button', {name: /^Continue with /})
    await resume.waitFor()
    assert.equal(await selectedChat(page), a.id)
    assert.equal(await input(page).inputValue(), draft)
    assert.equal(await input(page).getAttribute('placeholder'), 'Which documents do I still need?')
    assert.deepEqual(writes, [])
    await resume.click()
    await panel.getByPlaceholder('Is there a follow-up due?').waitFor()
    const bChat = await selectedChat(page)
    assert.notEqual(bChat, a.id)
    const fresh = await api(`/chats/${bChat}`)
    assert.equal(fresh.selected_application_id, b.applicationId)
    assert.equal(fresh.cloud_consent, false)
    assert.deepEqual(fresh.messages, [])
    // A has two conversations with the same title. Select the exact session that owns the draft.
    await selectRecord.selectOption(a.applicationId)
    await resume.click()
    const history = panel.locator('#assistant-chat')
    await history.waitFor()
    const entries = await history.locator('option').evaluateAll(items => items.filter(o => o.value).map(o => o.value))
    assert.deepEqual(new Set(entries), new Set([a.id, otherChatForA]))
    assert.match(await history.locator(`option[value="${a.id}"]`).innerText(), /Draft/)
    await history.selectOption(a.id)
    await panel.getByPlaceholder('Which documents do I still need?').waitFor()
    assert.equal(await input(page).inputValue(), draft)
    await panel.getByRole('button', {name: 'Minimize Lumio'}).click()
    await button(page, 'Ask Lumio').click()
    assert.equal(await input(page).inputValue(), draft)
    await selectRecord.selectOption(b.applicationId)
    await resume.click()
    await panel.getByPlaceholder('Is there a follow-up due?').waitFor()
    assert.equal(await selectedChat(page), bChat)
    await panel.getByRole('button', {name: 'Start a new conversation'}).click()
    await panel.getByPlaceholder('What would you like to work on?').waitFor()
    const general = await api(`/chats/${await selectedChat(page)}`)
    assert.equal(general.selected_application_id, null)
    assert.equal(general.cloud_consent, false)
    assert.equal(writes.filter(write => write.body?.operation === 'message').length, 0)
  })
})

test('retained answer sources stay with their own reply and ignore prose URLs', options, async () => {
  await withAssistant(async (page, api) => {
    const {session_id: id} = await api('/chats', 'POST', {action_id: crypto.randomUUID(), title: 'Synthetic citation UI'})
    const snapshot = await api(`/chats/${id}`)
    const proof = (evidence_id, title, provenance) => ({
      evidence_id, title, provenance, opportunity_id: null, applicability: '样例要求',
      url: 'https://source.example.invalid/retained', excerpt: 'Synthetic retained excerpt.',
      checked_at: '2026-11-17T09:30:00Z', intake: 'September 2027',
    })
    const replies = [
      {id: 'a1', role: 'ai', text: '已查阅来源的回答', citations: [proof('s1', '官方要求', 'maintained')]},
      {id: 'a2', role: 'ai', text: '样例回答', citations: [proof('s2', '样例要求', 'fixture')]},
      {id: 'a3', role: 'ai', text: '其他回答 https://unsupported.example.invalid/'},
    ]
    await page.addInitScript(id => sessionStorage.setItem('jingdong-chat-id', id), id)
    await page.route(url => url.pathname === `/api/chats/${id}`, route =>
      route.fulfill({json: {ok: true, data: {...snapshot, messages: replies}}}))
    await page.goto('/')
    await openAssistant(page)
    const messages = assistant(page).locator('article.assistant-message-agent')
    for (let i = 0; i < 2; i++) {
      const reply = messages.filter({hasText: replies[i].text})
      await reply.getByText('本次回答查阅的来源（1）', {exact: true}).click()
      await reply.getByText(replies[i].citations[0].title, {exact: true}).waitFor()
      await reply.getByText('Synthetic retained excerpt.', {exact: true}).waitFor()
      await reply.getByText('适用范围 样例要求', {exact: true}).waitFor()
      await reply.getByText('入学时间 2027 年 9 月', {exact: true}).waitFor()
      await reply.getByText('核对日期 2026-11-17', {exact: false}).waitFor()
    }
    const sourced = messages.filter({hasText: replies[0].text})
    assert.equal(await sourced.getByRole('link', {name: '打开原始来源'}).getAttribute('href'), replies[0].citations[0].url)
    const sample = messages.filter({hasText: replies[1].text})
    await sample.getByText('离线演示资料', {exact: false}).waitFor()
    assert.equal(await sample.getByRole('link').count(), 0)
    const unsupported = messages.filter({hasText: replies[2].text})
    await unsupported.waitFor()
    assert.equal(await unsupported.locator('a').count(), 0)
  })
})

test('assistant formatting keeps sources bounded and diagnostics separate from the summary', options, async () => {
  await withAssistant(async (page, api) => {
    const {session_id: id} = await api('/chats', 'POST', {action_id: crypto.randomUUID(), title: 'Synthetic readable history'})
    const snapshot = await api(`/chats/${id}`)
    const url = 'https://source.example.invalid/retained'
    const messages = [
      {id: 'human', role: 'human', text: 'Latest synthetic question'},
      {id: 'tool', role: 'tool', name: 'synthetic_tool', text: '{"synthetic_debug":"raw tool record"}'},
      {id: 'reply', role: 'ai', text: `请核对**申请要求**。\n\n- *成绩单*\n- 语言成绩\n\n1. 查阅[官方来源](${url}).\n2. 保留[未经核实的链接](https://unsupported.example.invalid/) 原文。\n\n<img src=x onerror="window.syntheticMarkupExecuted=true">`, citations: [{
        evidence_id: 'source', opportunity_id: null, title: 'Synthetic retained source', url,
        excerpt: 'Synthetic source excerpt', checked_at: '2026-11-19T09:35:00Z',
        applicability: null, intake: null, provenance: 'maintained',
      }]},
    ]
    await page.addInitScript(id => sessionStorage.setItem('jingdong-chat-id', id), id)
    await page.route(url => url.pathname === `/api/chats/${id}`, route =>
      route.fulfill({json: {ok: true, data: {...snapshot, messages}}}))
    await page.route(url => url.pathname === '/api/chats', route => route.request().method() === 'GET'
      ? route.fulfill({json: {ok: true, data: [{session_id: id, title: snapshot.title, route: snapshot.route, selected_application_id: null, status: 'idle', created_at: '2026-11-18T09:35:00Z', updated_at: '2026-11-19T09:35:00Z'}]}})
      : route.continue())
    await page.goto('/')
    await openAssistant(page)
    const panel = assistant(page)
    const reply = panel.locator('article.assistant-message-agent')
    const formatted = reply.locator('.assistant-message-body > div').first()
    await reply.locator('strong').filter({hasText: '申请要求'}).waitFor()
    assert.equal(await formatted.locator('ul > li').count(), 2)
    assert.equal(await formatted.locator('ol > li').count(), 2)
    assert.equal(await reply.locator('em').innerText(), '成绩单')
    assert.equal(await reply.getByRole('link', {name: '官方来源', exact: true}).getAttribute('href'), url)
    assert.equal(await reply.getByRole('link', {name: '未经核实的链接', exact: true}).count(), 0)
    assert.equal(await formatted.locator('img, script').count(), 0)
    await reply.getByText('<img src=x onerror="window.syntheticMarkupExecuted=true">', {exact: true}).waitFor()
    assert.equal(await page.evaluate(() => window.syntheticMarkupExecuted), undefined)

    await panel.getByText('历史', {exact: true}).click()
    const historyLabel = await panel.locator(`#assistant-chat option[value="${id}"]`).innerText()
    assert.match(historyLabel, /最近活动 2026\/11\/19/)
    assert.match(historyLabel, /Latest synthetic question/)
    await panel.getByText('历史', {exact: true}).click()
    assert.equal(await panel.getByText(id, {exact: true}).isVisible(), false)
    assert.equal(await panel.getByText('工具结果 · synthetic_tool', {exact: true}).isVisible(), false)
    await panel.getByText('技术诊断（原始记录）', {exact: true}).click()
    await panel.getByText(id, {exact: true}).waitFor()
    await panel.getByText('工具结果 · synthetic_tool', {exact: true}).click()
    await panel.getByText('{"synthetic_debug":"raw tool record"}', {exact: true}).waitFor()
  })
})

for (const conflict of [false, true]) {
  test(`a reviewed preference calls the host directly${conflict ? ' and shows a profile conflict' : ''}`, options, async () => {
    await withAssistant(async (page, api) => {
      const {session_id: id} = await api('/chats', 'POST', {action_id: crypto.randomUUID(), title: 'Synthetic preference UI'})
      const token = '0123456789abcdefabcd'
      const proposalMessageId = 'synthetic-proposal-message'
      const snapshot = await api(`/chats/${id}`)
      let reviewStatus = 'pending'
      await page.addInitScript(id => sessionStorage.setItem('jingdong-chat-id', id), id)
      await page.route(url => url.pathname === `/api/chats/${id}`, route => {
        const messages = [{id: proposalMessageId, role: 'tool', name: 'update_preferences', preference_review_status: reviewStatus,
          text: JSON.stringify({ok: true, data: {saved: false, proposal: {
            token, operation: 'update_preferences', patch: {destinations: ['Canada']},
            confirmation: `confirm preference ${token}`, expected_version: 0,
          }}}),
        }]
        return route.fulfill({json: {ok: true, data: {...snapshot, messages}}})
      })
      const changes = []
      await page.route(url => url.pathname === `/api/chats/${id}/actions`, async route => {
        const request = route.request()
        const body = request.postDataJSON()
        changes.push(body)
        if (body.operation !== 'confirm_preference') return route.abort()
        if (conflict) return route.fulfill({status: 409, json: {ok: false, error: {code: 'profile_conflict', message: 'Synthetic intervening edit'}}})
        reviewStatus = 'confirmed'
        return route.fulfill({json: {ok: true, data: {profile_version: 1}}})
      })
      await page.goto('/')
      await openAssistant(page)
      const panel = assistant(page)
      const confirm = button(panel, '确认保存偏好')
      await panel.getByText('Canada', {exact: true}).waitFor()
      await confirm.click()
      if (conflict) await panel.getByRole('alert').getByText(/资料已在别处更新/).waitFor()
      else await confirm.waitFor({state: 'hidden'})
      assert.equal(changes.length, 1)
      assert.ok(changes[0].action_id)
      assert.equal(changes[0].expected_context, snapshot.context_revision)
      assert.deepEqual(changes[0].arguments, {token, proposal_message_id: proposalMessageId})
      assert.deepEqual((await api('/_test/assistant-calls')).filter(call => call.message.includes(token)), [])
      if (!conflict) {
        await page.reload()
        await openAssistant(page)
        await panel.getByText('Canada', {exact: true}).waitFor()
        await panel.getByText('偏好已更新', {exact: true}).waitFor()
        assert.equal(await confirm.count(), 0)
      }
    })
  })
}


test('an English provider reply displays in Chinese on first send and after reopening', options, async t => {
  await withAssistant(async (page, api) => {
    if (!(await api('/bootstrap')).local_translation) return t.skip('Requires the local setup language pack')
    const question = prompt('English translation example')
    await start(page, question)
    await send(page).click()
    await approve(page).click()
    const body = assistant(page).locator('.assistant-message-agent .assistant-message-body')
    const expectChinese = async () => {
      await body.getByText(/学术支持/).waitFor()
      await body.getByText(/本机参考译文.*查看原始回复/).waitFor()
      assert.doesNotMatch(await body.innerText(), /throughout the semester/)
    }
    await expectChinese()
    const id = await selectedChat(page)
    await page.reload()
    if (!await input(page).isVisible()) await openAssistant(page)
    await expectChinese()
    await body.getByText(/本机参考译文.*查看原始回复/).click()
    await body.getByText('The university offers academic support throughout the semester.', {exact: true}).waitFor()
    assert.equal((await callsFor(api, question)).length, 1)
    assert.equal((await api(`/chats/${id}`)).messages.at(-1).text, 'The university offers academic support throughout the semester.')
  })
})

test('history restores each draft when its conversation is outside the recent list', options, async () => {
  await withAssistant(async (page, api) => {
    const general = prompt('general draft')
    const older = prompt('draft in an older chat')
    await start(page, general)
    const panel = assistant(page)
    await button(panel, '开始新对话').click()
    const olderId = await eventually(() => selectedChat(page), 'explicit new chat')
    await input(page).fill(older)
    await panel.getByText('历史', {exact: true}).click()
    const history = panel.locator('#assistant-chat')
    const olderOption = history.locator(`option[value="${olderId}"]`)
    await olderOption.waitFor({state: 'attached'})
    await button(panel, '通用咨询 · 草稿').click()
    assert.equal(await selectedChat(page), null)
    assert.equal(await input(page).inputValue(), general)

    await send(page).click()
    await approve(page).waitFor()
    const reservedId = await selectedChat(page)
    await decline(page).click()
    assert.notEqual(reservedId, olderId)
    assert.ok((await api('/chats')).some(chat => chat.session_id === olderId))
    assert.ok(!(await api('/chats')).some(chat => chat.session_id === reservedId))

    const truncatedHistory = (await api('/chats')).filter(chat => chat.session_id !== olderId)
    await page.route(/\/api\/chats$/, route => route.fulfill({json: {ok: true, data: truncatedHistory}}))
    const refreshed = page.waitForResponse(response => pathOf(response.request()) === '/api/chats')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await refreshed
    await panel.getByText('历史', {exact: true}).click()
    const reservationOption = history.locator(`option[value="${reservedId}"]`)
    await reservationOption.waitFor({state: 'attached'})
    await olderOption.waitFor({state: 'attached'})
    const labels = [await olderOption.textContent(), await reservationOption.textContent()]
    assert.notEqual(labels[0], labels[1])
    assert.ok(labels.every(label => label.endsWith('草稿')))
    await history.selectOption(olderId)
    assert.equal(await selectedChat(page), olderId)
    assert.equal(await input(page).inputValue(), older)
    await history.selectOption(reservedId)
    assert.equal(await selectedChat(page), reservedId)
    assert.equal(await input(page).inputValue(), general)
    assert.deepEqual(await callsFor(api, general), [])
    assert.deepEqual(await callsFor(api, older), [])
  })
})
