const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')

const origin = process.env.JINGDONG_QA_URL
const options = {skip: !origin, timeout: 90_000}

test('switching languages preserves an unsaved draft, navigation and the preference on reload', options, async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({viewport: {width: 390, height: 844}})
    const boot = await page.request.get(origin + '/api/bootstrap')
    assert.equal((await boot.json()).data.mode, 'fixture')
    await page.goto(origin + '/#writing')
    const switcher = page.getByRole('button', {name: 'Switch to English'})
    await switcher.focus()
    await switcher.press('Enter')
    await page.getByRole('heading', {name: 'Writing', exact: true}).waitFor()
    const input = page.getByRole('textbox', {name: 'Draft title'})
    await input.fill('我的笔记 · My own title')
    await page.getByRole('button', {name: '切换到简体中文'}).click()
    assert.equal(await page.getByRole('textbox', {name: '文稿标题'}).inputValue(), '我的笔记 · My own title')
    await page.getByRole('button', {name: 'Switch to English'}).click()
    assert.equal(await input.inputValue(), '我的笔记 · My own title')
    assert.equal(new URL(page.url()).hash, '#writing')
    await input.fill('')
    await page.reload()
    await page.getByRole('button', {name: '切换到简体中文'}).waitFor()
    assert.equal(await page.locator('html').getAttribute('lang'), 'en')
    assert.match(await page.title(), /Lumio/)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
  } finally {
    await browser.close()
  }
})

test('English catalogue uses original names and English chat starters get English replies', options, async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({viewport: {width: 1440, height: 960}})
    const boot = await page.request.get(origin + '/api/bootstrap')
    assert.equal((await boot.json()).data.mode, 'fixture')
    await page.goto(origin + '/#explore')
    await page.getByRole('button', {name: 'Switch to English'}).click()
    const cards = page.getByRole('button', {name: /^View university details/})
    await cards.first().waitFor()
    const first = await cards.first().getAttribute('aria-label')
    assert.doesNotMatch(first, /\p{Script=Han}/u)
    assert.equal(await page.getByRole('button', {name: '收藏', exact: true}).count(), 0)
    await cards.first().click()
    await page.locator('[data-catalogue-title]').waitFor()
    assert.doesNotMatch(await page.locator('[data-catalogue-title]').innerText(), /\p{Script=Han}/u)
    await page.getByRole('button', {name: 'Ask Lumio'}).click()
    const reply = page.waitForRequest(request => request.method() === 'POST' && request.postDataJSON()?.operation === 'message')
    await page.getByRole('button', {name: 'How do I start an application?'}).click()
    assert.equal((await reply).postDataJSON().reply_language, 'en')
    await page.getByText(/Hi, I’m Lumio\. This offline demo uses local examples/).waitFor()
  } finally {
    await browser.close()
  }
})

test('status messages switch languages along with the current screen', options, async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const boot = await page.request.get(origin + '/api/bootstrap')
    assert.equal((await boot.json()).data.mode, 'fixture')
    await page.goto(origin + '/#settings')
    await page.getByRole('button', {name: '恢复默认布局'}).click()
    await page.getByText('已恢复默认布局。').waitFor()
    await page.getByRole('button', {name: 'Switch to English'}).click()
    await page.getByText('Default layout restored.').waitFor()
    await page.getByRole('button', {name: '切换到简体中文'}).click()
    await page.getByText('已恢复默认布局。').waitFor()
  } finally {
    await browser.close()
  }
})
