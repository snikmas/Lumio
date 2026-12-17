const {test} = require('node:test')
const assert = require('node:assert/strict')
const {withReviewFixture, button, nav} = require('./review-preview.cjs')
const options = {skip: !(process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL), timeout: 45000}
const welcome = page => page.getByRole('heading', {name:'Where are you starting from?'})

for (const width of [390, 1440]) {
  test('First visit starts with only a country at '+width, options, async () => {
    await withReviewFixture(async (page, {requests}) => {
      await welcome(page).waitFor()
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth), true)
      await button(page,'I have a country in mind').click()
      await page.getByLabel('Study destination').selectOption('Canada')
      const result = page.waitForRequest(req => {
        const url = new URL(req.url())
        return url.pathname==='/api/catalogue/explore' && url.searchParams.get('country')==='Canada'
          && !url.searchParams.has('degree') && !url.searchParams.has('query')
      })
      await button(page,'Show universities').click()
      await result
      await page.getByText('Evergreen College',{exact:true}).first().waitFor()
      if(width<=960) await page.locator('.mobile-menu').click()
      await button(nav(page),'Home').click()
      await page.getByRole('region',{name:'Current step checklist'}).waitFor()
      assert.equal(await welcome(page).count(),0)
      assert.deepEqual(requests.filter(r=>r.method!=='GET'),[])
    }, {width})
  })
}

test('Known target opens Explore with an explicit search and no previous country filter',options,async()=>{
  await withReviewFixture(async page=>{
    await button(page,'I know my university').click()
    await page.getByLabel('University or programme',{exact:true}).fill('Tideline Institute')
    const result = page.waitForRequest(req=>{
      const url = new URL(req.url())
      return url.pathname==='/api/catalogue/explore' && url.searchParams.get('query')==='Tideline Institute'
        && !url.searchParams.has('country')
    })
    await button(page,'Find a match').click()
    await result
    await page.getByText('Tideline Institute',{exact:true}).first().waitFor()
  })
})

test('Asking for help drafts a question without sending or replacing a student edit',options,async()=>{
  await withReviewFixture(async (page,{requests})=>{
    await button(page,'Help me choose').click()
    const input=page.locator('#assistant-input')
    await input.waitFor()
    assert.match(await input.inputValue(),/one question at a time/)
    await input.fill('I have a question about my choices')
    await input.press('Escape')
    await button(page,'Help me choose').click()
    assert.equal(await input.inputValue(),'I have a question about my choices')
    assert.deepEqual(requests.filter(r=>r.method!=='GET'),[])
  })
})

test('Starter guides open the requested chapter and dismissal is optional',options,async()=>{
  await withReviewFixture(async page=>{
    for(const [chapter, heading] of [['Before you start','Build your application on confirmed facts'],['Choosing programmes','Read requirements without filling the gaps yourself']]){
      await button(page,chapter).click()
      await page.getByRole('heading',{name:heading,exact:true}).waitFor()
      await button(nav(page),'Home').click()
    }
    await button(page,'Skip').click()
    assert.equal(await welcome(page).count(),0)
    assert.equal(await page.evaluate(()=>localStorage.getItem('lumio-welcome-dismissed')),'yes')
  })
})

for (const width of [390, 720, 1440]) {
  test(`First visit keeps keyboard focus through a failed country lookup and retry at ${width}px`, options, async () => {
    let attempts = 0
    await withReviewFixture(async (page, {requests, reload}) => {
      await button(page, 'I have a country in mind').press('Enter')
      const panel = page.getByRole('region', {name:'Where would you like to study?'})
      const retry = button(panel, 'Try again')
      const secondFailure = page.waitForResponse(response =>
        new URL(response.url()).pathname === '/api/catalogue/universities' && response.status() === 503)
      await retry.press('Enter')
      await secondFailure
      await page.waitForFunction(() => document.activeElement?.textContent === 'Try again')
      assert.equal(attempts, 2)
      await retry.press('Enter')
      const picker = panel.getByRole('combobox', {name:'Study destination'})
      await page.waitForFunction(() => document.activeElement?.tagName === 'SELECT')
      assert.ok(await picker.evaluate(node => node === document.activeElement && !node.disabled))
      assert.equal(attempts, 3)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await button(panel, 'Back').press('Enter')
      assert.ok(await welcome(page).evaluate(node => node === document.activeElement))
      await button(page, 'I know my university').press('Enter')
      await page.getByLabel('University or programme', {exact:true}).fill('   ')
      assert.ok(await button(page, 'Find a match').isDisabled())
      await button(page, 'Back').press('Enter')
      await button(page, 'Skip').press('Enter')
      await reload()
      await page.getByRole('region', {name:'Your route', exact:true}).waitFor()
      assert.equal(await welcome(page).count(), 0)
      assert.deepEqual(requests.filter(r => r.method !== 'GET'), [])
    }, {width, height:width === 720 ? 460 : 920, intercept:async (route, url) => {
      if (url.pathname !== '/api/catalogue/universities' || ++attempts > 2) return false
      await route.fulfill({status:503, json:{ok:false, error:{code:'service_unavailable', message:'Synthetic outage'}}})
      return true
    }})
  })
}

test('A returning applicant with confirmed profile facts resumes Home without first-visit choices', options, async () => {
  const profile = {
    version:2, confirmed_at:'2026-09-01T02:00:00Z', documents:[],
    fields:{
      education:'Synthetic University', background:'Synthetic field projects', degree_goal:'master',
      subject_goal:'Engineering', intake_goal:'September 2027', destinations:['United Kingdom'],
      study_preferences:'Full-time', budget:null,
    },
  }
  await withReviewFixture(async (page, {requests}) => {
    await page.getByText('7 of 8 facts · 0 documents', {exact:true}).waitFor()
    await page.getByRole('heading', {name:'Find your first programme', exact:true}).waitFor()
    assert.equal(await welcome(page).count(), 0)
    assert.equal(await page.evaluate(()=>localStorage.getItem('lumio-welcome-dismissed')), null)
    assert.deepEqual(requests.filter(request=>request.method!=='GET'), [])
  }, {intercept:async (route,url)=>{
    if(url.pathname!=='/api/profile') return false
    await route.fulfill({json:{ok:true,data:profile}})
    return true
  }})
})

for(const width of [390,1366]) {
  test('Explore keeps a failed background read out of the catalogue and supports recovery at '+width, options, async()=>{
    let offline=true
    await withReviewFixture(async(page,{requests})=>{
      const status=button(page,'Records out of sync. Show recovery options')
      const search=page.getByRole('textbox',{name:'Search universities, programmes or cities'})
      await status.waitFor()
      await page.getByText('Evergreen College',{exact:true}).first().waitFor()
      assert.equal(await page.locator('main > .connection-notice[role=alert]').count(),0)
      assert.equal(await button(page,'Reload records').count(),0)
      const before=await search.boundingBox()
      await status.press('Enter')
      const reload=button(page,'Reload records')
      await reload.waitFor()
      assert.deepEqual(await search.boundingBox(),before)
      await page.keyboard.press('Escape')
      await reload.waitFor({state:'hidden'})
      await status.click()
      offline=false
      const recovered=page.waitForResponse(response=>response.url().endsWith('/api/chats')&&response.ok())
      await reload.click()
      await recovered
      await status.waitFor({state:'hidden'})
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
      assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
    },{width,hash:'explore/universities',intercept:async(route,url)=>{
      if(!offline||url.pathname!=='/api/chats')return false
      await route.abort('failed')
      return true
    }})
  })
}

test('a reopened comparison keeps keyboard focus on the selected programme after page navigation',options, async()=>{
  const school = 'Illustrative Institute'
  const saved = {comparison_id:'a'.repeat(64),saved_at:'2026-12-17T01:00:00Z',snapshot:{
    route:{id:'example',universityId:'example',university:school,title:'Science',country:'China',
      aliases:[],level:'bachelor',campus:'',intake:'2027',location:'',tuition:[],supportedTuition:false,
      hasDirectory:false,linked:[],url:'https://university.example.invalid/',deadline:'',checked:'',terms:[]},
    intake:'2027',award:null,estimate:null,note:null,programmeOffset:0,openQuestions:['Campus?'],
    nextCheck:'Verify the campus',estimateNeedsReview:false,
  }}
  await withReviewFixture(async page=>{
    const reopen=button(page,'Reopen comparison')
    await reopen.press('Enter')
    const note=page.getByLabel('Why keep this lead?',{exact:true})
    await note.waitFor()
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
    const heading=page.getByRole('heading',{name:school,exact:true})
    assert.ok(await heading.evaluate(node=>node===document.activeElement))
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    assert.ok(await note.evaluate(node=>node===document.activeElement))
    await page.keyboard.press('Tab')
    assert.ok(await button(page,'Save to workspace').evaluate(node=>node===document.activeElement))
  },{hash:'saved',intercept:async(route,url)=>{
    if(url.pathname!=='/api/funding-comparisons')return false
    assert.equal(route.request().method(),'GET')
    await route.fulfill({json:{ok:true,data:[saved]}})
    return true
  }})
})
