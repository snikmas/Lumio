const {openRecord} = require('./catalogue-navigation.cjs')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {createHash, generateKeyPairSync, randomUUID} = require('node:crypto')
const {mkdtemp, mkdir, rm, writeFile} = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {universitySearch} = require('./explore-navigation.cjs')

// Use tests/browser_profile_fixture.py with a fresh /tmp workspace and an
// isolated Next frontend pointed at that API. The marker is checked before UI access.
const origin = process.env.JINGDONG_ACCESSIBILITY_QA_URL
const docxFixture = process.env.JINGDONG_ACCESSIBILITY_DOCX_GENERATOR
  || path.resolve(__dirname, '../../tests/fixtures/synthetic_linked_docx.py')
const options = {skip: !origin, timeout: 60_000}
const ambiguousQuery = 'zhengzhou'
const composedQuery = '郑大'
const button = (scope, name) => scope.getByRole('button', {name, exact: true})
const main = page => page.getByRole('main')
const nav = page => page.getByRole('navigation', {name: '主导航'})
const launcher = page => button(page, '问小渡')
const composer = scope => scope.getByRole('textbox', {name: /小渡.*消息/})
const explore = page => button(main(page), '探索大学').first()

async function fixturePage(run, settings = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const contextOptions = {
    viewport: settings.viewport || {width: 1440, height: 1000},
    deviceScaleFactor: settings.deviceScaleFactor || 1,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  }
  const runtime = settings.nativeZoom
    ? await startZoomContext(contextOptions)
    : await startContext(contextOptions)
  const {context, zoomPage} = runtime
  try {
    const bootstrap = await context.request.get(`${origin}/api/bootstrap`, {maxRedirects: 0})
    assert.equal(bootstrap.headers()['x-lumio-test-fixture'], 'profile-offline')
    const {data} = await bootstrap.json()
    assert.equal(data.mode, 'fixture')
    const requests = []
    const offsite = []
    const lookupLeaks = []
    const workerRegistrations = []
    await context.exposeBinding('recordWorkerRegistration', (_, origin) => workerRegistrations.push(origin))
    await context.addInitScript(() => {
      const serviceWorker = navigator.serviceWorker
      if (!serviceWorker) return
      const register = serviceWorker.register
      serviceWorker.register = function (scriptURL, options) {
        void window.recordWorkerRegistration(new URL(scriptURL, location.href).origin)
        return Reflect.apply(register, this, [scriptURL, options])
      }
    })
    await context.routeWebSocket('**/*', socket => {
      const url = new URL(socket.url())
      if (url.origin === origin.replace(/^http:/, 'ws:')) {
        socket.connectToServer()
      } else {
        offsite.push(`WebSocket ${url.origin}${url.pathname}`)
        socket.close()
      }
    })
    // Observe requests independently of interception, including redirected hops
    // and requests fulfilled by a scenario's own page route.
    context.on('request', request => {
      const url = new URL(request.url())
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return
      if (url.origin !== origin) {
        offsite.push(`${request.method()} ${url.origin}${url.pathname}`)
        return
      }
      requests.push(`${request.method()} ${url.pathname}`)
      const path = decodeURI(url.pathname)
      const query = [...url.searchParams.entries()].flat().join(' ')
      const body = request.postData() || ''
      if ([path, query, body].some(value => [ambiguousQuery, composedQuery].some(typed => value.toLowerCase().includes(typed)))) {
        lookupLeaks.push(`${request.method()} ${url.pathname}`)
      }
    })
    await context.route('**/*', route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.href === zoomPage || (url.protocol === 'blob:' && url.origin === origin)) return route.continue()
      if (url.origin !== origin) return route.abort('blockedbyclient')
      if (settings.noImages && request.resourceType() === 'image') return route.abort('blockedbyclient')
      return route.continue()
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(12_000)
    await page.goto(origin)
    await page.getByText('离线样例', {exact: true}).waitFor()
    await run(page, {requests, lookupLeaks, csrf: data.csrf, zoomPage})
    assert.deepEqual(offsite, [], 'the exercised controls must make no offsite requests')
    assert.deepEqual(workerRegistrations, [], 'no service worker registrations are expected in the exercised workspace')
    assert.deepEqual(errors, [], 'no uncaught browser errors')
  } finally {
    await runtime.close()
  }
}

async function startContext(options) {
  const browser = await chromium.launch({headless: true})
  try {
    return {context: await browser.newContext(options), close: () => browser.close()}
  } catch (error) {
    await browser.close()
    throw error
  }
}

async function startZoomContext(options) {
  // Browser zoom uses Chrome's tabs API and a disposable profile with no borrowed settings.
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lumio-native-zoom-'))
  const extension = path.join(directory, 'extension')
  const clean = () => rm(directory, {recursive: true, force: true})
  try {
    await mkdir(extension)
    const publicKey = generateKeyPairSync('rsa', {modulusLength: 2048}).publicKey.export({type: 'spki', format: 'der'})
    const id = createHash('sha256').update(publicKey).digest('hex').slice(0, 32)
      .replace(/[0-9a-f]/g, digit => 'abcdefghijklmnop'[parseInt(digit, 16)])
    await writeFile(path.join(extension, 'manifest.json'), JSON.stringify({
      manifest_version: 3, name: 'Lumio synthetic zoom test', version: '1.0',
      key: publicKey.toString('base64'), permissions: ['tabs'], host_permissions: [`${origin}/*`],
    }))
    await writeFile(path.join(extension, 'zoom.html'), '<!doctype html><title>Chromium zoom fixture</title>')
    const context = await chromium.launchPersistentContext(path.join(directory, 'profile'), {
      ...options, channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    })
    const close = async () => {
      try {
        await context.close()
      } finally {
        await clean()
      }
    }
    return {context, close, zoomPage: `chrome-extension://${id}/zoom.html`}
  } catch (error) {
    await clean()
    throw error
  }
}

async function tabTo(page, locator, checkFocus) {
  await locator.waitFor({state: 'visible'})
  const target = locator.and(page.locator(':focus'))
  const seen = await page.evaluateHandle(() => new Set())
  const order = []
  try {
    while (true) {
      if (checkFocus) await checkFocus()
      if (await target.count()) return
      const label = await page.evaluate(visited => {
        const element = document.activeElement
        // Body can represent a removed control or focus moving to browser chrome.
        // Only a repeated page control proves the Tab sequence has looped.
        if (!element || element === document.body || element === document.documentElement) return ''
        if (visited.has(element)) return null
        visited.add(element)
        return element.getAttribute('aria-label') || [element.localName, element.id, element.getAttribute('type')]
          .filter(Boolean).join(' ')
      }, seen)
      assert.notEqual(label, null, `Tab loop did not reach ${locator}. Focus order: ${order.join(' → ')}`)
      if (label) order.push(label)
      await page.keyboard.press('Tab')
    }
  } finally {
    await seen.dispose()
  }
}

async function visibleFocus(locator) {
  const outline = await locator.evaluate(element => {
    for (let node = element; node && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node)
      if (node.matches(':focus-within') && style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 1) return true
    }
    return false
  })
  assert.equal(outline, true, `Expected a visible keyboard focus indicator on ${locator}`)
}

async function inReach(locator) {
  const reachable = await locator.evaluate(element => {
    const rect = element.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    return x >= 0 && x < innerWidth && y >= 0 && y < innerHeight && element.contains(document.elementFromPoint(x, y))
  })
  assert.equal(reachable, true, `Expected an unobstructed control in the viewport: ${locator}`)
}

async function accessibilityNode(page, locator) {
  const selector = await locator.evaluate(element => {
    const segments = []
    for (let node = element; node; node = node.parentElement) {
      if (node.id) {
        segments.unshift(`#${CSS.escape(node.id)}`)
        break
      }
      const index = node.parentElement ? [...node.parentElement.children].indexOf(node) + 1 : 1
      segments.unshift(`${node.localName}:nth-child(${index})`)
    }
    return segments.join(' > ')
  })
  const cdp = await page.context().newCDPSession(page)
  try {
    const {root} = await cdp.send('DOM.getDocument')
    const {nodeId} = await cdp.send('DOM.querySelector', {nodeId: root.nodeId, selector})
    assert.ok(nodeId, `Expected a DOM node for ${locator}`)
    const {nodes} = await cdp.send('Accessibility.getPartialAXTree', {nodeId, fetchRelatives: false})
    assert.ok(nodes.length > 0, `Expected a Chromium accessibility node for ${locator}`)
    return nodes[0]
  } finally {
    await cdp.detach()
  }
}

async function requireInertMain(page) {
  const background = page.locator('main')
  assert.equal(await background.evaluate(element => element.inert), true)
  const node = await accessibilityNode(page, background)
  assert.equal(node.ignored, true, 'Chromium accessibility tree must ignore background main while the dialog is open')
}

async function contrast(locator, pseudo = null) {
  const result = await locator.evaluate((element, pseudoElement) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const pixel = canvas.getContext('2d', {willReadFrequently: true})
    const rgba = color => {
      pixel.clearRect(0, 0, 1, 1)
      pixel.fillStyle = color
      pixel.fillRect(0, 0, 1, 1)
      const [red, green, blue, alpha] = pixel.getImageData(0, 0, 1, 1).data
      return [red, green, blue, alpha / 255]
    }
    const blend = ([r, g, b, alpha = 1], background) => [r, g, b].map((channel, index) =>
      alpha * channel + (1 - alpha) * background[index])
    const backgrounds = []
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node)
      if (style.backgroundImage !== 'none') return {image: true}
      const color = rgba(style.backgroundColor)
      backgrounds.unshift(color)
      if (color[3] === 1) break
    }
    const background = backgrounds.reduce((below, color) => blend(color, below), [255, 255, 255])
    const foregroundStyle = getComputedStyle(element, pseudoElement)
    const color = rgba(foregroundStyle.color)
    const foreground = blend([...color.slice(0, 3), (color[3] ?? 1) * Number(foregroundStyle.opacity)], background)
    const luminance = rgb => rgb.map(value => value / 255)
      .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
      .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0)
    const levels = [luminance(background), luminance(foreground)].sort((a, b) => a - b)
    return {ratio: (levels[1] + 0.05) / (levels[0] + 0.05), foreground, background}
  }, pseudo)
  assert.ok(result.ratio >= 4.5, `Ordinary text on ${locator} needs 4.5:1. Measured ${JSON.stringify(result)}.`)
}

async function openPage(page, name) {
  const menu = button(page, '切换侧栏')
  if (await menu.isVisible()) {
    await tabTo(page, menu)
    await page.keyboard.press('Enter')
  }
  await tabTo(page, button(nav(page), name))
  await page.keyboard.press('Enter')
  await page.getByRole('main', {name, exact: true}).waitFor()
}

for (const {width, height, scale, compact, description} of [
  {width: 1440, height: 1000, scale: 1, compact: false, description: '1440 px docked'},
  {width: 1280, height: 900, scale: 1, compact: false, description: '1280 px docked'},
  {width: 1024, height: 800, scale: 1, compact: false, description: '1024 px with a collapsed sidebar and docked assistant'},
  {width: 768, height: 800, scale: 1, compact: true, description: '768 px'},
  {width: 720, height: 500, scale: 2, compact: true, description: '200% reflow equivalent at 1440 × 1000'},
  {width: 640, height: 450, scale: 2, compact: true, description: '200% reflow equivalent at 1280 × 900'},
  {width: 390, height: 850, scale: 1, compact: true, description: '390 px'},
  {width: 320, height: 720, scale: 1, compact: true, description: '320 px'},
]) {
  test(`Home and assistant remain keyboard operable at ${description}`, options, async () => fixturePage(async page => {
    assert.deepEqual(await page.evaluate(() => [innerWidth, devicePixelRatio]), [width, scale])
    const journey = page.getByRole('region', {name: '申请旅程', exact: true})
    await journey.getByRole('button', {name: /^\d+\s*收藏$/}).waitFor()
    await journey.getByRole('list', {name: '申请里程碑'}).getByRole('button').last().waitFor()
    await tabTo(page, explore(page))
    await visibleFocus(explore(page))
    await inReach(explore(page))
    await contrast(explore(page))
    await tabTo(page, launcher(page))
    await visibleFocus(launcher(page))
    await page.keyboard.press('Enter')
    const panel = page.getByRole(compact ? 'dialog' : 'complementary', {name: '小渡', exact: true})
    await panel.waitFor()
    await panel.and(page.locator(':focus')).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'no page-wide horizontal scroll')
    if (compact) {
      assert.equal(await panel.getAttribute('aria-modal'), 'true')
      await requireInertMain(page)
    } else {
      const handle = panel.getByRole('separator', {name: /调整.*宽度/})
      await tabTo(page, handle)
      await visibleFocus(handle)
      await page.keyboard.press('Home')
      assert.equal(await handle.getAttribute('aria-valuenow'), await handle.getAttribute('aria-valuemin'))
    }
    const input = composer(panel)
    await tabTo(page, input)
    await inReach(input)
    await visibleFocus(input)
    await page.keyboard.insertText('Synthetic keyboard question')
    const send = button(panel, '发送消息')
    await tabTo(page, send)
    await inReach(send)
    if (compact) {
      await page.keyboard.press('Tab')
      assert.equal(await send.and(page.locator(':focus')).count(), 0, 'Tab advances from Send')
      await tabTo(page, send, async () => {
        assert.ok(await panel.locator(':focus').count(), 'modal assistant must contain keyboard focus')
      })
    } else {
      await tabTo(page, explore(page))
      await visibleFocus(explore(page))
      await inReach(explore(page))
      await tabTo(page, input)
    }
    await page.keyboard.press('Escape')
    await panel.waitFor({state: 'hidden'})
    await launcher(page).and(page.locator(':focus')).waitFor()
    await tabTo(page, explore(page))
    await page.keyboard.press('Enter')
    await page.getByRole('main', {name: '探索', exact: true}).waitFor()
  }, {viewport: {width, height}, deviceScaleFactor: scale}))
}

test('Chromium desktop zoom at 200% preserves keyboard access after reflow', options, async () => fixturePage(async (page, {zoomPage}) => {
  const initialViewport = await page.evaluate(() => ({width: innerWidth, height: innerHeight, scale: devicePixelRatio}))
  assert.deepEqual(initialViewport, {width: 1440, height: 1000, scale: 1})
  const physicalViewport = async () => {
    const png = await page.screenshot({scale: 'device'})
    return [png.readUInt32BE(16), png.readUInt32BE(20)]
  }
  const physicalSize = await physicalViewport()
  assert.deepEqual(physicalSize, [1440, 1000])
  const zoom = await page.context().newPage()
  try {
    await zoom.goto(zoomPage).catch(error => {
      throw new Error('Chromium could not open the disposable desktop-zoom extension.', {cause: error})
    })
    const factor = await zoom.evaluate(async fixtureOrigin => {
      const [tab] = await chrome.tabs.query({url: `${fixtureOrigin}/*`})
      if (tab?.id === undefined) throw Error('Synthetic fixture tab was not found')
      await chrome.tabs.setZoomSettings(tab.id, {mode: 'automatic', scope: 'per-tab'})
      await chrome.tabs.setZoom(tab.id, 2)
      return chrome.tabs.getZoom(tab.id)
    }, origin)
    assert.equal(factor, 2)
  } finally {
    await zoom.close()
  }
  await page.bringToFront()
  await page.waitForFunction(() => innerWidth === 720 && innerHeight === 500 && devicePixelRatio === 2)
  assert.deepEqual(await physicalViewport(), physicalSize, 'native zoom keeps the physical viewport dimensions')
  await tabTo(page, launcher(page))
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', {name: '小渡', exact: true})
  await dialog.waitFor()
  await requireInertMain(page)
  const input = composer(dialog)
  await tabTo(page, input)
  await visibleFocus(input)
  await inReach(input)
  await page.keyboard.press('Escape')
  await launcher(page).and(page.locator(':focus')).waitFor()
  await tabTo(page, explore(page))
  await page.keyboard.press('Enter')
  await page.getByRole('main', {name: '探索', exact: true}).waitFor()
}, {nativeZoom: true}))

test('Explore destination and Home stage choices work with artwork blocked and reduced motion', options, async () => fixturePage(async page => {
  assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true)
  await openPage(page, '探索')
  await universitySearch(page).waitFor()
  const destinations = page.locator('#university-filters')
  if (!await destinations.isVisible()) {
    const filters = main(page).getByRole('button', {name: /^筛选(?: \d+)?$/})
    await tabTo(page, filters)
    await page.keyboard.press('Enter')
  }
  const destination = destinations.locator('summary').filter({hasText:'国家或地区'})
  await tabTo(page, destination)
  await visibleFocus(destination)
  await page.keyboard.press('Enter')
  const unitedKingdom = destinations.getByRole('checkbox', {name:'英国', exact:true})
  await unitedKingdom.waitFor()
  await tabTo(page, unitedKingdom)
  await visibleFocus(unitedKingdom)
  await page.keyboard.press('Space')
  assert.equal(await unitedKingdom.isChecked(), true)
  assert.equal(await button(destinations, '打开地图').count(), 0)
  await tabTo(page, button(destinations, '关闭筛选'))
  await page.keyboard.press('Enter')
  await button(main(page), '移除筛选 英国').waitFor()
  await openPage(page, '首页')
  const journey = page.getByRole('region', {name: /申请旅程/})
  const nextStep = button(journey.getByRole('list', {name: '申请里程碑'}), '等待')
  await tabTo(page, nextStep)
  await visibleFocus(nextStep)
  await page.keyboard.press('Enter')
  assert.equal(await nextStep.getAttribute('aria-expanded'), 'true')
  await journey.locator('#home-milestone-detail').getByRole('heading', {name: '等待', exact: true}).waitFor()

  const workspaceMenu = page.locator('summary[aria-label="打开工作台菜单"]')
  await tabTo(page, workspaceMenu)
  await page.keyboard.press('Enter')
  await tabTo(page, button(page, '设置'))
  await page.keyboard.press('Enter')
  const motion = main(page).getByRole('checkbox', {name: /助手出场动画/})
  await motion.waitFor()
  await tabTo(page, motion)
  await page.keyboard.press('Space')
  assert.equal(await motion.isChecked(), true)
  await tabTo(page, launcher(page))
  await page.keyboard.press('Enter')
  const panel = page.getByRole('complementary', {name: '小渡', exact: true})
  await panel.waitFor()
  assert.equal(await panel.evaluate(element => getComputedStyle(element).transitionDuration), '0s')
  assert.equal(await panel.locator('.assistant-avatar').evaluate(element => getComputedStyle(element).animationName), 'none')
}, {noImages: true}))

test('school lookup keeps typed queries local, exposes match status, and requires a deliberate choice', options, async () => fixturePage(async (page, {requests, lookupLeaks}) => {
  await openPage(page, '我的资料')
  const school = main(page).getByRole('combobox', {name: '就读或毕业学校', exact: true})
  const list = main(page).getByRole('listbox', {name: /就读或毕业学校/})
  await school.waitFor()
  const start = requests.length
  await school.fill(ambiguousQuery)
  await list.getByRole('option', {name: /郑州轻工业大学/}).waitFor()
  await list.getByRole('option', {name: /^郑州大学/}).waitFor()
  await school.press('Enter')
  assert.equal(await school.inputValue(), ambiguousQuery, 'an ambiguous search must not silently choose the first school')
  const count = await list.getByRole('option').count()
  assert.ok(count > 1)
  const status = main(page).getByRole('status').filter({hasText: new RegExp(`${count}\\s*(个|条|项).*(匹配|结果)|(?:匹配|结果).*${count}\\s*(个|条|项)`)})
  await status.waitFor()
  const announcement = await accessibilityNode(page, status)
  assert.equal(announcement.ignored, false)
  assert.equal(announcement.role.value, 'status')
  const properties = Object.fromEntries(announcement.properties.map(({name, value}) => [name, value.value]))
  assert.equal(properties.live, 'polite')
  assert.equal(properties.atomic, true)
  await school.press('Escape')
  await list.waitFor({state: 'hidden'})
  assert.equal(await school.getAttribute('aria-expanded'), 'false')
  assert.equal(await school.getAttribute('aria-activedescendant'), null)

  await school.fill('')
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Input.imeSetComposition', {text: composedQuery, selectionStart: composedQuery.length, selectionEnd: composedQuery.length})
    await school.dispatchEvent('keydown', {key: 'Enter', isComposing: true, keyCode: 229})
    assert.notEqual(await school.inputValue(), '郑州大学')
    await cdp.send('Input.insertText', {text: composedQuery})
  } finally {
    await cdp.detach()
  }
  const match = list.getByRole('option', {name: /^郑州大学/})
  await match.waitFor()
  const listID = await list.getAttribute('id')
  assert.equal(await school.getAttribute('aria-controls'), listID)
  await school.press('ArrowDown')
  const active = list.getByRole('option', {selected: true})
  assert.equal(await active.getAttribute('id'), await school.getAttribute('aria-activedescendant'))
  assert.match(await active.innerText(), /^郑州大学/)
  await school.press('Enter')
  assert.equal(await school.inputValue(), '郑州大学')
  await school.and(page.locator(':focus')).waitFor()
  await list.waitFor({state: 'hidden'})
  await main(page).getByText('河南 · 郑州 · 公办本科', {exact: true}).waitFor()
  assert.deepEqual(requests.slice(start).filter(path => !/^GET \/(?:_next|api\/profile)(?:\/|$)/.test(path)), [],
    'typing and selecting a local reference must not fetch resources or submit data')
  assert.deepEqual(lookupLeaks, [], 'typed school queries must not appear in local request paths, query strings, or bodies')
}))

async function uploadFixture(page, csrf, filename, type, bytes) {
  const response = await page.request.post(`${origin}/api/documents`, {
    headers: {
      Origin: origin, 'X-CSRF-Token': csrf, 'Content-Type': type,
      'X-Action-Id': randomUUID(), 'X-Document-Name': filename, 'X-Document-Kind': 'other',
    },
    data: bytes,
    maxRedirects: 0,
  })
  const result = await response.json()
  assert.ok(response.ok() && result.ok, JSON.stringify(result.error))
  return result.data.document_id
}

test('image, mismatched, and linked DOCX previews stay private and restore keyboard focus', options, async () => fixturePage(async (page, {requests, csrf}) => {
  const batch = `synthetic-preview-${randomUUID()}`
  const name = `${batch}.png`
  const mismatch = `${batch}-mismatch.png`
  const linked = `${batch}-linked.docx`
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwTpsJAAICATNWh+JUAAAAAElFTkSuQmCC', 'base64')
  const linkedDocx = execFileSync('python3', [docxFixture], {timeout: 5000, maxBuffer: 16384})
  const picture = await uploadFixture(page, csrf, name, 'image/png', png)
  const wrong = await uploadFixture(page, csrf, mismatch, 'image/png', linkedDocx)
  const linkedDocument = await uploadFixture(page, csrf, linked,
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document', linkedDocx)
  await openPage(page, '文档')

  // The library loads independently of the route and displays paged results.
  // Search by this run's prefix before tabbing to any uploaded file.
  const library = page.getByRole('main', {name: '文档', exact: true})
  const search = library.getByRole('searchbox', {name: '搜索文档', exact: true})
  const list = library.getByRole('list', {name: '文档列表', exact: true})
  await tabTo(page, search)
  await page.keyboard.insertText(batch)
  await button(list, name).waitFor()
  assert.equal(await list.getByRole('listitem').count(), 3)

  const start = requests.length
  const dialog = page.getByRole('dialog', {name: '文档预览', exact: true})
  const close = button(dialog, '关闭')
  const download = dialog.getByRole('link', {name: '下载原件', exact: true})
  const focused = page.locator(':focus')

  async function openPreview(file, id) {
    await tabTo(page, file)
    await visibleFocus(file)
    await inReach(file)
    const [response] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'GET'
        && response.url() === `${origin}/api/documents/${id}/preview?page=1`),
      page.keyboard.press('Enter'),
    ])
    await close.and(focused).waitFor()
    assert.equal(await dialog.evaluate(element => element.matches(':modal')), true)
    await visibleFocus(close)
    await inReach(close)
    assert.equal(await download.getAttribute('href'), `/api/documents/${id}/download`)
    return response
  }

  async function dismissPreview(file) {
    assert.equal(await dialog.locator('iframe,object,embed,[src^="http"],[href^="http"]').count(), 0)
    await page.keyboard.press('Escape')
    await dialog.waitFor({state: 'hidden'})
    await file.and(focused).waitFor()
    await visibleFocus(file)
    await inReach(file)
  }

  const source = button(list, name)
  const imageResponse = await openPreview(source, picture)
  assert.equal(imageResponse.status(), 200)
  assert.equal(imageResponse.headers()['content-type'], 'image/png')
  const rendered = dialog.getByRole('img', {name: `${name}，第 1 页`, exact: true})
  await rendered.waitFor()
  assert.equal(await rendered.evaluate(element => element.decode().then(() => element.naturalWidth)), 1)
  const imageUrl = new URL(await rendered.getAttribute('src'))
  assert.equal(imageUrl.protocol, 'blob:')
  assert.equal(imageUrl.origin, origin)
  await page.keyboard.press('Tab')
  await download.and(focused).waitFor()
  await visibleFocus(download)
  await inReach(download)
  await page.keyboard.press('Shift+Tab')
  await close.and(focused).waitFor()
  await dismissPreview(source)

  for (const [filename, id] of [[mismatch, wrong], [linked, linkedDocument]]) {
    const file = button(list, filename)
    const response = await openPreview(file, id)
    // The PNG decoder rejects mismatched bytes. DOCX parsing rejects drawings
    // before a native renderer can load the original or its linked resources.
    assert.equal(response.status(), 415, `Expected safe fallback for ${filename}`)
    await dialog.getByRole('status').filter({hasText: '此文件暂时无法预览'}).waitFor()
    assert.equal(await dialog.locator('img').count(), 0)
    await dismissPreview(file)
  }

  assert.ok(requests.slice(start).includes(`GET /api/documents/${picture}/preview`))
  assert.ok(requests.slice(start).includes(`GET /api/documents/${wrong}/preview`))
  assert.ok(requests.slice(start).includes(`GET /api/documents/${linkedDocument}/preview`))
  assert.ok(!requests.slice(start).some(path => path.endsWith('/download')), 'preview does not download the original')
}))

test('failed library requests and saved drafts expose text status without relying on color', options, async () => fixturePage(async page => {
  await page.route('**/api/library', route => route.fulfill({
    status: 503,
    json: {ok: false, error: {code: 'connection_failed', message: 'Synthetic local library failure'}},
  }))
  await openPage(page, '文档')
  const error = main(page).getByRole('alert').filter({hasText: '无法读取文档库。'})
  await error.waitFor()
  await contrast(error)
  await page.unroute('**/api/library')
  await button(main(page), '重新读取文档库').press('Enter')
  await error.waitFor({state: 'hidden'})

  await openPage(page, '写作')
  await main(page).getByRole('textbox', {name: '文稿标题'}).fill(`Synthetic status check ${randomUUID()}`)
  await main(page).getByRole('textbox', {name: '文稿内容'}).fill('Synthetic draft only.')
  const dirty = main(page).getByRole('status').filter({hasText: '有未保存的编辑'})
  await dirty.waitFor()
  await contrast(dirty)
  await button(main(page), '保存原稿').press('Enter')
  const saved = main(page).getByRole('status').filter({hasText: /^已保存在本地$/})
  await saved.waitFor()
  await contrast(saved)
}))

test('catalogue labels distinguish unknown funding from the selected comparison row', options, async () => fixturePage(async page => {
  await openPage(page, '探索')
  const search = universitySearch(page)
  await search.waitFor()
  await contrast(search, '::placeholder')
  const {data} = await page.evaluate(async () => (await fetch('/api/catalogue?limit=100')).json())
  const opportunity = data.entries.find(item => (item.catalogue?.funding_state ?? 'unknown') === 'unknown')
  assert.ok(opportunity, 'Expected a catalogue opportunity with unknown funding')
  await openRecord(page, opportunity)
  const row = page.locator('.opportunity-detail')
  const funding = row.getByText('资助情况待核实', {exact: true}).first()
  await funding.waitFor()
  await contrast(funding)
  const bookmark = button(row, '收藏这个条目')
  const addedToShortlist = await bookmark.count() > 0
  if (addedToShortlist) await bookmark.press('Enter')
  await button(row, '取消收藏').waitFor()
  await button(row, '加入对比').press('Enter')
  const selected = button(row, '移出对比')
  await selected.waitFor()
  assert.equal(await selected.getAttribute('aria-pressed'), 'true')
  await contrast(selected)
  await selected.press('Enter')
  assert.equal(await button(row, '加入对比').getAttribute('aria-pressed'), 'false')
  if (addedToShortlist) await button(row, '取消收藏').press('Enter')
}))
