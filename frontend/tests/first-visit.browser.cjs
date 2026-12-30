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
      await button(page,'Choose a country').click()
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
    await button(page,'Find a university').click()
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
      await button(page, 'Choose a country').press('Enter')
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
      await button(page, 'Find a university').press('Enter')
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
    await page.getByText('7 of 8 facts', {exact:true}).waitFor()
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

for (const language of ['en', 'zh-CN']) {
  for (const width of [390, 1700]) {
    test(`Fresh Home keeps one stable, actionable checklist across all milestones (${language}, ${width}px)`, options, async () => {
      const en = language === 'en'
      const titles = en
        ? ['Programmes', 'Build profile', 'Plan applications', 'Write statements', 'Funding', 'Submit and track']
        : ['选择项目', '完善资料', '规划申请', '撰写文书', '资助', '提交与跟进']
      await withReviewFixture(async (page, {requests, fixture}) => {
        const starter = page.locator('[data-welcome]')
        const route = page.getByRole('region', {name:en ? 'Your route' : '申请路线', exact:true})
        const checklist = page.getByRole('region', {name:en ? 'Current step checklist' : '当前步骤清单', exact:true})
        const milestones = route.locator('ol > li > button')
        const rows = checklist.locator('ul > li > button')
        await starter.waitFor()
        await rows.first().waitFor()
        assert.equal(await milestones.count(), 6)

        async function measureSkeleton() {
          await page.evaluate(async () => {
            await document.fonts.ready
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          })
          const coordinates = {}
          for (const [name, locator] of Object.entries({welcome:starter, route, checklist, firstRow:rows.first()})) {
            assert.equal(await locator.isVisible(), true, `${name} stays visible`)
            coordinates[name] = await locator.evaluate(node => {
              const rect = node.getBoundingClientRect()
              return {x:rect.left + window.scrollX, y:rect.top + window.scrollY, width:rect.width}
            })
          }
          assert.ok(await starter.evaluate(node => {
            const next = document.querySelector('section[aria-label="Your route"], section[aria-label="申请路线"]')
            return next && node.getBoundingClientRect().bottom <= next.getBoundingClientRect().top + 1
          }), 'The welcome choices stay above the route')
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
          assert.equal(await page.getByRole('dialog').count(), 0, 'Selecting a milestone never opens a modal')
          assert.ok(await rows.count() > 0, 'Every milestone has a task list')
          assert.equal(await checklist.locator('ul > li').count(), await rows.count(), 'Each task is a semantic list item with one button')
          assert.ok(await rows.evaluateAll(buttons => buttons.every(node => {
            const item = node.parentElement
            const row = item.getBoundingClientRect()
            const button = node.getBoundingClientRect()
            return !node.disabled && node.textContent.trim().length > 0
              && item.children.length === 1 && !node.querySelector('button, a, input, select, textarea')
              && Math.abs(button.left - row.left) <= 2 && button.width >= row.width - 2
              && button.height >= row.height - 2
          })), 'The entire task row is an enabled button, including its trailing edge')
          return coordinates
        }

        const initial = await measureSkeleton()
        const startChoices = en ? ['Choose a country', 'Find a university'] : ['选择国家', '查找大学']
        for (const choice of startChoices) {
          await button(starter, choice).click()
          const form = await measureSkeleton()
          assert.equal(form.route.y, initial.route.y, choice+' keeps the route in place')
          assert.equal(form.checklist.y, initial.checklist.y, choice+' keeps the checklist in place')
          await button(starter, en ? 'Back' : '返回').click()
        }
        for (let index = 0; index < titles.length; index++) {
          const milestone = milestones.nth(index)
          assert.ok((await milestone.innerText()).includes(titles[index]))
          for (const activation of ['click', 'keyboard']) {
            if (activation === 'click') await milestone.click()
            else await milestone.press('Enter')
            await checklist.getByRole('heading', {name:titles[index], exact:true}).waitFor()
            assert.equal(await milestone.getAttribute('aria-pressed'), 'true', 'Reselecting keeps this milestone selected')
            assert.equal(await route.locator('ol > li > button[aria-pressed="true"]').count(), 1)
            const current = await measureSkeleton()
            for (const name of Object.keys(initial)) {
              for (const dimension of ['x', 'y', 'width']) {
                assert.ok(Math.abs(current[name][dimension] - initial[name][dimension]) <= 1,
                  `${titles[index]} ${activation}: ${name}.${dimension} stays at ${initial[name][dimension]}, received ${current[name][dimension]}`)
              }
            }
          }
        }

        await milestones.nth(4).press('Enter')
        const funding = rows.first()
        assert.equal(await funding.innerText(), en ? 'Browse funding' : '浏览资助')
        const fundingRead = page.waitForRequest(request => {
          const url = new URL(request.url())
          return url.pathname === '/api/catalogue/explore' && url.searchParams.get('tab') === 'scholarships'
        })
        await funding.scrollIntoViewIfNeeded()
        const bounds = await funding.boundingBox()
        assert.ok(bounds)
        await funding.click({position:{x:bounds.width - 8, y:bounds.height / 2}})
        await fundingRead
        await page.getByRole('searchbox', {name:en ? 'Search scholarships' : '搜索奖学金', exact:true}).waitFor()
        assert.ok(await page.getByRole('dialog').count() <= 1, 'Funding opens without nested modals')
        assert.deepEqual(requests.filter(request => request.method !== 'GET'), [])
        assert.deepEqual(fixture.requests.filter(request => request.method !== 'GET'), [])
      }, {language, width, height:1000})
    })
  }
}

for (const language of ['en', 'zh-CN']) {
  test('Funding opens the budget editor without changing profile data in '+language, options, async () => {
    await withReviewFixture(async (page, {requests,fixture}) => {
      await page.getByRole('button', {name:language==='en'?/Not assessed here.*Funding/:/此处未评估.*资助/}).click()
      await button(page.locator('#roadmap-tasks'), language==='en'?'Set a budget':'填写预算').click()
      const budget=page.getByRole('checkbox',{name:language==='en'?'Record budget':'记录预算',exact:true})
      await page.waitForFunction(()=>document.activeElement?.matches('.profile-form input[type=checkbox]'))
      assert.ok(await budget.evaluate(node=>node===document.activeElement))
      assert.equal(await budget.isChecked(),false)
      assert.equal(await page.getByRole('dialog').count(),0)
      assert.deepEqual([...requests,...fixture.requests].filter(request=>request.method!=='GET'),[])
    }, {language,width:390})
  })
}

test('Home keeps pointer presses transparent and shows keyboard focus on the artwork',options,async()=>{
  await withReviewFixture(async page=>{
    const steps=page.locator('[aria-controls="roadmap-tasks"]')
    const target=steps.nth(2)
    await target.hover()
    const background=()=>target.evaluate(node=>getComputedStyle(node).backgroundColor)
    await page.mouse.down()
    assert.equal(await background(),'rgba(0, 0, 0, 0)')
    await page.mouse.up()
    assert.equal(await target.getAttribute('aria-pressed'),'true')
    assert.equal(await background(),'rgba(0, 0, 0, 0)')
    await target.press('Tab')
    const next=steps.nth(3)
    assert.ok(await next.evaluate(node=>node.matches(':focus-visible')))
    assert.ok(await next.locator('img').evaluate(img=>parseFloat(getComputedStyle(img.parentElement).outlineWidth)>=2))
  },{width:1440})
})
