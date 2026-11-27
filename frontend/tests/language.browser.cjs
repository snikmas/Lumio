const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')

const origin = process.env.JINGDONG_QA_URL
const options = {skip: !origin, timeout: 90_000}

function globe(page, name) {
  return page.getByRole('button', {name, exact: true})
}

function languageOption(page, name) {
  return page.getByRole('menuitemradio', {name, exact: true})
}

async function chooseLanguage(page, current, next) {
  await globe(page, current).click()
  await languageOption(page, next).click()
}

test('switching languages preserves an unsaved draft, navigation and the preference on reload', options, async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({viewport: {width: 390, height: 844}})
    page.setDefaultTimeout(12_000)
    const boot = await page.request.get(origin + '/api/bootstrap')
    assert.equal((await boot.json()).data.mode, 'fixture')
    await page.goto(origin + '/#writing')
    const switcher = globe(page, '显示语言')
    await switcher.click()
    assert.equal(await switcher.getAttribute('aria-expanded'), 'true')
    await switcher.click()
    assert.equal(await switcher.getAttribute('aria-expanded'), 'false')
    await switcher.focus()
    await switcher.press('Enter')
    const chinese = languageOption(page, '中文')
    assert.equal(await chinese.getAttribute('aria-checked'), 'true')
    assert.equal(await chinese.evaluate(element => document.activeElement === element), true)
    await chinese.press('Escape')
    assert.equal(await switcher.getAttribute('aria-expanded'), 'false')
    assert.equal(await switcher.evaluate(element => document.activeElement === element), true)
    await switcher.press('ArrowDown')
    await chinese.press('ArrowUp')
    const english = languageOption(page, 'English')
    assert.equal(await english.evaluate(element => document.activeElement === element), true)
    await english.press('Enter')
    await page.getByRole('heading', {name: 'Writing', exact: true}).waitFor()
    const input = page.getByRole('textbox', {name: 'Draft title'})
    await input.fill('我的笔记 · My own title')
    await chooseLanguage(page, 'Display language', '中文')
    assert.equal(await page.getByRole('textbox', {name: '文稿标题'}).inputValue(), '我的笔记 · My own title')
    await chooseLanguage(page, '显示语言', 'English')
    assert.equal(await input.inputValue(), '我的笔记 · My own title')
    assert.equal(new URL(page.url()).hash, '#writing')
    await input.fill('')
    await page.reload()
    await globe(page, 'Display language').waitFor()
    assert.equal(await page.locator('html').getAttribute('lang'), 'en')
    assert.match(await page.title(), /Lumio/)
    const englishGlobe = globe(page, 'Display language')
    await englishGlobe.press('Enter')
    assert.equal(await languageOption(page, 'English').getAttribute('aria-checked'), 'true')
    await languageOption(page, 'English').press('End')
    await languageOption(page, '中文').press('Enter')
    assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN')
    await page.reload()
    await globe(page, '显示语言').waitFor()
    assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN')
    assert.equal(await page.getByRole('main').getByRole('button', {name: '指南与帮助'}).count(), 0)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
  } finally {
    await browser.close()
  }
})

test('English catalogue uses original names and an English companion message gets an English reply', options, async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({viewport: {width: 1440, height: 960}})
    page.setDefaultTimeout(12_000)
    const boot = await page.request.get(origin + '/api/bootstrap')
    assert.equal((await boot.json()).data.mode, 'fixture')
    await page.goto(origin + '/#explore')
    await chooseLanguage(page, '显示语言', 'English')
    const cards = page.getByRole('button', {name: /^View university details/})
    await cards.first().waitFor()
    const first = await cards.first().getAttribute('aria-label')
    assert.doesNotMatch(first, /\p{Script=Han}/u)
    assert.equal(await page.getByRole('button', {name: '收藏', exact: true}).count(), 0)
    await cards.first().click()
    await page.locator('[data-catalogue-title]').waitFor()
    assert.doesNotMatch(await page.locator('[data-catalogue-title]').innerText(), /\p{Script=Han}/u)
    await page.getByRole('button', {name: 'Ask Lumio'}).click()
    const reply = page.waitForRequest(request => request.method() === 'POST' && request.postDataJSON()?.operation === 'message', {timeout: 12_000})
    await page.getByRole('textbox', {name: 'Message Lumio'}).fill('How do I start an application?')
    await page.getByRole('button', {name: 'Send message'}).click()
    assert.equal((await reply).postDataJSON().reply_language, 'en')
    await page.getByText(/This offline demo uses local examples/).waitFor()
  } finally {
    await browser.close()
  }
})

test('status messages switch languages along with the current screen', options, async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(12_000)
    const boot = await page.request.get(origin + '/api/bootstrap')
    assert.equal((await boot.json()).data.mode, 'fixture')
    await page.goto(origin + '/#settings')
    await page.getByRole('button', {name: '恢复默认布局'}).click()
    await page.getByText('已恢复默认布局。').waitFor()
    await chooseLanguage(page, '显示语言', 'English')
    await page.getByText('Default layout restored.').waitFor()
    await chooseLanguage(page, 'Display language', '中文')
    await page.getByText('已恢复默认布局。').waitFor()
  } finally {
    await browser.close()
  }
})

test('English punctuation uses Latin glyph widths across Home, companion and catalogue', options, async t => {
  const browser = await chromium.launch()
  try {
    for (const width of [1440, 390]) {
      for (const language of ['en', 'zh-CN']) {
        const page = await browser.newPage({viewport: {width, height: 960}})
        page.setDefaultTimeout(12_000)
        await page.goto(origin + '/#home')
        if (language === 'en') await chooseLanguage(page, '显示语言', 'English')

        async function checkPunctuation(surface, name) {
          await surface.waitFor()
          const metrics = await surface.evaluate(parent => {
            const example = document.createElement('span')
            example.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font-size:16px;font-weight:400'
            parent.append(example)
            const widthOf = value => {
              example.textContent = value
              return example.getBoundingClientRect().width
            }
            const result = {curly: widthOf('’'), straight: widthOf("'"), han: widthOf('中文'), ideographic: widthOf('。')}
            example.remove()
            return result
          })
          const diagnostic = `${width}px ${language} ${name} ${JSON.stringify(metrics)}`
          t.diagnostic(diagnostic)
          if (language === 'en') assert.ok(metrics.curly < 8 && metrics.straight < 8, diagnostic)
          assert.ok(metrics.han >= 24 && metrics.ideographic >= 12, diagnostic)
        }

        await checkPunctuation(page.locator('.home-dashboard'), 'Home')
        await page.getByRole('button', {name: language === 'en' ? 'Ask Lumio' : '问小渡', exact: true}).click()
        await checkPunctuation(page.locator('.assistant-composer'), 'companion')
        await page.goto(origin + '/?surface=results#explore')
        await globe(page, language === 'en' ? 'Display language' : '显示语言').waitFor()
        await checkPunctuation(page.locator('.catalogue-results'), 'catalogue')
        const card = page.getByRole('button', {name: language === 'en' ? /^View university details/ : /^查看大学详情/}).first()
        await card.waitFor()
        const academicName = await card.getAttribute('aria-label')
        if (language === 'en') assert.doesNotMatch(academicName, /\p{Script=Han}/u)
        else assert.match(academicName, /\p{Script=Han}/u)
        await page.close()
      }
    }
  } finally {
    await browser.close()
  }
})
