const {test}=require('node:test')
const {readFile}=require('node:fs/promises')
const assert=require('node:assert/strict')
const {chromium}=require('playwright')
const bundle=require('./isolated-workspace.cjs')
const F=require('./navigation-catalogue-fixture.cjs')
const {routeChoices,startLead,leadTiming}=require('../lib/funding-routes.ts')
const {universityCards}=require('../lib/explore-university-filters.ts')
const {workspaceSnapshot,publicComparisonTiming}=require('../lib/funding-comparisons.ts')

const batches=['2026-12-31','2027-02-28','2027-05-20']
const options=['East College','West College'].map((name,i)=>{
  const url='https://example.invalid/'+i
  const programme={name:'Computer Science and Technology (English)',name_zh:'计算机科学与技术（英文授课）',intake:'2027/2028',
    levels:['bachelor'],source_key:'computing',url,source_url:url+'/source',checked_on:'2026-12-12',applicant_scope:null,opportunity_id:null,
    tuition_waiver:{annual_tuition_cny:26000,award:'Full tuition',award_zh:'全免学费',award_url:url+'/award',
      admission_close:'2027-05-20',award_close:'2027-05-20',admission_batches:batches,time_zone:'Asia/Shanghai',
      next_check:'Check availability',next_check_zh:'确认名额',
      terms:i?'No simultaneous scholarship applications.':'Deposit CNY 3,000 after pre-admission. Refund requires registration.',
      terms_zh:i?'禁止同时申请多项奖学金。':'预录取后押金为 3,000 元，报到后方可退还。'}}
  return {university:{...F.institution,name,university_id:F.otherUniversities[i].university_id,country:'China'},
    matching_programmes:[{...programme,name:'Economics',name_zh:'经济学',tuition_waiver:undefined},programme],
    matching_programme_count:2,programme_contributed_match:true}
})
const routes=routeChoices(universityCards(options,[]),[],['bachelor'],'2026-12-12')
const lead=startLead(routes.find(route=>route.review),'CNY')
lead.note='Local only'
for(const [key,line] of Object.entries(lead.estimate.lines))if(key!=='tuition')line.cost=key==='housing'?'33600':'0'
const snapshot=workspaceSnapshot(lead,{openQuestions:['Campus?'],nextCheck:'Confirm 2026-12-31'},true,true).data
const item={comparison_id:'a'.repeat(64),saved_at:'2026-12-12T10:00:00Z',snapshot}
const profile={version:1,documents:[],fields:{education:'',background:'',degree_goal:null,subject_goal:'',destinations:[],
  intake_goal:'',study_preferences:'',budget:{currency:'CNY',period:'year',amount:'30000'}}}

test('saved public timing uses the Beijing cutoff, keeps earlier funding and ignores personal dates',()=>{
  const saved=structuredClone(snapshot)
  saved.estimate.prerequisite='2026-12-22'
  const timing=when=>publicComparisonTiming(saved,when)
  assert.deepEqual(timing(new Date('2026-12-31T15:59:59Z')).next,{kind:'batch',date:'2026-12-31'})
  assert.deepEqual(timing(new Date('2026-12-31T16:00:00Z')).next,{kind:'batch',date:'2027-02-28'})
  saved.award.deadline='2027-01-30'
  assert.deepEqual(timing('2027-01-01').next,{kind:'funding',date:'2027-01-30'})
  assert.deepEqual(timing('2027-02-01').next,{kind:'batch',date:'2027-02-28'})
  const reopened=leadTiming(saved,'2027-02-01')
  assert.deepEqual(reopened.check,{kind:'admission',date:'2027-02-28'})
  assert.deepEqual(reopened.elapsed,[
    {kind:'prerequisite',date:'2026-12-22'},{kind:'funding',date:'2027-01-30'},
  ])
  assert.deepEqual(timing('2027-05-20').next,{kind:'admission',date:'2027-05-20'})
  assert.equal(timing('2027-05-21').next,undefined)
  assert.equal(saved.nextCheck,'Confirm 2026-12-31')
})

function pagedResponse(params){
  const university=params.get('tab')==='universities'
  const offset=Number(params.get('offset')),limit=Number(params.get('limit'))
  const total=params.has('query')?1:27-Number(params.has('award_level'))-Number(params.has('award_international'))
  const items=Array.from({length:total},(_,index)=>{
    const id=String(index).padStart(64,'0')
    if(university)return {...options[0],university:{...options[0].university,university_id:id,name:'College '+index}}
    return {id,title:'Award '+index,url:null,source_url:null,university_name:'East College',university_id:'east',
      country:'China',applicant_scope:null,not_expected_for_new_entrants_in:null,closes_on:null,
      opportunity_id:null,checked_on:null}
  })
  return {items:items.slice(offset,offset+limit),offset,limit,total,facets:{degrees:['bachelor'],subjects:[]}}
}

async function scenario({lang,width,awards,hash='',saved=false,delay=false,paged=false,profileData=profile,
  copies=saved?[item]:[],listings=options,expectedWrites=[],delayComparisons=false,retained=false,sources=[],failedBookmarks=false},run) {
  const browser=await chromium.launch({headless:true})
  let release
  const gate=new Promise(resolve=>{release=resolve})
  const errors=[],writes=[],fixture=F.workspaceFixture()
  try{
    const page=await browser.newPage({viewport:{width,height:820},timezoneId:'UTC',reducedMotion:'reduce'})
    await page.clock.setFixedTime(new Date('2027-01-01T00:00:00Z'))
    page.setDefaultTimeout(5000)
    page.on('pageerror',e=>errors.push(e.message))
    await page.addInitScript(value=>{
      if(location.origin==='https://example.invalid')localStorage.setItem('lumio-language',value)
    },lang)
    let unavailable=false,comparisonReads=0
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url()),p=url.pathname
      const ok=data=>route.fulfill({json:{ok:true,data}})
      if(request.method()!=='GET')writes.push(p)
      if(p==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><body><div id="root"></div></body></html>'})
      if(p==='/api/source-bookmarks')return ok(sources)
      if(p==='/api/source-bookmarks/counts')return ok({programme:0,scholarship:sources.length})
      if(p==='/api/saved'&&failedBookmarks)return route.fulfill({status:503,json:{ok:false,error:{code:'unavailable'}}})
      if(p==='/api/saved'&&retained){
        const snapshot=structuredClone(F.award)
        snapshot.catalogue.deadlines=[{event:'application',phase:'closing',date:'2027-01-02',label:'Scholarship deadline',
          source_text:'Closing Jan 2',time:null,timezone:null,applicable_scope:snapshot.catalogue.applicable_scope,
          evidence_state:'supported',evidence_ids:[snapshot.evidence[0].evidence_id]}]
        return ok([{opportunity_id:snapshot.opportunity_id,snapshot,current:null,note:'',revision:1,status:'unavailable',stale:true}])
      }
      if(p==='/api/funding-comparisons'){
        comparisonReads++
        if(delayComparisons)await gate
        if(unavailable)return route.fulfill({status:503,json:{ok:false,error:{code:'unavailable'}}})
        return ok(copies)
      }
      if(p==='/api/funding-comparisons/dates')return ok(copies.map(({comparison_id,snapshot})=>({
        comparison_id,university:snapshot.route.university,title:snapshot.route.title,intake:snapshot.intake,
        award:snapshot.award?.title??null,admission:snapshot.route.deadline,funding:snapshot.award?.deadline??null,
        batches:snapshot.route.review?.batches??null,time_zone:snapshot.route.review?.timeZone??null,
        admission_clock:snapshot.route.closing,funding_clock:snapshot.award?.closing,
        prerequisite:snapshot.estimate?.prerequisite||undefined,deposit:snapshot.estimate?.deposit||undefined,
      })))
      if(awards&&p==='/api/catalogue/explore'&&url.searchParams.get('tab')==='scholarships')
        return ok({items:awards,total:awards.length,offset:0,limit:100,facets:{degrees:['bachelor'],subjects:[]}})
      if(paged&&p==='/api/catalogue/explore')return ok(pagedResponse(url.searchParams))
      if(paged&&p==='/api/profile')return ok({...profile,fields:{...profile.fields,degree_goal:'bachelor'}})
      if(p==='/api/catalogue/explore'&&url.searchParams.get('tab')==='universities')return ok({
        items:listings,total:listings.length,offset:0,limit:100,facets:{degrees:['bachelor'],subjects:[]}})
      if(p==='/api/profile'&&saved){if(delay)await gate;return ok(profileData)}
      if(p==='/api/assessments')return ok({entries:[],total_count:0,next_offset:null})
      if(p.startsWith('/api/'))return fixture.handle(route)
      return route.fulfill({status:204,body:''})
    })
    async function mount(section){
      if(page.url()!=='about:blank')await page.goto('about:blank')
      await page.goto('https://example.invalid/'+section)
      await page.addStyleTag({content:bundle.css})
      await page.addScriptTag({content:bundle.script})
    }
    await mount(hash)
    const button=name=>page.getByRole('button',{name,exact:true})
    const input=name=>page.getByLabel(name,{exact:true})
    await run({page,button,input,mount,release,fail:value=>{unavailable=value},comparisonReads:()=>comparisonReads})
    assert.deepEqual(fixture.unexpected,[])
    assert.deepEqual(errors,[])
    assert.deepEqual(writes,expectedWrites)
  } finally {release();await browser.close()}
}

for(const [lang,width] of [['en',1440],['zh-CN',390]]){
  const en=lang==='en'
  test('Workspace search opens each saved comparison without indexing costs or notes in '+lang,async()=>{
    const copies=[item,{...item,comparison_id:'b'.repeat(64)}]
    await scenario({lang,width,hash:'#home',copies,delayComparisons:true},async({page,release,fail,comparisonReads,mount})=>{
      await page.locator('#workspace-navigation').waitFor({state:'attached'})
      assert.equal(comparisonReads(),0)
      const dialog=page.getByRole('dialog',{name:en?'Search workspace':'搜索工作台'})
      const search=dialog.getByRole('textbox')
      const results=dialog.getByRole('button',{name:en?/^Saved comparison ·/:/^已保存的比较 ·/})
      await page.keyboard.press('Control+k')
      await search.fill('East College')
      await dialog.getByRole('status').filter({hasText:en?'Reading saved comparisons…':'正在读取已保存的比较…'}).waitFor()
      fail(true)
      release()
      await dialog.getByRole('alert').waitFor()
      fail(false)
      await dialog.getByRole('button',{name:en?'Retry':'重试'}).click()
      await results.first().waitFor()
      assert.equal(comparisonReads(),2)
      assert.equal(await results.count(),2)
      assert.doesNotMatch(await dialog.innerText(),/Local only|33,?600|26,?000/)
      for(const width of [320,1440]){
        await page.setViewportSize({width,height:820})
        assert.ok(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1))
      }
      await page.setViewportSize({width,height:820})
      await search.fill(copies[1].comparison_id.slice(0,10))
      assert.equal(await results.count(),1)
      assert.match(await results.first().innerText(),/bbbbbbbbbb/)
      for(const term of ['Local only','33600','26000']){
        await search.fill(term)
        assert.equal(await results.count(),0)
      }
      for(const term of ['sCiEnCe','计算机科学','Full tuition','全免学费']){
        await search.fill(term)
        assert.equal(await results.count(),2)
      }
      assert.equal(comparisonReads(),2)
      for(const copy of copies.toReversed()){
        await results.filter({hasText:copy.comparison_id.slice(0,10)}).click()
        await dialog.waitFor({state:'hidden'})
        const target=page.locator('#saved-comparison-'+copy.comparison_id+':focus')
        await target.waitFor()
        assert.ok(await target.evaluate(node=>node.getBoundingClientRect().top<window.innerHeight))
        assert.match(await target.innerText(),en?/First year without funding · CNY 59,600/:/无资助首年费用 · CNY 59,600/)
        assert.match(await target.innerText(),en?/First year if awarded · CNY 33,600/:/获奖后首年费用 · CNY 33,600/)
        await page.keyboard.press('Control+k')
        await search.fill('East College')
      }
      await page.keyboard.press('Escape')
      await mount('#saved')
      await page.locator('#saved-comparison-'+item.comparison_id).waitFor()
      await page.keyboard.press('Control+k')
      await search.fill('East College')
      await results.nth(1).waitFor()
      await search.press('Enter')
      await page.locator('#saved-comparison-'+item.comparison_id+':focus').waitFor()
    })
  })
  test('Explore announces settled pages and removes profile filters in '+lang,async()=>{
    await scenario({lang,width:en?320:390,hash:'#explore/scholarships',paged:true},async({page,button,input,mount})=>{
      const panel=page.locator('#explore-tab-panel')
      const status=range=>panel.getByRole('status').filter({hasText:range})
      const filters=panel.getByRole('group',{name:en?'Filters in force':'当前筛选'})
      const removeDegree=button(en?'Remove filter: Profile · Bachelor’s':'移除筛选: 个人资料 · 本科')
      const removeInternational=button(en?'Remove filter: International applicants':'移除筛选: 国际申请人')
      const clear=filters.getByRole('button',{name:en?'Clear all':'全部清除'})
      await button(en?'Filters (2)':'筛选 (2)').waitFor()
      await status(en?'Showing 1–24 of 25 awards':'第 1–24 条，共 25 项奖学金').waitFor()
      assert.equal(await panel.getAttribute('aria-labelledby'),'explore-scholarships-heading')
      assert.ok(await panel.getByRole('heading',{name:en?'Scholarships':'奖学金',exact:true}).count())
      const detailNames=await panel.locator('[id^="open-award-"]').evaluateAll(buttons=>buttons.map(node=>node.ariaLabel))
      assert.equal(new Set(detailNames).size,24)
      assert.equal(detailNames[0],en?'Details for Award 0':'Award 0详情')
      assert.ok(await clear.isEnabled())
      await button(en?'Next page':'下一页').click()
      await status(/25–25/).waitFor()
      await button(en?'Open tracker':'打开跟踪').click()
      await page.getByText(en?'No saved funding leads yet.':'尚无已收藏的资助线索。').waitFor()
      await page.goBack()
      await page.waitForLoadState('networkidle')
      await status(/25–25/).waitFor()
      await button(en?'Previous page':'上一页').click()
      await status(/1–24/).waitFor()
      await removeDegree.click()
      await status(en?'Showing 1–24 of 26 awards':'第 1–24 条，共 26 项奖学金').waitFor()
      assert.equal(await removeDegree.count(),0)
      await removeInternational.click()
      await status(en?'Showing 1–24 of 27 awards':'第 1–24 条，共 27 项奖学金').waitFor()
      await mount('#explore/scholarships')
      await status(en?'Showing 1–24 of 25 awards':'第 1–24 条，共 25 项奖学金').waitFor()
      await clear.click()
      await status(en?'Showing 1–24 of 27 awards':'第 1–24 条，共 27 项奖学金').waitFor()
      assert.equal(await removeInternational.count()+await removeDegree.count(),0)
      for(const tab of ['scholarships','universities']){
        if(tab==='universities'){
          await mount('#explore/universities')
          await status(en?'Showing 1–24 of 27 universities':'第 1–24 条，共 27 所大学').waitFor()
        }
        await button(en?'Next page':'下一页').click()
        await status(/25–27/).waitFor()
        assert.equal(await page.evaluate(()=>document.activeElement.id),'explore-'+tab+'-results')
        assert.equal(await status(/25–27/).count(),1)
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
        if(tab==='scholarships'){
          await input(en?'Search scholarships':'搜索奖学金').fill('single')
          await status(en?'Showing 1–1 of 1 award':'第 1–1 条，共 1 项奖学金').waitFor()
          assert.equal(await page.locator('#explore-scholarships-results').innerText(),en?'1 award found':'找到 1 项奖学金')
          assert.equal(await button(en?'Filters (1)':'筛选 (1)').count(),0,'A typed query is separate from the filter count')
          await button(en?'Filters':'筛选').click()
          await button(en?'Show 1 result':'显示 1 个结果').waitFor()
        }
      }
    })
  })

  test('an international admissions offer can be replaced by another destination in '+lang,async()=>{
    const alternate=structuredClone(options[0])
    alternate.university={...alternate.university,country:'Netherlands',name:'Coastal University',university_id:F.institution.university_id}
    delete alternate.matching_programmes[1].tuition_waiver
    await scenario({lang,width,listings:[...options,alternate]},async({page,button,input})=>{
      await button(en?'Find scholarships':'查找奖学金').click()
      await input(en?'Degree for funding comparison':'资助比较的学位').selectOption('bachelor')
      await input(en?'Subject or programme name':'专业或项目名称').fill('Computer Science')
      const notice=page.getByText(en?/Check citizenship requirements/:/请先核实国籍要求/)
      await notice.waitFor()
      await page.getByRole('combobox',{name:en?'Study destination':'留学目的地',exact:true}).selectOption('Netherlands')
      await notice.waitFor({state:'hidden'})
      await button(en?'Compare research leads':'对比待核实线索').click()
      const cards=page.locator('section[data-active]')
      await cards.getByText('Coastal University',{exact:true}).waitFor()
      assert.equal(await cards.count(),1)
      assert.doesNotMatch(await cards.innerText(),/East College|West College|Full tuition|全免学费/)
    })
  })

  test('scholarship starter opens one degree picker and distinguishes CS in '+lang,async()=>{
    await scenario({lang,width},async({page,button,input})=>{
      await button(en?'Find scholarships':'查找奖学金').click()
      const degree=input(en?'Degree for funding comparison':'资助比较的学位')
      await degree.selectOption('bachelor')
      assert.equal(await input(en?'Degree to compare':'对比学位').count(),0)
      const subject=input(en?'Subject or programme name':'专业或项目名称')
      const compare=button(en?'Compare matching routes':'对比匹配方案')
      for(const term of ['CS','computer science','计算机']){
        await subject.fill(term)
        if(term==='CS'){
          assert.equal(await compare.count(),0)
          await button(en?'Computer Science':'计算机科学').click()
        }
        await compare.click()
        const cards=page.locator('section[data-active]')
        await cards.nth(1).waitFor()
        assert.equal(await cards.count(),2)
        for(const card of await cards.all()){
          assert.match(await card.innerText(),en?/Computer Science/:/计算机科学/)
          assert.match(await card.innerText(),en?/Add missing costs.*Housing/:/请补充费用.*住宿/)
          assert.doesNotMatch(await card.innerText(),/Economics|Within budget|目前预算内/)
        }
        await cards.locator('strong').filter({hasText:en?/Deposit CNY 3,000/:/预录取后押金/}).waitFor()
        await cards.locator('strong').filter({hasText:en?/No simultaneous/:/禁止同时申请/}).waitFor()
        assert.equal(await cards.getByText(en?/Confirm when the deposit is due/:/请核实押金支付日期/).count(),1)
        if(term!=='计算机'){
          await button(en?'Remove':'移除').first().click()
          await button(en?'Remove':'移除').first().click()
        }
      }
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    })
  })

  test('Home, Saved, Tracker, Matches and preparation show the same comparison in '+lang,async()=>{
    await scenario({lang,width,saved:true},async({page,button,input,fail,mount})=>{
      const date=page.getByText(en?/Next batch.*2027-02-28/:/下一批次.*2027-02-28/)
      await date.first().waitFor()
      assert.doesNotMatch(await page.locator('main').innerText(),/Local only|2026-12-31/)
      await button(en?'Check sources in Saved':'在收藏中核实来源').click()
      await date.first().waitFor()
      assert.doesNotMatch(await page.locator('main').innerText(),/2026-12-31/)
      await page.getByText(en?'Original check and open questions':'保存时的核实计划和待核实问题').click()
      await page.getByText('Confirm 2026-12-31',{exact:true}).waitFor()
      await button(en?'Preview preparation':'预览申请准备').click()
      const form=page.locator('form.preparation-form')
      assert.equal(await form.locator('input[type=url]').inputValue(),snapshot.route.url)
      assert.equal(await form.locator('input[maxlength="100"]').inputValue(),snapshot.intake)
      assert.equal(await form.locator('input[type=checkbox]').isChecked(),false)
      await button(en?'Back to comparison':'返回比较').click()
      await mount('#explore/scholarships')
      const search=input(en?'Search scholarships':'搜索奖学金')
      await search.fill('Harbour')
      await page.locator('summary').filter({hasText:en?'Find an affordable route':'寻找负担得起的方案'}).click()
      await button(en?'Open tracker':'打开跟踪').focus()
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
        window.scrollTo({top:70,behavior:'instant'})
        resolve()
      }))))
      const scroll=await page.evaluate(()=>window.scrollY)
      assert.ok(scroll>0)
      fail(true)
      await page.keyboard.press('Enter')
      await page.getByRole('alert').filter({hasText:en?/Could not read workspace comparisons/:/无法读取工作区比较/}).waitFor()
      assert.doesNotMatch(await page.locator('main').innerText(),/No saved funding leads yet|尚无已收藏的资助线索/)
      fail(false)
      await button(en?'Retry':'重试').click()
      await date.first().waitFor()
      await page.getByText(en?/Check the sources manually/:/请手动核对来源/).waitFor()
      assert.doesNotMatch(await page.locator('main').innerText(),/Local only|No saved funding leads yet|尚无已收藏的资助线索/)
      await page.goBack()
      await search.waitFor()
      assert.equal(await search.inputValue(),'Harbour')
      assert.equal(new URL(page.url()).hash,'#explore/scholarships')
      await page.waitForFunction(y=>Math.abs(window.scrollY-y)<3,scroll)
      await button(en?'Matches':'匹配').click()
      await date.first().waitFor()
      await page.getByText(en?/funding comparison alone cannot be assessed/:/仅保存资助比较无法进行评估/).waitFor()
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      await button(en?'Reopen comparison':'重新打开比较').click()
      await input(en?'Why keep this lead?':'收藏理由').waitFor()
      assert.equal(await input(en?'Why keep this lead?':'收藏理由').inputValue(),'Local only')
    })
  })

  for(const edit of ['untouched','edited','blank'])test('late profile respects '+edit+' budget in '+lang,async()=>{
    await scenario({lang,width,saved:true,delay:true,hash:'#saved'},async({page,button,input,release})=>{
      await button(en?'Reopen comparison':'重新打开比较').click()
      const amount=input(en?'Maximum out of pocket':'自付上限')
      const currency=input(en?'Budget currency':'预算币种')
      const period=page.getByRole('combobox',{name:en?'Budget period':'预算周期'})
      await amount.waitFor()
      assert.equal(await amount.inputValue(),'')
      if(edit!=='untouched'){
        await amount.fill('4800')
        await currency.fill('GBP')
        await period.selectOption('month')
        if(edit==='blank')await amount.fill('')
      }
      const profileLoaded=page.waitForResponse(r=>r.url().endsWith('/api/profile'))
      release()
      await profileLoaded
      await page.waitForLoadState('networkidle')
      if(edit==='untouched'){
        await page.waitForFunction(node=>node.value==='30000',await amount.elementHandle())
        assert.equal(await amount.inputValue(),'30000')
        const totals=page.locator('section[data-active] dl dd')
        assert.deepEqual(await totals.allTextContents(),['CNY 59,600','CNY 33,600'])
        await page.getByText(/CNY 29,600/).waitFor()
        await page.getByText(/CNY 3,600/).waitFor()
      }else{
        assert.equal(await amount.inputValue(),edit==='blank'?'':'4800')
        assert.equal(await period.inputValue(),'month')
        assert.equal(await currency.inputValue(),'GBP')
      }
    })
  })
}

for(const [lang,width] of [['en',1440],['zh-CN',320]]){
  const en=lang==='en'
  const reopen=en?'Reopen comparison':'重新打开比较'
  const profileData={...profile,fields:{...profile.fields,budget:{...profile.fields.budget,currency:'USD'}}}
  for(const edited of [true,false])test('late profile sets only untouched blank cost currency, edited='+edited+' in '+lang,async()=>{
    const copy=structuredClone(item)
    copy.snapshot.estimate=null
    copy.snapshot.route.tuition=[]
    await scenario({lang,width,saved:true,delay:true,hash:'#saved',profileData,copies:[copy]},async({page,button,input,release})=>{
      await button(reopen).click()
      const cost=input(en?'Cost currency':'费用币种')
      const budget=input(en?'Budget currency':'预算币种')
      await cost.waitFor()
      assert.equal(await cost.inputValue(),'CNY')
      if(edited)await cost.fill('EUR')
      release()
      await page.waitForFunction(node=>node.value==='USD',await budget.elementHandle())
      assert.equal(await cost.inputValue(),edited?'EUR':'USD')
    })
  })

  test('download waits for all copies, labels unavailable sources and includes waiver conditions in '+lang,async()=>{
    const another=structuredClone(item)
    another.comparison_id='b'.repeat(64)
    another.snapshot.award=null
    another.snapshot.route.review.terms='Self-funded students deposit full tuition.'
    another.snapshot.route.review.termsZh='自费生押金为全额学费。'
    await scenario({lang,width,hash:'#saved',copies:[item,another],delayComparisons:true,retained:true},
      async({page,button,release})=>{
        const exportButton=button(en?'Export list':'导出列表')
        await exportButton.waitFor()
        assert.ok(await exportButton.isDisabled())
        const warning=en?/Saved copy only/:/仅显示收藏时的记录/
        const saved=page.getByRole('region',{name:en?'Saved list':'收藏列表',exact:true})
        assert.match(await saved.innerText(),warning)
        assert.doesNotMatch(await saved.innerText(),/Due in 1 day|1 天后截止/)
        await saved.getByRole('button',{name:en?/^Add .* to comparison$/:/^加入对比/}).click()
        assert.match(await saved.getByRole('table').innerText(),warning)
        release()
        const download=async trigger=>{
          const [file]=await Promise.all([page.waitForEvent('download'),trigger.click()])
          return readFile(await file.path(),'utf8')
        }
        const csv=await download(exportButton)
        assert.match(csv,warning)
        assert.equal(csv.split(en?'workspace comparison':'工作区比较').length,3)
        await button(en?'Family preview':'家庭对比预览').click()
        const dialog=page.getByRole('dialog')
        const choices=dialog.getByRole('checkbox')
        await choices.nth(0).check()
        await choices.nth(1).check()
        await button(en?'Preview two versions':'预览两个版本').click()
        const text=await download(button(en?'Download this comparison':'下载此对比'))
        assert.match(text,en?/Competitive, with annual review/:/需竞争评选和年度审核/)
        assert.match(text,en?/Confirm citizenship requirements/:/向学校核实国籍要求/)
        assert.doesNotMatch(text,/T10:00:00Z/)
        assert.match(text,en?/Self-funded students deposit full tuition/:/自费生押金为全额学费/)
        assert.doesNotMatch(text,/Local only|33,600/)
      })
  })

  test('failed bookmark reads never claim an empty shortlist in '+lang,async()=>{
    await scenario({lang,width,hash:'#saved',failedBookmarks:true},async({page})=>{
      await page.getByRole('alert').first().waitFor()
      await page.waitForLoadState('networkidle')
      assert.doesNotMatch(await page.locator('main').innerText(),/Save your first option|收藏第一个选项/)
    })
  })
}

for(const [lang,width] of [['en',1440],['zh-CN',390]])test('Home and Saved agree on expired and upcoming source times in '+lang,async()=>{
  const copy=structuredClone(item)
  const {route,award}=copy.snapshot
  delete route.review
  route.deadline=award.deadline='2027-01-01'
  route.closing={time:'07:59',timezone:'Asia/Shanghai'}
  award.closing={time:'08:30',timezone:'Asia/Shanghai'}
  const en=lang==='en'
  await scenario({lang,width,saved:true,copies:[copy]},async({page,button})=>{
    const expired=en?/07:59 Asia\/Shanghai · Date passed/:/07:59 Asia\/Shanghai · 日期已过/
    const future=en?/Next.*Funding closes.*08:30 Asia\/Shanghai/:/下一个已公布的截止日期.*资助申请截止.*08:30 Asia\/Shanghai/
    for(const target of ['home','saved']){
      if(target==='saved')await button(en?'Check sources in Saved':'在收藏中核实来源').click()
      await page.getByText(expired).waitFor()
      await page.getByText(future).waitFor()
    }
  })
})

for (const lang of ['en','zh-CN'])test('a separate award cannot inherit the reviewed waiver time zone in '+lang,t=>{
  const {comparisonDates,savedCsv}=require('../lib/saved-export.ts')
  global.document={documentElement:{lang}}
  t.after(()=>{delete global.document})
  const saved=structuredClone(snapshot)
  saved.award.deadline='2027-01-15'
  const before=new Date('2027-01-15T16:30:00Z')
  const when=new Date('2027-01-16T11:59:59Z')
  assert.equal(publicComparisonTiming(saved,before).fundingPassed,true)
  for(const alternate of [{linked:false},{url:'https://example.invalid/other-award'}]){
    const copy={...saved,award:{...saved.award,...alternate}}
    const timing=publicComparisonTiming(copy,when)
    assert.equal(timing.fundingDate.timezone,null)
    assert.equal(timing.next.kind,'funding')
    const zone=lang==='en'?'Check closing time and time zone':'请核实截止时刻和时区'
    assert.equal(comparisonDates(copy,when).zone,zone)
    assert.ok(savedCsv([],[],[{...item,snapshot:copy}],[],when).includes(zone))
    assert.equal(publicComparisonTiming(copy,new Date('2027-01-16T12:00Z')).fundingPassed,true)
  }
  const home={route:saved.route,award:{deadline:saved.award.deadline,reviewed:true}}
  assert.equal(publicComparisonTiming(home,before).fundingPassed,true)
  home.award.reviewed=false
  assert.equal(publicComparisonTiming(home,before).fundingPassed,false)
  const local=new Date(2027,0,16,0,1)
  const timing=leadTiming({...saved,estimate:{...saved.estimate,deposit:'2027-01-15'}},local)
  assert.ok(timing.elapsed.some(event=>event.kind==='deposit'))
})

for (const [lang,width] of [['en',1440],['zh-CN',320]]) {
  const en=lang==='en'
  const personal=structuredClone(item)
  const plan=personal.snapshot.estimate
  Object.assign(plan,{prerequisite:'2027-01-10',deposit:'2027-01-12',decision:'2027-03-10',payment:'2027-04-10',upfront:'3000'})
  personal.snapshot.award.deadline='2027-02-01'
  personal.snapshot.route.review.terms='Refund requires registration.'
  personal.snapshot.route.review.termsZh='报到后方可退还。'
  const first=en?/Next personal task.*Test or nomination due.*2027-01-10/:/下一项个人任务.*考试或提名截止日.*2027-01-10/
  const published=en?/Next published deadline.*Funding closes.*2027-02-01/:/下一个已公布的截止日期.*资助申请截止.*2027-02-01/
  test('personal tasks take priority across Home, Saved and Reopen in '+lang,async()=>{
    const other=structuredClone(item)
    other.comparison_id='b'.repeat(64)
    other.snapshot.award.deadline='2027-01-15'
    await scenario({lang,width,saved:true,copies:[other,personal]},async({page,button})=>{
      await page.getByText(first).waitFor()
      await page.getByText(published).waitFor()
      assert.doesNotMatch(await page.locator('main').innerText(),/Local only|CNY 3,000/)
      await button(en?'Check sources in Saved':'在收藏中核实来源').click()
      await page.getByText(first).waitFor()
      await page.getByText(published).waitFor()
      await button(en?'Reopen comparison':'重新打开比较').nth(1).click()
      await page.getByText(en?/First due.*Test or nomination.*2027-01-10/:/最早到期.*考试或提名.*2027-01-10/).waitFor()
      await page.getByText(en?/Upfront.*CNY 3,000/:/预付.*CNY 3,000/).waitFor()
    })
  })

  test('one version can share dates separately from estimates and private notes in '+lang,async()=>{
    await scenario({lang,width,hash:'#saved',copies:[personal]},async({page,button})=>{
      const dialog=page.getByRole('dialog')
      const download=async trigger=>{
        const [file]=await Promise.all([page.waitForEvent('download'),trigger.click()])
        return readFile(await file.path(),'utf8')
      }
      const privateFields=[plan.prerequisite,plan.deposit,plan.decision,plan.payment,'CNY 3,000']
      const csv=await download(button(en?'Export list':'导出列表'))
      for(const field of [...privateFields,'Local only','33,600'])assert.ok(!csv.includes(field),field)
      await button(en?'Family preview':'家庭对比预览').click()
      const version=dialog.getByRole('checkbox',{name:/East College/})
      await version.check()
      assert.match(await dialog.innerText(),en?/2027\/2028.*\n.*Includes estimates/:/2027\/2028.*\n.*含估算费用/)
      const timing=dialog.getByRole('checkbox',{name:en?/personal dates/:/个人计划日期/})
      const costs=dialog.getByRole('checkbox',{name:en?/Include my first-year/:/加入我的首年/})
      for(const [withTiming,withCosts] of [[false,false],[true,false],[false,true],[true,true]]){
        assert.equal(await timing.isChecked(),false)
        assert.equal(await costs.isChecked(),false)
        if(withTiming)await timing.check()
        if(withCosts)await costs.check()
        await button(en?'Preview one version':'预览一个版本').click()
        const file=await download(button(en?'Download this comparison':'下载此对比'))
        assert.equal(file,await dialog.locator('article').innerText())
        assert.ok(file.includes('2027-02-01'))
        assert.doesNotMatch(file,/Local only/)
        for(const field of privateFields)assert.equal(file.split(field).length-1,Number(withTiming),field)
        assert.equal(file.includes('33,600'),withCosts)
        assert.ok(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1))
        await button(en?'Edit selection':'更改选择').click()
        await version.uncheck()
        await version.check()
      }
    })
  })

  test('explicit programme and award bookmarks remain active without automatic watches in '+lang,async()=>{
    const card={university:F.institution,programme_contributed_match:false,matching_programmes:[],matching_programme_count:0}
    const entries=[F.degree,F.award]
    const [route]=routeChoices(universityCards([card],entries),entries,['master'],'2027-01-01')
    const lead=startLead(route,'GBP')
    const linked=workspaceSnapshot(lead,{openQuestions:['Eligibility?'],nextCheck:'Check admission'},false,false).data
    assert.equal(linked.award.id,F.award.opportunity_id)
    const copies=['a','b'].map(id=>({...item,snapshot:linked,comparison_id:id.repeat(64)}))
    const expectedWrites=entries.map(entry=>'/api/saved/'+entry.opportunity_id)
    await scenario({lang,width,hash:'#saved',copies,expectedWrites},async({page,button,mount})=>{
      for(const [action,active] of [[en?'Bookmark programme':'收藏项目',en?'Programme bookmarked':'已收藏项目'],
        [en?'Bookmark award':'收藏奖学金',en?'Award bookmarked':'已收藏奖学金']]){
        await button(action).first().click()
        await button(active).nth(1).waitFor()
        assert.equal(await button(action).count(),0)
        assert.equal(await button(active).first().isDisabled(),true)
        await mount('#saved')
        await button(active).nth(1).waitFor()
      }
      assert.equal(await page.getByText(en?/Personal reminder ·/:/个人提醒 ·/).count(),0)
    })
  })

  test('batch reminder is private, persists on Home and can be removed in '+lang,async()=>{
    await scenario({lang,width,hash:'#saved',copies:[item]},async({page,button,input,mount})=>{
      const active=page.getByText(en?/Personal reminder · Today · 2027-01-01/:/个人提醒 · 今天 · 2027-01-01/)
      await page.getByText(en?'Remind me to verify the batch':'提醒我核实申请批次').click()
      const date=input(en?'Personal reminder date':'个人提醒日期')
      await date.fill('2026-12-30')
      const save=button(en?'Set reminder':'设置提醒')
      assert.ok(await save.isDisabled())
      await date.fill('2027-01-01')
      await page.evaluate(()=>{
        const put=Storage.prototype.setItem
        Storage.prototype.setItem=function(key,value){
          if(!key.startsWith('lumio.batch-check.'))return put.call(this,key,value)
          Storage.prototype.setItem=put
          throw new DOMException('No space','QuotaExceededError')
        }
      })
      await save.click()
      await page.getByRole('alert').filter({hasText:en?/Could not update the reminder/:/提醒更新失败/}).waitFor()
      assert.equal(await date.inputValue(),'2027-01-01')
      assert.equal(await active.count(),0)
      await save.click()
      await active.waitFor()
      await mount('')
      await active.waitFor()
      assert.equal(await page.getByRole('heading',{name:en?'Deadlines and follow-ups':'截止日期与跟进'}).count(),0)
      assert.equal(await page.getByText(en?'No application deadlines or follow-ups recorded.':'暂无申请截止日期或跟进记录。',{exact:true}).count(),0)
      await page.getByText(en?/Next published deadline.*2027-02-28/:/下一个已公布的截止日期.*2027-02-28/).waitFor()
      await button(en?'Review reminders in Saved':'在收藏中查看提醒').click()
      await active.waitFor()
      await button(en?'Remove reminder':'移除提醒').click()
      await active.waitFor({state:'detached'})
      await mount('')
      await button(en?'Check sources in Saved':'在收藏中核实来源').waitFor()
      assert.equal(await active.count(),0)
    })
  })
}

for (const [lang,width] of [['en',320],['zh-CN',1440]]) {
  const en=lang==='en'
  test('listed fees require confirmation and split annual costs from cash upfront in '+lang,async()=>{
    const listings=structuredClone(options)
    const annual=listings[0].matching_programmes[1].tuition_waiver
    annual.annual_tuition_cny=25000
    annual.fees={annual_insurance_cny:[800,1800],annual_triple_room_cny:5400,
      application_cny:600,self_funded_application_cny:600,refundable_deposit_cny:3000}
    listings[1].matching_programmes[1].tuition_waiver.fees={
      annual_insurance_cny:[1000],monthly_room_cny:[800,1000],application_cny:600,self_funded_application_cny:500}
    await scenario({lang,width,listings},async({page,button,input})=>{
      await button(en?'Find scholarships':'查找奖学金').click()
      await input(en?'Degree for funding comparison':'资助比较的学位').selectOption('bachelor')
      await input(en?'Subject or programme name':'专业或项目名称').fill('computer science')
      await input(en?'Maximum out of pocket':'自付上限').fill('30000')
      await button(en?'Compare matching routes':'对比匹配方案').click()
      const first=page.locator('section[data-active=true]')
      await first.getByText(en?'Year 1 example · listed fees only':'首年费用示例 · 仅含已公布的项目').waitFor()
      assert.match(await first.innerText(),/CNY 31,800–32,800/)
      assert.match(await first.innerText(),/CNY 6,800–7,800/)
      assert.match(await first.innerText(),en?/CNY 1,800–2,800 over budget/:/超出预算 CNY 1,800–2,800/)
      assert.match(await first.innerText(),en?/CNY 22,200–23,200 left/:/剩余 CNY 22,200–23,200/)
      assert.doesNotMatch(await first.innerText(),/Within budget|Only if I win|目前预算内|仅获奖后可负担/)
      await first.getByRole('button',{name:en?'Save to workspace':'保存到工作区'}).click()
      assert.match(await first.innerText(),en?/Only amounts in the cost editor/:/个人估算只保存费用编辑区中的金额/)
      await first.getByRole('button',{name:en?'Cancel':'取消'}).click()
      const shortcuts=page.getByText(en?'Use listed fees':'采用已公布的费用',{exact:true})
      const room=page.getByRole('combobox',{name:en?'Accommodation':'住宿选择'})
      const housing=input(en?'Housing':'住宿')
      const choose=(english,chinese)=>button(en?'Use · '+english:'采用 · '+chinese)
      await shortcuts.click()
      assert.equal(await housing.inputValue(),'')
      await room.selectOption('triple')
      assert.equal(await housing.inputValue(),'')
      await choose('Housing · CNY 5,400','住宿费 · CNY 5,400').click()
      await choose('Annual insurance · CNY 800','年度保险费 · CNY 800').click()
      await choose('Application fee · CNY 600','申请费 · CNY 600').click()
      await choose('Deposit as upfront cash · CNY 3,000','押金计入预付款 · CNY 3,000').click()
      const card=page.locator('section[data-active=true]')
      assert.match(await card.innerText(),en?/At least CNY 1,800 over without funding/:/无资助时至少超出预算 CNY 1,800/)
      assert.match(await card.innerText(),en?/Cost if awarded still unclear/:/获奖后费用仍待核实/)
      assert.match(await card.innerText(),en?/At least CNY 6,800/:/至少 CNY 6,800/)
      await input(en?'Food':'餐费').fill('18000')
      await input(en?'Travel':'交通').fill('3000')
      assert.deepEqual(await card.locator('dd').allTextContents(),['CNY 52,800','CNY 27,800'])
      assert.match(await card.innerText(),en?/Upfront · CNY 3,000/:/预付 · CNY 3,000/)
      const insurance=input(en?'Insurance':'保险')
      assert.equal(await insurance.inputValue(),'800')
      await button(en?'Replace CNY 800 with · Annual insurance · CNY 1,800':'将 CNY 800 改为 · 年度保险费 · CNY 1,800').click()
      assert.equal(await insurance.inputValue(),'1800')
      assert.deepEqual(await card.locator('dd').allTextContents(),['CNY 53,800','CNY 28,800'])
      await insurance.fill('1650')
      assert.equal(await choose('Annual insurance · CNY 800','年度保险费 · CNY 800').isDisabled(),true)
      assert.equal(await insurance.inputValue(),'1650')
      const other=page.locator('section[data-active=false]')
      await other.getByRole('button',{name:en?'Edit costs':'编辑费用'}).click()
      await shortcuts.click()
      await room.selectOption('800')
      const monthly=choose('Housing · CNY 9,600','住宿费 · CNY 9,600')
      assert.equal(await monthly.count(),0)
      await page.getByRole('combobox',{name:en?'Billable months':'收费月数'}).selectOption('12')
      assert.equal(await housing.inputValue(),'')
      await monthly.click()
      await choose('Annual insurance · CNY 1,000','年度保险费 · CNY 1,000').click()
      assert.equal(await housing.inputValue(),'9600')
      assert.equal(await input(en?'Insurance':'保险').inputValue(),'1000')
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    })
  })
}

for(const [lang,width] of [['en',1440],['zh-CN',390]]){
  const en=lang==='en'
  test('Tracker and Home retain a personal date for a link-only award in '+lang,async()=>{
    const source={bookmark_id:'a01b0f08-dc72-48dd-aeaf-e7543ea71970',revision:1,saved_at:'2026-12-28T10:00:00Z',
      snapshot:{institution:'East College',institution_zh:'东学院',title_en:'Exchange Award',title_zh:'交流奖学金',
        checked_on:'2026-12-22',selection:{kind:'scholarship',university_id:'17d010cb-9883-4600-a88f-d07057ba3870',
          title:'Exchange Award',url:'https://example.edu/award',source_url:'https://example.edu/awards',
          campus:null,unit:null,source_key:null,levels:[],languages:[]}}}
    await scenario({lang,width,hash:'#explore/tracker',sources:[source],copies:[item]},async({page,mount,button,input})=>{
      const name=en?'Exchange Award':'交流奖学金'
      const link=page.getByRole('link',{name:new RegExp(name)})
      await link.waitFor()
      assert.equal(await link.getAttribute('href'),source.snapshot.selection.url)
      await button(en?'Set a personal check date':'设置个人核对日期').click()
      await input(en?'Personal check date':'个人核对日期').fill('2027-02-12')
      await button(en?'Save check date':'保存核对日期').click()
      await page.evaluate(id=>localStorage.setItem('lumio.batch-check.v1.'+id,'2027-01-02'),item.comparison_id)
      await mount('#home')
      const awardCheck=page.getByRole('button',{name:new RegExp(name+'.*2027-02-12')})
      await awardCheck.waitFor()
      const earlier=page.getByRole('button',{name:/2027-01-02/})
      await earlier.waitFor()
      assert.ok((await earlier.boundingBox()).y < (await awardCheck.boundingBox()).y)
      await button(en?'Open tracker':'打开跟踪').click()
      await button(en?'Remove check date':'移除核对日期').click()
      await mount('#home')
      await page.locator('main').waitFor()
      await earlier.waitFor()
      assert.equal(await awardCheck.count(),0)
      assert.equal(await page.getByText(/2027-02-12/).count(),0)
    })
  })
}

for(const [lang,width] of [['en',1440],['zh-CN',390]]){
  const en=lang==='en'
  test('reviewed award opens the exact programme once and keeps edits in '+lang, async()=>{
    const listings=structuredClone(options)
    const course=listings[1].matching_programmes[1]
    const offer=course.tuition_waiver
    offer.fees={annual_insurance_cny:[1000],monthly_room_cny:[800,1000],application_cny:600,self_funded_application_cny:500}
    const awards=[{id:'specific',title:offer.award,title_zh:offer.award_zh,url:offer.award_url,source_url:offer.award_url,
      university_name:'West College',university_id:listings[1].university.university_id,country:'China',applicant_scope:null,
      not_expected_for_new_entrants_in:null,closes_on:offer.award_close,checked_on:course.checked_on,opportunity_id:null,
      reviewed_programme:{name:course.name,qualification:'bachelor',intake:course.intake,url:course.url}}]
    await scenario({lang,width,hash:'#explore/scholarships',listings,awards},async({page,input,button})=>{
      const compare=button(en?'Compare costs for Full tuition':'比较费用 · 全免学费')
      await compare.click()
      const card=page.locator('section[data-active=true]')
      await card.getByText('West College',{exact:true}).waitFor()
      await card.getByText(/CNY 11,200–13,600/).waitFor()
      assert.equal(await input(en?'Degree for funding comparison':'资助比较的学位').inputValue(),'bachelor')
      await input(en?'Maximum out of pocket':'自付上限').fill('30000')
      await input(en?'Housing':'住宿').fill('8650')
      await compare.click()
      await page.waitForFunction(()=>document.activeElement?.textContent==='West College')
      assert.equal(await page.locator('section[data-active]').count(),1)
      assert.equal(await input(en?'Housing':'住宿').inputValue(),'8650')
      assert.equal(await input(en?'Maximum out of pocket':'自付上限').inputValue(),'30000')
      assert.doesNotMatch(await card.innerText(),/CNY 11,200–13,600/)
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    })
  })
}
