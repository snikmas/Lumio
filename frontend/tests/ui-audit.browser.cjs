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
      const checklist=page.getByRole('region',{name:'Current step checklist'})
      const journey=await page.getByRole('region',{name:'Your route',exact:true}).boundingBox()
      assert.ok((await checklist.boundingBox()).y>=journey.y+journey.height,'The approved route precedes the milestone rail')
      const jump=button(page,/ checklist$/i)
      assert.ok((await jump.boundingBox()).y<journey.y,'The checklist shortcut must precede the route')
      await jump.press('Enter')
      assert.ok(await checklist.evaluate(node=>{
        const rect=node.getBoundingClientRect()
        return document.activeElement===node&&rect.top<window.innerHeight&&rect.bottom>0
      }),'Keyboard users can skip the entire route to the current checklist')
      await page.getByRole('button',{name:/Open Wren/}).filter({visible:true}).click()
      await page.locator('.assistant-panel-open').waitFor()
      await page.keyboard.press('Escape')
    }
    await page.goto(origin+'/#explore/universities')
    const search=page.getByRole('textbox',{name:'Search universities, programmes or cities',exact:true})
    await search.waitFor()
    assert((await search.boundingBox()).height>=40,'Compact search keeps a usable input height')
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
    if(width<=390){
      assert(await chapter.isVisible(),'Mobile chapter selector must be available')
      const picker=await chapter.boundingBox()
      assert.ok(picker.y>=0&&picker.y+picker.height<=64,'Chapter navigation belongs in the mobile toolbar')
      assert.ok(picker.width>=80,'Chapter selection remains usable')
    }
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

test('approved workspace layouts keep controls and rails in the served desktop shell',options,async()=>{
  await withReviewFixture(async(page,{requests})=>{
    const main=page.getByRole('main')
    const heading=name=>main.getByRole('heading',{name,exact:true})
    async function rightOf(left,right) {
      await left.waitFor()
      await right.waitFor()
      const a=await left.boundingBox(),b=await right.boundingBox()
      assert.ok(b.x>=a.x+a.width,'The rail must sit beside the content')
      assert.ok(b.y<a.y+a.height && a.y<b.y+b.height,'Both columns should start in the same row')
    }
    await page.locator('.workspace-shell.assistant-docked').waitFor()
    await page.evaluate(()=>document.fonts.ready)
    const route=main.getByRole('region',{name:'Your route',exact:true})
    const knowledge=main.getByRole('region',{name:'Knowledge library',exact:true})
    await route.waitFor()
    await knowledge.waitFor()
    assert.ok((await knowledge.boundingBox()).y>=((await route.boundingBox()).y+(await route.boundingBox()).height),'Knowledge follows the compact roadmap')
    await rightOf(main.getByRole('region',{name:'Current step checklist'}),knowledge)
    const panel=page.locator('#agent-chat-panel')
    assert.equal(await panel.getAttribute('aria-hidden'),'false')
    assert.equal(Math.round((await panel.boundingBox()).width),298)
    await button(panel,'Minimize Wren').click()
    const dates=main.getByRole('region',{name:'Application attention and dates'})
    assert.ok((await dates.boundingBox()).y>(await route.boundingBox()).y)

    await page.goto(origin+'/#profile')
    await heading('Your record.').waitFor()
    await rightOf(main.getByRole('list',{name:'Profile targets'}),main.getByRole('complementary',{name:'Profile completeness'}))
    await button(main,'Edit Education').click()
    await heading('Edit profile facts').waitFor()
    await button(main,'View saved profile').click()
    await button(main,'Experience').click()
    await heading('Experience').waitFor()
    await button(main,'Facts').click()
    await heading('Education').waitFor()

    await page.goto(origin+'/#writing')
    const paper=main.getByRole('textbox',{name:'Draft content'})
    await rightOf(main.getByRole('region',{name:'Drafts',exact:true}),main.getByRole('textbox',{name:'Draft title'}))
    await rightOf(paper,main.getByRole('complementary',{name:'Checks and versions'}))

    await page.goto(origin+'/#review')
    const readers=main.getByRole('tablist',{name:'Readers'}).getByRole('tab')
    await readers.first().waitFor()
    assert.equal(await readers.count(),4)
    for(const reader of await readers.all()){
      assert.ok((await reader.locator('img').boundingBox()).width>155)
    }
    await readers.nth(2).click()
    await heading('Opportunity reader').waitFor()
    await rightOf(main.getByRole('article'),main.getByRole('complementary',{name:'Panel summary'}))

    await page.goto(origin+'/#guide')
    const before=main.getByRole('button',{name:/Before you start/})
    await rightOf(before,main.getByRole('complementary'))
    await before.focus()
    await before.press('ArrowDown')
    assert.ok(await main.getByRole('button',{name:/Choosing programmes/}).evaluate(node=>node===document.activeElement))
    await page.keyboard.press('Enter')
    await heading('Read requirements without filling the gaps yourself').waitFor()
    await main.getByRole('link',{name:'Separate the deadlines'}).click()
    assert.ok(await page.locator('#guide-programme-2').evaluate(node=>node===document.activeElement))
    await button(main,'All chapters').click()
    await heading('The application guide').waitFor()
    assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
  },{width:1440,intercept:async(route,url)=>{
    if(route.request().method()!=='GET'||!['/api/writing','/api/assessments'].includes(url.pathname))return false
    await route.fulfill({json:{ok:true,data:{entries:[],total_count:0,next_offset:null}}})
    return true
  }})
})

test('the five studio pages use the approved 810px layout and keep navigation reachable',options,async()=>{
  await withReviewFixture(async(page,{requests})=>{
    const main=page.getByRole('main')
    const drawer=main.locator('button[aria-controls="workspace-navigation"]')
    async function checkHeading(){
      const heading=main.getByRole('heading',{level:1})
      await heading.waitFor()
      await page.evaluate(()=>document.fonts.ready)
      assert.equal((await heading.boundingBox()).x,20)
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    }
    async function oneRow(items,count){
      await items.first().waitFor()
      assert.equal(await items.count(),count)
      const boxes=await items.evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect()))
      for(const [index,box] of boxes.entries()){
        assert.equal(box.y,boxes[0].y)
        assert.ok(box.width>100)
        if(index)assert.ok(box.x>=boxes[index-1].right)
      }
    }
    await main.getByRole('region',{name:'Your route',exact:true}).waitFor()
    await checkHeading()
    await drawer.click()
    const dialog=page.getByRole('dialog')
    await button(dialog,'Profile').waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
    assert.ok(await drawer.evaluate(node=>node===document.activeElement))
    await drawer.click()
    await button(dialog,'Profile').click()
    await dialog.waitFor({state:'hidden'})
    await oneRow(main.getByRole('list',{name:'Profile targets'}).getByRole('listitem'),5)
    await checkHeading()
    for(const width of [981,1101,1280]){
      await page.setViewportSize({width,height:1000})
      const targets=main.getByRole('list',{name:'Profile targets'})
      const labels=targets.getByRole('listitem').locator('span:first-child')
      await page.waitForFunction(()=>document.querySelector('main').getBoundingClientRect().x===178)
      assert.equal(await labels.count(),5)
      assert.ok(await labels.evaluateAll(nodes=>nodes.every(node=>
        node.clientHeight<=Math.ceil(parseFloat(getComputedStyle(node).lineHeight))&&node.scrollWidth<=node.clientWidth
      )),`Target labels must fit one line at ${width}px`)
    }
    await page.setViewportSize({width:810,height:1000})
    await page.goto(origin+'/#writing')
    const title=main.getByRole('textbox',{name:'Draft title'})
    await title.waitFor()
    await checkHeading()
    const drafts=main.getByRole('region',{name:'Drafts',exact:true})
    const library=await drafts.boundingBox()
    assert.ok((await title.boundingBox()).x>=library.x+library.width,'The compact tablet workspace keeps its draft library beside the document')
    await page.setViewportSize({width:700,height:1000})
    const narrowLibrary=await drafts.boundingBox()
    assert.ok((await title.boundingBox()).y>=narrowLibrary.y+narrowLibrary.height,'Narrow Writing stacks the library before the document')
    await page.setViewportSize({width:810,height:1000})
    await page.goto(origin+'/#review')
    await oneRow(main.getByRole('tablist',{name:'Readers'}).getByRole('tab'),4)
    await checkHeading()
    await page.goto(origin+'/#guide')
    await main.getByRole('heading',{name:'The application guide',exact:true}).waitFor()
    await checkHeading()
    const last=await button(main,/After you apply/).boundingBox()
    assert.ok((await main.getByRole('complementary').boundingBox()).y>=last.y+last.height)
    assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
  },{width:810,intercept:async(route,url)=>{
    if(!['/api/writing','/api/assessments'].includes(url.pathname))return false
    await route.fulfill({json:{ok:true,data:{entries:[],total_count:0,next_offset:null}}})
    return true
  }})
})

for(const language of ['en','zh-CN'])test(`Mobile drawers keep one current primary destination in ${language}`,options,async()=>{
  await withReviewFixture(async page=>{
    const label=(en,zh)=>language==='en'?en:zh
    const navigation=name=>page.getByRole('navigation',{name,exact:true})
    const primary=navigation(label('Main navigation','主导航'))
    const explore=navigation(label('Explore sections','探索分区'))
    const profile=navigation(label('Profile sections','个人资料分区'))
    const drawer=page.locator('#workspace-navigation')
    async function openDrawer(){
      await page.locator('.mobile-menu').click()
      await drawer.waitFor()
    }
    async function checkCurrent(destination,sections,expectedPrimary){
      const current='[aria-current="page"]:visible'
      await button(sections,destination).waitFor()
      assert.deepEqual(await sections.locator(current).allTextContents(),[destination])
      await openDrawer()
      assert.deepEqual(await primary.locator(current).allTextContents(),[expectedPrimary])
      const controls=primary.locator('.nav-item')
      assert.equal(await controls.count(),8)
      assert.ok(await controls.evaluateAll(nodes=>nodes.every(node=>node.getBoundingClientRect().height>=44)),'Drawer destinations provide touch-sized controls')
      await page.keyboard.press('Escape')
      await drawer.waitFor({state:'hidden'})
    }
    await openDrawer()
    await primary.locator(`.nav-item[title="${label('Saved','收藏')}"]`).click()
    await checkCurrent(label('Saved','收藏'),explore,label('Saved','收藏'))
    await button(explore,label('Scholarships','奖学金')).click()
    await checkCurrent(label('Scholarships','奖学金'),explore,label('Explore','探索'))
    await openDrawer()
    await button(primary,label('Profile','我的资料')).click()
    await button(profile,label('Documents','文档')).click()
    await checkCurrent(label('Documents','文档'),profile,label('Profile','我的资料'))
  },{width:390,language})
})

test('desktop navigation remembers both its width and visibility across pages, reloads and drawers',options,async()=>{
  await withReviewFixture(async(page,{reload})=>{
    const sidebar=page.locator('#workspace-navigation')
    async function checkSidebar(expectedWidth){
      await button(page,'Collapse sidebar').waitFor()
      assert.equal((await sidebar.boundingBox()).width,expectedWidth)
      const links=sidebar.locator('.nav-item')
      assert.equal(await links.count(),8)
      assert.deepEqual(await links.evaluateAll(nodes=>nodes.map(node=>node.title)),
        ['Home','Explore','Profile','Writing','Saved','Applications','Review','Guide'])
      assert.ok(await links.evaluateAll(nodes=>nodes.every(node=>{
        const icon=node.querySelector('svg').getBoundingClientRect()
        const label=node.querySelector('span').getBoundingClientRect()
        return node.clientWidth>=node.scrollWidth&&label.width>0&&label.height>0&&label.left>=icon.right
      })))
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    }
    await checkSidebar(178)
    const resize=page.getByRole('separator',{name:'Resize navigation',exact:true})
    await resize.focus()
    for(let step=0;step<5;step++)await resize.press('ArrowRight')
    await checkSidebar(238)
    await button(sidebar,'Profile').click()
    await page.getByRole('heading',{name:'Your record.',exact:true}).waitFor()
    await reload()
    await checkSidebar(238)
    await page.setViewportSize({width:1024,height:900})
    await checkSidebar(238)
    await button(page,'Collapse sidebar').click()
    await sidebar.waitFor({state:'hidden'})
    await button(page,'Expand sidebar').waitFor()
    assert.equal((await page.getByRole('main').boundingBox()).x,0)
    await page.setViewportSize({width:810,height:900})
    await sidebar.waitFor({state:'hidden'})
    const assistant=page.locator('#agent-chat-panel')
    await page.waitForFunction(()=>document.getElementById('agent-chat-panel').getAttribute('aria-modal')==='true')
    assert.equal(await assistant.getAttribute('aria-modal'),'true')
    await button(assistant,'Minimize Wren').click()
    await page.locator('.mobile-menu').click()
    await button(sidebar,'Home').click()
    await page.setViewportSize({width:1440,height:900})
    await sidebar.waitFor({state:'hidden'})
    await reload()
    await sidebar.waitFor({state:'hidden'})
    await button(page,'Expand sidebar').click()
    await checkSidebar(238)
  },{width:1440})
})

test('Workspace search routes page names, keeps the award scope and resets between visits',options,async()=>{
  await withReviewFixture(async(page,{requests})=>{
    const dialog=page.getByRole('dialog',{name:'Search workspace'})
    const input=dialog.getByRole('textbox',{name:'Search'})
    async function search(term){
      await page.keyboard.press('Control+k')
      await input.waitFor()
      assert.equal(await input.inputValue(),'')
      assert.ok(await input.evaluate(node=>node===document.activeElement))
      await input.fill(term)
      await input.press('Enter')
      await dialog.waitFor({state:'hidden'})
    }
    await button(page,'I need a scholarship').click()
    const awards=page.getByRole('searchbox',{name:'Search scholarships'})
    await awards.waitFor()
    await search('CAS-ANSO')
    assert.equal(await awards.inputValue(),'CAS-ANSO')
    for(const [term,hash] of [
      ['PROFILE','profile'],['Experience','profile/experience'],['Documents','documents'],
      ['Explore','explore/universities'],['Saved','saved'],['Plan','applications/plan'],
      ['Applications','applications/records'],['Scholarships','explore/scholarships'],
      ['奖学金','explore/scholarships'],['指南','guide'],
    ]){
      await search(term)
      await page.waitForURL(url=>url.hash==='#'+hash)
    }
    await button(page,'Search workspace').click()
    await input.fill('Tideline')
    await input.press('ArrowDown')
    assert.ok(await button(dialog,'Search the catalogue for “Tideline”').evaluate(node=>node===document.activeElement))
    await page.keyboard.press('Escape')
    assert.ok(await button(page,'Search workspace').evaluate(node=>node===document.activeElement))
    assert.deepEqual(requests.filter(r=>r.method!=='GET'),[])
  })
})

test('Tablet navigation opens from Explore and Settings and links directly to application records',options,async()=>{
  await withReviewFixture(async(page,{requests})=>{
    for(const hash of ['explore/universities','settings','saved','documents','applications/plan']){
      await page.goto(origin+'/#'+hash)
      const drawer=page.locator('#workspace-navigation')
      await drawer.waitFor({state:'hidden'})
      const menu=page.locator('.mobile-menu')
      await menu.press('Enter')
      await drawer.waitFor()
      assert.equal(await menu.getAttribute('aria-expanded'),'true')
      await button(drawer,'My applications').press('Enter')
      await page.waitForURL('**/#applications/records')
      await drawer.waitFor({state:'hidden'})
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    }
    assert.deepEqual(requests.filter(r=>r.method!=='GET'),[])
  },{width:810})
})

test('Selected portrait appears in the header and in a contextual Wren greeting',options,async()=>{
  await withReviewFixture(async(page,{requests,reload})=>{
    await page.evaluate(()=>localStorage.setItem('jingdong-assistant-avatar-v1','boy-02'))
    await reload()
    const portrait='.companion-art-full-portrait:has(img[src="/avatars/boy-02.webp"])'
    await button(page,'Open Wren').locator(portrait).waitFor()
    await button(page,'Open Wren').click()
    const greeting=page.locator('.assistant-welcome-avatar'+portrait)
    await greeting.waitFor()
    if(process.env.JINGDONG_QA_ISOLATED_COMPONENTS!=='1'){
      for(const image of [greeting,button(page,'Open Wren').locator(portrait)]){
        assert.ok(await image.evaluate(async node=>{
          const img=node.querySelector('img')
          await img.decode()
          const box=node.getBoundingClientRect(),art=img.getBoundingClientRect()
          return img.naturalWidth>0&&art.left<=box.left&&art.right>=box.right&&art.height>=box.height
        }))
      }
    }
    await button(page,'How do I check funding eligibility?').waitFor()
    assert.deepEqual(requests.filter(r=>r.method!=='GET'),[])
  },{hash:'explore/scholarships'})
})

test('Workspace search distinguishes campuses and opens the selected application',options,async()=>{
  const {workspaceFixture,firstApplication,secondApplication}=require('./navigation-catalogue-fixture.cjs')
  const other=structuredClone(secondApplication)
  other.application.draft.target={...firstApplication.application.draft.target,campus:'Other campus',study_mode:'Evening'}
  await withReviewFixture(async(page,{requests})=>{
    await page.getByRole('region',{name:'Application overview'}).waitFor()
    await page.keyboard.press('Control+k')
    const dialog=page.getByRole('dialog',{name:'Search workspace'})
    await dialog.getByRole('textbox').fill('tidal')
    const results=dialog.getByRole('button',{name:/^Application ·/})
    await results.nth(1).waitFor()
    assert.equal(new Set(await results.allTextContents()).size,2)
    await dialog.getByRole('button',{name:/Other campus · Evening/}).click()
    await page.waitForURL('**/#applications/records/'+other.application.application_id)
    assert.deepEqual(requests.filter(r=>r.method!=='GET'),[])
  },{fixture:workspaceFixture({applications:[firstApplication,other]})})
})

test('Saved keeps the primary action legible on the Ember accent',options,async()=>{
  await withReviewFixture(async page=>{
    const action=button(page.getByRole('main'),'Explore universities')
    await action.waitFor()
    const contrast=await action.evaluate(node=>{
      function luminance(value) {
        const [r,g,b]=value.match(/[\d.]+/g).slice(0,3).map(channel=>{
          const c=Number(channel)/255
          return c<=0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4
        })
        return 0.2126*r+0.7152*g+0.0722*b
      }
      const style=getComputedStyle(node)
      const text=luminance(style.color), fill=luminance(style.backgroundColor)
      return (Math.max(text,fill)+0.05)/(Math.min(text,fill)+0.05)
    })
    assert.ok(contrast>=4.5,'Saved action label must contrast with its background')
  },{hash:'saved',width:1366})
})
