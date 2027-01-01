const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')

const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const {flushSync} = require('react-dom')
  require('../app/globals.css')
  const Controls = require('../components/wren-turn-controls.tsx').default
  const root = createRoot(document.getElementById('root'))
  window.calls = []
  window.renderTurn = ({chatControlBusy = false, chatId = 'synthetic-chat', ...props} = {}) => {
    const workspace = {chatId, busy: true, chatControlBusy,
      stop: () => window.calls.push('stop'), cancelWork: () => window.calls.push('cancel'),
      consent: granted => window.calls.push(['consent', granted])}
    flushSync(() => root.render(React.createElement(Controls, {
      workspace, showStop: true, showCancelWork: true, showRevoke: true, route: 'synthetic-cloud', ...props
    })))
  }
  window.renderTurn()
`, path.join(__dirname, 'wren-turn-controls-entry.cjs'))

async function mount(t, language) {
  const browser = await chromium.launch({headless: true})
  t.after(() => browser.close())
  const page = await browser.newPage({serviceWorkers: 'block'})
  page.setDefaultTimeout(3000)
  await page.route('**/*', route => route.abort())
  await page.setContent(`<!doctype html><html lang="${language}"><body>
    <aside role="dialog" style="width:330px;display:flex;flex-direction:column" onkeydown="if(event.key==='Escape') this.hidden=true">
      <div id="root" style="display:contents"></div><textarea aria-label="Draft"></textarea>
    </aside></body></html>`)
  await page.addStyleTag({content: bundle.css.replace(/^@import\s+.*;\s*$/gm, '')})
  await page.addScriptTag({content: bundle.script})
  return page
}

for (const language of ['en', 'zh-CN']) {
  test(`a running turn keeps Stop visible and discloses distinct actions inline by keyboard in ${language}`, async t => {
    const page = await mount(t, language)
    const en = language === 'en'
    const button = name => page.getByRole('button', {name, exact: true})
    const stop = button(en ? 'Stop generating' : '停止生成')
    const toggle = button(en ? 'Chat actions' : '对话操作')
    const cancel = button(en ? 'Cancel all work in this conversation and revoke consent' : '取消此对话全部工作并撤销授权')
    const revoke = button(en ? 'Revoke consent for this conversation' : '撤销此对话授权')
    const focused = locator => locator.evaluate(el => el === document.activeElement)

    assert.equal(await page.getByRole('button').count(), 2)
    assert.equal((await stop.boundingBox()).y, (await toggle.boundingBox()).y)
    await stop.press('Enter')
    await page.keyboard.press('Tab')
    assert.ok(await focused(toggle))
    await page.keyboard.press('Space')
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
    assert.equal(await page.getByRole('dialog').count(), 1)
    await page.keyboard.press('Tab')
    assert.ok(await focused(cancel))
    await page.keyboard.press('Tab')
    assert.ok(await focused(revoke))
    await page.keyboard.press('Escape')
    assert.ok(await focused(toggle))
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    assert.deepEqual(await page.evaluate(() => window.calls), ['stop'])

    await page.keyboard.press('Enter')
    for (const width of [330, 260]) {
      await page.locator('aside').evaluate((el, width) => {el.style.width = width + 'px'}, width)
      const triggerBox = await toggle.boundingBox(), draft = await page.getByRole('textbox').boundingBox()
      for (const action of [cancel, revoke]) {
        const box = await action.boundingBox()
        assert.ok(box.y >= triggerBox.y + triggerBox.height && box.y + box.height <= draft.y)
        assert.ok(box.x >= 0 && box.x + box.width <= width)
        assert.ok(await action.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight))
      }
    }
    await cancel.press('Enter')
    assert.ok(await focused(toggle))
    await toggle.click()
    await revoke.click()
    assert.deepEqual(await page.evaluate(() => window.calls), ['stop', 'cancel', ['consent', false]])
    await page.keyboard.press('Tab')
    assert.ok(await focused(page.getByRole('textbox')))
  })
}

test('only eligible actions appear, retaining control locks, fixture scope and interrupted consent', async t => {
  const page = await mount(t, 'en')
  const render = props => page.evaluate(value => window.renderTurn(value), props)
  const buttons = page.getByRole('button')
  const toggle = page.getByRole('button', {name: 'Chat actions'})
  await render({chatControlBusy: true})
  await toggle.click()
  const locked = page.getByRole('button', {disabled: true})
  assert.equal(await locked.count(), 3)
  for (const button of await locked.all()) await button.dispatchEvent('click')
  assert.deepEqual(await page.evaluate(() => window.calls), [])

  await render({chatId: 'offline-chat', route: 'fixture', showStop: false, showRevoke: false})
  await page.getByRole('button', {name: 'Chat actions', expanded: false}).waitFor()
  await toggle.click()
  assert.deepEqual(await buttons.allInnerTexts(), ['Chat actions', 'Cancel all work in this conversation'])
  await buttons.last().click()
  await render({showStop: false, showCancelWork: false})
  await toggle.click()
  assert.deepEqual(await buttons.allInnerTexts(), ['Chat actions', 'Revoke consent for this conversation'])
  await buttons.last().click()
  assert.deepEqual(await page.evaluate(() => window.calls), ['cancel', ['consent', false]])

  await render({showCancelWork: false, showRevoke: false})
  assert.deepEqual(await buttons.allInnerTexts(), ['Stop generating'])
  await render({showStop: false, showCancelWork: false, showRevoke: false})
  assert.equal(await buttons.count(), 0)
})
