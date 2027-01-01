const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const F = require('./navigation-catalogue-fixture.cjs')

const listingURL = 'https://official-directory.example.invalid/courses'
const exactURL = 'https://official-directory.example.invalid/programmes/tidal-science'
const title = 'Tidal Science and Technology'
const otherTitle = 'Environmental Sensing'
const source = {key:'programmes',url:listingURL,label:'Official courses',checked_on:'2026-12-12',coverage:'partial',scope:'General course directory; current intake and international eligibility are not established.',audience:'general'}
const programme = name => ({name,level:'master',languages:['English'],unit:null,url:null,source_key:source.key,applicant_scope:'not_listed_for_international',admissions_note:'Current international entry requires verification.'})
const university = {...F.institution,university_id:'directory-school',name:'Directory School',coverage_status:'institution_directory',evidence:[]}
const sharedTitle = 'Astronomy and Astrophysics (PhD/MPhil)'
const sharedURL = 'https://official-directory.example.invalid/programmes/astronomy'
const programmes = [
  programme(title), programme(otherTitle),
  {...programme(sharedTitle),url:sharedURL},
  {...programme(sharedTitle),url:sharedURL,level:'phd'},
  {...programme(sharedTitle),url:sharedURL,additional_levels:['phd']},
  {...programme(sharedTitle),url:sharedURL,campus:'South Campus'},
]
const matching = programmes.map(row=>({...row,levels:[row.level,...(row.additional_levels??[])],
  source_url:listingURL,source_scope:source.scope,checked_on:source.checked_on,opportunity_id:null}))

const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const {UniversityDetail} = require('../components/discovery-workspace.tsx')
  const {PreparationPanel} = require('../components/connected-workspace.tsx')
  const root = createRoot(document.getElementById('root'))
  window.mount = (university, matches, preview, entries) => {
    window.calls=[]
    const record=(operation,args)=>window.calls.push({operation,args})
    const model={entries,schoolSaves:{isSaved:()=>false,busy:()=>false},comparison:{entries:[],unavailable:0},
      navigation:{openOpportunity:(...args)=>record('openOpportunity',args)}}
    const workspace={chat:{title:'Synthetic preparation conversation',route:'fixture',cloud_consent:false,workflows:[],workflow_summary:null,preparation:null},
      connection:{mode:'fixture'},research:{jobs:[]},canCreateChat:true,busy:false,uncertain:false,pendingTurn:false,chatControlBusy:false,
      enqueueResearch:(...args)=>record('enqueueResearch',args),newChat:()=>record('newChat',[]),action:(...args)=>record('action',args)}
    window.mountPreset=preset=>root.render(React.createElement(PreparationPanel,{workspace,preset,openApplication(){}}))
    root.render(React.createElement(UniversityDetail,{university,model,workspace,onPrepare:()=>record('openApplication',[]),
      featuredMatch:preview?{university,matching_programmes:matches.slice(0,1),matching_programme_count:1,programme_contributed_match:true}:undefined}))
  }
`, path.join(__dirname,'directory-preparation-entry.cjs'))

async function scenario(preview, run, {entries=[],expectedCalls=[]}={}) {
  const browser = await chromium.launch({headless:true})
  const requests=[], errors=[]
  try {
    const page = await browser.newPage({viewport:{width:390,height:844}})
    page.setDefaultTimeout(5000)
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',route=>{
      const request=route.request(),url=new URL(request.url())
      requests.push({method:request.method(),url:url.href})
      const ok=data=>route.fulfill({json:{ok:true,data}})
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><body><div id="root"></div></body></html>'})
      if(url.pathname==='/api/bootstrap')return ok({csrf:'synthetic',mode:'fixture',route:'fixture'})
      if(url.pathname.endsWith('/programme-directory'))return ok({sources:[source],programmes})
      if(url.pathname.endsWith('/scholarship-directory'))return ok({checked_on:'2026-12-12',sources:[],awards:[],details:[]})
      if(url.pathname==='/api/catalogue/universities/directory-school')return ok({university_id:university.university_id,enrichment:null,enrichment_status:'not_indexed'})
      if(url.pathname==='/illustrations/world-land.svg')return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg"/>'})
      throw new Error('Unexpected synthetic request: '+request.method()+' '+url.href)
    })
    await page.goto('https://directory-preparation-test.example.invalid/')
    await page.addStyleTag({content:bundle.css})
    await page.addScriptTag({content:bundle.script})
    await page.evaluate(({university,matching,preview,entries})=>window.mount(university,matching,preview,entries),{university,matching,preview,entries})
    const rows=page.locator('[data-programme-row]')
    await rows.getByText(otherTitle,{exact:true}).waitFor()
    assert.equal(await rows.count(),programmes.length)
    assert.equal(await page.getByRole('button',{name:/^Prepare from source:/}).count(),0)
    for (const summary of await rows.locator(':scope > details > summary').all()) await summary.press('Enter')
    await run(page)
    assert.deepEqual(await page.evaluate(()=>window.calls),expectedCalls,'only explicitly confirmed research may be dispatched')
    assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
    assert.deepEqual(requests.filter(request=>request.url.startsWith('https://official-directory.example.invalid/')),[],'review does not fetch the source')
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
}

for(const preview of [true,false])test(`directory ${preview?'matching preview':'full listing'} prepares a populated review form without dispatch`,{timeout:30000},async()=>scenario(preview,async page=>{
  const button=page.getByRole('button',{name:`Prepare from source: ${title}`,exact:true})
  await button.waitFor()
  const external=page.getByRole('link',{name:new RegExp(title)}).first()
  assert.equal(await external.getAttribute('href'),listingURL)
  await button.press('Enter')
  const form=page.getByRole('region',{name:'Prepare a programme application',exact:true})
  const url=form.getByRole('textbox',{name:'Official programme link',exact:true})
  const intake=form.getByRole('textbox',{name:'Intake',exact:true})
  const research=form.getByRole('button',{name:'Research programme requirements'})
  const confirmation=form.getByRole('checkbox',{name:'I checked that this link is the exact official programme page and that it matches my requested intake.'})
  await intake.waitFor()
  assert.equal(await url.inputValue(),listingURL)
  assert.equal(await url.getAttribute('readonly'),null)
  assert.equal(await intake.inputValue(),'','directory handoff never supplies a guessed intake')
  assert.equal(await intake.getAttribute('required'),'')
  assert.equal(await intake.evaluate(input=>document.activeElement===input),true)
  assert.match(await form.innerText(),new RegExp(`Listed programme \\(local context\\): ${title}`))
  assert.match(await form.innerText(),/Only the source URL, intake and provisional setting are sent for research/)
  assert.match(await form.innerText(),/Not listed for international admission/)
  assert.equal(await research.isDisabled(),true)
  await url.fill('ftp://official-directory.example.invalid/course')
  await intake.fill('September 2028')
  await confirmation.check()
  assert.equal(await url.evaluate(input=>input.checkValidity()),false)
  await research.click()
  assert.deepEqual(await page.evaluate(()=>window.calls),[])
  await url.fill(exactURL)
  await intake.fill(' ')
  await confirmation.check()
  assert.equal(await intake.evaluate(input=>input.checkValidity()),false)
  await research.click()
  assert.deepEqual(await page.evaluate(()=>window.calls),[])
  await intake.fill('September 2028')
  await confirmation.check()
  assert.equal(await research.isEnabled(),true)
  await intake.fill('September 2029')
  assert.equal(await confirmation.isChecked(),false)
  assert.equal(await research.isDisabled(),true)
  await confirmation.check()
  await url.fill(exactURL+'-revised')
  assert.equal(await confirmation.isChecked(),false)
  await intake.fill('September 2028')
  await page.getByRole('button',{name:'Cancel programme preparation',exact:true}).click()
  assert.equal(await button.evaluate(button=>document.activeElement===button),true)
  await button.click()
  assert.equal(await url.inputValue(),exactURL+'-revised','reopening retains the applicant-reviewed exact source')
  assert.equal(await intake.inputValue(),'September 2028')
  assert.equal(await confirmation.isChecked(),false,'reopening requires a fresh source confirmation')
  if(!preview) {
    await page.getByRole('button',{name:'Cancel programme preparation',exact:true}).click()
    await page.getByRole('button',{name:`Prepare from source: ${otherTitle}`,exact:true}).click()
    assert.equal(await intake.inputValue(),'','a different title sharing the directory URL has its own draft')
    assert.equal(await url.inputValue(),listingURL)
    assert.match(await form.innerText(),new RegExp(otherTitle))
    assert.doesNotMatch(await form.innerText(),new RegExp(title))
  }
}))

const reviewedURL=sharedURL+'-mphil'
for(const preview of [true,false])test(`directory ${preview?'matching preview':'full listing'} isolates identical programme links by qualification`,{timeout:30000},async()=>scenario(preview,async page=>{
  const options=page.getByRole('button',{name:`Prepare from source: ${sharedTitle}`,exact:true})
  await options.first().click()
  const form=page.getByRole('region',{name:'Prepare a programme application',exact:true})
  const url=form.getByRole('textbox',{name:'Official programme link',exact:true})
  const intake=form.getByRole('textbox',{name:'Intake',exact:true})
  const research=form.getByRole('button',{name:'Research programme requirements'})
  const confirmation=form.getByRole('checkbox')
  await url.fill(reviewedURL)
  await intake.fill('September 2028')
  await confirmation.check()
  assert.equal(await research.isEnabled(),true)

  for(const [index,degree] of [[1,'PhD'],[2,'Master’s / PhD'],[3,'Master’s · South Campus']]) {
    await options.nth(index).click()
    assert.equal(await confirmation.isChecked(),false,'confirmation belongs only to the selected qualification')
    assert.equal(await research.isDisabled(),true)
    assert.equal(await url.inputValue(),sharedURL)
    assert.equal(await intake.inputValue(),'')
    assert.ok((await form.innerText()).includes(`${sharedTitle} · ${degree}`))
    await intake.fill('January 2029')
    await confirmation.check()
  }

  await options.first().click()
  assert.equal(await url.inputValue(),reviewedURL)
  assert.equal(await intake.inputValue(),'September 2028')
  assert.equal(await confirmation.isChecked(),false)
  assert.equal(await research.isDisabled(),true)
  assert.deepEqual(await page.evaluate(()=>window.calls),[])
  await confirmation.check()
  await research.click()
},{expectedCalls:[
  {operation:'enqueueResearch',args:[{source_url:reviewedURL,intake:'September 2028',allow_provisional:false},undefined]},
]}))

test('an indexed master’s route never replaces a PhD or combined listing with the same title and URL',{timeout:30000},async()=>scenario(false,async page=>{
  await page.getByRole('button',{name:`Prepare from source: ${title}`,exact:true}).waitFor()
  const indexed=page.getByRole('button',{name:sharedTitle,exact:true})
  assert.equal(await indexed.count(),1)
  assert.match(await indexed.locator('xpath=ancestor::li[1]').innerText(),/Master’s/)
  const unindexed=page.getByRole('button',{name:`Prepare from source: ${sharedTitle}`,exact:true})
  assert.equal(await unindexed.count(),3)
  await unindexed.first().click()
  const form=page.getByRole('region',{name:'Prepare a programme application',exact:true})
  assert.ok((await form.innerText()).includes(`${sharedTitle} · PhD`))
},{entries:[{...F.degree,university_id:university.university_id,name:sharedTitle,target:{...F.degree.target,campus:null,programme:sharedTitle,candidate_url:sharedURL}}]}))

test('curated programme preset retains its immutable official source when a saved draft contains another URL',{timeout:30000},async()=>scenario(false,async page=>{
  await page.getByRole('button',{name:`Prepare from source: ${title}`,exact:true}).waitFor()
  await page.evaluate(exactURL=>{
    const preset={source_url:exactURL,intake:'September 2027',opportunity_id:'indexed-route'}
    sessionStorage.setItem(`lumio-preparation:${preset.opportunity_id}:${preset.source_url}`,JSON.stringify({url:'https://different.example.invalid/course',intake:'September 2028',provisional:false}))
    window.mountPreset(preset)
  },exactURL)
  const form=page.getByRole('region',{name:'Prepare a programme application',exact:true})
  const url=form.getByRole('textbox',{name:'Official programme link',exact:true})
  await url.waitFor()
  assert.equal(await url.getAttribute('readonly'),'')
  assert.equal(await url.inputValue(),exactURL)
  assert.equal(await form.getByRole('textbox',{name:'Intake',exact:true}).inputValue(),'September 2028')
}))
