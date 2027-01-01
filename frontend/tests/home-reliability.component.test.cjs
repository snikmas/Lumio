const assert=require('node:assert/strict')
const {test}=require('node:test')
const path=require('node:path')
const {chromium}=require('playwright')
const {browserBundle}=require('./component-loader.cjs')
const F=require('./navigation-catalogue-fixture.cjs')
const bundle=browserBundle(`
  const React=require('react'),{createRoot}=require('react-dom/client')
  const Home=require('../components/pen-home.tsx').default,{useHomeJourney}=require('../lib/home-journey.ts')
  function App(){const journey=useHomeJourney(),[selected,setSelected]=React.useState(null),[tourRequested,requestTour]=React.useState(false)
    return React.createElement(React.Fragment,{},React.createElement('nav',{'aria-label':'Sidebar'},React.createElement('button',{onClick:()=>requestTour(true)},'Quick tour')),React.createElement(Home,{tourRequested,onTourOpened:()=>requestTour(false),introduction:window.introductionFixture?React.createElement('p',{},'First visit starters'):undefined,workspace:{connection:{mode:'fixture'},chat:null,recordsLoaded:true,documents:[],...window.library},journey,selectedApplicationId:selected,
      onSelectApplication:setSelected,onOpenAction:(...args)=>{window.opened.push(args);return true},
      onNavigate:page=>{window.actions.push(['navigate',page]);return true},onOpenDocuments:id=>window.actions.push(['documents',id]),onOpenSaved:kind=>{window.opened.push(kind);return true},onOpenFunding:()=>{window.actions.push(['funding']);return true},onGuide:id=>window.actions.push(['guide',id]),onBudget:()=>window.actions.push(['budget']),onPlan:id=>{window.actions.push(['plan',id]);return true},onDeadline:id=>{window.actions.push(['deadline',id]);return true},onTracker:()=>window.actions.push(['tracker']),onAsk:()=>{}}))}
  createRoot(document.getElementById('root')).render(React.createElement(App))
`,path.join(__dirname,'home-reliability-entry.cjs'))
const profile={version:1,documents:[],fields:{education:'',background:'',degree_goal:null,subject_goal:'',destinations:[],intake_goal:'',study_preferences:'',budget:null}}
function application(overrides={}){return {...F.journeyRecord(structuredClone(F.firstApplication)),...overrides}}
function plan(app,overrides={}){return {application_id:app.application_id,version:app.version,target:app.target,deadline:null,deadline_needs_review:false,deadline_source_needs_review:false,deadline_source:null,next_action:{description:'Check the plan source requirements',reason:'The official source needs review',blocker:null},blocker_count:0,...overrides}}
async function inHome(run,{applications=[],plans=[],fail=[],hold=[],width=1440,saved=[],comparisonCount=0,sourceCounts={programme:0,scholarship:0},introduction=false,budget=null,lang='en'}={}){
  const browser=await chromium.launch({headless:true}),errors=[],gates=new Map(),failed=new Set(fail)
  for(const endpoint of hold){let release;const promise=new Promise(resolve=>{release=resolve});gates.set(endpoint,{promise,release})}
  try{
    const page=await browser.newPage({viewport:{width,height:1000},timezoneId:'Asia/Shanghai'});page.setDefaultTimeout(4000)
    await page.clock.setFixedTime(new Date('2026-12-12T10:00:00+08:00'))
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url()),p=url.pathname
      assert.equal(url.origin,'https://home.example.invalid');assert.equal(request.method(),'GET','No external action or mutation permitted')
      if(p==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html lang="${lang}"><div id="root"></div></html>`})
      if(gates.has(p))await gates.get(p).promise
      if(failed.has(p))return route.fulfill({status:503,json:{ok:false,error:{code:'unavailable',message:'Synthetic failure'}}})
      if(p==='/api/source-bookmarks'&&sourceCounts.scholarship) {
        assert.equal(url.search,'','Home reads public source links without notes')
        return route.fulfill({json:{ok:true,data:[]}})
      }
      if(p==='/api/funding-comparisons/dates')return route.fulfill({json:{ok:true,data:Array.from({length:comparisonCount},(_,i)=>({
        comparison_id:String(i).padStart(64,'0'),university:'Test College',title:'Science',intake:'2027',award:'Merit award',
        admission:'2027-05-20',funding:'2027-05-20',batches:['2026-12-31','2027-02-28','2027-05-20'],time_zone:'Asia/Shanghai',
      }))}})
      const data={'/api/bootstrap':{csrf:'synthetic-home',route:'fixture',mode:'fixture'},'/api/profile':{...profile,fields:{...profile.fields,budget}},'/api/home/journey':applications,'/api/plan':plans,'/api/saved':saved,'/api/saved/universities':[],'/api/source-bookmarks/counts':sourceCounts}[p]
      if(data!==undefined)return route.fulfill({json:{ok:true,data}})
      if(p.startsWith('/workspace/')||p.startsWith('/illustrations/')||p.startsWith('/ember/'))return route.fulfill({status:204,body:''})
      assert.fail('Unexpected request '+p)
    })
    async function mount(library={}){await page.goto('https://home.example.invalid/');await page.evaluate(value=>{window.opened=[];window.actions=[];window.introductionFixture=value.introduction;window.library=value.library},{introduction,library});await page.addStyleTag({content:bundle.css});await page.addScriptTag({content:bundle.script});await page.getByRole('heading',{level:1}).waitFor()}
    await mount();await run({page,failed,gates,mount});assert.deepEqual(errors,[])
  }finally{for(const gate of gates.values())gate.release();await browser.close()}
}
const submitRow=page=>page.getByRole('listitem').filter({has:page.locator('button').filter({hasText:'Submit and track'})})
const states={not_submitted:'Not submitted',simulated_success:'Simulation only',failed:'Submission failed',outcome_unknown:'Submission outcome unknown',human_handoff:'Applicant action required',applicant_reported:'Applicant reports submission',institution_acknowledged:'Institution receipt entered by applicant'}
for(const [state,label] of Object.entries(states))test(`Home honestly presents ${state}`,{timeout:20000},async()=>{
  const app=application({stage:'waiting',tasks:[],submission:{state,provenance:state==='institution_acknowledged'?'institution_receipt_entered_by_applicant':state==='applicant_reported'||state==='outcome_unknown'?'applicant_report':'fixture',receipt:state==='institution_acknowledged'?'Entered receipt':null,recorded_at:F.checkedAt}})
  await inHome(async({page})=>{
    await page.getByRole('region',{name:'Application overview'}).getByText(new RegExp(label)).waitFor()
    const row=submitRow(page);assert.equal(await row.getAttribute('data-state'),state==='institution_acknowledged'?'done':'active')
    assert(!(await page.locator('body').innerText()).includes('1 of 1 application submitted'))
    await row.getByRole('button',{name:/Submit and track/}).click();const checklist=page.getByRole('region',{name:'Current step checklist'})
    await checklist.getByRole('listitem').filter({hasText:label}).waitFor()
    if(state==='outcome_unknown')await checklist.getByText(/Check the official application record before retrying/).waitFor()
    if(state==='institution_acknowledged'){await checklist.getByText(/Lumio has not independently verified it/).waitFor();assert.equal(await page.getByRole('region',{name:'Application overview'}).getByText(label,{exact:true}).count(),1);assert.equal(await page.getByText(/0 institution receipts entered by applicant/).count(),0)}
  },{applications:[app]})
})
test('fixture receipt and missing submission never count as a real receipt across reload',{timeout:20000},async()=>{
  const app=application({stage:'waiting',tasks:[],submission:{state:'institution_acknowledged',provenance:'fixture',receipt:'Synthetic receipt',recorded_at:F.checkedAt}})
  await inHome(async({page,mount})=>{for(let reload=0;reload<2;reload++){
    await page.getByText('Fixture · Institution receipt entered by applicant',{exact:false}).first().waitFor()
    assert.equal(await submitRow(page).getAttribute('data-state'),'active');await submitRow(page).getByRole('button',{name:/Submit and track/}).click()
    const checklist=page.getByRole('region',{name:'Current step checklist'});await checklist.getByRole('listitem').filter({hasText:'Fixture · Institution receipt entered by applicant'}).waitFor();assert.equal(await checklist.getByRole('listitem').first().getAttribute('data-state'),'now');assert.equal(await checklist.getByRole('img').count(),0);if(!reload)await mount()
  }},{applications:[app]})
  await inHome(async({page})=>{await page.getByRole('region',{name:'Application overview'}).getByText(/Not submitted/).waitFor()},{applications:[application({stage:'submit',submission:null})]})
})
test('selected task wins over document gaps and opens its exact requirement; mixed applications remain independent',{timeout:20000},async()=>{
  const first=application({stage:'waiting',tasks:[],submission:{state:'institution_acknowledged',provenance:'institution_receipt_entered_by_applicant',receipt:'Manual receipt',recorded_at:F.checkedAt}})
  const second=application({application_id:'second',stage:'prepare',target:{...first.target,institution:'Eastport'},tasks:[{kind:'requirement',requirement_id:'transcript-id',text:'Provide the transcript'}],submission:null})
  await inHome(async({page})=>{
    const select=page.getByRole('combobox',{name:'Active application',exact:true});await select.selectOption('second')
    await page.getByRole('heading',{name:'Provide the transcript',exact:true}).waitFor();await page.getByRole('button',{name:'Continue my application',exact:true}).click()
    assert.deepEqual(await page.evaluate(()=>window.opened),[['second','transcript-id']])
    assert.notEqual(await submitRow(page).getAttribute('data-state'),'done');await select.selectOption(first.application_id);assert.equal(await submitRow(page).getAttribute('data-state'),'done');await submitRow(page).getByRole('button',{name:/Submit and track/}).click();await select.selectOption('second');await page.getByRole('heading',{name:'Provide the transcript',exact:true}).waitFor()
  },{applications:[first,second],width:390})
})
test('submission-review tasks and overdue follow-ups remain visible and actionable',{timeout:20000},async()=>{
  const app=application({stage:'submit',tasks:[{kind:'submission_review',requirement_id:null,text:'Review this package before submitting'}]})
  await inHome(async({page})=>{await page.getByRole('heading',{name:'Review this package before submitting',exact:true}).waitFor()},{applications:[app]})
  app.stage='waiting';app.tasks=[];app.follow_up_at='2026-12-10'
  await inHome(async({page})=>{await page.getByRole('heading',{name:'Follow up with the institution',exact:true}).waitFor();await page.getByRole('region',{name:'Application attention and dates'}).getByText(/Personal follow-up.*Overdue/).waitFor();await page.getByRole('button',{name:'Continue my application',exact:true}).click();assert.deepEqual(await page.evaluate(()=>window.opened),[[app.application_id,undefined]])},{applications:[app]})
})
test('personal plan dates count without bookmarks; uncertain dates remain separate',{timeout:20000},async()=>{
  const app=application({tasks:[]}),other=application({application_id:'other',tasks:[],target:{...application().target,institution:'Other university'}})
  await inHome(async({page})=>{
    await page.getByText(/1 confirmed application deadline this week/).waitFor();const dates=page.getByRole('region',{name:'Application attention and dates'})
    await dates.getByText(/Confirmed application deadline · December 13.*12:00 \(Europe\/London\)/).waitFor();await dates.getByText(/Application date needs source review · December 14/).waitFor()
    assert.equal(await page.getByText(/0 sourced catalogue dates this week/).count(),0);assert(!(await page.locator('body').innerText()).includes('No deadlines this week'))
    await page.getByRole('heading',{name:'Check the plan source requirements',exact:true}).waitFor()
  },{applications:[app,other],plans:[plan(app,{deadline:'2026-12-13T12:00:00Z',deadline_timezone:'Europe/London'}),plan(other,{deadline:'2026-12-14T12:00:00Z',deadline_source_needs_review:true})]})
})
test('a new plan revision starts loading without showing the previous read error', async () => {
  const probe = browserBundle(`
    const React = require('react')
    const {createRoot} = require('react-dom/client')
    const {useCatalogueRead} = require('../lib/use-catalogue.ts')
    const root = createRoot(document.getElementById('root'))
    const read = async () => {
      if (!window.plan) throw new Error('First plan unavailable')
      return window.plan
    }
    window.framesSeen = []
    function Plan({revisionKey}) {
      const {loading,error,data} = useCatalogueRead(read, {revisionKey})
      const state = loading ? 'loading' : error ? 'failed' : data
      React.useLayoutEffect(() => { window.framesSeen.push({revisionKey,state,error}) })
      return React.createElement('div', null, state)
    }
    window.reloadPlan = revisionKey => root.render(React.createElement(Plan, {revisionKey}))
    window.reloadPlan('initial')
  `, path.join(__dirname, 'home-plan-entry.cjs'))
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.setContent('<div id="root"></div>')
    await page.addScriptTag({content:probe.script})
    await page.getByText('failed', {exact:true}).waitFor()
    await page.evaluate(() => { window.plan = 'ready'; window.reloadPlan('updated') })
    await page.getByText('ready', {exact:true}).waitFor()
    const frames = await page.evaluate(() => window.framesSeen.filter(frame => frame.revisionKey === 'updated'))
    assert.equal(frames[0].state, 'loading')
    assert.ok(frames.every(frame => !frame.error))
  } finally {
    await browser.close()
  }
})

test('loading and failed reads never imply no deadlines or no pending work; explicit retry recovers',{timeout:25000},async()=>{
  const app=application()
  await inHome(async({page,gates})=>{const loading=page.getByRole('status',{name:'Loading roadmap',exact:true});await loading.waitFor();assert.equal(await loading.count(),1);assert.equal(await page.getByRole('region',{name:'Current step checklist'}).count(),0);assert.equal(await page.getByRole('region',{name:'Your route'}).count(),0);assert.doesNotMatch(await page.locator('body').innerText(),/No deadlines this week|No application deadlines|No pending work/);gates.get('/api/plan').release();await page.getByText(/1 confirmed application deadline this week/).waitFor()},{applications:[app],plans:[plan(app,{deadline:'2026-12-13T12:00:00Z'})],hold:['/api/plan']})
  await inHome(async({page,failed})=>{await page.getByRole('alert').getByText(/Could not load your application progress/).waitFor();assert.equal(await page.getByRole('alert').count(),1);assert.equal(await page.locator('#home-hero-title').count(),0);assert.equal(await page.getByRole('heading',{name:'Find your first programme',exact:true}).count(),0);failed.clear();await page.getByRole('button',{name:'Try again',exact:true}).click();await page.getByRole('combobox',{name:'Active application',exact:true}).waitFor()},{applications:[app,application({application_id:'second'})],fail:['/api/home/journey','/api/plan']})
  await inHome(async({page})=>{await page.getByRole('alert').getByText(/Part of your workspace/).waitFor();assert.equal(await page.getByRole('alert').count(),1);assert.equal(await page.getByText(/Saved catalogue dates could not be read|Application deadlines could not be fully read/).count(),0);const checklist=page.getByRole('region',{name:'Current step checklist'});assert.equal(await checklist.getByRole('img').count(),0);await page.getByRole('button',{name:/Write statements/}).click();await checklist.getByRole('button',{name:'Open writing'}).waitFor();assert.equal(await page.getByRole('region',{name:'Application attention and dates'}).count(),0)},{applications:[app],fail:['/api/saved','/api/plan']})
})
test('Funding and Writing are explicitly unassessed instead of invented completion',{timeout:20000},async()=>{
  await inHome(async({page})=>{
    for(const title of ['Funding','Write statements']){const row=page.getByRole('region',{name:'Your route'}).getByRole('listitem').filter({has:page.locator('button').filter({hasText:title})});assert.equal(await row.getAttribute('data-state'),'untracked')}
    await page.getByText('1 award saved',{exact:true}).waitFor()
    const row=page.getByRole('region',{name:'Your route'}).getByRole('listitem').filter({has:page.locator('button').filter({hasText:'Funding'})});await row.getByRole('button').click();const checklist=page.getByRole('region',{name:'Current step checklist'});await checklist.getByRole('button',{name:'Browse funding',exact:true}).waitFor();assert.match(await row.getByRole('button').getAttribute('aria-pressed'),/true/);assert.equal(await checklist.getByRole('img').count(),0);assert.equal(await checklist.getByText(/\d+ of \d+/).count(),0);assert.equal(await checklist.locator('ul > li > button').count(),3);assert.match(await row.innerText(),/Not assessed here/)
  },{saved:[...F.workspaceFixture({bookmarks:[F.award]}).saved.values()]})
})

test('changed plan versions and past deadline instants cannot appear as upcoming confirmed dates',{timeout:20000},async()=>{
  const app=application({tasks:[]}),other=application({application_id:'other',tasks:[]})
  await inHome(async({page})=>{
    await page.getByRole('heading',{name:'Review the changed application plan',exact:true}).waitFor()
    assert.equal(await page.getByText(/0 confirmed application deadlines this week/).count(),0)
    const dates=page.getByRole('region',{name:'Application attention and dates'})
    await dates.getByText(/Application date needs source review · December 13/).waitFor()
    await dates.getByText(/Confirmed application deadline · December 12.*00:00 \(UTC\).*Overdue/).waitFor()
  },{applications:[app,other],plans:[plan(app,{version:app.version+1,deadline:'2026-12-13T12:00:00Z'}),plan(other,{deadline:'2026-12-12T00:00:00Z',deadline_passed:true})]})
})

test('a revised plan cannot send the applicant to an outdated requirement or mark a stale deadline done',async()=>{
  const stale=application({
    tasks:[{kind:'requirement',requirement_id:'removed',text:'Provide the old certificate'}],
    requirements:[{requirement_id:'removed',text:'Provide the old certificate',complete:false}],
  })
  const plans=[plan(stale,{version:stale.version+1,deadline:'2027-01-01T12:00:00Z'})]
  await inHome(async({page})=>{
    await page.getByText(/Application date needs source review/).waitFor()
    assert.equal(await page.locator('#home-hero-title').innerText(),'Review the changed application plan')
    await page.getByRole('button',{name:'Continue my application'}).click()
    await page.getByRole('region',{name:'Application overview'}).getByRole('listitem').getByRole('button').click()
    assert.deepEqual(await page.evaluate(()=>window.opened),[[stale.application_id,undefined],[stale.application_id,undefined]])
    await page.getByRole('region',{name:'Your route'}).getByRole('button',{name:/Plan applications/}).click()
    const checklist=page.getByRole('region',{name:'Current step checklist'})
    await checklist.getByRole('heading',{name:'Plan applications',exact:true}).waitFor()
    assert.equal(await checklist.getByRole('listitem').count(),1)
    assert.doesNotMatch(await checklist.innerText(),/Provide the old certificate/)
    assert.equal(await checklist.getByRole('img').count(),0)
    await checklist.getByRole('button',{name:'Review the changed application plan',exact:true}).press('Enter')
    assert.deepEqual(await page.evaluate(()=>window.actions),[['plan',stale.application_id]])
    assert.deepEqual(await page.evaluate(()=>window.opened),[[stale.application_id,undefined],[stale.application_id,undefined]])
  },{applications:[stale],plans,width:320})
  await inHome(async({page})=>{
    await page.getByText(/Application date needs source review/).waitFor()
    await page.getByRole('button',{name:/Plan applications/}).click()
    const item=page.getByRole('region',{name:'Current step checklist'}).getByRole('listitem').filter({hasText:'Record each deadline'})
    assert.equal(await item.getAttribute('data-state'),'now')
  },{applications:[{...stale,tasks:[],requirements:[]}],plans})
})

test('the source date can be yesterday while the application deadline is still ahead',async()=>{
  const app=application({tasks:[]})
  await inHome(async({page})=>{
    const dates=page.getByRole('region',{name:'Application attention and dates'})
    await dates.getByText(/Confirmed application deadline · December 11.*19:00 \(America\/Los_Angeles\)/).waitFor()
    assert.doesNotMatch(await dates.innerText(),/Overdue/)
    assert.match(await dates.innerText(),/1 confirmed application deadline this week/)
  },{applications:[app],plans:[plan(app,{deadline:'2026-12-11T19:00:00-08:00',deadline_timezone:'America/Los_Angeles',deadline_passed:false})]})
})

test('two deadlines in different zones are ordered by the actual cutoff',async()=>{
  const later=application({tasks:[{kind:'requirement',requirement_id:'later',text:'Later requirement'}]})
  const earlier=application({application_id:'urgent',tasks:[{kind:'requirement',requirement_id:'first',text:'Earlier requirement'}]})
  await inHome(async({page})=>{
    await page.getByText(/2 confirmed application deadlines this week/).waitFor()
    assert.equal(await page.locator('#home-hero-title').innerText(),'Earlier requirement')
    await page.getByRole('button',{name:'Continue my application'}).click()
    assert.deepEqual(await page.evaluate(()=>window.opened),[['urgent','first']])
  },{applications:[later,earlier],plans:[
    plan(later,{deadline:'2026-12-12T20:00:00-08:00',deadline_timezone:'America/Los_Angeles'}),
    plan(earlier,{deadline:'2026-12-13T00:30:00+08:00',deadline_timezone:'Asia/Shanghai'}),
  ]})
})

for (const lang of ['en','zh-CN']) test(`a workspace comparison alone restores the shortlist after reload in ${lang}`,async()=>{
  const en=lang==='en'
  await inHome(async({page,mount})=>{
    for(let visit=0;visit<2;visit++){
      if(visit)await mount()
      await page.getByText(en?'1 saved option':'收藏共 1 项',{exact:true}).waitFor()
      assert.equal(await page.getByText('First visit starters').count(),0)
      await page.getByRole('button',{name:en?'Check comparison dates':'核对比较日期'}).click()
      const comparisonDates = page.getByRole('region',{name:en?'Saved comparison dates':'已保存的比较日期'})
      assert.ok(await comparisonDates.evaluate(el=>el===document.activeElement))
      assert.match(await comparisonDates.innerText(),/2026-12-31/)
      const funding=page.getByRole('region',{name:en?'Your route':'申请路线'}).getByRole('button',{name:en?/Funding/:/资助/})
      assert.match(await funding.innerText(),en?/1 saved funding comparison/:/已保存 1 份资助比较/)
      assert.doesNotMatch(await page.locator('body').innerText(),/1 award saved|Nothing saved yet|已收藏 1 个资助/)
      const hero=page.getByRole('region',{name:en?'Review saved funding':'查看已收藏的资助'})
      await hero.getByRole('button',{name:en?'Open Saved':'打开收藏',exact:true}).click()
      assert.equal(await page.getByText(en?'1 saved funding comparison':'已保存 1 份资助比较',{exact:true}).count(),1)
      assert.equal(await page.getByRole('button',{name:en?/Review saved comparisons/:/查看已保存的比较/}).count(),0)
      assert.deepEqual(await page.evaluate(()=>window.opened),['all'])
    }
  },{comparisonCount:1,introduction:true,lang,width:320})
})

test('Home counts research links without inventing verified dates or showing first-visit prompts',async()=>{
  await inHome(async({page,failed})=>{
    await page.getByRole('alert').getByText(/Part of your workspace/).waitFor()
    assert.doesNotMatch(await page.locator('body').innerText(),/Nothing saved yet|First visit starters/)
    failed.clear()
    await page.getByRole('button',{name:'Try again'}).click()
    await page.getByText('3 saved options',{exact:true}).waitFor()
    await page.getByText('2 saved · 2 without a date',{exact:true}).waitFor()
    await page.getByText('1 award saved',{exact:true}).waitFor()
    assert.doesNotMatch(await page.locator('body').innerText(),/All saved programmes have verified deadlines/)
  },{sourceCounts:{programme:2,scholarship:1},introduction:true,fail:['/api/source-bookmarks/counts']})
})

for(const lang of ['en','zh-CN']) test('Writing actions survive an unrelated comparison error in '+lang,async()=>{
  await inHome(async({page})=>{
    await page.getByRole('alert').waitFor()
    await page.getByRole('button',{name:lang==='en'?/Write statements/:/撰写文书/}).click()
    const rows=page.locator('#roadmap-tasks li button')
    assert.equal(await rows.count(),3)
    for(const row of await rows.all()) await row.click()
    assert.deepEqual(await page.evaluate(()=>window.actions),[
      ['navigate','写作'],['navigate','文档'],['guide','writing'],
    ])
  },{lang,fail:['/api/funding-comparisons/dates']})
})

test('a failed comparison count never implies an empty workspace and retry restores the correct total',async()=>{
  const saved=[...F.workspaceFixture({bookmarks:[F.award]}).saved.values()]
  await inHome(async({page,failed})=>{
    await page.getByRole('alert').getByText(/Could not read workspace comparisons/).waitFor()
    assert.doesNotMatch(await page.locator('body').innerText(),/1 saved option|Nothing saved yet|First visit starters/)
    failed.clear()
    await page.getByRole('button',{name:'Try again'}).click()
    await page.getByText('3 saved options',{exact:true}).waitFor()
    await page.getByText(/1 award saved · 2 saved funding comparisons/).waitFor()
  },{comparisonCount:2,introduction:true,saved,fail:['/api/funding-comparisons/dates']})
})

test('Chinese Home translates system guidance and keeps official requirements and applicant notes verbatim',async()=>{
  const text='Refresh the source requirements before continuing preparation.'
  const app=application({tasks:[]})
  const next_action={description:text,reason:'Check this route',blocker:'Required original is missing: Official transcript'}
  await inHome(async({page})=>{
    await page.getByRole('heading',{name:'核对官方申请要求'}).waitFor()
    await page.getByText('以下要求缺少已关联的原件：Official transcript',{exact:true}).waitFor()
    await page.getByRole('button',{name:/提交与跟进/}).click()
    const submission=page.getByRole('region',{name:'当前步骤清单'}).getByRole('button',{name:/尚未提交/});await submission.click();assert.deepEqual(await page.evaluate(()=>window.opened),[[app.application_id]])
    assert.doesNotMatch(await page.locator('body').innerText(),/Not submitted|recorded|deadline|institution receipt|application before submitting/)
  },{applications:[app],plans:[plan(app,{next_action})],lang:'zh-CN',width:320})
  for(const task of [{kind:'requirement',requirement_id:'exact',text},{kind:'document_request',requirement_id:null,text}]){
    await inHome(async({page})=>{
      await page.getByRole('heading',{name:text,exact:true}).waitFor()
      assert.equal(await page.getByText('核对官方申请要求',{exact:true}).count(),0)
    },{applications:[{...app,tasks:[task]}],lang:'zh-CN'})
  }
})

test('an uncertain attempt outranks a changed plan and a different application deadline in Chinese',async()=>{
  const app=application({stage:'waiting',tasks:[],applicant_reported:true,submission:{
    state:'outcome_unknown',provenance:'applicant_report',receipt:null,recorded_at:F.checkedAt,
  }})
  const other=application({application_id:'other',tasks:[]})
  await inHome(async({page})=>{
    await page.getByText(/本周有 1 项已确认的申请截止时间/).waitFor()
    await page.getByRole('heading',{name:'重试前核对官方记录'}).waitFor()
    await page.getByRole('button',{name:'继续申请'}).click()
    assert.deepEqual(await page.evaluate(()=>window.opened),[[app.application_id,undefined]])
  },{applications:[other,app],plans:[plan(other,{deadline:'2026-12-12T04:00:00Z'}),plan(app,{version:app.version+1})],lang:'zh-CN'})
})

test('one application shows its action once above the roadmap and opens the exact requirement',async()=>{
  const app=application({tasks:[{kind:'requirement',requirement_id:'transcript',text:'Supply your transcript'}]})
  await inHome(async({page})=>{
    const overview=page.getByRole('region',{name:'Application attention and dates'})
    await page.getByRole('heading',{name:'Supply your transcript',exact:true}).waitFor()
    assert.equal(await overview.count(),0);assert.equal(await page.getByText('No application deadlines or follow-ups recorded.').count(),0);assert.equal(await page.getByText('Supply your transcript',{exact:true}).count(),1)
    assert.equal(await page.getByRole('combobox',{name:'Active application'}).count(),0)
    await page.getByRole('button',{name:'Continue my application',exact:true}).click()
    assert.deepEqual(await page.evaluate(()=>window.opened),[[app.application_id,'transcript']])
  },{applications:[app],width:320})
})

test('Continue follows the selected roadmap while the other actionable requirement stays accessible on mobile', {timeout:20000}, async()=>{
  const waiting=application({stage:'waiting',tasks:[],submission:{state:'institution_acknowledged',provenance:'institution_receipt_entered_by_applicant',receipt:'Synthetic manual receipt',recorded_at:F.checkedAt}})
  const preparing=application({application_id:'preparing',stage:'prepare',submission:null,target:{...waiting.target,institution:'Eastport'},tasks:[{kind:'requirement',requirement_id:'transcript',text:'Upload the Eastport transcript'}]})
  const scholarship=application({application_id:'funding',application_kind:'scholarship',scholarship_name:'Eastport scholarship',stage:'prepare',tasks:[],submission:null})
  const closed=application({application_id:'closed',stage:'result',closed:true,tasks:[],result:{text:'Decision recorded',recorded_at:F.checkedAt}})
  await inHome(async({page})=>{
    const overview=page.getByRole('region',{name:'Application overview'})
    await overview.getByText('2 ongoing admissions · 1 funding application',{exact:true}).waitFor();assert.doesNotMatch(await overview.innerText(),/0 saved options/)
    await overview.getByText('Admission · Waiting',{exact:true}).waitFor()
    await overview.getByText('Funding · Preparing',{exact:true}).waitFor()
    await overview.getByText('Admission · Result recorded',{exact:true}).waitFor()
    await page.getByRole('heading',{name:'Upload the Eastport transcript',exact:true}).waitFor()
    await page.getByRole('combobox',{name:'Active application',exact:true}).selectOption(waiting.application_id)
    await page.getByRole('heading',{name:'Review the recorded receipt',exact:true}).waitFor()
    await page.getByRole('button',{name:'Continue my application',exact:true}).focus();await page.keyboard.press('Enter')
    assert.deepEqual(await page.evaluate(()=>window.opened),[[waiting.application_id,undefined]])
    await page.getByRole('button',{name:/Also check.*Eastport.*Upload the Eastport transcript/}).click()
    assert.deepEqual(await page.evaluate(()=>window.opened),[[waiting.application_id,undefined],['preparing','transcript']])
    assert.equal(await page.getByRole('combobox',{name:'Active application',exact:true}).inputValue(),waiting.application_id)
    assert.equal(await overview.getByRole('listitem').count(),4)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true)
  },{applications:[waiting,preparing,scholarship,closed],width:320})
})

test('an explicit document request on a waiting record surfaces without changing another record', {timeout:20000},async()=>{
  const first=application({stage:'waiting',submission:{state:'applicant_reported',provenance:'applicant_report',receipt:null,recorded_at:F.checkedAt},tasks:[{kind:'document_request',requirement_id:null,text:'Provide the requested certified translation'}],document_request:{text:'Provide the requested certified translation',recorded_at:F.checkedAt}})
  const second=application({application_id:'second',tasks:[],submission:null})
  await inHome(async({page})=>{
    await page.getByRole('heading',{name:'Provide the requested certified translation',exact:true}).waitFor()
    const overview=page.getByRole('region',{name:'Application overview'})
    await overview.getByText('Admission · Document requested',{exact:true}).waitFor()
    await overview.getByText('Admission · Preparing',{exact:true}).waitFor()
    await page.getByRole('button',{name:'Continue my application',exact:true}).click()
    assert.deepEqual(await page.evaluate(()=>window.opened),[[first.application_id,undefined]])
  },{applications:[first,second],width:390})
})

test('closed results stay visible while discovery remains the next step', {timeout:20000},async()=>{
  const app=application({stage:'result',closed:true,tasks:[],result:{text:'Synthetic decision',recorded_at:F.checkedAt}})
  await inHome(async({page})=>{
    await page.getByRole('heading',{name:'Explore your next options',exact:true}).waitFor()
    await page.getByRole('button',{name:'Explore programmes',exact:true}).waitFor()
    await page.getByRole('region',{name:'Application overview'}).getByText('Admission · Result recorded',{exact:true}).waitFor()
  },{applications:[app]})
})

test('undated awards do not change programme deadlines on the roadmap or checklist',async()=>{
  const dated=structuredClone(F.degree)
  dated.catalogue.applicable_scope='All'
  dated.catalogue.deadlines=[{
    event:'application',evidence_state:'supported',
    label:'Closing date',source_text:'31 December 2026',date:'2026-12-31',
    time:null,timezone:null,applicable_scope:'All',evidence_ids:[dated.evidence[0].evidence_id],
  }]
  const saved=[...F.workspaceFixture({bookmarks:[dated,F.award]}).saved.values()]
  await inHome(async({page})=>{
    const choose=page.getByRole('region',{name:'Your route'}).getByRole('button',{name:/Programmes/})
    await page.getByText('1 award saved',{exact:true}).waitFor()
    assert.ok(await choose.getByText('1 saved',{exact:true}).isVisible())
    await choose.click()
    await page.getByRole('heading',{name:'Programmes',exact:true}).waitFor();assert.equal(await page.getByRole('heading',{name:'Complete your profile',exact:true}).count(),1)
    const checklist=page.getByRole('region',{name:'Current step checklist'})
    assert.equal(await checklist.getByText(/without a verified date/).count(),0)
    const dateTask=checklist.getByRole('listitem').filter({hasText:'Check verified closing dates'});assert.equal(await dateTask.getAttribute('data-state'),'done');await dateTask.getByText('All saved programmes have verified deadlines.',{exact:true}).waitFor();await dateTask.getByRole('button').click();await checklist.getByRole('button',{name:'Review saved options',exact:true}).click();assert.deepEqual(await page.evaluate(()=>window.opened),['programme','all']);await checklist.getByText('2 of 3',{exact:true}).waitFor()
  },{saved})
})

test('Home shortens system prompts and preserves the same wording in applicant tasks',async()=>{
  const text='Refresh the source requirements before continuing preparation.'
  const first=application({stage:'prepare',tasks:[]})
  const next_action={description:text,reason:'Check the source',blocker:'Initial requirements have not been established.'}
  await inHome(async({page})=>{
    await page.getByRole('heading',{name:'Check the official requirements',exact:true}).waitFor()
    await page.getByText('No requirements confirmed yet.',{exact:true}).waitFor()
  },{applications:[first],plans:[plan(first,{next_action})]})
  const second=application({tasks:[{kind:'requirement',requirement_id:'a',text}]})
  await inHome(async({page})=>{
    await page.getByRole('heading',{name:text,exact:true}).waitFor()
  },{applications:[second],plans:[plan(second,{next_action})]})
})

test('Home replays the quick tour with an existing application and preserves its action',async()=>{
  const app=application({tasks:[{kind:'requirement',requirement_id:'essay-id',text:'Review the programme essay'}]})
  await inHome(async({page})=>{
    assert.equal(await page.getByRole('heading',{name:'Welcome to Lumio'}).count(),0)
    await page.getByRole('button',{name:'Quick tour',exact:true}).click()
    await page.getByRole('heading',{name:'Welcome to Lumio'}).waitFor()
    await page.getByRole('button',{name:'Skip tour',exact:true}).click()
    assert.ok(await page.getByRole('navigation',{name:'Sidebar'}).getByRole('button',{name:'Quick tour',exact:true}).evaluate(element=>element===document.activeElement))
    await page.getByRole('heading',{name:'Review the programme essay',exact:true}).waitFor()
    await page.getByRole('button',{name:'Continue my application',exact:true}).click()
    assert.deepEqual(await page.evaluate(()=>window.opened),[[app.application_id,'essay-id']])
  },{applications:[app]})
})

test('returning Home presents one next action before optional roadmap detail at phone width',async()=>{
  const app=application({tasks:[{kind:'requirement',requirement_id:'transcript',text:'Supply your transcript'}]})
  await inHome(async({page})=>{
    const action=page.getByRole('heading',{name:'Supply your transcript',exact:true})
    await action.waitFor()
    const route=page.getByRole('region',{name:'Your route'})
    assert.ok(await action.evaluate((element)=>Boolean(element.compareDocumentPosition(document.querySelector('[aria-label="Your route"]'))&Node.DOCUMENT_POSITION_FOLLOWING)))
    assert.equal(await page.getByText('Supply your transcript',{exact:true}).count(),1)
    assert.equal(await page.getByText('One step at a time',{exact:true}).count(),0)
    assert.equal(await page.getByText('Good evening',{exact:false}).count(),0)
    assert.equal(await page.getByRole('button',{name:'Quick tour',exact:true}).count(),1,'Only sidebar replay remains')
    const checklist=page.getByRole('region',{name:'Current step checklist'})
    assert.equal(await checklist.isVisible(),true);assert.equal(await checklist.locator('details').count(),0);assert.ok(await checklist.locator('ul > li > button').count()>0)
    await route.getByRole('button',{name:/Build profile/}).click();await checklist.getByRole('heading',{name:'Build profile',exact:true}).waitFor();assert.equal(await checklist.isVisible(),true);assert.equal(await action.innerText(),'Supply your transcript');await route.getByRole('button',{name:/Build profile/}).press('Enter');assert.equal(await route.getByRole('button',{name:/Build profile/}).getAttribute('aria-pressed'),'true');await page.getByRole('button',{name:'Continue my application',exact:true}).click();assert.deepEqual(await page.evaluate(()=>window.opened),[[app.application_id,'transcript']])
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  },{applications:[app],width:320})
})


test('an empty profile never makes an existing application a first visit',async()=>{
  const app=application({tasks:[{kind:'requirement',requirement_id:'essay',text:'Prepare the named essay'}]})
  await inHome(async({page})=>{
    await page.getByRole('heading',{name:'Prepare the named essay',exact:true}).waitFor()
    assert.equal(await page.getByText('First visit starters',{exact:true}).count(),0)
    assert.equal(await page.getByRole('heading',{name:'Welcome to Lumio',exact:true}).count(),0)
  },{applications:[app],introduction:true})
})

for (const size of [0,6,7,8]) test(`Plan counts all ${size} requirements before showing a preview`,async()=>{
  const requirements=Array.from({length:size},(_,i)=>({requirement_id:String(i),text:'Requirement '+(i+1),complete:i<6}))
  const app=application({stage:'prepare',requirements})
  await inHome(async({page})=>{
    await page.getByRole('button',{name:/Plan applications/}).click()
    const list=page.getByRole('region',{name:'Current step checklist'})
    if(!size){
      await list.getByRole('button',{name:'Open the application',exact:true}).waitFor();await list.getByRole('button',{name:'Record each deadline',exact:true}).click();assert.deepEqual(await page.evaluate(()=>window.actions),[['deadline',app.application_id]])
      assert.equal(await list.getByRole('img').getAttribute('aria-label'),'33%')
      return
    }
    await list.getByText(`6 of ${size}`,{exact:true}).waitFor()
    assert.equal(await list.getByRole('img').getAttribute('aria-label'),Math.round(600/size)+'%')
    assert.equal(await list.getByRole('listitem').count(),6)
    if(size>6){
      assert.equal(await list.getByRole('listitem').first().innerText(),'Requirement 7')
      await list.getByRole('button',{name:/Show all/}).click()
      assert.equal(await list.getByRole('listitem').count(),size)
    }
  },{applications:[app],width:375})
})

for(const [period,english,chinese] of [['month','Per month','每月'],['year','Per year','每年'],['total','Entire programme','整个课程']]){
  for(const [lang,label] of [['en',english],['zh-CN',chinese]])test(`Home retains budget period ${period} in ${lang}`,async()=>{
    await inHome(async({page})=>{
      await page.getByRole('button',{name:lang==='en'?/Funding/:/资助/}).first().click()
      await page.getByText('2500 CNY '+label).first().waitFor()
      assert.equal(await page.getByText('2500 CNY '+label,{exact:true}).count(),1);await page.getByRole('region',{name:lang==='en'?'Current step checklist':'当前步骤清单'}).getByRole('button',{name:lang==='en'?/Review budget/:/核对预算/}).click();assert.deepEqual(await page.evaluate(()=>window.actions),[['budget']])
    },{budget:{amount:'2500',currency:'CNY',period},lang})
  })
}

test('an award due today outranks a later document while a submitted application retains only its follow-up',async()=>{
  const later=application({stage:'prepare',tasks:[{kind:'requirement',text:'Later document',requirement_id:'doc'}]})
  const award=application({stage:'submit',application_id:'award',application_kind:'scholarship',tasks:[{kind:'submission_review',text:'Check the award today',requirement_id:null}]})
  const waiting=application({stage:'waiting',application_id:'sent',tasks:[],follow_up_at:'2027-01-01'})
  await inHome(async({page})=>{
    await page.getByRole('heading',{name:'Check the award today'}).waitFor()
    const dates=page.getByRole('region',{name:'Application attention and dates'})
    assert.equal(await dates.getByText(/Overdue/).count(),0)
    await dates.getByText(/Personal follow-up.*January 1/).waitFor()
    await page.getByRole('button',{name:'Continue my application'}).click()
    assert.deepEqual(await page.evaluate(()=>window.opened),[['award',undefined]])
  },{applications:[later,award,waiting],plans:[plan(later,{deadline:'2027-04-20T12:00:00Z'}),plan(award,{deadline:'2026-12-12T15:00:00Z'}),plan(waiting,{deadline:'2026-11-01T10:00:00Z'})]})
})

for (const [lang,width] of [['en',390],['zh-CN',1440]]) {
  const en=lang==='en'
  test('The selected application owns Continue and an earlier unverified date stays visible in '+lang,async()=>{
    const first=application({
      target:{...application().target,institution:'Manchester'},
      tasks:[{kind:'requirement',requirement_id:'essay',text:'Manchester essay'}],
    })
    const selected=application({
      application_id:'hku',target:{...first.target,institution:'HKU'},
      tasks:[{kind:'requirement',requirement_id:'grades',text:'HKU transcript'}],
    })
    const plans=[
      plan(first,{deadline:'2027-02-03T12:00:00Z',deadline_timezone:'UTC'}),
      plan(selected,{deadline:'2026-12-13T09:00:00+08:00',deadline_timezone:'Asia/Hong_Kong',deadline_source_needs_review:true}),
    ]
    await inHome(async({page})=>{
      const selector=page.getByRole('combobox',{name:en?'Active application':'当前申请',exact:true})
      await page.getByRole('button',{name:en?/Verify date.*December 13/:/待核实日期.*12月13日/}).click()
      const dates=page.getByRole('region',{name:en?'Application attention and dates':'申请提醒和日期'})
      assert.ok(await dates.evaluate(element=>document.activeElement===element))
      const firstDate=dates.getByRole('listitem').first()
      assert.match(await firstDate.innerText(),/HKU/)
      assert.match(await firstDate.innerText(),en?/needs source review/:/需核对申请日期来源/)
      assert.match(await firstDate.innerText(),/09:00 \(Asia\/Hong_Kong\)/)
      const comparison=page.getByRole('region',{name:en?'Saved comparison dates':'已保存的比较日期'})
      await comparison.waitFor()
      assert.ok((await dates.boundingBox()).y<(await comparison.boundingBox()).y)
      assert.equal(await selector.inputValue(),first.application_id)
      await selector.selectOption('hku')
      await page.getByRole('heading',{name:'HKU transcript',exact:true}).waitFor()
      await page.getByRole('button',{name:en?'Continue my application':'继续申请',exact:true}).click()
      await page.getByRole('button',{name:en?/Also check.*Manchester essay/:/另需核对.*Manchester essay/}).click()
      assert.deepEqual(await page.evaluate(()=>window.opened),[['hku','grades'],[first.application_id,'essay']])
    },{applications:[first,selected],plans,comparisonCount:1,width,lang})
  })

  test('Knowledge library distinguishes empty, loading and failed document reads in '+lang,async()=>{
    await inHome(async({page,mount})=>{
      const knowledge=page.getByRole('region',{name:en?'Knowledge library':'资料库'})
      const zero=en?/0 documents/:/文档 0 份/
      await knowledge.getByRole('button',{name:en?'Documents':'文档',exact:true}).waitFor();assert.equal(await knowledge.getByText(zero).count(),0)
      await mount({recordsLoaded:false})
      await knowledge.getByText(en?/Loading documents/:/正在读取文档/).waitFor()
      assert.doesNotMatch(await knowledge.innerText(),zero)
      await mount({recordsReadError:true,documents:[{}]})
      await knowledge.getByText(en?/Documents unavailable/:/无法读取文档/).waitFor()
      assert.doesNotMatch(await knowledge.innerText(),en?/\d+ documents?/:/文档 \d+ 份/)
      await mount({documents:[{}]})
      await knowledge.getByText(en?/1 document$/:/文档 1 份/).waitFor()
    },{width,lang})
  })
}
