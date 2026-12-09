const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {workspaceFixture, firstApplication, secondApplication} = require('./navigation-catalogue-fixture.cjs')
const {assertPreviewReady} = require('./review-preview.cjs')
const origin = process.env.JINGDONG_NAVIGATION_QA_URL
const options = {skip:!origin, timeout:60000}

async function surface(run, language, storage={}) {
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/)
  assertPreviewReady(origin)
  const browser = await chromium.launch({headless:true})
  try {
    const context = await browser.newContext({viewport:{width:1600,height:1100},serviceWorkers:'block',reducedMotion:'reduce'})
    if(language) await context.addInitScript(value=>localStorage.setItem('lumio-language',value),language)
    await context.addInitScript(values=>{
      for(const [key,value] of Object.entries(values))sessionStorage.setItem(key,value)
    },storage)
    const fixture = workspaceFixture({applications:[firstApplication,secondApplication]})
    const errors = []
    await context.route('**/*',route=>{
      const url = new URL(route.request().url())
      if(url.origin!==origin)return route.abort()
      if(url.pathname==='/api/writing')return route.fulfill({json:{ok:true,data:{entries:[],total_count:0,next_offset:null}}})
      if(url.pathname.startsWith('/api/'))return fixture.handle(route)
      return route.continue()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror',error=>errors.push(error.message))
    await page.goto(origin,{waitUntil:'networkidle'})
    await run(page,fixture)
    assert.deepEqual(errors,[])
    assert.deepEqual(fixture.unexpected,[])
  } finally {await browser.close()}
}
const nav = page=>page.getByRole('navigation',{name:'Main navigation'})
const noOverflow = async page=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)

test('fresh English and retained Chinese hydrate without losing locale or selected application context',options,async()=>{
  for(const language of [undefined,'zh-CN'])await surface(async page=>{
    assert.equal(await page.locator('html').getAttribute('lang'),language??'en')
    await page.getByRole('heading',{name:language?'这份申请尚未记录具体要求。':'This application has no recorded requirements yet.',exact:true}).waitFor()
    await page.reload({waitUntil:'networkidle'})
    assert.equal(await page.locator('html').getAttribute('lang'),language??'en')
    if(!language){
      await page.locator('.topbar').getByRole('button',{name:'Display language',exact:true}).click()
      await page.getByRole('menuitemradio',{name:'中文',exact:true}).click()
      await page.getByRole('heading',{name:'这份申请尚未记录具体要求。',exact:true}).waitFor()
      await page.reload({waitUntil:'networkidle'})
      assert.equal(await page.locator('html').getAttribute('lang'),'zh-CN')
    }
  },language)
})

test('command search respects unsaved edits and route actions reach the real workspaces',options,async()=>surface(async page=>{
  const writes=[]
  page.on('request',request=>{
    const url=new URL(request.url())
    if(url.origin===origin&&url.pathname.startsWith('/api/')&&request.method()!=='GET')writes.push(`${request.method()} ${url.pathname}`)
  })
  await nav(page).getByRole('button',{name:'Write',exact:true}).click()
  await page.getByRole('navigation',{name:'Writing sections'}).getByRole('button',{name:'New draft',exact:true}).click()
  await page.getByRole('textbox',{name:'Draft title',exact:true}).fill('Synthetic unsaved command draft')
  await page.getByRole('textbox',{name:'Draft content',exact:true}).fill('Keep this synthetic unsaved text.')
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog',{name:'Search workspace',exact:true})
  await dialog.waitFor()
  page.once('dialog',notice=>notice.dismiss())
  await dialog.getByRole('button',{name:'Today',exact:true}).click()
  assert.equal(await dialog.isVisible(),true)
  await dialog.getByRole('button',{name:'Close search',exact:true}).click()
  assert.equal(await page.getByRole('textbox',{name:'Draft title',exact:true}).inputValue(),'Synthetic unsaved command draft')
  await page.keyboard.press('Control+k')
  page.once('dialog',notice=>notice.accept())
  await dialog.getByRole('button',{name:'Your route',exact:true}).click()
  const route=page.getByRole('region',{name:'Your route',exact:true})
  await route.waitFor()
  assert.equal(await route.getByRole('button',{name:'Open workspace',exact:true}).count(),6)
  await route.getByRole('button',{name:'Open workspace',exact:true}).nth(4).click()
  await page.getByRole('heading',{name:'Scholarships',exact:true}).waitFor()
  await page.getByRole('button',{name:'Search workspace',exact:true}).click()
  await dialog.getByRole('textbox',{name:'Search',exact:true}).fill('Tideline')
  const catalogueResult=page.waitForResponse(response=>{
    const url=new URL(response.url())
    return url.origin===origin&&url.pathname==='/api/catalogue/explore'&&url.searchParams.get('tab')==='universities'&&url.searchParams.get('query')==='Tideline'&&response.request().method()==='GET'
  })
  await dialog.getByRole('button',{name:'Search the catalogue for “Tideline”',exact:true}).click()
  assert.equal((await catalogueResult).ok(),true)
  const search=page.getByRole('searchbox',{name:'Search universities or programmes',exact:true})
  assert.equal(await search.inputValue(),'Tideline')
  const results=page.locator('#explore-tab-panel')
  await results.getByRole('button',{name:firstApplication.application.draft.target.institution,exact:true}).waitFor()
  await results.getByRole('status').filter({hasText:'Searching the catalogue…'}).waitFor({state:'hidden'})
  assert.match(await page.locator('main').innerText(),/Tideline/)
  const selectedId=secondApplication.application.application_id
  await page.goto(`${origin}/#applications/plan/${selectedId}`,{waitUntil:'networkidle'})
  await route.getByRole('button',{name:'Open workspace',exact:true}).last().click()
  assert.equal(new URL(page.url()).hash,`#applications/records/${selectedId}`)
  assert.deepEqual(writes,[])
}))

test('source navigation and companion remain usable across desktop, tablet and mobile widths',options,async()=>surface(async page=>{
  for(const width of [1600,1280,1024,768,390,320]){
    await page.setViewportSize({width,height:900})
    await noOverflow(page)
    if(width<=700){
      const more=page.locator('summary').filter({hasText:'More'})
      await more.click()
      const menu=page.locator('details').filter({has:more})
      await menu.getByRole('button',{name:'About you',exact:true}).click()
      await page.getByRole('heading',{name:'About you',exact:true}).waitFor()
    }else await nav(page).getByRole('button',{name:'About you',exact:true}).click()
    await page.getByRole('button',{name:'Edit facts',exact:true}).waitFor()
    await noOverflow(page)
    await page.getByRole('button',{name:'Ask Wren',exact:true}).click()
    const panel=page.locator('#agent-chat-panel')
    await page.waitForFunction(()=>document.querySelector('#agent-chat-panel')?.getAttribute('aria-hidden')==='false')
    await noOverflow(page)
    if(width<=700){
      const bounds=await panel.boundingBox()
      assert.ok(bounds&&bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=width+1&&bounds.y+bounds.height<=900)
      assert.equal(await panel.getAttribute('aria-modal'),'true')
      assert.equal(await panel.evaluate(node=>node.contains(document.activeElement)),true)
      await panel.press('Escape')
      assert.equal(await page.getByRole('button',{name:'Ask Wren',exact:true}).evaluate(node=>node===document.activeElement),true)
    }else await panel.getByRole('button',{name:'Minimize Wren',exact:true}).click()
    assert.equal(await panel.getAttribute('aria-hidden'),'true')
    await nav(page).getByRole('button',{name:'Explore',exact:true}).click()
    await page.getByRole('heading',{name:'Universities',exact:true}).waitFor()
    await noOverflow(page)
  }
}))

test('all page families keep their working surface inside narrow and tablet viewports',options,async()=>surface(async page=>{
  for(const width of [320,768]){
    await page.setViewportSize({width,height:1000})
    for(const path of ['applications/plan','saved','documents','writing','review','guide','settings','settings/agent','settings/notifications','settings/help']){
      await page.goto(`${origin}/#${path}`,{waitUntil:'networkidle'})
      await noOverflow(page)
      const launcher=page.getByRole('button',{name:'Ask Wren',exact:true})
      const bounds=await launcher.boundingBox()
      assert.ok(bounds&&bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=width+1&&bounds.y+bounds.height<=1000,`${path} launcher must remain reachable at ${width}px`)
    }
  }
}))

for(const width of [1600,390]){
  test(`primary Explore leaves Money and family views without losing filters or bypassing the guard at ${width}px`,options,async()=>surface(async page=>{
    await page.setViewportSize({width,height:900})
    async function primary(name){
      if(width<=700&&['Money','Write'].includes(name)){
        const more=nav(page).locator('summary').filter({hasText:'More'})
        await more.click()
        const mobileName=name==='Money'?'Funding':'Writing'
        await nav(page).locator('details').filter({has:page.locator('summary').filter({hasText:'More'})}).getByRole('button',{name:mobileName,exact:true}).click()
      }else await nav(page).getByRole('button',{name,exact:true}).click()
    }
    const view=()=>page.evaluate(()=>JSON.parse(sessionStorage.getItem('lumio-catalogue-view:explore')))
    await primary('Money')
    await page.getByRole('heading',{name:'Scholarships',exact:true}).waitFor()
    await primary('Write')
    await page.getByRole('navigation',{name:'Writing sections'}).getByRole('button',{name:'New draft',exact:true}).click()
    await page.getByRole('textbox',{name:'Draft title',exact:true}).fill('Synthetic guarded Explore')
    page.once('dialog',dialog=>dialog.dismiss())
    await primary('Explore')
    assert.equal(await page.getByRole('textbox',{name:'Draft title',exact:true}).inputValue(),'Synthetic guarded Explore')
    assert.equal((await view()).tab,'scholarships')
    page.once('dialog',dialog=>dialog.accept())
    await primary('Explore')
    await page.getByRole('heading',{name:'Universities',exact:true}).waitFor()
    for(const [key,value] of Object.entries({query:'Tideline',scholarshipQuery:'Harbour',country:'United Kingdom',degree:'master'}))assert.equal((await view())[key],value)
    for(const key of ['selected','selectedUniversityId','preparing'])assert.equal((await view())[key],null)
    assert.equal((await view()).programmeOffset,0)
    await page.getByRole('searchbox',{name:'Search universities or programmes',exact:true}).waitFor()
    assert.equal(await page.getByRole('searchbox',{name:'Search universities or programmes',exact:true}).inputValue(),'Tideline')
    for(const family of ['matches','tracker']){
      await page.goto(`${origin}/#explore/${family}`,{waitUntil:'networkidle'})
      await primary('Explore')
      await page.getByRole('heading',{name:'Universities',exact:true}).waitFor()
      assert.equal(new URL(page.url()).hash,'#explore')
      assert.equal(await nav(page).getByRole('button',{name:'Explore',exact:true}).getAttribute('aria-current'),'page')
    }
    await noOverflow(page)
  },undefined,{'lumio-catalogue-view:explore':JSON.stringify({query:'Tideline',scholarshipQuery:'Harbour',country:'United Kingdom',degree:'master',preparing:firstApplication.application.application_id,programmeOffset:25})}))
}

test('plan B Submit retains Home A memory and makes no chat context mutation',options,async()=>surface(async(page,fixture)=>{
  const firstId=firstApplication.application.application_id
  const secondId=secondApplication.application.application_id
  assert.equal(await page.getByRole('combobox',{name:'Active application',exact:true}).inputValue(),firstId)
  await page.goto(`${origin}/#applications/plan/${secondId}`,{waitUntil:'networkidle'})
  await page.getByRole('region',{name:'Your route',exact:true}).getByRole('button',{name:'Open workspace',exact:true}).last().click()
  assert.equal(new URL(page.url()).hash,`#applications/records/${secondId}`)
  await nav(page).getByRole('button',{name:'Today',exact:true}).click()
  assert.equal(await page.getByRole('combobox',{name:'Active application',exact:true}).inputValue(),firstId)
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('lumio-home-application')),firstId)
  assert.deepEqual(fixture.requests.filter(request=>request.method!=='GET'),[])
},undefined,{'lumio-home-application':firstApplication.application.application_id}))

test('primary navigation has no gap at the mobile and legacy tablet boundaries',options,async()=>surface(async page=>{
  for(const width of [700,701,768,855,856]){
    await page.setViewportSize({width,height:1000})
    await page.waitForFunction(()=>document.querySelector('.sidebar')?.getBoundingClientRect().width>0)
    const rail=page.locator('.sidebar'),bounds=await rail.boundingBox()
    assert.ok(bounds&&bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=width+1)
    assert.equal(await page.locator('.mobile-menu').isVisible(),false)
    assert.equal(await page.locator('.mobile-nav-close').isVisible(),false)
    assert.equal(await nav(page).getByRole('button',{name:'Explore',exact:true}).isVisible(),true)
    if(width===700){
      assert.equal(Math.round(bounds.width),700)
      assert.equal(await nav(page).locator('summary').filter({hasText:'More'}).isVisible(),true)
    }else{
      assert.equal(Math.round(bounds.width),76)
      assert.equal(await nav(page).getByRole('button',{name:'About you',exact:true}).isVisible(),true)
    }
    await nav(page).getByRole('button',{name:'Explore',exact:true}).click()
    await page.getByRole('heading',{name:'Universities',exact:true}).waitFor()
    await noOverflow(page)
  }
}))

test('mobile Wren launcher is in the viewport and returns focus after Escape without CSS overrides',options,async()=>surface(async page=>{
  for(const width of [390,320]){
    await page.setViewportSize({width,height:844})
    const launcher=page.getByRole('button',{name:'Ask Wren',exact:true})
    const bounds=await launcher.boundingBox()
    assert.ok(bounds&&bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=width+1&&bounds.y+bounds.height<=844)
    const rail=await page.locator('.sidebar').boundingBox()
    assert.ok(bounds.y+bounds.height<=rail.y+1)
    await launcher.click()
    const panel=page.getByRole('dialog',{name:'Wren',exact:true})
    await panel.waitFor()
    assert.equal(await panel.getAttribute('aria-modal'),'true')
    assert.equal(await panel.evaluate(node=>node.contains(document.activeElement)),true)
    await panel.press('Escape')
    await panel.waitFor({state:'hidden'})
    assert.equal(await launcher.evaluate(node=>node===document.activeElement),true)
    await noOverflow(page)
  }
}))
