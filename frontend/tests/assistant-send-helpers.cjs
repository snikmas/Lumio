const {openRecord} = require('./catalogue-navigation.cjs')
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
module.exports = {assistant, send, approve, decline, retry, input, prompt, pathOf, submitted, answer, start, callsFor, assertOneTurn, observeWrites, eventually, loseMessageAcknowledgement, findMessageWrite, assertRecoveredMessage}
