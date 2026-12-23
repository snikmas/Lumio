const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const bundle = require('./isolated-workspace.cjs')
const F = require('./navigation-catalogue-fixture.cjs')

const origin = 'https://application-design.invalid'
const cases = ['prepare', 'waiting', 'result', 'uncertain', 'stale']
const applications = cases.map((state, index) => {
  const detail = structuredClone(F.firstApplication)
  detail.application.application_id = `2a5be909-18bc-4773-8c62-${String(index + 501).padStart(12, '0')}`
  detail.application.draft.target.programme = 'Synthetic ' + state
  detail.application.draft.application_kind = 'admission'
  detail.show_hit_portal = false
  const journey = F.journeyRecord(detail)
  if (state === 'waiting') Object.assign(journey, {stage:'waiting', applicant_reported:true})
  if (state === 'result') Object.assign(journey, {stage:'result', closed:true, result:{text:'Synthetic result', recorded_at:F.checkedAt}})
  if (state === 'uncertain') Object.assign(journey, {stage:'submit', submission:{state:'outcome_unknown',receipt:null,recorded_at:F.checkedAt}})
  if (state === 'stale') journey.version = 2
  detail.journey = journey
  return detail
})
const experience = number => ({id:'experience-'+number,role:'Synthetic experience '+number,organisation:'Synthetic organisation',dates:'2026',contribution:'Synthetic contribution',outcome:'',evidence:''})
const profile = {version:1,documents:[],fields:{education:'',background:'',degree_goal:null,subject_goal:'',destinations:[],intake_goal:'',study_preferences:'',budget:null,experiences:[experience(1),experience(2)]}}

async function fixture(t, width, lang) {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({viewport:{width,height:900},reducedMotion:'reduce'})
  page.setDefaultTimeout(6000)
  const data = F.workspaceFixture({applications})
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(({origin,lang}) => {if (location.origin === origin) localStorage.setItem('lumio-language', lang)}, {origin,lang})
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url())
    assert.equal(url.origin, origin)
    assert.equal(request.method(), 'GET', 'Layout interactions must not write applicant data')
    if (url.pathname === '/') return route.fulfill({contentType:'text/html',body:'<!doctype html><html><div id="root"></div></html>'})
    if (!url.pathname.startsWith('/api/')) return route.fulfill({status:204,body:''})
    if (url.pathname === '/api/profile') return route.fulfill({json:{ok:true,data:profile}})
    return data.handle(route)
  })
  async function mount(hash) {
    await page.goto('about:blank')
    await page.goto(origin + '/' + hash)
    await page.addStyleTag({content:bundle.css})
    await page.addScriptTag({content:bundle.script})
  }
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(data.unexpected, [])
  })
  return {page,mount}
}

for (const width of [390,1440]) for (const lang of ['en','zh-CN']) {
  test(`Plan recommendation and Records controls remain clear in ${lang} at ${width}`, async t => {
    const {page,mount} = await fixture(t,width,lang)
    const en = lang === 'en'
    const id = applications[0].application.application_id
    await mount('#applications/plan/' + id)
    const preparing = page.getByRole('article').filter({hasText:'Synthetic prepare'})
    const requirements = preparing.getByRole('button',{name:en?/^View application requirements and documents for/:/^查看申请要求与材料：/})
    await requirements.waitFor()
    assert.ok(await requirements.evaluate(button => button.classList.contains('primary-button')))
    assert.equal(await preparing.getByRole('button').first().getAttribute('aria-label'), await requirements.getAttribute('aria-label'))
    for (const state of cases.slice(1)) {
      const row = page.getByRole('article').filter({hasText:'Synthetic '+state})
      const action = row.getByRole('button',{name:en?/^View application requirements and documents for/:/^查看申请要求与材料：/})
      assert.ok(await action.evaluate(button => button.classList.contains('outline-button')), state+' must not recommend preparation')
    }
    if (width === 1440) {
      const date = await preparing.locator('.plan-date').boundingBox()
      const university = await preparing.getByRole('heading',{level:2}).boundingBox()
      assert.ok(Math.abs(date.y-university.y)<=2, 'Date aligns with the university, not blockers')
    }
    const dateActions = preparing.locator('[class*="planDateActions"]')
    await dateActions.getByRole('button',{name:en?'Confirm deadline':'确认截止时间',exact:true}).waitFor()
    await dateActions.getByRole('button',{name:en?'Set a personal check date':'设置个人核对日期',exact:true}).waitFor()
    assert.ok(await requirements.evaluate(button => button.scrollHeight <= button.clientHeight + 1), 'Long labels fit vertically')
    await requirements.click()
    await page.waitForURL('**/#applications/records/' + id + '/requirements')
    const region = page.getByLabel(en?'Application requirements and sources':'申请要求与来源',{exact:true})
    const documents = region.getByRole('button',{name:en?'Go to documents':'跳到关联文档',exact:true})
    const source = region.getByRole('link',{name:en?'Check official programme page':'核对官方项目页面',exact:true})
    await documents.waitFor()
    assert.equal(await source.getAttribute('target'),'_blank')
    assert.equal(await source.locator('svg.lucide-external-link').count(),1)
    const a = await documents.boundingBox(), b = await source.boundingBox()
    const gap = Math.abs(a.y-b.y)<2 ? b.x-(a.x+a.width) : b.y-(a.y+a.height)
    assert.ok(gap>=8, 'Different destinations have a visible gap')
    const overview = page.getByRole('region',{name:en?'Application saved':'已保存申请',exact:true})
    const badge = overview.locator('.status-badge').first()
    assert.ok(await badge.evaluate(badge => badge.getBoundingClientRect().width < badge.parentElement.getBoundingClientRect().width - 20))
    await documents.click()
    assert.equal(await page.locator(':focus').getAttribute('class'),'related-docs')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  })

  test(`Profile views preserve tab placement and agree with the counts in Documents in ${lang} at ${width}`, async t => {
    const {page,mount} = await fixture(t,width,lang)
    const en = lang === 'en'
    await mount('#documents')
    const tabs = page.getByRole('navigation',{name:en?'Profile sections':'个人资料分区',exact:true})
    const experienceTab = tabs.getByRole('button',{name:en?'Résumé':'简历',exact:true})
    const overviewTab = tabs.getByRole('button',{name:en?'Overview':'概览',exact:true})
    const documentsTab = tabs.getByRole('button',{name:en?'Documents':'文档',exact:true})
    await experienceTab.locator('span').getByText('2',{exact:true}).waitFor()
    assert.equal(await documentsTab.locator('span').count(),0)
    await experienceTab.click()
    await page.waitForURL('**/#profile/experience')
    const experience = page.getByRole('region',{name:en?'Experience':'个人经历',exact:true})
    await experience.waitFor()
    assert.equal(await experienceTab.getAttribute('aria-current'),'page')
    assert.equal(await experience.getByRole('article').count(),2)
    assert.equal(await documentsTab.count(),0)
    const before = await tabs.boundingBox()
    await overviewTab.click()
    await page.waitForURL('**/#profile')
    assert.equal(await overviewTab.getAttribute('aria-current'),'page')
    const after = await tabs.boundingBox()
    assert.ok(Math.abs(before.y-after.y)<=2, 'Profile tabs keep their position '+JSON.stringify({before,after}))
    assert.equal(await experience.getByRole('article').count(),2)
    const documents = page.getByRole('region',{name:en?'Documents':'文档',exact:true})
    assert.equal(await documents.getByRole('listitem').count(),0)
    await documents.getByRole('button',{name:en?'Add document':'添加文档',exact:true}).click()
    await page.waitForURL('**/#documents')
    assert.equal(await experienceTab.locator('span').innerText(),'2')
    assert.equal(await documentsTab.locator('span').count(),0)
  })
}
