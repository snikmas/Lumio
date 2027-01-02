const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {universityPhotoCredits} = require('../lib/university-media.ts')
const F = require('./navigation-catalogue-fixture.cjs')
const {assertPreviewReady} = require('./review-preview.cjs')
const origin = process.env.JINGDONG_QA_URL
const options = {skip: !origin, timeout: 90_000}
const output = process.env.LUMIO_SCREENSHOT_DIR
const knownId = '63aeb941-3434-54bd-9add-4cd60040b76b'
F.institution.university_id = knownId
F.institution.name = 'The University of Manchester'
for (const item of [F.degree, F.second, F.third, F.fourth, F.award]) {
  item.university_id = knownId
  item.target.institution = F.institution.name
}
const source = {key:'course-list', url:'https://example.edu/courses', label:'University course catalogue',
  audience:'general', checked_on:'2026-11-27', coverage:'partial', scope:'Clinical psychology uses a separate admissions route.', international_admissions:{url:'https://example.edu/international',scope:'International postgraduate admissions guidance.'}}
const programmes = {sources:[source], programmes:[
  {name:F.degree.name, url:F.degree.target.candidate_url, campus:F.degree.target.campus, level:'master', unit:'Engineering', languages:['English'], source_key:source.key},
  {name:'Coastal systems major', url:null, level:'bachelor', unit:'Undergraduate majors', languages:['English'], source_key:source.key},
]}
function applications() {
  const [north,east]=structuredClone([F.firstApplication,F.secondApplication])
  Object.assign(north.application.draft.target,{institution:'Northbridge',programme:'MSc Data Science'})
  north.journey={...F.journeyRecord(north),stage:'waiting',submission:{state:'institution_acknowledged',receipt:'Synthetic acknowledgement NB-41',recorded_at:F.checkedAt}}
  Object.assign(east.application.draft.target,{institution:'Eastport',programme:'MSc Computing'})
  east.application.draft.requirements=['Degree certificate','English test result','Transcript'].map((text,i)=>({requirement_id:`2a5be909-18bc-4773-8c62-00000000060${i}`,text,evidence_ids:[],evidence_state:'supported'}))
  east.journey=F.journeyRecord(east)
  east.journey.requirements.slice(0,2).forEach(r=>{r.complete=true})
  east.journey.tasks=east.journey.tasks.slice(2)
  return [north,east]
}
async function visit(run,{empty=false}={}) {
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/)
  assertPreviewReady(origin)
  const browser=await chromium.launch({headless:true})
  try {
    const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce',serviceWorkers:'block'})
    await context.addInitScript(()=>{if(!localStorage.getItem('lumio-language'))localStorage.setItem('lumio-language','en')})
    const fixture=F.workspaceFixture({applications:empty?[]:applications(),bookmarks:empty?[]:[F.degree,F.second,F.award],programmeDirectories:{[knownId]:programmes}})
    await context.route('**/*',route=>{
      const u=new URL(route.request().url())
      if(u.origin!==origin) return route.abort()
      return u.pathname.startsWith('/api/')?fixture.handle(route):route.continue()
    })
    const page=await context.newPage();page.setDefaultTimeout(12000)
    const errors=[];page.on('pageerror',e=>errors.push(e.message))
    await page.goto(origin,{waitUntil:'domcontentloaded'})
    await page.getByRole('heading',{name:'My roadmap',exact:true}).waitFor()
    await run(page,fixture)
    assert.deepEqual(fixture.unexpected,[]);assert.deepEqual(errors,[])
  } finally {await browser.close()}
}
const button=(p,name)=>p.getByRole('button',{name,exact:true})
const snap=async(p,name)=>{if(output)await p.screenshot({path:`${output}/${name}.png`,fullPage:false})}
const noOverflow=async p=>assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
const programmeSummaries='li[data-programme-row] > details > summary'
const partialCoverage=directory=>directory.getByText('Some programmes may be missing.',{exact:true})
async function expandTidal(directory) {
  const summary=directory.locator(programmeSummaries).filter({hasText:F.degree.name})
  const title=directory.locator(`#title-${F.degree.opportunity_id}`)
  await summary.waitFor()
  assert.equal(await title.isVisible(),false)
  await summary.press('Enter')
  await title.waitFor()
  return title
}

test('Today keeps the selected application and outstanding task across both sizes and the companion',options,async()=>visit(async page=>{
  const selected=page.getByRole('combobox',{name:'Active application',exact:true})
  const east=applications()[1].application.application_id
  await selected.selectOption(east)
  await page.getByRole('heading',{name:'Transcript',exact:true}).waitFor()
  const checklist=page.getByRole('region',{name:'Current step checklist',exact:true})
  await checklist.getByRole('heading',{name:'Plan applications',exact:true}).waitFor()
  await checklist.getByText('2 of 3',{exact:true}).waitFor()
  await snap(page,'home-current-task-desktop')
  await page.setViewportSize({width:1280,height:1000})
  await button(page,'Minimize Wren').click()
  await button(page,'Open Wren').click()
  await page.locator('.assistant-docked').waitFor()
  assert.equal(await selected.inputValue(),east)
  await page.getByRole('heading',{name:'Transcript',exact:true}).waitFor()
  for(const width of [390,320]){
    await page.setViewportSize({width,height:1000})
    const panel=page.locator('#agent-chat-panel')
    if(await panel.getAttribute('aria-hidden')==='false')await panel.press('Escape')
    assert.equal(await selected.inputValue(),east)
    await noOverflow(page)
  }
  await page.reload({waitUntil:'networkidle'})
  assert.equal(await selected.inputValue(),east)
  await page.getByRole('heading',{name:'Transcript',exact:true}).waitFor()
}))

test('fresh Today keeps exploration explicit without inventing application progress',options,async()=>visit(async(page,fixture)=>{
  await page.getByRole('heading',{name:'Where are you starting from?',exact:true}).waitFor()
  await button(page,'Find a university').click()
  await page.getByRole('searchbox',{name:'University or programme',exact:true}).fill('Manchester')
  await button(page,'Find a match').click()
  await page.getByRole('heading',{name:'Universities',exact:true}).waitFor()
  assert.deepEqual(fixture.requests.filter(request=>request.method!=='GET'),[])
  await noOverflow(page)
},{empty:true}))

test('Explore filters, map, photo cards and programme Back preserve the exact search',options,async()=>visit(async(page,fixture)=>{
  await page.getByRole('navigation').getByRole('button',{name:'Explore',exact:true}).click()
  const panel=page.getByRole('complementary',{name:'Filters',exact:true})
  const choice=name=>panel.getByRole('checkbox',{name,exact:true})
  const country=choice('United Kingdom')
  const filters=page.getByRole('button',{name:/^Filters/})
  const search=page.getByRole('textbox',{name:'Search universities, programmes or cities',exact:true})
  const card=page.locator('article:has([data-university-title])').filter({has:button(page,F.institution.name)})
  await button(page,'Minimize Wren').click()
  await card.locator('img').evaluate(img=>img.decode())
  assert.match(await card.locator('img').getAttribute('src'),/manchester.jpg/)
  assert.equal(await page.locator('.sidebar').getByRole('button',{name:'Photo credits',exact:true}).count(),0)
  assert.equal(await page.getByRole('main').getByRole('button',{name:'Photo credits',exact:true}).count(),1)
  await snap(page,'explore-desktop')
  await page.setViewportSize({width:390,height:844})
  assert((await filters.boundingBox()).height>=44)
  await page.setViewportSize({width:1440,height:1000})
  for(const docked of [false,true]) {
    if(docked){
      await page.setViewportSize({width:1366,height:1000})
      await button(page,'Open Wren').click()
      await page.locator('.assistant-docked').waitFor()
    }
    await filters.click()
    await panel.waitFor()
    assert.equal(await panel.locator('input:checked').count(),0)
    await choice('Master’s').check()
    await choice('Engineering').check()
    await snap(page,docked?'filters-companion':'filters-desktop')
    await filters.click()
    assert.equal(await panel.isVisible(),false)
    await button(page,'Remove filter Master’s').waitFor()
    await button(page,'Remove filter Engineering').waitFor()
    await filters.click()
    assert.equal(await choice('Master’s').isChecked(),true)
    assert.equal(await choice('Engineering').isChecked(),true)
    await button(page,'Open map').click()
    const map=page.getByRole('dialog',{name:'Study destinations map'})
    await button(map,'Canada').hover()
    assert(await map.locator('path[data-active]').count()>0)
    await button(map,'United Kingdom').focus()
    assert(await map.locator('path[data-active]').count()>0)
    await snap(page,docked?'map-companion':'map-desktop')
    await page.keyboard.press('Enter')
    assert.equal(await country.isChecked(),true)
    await card.waitFor()
    await search.fill('Tidal')
    await card.getByText(`${F.degree.name} · Master’s`).waitFor()
    assert.equal(await button(page,'Compare funding').count(),0)
    await snap(page,docked?'university-card-companion':'university-card-desktop')
    const save=card.getByRole('button',{name:`Save ${F.institution.name}`,exact:true})
    if(await save.getAttribute('aria-pressed')==='false')await save.click()
    await page.waitForFunction(()=>document.querySelector('article [data-bookmark] button[aria-pressed="true"]'))
    await panel.getByRole('button',{name:/^Show [0-9]+ results?$/}).click()
    await button(card,F.institution.name).click()
    const directory=page.locator('section[aria-labelledby="university-programme-directory"]')
    await directory.getByRole('heading',{name:'Programmes',exact:true}).waitFor()
    await partialCoverage(directory).waitFor()
    assert.equal(await page.getByRole('heading',{name:'Matching programmes',exact:true}).count(),0)
    assert.equal(await button(page,'Browse all programmes').count(),0)
    const summaries=directory.locator(programmeSummaries)
    const allNames=[F.degree.name,F.second.name,F.third.name,F.fourth.name,'Coastal systems major']
    assert.equal(await summaries.count(),allNames.length)
    for(const name of allNames) await summaries.getByText(name,{exact:true}).waitFor()
    const localSearch=directory.getByLabel('Search programmes',{exact:true})
    assert.equal(await localSearch.inputValue(),'')
    await directory.locator('summary').filter({hasText:'Programme filters'}).click()
    const level=directory.getByLabel('Degree',{exact:true})
    assert.equal(await level.inputValue(),'')
    await level.selectOption('bachelor')
    assert.equal(await summaries.count(),1)
    await summaries.getByText('Coastal systems major',{exact:true}).waitFor()
    await level.selectOption('master')
    assert.equal(await summaries.count(),4)
    await localSearch.fill('Tidal')
    await snap(page,docked?'directory-companion':'directory-desktop')
    await directory.getByRole('status').filter({hasText:/^1 programme$/}).waitFor()
    assert.equal(await directory.locator('[data-programme-row]').count(),1)
    const title=await expandTidal(directory)
    const facts=directory.locator('li[data-programme-row] dl')
    await facts.getByText(F.degree.target.intake,{exact:true}).waitFor()
    await facts.getByText('English',{exact:true}).waitFor()
    await facts.getByText(/GBP 12345/).waitFor()
    await noOverflow(page)
    await snap(page,docked?'directory-rows-companion':'directory-rows-desktop')
    await title.click()
    await page.locator('.opportunity-detail').waitFor()
    await button(page,'Back to university').click()
    await title.and(page.locator(':focus')).waitFor()
    assert.equal(await localSearch.inputValue(),'Tidal')
    assert.equal(await level.inputValue(),'master')
    await button(directory,'Reset programme filters').click()
    assert.equal(await summaries.count(),allNames.length)
    await button(page,'Back to universities').click()
    await button(page,'Remove filter Master’s').waitFor()
    await button(page,'Remove filter Engineering').waitFor()
    await button(page,'Remove filter United Kingdom').waitFor()
    assert.equal(await search.inputValue(),'Tidal')
    await button(card,F.institution.name).and(page.locator(':focus')).waitFor()
    await button(page.getByRole('navigation',{name:'Explore sections',exact:true}),'Scholarships').click()
    await filters.click()
    assert.equal(await country.isChecked(),true)
    const awards=page.getByRole('searchbox',{name:'Search scholarships',exact:true})
    await awards.fill('Harbour');await button(page,F.award.name).waitFor()
    assert.equal(await button(page,'Compare funding').count(),0)
    await snap(page,docked?'scholarships-companion':'scholarships-desktop')
    await country.uncheck()
    assert.equal(await country.isChecked(),false)
    await button(page.getByRole('navigation',{name:'Explore sections',exact:true}),'Universities').click()
    assert.equal(await search.inputValue(),'Tidal')
    await button(page,'Remove filter Engineering').waitFor()
    await button(page,'Remove filter Master’s').waitFor()
    assert.equal(await button(page,'Remove filter United Kingdom').count(),0)
    await filters.click()
    await button(panel,'Clear all').click()
    assert.equal(await panel.locator('input:checked').count(),0)
    assert.equal(await search.inputValue(),'')
    await filters.click()
    await noOverflow(page)
  }
  assert(fixture.requests.some(r=>r.path==='/catalogue/explore'))
  assert.deepEqual(fixture.requests.filter(request=>request.method!=='GET').map(({method,path})=>({method,path})),[
    {method:'PUT',path:`/saved/universities/${knownId}`},
  ])
}))

test('shell language controls remain keyboard accessible with the resizable rail',options,async()=>visit(async page=>{
  const globe=button(page,'Display language')
  await globe.focus();await page.keyboard.press('Enter')
  await snap(page,'language-menu-desktop')
  await page.keyboard.press('Escape');assert(await globe.evaluate(el=>el===document.activeElement))
  await globe.press('Enter');await page.getByRole('menuitemradio',{name:'中文',exact:true}).click()
  await page.reload();await button(page,'显示语言').waitFor()
  await button(page,'显示语言').click();await page.getByRole('menuitemradio',{name:'English',exact:true}).click()
  await button(page,'Collapse sidebar').waitFor()
  assert.equal(Math.round((await page.locator('#workspace-navigation').boundingBox()).width),178)
  await page.setViewportSize({width:1280,height:1000})
  await page.locator('.assistant-docked').waitFor()
  assert.equal(await page.locator('#workspace-navigation').getByRole('button',{name:'Photo credits',exact:true}).count(),0)
  await noOverflow(page)
}))


test('photo credits sit with the university results and stay reachable from Saved',options,async()=>visit(async page=>{
  await page.getByRole('navigation').getByRole('button',{name:'Explore',exact:true}).click()
  await page.locator('article:has([data-university-title])').first().waitFor()
  assert.equal(await page.locator('.sidebar').getByRole('button',{name:'Photo credits',exact:true}).count(),0)
  const credits=button(page,'Photo credits')
  assert.equal(await credits.count(),1)
  await credits.focus();await page.keyboard.press('Enter')
  const modal=page.getByRole('dialog',{name:'Photo credits'})
  assert.equal(await modal.getByRole('listitem').count(),universityPhotoCredits.length)
  await snap(page,'credits-explore')
  await page.keyboard.press('Escape');assert(await credits.evaluate(el=>el===document.activeElement))
  await page.getByRole('navigation',{name:'Main navigation',exact:true}).getByRole('button',{name:'Open saved',exact:true}).click()
  await page.locator('[data-saved-id]').first().waitFor()
  const savedCredits=button(page,'Photo credits')
  assert.equal(await savedCredits.count(),1)
  await savedCredits.click()
  const savedModal=page.getByRole('dialog',{name:'Photo credits'})
  assert.equal(await savedModal.getByRole('listitem').count(),universityPhotoCredits.length)
  await page.keyboard.press('Escape');assert(await savedCredits.evaluate(el=>el===document.activeElement))
  await noOverflow(page)
}))


test('mobile drawer keeps keyboard access without a photo credits navigation entry',options,async()=>visit(async page=>{
  await page.setViewportSize({width:390,height:844})
  await page.locator('.workspace-shell:not(.assistant-docked) .mobile-menu').waitFor()
  if(await page.locator('.assistant-backdrop').isVisible())await page.keyboard.press('Escape')
  await page.locator('.mobile-menu').press('Enter')
  const nav=page.getByRole('navigation',{name:'Main navigation',exact:true})
  await nav.waitFor()
  assert.equal(await button(nav,'Photo credits').count(),0)
  await button(nav,'Profile').press('Enter')
  const documents=page.getByRole('region',{name:'Documents',exact:true})
  await button(documents,'Add document').press('Enter')
  await page.getByRole('heading',{name:'Your library is empty'}).waitFor()
  assert.equal(new URL(page.url()).hash,'#documents')
  await noOverflow(page)
}))


test('expanded programmes keep their evidence without a separate directory header',options,async()=>visit(async page=>{
  await page.getByRole('navigation').getByRole('button',{name:'Explore',exact:true}).click()
  await button(page,F.institution.name).click()
  const directory=page.locator('section[aria-labelledby="university-programme-directory"]')
  const notes=directory.locator('li[data-programme-row] > details').filter({hasText:'Coastal systems major'})
  const summary=notes.locator(':scope > summary')
  await summary.waitFor()
  assert.equal(await directory.locator('summary').filter({hasText:/^(Faculties, schools and research institutes|Sources$)/}).count(),0)
  assert.equal(await notes.evaluate(el=>el.open),false)
  await summary.press('Enter')
  assert.equal(await notes.getByRole('link',{name:'Coastal systems major',exact:true}).getAttribute('href'),source.url)
  await notes.getByText(source.scope,{exact:true}).waitFor()
  await notes.getByText(source.international_admissions.scope,{exact:true}).waitFor()
  assert.equal(await notes.locator(`a[href="${source.international_admissions.url}"]`).count(),1)
  await summary.press('Space')
  assert.equal(await notes.evaluate(el=>el.open),false)
  assert(await summary.evaluate(el=>el===document.activeElement))
}))


test('directory filters survive a slow directory response while a curated programme is already usable',options,async()=>visit(async page=>{
  let release
  const pending=new Promise(resolve=>{release=resolve})
  await page.route(`**/api/catalogue/universities/${knownId}/programme-directory`,async route=>{
    await pending
    await route.fallback()
  })
  await page.getByRole('navigation').getByRole('button',{name:'Explore',exact:true}).click()
  await button(page,F.institution.name).click()
  const directory=page.locator('section[aria-labelledby="university-programme-directory"]')
  await directory.locator('summary').filter({hasText:'Programme filters'}).click()
  await directory.getByLabel('Degree',{exact:true}).selectOption('master')
  await directory.getByLabel('Search programmes',{exact:true}).fill('Tidal')
  await expandTidal(directory)
  await directory.locator(programmeSummaries).press('Space')
  release()
  await partialCoverage(directory).waitFor()
  const programme=await expandTidal(directory)
  assert.equal(await directory.getByLabel('Search programmes',{exact:true}).inputValue(),'Tidal')
  assert.equal(await directory.getByLabel('Degree',{exact:true}).inputValue(),'master')
  await programme.click()
  await button(page,'Back to university').click()
  await programme.and(page.locator(':focus')).waitFor()
  assert.equal(await directory.getByLabel('Search programmes',{exact:true}).inputValue(),'Tidal')
}))


test('a large late directory restores focus on Back and paginates locally',options,async()=>visit(async(page,fixture)=>{
  let release,loaded
  const pending=new Promise(resolve=>{release=resolve})
  const delivered=new Promise(resolve=>{loaded=resolve})
  const large={...programmes,programmes:[...programmes.programmes,...Array.from({length:30},(_,i)=>({
    name:`Additional programme ${i}`,url:`https://example.edu/extra/${i}`,level:'master',unit:'Academic studies',languages:['English'],source_key:source.key,
  }))]}
  await page.route(`**/api/catalogue/universities/${knownId}/programme-directory`,async route=>{
    await pending
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ok:true,data:large})})
    loaded()
  })
  await page.getByRole('navigation').getByRole('button',{name:'Explore',exact:true}).click()
  await button(page,F.institution.name).click()
  const directory=page.locator('section[aria-labelledby="university-programme-directory"]')
  const programme=await expandTidal(directory)
  await programme.click()
  await page.locator('.opportunity-detail').waitFor()
  release();await delivered
  await partialCoverage(directory).waitFor({state:'attached'})
  await button(page,'Back to university').click()
  await programme.and(page.locator(':focus')).waitFor()
  assert.equal(await programme.isVisible(),true)
  const summaries=directory.locator(programmeSummaries)
  const reads=()=>fixture.requests.filter(r=>r.path==='/catalogue/explore').length
  const before=reads()
  const more=button(directory,'Show more programmes')
  await more.click()
  assert.equal(await summaries.count(),35)
  assert.equal(await more.count(),0)
  await directory.getByLabel('Search programmes',{exact:true}).fill('Additional')
  assert.equal(await summaries.count(),24)
  await more.click()
  assert.equal(await summaries.count(),30)
  assert.equal(reads(),before)
}))
