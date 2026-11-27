const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')

const origin = process.env.JINGDONG_QA_URL
if (!origin || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
  throw Error('Use an isolated fixture origin')
}

async function goHome(page) {
  const mobileMenu = page.getByRole('button', {name: '切换侧栏'})
  if (await mobileMenu.isVisible()) await mobileMenu.click()
  await page.getByRole('navigation', {name: '主导航'}).getByRole('button', {name: '首页', exact: true}).click()
  await page.getByRole('main', {name: '首页', exact: true}).waitFor()
}

test('Home keeps five horizontal milestones and opens Explore at wide, docked, and narrow widths', {timeout: 60000}, async () => {
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({reducedMotion: 'reduce'})
    const bootstrap = await context.request.get(`${origin}/api/bootstrap`)
    assert.equal((await bootstrap.json()).data.mode, 'fixture')
    const page = await context.newPage()
    for (const [width, docked] of [[1440,false], [1280,true], [1094,false], [760,false], [390,false], [320,false]]) {
      await page.setViewportSize({width, height: 950})
      await page.goto(origin, {waitUntil: 'domcontentloaded'})
      await page.getByText('离线样例', {exact: true}).waitFor()
      const launcher = page.getByRole('button', {name: '问小渡', exact: true})
      if (docked) {
        await launcher.click()
        await page.locator('.assistant-docked').waitFor()
      }

      const journey = page.getByRole('region', {name: '申请旅程', exact: true})
      const stops = journey.getByRole('list', {name: '申请里程碑'}).getByRole('button')
      await stops.last().waitFor()
      await page.evaluate(() => document.fonts.ready)
      // The bootstrap refresh can replace the initial journey while fonts settle.
      await page.waitForFunction(() => {
        const buttons = [...document.querySelectorAll('[aria-label="申请里程碑"] button')]
        const labels = ['选择','准备','提交','等待','结果']
        if (buttons.length !== labels.length || buttons.some((button,index) => button.querySelector('span:last-child')?.textContent !== labels[index])) return false
        const bounds = buttons.map(button => button.getBoundingClientRect())
        return bounds.every((rect,index) => rect.top === bounds[0].top && rect.width > 0 &&
          (index === 0 || rect.left >= bounds[index - 1].right - 1))
      })
      await stops.nth(3).focus()
      await page.keyboard.press('Tab')
      assert(await stops.last().evaluate(button => button === document.activeElement &&
        button.matches(':focus-visible') && getComputedStyle(button).outlineStyle === 'solid'))

      await page.keyboard.press('Enter')
      assert.equal(await stops.last().getAttribute('aria-expanded'), 'true')
      await journey.locator('#home-milestone-detail').getByRole('heading', {name: '结果'}).waitFor()

      assert.equal(await page.getByRole('region', {name: '留学目的地地图'}).count(), 0)
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))

      if (width === 1440) {
        for (const [label, pageName] of [[/^\d+\s*进行中的申请$/, '申请'], [/^\d+\s*收藏$/, '收藏']]) {
          await journey.getByRole('button', {name: label}).click()
          await page.getByRole('main', {name: pageName, exact: true}).waitFor()
          if (pageName === '申请') {
            assert.equal(await page.getByRole('button', {name: '申请记录', exact: true}).getAttribute('aria-pressed'), 'true')
          }
          await goHome(page)
        }
      }

      const browse = async () => {
        const hero = page.locator('.home-hero').getByRole('button', {name: '探索大学', exact: true})
        if (await hero.isVisible()) {
          await hero.click()
        } else {
          const choose = journey.getByRole('button', {name: '选择', exact: true})
          await choose.click()
          const milestoneLink = journey.getByRole('button', {name: '探索大学', exact: true})
          if (await milestoneLink.isVisible()) {
            await milestoneLink.click()
          } else {
            const mobileMenu = page.getByRole('button', {name: '切换侧栏'})
            if (await mobileMenu.isVisible()) await mobileMenu.click()
            await page.getByRole('navigation', {name: '主导航'}).getByRole('button', {name: '探索', exact: true}).click()
            return false
          }
        }
        return true
      }

      await browse()
      const country = page.getByRole('combobox', {name: '国家或地区', exact: true})
      await country.selectOption('Canada')
      const card = page.locator('.university-grid .university-card').first()
      await card.locator('.university-location').filter({hasText: '加拿大'}).waitFor()
      if (width === 1094) {
        await card.locator('button[id^="university-"]').click()
        await page.getByRole('button', {name: '返回大学列表', exact: true}).click()
        assert.equal(await country.inputValue(), 'Canada')
      }
      await goHome(page)
      const resetByCta = await browse()
      assert.equal(await country.inputValue(), resetByCta ? '' : 'Canada')
      assert.equal(await page.getByRole('tab', {name: '大学', exact: true}).getAttribute('aria-selected'), 'true')
      await goHome(page)
    }
  } finally {
    await browser.close()
  }
})
