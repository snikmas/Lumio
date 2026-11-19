const assert = require('node:assert/strict')
const {test, before, after} = require('node:test')
const {chromium} = require('playwright')

const origin = process.env.JINGDONG_QA_URL
if (!origin || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw Error('Use an isolated fixture origin')
const storageKey = 'jingdong-assistant-avatar-v1'
let browser
before(async () => {browser = await chromium.launch({headless: true})})
after(async () => {await browser?.close()})
async function run(fn, options = {}, beforeOpen) {
  const context = await browser.newContext({viewport: {width: 1440, height: 1000}, ...options})
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    const bootstrap = (await (await context.request.get(`${origin}/api/bootstrap`)).json()).data
    assert.equal(bootstrap.mode, 'fixture', 'never run against a live workspace')
    if (beforeOpen) await beforeOpen(page)
    await page.goto(origin)
    await page.getByText('离线样例', {exact: true}).waitFor()
    await fn(page, context)
    assert.deepEqual(errors, [])
  } finally {await context.close()}
}
const settingsArtwork = {
  'girl-02': '/avatars/girl-02.png',
  'girl-01': '/avatars/girl-01-v2.webp',
  'boy-01': '/avatars/boy-01.png',
  'boy-02': '/avatars/boy-02.webp',
}
const studioBackdrop = '/illustrations/campus-autumn-background.webp'
async function checkDefaultArtwork(page) {
  await imageSource(page, '.studio-character img', settingsArtwork['girl-02'])
  await imageSource(page, '.avatar-studio-backdrop', studioBackdrop)
  for (const [id, source] of Object.entries(settingsArtwork)) {
    await imageSource(page, `.avatar-option:has(input[value="${id}"]) img`, source)
  }
}
async function settings(page) {
  const mobileMenu = page.getByRole('button', {name: '切换侧栏'})
  if (await mobileMenu.isVisible()) await mobileMenu.click()
  await page.locator('.workspace-menu > summary').click()
  await page.getByRole('button', {name: '设置', exact: true}).click()
  await page.getByRole('group', {name: '助手形象'}).waitFor()
}
const choice = (page, name) => page.getByRole('radio', {name: new RegExp(name)})
async function imageSource(page, selector, source) {
  await page.waitForFunction(({selector, source}) => {
    const images = [...document.querySelectorAll(selector)]
    return images.length > 0 && images.every(img => img.getAttribute('src') === source && img.complete && img.naturalWidth > 0)
  }, {selector, source})
}
async function api(page, path, method = 'GET', body) {
  return page.evaluate(async ({path, method, body}) => {
    const bootstrap = (await (await fetch('/api/bootstrap')).json()).data
    const response = await fetch('/api' + path, {method, headers: {'X-CSRF-Token': bootstrap.csrf, 'Content-Type': 'application/json'}, ...(body ? {body: JSON.stringify(body)} : {})})
    const result = await response.json()
    if (!response.ok || !result.ok) throw Error(JSON.stringify(result))
    return result.data
  }, {path, method, body})
}

test('知渡 and 小渡 defaults, keyboard selection, all identity surfaces, persistence and restore', {timeout: 60000}, async () => run(async (page, context) => {
  assert.equal(await page.title(), '知渡 · 留学申请工作台')
  await page.getByRole('button', {name: '知渡首页', exact: true}).waitFor()
  const launcher = page.getByRole('button', {name: '问小渡', exact: true})
  await launcher.getByText('问小渡', {exact: true}).waitFor({state: 'visible'})
  assert.equal(await launcher.innerText(), '问小渡')
  await imageSource(page, '.assistant-launcher-avatar img', '/avatars/girl-02-portrait.png')
  await imageSource(page, '.home-campus-art', '/illustrations/campus-autumn-background.webp')
  await imageSource(page, '.home-hero-avatar', '/avatars/girl-02-hero.webp')
  await settings(page)
  assert.deepEqual(await page.locator('input[name="assistant-avatar"]').evaluateAll(options => options.map(option => option.value)), ['girl-02', 'girl-01', 'boy-01', 'boy-02'])
  await checkDefaultArtwork(page)
  assert.equal(await choice(page, '红发相机女孩').isChecked(), true)
  await choice(page, '红发相机女孩').focus()
  await choice(page, '红发相机女孩').press('ArrowRight')
  assert.equal(await choice(page, '眼镜书本女孩').isChecked(), true)
  await imageSource(page, '.studio-character img', '/avatars/girl-01-v2.webp')
  assert.equal(await page.locator('.avatar-option:has(input:checked)').evaluate(el => getComputedStyle(el).outlineStyle), 'solid')
  assert.equal(await page.locator('.avatar-default-badge').textContent(), '默认')
  assert.equal(await page.locator('.avatar-option:has(input:checked) .avatar-default-badge').count(), 0)
  await page.getByRole('button', {name: '问小渡'}).click()
  await imageSource(page, '.assistant-avatar img', '/avatars/girl-01-v2.webp')
  await page.getByRole('button', {name: '收起 小渡 助手'}).click()
  await page.reload()
  await imageSource(page, '.assistant-launcher-avatar img', '/avatars/girl-01-v2.webp')
  // A separate page starts a new page session with the same local preference.
  const another = await context.newPage()
  await another.goto(origin)
  await imageSource(another, '.assistant-launcher-avatar img', '/avatars/girl-01-v2.webp')
  await imageSource(another, '.destination-guide', '/avatars/girl-01-v2.webp')
  await imageSource(another, '.home-hero-avatar', '/avatars/girl-01-v2.webp')
  await another.close()
  await settings(page)
  await choice(page, '金发书本男孩').check()
  await imageSource(page, '.assistant-launcher-avatar img', '/avatars/boy-01.png')
  await page.getByRole('button', {name: '知渡首页', exact: true}).click()
  await imageSource(page, '.home-hero-avatar', '/avatars/boy-01-hero.webp')
  await settings(page)
  await choice(page, '速写本男孩').check()
  await page.getByRole('button', {name: '知渡首页', exact: true}).click()
  await imageSource(page, '.home-hero-avatar', '/avatars/boy-02.webp')
  await settings(page)
  await page.getByRole('button', {name: '恢复默认形象'}).click()
  await imageSource(page, '.assistant-launcher-avatar img', '/avatars/girl-02-portrait.png')
  assert.equal(await choice(page, '红发相机女孩').isChecked(), true)
  await page.reload()
  await imageSource(page, '.assistant-launcher-avatar img', '/avatars/girl-02-portrait.png')
  await imageSource(page, '.home-hero-avatar', '/avatars/girl-02-hero.webp')
}))

test('Settings artwork recovers after interrupted requests without leaving the page', {timeout: 60000}, async () => {
  const unavailable = new Set([...Object.values(settingsArtwork), studioBackdrop])
  await run(async page => {
    await settings(page)
    const retry = page.getByRole('button', {name: '重试图片'})
    await retry.waitFor()
    await page.waitForFunction(() => {
      const images = [...document.querySelectorAll('.settings-appearance img')]
      return images.length === 6 && images.every(img => img.complete && img.naturalWidth === 0)
    })

    unavailable.delete(settingsArtwork['girl-02'])
    await page.getByRole('button', {name: '刷新连接与记录'}).click()
    await imageSource(page, '.studio-character img', settingsArtwork['girl-02'])
    assert.equal(await retry.isVisible(), true)

    unavailable.clear()
    await retry.focus()
    await retry.press('Enter')
    await checkDefaultArtwork(page)
    await retry.waitFor({state: 'hidden'})
    assert.equal(await choice(page, '红发相机女孩').evaluate(el => document.activeElement === el && el.checked), true)
  }, {}, async page => {
    await page.route(url => unavailable.has(url.pathname), route => route.abort('connectionrefused'))
  })
})

test('avatar changes preserve chat, target, draft, consent, provider, profile and documents without API writes', {timeout: 60000}, async () => run(async page => {
  const chat = await api(page, '/chats', 'POST', {action_id: crypto.randomUUID(), title: 'Synthetic avatar isolation'})
  let view = await api(page, `/chats/${chat.session_id}`)
  await api(page, `/chats/${chat.session_id}/actions`, 'POST', {action_id: crypto.randomUUID(), expected_context: view.context_revision, operation: 'preparation', preparation_operation: 'start', arguments: {source_url: 'https://www.manchester.ac.uk/study/undergraduate/courses/2027/00558/bsc-computer-science-and-mathematics/', intake: 'September 2027'}})
  view = await api(page, `/chats/${chat.session_id}`)
  await api(page, `/chats/${chat.session_id}/actions`, 'POST', {action_id: crypto.randomUUID(), expected_context: view.context_revision, operation: 'message', message: 'list'})
  await page.evaluate(id => sessionStorage.setItem('jingdong-chat-id', id), chat.session_id)
  await page.reload()
  await settings(page)
  await page.getByRole('button', {name: '问小渡'}).click()
  await page.locator('.assistant-message-agent').first().waitFor()
  await page.locator('.assistant-target').getByText(/Manchester/).waitFor()
  await page.locator('#assistant-input').fill('Unsent draft stays with this chat')
  const target = await page.locator('.assistant-target').innerText()
  const snapshot = async () => ({chat: await api(page, `/chats/${chat.session_id}`), profile: await api(page, '/profile'), docs: await api(page, '/documents'), chats: await api(page, '/chats')})
  const before = await snapshot()
  const writes = []
  page.on('request', request => {if (new URL(request.url()).pathname.startsWith('/api/') && !['GET', 'HEAD'].includes(request.method())) writes.push(request.url())})
  for (const [label, source] of [
    ['眼镜书本女孩', '/avatars/girl-01-v2.webp'],
    ['金发书本男孩', '/avatars/boy-01.png'],
    ['速写本男孩', '/avatars/boy-02.webp'],
  ]) {
    await choice(page, label).check()
    await imageSource(page, '.assistant-avatar img, .assistant-message-avatar img, .assistant-launcher-avatar img', source)
    assert.equal(await page.locator('#assistant-chat').inputValue(), chat.session_id)
    assert.equal(await page.locator('#assistant-input').inputValue(), 'Unsent draft stays with this chat')
    assert.equal(await page.locator('.assistant-target').innerText(), target)
    assert.equal(await page.locator('.assistant-identity strong').textContent(), '小渡')
  }
  await page.getByRole('button', {name: '恢复默认形象'}).click()
  await imageSource(page, '.assistant-avatar img, .assistant-message-avatar img', '/avatars/girl-02-portrait.png')
  assert.deepEqual(await snapshot(), before)
  assert.deepEqual(writes, [], 'appearance cannot create chats, change consent/targets or dispatch a model')
}))

test('invalid preferences and removed storage safely restore the default across tabs', {timeout: 45000}, async () => run(async (page, context) => {
  for (const invalid of ['unknown-avatar', '{broken-json', 'null', 'toString']) {
    await page.evaluate(({storageKey, invalid}) => localStorage.setItem(storageKey, invalid), {storageKey, invalid})
    await page.reload()
    await imageSource(page, '.assistant-launcher-avatar img', '/avatars/girl-02-portrait.png')
  }
  const another = await context.newPage()
  await another.goto(origin)
  await settings(page)
  await choice(page, '金发书本男孩').check()
  await imageSource(another, '.assistant-launcher-avatar img', '/avatars/boy-01.png')
  await another.evaluate(key => localStorage.removeItem(key), storageKey)
  await imageSource(page, '.assistant-launcher-avatar img', '/avatars/girl-02-portrait.png')
  await choice(page, '眼镜书本女孩').check()
  await another.evaluate(() => localStorage.clear())
  await imageSource(page, '.assistant-launcher-avatar img', '/avatars/girl-02-portrait.png')
  await another.close()
}))

test('unavailable browser storage keeps selection usable and reports non-persistence', {timeout: 45000}, async () => run(async page => {
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', {get() {throw new DOMException('Storage blocked for test', 'SecurityError')}}))
  await page.reload()
  await settings(page)
  await page.getByText('浏览器无法保存外观偏好；当前选择仅在本页有效。').waitFor()
  await choice(page, '金发书本男孩').check()
  await imageSource(page, '.assistant-launcher-avatar img', '/avatars/boy-01.png')
  await page.reload()
  await imageSource(page, '.assistant-launcher-avatar img', '/avatars/girl-02-portrait.png')
}))

test('avatar controls remain usable at mobile width with reduced motion', {timeout: 45000}, async () => run(async page => {
  await settings(page)
  await choice(page, '金发书本男孩').check()
  await page.getByRole('button', {name: '问小渡'}).click()
  await page.getByRole('dialog', {name: '小渡', exact: true}).waitFor()
  await imageSource(page, '.assistant-avatar img', '/avatars/boy-01.png')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
  await page.locator('#assistant-input').press('Escape')
  await page.getByRole('button', {name: '恢复默认形象'}).click()
  assert.equal(await choice(page, '红发相机女孩').isChecked(), true)
}, {viewport: {width: 320, height: 740}, reducedMotion: 'reduce'}))
