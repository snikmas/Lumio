const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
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
  {name:F.degree.name, url:F.degree.target.candidate_url, level:'master', unit:'Engineering', languages:['English'], source_key:source.key},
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
    await page.getByRole('heading',{name:'Where your applications stand',exact:true}).waitFor()
    await run(page,fixture)
    assert.deepEqual(fixture.unexpected,[]);assert.deepEqual(errors,[])
  } finally {await browser.close()}
}
const button=(p,name)=>p.getByRole('button',{name,exact:true})
const snap=async(p,name)=>{if(output)await p.screenshot({path:`${output}/${name}.png`,fullPage:false})}
const noOverflow=async p=>assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))

test('Today keeps the selected application and outstanding task across both sizes and the companion',options,async()=>visit(async page=>{
  const selected=page.getByRole('combobox',{name:'Active application',exact:true})
  const east=applications()[1].application.application_id
  await selected.selectOption(east)
  await page.getByRole('heading',{name:'Transcript',exact:true}).waitFor()
  await page.getByText('Stage 2 of 5 · 2 of 3 requirements complete',{exact:true}).waitFor()
  await snap(page,'home-current-task-desktop')
  await page.setViewportSize({width:1280,height:1000})
  await page.locator('.assistant-launcher').click()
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
  await page.getByRole('heading',{name:'Find a programme you want to make room for.',exact:true}).waitFor()
  await button(page,'Explore universities').click()
  await page.getByRole('heading',{name:'Universities',exact:true}).waitFor()
  assert.deepEqual(fixture.requests.filter(request=>request.method!=='GET'),[])
  await noOverflow(page)
},{empty:true}))

test('Explore filters, map, photo cards and programme Back preserve the exact search',options,async()=>visit(async(page,fixture)=>{
  await page.getByRole('navigation').getByRole('button',{name:'Explore',exact:true}).click()
  const country=page.getByRole('combobox',{name:'Country',exact:true})
  const search=page.getByRole('searchbox',{name:'Search universities or programmes',exact:true})
  const card=page.locator('.university-card').filter({has:button(page,F.institution.name)})
  await card.locator('img').evaluate(img=>img.decode())
  assert.match(await card.locator('img').getAttribute('src'),/manchester.jpg/)
  assert.equal(await page.locator('.sidebar').getByRole('button',{name:'Photo credits',exact:true}).count(),0)
  assert.equal(await page.getByRole('main').getByRole('button',{name:'Photo credits',exact:true}).count(),1)
  await snap(page,'explore-desktop')
  for(const docked of [false,true]) {
    if(docked){await page.setViewportSize({width:1280,height:1000});await page.locator('.assistant-launcher').click();await page.locator('.assistant-docked').waitFor()}
    assert.equal(await country.inputValue(),'')
    assert.equal(await country.locator('option:checked').textContent(),'All destinations')
    assert((await country.boundingBox()).height>=44)
    await button(page,'Filters').click()
    const dialog=page.getByRole('dialog',{name:'Filters',exact:true})
    await dialog.getByRole('combobox',{name:'Degree',exact:true}).selectOption('master')
    await dialog.getByRole('combobox',{name:'Subject',exact:true}).selectOption('Engineering')
    await snap(page,docked?'filters-companion':'filters-desktop')
    await button(dialog,'Close').click()
    assert.equal(await button(page,'Filters').count(),1,'Cancel must leave applied filters alone')
    await button(page,'Filters').click()
    await dialog.getByRole('combobox',{name:'Degree',exact:true}).selectOption('master')
    await dialog.getByRole('combobox',{name:'Subject',exact:true}).selectOption('Engineering')
    await button(dialog,'Show universities').click()
    await page.getByRole('button',{name:/Master’s.*remove filter/}).waitFor()
    await button(page,'Open map').click()
    const map=page.getByRole('dialog',{name:'Study destinations map'})
    await button(map,'Canada').hover()
    assert(await map.locator('path[data-active]').count()>0)
    await button(map,'United Kingdom').focus()
    assert(await map.locator('path[data-active]').count()>0)
    await snap(page,docked?'map-companion':'map-desktop')
    await page.keyboard.press('Enter')
    assert.equal(await country.inputValue(),'United Kingdom')
    await card.waitFor()
    await search.fill('Tidal')
    await card.getByText(F.degree.name,{exact:true}).waitFor()
    await snap(page,docked?'university-card-companion':'university-card-desktop')
    const save=card.getByRole('button',{name:`Save ${F.institution.name}`,exact:true})
    if(await save.getAttribute('aria-pressed')==='false')await save.click()
    await page.waitForFunction(()=>document.querySelector('.university-card button[aria-pressed="true"]'))
    assert.equal(await country.isVisible(),true)
    await button(card,F.institution.name).click()
    await page.getByRole('heading',{name:'Matching programmes',exact:true}).waitFor()
    await button(page,F.degree.name).click()
    await page.locator('.opportunity-detail').waitFor()
    await button(page,'Back to university').click()
    await button(page,F.degree.name).and(page.locator(':focus')).waitFor()
    await button(page,'Browse all programmes').click()
    const directory=page.locator('section[aria-labelledby="university-programme-directory"]')
    await directory.getByRole('heading',{name:'Programmes',exact:true}).waitFor()
    await button(directory,'Admissions notes').waitFor()
    await directory.getByLabel('Degree',{exact:true}).selectOption('master')
    await directory.getByLabel('Search programmes',{exact:true}).fill('Tidal')
    await snap(page,docked?'directory-companion':'directory-desktop')
    await directory.getByRole('status').filter({hasText:/^Showing 1 of 1 matching programmes$/}).waitFor()
    assert.equal(await directory.locator('[data-programme-row]').count(),1)
    const programmeRow=directory.locator('[data-programme-row]').filter({has:button(page,F.degree.name)})
    await programmeRow.scrollIntoViewIfNeeded()
    await snap(page,docked?'directory-rows-companion':'directory-rows-desktop')
    await button(directory,F.degree.name).click()
    await button(page,'Back to university').click()
    assert.equal(await directory.getByLabel('Search programmes',{exact:true}).inputValue(),'Tidal')
    assert.equal(await directory.getByLabel('Degree',{exact:true}).inputValue(),'master')
    await button(page,'Back to universities').click()
    assert.equal(await country.inputValue(),'United Kingdom');assert.equal(await search.inputValue(),'Tidal')
    await button(card,F.institution.name).and(page.locator(':focus')).waitFor()
    await button(page.getByRole('navigation',{name:'Explore sections',exact:true}),'Scholarships').click()
    assert.equal(await country.inputValue(),'United Kingdom')
    assert.equal(await page.getByRole('button',{name:/^Filters/}).count(),0)
    const awards=page.getByRole('searchbox',{name:'Search scholarships',exact:true})
    await awards.fill('Harbour');await button(page,F.award.name).waitFor()
    await snap(page,docked?'scholarships-companion':'scholarships-desktop')
    await button(page,'Clear all').click();assert.equal(await country.inputValue(),'')
    await button(page.getByRole('navigation',{name:'Explore sections',exact:true}),'Universities').click()
    assert.equal(await search.inputValue(),'Tidal')
    await button(page,'Filters · 2').click()
    await button(dialog,'Reset').click()
    assert.equal(await dialog.getByRole('combobox',{name:'Degree',exact:true}).inputValue(),'')
    assert.equal(await dialog.getByRole('combobox',{name:'Subject',exact:true}).inputValue(),'')
    await button(dialog,'Show universities').click()
    await button(page,'Clear search').click()
    await noOverflow(page)
  }
  assert(fixture.requests.some(r=>r.path==='/catalogue/explore'))
  assert.deepEqual(fixture.requests.filter(request=>request.method!=='GET').map(({method,path})=>({method,path})),[
    {method:'PUT',path:`/saved/universities/${knownId}`},
  ])
}))

test('shell language controls remain keyboard accessible with the fixed rail',options,async()=>visit(async page=>{
  const globe=button(page,'Display language')
  await globe.focus();await page.keyboard.press('Enter')
  await snap(page,'language-menu-desktop')
  await page.keyboard.press('Escape');assert(await globe.evaluate(el=>el===document.activeElement))
  await globe.press('Enter');await page.getByRole('menuitemradio',{name:'中文',exact:true}).click()
  await page.reload();await button(page,'显示语言').waitFor()
  await button(page,'显示语言').click();await page.getByRole('menuitemradio',{name:'English',exact:true}).click()
  assert.equal(await button(page,'Collapse sidebar').count(),0)
  assert.equal(Math.round((await page.locator('.sidebar').boundingBox()).width),92)
  await page.setViewportSize({width:1280,height:1000});await page.locator('.assistant-launcher').click()
  assert.equal(await page.locator('.sidebar').getByRole('button',{name:'Photo credits',exact:true}).count(),0)
  await noOverflow(page)
}))


test('photo credits sit with the university results and stay reachable from Saved',options,async()=>visit(async page=>{
  await page.getByRole('navigation').getByRole('button',{name:'Explore',exact:true}).click()
  await page.locator('.university-card').first().waitFor()
  assert.equal(await page.locator('.sidebar').getByRole('button',{name:'Photo credits',exact:true}).count(),0)
  const credits=button(page,'Photo credits')
  assert.equal(await credits.count(),1)
  await credits.focus();await page.keyboard.press('Enter')
  const modal=page.getByRole('dialog',{name:'Photo credits'})
  assert.equal(await modal.getByRole('listitem').count(),50)
  await snap(page,'credits-explore')
  await page.keyboard.press('Escape');assert(await credits.evaluate(el=>el===document.activeElement))
  await page.getByRole('navigation',{name:'Main navigation',exact:true}).getByRole('button',{name:'Plan',exact:true}).click()
  await page.locator('.opportunity-row').first().waitFor()
  const savedCredits=button(page,'Photo credits')
  assert.equal(await savedCredits.count(),1)
  await savedCredits.click()
  const savedModal=page.getByRole('dialog',{name:'Photo credits'})
  assert.equal(await savedModal.getByRole('listitem').count(),50)
  await page.keyboard.press('Escape');assert(await savedCredits.evaluate(el=>el===document.activeElement))
  await noOverflow(page)
}))


test('mobile More keeps keyboard access without a photo credits navigation entry',options,async()=>visit(async page=>{
  await page.setViewportSize({width:390,height:844})
  const nav=page.getByRole('navigation',{name:'Main navigation',exact:true})
  const more=nav.locator('summary').filter({hasText:'More'})
  await more.focus();await more.press('Enter')
  const menu=nav.locator('details').filter({has:page.locator('summary').filter({hasText:'More'})})
  assert.equal(await menu.getByRole('button',{name:'Photo credits',exact:true}).count(),0)
  await menu.getByRole('button',{name:'Documents',exact:true}).press('Enter')
  assert.equal(new URL(page.url()).hash,'#documents')
  await noOverflow(page)
}))


test('admissions notes preserve populated-source evidence and deduplicate shared destinations',options,async()=>visit(async page=>{
  await page.getByRole('navigation').getByRole('button',{name:'Explore',exact:true}).click()
  await button(page,F.institution.name).click()
  const directory=page.locator('section[aria-labelledby="university-programme-directory"]')
  await button(directory,'Admissions notes').click()
  const notes=page.getByRole('dialog',{name:'Admissions notes',exact:true})
  await notes.getByText(source.scope,{exact:true}).waitFor()
  await notes.getByText(source.international_admissions.scope,{exact:true}).waitFor()
  assert.equal(await notes.locator(`a[href="${source.international_admissions.url}"]`).count(),1)
  await page.keyboard.press('Escape')
  assert(await button(directory,'Admissions notes').evaluate(el=>el===document.activeElement))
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
  await directory.getByLabel('Degree',{exact:true}).selectOption('master')
  await directory.getByLabel('Search programmes',{exact:true}).fill('Tidal')
  const programme=directory.locator(`#title-${F.degree.opportunity_id}`)
  await programme.waitFor()
  release()
  await button(directory,'Admissions notes').waitFor()
  assert.equal(await directory.getByLabel('Search programmes',{exact:true}).inputValue(),'Tidal')
  assert.equal(await directory.getByLabel('Degree',{exact:true}).inputValue(),'master')
  await programme.click()
  await button(page,'Back to university').click()
  await programme.and(page.locator(':focus')).waitFor()
  assert.equal(await directory.getByLabel('Search programmes',{exact:true}).inputValue(),'Tidal')
}))


test('a large late directory keeps an open programme reachable on Back without filtering',options,async()=>visit(async page=>{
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
  const programme=page.locator(`#title-${F.degree.opportunity_id}`)
  await programme.click()
  await page.locator('.opportunity-detail').waitFor()
  release();await delivered
  await page.locator('section[aria-labelledby="university-programme-directory"] button').filter({hasText:'Admissions notes'}).waitFor({state:'attached'})
  await button(page,'Back to university').click()
  await programme.and(page.locator(':focus')).waitFor()
  assert.equal(await programme.isVisible(),true)
  await button(page,'Show more programmes').waitFor()
}))
