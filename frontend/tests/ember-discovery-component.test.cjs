const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const F = require('./navigation-catalogue-fixture.cjs')
const C = require('./catalogue-content-fixture.cjs')

const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const {additionalFundingNote,DeadlineScope} = require('../components/discovery-opportunities.tsx')
  const {UniversityDetail} = require('../components/discovery-workspace.tsx')
  const {PenUniversities} = require('../components/pen-universities.tsx')
  const {ScholarshipFundingDiscovery} = require('../components/scholarship-funding-discovery.tsx')
  const {ScholarshipContent} = require('../components/scholarship-content.tsx')
  const {ChineseDisplayProvider} = require('../lib/chinese-display.tsx')
  const {FundingDraftProvider} = require('../components/funding-draft.tsx')
  const root = createRoot(document.getElementById('root'))
  window.mount = (kind, props) => {
    if(kind==='zh' || props.zh)document.documentElement.lang='zh-CN'
    const model={entries:props.entries||[],schoolSaves:{isSaved:()=>false,busy:()=>false},comparison:{entries:[],unavailable:0},navigation:{openOpportunity(){}}}
    const component=kind==='university' ? React.createElement(UniversityDetail,{university:props.university,model,workspace:{connection:{mode:'fixture'}},onPrepare(){}})
      :kind==='cards' ? React.createElement(PenUniversities,{...props,update(){},onOpenUniversity(){},renderBookmark(){return null},onRetry(){},pagination:{offset:0,limit:24,go(){}}})
      :kind==='scope' ? React.createElement('div',null,React.createElement(DeadlineScope,{scope:props.scope}),additionalFundingNote(props.item))
      :kind==='zh'||kind==='en' ? React.createElement(ScholarshipContent,props)
      :React.createElement(ScholarshipFundingDiscovery,props)
    root.render(React.createElement(FundingDraftProvider,null,props.translate
      ? React.createElement(ChineseDisplayProvider,{connection:{local_translation:true}},component)
      : component))
  }
`, path.join(__dirname, 'ember-discovery-entry.cjs'))

async function scenario(run) {
  const browser = await chromium.launch({headless:true})
  const requests=[],errors=[]
  try {
    const page=await browser.newPage({viewport:{width:390,height:844}})
    page.setDefaultTimeout(5000)
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',route=>{
      const request=route.request(),url=new URL(request.url())
      requests.push({method:request.method(),path:url.pathname,params:Object.fromEntries(url.searchParams)})
      const ok=data=>route.fulfill({json:{ok:true,data}})
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><body><div id="root"></div></body></html>'})
      if(url.pathname==='/api/bootstrap')return ok({csrf:'synthetic',mode:'fixture',route:'fixture'})
      if(url.pathname==='/api/catalogue/explore')return ok({items:[{university:F.institution,matching_programmes:[],matching_programme_count:0,programme_contributed_match:false}],total:1,limit:100,offset:0,facets:{degrees:['master'],subjects:[]}})
      if(url.pathname.endsWith('/programme-directory'))return ok({sources:[{key:'official',label:'Official directory',url:'https://school.example.invalid/list',coverage:'complete',checked_on:'2026-12-01',scope:'Synthetic directory',audience:'general'}],programmes:[{name:'BSc New Course',level:'bachelor',unit:null,languages:[],source_key:'official',url:'https://school.example.invalid/course'}]})
      if(url.pathname.endsWith('/scholarship-directory'))return ok({sources:[],awards:[],checked_on:'2026-12-01'})
      if(url.pathname.startsWith('/api/catalogue/universities/'))return ok({university_id:F.institution.university_id,enrichment:C.enrichment,enrichment_status:'available'})
      if(url.pathname.startsWith('/universities/gallery/tideline/'))return route.fulfill({
        contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="50" height="40"/>',
      })
      return route.abort()
    })
    await page.goto('https://ember-discovery.example.invalid/')
    await page.addStyleTag({content:bundle.css})
    await page.addScriptTag({content:bundle.script})
    await run(page,requests)
    assert.deepEqual(errors,[])
    assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
  } finally {await browser.close()}
}

test('campus overview opens programme choices without footer links and explains the programme union', {timeout:30000},async()=>scenario(async page=>{
  await page.evaluate(props=>window.mount('university',props),{university:F.institution,entries:[F.degree]})
  const overview = page.getByRole('button', {name:'Overview', exact:true})
  await overview.waitFor()
  assert.equal(await overview.getAttribute('aria-pressed'), 'true')
  await page.getByRole('button', {name:'View programmes', exact:true}).click()
  await page.getByRole('button', {name:'Programmes', exact:true}).and(page.locator(':focus')).waitFor()
  await page.getByRole('link',{name:'BSc New Course'}).waitFor()
  assert.equal(await page.getByText('1 Synthetic Campus Road',{exact:true}).isVisible(),false)
  await page.getByText('2 programmes: 1 from the official directory and 1 additional indexed programme.',{exact:true}).waitFor()
  assert.equal(await page.locator('summary').filter({hasText:/About the university|Photo credits/}).count(),0)
  assert.equal(await page.getByText('On campus',{exact:true}).count(),0)
  const info=page.getByRole('button',{name:'University information'})
  await info.press('Enter')
  await page.getByRole('dialog').getByText('1 Synthetic Campus Road',{exact:true}).waitFor()
  await page.keyboard.press('Escape')
  await info.and(page.locator(':focus')).waitFor()
  assert.equal(await page.getByText('1 Synthetic Campus Road',{exact:true}).isVisible(),false)
}))

for (const zh of [false, true]) test(`campus gallery, admission sources and fee context in ${zh ? 'Chinese' : 'English'}`, {timeout:30000}, async () => scenario(async (page, requests) => {
  await page.evaluate(props => window.mount('university', props), {university:F.institution, entries:[F.degree], zh})
  const button = (en, cn) => page.getByRole('button', {name:zh ? cn : en, exact:true})
  const hero = page.locator('.university-profile > div:first-child > figure')
  await hero.getByRole('img', {name:'Synthetic campus courtyard 1'}).waitFor()
  const next = button('Next campus photo', '下一张校园照片')
  await next.press('Enter')
  await hero.getByRole('img', {name:'Synthetic campus courtyard 2'}).waitFor()
  await page.getByText('2 / 2', {exact:true}).waitFor()
  assert.equal(await hero.locator('summary').count(),0)
  await button('University information','学校信息').press('Enter')
  const gallery=page.getByRole('dialog')
  await gallery.locator('figure summary').nth(1).press('Enter')
  await gallery.getByText('Fixture photographer 2', {exact:false}).waitFor()
  await page.keyboard.press('Escape')
  await next.click()
  await hero.getByRole('img', {name:'Synthetic campus courtyard 1'}).waitFor()
  await button('Previous campus photo', '上一张校园照片').click()
  await page.getByText('2 / 2', {exact:true}).waitFor()
  await button('Check costs', '查看费用').click()
  await button('Costs & funding', '费用与资助').and(page.locator(':focus')).waitFor()
  await page.locator('#campus-scholarships').getByText(/GBP 12345/).waitFor()
  await button('Admissions', '招生').click()
  const source = page.locator('#campus-admissions').getByRole('link', {name:zh ? '招生' : 'Admissions'})
  assert.equal(await source.getAttribute('href'), C.enrichment.facts.find(item => item.field==='admissions_url').value)
  await button('Overview', '概览').click()
  await page.getByText('2 / 2', {exact:true}).waitFor()
  assert.equal(requests.some(request => request.path.includes('never-hotlink')), false)
  assert.equal(requests.filter(request => request.path.endsWith('/programme-directory')).length, 1)
}))

test('university cards count the directory and additional indexed routes together', {timeout:30000},async()=>scenario(async page=>{
  await page.evaluate(props=>window.mount('cards',props),{matches:[{university:{...F.institution,programme_count:1,programme_directory_count:123},matching_programmes:[],matching_programme_count:124,programme_contributed_match:false}],entries:[],view:{degree:'',country:'',subject:'',language:'',query:'',intake:'',limit:24},countries:[],intent:null,loading:false,error:false})
  await page.getByText('124 programmes',{exact:true}).first().waitFor()
  assert.equal(await page.getByText('123 programmes',{exact:true}).count(),0)
  await page.getByRole('button',{name:'Filters',exact:true}).click()
  await page.getByRole('button',{name:'Show 1 result',exact:true}).click()
  assert.equal(await page.locator('#university-results').evaluate(element=>element===document.activeElement),true)
}))

test('scholarship affordability uses destination and explicit programme degree without eagerly reading candidates', {timeout:30000},async()=>scenario(async(page,requests)=>{
  await page.evaluate(()=>window.mount('funding',{countries:['Finland'],entries:[],intent:null}))
  const open=page.locator('summary').filter({hasText:'Find an affordable route'})
  await open.waitFor()
  assert.equal(requests.filter(request=>request.path==='/api/catalogue/explore').length,0)
  await open.press('Enter')
  await page.getByLabel('Maximum out of pocket',{exact:true}).fill('30000')
  await Promise.all([page.waitForResponse(response=>new URL(response.url()).searchParams.get('degree')==='master'),page.getByLabel('Degree for funding comparison',{exact:true}).selectOption('master')])
  const last=requests.filter(request=>request.path==='/api/catalogue/explore').at(-1)
  assert.equal(last.params.country,'Finland')
  assert.equal(last.params.degree,'master')
  assert.equal(last.params.tab,'universities')
  await open.click()
  await open.click()
  assert.equal(await page.getByLabel('Maximum out of pocket',{exact:true}).inputValue(),'30000')
}))

test('untranslated eligibility keeps a localized explanation and readable original on demand', {timeout:30000},async()=>scenario(async page=>{
  await page.evaluate(detail=>window.mount('zh',{detail}),{...C.detail,reviewed_facts:{eligibility:'Only applicants with a research degree qualify.'}})
  await page.getByText('译文暂未提供，请查看原文核实。',{exact:true}).first().waitFor()
  assert.equal(await page.getByText('Only applicants with a research degree qualify.',{exact:true}).isVisible(),false)
  await page.getByRole('button',{name:'查看来源原文',exact:true}).last().press('Enter')
  await page.getByText('Only applicants with a research degree qualify.',{exact:true}).waitFor()
}))

test('a translated scholarship criterion keeps its exact source accessible by keyboard', {timeout:30000},async()=>scenario(async page=>{
  const criterion='Only applicants with a research degree qualify.'
  await page.route('**/api/display/chinese',async route=>{
    const {texts}=route.request().postDataJSON()
    assert.equal(route.request().method(),'POST')
    await route.fulfill({json:{ok:true,data:texts.map(value=>value===criterion?'仅限持有研究型学位的申请者。':value)}})
  })
  await page.evaluate(detail=>window.mount('zh',{detail,translate:true}),{...C.detail,reviewed_facts:{eligibility:criterion}})
  const label=page.getByText('仅限持有研究型学位的申请者。（参考译文）',{exact:true})
  await label.waitFor()
  const toggle=label.locator('..').getByRole('button',{name:'查看来源原文',exact:true})
  await toggle.press('Enter')
  const source=page.getByText(criterion,{exact:true})
  await source.waitFor()
  await label.locator('..').getByRole('button',{name:'收起来源原文',exact:true}).press('Enter')
  assert.ok(await source.isHidden())
  assert.ok(await label.isVisible())
}))

test('Chinese award status remains readable without a translation service', {timeout:30000},async()=>scenario(async page=>{
  await page.evaluate(detail=>window.mount('zh',{detail}),{...C.detail,call_status:'published_deadline_not_passed_open_status_not_independently_confirmed'})
  await page.getByText('来源状态: 公布的截止日期尚未到，是否开放申请仍待核实',{exact:true}).waitFor()
  assert.equal(await page.getByText(/Published deadline not passed/).count(),0)
}))

test('award detail skips only repeated funding notes and preserves the complete source scope', {timeout:30000},async()=>scenario(async page=>{
  const scope='Master’s and PhD only. UCAS is outside this 985/211 institution set.'
  const item={catalogue:{funding_note:'Tuition waiver. Verify the call.'},scholarship:{benefits:[{description:'Tuition waiver.'}],note:'Verify the call.'}}
  await page.evaluate(props=>window.mount('scope',props),{item,scope})
  await page.getByText('Master’s and PhD only.',{exact:true}).waitFor()
  assert.ok(await page.getByText(/Tuition waiver/).count()===0)
  const coverage=page.getByText(/UCAS is outside/)
  assert.ok(await coverage.isHidden())
  await page.getByText('Catalogue coverage',{exact:true}).press('Enter')
  await coverage.waitFor()
  item.catalogue.funding_note+=' Separate nomination required.'
  await page.evaluate(props=>window.mount('scope',props),{item,scope})
  await page.getByText(/Separate nomination required/).waitFor()
}))

test('mobile award detail explains the listed amount and dates without audit notes in either language', {timeout:30000},async()=>scenario(async page=>{
  const scope='Exact per-award URL and h1 title. Value comes only from the labelled Value field, never from donor/endowment amounts in background prose. Individual restrictions and published application dates retained.'
  const call_status='published_deadline_not_passed_open_status_not_independently_confirmed'
  const detail={...C.detail,title:'Southern Hearing Charitable Trust Scholarship',scope_note:scope,call_status,
    reviewed_facts:{scope,call_status,application_open:'1 September 2026',application_open_iso:'2026-09-01',application_deadline:'20 December 2026',application_deadline_iso:'2026-12-20'}}
  for(const lang of ['en','zh']){
    await page.evaluate(({lang,detail})=>window.mount(lang,{detail}),{lang,detail})
    await page.getByText(lang==='en'?/award amount and who can apply/:/资助金额和申请资格/).waitFor()
    const text=await page.locator('#root').textContent()
    assert.match(text,lang==='en'?/Confirm that applications are open/:/是否开放申请仍待核实/)
    assert.doesNotMatch(text,/donor’s total|捐赠总额|Current application round not verified|当前申请轮次待核实/)
    assert.doesNotMatch(text,/per-award URL|h1 title|labelled Value field|Published deadline not passed|_confirmed|deadline iso|open iso/i)
    await page.getByText(lang==='en'?'Application dates':'申请日期',{exact:true}).click()
    await page.getByText(lang==='en'?'1 September 2026':'2026-09-01',{exact:true}).waitFor()
    await page.getByText(lang==='en'?'20 December 2026':'2026-12-20',{exact:true}).waitFor()
    await page.getByText(lang==='en'?'Application dates':'申请日期',{exact:true}).click()
  }
  await page.evaluate(detail=>window.mount('zh',{detail,closesOn:'2001-01-01'}),detail)
  await page.getByText('来源状态: 已过所列截止日期。',{exact:true}).waitFor()
  assert.equal(await page.getByText(/尚未到/).count(),0)
}))
