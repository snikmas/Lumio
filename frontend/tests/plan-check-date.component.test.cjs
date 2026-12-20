const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const bundle = require('./isolated-workspace.cjs')
const F = require('./navigation-catalogue-fixture.cjs')

const origin = 'https://workspace.example.invalid'
const button = (scope, name) => scope.getByRole('button', {name, exact: true})

async function visit(t, width, lang) {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({viewport: {width, height: 844}, timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce'})
  await page.clock.setFixedTime(new Date('2026-12-20T15:00:00+08:00'))
  page.setDefaultTimeout(6000)
  const [first, second] = structuredClone([F.firstApplication, F.secondApplication])
  const id = second.application.application_id
  first.journey = {...F.journeyRecord(first), stage: 'waiting', follow_up_at: '2027-01-15',
    applicant_reported: true, submission: {state: 'applicant_reported', provenance: 'applicant_report', receipt: null, recorded_at: F.checkedAt}}
  second.journey = F.journeyRecord(second)
  const fixture = F.workspaceFixture({applications: [first, second]})
  const errors = [], writes = []
  let mode = 'fixture'
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(({origin, lang}) => {
    if (location.origin === origin) localStorage.setItem('lumio-language', lang)
  }, {origin, lang})
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    assert.equal(url.origin, origin)
    if (request.method() !== 'GET') writes.push(url.pathname)
    if (url.pathname === '/') return route.fulfill({contentType: 'text/html', body: '<!doctype html><html lang="en"><div id="root"></div></html>'})
    if (!url.pathname.startsWith('/api/')) return route.fulfill({status: 204, body: ''})
    if (url.pathname === '/api/bootstrap') return route.fulfill({json: {ok: true, data: {mode, route: 'fixture', csrf: 'synthetic'}}})
    if (url.pathname === '/api/documents') return route.fulfill({json: {ok: true, data: [1, 2].map(i => ({
      document_id: 'original-' + i, filename: 'Synthetic.docx', kind: 'other', size: 100, version: 1,
    }))}})
    return fixture.handle(route)
  })
  async function mount(hash) {
    await page.goto('about:blank')
    await page.goto(origin + '/' + hash)
    await page.addStyleTag({content: bundle.css})
    await page.addScriptTag({content: bundle.script})
  }
  await mount('#applications/plan/' + id)
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(fixture.unexpected, [])
    assert.deepEqual(writes, [])
  })
  return {page, id, mount, setMode: next => {mode = next}}
}

for (const width of [390, 1440]) for (const language of ['en', 'zh-CN']) {
  test('A private check survives reload separately from a recorded follow-up in ' + language + ' at ' + width, async t => {
    const {page, id, mount, setMode} = await visit(t, width, language)
    const en = language === 'en'
    const app = page.locator('.plan-row').filter({hasText: 'MSc Materials Design'})
    const submitted = page.locator('.plan-row').filter({hasText: 'MSc Tidal Engineering'})
    const followUp = submitted.getByText(en ? /Next follow-up.*2027-01-15/ : /下次跟进.*2027-01-15/)
    const create = en ? 'Set a personal check date' : '设置个人核对日期'
    await followUp.waitFor()
    assert.equal(await button(submitted, create).count(), 0)
    await button(app, en ? 'Record application progress' : '记录申请进展').click()
    await app.getByText(en ? /Record a submission or receipt first/ : /先记录提交情况或学校回执/).waitFor()
    assert.ok(await app.locator('option[value=follow_up]').isDisabled())
    await button(app, en ? 'Cancel' : '取消').click()
    await button(app, create).click()
    const input = app.getByLabel(en ? 'Personal check date' : '个人核对日期', {exact: true})
    const save = button(app, en ? 'Save check date' : '保存核对日期')
    await input.fill('2026-12-19')
    assert.ok(await save.isDisabled())
    await input.fill('2026-12-21')
    await app.getByText(en ? /sends no alerts/ : /不会发送通知/).waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.evaluate(() => {
      const write = Storage.prototype.setItem
      Storage.prototype.setItem = function(key, value) {
        if (!key.startsWith('lumio.plan-check.')) return write.call(this, key, value)
        Storage.prototype.setItem = write
        throw new DOMException('Full', 'QuotaExceededError')
      }
    })
    await save.click()
    await app.getByRole('alert').filter({hasText: en ? /Could not update/ : /更新失败/}).waitFor()
    assert.equal(await input.inputValue(), '2026-12-21')
    await save.click()
    const saved = app.getByRole('status').filter({hasText: '2026-12-21'})
    await saved.waitFor()
    await mount('#home')
    const knowledge = page.getByRole('region', {name: en ? 'Knowledge library' : '资料库'})
    await knowledge.getByText(en ? /2 documents/ : /文档 2 份/).waitFor()
    const dates = page.getByRole('region', {name: en ? 'Application attention and dates' : '申请提醒和日期'})
    await dates.getByText(en ? /Personal follow-up.*January 15/ : /个人跟进.*1月15日/).waitFor()
    const check = dates.getByRole('listitem').filter({hasText: '2026-12-21'})
    await check.getByText(en ? /Upcoming/ : /即将到来/).waitFor()
    await check.getByRole('button', {name: /MSc Materials Design/}).click()
    await page.waitForURL('**/#applications/plan/' + id)
    await saved.waitFor()
    await followUp.waitFor()
    await button(app, en ? 'Change check date' : '更改核对日期').click()
    await input.fill('2026-12-20')
    await save.click()
    await app.getByText(en ? /Today.*2026-12-20/ : /今天.*2026-12-20/).waitFor()
    setMode('local')
    await mount('#applications/plan/' + id)
    await button(app, create).waitFor()
    assert.doesNotMatch(await app.innerText(), /2026-12-20/)
    setMode('fixture')
    await mount('#applications/plan/' + id)
    await button(app, en ? 'Remove check date' : '移除核对日期').click()
    await button(app, create).waitFor()
    await mount('#home')
    await dates.getByText(en ? /Personal follow-up/ : /个人跟进/).waitFor()
    assert.equal(await dates.getByText('2026-12-20').count(), 0)
  })
}
