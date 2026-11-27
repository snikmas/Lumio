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

test('Home keeps five horizontal milestones and usable destination controls at wide, docked, and narrow widths', {timeout: 60000}, async () => {
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({reducedMotion: 'reduce'})
    const bootstrap = await context.request.get(`${origin}/api/bootstrap`)
    assert.equal((await bootstrap.json()).data.mode, 'fixture')
    const page = await context.newPage()
    for (const [width, docked] of [[1440,false], [1280,true], [1094,false], [760,false], [390,false], [320,false]]) {
      await page.setViewportSize({width, height: 950})
      await page.goto(origin)
      await page.getByRole('button', {name: /欧洲，[1-9]\d* 所已收录大学/}).waitFor()
      const launcher = page.getByRole('button', {name: '问小渡', exact: true})
      if (docked) {
        await launcher.click()
        await page.locator('.assistant-docked').waitFor()
      }

      const journey = page.getByRole('region', {name: '申请旅程', exact: true})
      const stops = journey.getByRole('list', {name: '申请里程碑'}).getByRole('button')
      await stops.last().waitFor()
      assert.deepEqual(await stops.locator('span:last-child').allTextContents(), ['选择','准备','提交','等待','结果'])
      assert(await stops.evaluateAll(buttons => {
        const bounds = buttons.map(button => button.getBoundingClientRect())
        return bounds.every((rect,index) => rect.top === bounds[0].top && rect.width > 0 &&
          (index === 0 || rect.left >= bounds[index - 1].right - 1))
      }))
      await stops.nth(3).focus()
      await page.keyboard.press('Tab')
      assert(await stops.last().evaluate(button => button === document.activeElement &&
        button.matches(':focus-visible') && getComputedStyle(button).outlineStyle === 'solid'))

      await page.keyboard.press('Enter')
      assert.equal(await stops.last().getAttribute('aria-expanded'), 'true')
      await journey.locator('#home-milestone-detail').getByRole('heading', {name: '结果'}).waitFor()

      const destination = page.getByRole('region', {name: '留学目的地地图'})
      const map = await destination.locator('.destination-map').boundingBox()
      const countries = await destination.locator('.destination-countries').boundingBox()
      assert(map && countries)
      if (width <= 390) assert(map.y + map.height <= countries.y)
      else assert(map.x + map.width <= countries.x)
      const geometry = () => destination.locator('.destination-map,.map-region,.destination-countries').evaluateAll(elements =>
        elements.map(el => {
          const box = el.getBoundingClientRect()
          return [box.left + scrollX,box.top + scrollY,box.width,box.height].map(Math.round)
        }))
      const initialGeometry = await geometry()
      for (const label of ['北美', '亚洲', '大洋洲', '欧洲']) {
        const marker = destination.getByRole('button', {name: new RegExp('^' + label + '，')})
        await marker.click()
        assert.deepEqual(await geometry(), initialGeometry, label + ' shifted at width ' + width)
      }
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))

      if (width === 1440) {
        const asia = destination.getByRole('button', {name: /亚洲，[1-9]\d* 所已收录大学/})
        await asia.click()
        for (const [label, pageName] of [[/^\d+\s*进行中的申请$/, '申请'], [/^\d+\s*收藏$/, '收藏']]) {
          await journey.getByRole('button', {name: label}).click()
          await page.getByRole('main', {name: pageName, exact: true}).waitFor()
          if (pageName === '申请') {
            assert.equal(await page.getByRole('button', {name: '申请记录', exact: true}).getAttribute('aria-pressed'), 'true')
          }
          await goHome(page)
          assert.equal(await asia.getAttribute('aria-pressed'), 'true')
        }
      }

      const northAmerica = destination.getByRole('button', {name: /北美，[1-9]\d* 所已收录大学/})
      await northAmerica.focus()
      await northAmerica.press('Enter')
      assert.equal(await northAmerica.getAttribute('aria-pressed'), 'true')
      const canada = destination.getByRole('button', {name: /加拿大 [1-9]\d* 所大学/})
      const expectedCards = parseInt(await canada.locator('small').innerText(),10)
      await canada.click()
      await page.waitForFunction(count => document.querySelector('.filter-grid select')?.value === 'Canada' &&
        document.querySelectorAll('.university-grid .university-card').length === count, expectedCards)
      const locations = await page.locator('.university-grid .university-location').allTextContents()
      assert.equal(locations.length, expectedCards)
      assert(locations.every(location => location.endsWith('加拿大')))

      if (width === 1094) {
        const card = page.locator('.university-card-open').first()
        await card.click()
        const back = page.getByRole('button', {name: '返回大学列表', exact: true})
        await back.click()
        await card.waitFor()
        assert.equal(await page.locator('.filter-grid select').first().inputValue(), 'Canada')
        await card.click()
        await back.waitFor()
        await goHome(page)
        await destination.getByRole('button', {name: /浏览全部/}).click()
        await page.waitForFunction(count => document.querySelectorAll('.university-card').length > count, expectedCards)
        assert.equal(await page.locator('.filter-grid select').first().inputValue(), '')
      }
      await goHome(page)
      assert.equal(await northAmerica.getAttribute('aria-pressed'), 'true')
      assert.equal(await canada.getAttribute('aria-current'), width === 1094 ? null : 'true')
      await destination.getByRole('button', {name: /浏览全部/}).click()
      await page.waitForFunction(() => document.querySelector('.filter-grid select')?.value === '')
      await goHome(page)
      assert.equal(await northAmerica.getAttribute('aria-pressed'), 'true')
      assert.equal(await canada.getAttribute('aria-current'), null)
    }
  } finally {
    await browser.close()
  }
})
