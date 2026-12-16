// Exercise the actual route and Node HTTP parser over synthetic in-memory sockets.
// No app server, bound port, provider call or applicant workspace is used.
const assert = require('node:assert/strict')
const {test} = require('node:test')
const http = require('node:http')
const {Duplex} = require('node:stream')
require('./component-loader.cjs')
const route = require('../app/api/[...path]/route.ts')
const turn = () => new Promise(resolve => setImmediate(resolve))

function harness(t) {
  t.mock.timers.enable({apis: ['setTimeout']})
  const deadlines = [], calls = [], writes = [], socketTimeouts = []
  t.mock.method(AbortSignal, 'timeout', milliseconds => {
    deadlines.push(milliseconds)
    const controller = new AbortController()
    setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), milliseconds)
    return controller.signal
  })
  t.mock.method(global, 'fetch', () => {throw Error('Unexpected fetch for model operation')})
  const request = http.request
  t.mock.method(http, 'request', (url, options, receive) => {
    assert.equal(url.hostname, '127.0.0.1')
    assert.equal(options.agent, false) // no pooled socket timeout or implicit retry
    assert.equal(options.timeout, 0)
    const socket = new Duplex({
      read() {},
      write(chunk, encoding, done) {writes.push(Buffer.from(chunk)); done()},
    })
    socket.setTimeout = milliseconds => {socketTimeouts.push(milliseconds); return socket}
    const agent = new http.Agent({keepAlive: false, timeout: 0})
    agent.createConnection = () => socket
    const upstream = request(url, {...options, agent}, receive)
    calls.push({url, options, socket, upstream})
    return upstream
  })
  t.after(() => {for (const call of calls) call.upstream.destroy()})
  return {deadlines, calls, writes, socketTimeouts}
}

function invoke(path, {method = 'POST', signal, body = '{"synthetic":true}'} = {}) {
  const request = new Request(`http://localhost/api/${path}`, {
    method, signal,
    ...(method === 'GET' ? {} : {body}),
    headers: {host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json',
      'x-csrf-token': 'synthetic-csrf', 'x-forwarded-host': 'attacker.invalid'},
  })
  return {request, pending: route[method](request, {params: Promise.resolve({path: path.split('/')})})}
}

for (const operation of ['message', 'continue', 'preparation', 'writing_review', 'writing_outline', 'profile_review', 'matches']) {
  test(`${operation} waits beyond old header and body deadlines`, async t => {
    const h = harness(t)
    const path = ['message', 'continue', 'preparation'].includes(operation) ?
      'chats/synthetic/actions' : 'assessments/synthetic/run'
    const {request, pending} = invoke(path, {body: JSON.stringify({operation})})
    let settled = false
    pending.then(() => {settled = true})
    await turn()
    assert.equal(h.calls.length, 1)
    assert.equal(h.calls[0].options.signal, request.signal)
    assert.deepEqual(h.deadlines, [])
    t.mock.timers.tick(601_000)
    await turn()
    assert.equal(settled, false)
    const socket = h.calls[0].socket
    socket.push('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nSet-Cookie: a=synthetic\r\nSet-Cookie: b=synthetic\r\n\r\n')
    const response = await pending
    let bodyDone = false
    const text = response.text().then(value => {bodyDone = true; return value})
    t.mock.timers.tick(601_000)
    await turn()
    assert.equal(bodyDone, false)
    socket.push('{"ok":true}')
    socket.push(null)
    assert.equal(await text, '{"ok":true}')
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-length'), null)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.deepEqual(response.headers.getSetCookie(), ['a=synthetic', 'b=synthetic'])
    const uploaded = Buffer.concat(h.writes).toString()
    assert(uploaded.includes(JSON.stringify({operation})))
    assert(uploaded.includes('x-csrf-token: synthetic-csrf'))
    assert(uploaded.includes('x-forwarded-host: localhost'))
    assert(!uploaded.includes('attacker.invalid'))
    assert(h.socketTimeouts.every(value => value === 0))
    assert.equal(h.calls.length, 1)
  })
}

for (const path of ['chats/synthetic/actions', 'chats/synthetic/file-review', 'assessments/synthetic/run']) {
  test(`${path} propagates caller abort after an unlimited wait`, async t => {
    const h = harness(t)
    const controller = new AbortController()
    const {pending} = invoke(path, {signal: controller.signal})
    await turn()
    t.mock.timers.tick(601_000)
    controller.abort()
    const response = await pending
    assert.equal(response.status, 502)
    assert.equal((await response.json()).error.code, 'outcome_unknown')
    assert(h.calls[0].socket.destroyed)
    assert.equal(h.calls.length, 1)
    assert.deepEqual(h.deadlines, [])
  })
}

test('caller abort after headers interrupts the response body', async t => {
  const h = harness(t)
  const controller = new AbortController()
  const {pending} = invoke('chats/synthetic/actions', {signal: controller.signal})
  await turn()
  h.calls[0].socket.push('HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\npartial')
  const response = await pending
  const body = response.text()
  const rejected = assert.rejects(body)
  controller.abort()
  await rejected
  assert(h.calls[0].socket.destroyed)
  assert.equal(h.calls.length, 1)
})

test('response consumer cancellation closes the upstream socket', async t => {
  const h = harness(t)
  const {pending} = invoke('chats/synthetic/actions')
  await turn()
  h.calls[0].socket.push('HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\npartial')
  const response = await pending
  await response.body.cancel()
  await turn()
  assert(h.calls[0].socket.destroyed)
})

test('already aborted callers fail without waiting or retrying', async t => {
  const h = harness(t)
  const controller = new AbortController()
  controller.abort()
  const {pending} = invoke('chats/synthetic/actions', {signal: controller.signal})
  assert.equal((await pending).status, 502)
  assert.equal(h.calls.length, 1)
  assert(h.calls[0].upstream.destroyed)
})

test('model redirects are rejected, never followed', async t => {
  const h = harness(t)
  const {pending} = invoke('assessments/synthetic/run')
  await turn()
  h.calls[0].socket.push('HTTP/1.1 307 Temporary Redirect\r\nLocation: http://example.invalid/never\r\nContent-Length: 0\r\n\r\n')
  const response = await pending
  assert.equal(response.status, 502)
  assert.equal((await response.json()).error.code, 'invalid_request')
  assert.equal(h.calls.length, 1)
})

test('model transport errors stay sanitized and never retry', async t => {
  const h = harness(t)
  const {pending} = invoke('chats/synthetic/actions')
  await turn()
  h.calls[0].socket.destroy(Error('synthetic-private-network-detail'))
  const response = await pending
  assert.equal(response.status, 502)
  const envelope = await response.json()
  assert.equal(envelope.error.code, 'outcome_unknown')
  assert(!JSON.stringify(envelope).includes('synthetic-private'))
  assert.equal(h.calls.length, 1)
})

for (const [method, path] of [
  ['GET', 'chats/synthetic'], ['POST', 'chats/synthetic/stop'],
  ['POST', 'assessments/preview'], ['POST', 'writing'],
  ['POST', 'writing/synthetic/proposals'],
]) {
  test(`${method} ${path} keeps the ordinary API deadline and caller abort`, async t => {
    const h = harness(t)
    let signal
    t.mock.method(global, 'fetch', (url, init) => new Promise((resolve, reject) => {
      signal = init.signal
      signal.addEventListener('abort', () => reject(signal.reason), {once: true})
    }))
    const {pending} = invoke(path, {method})
    await turn()
    assert.equal(h.calls.length, 0)
    assert.deepEqual(h.deadlines, [300_000])
    t.mock.timers.tick(300_000)
    assert(signal.aborted)
    assert.equal((await pending).status, 502)

    const controller = new AbortController()
    const second = invoke(path, {method, signal: controller.signal})
    await turn()
    controller.abort()
    assert(signal.aborted)
    assert.equal((await second.pending).status, 502)
  })
}
