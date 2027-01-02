const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {workspaceFixture} = require('./navigation-catalogue-fixture.cjs')
const {assertPreviewReady} = require('./review-preview.cjs')
const origin=process.env.JINGDONG_NAVIGATION_QA_URL

async function assertSidebarArtwork(page) {
  const scene = page.locator('#workspace-navigation .ember-scenery')
  assert.equal(await scene.count(), 1)
  assert.ok(await scene.isVisible())
  assert.ok((await scene.boundingBox()).height >= 72)
  assert.match(await scene.evaluate(node => getComputedStyle(node).backgroundImage), /\/ember\/window\.webp/)
}

test('Ember keeps the desktop columns, funding destination and mobile drawer functional', {skip:!origin,timeout:60000}, async()=>{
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
      if(url.pathname==='/api/assessments'&&route.request().method()==='GET'){
        return route.fulfill({json:{ok:true,data:{entries:[],total_count:0,next_offset:null}}})
      }
      if(url.pathname.startsWith('/api/'))return fixture.handle(route)
      return route.continue()
    })
    const page=await context.newPage()
    page.on('pageerror',error=>errors.push(error.message))
    await page.goto(origin,{waitUntil:'networkidle'})
    await page.getByRole('heading',{name:'My roadmap'}).waitFor({timeout:10000})
    await page.locator('.assistant-docked').waitFor()
    const rail=await page.locator('.sidebar').boundingBox()
    const main=await page.locator('.main-area').boundingBox()
    const chat=await page.locator('#agent-chat-panel').boundingBox()
    await assertSidebarArtwork(page)
    assert.equal(rail.width,178)
    assert.equal(main.x,rail.width)
    assert.equal(main.width,1600-rail.width-chat.width)
    const navigation=page.getByRole('navigation',{name:'Main navigation'})
    await navigation.getByRole('button',{name:'Explore',exact:true}).click()
    await page.getByRole('navigation',{name:'Explore sections'}).getByRole('button',{name:'Scholarships',exact:true}).click()
    await page.getByRole('heading',{name:'Scholarships',exact:true}).waitFor()
    await assertSidebarArtwork(page)
    assert.equal(await page.getByRole('navigation',{name:'Explore sections'}).getByRole('button',{name:'Scholarships',exact:true}).getAttribute('aria-current'),'page')
    await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Profile',exact:true}).click()
    await page.getByRole('button',{name:'Experience',exact:true}).click()
    await page.getByRole('heading',{name:'Experience',exact:true}).waitFor()
    assert.equal(new URL(page.url()).hash,'#profile/experience')
    await page.reload({waitUntil:'networkidle'})
    await page.getByRole('heading',{name:'Experience',exact:true}).waitFor()
    for(const width of [768,855,390]){
      await page.setViewportSize({width,height:844})
      if(width===768){
        await page.locator('#agent-chat-panel[aria-modal=true]').waitFor()
        await page.getByRole('button',{name:'Minimize Wren'}).click()
      }
      await page.locator('.mobile-menu').click()
      await navigation.getByRole('button',{name:'Profile',exact:true}).waitFor()
      await assertSidebarArtwork(page)
      if(width===390){
        await page.setViewportSize({width,height:600})
        await assertSidebarArtwork(page)
        await page.locator('.ember-settings').click({trial:true})
        await navigation.getByRole('button',{name:'Review',exact:true}).click()
      }else await page.keyboard.press('Escape')
      await navigation.waitFor({state:'hidden'})
    }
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
    const attempts=[], errors=[]
    await context.route('**/*',async route=>{
      const url=new URL(route.request().url())
      if(url.origin!==origin)return route.abort()
      const ok=data=>route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})})
      if(url.pathname==='/api/assessments'&&route.request().method()==='GET'){
        return ok({entries:[],total_count:0,next_offset:null})
      }
      if(url.pathname==='/api/writing'&&route.request().method()==='POST'){
        attempts.push(route.request().postDataJSON())
        return route.fulfill({status:422,json:{ok:false,error:{code:'validation_error',message:'Check the synthetic draft.'}}})
      }
      if(url.pathname==='/api/writing'&&route.request().method()==='GET')return ok({entries:[{draft_id:id,title:'Synthetic delayed draft',version:1}],total_count:1,next_offset:null})
      if(url.pathname===`/api/writing/${id}`&&route.request().method()==='GET'){loaded();await gate;return ok({draft_id:id,title:'Synthetic delayed draft',version:1,text:'Synthetic saved text.',versions:[],proposal:null})}
      if(url.pathname.startsWith('/api/'))return fixture.handle(route)
      return route.continue()
    })
    const page=await context.newPage()
    page.on('pageerror',error=>errors.push(error.message))
    await page.goto(`${origin}/#writing/${id}`,{waitUntil:'domcontentloaded'})
    await requested
    const library=page.getByRole('region',{name:'Drafts',exact:true})
    const create=library.getByRole('button',{name:'New draft',exact:true})
    const drafts=library.getByRole('navigation',{name:'Writing sections'}).getByRole('button',{name:'Drafts',exact:true})
    const existing=library.getByRole('button',{name:'Open draft: Synthetic delayed draft',exact:true})
    for(const control of [create,drafts,existing])assert.equal(await control.isDisabled(),true)
    release()
    await page.getByTestId('writing-draft-meta').waitFor()
    assert.equal(await page.getByTestId('writing-draft-meta').innerText(),'Version 1')
    const title=page.getByRole('textbox',{name:'Draft title',exact:true})
    const editor=page.getByRole('textbox',{name:'Draft content',exact:true})
    assert.equal(await title.inputValue(),'Synthetic delayed draft')
    assert.equal(await editor.innerText(),'Synthetic saved text.')
    await create.click()
    await title.fill('Unsaved synthetic title')
    let warning
    page.once('dialog',dialog=>{warning=dialog.message();return dialog.dismiss()})
    await drafts.click()
    assert.equal(warning,'Discard the unsaved draft title?')
    assert.equal(await title.inputValue(),'Unsaved synthetic title')
    assert.deepEqual(attempts,[])

    // Switching with a body now saves first. A rejected save must leave the editor intact.
    await editor.fill('Keep this unsaved synthetic draft.')
    await drafts.click()
    await page.getByRole('alert').filter({hasText:'This change was not saved. Your edits are still here.'}).waitFor()
    assert.equal(attempts.length,1)
    assert.equal(attempts[0].title,'Unsaved synthetic title')
    assert.equal(attempts[0].text,'Keep this unsaved synthetic draft.')
    assert.equal(await title.inputValue(),attempts[0].title)
    assert.equal(await editor.innerText(),attempts[0].text)
    assert.equal(await editor.getAttribute('contenteditable'),'true')
    assert.deepEqual(errors,[])
    assert.deepEqual(fixture.unexpected,[])
  }finally{release();await browser.close()}
})
