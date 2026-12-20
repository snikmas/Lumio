const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {workspaceFixture, degree, award, firstApplication, secondApplication} = require('./navigation-catalogue-fixture.cjs')
const english = require('../lib/messages.en.json')
const origin = process.env.JINGDONG_NAVIGATION_QA_URL
const options = {skip: !origin, timeout: 60_000}
const button = (view, name) => view.getByRole('button', {name, exact: true})

async function surface(run, language = 'en') {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({viewport: {width: 1600, height: 1100}, serviceWorkers: 'block', reducedMotion: 'reduce'})
    await context.addInitScript(value => localStorage.setItem('lumio-language', value), language)
    const fixture = workspaceFixture({bookmarks: structuredClone([degree, award]), applications: structuredClone([firstApplication, secondApplication])})
    for (const saved of fixture.saved.values()) saved.note = `${saved.snapshot.name} ${'Synthetic retained note. '.repeat(24)}`
    const errors = []
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname === '/api/writing' && route.request().method() === 'GET') return route.fulfill({json: {ok: true, data: {entries: [], total_count: 0, next_offset: null}}})
      if (url.pathname.startsWith('/api/')) return fixture.handle(route)
      return route.continue()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(origin, {waitUntil: 'networkidle'})
    const copy = source => language === 'en' ? english[source] || source : source
    await button(page.locator('#agent-chat-panel'), copy('收起 {0} 助手').replace('{0}', copy('小渡'))).click()
    await run(page, fixture, copy)
    assert.deepEqual(fixture.unexpected, [])
    assert.deepEqual(errors, [])
  } finally {await browser.close()}
}

async function settle(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

async function tabTo(page, target, key = 'Tab', limit = 30) {
  for (let index = 0; index < limit; index++) {
    await page.keyboard.press(key)
    if (await target.evaluate(node => node === document.activeElement)) return
  }
  assert.fail(`Keyboard did not reach ${await target.evaluate(node => node.textContent || node.getAttribute('aria-label') || node.tagName)}`)
}

async function assertClearFocus(page, target) {
  await settle(page)
  const geometry = await target.evaluate(node => {
    const box = node.getBoundingClientRect(), style = getComputedStyle(node)
    const ring = Math.max(0, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset)) || 0
    const top = document.querySelector('main .topbar').getBoundingClientRect().bottom
    const bars = [...document.querySelectorAll('.sidebar, .workspace-shell > button[aria-controls="agent-chat-panel"]')]
      .filter(bar => bar.getClientRects().length && getComputedStyle(bar).visibility !== 'hidden')
      .map(bar => bar.getBoundingClientRect()).filter(rect => rect.width && rect.height && rect.top > 0)
    const bottom = innerWidth <= 700 ? Math.min(innerHeight, ...bars.map(rect => rect.top)) : innerHeight
    const hits = [0.2, 0.5, 0.8].map(part => {
      const hit = document.elementFromPoint(box.left + box.width * part, box.top + box.height / 2)
      return hit === node || node.contains(hit)
    })
    return {name: node.textContent || node.getAttribute('aria-label') || node.tagName, active: node === document.activeElement,
      top: box.top, bottom: box.bottom, clearTop: top, clearBottom: bottom, ring, hits}
  })
  assert.equal(geometry.active, true, JSON.stringify(geometry))
  assert.ok(geometry.top - geometry.ring >= geometry.clearTop - 1, JSON.stringify(geometry))
  assert.ok(geometry.bottom + geometry.ring <= geometry.clearBottom + 1, JSON.stringify(geometry))
  assert.ok(geometry.hits.every(Boolean), JSON.stringify(geometry))
  return geometry
}

async function navigate(page, copy, name) {
  const nav = page.getByRole('navigation', {name: copy('主导航')})
  if (page.viewportSize().width <= 960) await button(page, copy('切换侧栏')).click()
  await button(nav, name).click()
}

function savedControls(page, item, en) {
  const list = page.getByRole('region', {name: en ? 'Saved list' : '收藏列表', exact: true})
  return {
    title: button(list, item.name),
    textarea: list.getByRole('textbox', {name: en ? `Note for ${item.name}` : `备注：${item.name}`, exact: true}),
    compare: button(list, en ? `Add ${item.name} to comparison` : `加入对比：${item.name}`),
    remove: button(list, en ? `Remove ${item.name} from saved` : `取消收藏：${item.name}`),
  }
}

async function reachNote(page, controls, savedNote, alreadyOpen) {
  const {title, textarea} = controls
  await title.focus()
  if (alreadyOpen) {
    await tabTo(page, textarea)
  } else {
    const opener = button(page, savedNote.trim())
    await tabTo(page, opener)
    await assertClearFocus(page, opener)
    await page.keyboard.press('Enter')
    await textarea.waitFor()
  }
  await assertClearFocus(page, textarea)
}

for (const language of ['en', 'zh-CN']) {
  test(`Saved keyboard focus clears both bars, preserves notes and returns from dialogs (${language})`, options, async t => surface(async (page, fixture, copy) => {
    const en = language === 'en'
    await navigate(page, copy, en ? 'Open saved' : '打开收藏')
    await savedControls(page, degree, en).title.waitFor()
    const panel = page.locator('#agent-chat-panel')
    const launcher = button(page, en ? 'Open Wren' : '打开小渡')
    const viewports = [{width: 390, height: 740}, {width: 320, height: 640}, {width: 700, height: 740}, {width: 701, height: 900}, {width: 1600, height: 1100}]
    for (const [index, viewport] of viewports.entries()) {
      await page.setViewportSize(viewport)
      for (const item of [degree, award]) {
        const controls = savedControls(page, item, en)
        const {remove, compare, textarea} = controls
        const savedNote = fixture.saved.get(item.opportunity_id).note
        const draft = `${savedNote}Synthetic unsaved mobile note.`
        // After editing, the inline field stays mounted across viewport changes.
        await reachNote(page, controls, savedNote, index > 0)
        if (index === 0) {
          assert.equal(await textarea.inputValue(), savedNote)
          await page.keyboard.press('Control+End')
          await page.keyboard.type('Synthetic unsaved mobile note.')
        }
        assert.equal(await textarea.inputValue(), draft)
        const caret = await textarea.evaluate(node => [node.selectionStart, node.selectionEnd])
        await tabTo(page, compare)
        await assertClearFocus(page, compare)
        await tabTo(page, remove)
        await assertClearFocus(page, remove)
        await page.keyboard.press('Enter')
        const dialog = page.getByRole('dialog', {name: copy('取消收藏？'), exact: true})
        await dialog.waitFor()
        assert.equal(await dialog.getByText(savedNote.trim(), {exact: true}).count(), 1)
        assert.equal(await dialog.getByText(draft, {exact: true}).count(), 1)
        await button(dialog, copy('保留收藏')).press('Enter')
        await dialog.waitFor({state: 'hidden'})
        await assertClearFocus(page, remove)
        await tabTo(page, compare, 'Shift+Tab')
        await assertClearFocus(page, compare)
        await tabTo(page, textarea, 'Shift+Tab')
        await assertClearFocus(page, textarea)
        assert.equal(await textarea.inputValue(), draft)
        assert.deepEqual(await textarea.evaluate(node => [node.selectionStart, node.selectionEnd]), caret)
      }
      await launcher.click()
      await page.locator('#agent-chat-panel[aria-hidden=false]').waitFor()
      if (viewport.width <= 960) {
        assert.equal(await panel.getAttribute('aria-modal'), 'true')
        assert.equal(await panel.evaluate(node => node.contains(document.activeElement)), true)
        await page.keyboard.press('Escape')
      } else {
        await button(panel, copy('收起 {0} 助手').replace('{0}', copy('小渡'))).click()
      }
      await launcher.waitFor()
      assert.equal(await panel.getAttribute('aria-hidden'), 'true')
      assert.equal(await launcher.evaluate(node => node === document.activeElement), true)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
      if (viewport.width > 700) assert.ok(['auto', '0px'].includes(await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingBottom)))
      if (process.env.JINGDONG_MOBILE_EVIDENCE_DIR) await page.screenshot({path: `${process.env.JINGDONG_MOBILE_EVIDENCE_DIR}/saved-${language}-${viewport.width}.png`})
      t.diagnostic(`Keyboard focus and dialog restoration: ${language} ${viewport.width}×${viewport.height}`)
    }
    assert.deepEqual(fixture.requests.filter(request => request.method !== 'GET'), [])
    assert.equal(fixture.saved.size, 2)
  }, language))
}

function luminance(rgb) {
  return rgb.slice(0, 3).map(value => {
    const channel = value / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0)
}

async function contrast(button) {
  assert.equal(await button.isEnabled(), true)
  const colors = await button.evaluate(node => {
    const style = getComputedStyle(node)
    return {foreground: style.color, background: style.backgroundColor, gradient: style.backgroundImage, opacity: style.opacity,
      ancestorsOpaque: [...(function* () {for (let parent = node.parentElement; parent; parent = parent.parentElement) yield parent})()].every(parent => getComputedStyle(parent).opacity === '1')}
  })
  assert.equal(colors.opacity, '1')
  assert.equal(colors.ancestorsOpaque, true)
  const parse = color => color.match(/[\d.]+/g).map(Number)
  const foreground = parse(colors.foreground)
  assert.ok(foreground.length === 3 || foreground[3] === 1, colors.foreground)
  const text = luminance(foreground)
  const ratio = rgb => {
    const background = luminance(rgb)
    return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05)
  }
  const solid = colors.gradient === 'none'
  const stops = solid ? [parse(colors.background)] : colors.gradient.match(/rgba?\([^)]+\)/g)?.map(parse)
  assert.ok(stops?.length >= (solid ? 1 : 2), colors.gradient)
  for (const stop of stops) assert.ok(stop.length === 3 || stop[3] === 1, JSON.stringify(colors))
  let minimum = Math.min(...stops.map(ratio))
  for (let segment = 1; segment < stops.length; segment++) {
    for (let sample = 1; sample < 100; sample++) {
      const rgb = stops[segment - 1].slice(0, 3).map((channel, index) => channel + (stops[segment][index] - channel) * sample / 100)
      minimum = Math.min(minimum, ratio(rgb))
    }
  }
  assert.ok(minimum >= 4.5, `${await button.innerText()}: ${minimum.toFixed(3)}:1 ${JSON.stringify(colors)}`)
  return minimum
}

async function checkContrast(page, target, t, language, previous) {
  await target.waitFor()
  for (const state of ['normal', 'hover', 'focus']) {
    if (state === 'hover') {
      await target.hover()
    } else {
      await page.mouse.move(0, 0)
      if (state === 'focus') {
        if (previous) await previous.focus()
        else {
          await target.focus()
          await page.keyboard.press('Shift+Tab')
        }
        await page.keyboard.press('Tab')
      }
    }
    await settle(page)
    assert.equal(await target.evaluate(node => node.matches(':hover')), state === 'hover')
    assert.equal(await target.evaluate(node => node === document.activeElement && node.matches(':focus-visible')), state === 'focus')
    t.diagnostic(`${language} ${page.viewportSize().width}px ${state} ${await target.innerText()}: ${(await contrast(target)).toFixed(3)}:1`)
  }
}

for (const language of ['en', 'zh-CN']) {
  test(`enabled short and long primary labels retain normal-text contrast across hover and keyboard focus (${language})`, options, async t => surface(async (page, fixture, copy) => {
    for (const [index, width] of [320, 1600].entries()) {
      await page.setViewportSize({width, height: 900})
      const en = language === 'en'
      await navigate(page, copy, en ? 'Home' : '首页')
      const long = button(page.getByRole('main'), en ? 'Continue my application' : '继续申请')
      await checkContrast(page, long, t, language)
      await navigate(page, copy, en ? 'Open saved' : '打开收藏')
      const controls = savedControls(page, degree, en)
      const {textarea, remove} = controls
      const savedNote = fixture.saved.get(degree.opportunity_id).note
      await reachNote(page, controls, savedNote, index > 0)
      const draft = `${savedNote}Synthetic unsaved contrast note.`
      if (index === 0) await textarea.fill(draft)
      assert.equal(await textarea.inputValue(), draft)
      await remove.click()
      const dialog = page.getByRole('dialog', {name: copy('取消收藏？'), exact: true})
      const short = button(dialog, copy('确认取消收藏'))
      await checkContrast(page, short, t, language, button(dialog, copy('保留收藏')))
      if (process.env.JINGDONG_MOBILE_EVIDENCE_DIR) await page.screenshot({path: `${process.env.JINGDONG_MOBILE_EVIDENCE_DIR}/primary-${language}-${width}.png`})
      await button(dialog, copy('保留收藏')).click()
      assert.equal(await textarea.inputValue(), draft)
    }
    assert.deepEqual(fixture.requests.filter(request => request.method !== 'GET'), [])
  }, language))

  test(`visible rail labels fit, wrap and remain reachable without widening the supplied rail (${language})`, options, async () => surface(async (page, fixture, copy) => {
    const nav = page.getByRole('navigation', {name: copy('主导航')})
    for (const width of [1600, 768, 390, 320]) {
      await page.setViewportSize({width, height: 640})
      const drawer = page.getByRole('dialog', {name: copy('工作台导航'), exact: true})
      const menu = button(page, copy('切换侧栏'))
      if (width <= 960) {
        await menu.press('Enter')
        await drawer.waitFor()
        await tabTo(page, button(nav, language === 'en' ? 'Profile' : '我的资料'))
      }
      const labels = nav.locator('.nav-item:visible')
      const expected = language === 'en'
        ? ['Home', 'Explore', 'Profile', 'Writing', 'Saved', 'Applications', 'Review', 'Guide']
        : ['首页', '探索', '我的资料', '写作', '收藏', '申请', '审阅', '指南']
      assert.deepEqual(await labels.locator('span').allInnerTexts(), expected)
      assert.equal((await page.locator('.sidebar').boundingBox()).width, width <= 960 ? 280 : 178)
      for (const item of await labels.all()) {
        await item.focus()
        await settle(page)
        const geometry = await item.evaluate(node => {
          const button = node.getBoundingClientRect(), rail = node.closest('nav').getBoundingClientRect()
          const text = node.querySelector('span'), range = document.createRange()
          range.selectNodeContents(text)
          return {button: {left: button.left, right: button.right, top: button.top, bottom: button.bottom},
            rail: {top: rail.top, bottom: rail.bottom}, text: [...range.getClientRects()].map(rect => ({left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom})),
            focused: document.activeElement === node, name: text.textContent, viewport: innerHeight}
        })
        assert.equal(geometry.focused, true)
        assert.ok(geometry.button.top >= Math.max(0, geometry.rail.top) - 1, JSON.stringify(geometry))
        assert.ok(geometry.button.bottom <= Math.min(geometry.viewport, geometry.rail.bottom) + 1, JSON.stringify(geometry))
        assert.ok(geometry.text.length > 0, JSON.stringify(geometry))
        for (const text of geometry.text) {
          assert.ok(text.left >= geometry.button.left - 1 && text.right <= geometry.button.right + 1, JSON.stringify(geometry))
          assert.ok(text.top >= geometry.button.top - 1 && text.bottom <= geometry.button.bottom + 1, JSON.stringify(geometry))
        }
      }
      if (width <= 960) {
        await page.keyboard.press('Escape')
        await drawer.waitFor({state: 'hidden'})
        assert.equal(await menu.evaluate(node => node === document.activeElement), true)
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    }
    assert.deepEqual(fixture.requests.filter(request => request.method !== 'GET'), [])
  }, language))
}
