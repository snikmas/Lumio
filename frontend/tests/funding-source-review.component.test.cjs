const {test}=require('node:test')
const assert=require('node:assert/strict')
const path=require('node:path')
const {chromium}=require('playwright')
const {render,browserBundle}=require('./component-loader.cjs')
const {FundingSummary}=require('../components/funding-summary.tsx')
const {DeviceLeadChecks}=require('../components/funding-leads.tsx')
const {SourceReview}=require('../components/funding-editor.tsx')
const {routeChoices,startLead,storageKey}=require('../lib/funding-routes.ts')
const {universityCards}=require('../lib/explore-university-filters.ts')
const F=require('./navigation-catalogue-fixture.cjs')
const today='2026-12-12'
const matches=[{university:{...F.institution,scholarship_directory_count:0},matching_programme_count:1,
  matching_programmes:[{name:'Science',levels:['master'],intake:'2027',campus:'Shanghai',
    url:'https://school.example.invalid/science',source_key:'school',checked_on:'2026-12-01',admissions_note:'Nomination required'}]}]
const cards=universityCards(matches,[])
const [route]=routeChoices(cards,[],['master'],today)
const lead=startLead(route,'CNY')
lead.estimate.prerequisite='2026-12-13'
lead.estimate.lines.housing.cost='8000'
const limit={amount:'30000',minimum:'',currency:'CNY',period:'year'}

test('comparison names the blocking check before missing tuition and exposes unconfirmed timing',()=>{
  const html=render(FundingSummary,{leads:[lead],limit,today,active:0,exclusions:[],select(){},remove(){}})
  assert.match(html,/First due.*Test or nomination 2026-12-13/)
  assert.match(html,/Next.*Check Test or nomination · 2026-12-13/)
  assert.doesNotMatch(html,/Next.*Verify Tuition/)
  assert.match(html,/Unconfirmed date.*Upcoming.*Time zone unverified/)
})

test('Home device checks keep personal leads separate and block unsafe source links',()=>{
  const overdue={...lead,route:{...route,url:'javascript:alert(1)'},estimate:{...lead.estimate,prerequisite:'2026-12-11'}}
  const html=render(DeviceLeadChecks,{saved:[overdue],today,onReview(){}})
  assert.match(html,/Unconfirmed funding lead dates/)
  assert.match(html,/Science.*2027.*Shanghai/)
  assert.match(html,/Overdue · recheck.*Test or nomination.*2026-12-11.*Unconfirmed/)
  assert.match(html,/separate from application deadlines/)
  assert.match(html,/Review saved funding leads/)
  assert.doesNotMatch(html,/href="javascript:/)
})

test('source review shows the exact old and current check date with an explicit acceptance action',()=>{
  const html=render(SourceReview,{before:route,current:{...route,checked:'2026-12-16'},accept(){}})
  assert.match(html,/Previous/)
  assert.match(html,/Current/)
  assert.match(html,/2026-12-01/)
  assert.match(html,/2026-12-16/)
  assert.match(html,/Accept refreshed source/)
  assert.match(html,/previous evidence and personal estimates/)
})

const bundle=browserBundle(`
  const React=require('react'),{createRoot}=require('react-dom/client')
  const {FundingPlanner}=require('../components/funding-planner.tsx')
  const {FundingDraftProvider}=require('../components/funding-draft.tsx')
  const root=createRoot(document.getElementById('root'))
  window.mount=props=>root.render(React.createElement(FundingDraftProvider,null,React.createElement(FundingPlanner,props)))
`,path.join(__dirname,'funding-source-review-entry.cjs'))

for (const lang of ['en', 'zh-CN']) test('indexed deposits and award restrictions stay beside the correct totals in ' + lang, async () => {
  const en = lang === 'en'
  const deposit = en ? 'Deposit GBP 3,000.50 after admission. Refund requires registration.' : '录取后需付押金 3,000.50 英镑。注册后方可退还。'
  const restriction = en ? 'No simultaneous scholarship applications.' : '不得同时申请其他奖学金。'
  const renewal = en ? 'Renewal depends on grades.' : '续期取决于成绩。'
  const course = structuredClone(F.degree)
  course.catalogue.application_method = deposit
  course.catalogue.costs[0].note = deposit
  const award = structuredClone(F.award)
  award.scholarship.conditions = [restriction, renewal]
  const entries = [course, award]
  const cards = universityCards([{university:F.institution, matching_programmes:[]}], entries)
  const props = {cards, entries, searchParams:'', countries:[], degrees:['master'], today, budget:null, busy:false}
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage({viewport:{width:320,height:850}})
    page.setDefaultTimeout(5000)
    await page.route('**/*', request => request.abort())
    await page.setContent(`<!doctype html><html lang="${lang}"><style>*{box-sizing:border-box}</style><div id="root"></div></html>`)
    await page.addStyleTag({content:bundle.css})
    await page.addScriptTag({content:bundle.script})
    await page.evaluate(props => window.mount(props),props)
    await page.getByText(en ? 'Compare funding' : '比较资助',{exact:true}).click()
    await page.getByLabel(en ? 'Subject or programme name' : '专业或项目名称').fill('Tidal')
    await page.getByRole('button',{name:en ? 'Compare matching routes' : '对比匹配方案'}).click()
    const card = page.locator('section[data-active]')
    await page.getByLabel(en ? 'Tuition' : '学费',{exact:true}).fill('12000')
    for (const width of [320,390,1440]) {
      await page.setViewportSize({width, height:850})
      const text = await card.innerText()
      for (const term of [deposit,restriction,renewal]) {
        assert.equal(text.split(term).length-1,1,term)
        assert.ok(text.indexOf(term) > text.indexOf('GBP 12,000'))
      }
      assert.match(text,/GBP 12,000/)
      assert.ok(text.includes(en ? 'If you owe a deposit, check when it’s due.' : '如需缴纳押金，请核实支付日期。'))
      assert.doesNotMatch(text,/GBP 15,000|Synthetic application instructions/)
      assert.ok(await card.evaluate(node => node.scrollWidth <= node.clientWidth))
    }
    await page.getByLabel(en ? 'Scholarship to check' : '待核实的奖学金').selectOption('')
    const text = await card.innerText()
    assert.ok(text.includes(deposit))
    assert.ok(!text.includes(restriction) && !text.includes(renewal))
  } finally {await browser.close()}
})

test('a stale saved lead refreshes only on acceptance, retains estimates and previous evidence after reload',
  {timeout:30000},async()=>{
  const browser=await chromium.launch({headless:true})
  try{
    const page=await browser.newPage();page.setDefaultTimeout(5000)
    const errors=[],requests=[]
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',request=>{
      if(request.request().resourceType()==='document')return request.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><div id="root"></div></html>'})
      requests.push(request.request().url());return request.abort()
    })
    const current=structuredClone(cards)
    current[0].programmes[0].checked_on='2026-12-16'
    const props={cards:current,searchParams:'',entries:[],countries:['China'],degrees:['master'],today,
      budget:null,busy:false}
    await page.goto('https://funding-source.example.invalid/')
    await page.evaluate(({storageKey,lead})=>localStorage.setItem(storageKey,JSON.stringify([lead])),{storageKey,lead})
    const mount=async()=>{
      await page.addStyleTag({content:bundle.css});await page.addScriptTag({content:bundle.script})
      await page.evaluate(props=>window.mount(props),props)
      await page.getByText('Compare funding',{exact:true}).click()
      await page.getByText(/Saved leads on this device/).click()
      await page.getByRole('button',{name:'Reopen',exact:true}).click()
    }
    await mount()
    await page.getByText('Review source changes',{exact:true}).waitFor()
    const stored=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),storageKey)
    assert.equal((await stored())[0].route.checked,'2026-12-01')
    await page.getByRole('button',{name:'Accept refreshed source',exact:true}).click()
    await page.getByText('Recheck estimates against refreshed sources',{exact:true}).waitFor()
    assert.equal(await page.getByLabel('Housing',{exact:true}).inputValue(),'8000')
    assert.equal((await stored())[0].route.checked,'2026-12-01','accepting a draft does not save automatically')
    await page.getByRole('button',{name:'Update saved lead',exact:true}).click()
    await page.getByText('Saved in this browser.',{exact:true}).waitFor()
    const [saved]=await stored()
    assert.equal(saved.route.checked,'2026-12-16')
    assert.equal(saved.sourceHistory[0].route.checked,'2026-12-01')
    assert.equal(saved.sourceHistory[0].estimate.lines.housing.cost,'8000')
    assert.equal(saved.estimateNeedsReview,true)
    await page.reload();await mount()
    await page.getByText(/Previous evidence and estimates/).waitFor()
    assert.equal(await page.getByRole('button',{name:'Accept refreshed source',exact:true}).count(),0)
    await page.getByRole('button',{name:'I checked my estimates and timing',exact:true}).click()
    assert.equal(await page.getByText('Recheck estimates against refreshed sources',{exact:true}).count(),0)
    assert.deepEqual(errors,[]);assert.deepEqual(requests,[])
  }finally{await browser.close()}
})

for (const lang of ['en','zh-CN'])test('an unzoned deadline never borrows a relative day on Home or Reopen in '+lang,t=>{
  global.document={documentElement:{lang}}
  t.after(()=>{delete global.document})
  const first={...lead,route:{...route,deadline:'2027-01-01'},estimate:{...lead.estimate,prerequisite:''}}
  const second={...first,route:{...first.route,deadline:'2027-04-01'},
    award:{title:'Other',id:'other',url:'https://example.invalid/award',checked:'2026-12-12',
      deadline:'2027-01-01',linked:false,terms:[]}}
  for(const current of [first,second]){
    for(const today of [new Date('2027-01-01T01:00Z'),new Date('2027-01-02T11:59:59Z')]){
      const home=render(DeviceLeadChecks,{saved:[current],today,onReview(){}})
      const reopen=render(FundingSummary,{leads:[current],limit,today,active:0,exclusions:[],select(){},remove(){}})
      for(const view of [home,reopen]){
        assert.ok(view.includes('2027-01-01'))
        assert.doesNotMatch(view,/Due today|今日到期|Upcoming|即将到期|Overdue|已过期/)
        assert.match(view,/Check time zone|请核实时区|Time zone unverified|时区未核实/)
      }
    }
    const expired=render(DeviceLeadChecks,{saved:[current],today:new Date('2027-01-02T12:00Z'),onReview(){}})
    assert.match(expired,/Overdue|已过期/)
  }
  const exact={...first,route:{...first.route,closing:{timezone:'Asia/Shanghai',time:null}}}
  assert.match(render(DeviceLeadChecks,{saved:[exact],today:new Date('2027-01-01T04:00Z'),onReview(){}}),/Due today|今日到期/)
})
