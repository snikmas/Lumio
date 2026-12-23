// Run only against the dedicated empty fixture workspace launched by CI.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {chromium} = require('playwright')
const {checkStudentDecision} = require('./student-decision.cjs')
const {checkApplicationQuestions} = require('./wren-questions.cjs')

test('Explore opens HIT preparation, saves once and restores the application plan', {timeout:180000}, async t => {
  const origin='http://127.0.0.1:3000'
  const browser=await chromium.launch({headless:true})
  try {
    const context=await browser.newContext({viewport:{width:1440,height:960},serviceWorkers:'block'})
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort())
    const page=await context.newPage()
    await page.addInitScript(()=>{if(!localStorage.getItem('lumio-language'))localStorage.setItem('lumio-language','en')})
    const errors=[]
    page.on('pageerror',error=>errors.push(error.name))
    const boot=page.waitForResponse(origin+'/api/bootstrap')
    await page.goto(origin+'/#explore/universities')
    assert.equal((await (await boot).json()).data.route,'fixture')
    const count=async()=>page.evaluate(async()=> (await (await fetch('/api/applications')).json()).data.length)
    assert.equal(await count(),0,'Requires an empty synthetic workspace')
    for (const [language, width] of [['en', 1440], ['zh-CN', 390]]) {
      await t.test(`Chat, award search and costs agree in ${language} at ${width}px`, async () => {
        const user = await browser.newContext({viewport:{width, height:900}, serviceWorkers:'block'})
        try {
          await user.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
          await user.addInitScript(lang => {
            localStorage.setItem('lumio-language', lang)
            localStorage.setItem('lumio-welcome', 'dismissed')
          }, language)
          const student = await user.newPage()
          student.on('pageerror', error => errors.push(error.message))
          await student.goto(origin)
          await checkStudentDecision(student, language)
          assert.equal(await count(), 0, 'Comparing options must not start an application')
        } finally {
          await user.close()
        }
      })
    }
    const sidebar=page.getByRole('navigation',{name:'Main navigation'})
    const exploreSections=page.getByRole('navigation',{name:'Explore sections'})
    const applicationSections=page.getByRole('navigation',{name:'Application sections'})
    await exploreSections.getByRole('button',{name:'Scholarships',exact:true}).click()
    const panel=page.getByRole('complementary',{name:'Filters',exact:true})
    await panel.waitFor()
    await panel.getByRole('button',{name:'Close filters'}).click()
    const filters=page.getByRole('button',{name:/^Filters/})
    assert.equal(await filters.getAttribute('aria-expanded'),'false')
    await filters.click()
    await panel.waitFor()
    await page.locator('summary').filter({hasText:'Advanced filters'}).click()
    const scoped=page.waitForResponse(response=>response.url().includes('award_method=included'))
    await page.getByRole('button',{name:'Included in admission',exact:true}).click()
    const matches=(await (await scoped).json()).data
    assert(matches.total>=3)
    await page.getByText(matches.total.toLocaleString('en')+' awards found',{exact:true}).waitFor()
    for(const school of ['Manchester','Nankai','Copernicus']) {
      await page.locator('article').filter({hasText:school}).first().waitFor()
    }
    assert.equal(await count(),0,'Filtering must not create an application')
    await sidebar.getByRole('button',{name:'My applications',exact:true}).click()
    const creation=page.locator('details[aria-label="Start an application"]')
    if(!await creation.evaluate(element=>element.open))await creation.locator(':scope > summary').click()
    const hitStart=creation.locator('summary').filter({hasText:'Prepare HIT · 2027 master’s'})
    await hitStart.click()
    await page.getByRole('button',{name:'Start HIT preparation',exact:true}).waitFor()
    await hitStart.click()
    await sidebar.getByRole('button',{name:'Explore',exact:true}).click()
    await exploreSections.getByRole('button',{name:'Universities',exact:true}).click()
    await page.getByRole('textbox',{name:'Search universities, programmes or cities'}).fill('Harbin Institute of Technology')
    await page.getByRole('button',{name:'Harbin Institute of Technology',exact:true}).click()
    await page.getByText('Prepare at HIT · Computer Science and Technology · master’s · 2027',{exact:true}).click()
    assert.equal(await count(),0,'A directory selection and preview cannot create an application')
    const dates=page.getByText(/Self-financed master's applications/).first()
    await dates.waitFor()
    assert.match(await dates.innerText(),/31 May 2027.*20 April 2027/)
    const start=page.getByRole('button',{name:'Start HIT preparation'})
    assert(await start.isDisabled())
    await page.getByLabel('Instruction language').selectOption('English')
    await page.getByRole('checkbox',{name:/This is the exact programme/}).check()
    await start.click()
    const portal=page.getByText('HIT portal preparation',{exact:true})
    await portal.waitFor()
    assert.equal(await count(),1)
    await page.reload()
    await portal.waitFor()
    await applicationSections.getByRole('button',{name:'Plan',exact:true}).click()
    await page.getByRole('heading',{name:'Application plan',exact:true}).waitFor()
    const current=page.locator('article.plan-row[data-selected="true"]')
    await current.getByRole('heading',{name:'Harbin Institute of Technology'}).waitFor()
    await current.getByRole('button',{name:'Record application progress'}).click()
    await current.getByRole('form',{name:'Record application progress'}).waitFor()
    assert.equal(await count(),1)
    const id = await page.evaluate(async () => (await (await fetch('/api/applications')).json()).data[0].application_id)
    for (const language of ['en', 'zh-CN']) {
      for (const width of [1440, 390]) {
        await t.test(`Wren opens the deadline and inquiry forms in ${language} at ${width}px`,
          () => checkApplicationQuestions(page, origin, id, language, width))
      }
    }
    assert.equal(await count(),1)
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
})
