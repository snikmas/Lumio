const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {workspaceFixture} = require('./navigation-catalogue-fixture.cjs')
const {assertPreviewReady} = require('./review-preview.cjs')
const origin=process.env.JINGDONG_NAVIGATION_QA_URL

test('pen shell keeps the desktop columns, funding destination and mobile More navigation functional', {skip:!origin,timeout:60000}, async()=>{
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/)
  assertPreviewReady(origin)
  const browser=await chromium.launch({headless:true})
  try {
    const context=await browser.newContext({viewport:{width:1600,height:1100},serviceWorkers:'block'})
    const fixture=workspaceFixture()
    const errors=[]
    await context.addInitScript(()=>localStorage.setItem('lumio-language','en'))
    await context.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.origin!==origin)return route.abort()
      if(url.pathname.startsWith('/api/'))return fixture.handle(route)
      return route.continue()
    })
    const page=await context.newPage()
    page.on('pageerror',error=>errors.push(error.message))
    await page.goto(origin,{waitUntil:'networkidle'})
    await page.getByRole('heading',{name:'Your next chapter starts here'}).waitFor({timeout:10000}).catch(async error=>{throw new Error(error.message+'\n'+(await page.locator('body').innerText()).slice(0,4000))})
    const rail=await page.locator('.sidebar').boundingBox()
    const main=await page.locator('.main-area').boundingBox()
    assert.equal(rail.width,92)
    assert.equal(main.x,92)
    assert.equal(main.width,1450)
    await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Money',exact:true}).click()
    await page.getByRole('heading',{name:'Scholarships',exact:true}).waitFor()
    assert.equal(await page.getByRole('navigation',{name:'Explore sections'}).getByRole('button',{name:'Scholarships',exact:true}).getAttribute('aria-current'),'page')
    await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'About you',exact:true}).click()
    await page.getByRole('button',{name:'Experience',exact:true}).click()
    await page.getByRole('heading',{name:'Experience',exact:true}).waitFor()
    assert.equal(new URL(page.url()).hash,'#profile/experience')
    await page.reload({waitUntil:'networkidle'})
    await page.getByRole('heading',{name:'Experience',exact:true}).waitFor()
    for(const width of [768,855]){await page.setViewportSize({width,height:1024});assert.equal(await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'About you',exact:true}).isVisible(),true)}
    await page.setViewportSize({width:390,height:844})
    // The already-open dock becomes a modal at this breakpoint; close it first.
    const collapse=page.getByRole('button',{name:/Minimize /})
    if(await collapse.isVisible())await collapse.click()
    await page.locator('summary').filter({hasText:'More'}).click()
    await page.locator('details').filter({has:page.locator('summary').filter({hasText:'More'})}).getByRole('button',{name:'Review',exact:true}).click()
    await page.getByRole('heading',{name:'Profile review',exact:true}).waitFor()
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)
    assert.equal(overflow,false)
    assert.deepEqual(errors,[])
    assert.deepEqual(fixture.unexpected,[])
  }finally{await browser.close()}
})

test('writing family tabs cannot abandon a pending draft load or discard an unsaved draft silently',{skip:!origin,timeout:60000},async()=>{
  assertPreviewReady(origin)
  const browser=await chromium.launch({headless:true})
  let release
  const gate=new Promise(resolve=>{release=resolve})
  let loaded
  const requested=new Promise(resolve=>{loaded=resolve})
  try{
    const context=await browser.newContext({viewport:{width:1600,height:1000},serviceWorkers:'block'})
    await context.addInitScript(()=>localStorage.setItem('lumio-language','en'))
    const fixture=workspaceFixture()
    const id='00000000-0000-4000-8000-000000000091'
    await context.route('**/*',async route=>{
      const url=new URL(route.request().url())
      if(url.origin!==origin)return route.abort()
      const ok=data=>route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})})
      if(url.pathname==='/api/writing')return ok({entries:[{draft_id:id,title:'Synthetic delayed draft',version:1}],total_count:1,next_offset:null})
      if(url.pathname===`/api/writing/${id}`){loaded();await gate;return ok({draft_id:id,title:'Synthetic delayed draft',version:1,text:'Synthetic saved text.',versions:[],proposal:null})}
      if(url.pathname.startsWith('/api/'))return fixture.handle(route)
      return route.continue()
    })
    const page=await context.newPage()
    await page.goto(`${origin}/#writing/${id}`,{waitUntil:'domcontentloaded'})
    await requested
    const tabs=page.getByRole('navigation',{name:'Writing sections'})
    assert.equal(await tabs.getByRole('button',{name:'New draft',exact:true}).isDisabled(),true)
    assert.equal(await tabs.getByRole('button',{name:'Drafts',exact:true}).isDisabled(),true)
    release()
    await page.getByRole('heading',{name:'Synthetic delayed draft · v1'}).waitFor()
    await tabs.getByRole('button',{name:'New draft',exact:true}).click()
    const title=page.getByRole('textbox',{name:'Draft title',exact:true})
    await title.fill('Unsaved synthetic title')
    const editor=page.locator('[contenteditable=true]')
    await editor.fill('Keep this unsaved synthetic draft.')
    page.once('dialog',dialog=>dialog.dismiss())
    await tabs.getByRole('button',{name:'Drafts',exact:true}).click()
    assert.equal(await title.inputValue(),'Unsaved synthetic title')
    assert.equal(await editor.innerText(),'Keep this unsaved synthetic draft.')
    assert.equal(await editor.getAttribute('contenteditable'),'true')
  }finally{release();await browser.close()}
})
