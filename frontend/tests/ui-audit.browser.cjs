const assert = require('node:assert/strict')
const {test} = require('node:test')
const {withReviewFixture, button} = require('./review-preview.cjs')
const origin = process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL
const options = {skip:!origin,timeout:45000}

test('Gmail failure ends loading and retry can recover inside its disclosure',options,async()=>{
  let calls=0
  await withReviewFixture(async page=>{
    const disclosure=page.locator('details.settings-integration')
    await disclosure.locator(':scope > summary').click()
    await page.getByText(/^Connection check failed/).waitFor()
    assert.equal(await page.getByText('Checking connection…',{exact:true}).count(),0)
    await button(disclosure,'Refresh connection').click()
    await page.getByText(/^Not connected/).waitFor()
    assert.equal(await page.getByText(/^Connection check failed/).count(),0)
  },{hash:'settings',intercept:async(route,url)=>{
    if(url.pathname!='/api/gmail')return false
    calls++
    await route.fulfill({status:calls===1?503:200,contentType:'application/json',body:JSON.stringify(calls===1
      ?{ok:false,error:{code:'service_unavailable',message:'Synthetic outage'}}
      :{ok:true,data:{state:'disconnected',account:null,last_successful_check:null}})})
    return true
  }})
})

for(const width of [1440,768,390,320])test(`Audit navigation and controls fit at ${width}px`,options,async()=>{
  await withReviewFixture(async page=>{
    await page.getByRole('region',{name:'Current step checklist'}).waitFor()
    await page.waitForFunction(()=>performance.getEntriesByType('resource').some(entry=>entry.name.endsWith('/api/home/journey')&&entry.responseEnd>0))
    if(width<=768){
      const checklist=await page.getByRole('region',{name:'Current step checklist'}).boundingBox()
      const journey=await page.getByRole('region',{name:'Your route',exact:true}).boundingBox()
      assert(checklist.y<journey.y,'Current checklist must precede the long route')
      await page.getByRole('button',{name:/Open Wren/}).filter({visible:true}).click()
      await page.locator('.assistant-panel-open').waitFor()
      await page.keyboard.press('Escape')
    }
    await page.goto(origin+'/#explore/universities')
    const search=page.getByRole('textbox',{name:'Search universities, programmes or cities',exact:true})
    await search.waitFor()
    assert((await search.boundingBox()).height>=44)
    for(const label of ['Universities','Scholarships','Matches','Saved']){
      const tab=button(page,label).filter({visible:true}).first()
      const rect=await tab.boundingBox()
      assert(rect.x>=0&&rect.x+rect.width<=width+1,label+' must remain visible')
    }
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    await page.goto(origin+'/#writing')
    const newDraft=button(page,/^(New draft|新文稿)$/)
    await newDraft.waitFor()
    assert.equal(await newDraft.count(),1)
    await newDraft.click()
    await button(page,'Bold').waitFor()
    assert.equal(await button(page,'加粗').count(),0)
    assert(await page.getByRole('textbox',{name:'Draft title',exact:true}).isVisible())
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    await page.goto(origin+'/#guide')
    await page.getByRole('heading',{name:'The application guide',exact:true}).waitFor()
    const chapter=page.getByRole('combobox',{name:'Chapter',exact:true})
    if(width<=390)assert(await chapter.isVisible(),'Mobile chapter selector must be available')
    if(await chapter.isVisible()){
      await chapter.selectOption('programme')
      await page.getByRole('heading',{name:'Read requirements without filling the gaps yourself',exact:true}).waitFor()
      await chapter.selectOption('')
      await page.getByRole('heading',{name:'The application guide',exact:true}).waitFor()
    }
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  },{width,intercept:async(route,url)=>{
    if(url.pathname!='/api/writing')return false
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ok:true,data:{entries:[],total_count:0,offset:0,limit:20}})})
    return true
  }})
})
