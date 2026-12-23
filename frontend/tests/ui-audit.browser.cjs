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
    await button(page.getByRole('region',{name:'Where are you starting from?'}),'Skip').click()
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
    const explore=page.getByRole('navigation',{name:'Explore sections'})
    assert.deepEqual(await explore.getByRole('button').allTextContents(),['Universities','Scholarships','Matches'])
    for(const label of ['Universities','Scholarships','Matches']){
      const tab=button(page,label).filter({visible:true}).first()
      const rect=await tab.boundingBox()
      assert(rect.x>=0&&rect.x+rect.width<=width+1,label+' must remain visible')
    }
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    await page.goto(origin+'/#writing')
    await page.getByRole('textbox',{name:'Draft title',exact:true}).waitFor()
    await page.getByRole('region',{name:'Drafts',exact:true}).waitFor({state:'detached'})
    await page.getByText('More',{exact:true}).press('Enter')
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
      const cover=page.locator('main header img').last()
      assert.ok((await cover.boundingBox()).y>=(await page.locator('.topbar').boundingBox()).height,'The whole chapter cover clears the toolbar')
      await chapter.selectOption('')
      await page.getByRole('heading',{name:'The application guide',exact:true}).waitFor()
    }
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  },{width,intercept:async(route,url)=>{
    if(url.pathname!='/api/writing')return false
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ok:true,data:{entries:[],total_count:0,next_offset:null,offset:0,limit:20}})})
    return true
  }})
})

async function populatedStudio(route,url){
  if(route.request().method()!=='GET')return false
  if(url.pathname==='/api/profile'){
    await route.fulfill({json:{ok:true,data:{version:1,documents:[],fields:{
      education:'Synthetic school',background:'',budget:null,degree_goal:'master',subject_goal:'Statistics',
      destinations:['China'],intake_goal:'2027',study_preferences:'',
    }}}})
    return true
  }
  const draft={draft_id:'808e5d54-6fa8-4d97-ab10-000000000001',title:'Synthetic draft',version:1}
  if(url.pathname==='/api/writing/'+draft.draft_id){
    await route.fulfill({json:{ok:true,data:{...draft,text:'I am passionate about botany.',proposal:null,brief:null,brief_version:0,
      versions:[{version:1,kind:'original',created_at:'2026-12-12T10:00:00Z',proposal_id:null}]}}})
    return true
  }
  if(!['/api/writing','/api/assessments'].includes(url.pathname))return false
  const entries=url.pathname==='/api/writing'?[draft]:[]
  await route.fulfill({json:{ok:true,data:{entries,total_count:entries.length,next_offset:null}}})
  return true
}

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
    await heading('Your profile').waitFor()
    const plans=main.getByRole('region',{name:'Study plans',exact:true})
    const education=main.getByRole('region',{name:'Education',exact:true})
    const profileTabs=main.getByRole('navigation',{name:'Profile sections',exact:true})
    await rightOf(plans,education)
    await rightOf(main.getByRole('region',{name:'Budget',exact:true}),main.getByRole('region',{name:'Documents',exact:true}))
    assert.equal(await button(main,'Edit profile').count(),1)
    await button(main,'Edit profile').click()
    await heading('Edit profile').waitFor()
    await button(main,'Cancel').click()
    await button(profileTabs,'Résumé').click()
    await button(main,'Print résumé').waitFor()
    await heading('Experience').waitFor()
    await rightOf(education,plans)
    await button(profileTabs,'Overview').click()
    await heading('Education').waitFor()
    assert.equal(await button(profileTabs,'Overview').getAttribute('aria-current'),'page')

    await page.goto(origin+'/#writing')
    const paper=main.getByRole('textbox',{name:'Draft content'})
    const catalogue=main.getByRole('region',{name:'Drafts',exact:true})
    await catalogue.getByRole('searchbox',{name:'Search drafts'}).waitFor()
    assert.equal(await paper.count(),0)
    await button(catalogue,'Open draft: Synthetic draft').click()
    await heading('Local checks').waitFor()
    await heading('Versions').waitFor()
    assert.equal(await catalogue.count(),0)
    await button(main,'Drafts').waitFor()
    await rightOf(paper,main.getByRole('region',{name:'Checks and versions'}))

    const sidebar=page.locator('#workspace-navigation')
    await button(page,'Open Wren').click()
    await button(main,'Focus mode').click()
    await sidebar.waitFor({state:'hidden'})
    assert.equal(await panel.getAttribute('aria-hidden'),'true')
    assert.equal(await main.getByRole('region',{name:'Checks and versions'}).count(),0)
    await button(page,'Open Wren').click()
    await button(panel,'Minimize Wren').click()
    await button(main,'Show tools').click()
    await sidebar.waitFor()
    await page.locator('.workspace-shell.assistant-docked').waitFor()
    await button(panel,'Minimize Wren').click()
    await page.goto(origin+'/#review')
    const readers=main.getByRole('tablist',{name:'Review perspectives'}).getByRole('tab')
    await readers.first().waitFor()
    assert.equal(await readers.count(),4)
    for(const reader of await readers.all()){
      const portrait=reader.locator('img')
      const {width,height}=await portrait.boundingBox()
      assert.ok(width>=32&&width<=36&&height===width,'Reader portraits leave the review in view')
    }
    await readers.nth(2).click()
    await heading('What could you build on?').waitFor()
    assert.equal(await readers.nth(2).getAttribute('aria-selected'),'true')
    assert.equal(await main.getByRole('tablist',{name:'Review perspectives'}).count(),1)
    const setup=main.locator('#review-assessment-controls > summary')
    assert.ok((await setup.boundingBox()).y<(await readers.first().boundingBox()).y)
    await rightOf(main.getByRole('article'),main.getByRole('complementary',{name:'Panel summary'}))

    await page.goto(origin+'/#guide')
    const before=main.getByRole('button',{name:/Before you start/})
    await rightOf(before,main.getByRole('complementary'))
    await before.focus()
    await before.press('ArrowDown')
    assert.ok(await main.getByRole('button',{name:/Choosing programmes/}).evaluate(node=>node===document.activeElement))
    await page.keyboard.press('Enter')
    await heading('Read requirements without filling the gaps yourself').waitFor()
    assert.ok(await heading('Read requirements without filling the gaps yourself').evaluate(el=>el===document.activeElement))
    const back=await button(main,'All chapters').boundingBox()
    assert.ok(back.y>=(await page.locator('.topbar').boundingBox()).height,'The return button clears the sticky bar')
    await main.getByRole('link',{name:'Separate the deadlines'}).click()
    assert.ok(await page.locator('#guide-programme-2').evaluate(node=>node===document.activeElement))
    await button(main,'All chapters').click()
    await heading('The application guide').waitFor()
    assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
  },{width:1440,intercept:populatedStudio})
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
    await oneRow(main.locator('[data-card="profile-goals"], [data-card="profile-education"]'),2)
    await oneRow(main.locator('[data-card="profile-budget"], [data-card="profile-documents"]'),2)
    const profileHeading=main.getByRole('heading',{name:'Your profile',exact:true})
    const profileTabs=main.getByRole('navigation',{name:'Profile sections',exact:true})
    await profileHeading.waitFor()
    await page.evaluate(()=>document.fonts.ready)
    assert.equal((await profileTabs.boundingBox()).x,16)
    assert.ok((await profileHeading.boundingBox()).y>=(await profileTabs.boundingBox()).y+(await profileTabs.boundingBox()).height)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    for(const width of [981,1101,1280]){
      await page.setViewportSize({width,height:1000})
      const targets=main.getByRole('region',{name:'Study plans',exact:true})
      const labels=targets.locator('dt')
      await page.waitForFunction(()=>document.querySelector('main').getBoundingClientRect().x===178)
      assert.deepEqual(await labels.allTextContents(),['Subject','Degree','Destination','Intake'])
      await main.getByRole('region',{name:'Budget',exact:true}).getByRole('button',{name:'Set a budget'}).waitFor()
      assert.ok(await labels.evaluateAll(nodes=>nodes.every(node=>{
        const text=document.createRange()
        text.selectNodeContents(node)
        return text.getClientRects().length===1 && node.scrollWidth<=node.clientWidth
      })),`Target labels must fit one line at ${width}px`)
    }
    await page.setViewportSize({width:810,height:1000})
    await page.goto(origin+'/#writing')
    const title=main.getByRole('textbox',{name:'Draft title'})
    const drafts=main.getByRole('region',{name:'Drafts',exact:true})
    for(const width of [810,700,390]){
      await page.setViewportSize({width,height:1000})
      await drafts.waitFor()
      if(await page.locator('.assistant-backdrop').isVisible())await page.keyboard.press('Escape')
      await page.locator('.assistant-backdrop').waitFor({state:'hidden'})
      assert.equal(await title.count(),0)
      assert.ok((await drafts.boundingBox()).width>width*0.75)
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      await button(drafts,'Open draft: Synthetic draft').click()
      await page.getByTestId('writing-draft-meta').waitFor()
      assert.equal(await title.inputValue(),'Synthetic draft')
      assert.equal(await drafts.count(),0)
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      await button(main,'Drafts').click()
      await drafts.waitFor()
    }
    await page.setViewportSize({width:810,height:1000})
    await page.goto(origin+'/#review')
    const perspectives=main.getByRole('tablist',{name:'Review perspectives'}).getByRole('tab')
    await perspectives.first().waitFor()
    const boxes=await perspectives.evaluateAll(items=>items.map(item=>item.getBoundingClientRect()))
    assert.equal(boxes.length,4)
    assert.equal(boxes[0].y,boxes[1].y)
    assert.equal(boxes[2].y,boxes[3].y)
    assert.ok(boxes[2].y>=boxes[0].bottom&&boxes[0].right<=boxes[1].left)
    assert.ok(boxes.every(box=>box.height>=44&&box.width>100))
    await checkHeading()
    await page.goto(origin+'/#guide')
    await main.getByRole('heading',{name:'The application guide',exact:true}).waitFor()
    await checkHeading()
    const last=await button(main,/After you apply/).boundingBox()
    assert.ok((await main.getByRole('complementary').boundingBox()).y>=last.y+last.height)
    assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
  },{width:810,intercept:populatedStudio})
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
    const languageButton=drawer.locator('.language-switch')
    await languageButton.click()
    assert.equal(await drawer.getByRole('menuitemradio').count(),2)
    await page.keyboard.press('Escape')
    assert.ok(await drawer.isVisible())
    assert.ok(await button(drawer,label('Settings','设置')).isVisible())
    await primary.locator(`.nav-item[title="${label('Saved','收藏')}"]`).click()
    await page.waitForURL(url=>url.hash.startsWith('#saved'))
    assert.equal(await explore.count(),0)
    await openDrawer()
    assert.deepEqual(await primary.locator('[aria-current="page"]:visible').allTextContents(),[label('Saved','收藏')])
    await button(primary,label('Explore','探索')).click()
    await button(explore,label('Scholarships','奖学金')).click()
    await checkCurrent(label('Scholarships','奖学金'),explore,label('Explore','探索'))
    await openDrawer()
    await button(primary,label('Profile','我的资料')).click()
    assert.equal(await button(profile,label('Overview','概览')).getAttribute('aria-current'),'page')
    await button(profile,label('Résumé','简历')).click()
    await checkCurrent(label('Résumé','简历'),profile,label('Profile','我的资料'))
    const documents=page.getByRole('region',{name:label('Documents','文档'),exact:true})
    await button(documents,label('Add document','添加文档')).click()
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
    await page.getByRole('heading',{name:'Your profile',exact:true}).waitFor()
    await page.addInitScript(()=>{
      function measureFirstFrame(){
        const sidebar=document.getElementById('workspace-navigation')
        if(!sidebar)return requestAnimationFrame(measureFirstFrame)
        window.firstSidebarWidth=sidebar.getBoundingClientRect().width
      }
      requestAnimationFrame(measureFirstFrame)
    })
    await reload()
    await checkSidebar(238)
    await page.waitForFunction(()=>window.firstSidebarWidth!==undefined)
    assert.equal(await page.evaluate(()=>window.firstSidebarWidth),238)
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
    assert.ok(await input.evaluate(node=>node===document.activeElement))
    assert.equal(await button(dialog,'Search the catalogue for “Tideline”').getAttribute('data-search-active'),'true')
    await page.keyboard.type('s')
    assert.equal(await input.inputValue(),'Tidelines')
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

test('Selected portrait moves between launcher and Wren header beside one contextual starter',options,async()=>{
  await withReviewFixture(async(page,{requests,reload})=>{
    await page.evaluate(()=>localStorage.setItem('jingdong-assistant-avatar-v1','boy-02'))
    await reload()
    const portrait='.companion-art-full-portrait:has(img[src="/avatars/boy-02.webp"])'
    const launcher=button(page,'Open Wren')
    const header=page.locator('.assistant-header').locator(portrait)
    async function checkPortrait(image){
      await image.waitFor()
      if(process.env.JINGDONG_QA_ISOLATED_COMPONENTS!=='1'){
        assert.ok(await image.evaluate(async node=>{
          const img=node.querySelector('img')
          await img.decode()
          const box=node.getBoundingClientRect(),art=img.getBoundingClientRect()
          return img.naturalWidth>0&&art.left<=box.left&&art.right>=box.right&&art.height>=box.height
        }))
      }
    }
    await checkPortrait(header)
    assert.equal(await page.locator('.assistant-messages').locator(portrait).count(),0,'Task views show the portrait only in the header')
    assert.equal(await page.locator('#agent-chat-panel img[src*="/ember/wren.svg"]').count(),0)
    await button(page,'Add a file').click()
    await button(page,'Upload a file').waitFor()
    await button(page,'Choose from my documents').click()
    await page.getByText('No saved files yet. Upload a file to begin.').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('#assistant-input').waitFor()
    assert.equal(await launcher.count(),0)
    await button(page,'Minimize Wren').click()
    await checkPortrait(launcher.locator(portrait))
    await launcher.click()
    await checkPortrait(header)
    assert.equal(await page.locator('.assistant-suggestions button').count(),1)
    await button(page,'How do I check funding eligibility?').waitFor()
    await button(page,'Model settings').click()
    await page.waitForFunction(()=>document.activeElement?.id==='settings-models')
    assert.deepEqual(requests.filter(r=>r.method!=='GET'),[])
  },{hash:'explore/scholarships',width:1440})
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

for(const width of [1440,810])test(`Leaving Writing focus through Wren reveals Settings at ${width}px`,options,async()=>{
  await withReviewFixture(async page=>{
    const shell=page.locator('.workspace-shell')
    await page.locator('.workspace-shell.assistant-docked').waitFor()
    await button(page,'Focus mode').click()
    assert.equal(await shell.getAttribute('data-navigation-collapsed'),'true')
    await page.setViewportSize({width,height:900})
    await button(page,'Open Wren').click()
    await button(page,'Model settings').click()
    await page.locator('#settings-models').waitFor()
    assert.equal(await page.locator('#agent-chat-panel').getAttribute('aria-hidden'),'true')
    assert.equal(await page.getByRole('main').count(),1)
    await page.waitForFunction(()=>document.activeElement?.id==='settings-models')
  },{width:1440,hash:'writing',intercept:async(route,url)=>{
    if(url.pathname!=='/api/writing'||route.request().method()!=='GET')return false
    await route.fulfill({json:{ok:true,data:{entries:[],total_count:0,next_offset:null}}})
    return true
  }})
})

test('Browser and in-app navigation share the university, programme and results history',options,async()=>{
  const {institution,degree}=require('./navigation-catalogue-fixture.cjs')
  await withReviewFixture(async(page,{requests})=>{
    const main=page.getByRole('main')
    const university=button(main,institution.name)
    const programme=button(main.locator('#campus-overview'),degree.name)
    const hash=()=>new URL(page.url()).hash
    const search=main.getByRole('textbox',{name:'Search universities, programmes or cities'})
    await search.fill('Tidal')
    await university.click()
    await programme.click()
    await button(main,'Back to university').waitFor()
    const course=hash()
    assert.ok(course.endsWith('/opportunity/'+degree.opportunity_id))
    await page.goBack()
    await programme.waitFor()
    assert.ok(hash().endsWith('/university/'+institution.university_id))
    await page.goForward()
    await button(main,'Back to university').click()
    await programme.waitFor()
    await button(main,'Back to universities').click()
    await university.waitFor()
    assert.equal(await search.inputValue(),'Tidal')
    assert.equal(hash(),'#explore/universities')
    await page.goForward()
    await programme.waitFor()
    await page.goForward()
    await button(main,'Back to university').waitFor()
    assert.equal(hash(),course)
    assert.deepEqual(requests.filter(r=>r.method!=='GET'),[])
  },{hash:'explore/universities'})
})

test('Returning from a linked award preserves preparation and consumes one history entry',options,async()=>{
  const {institution,degree}=require('./navigation-catalogue-fixture.cjs')
  await withReviewFixture(async(page,{requests})=>{
    const main=page.getByRole('main')
    await main.getByRole('textbox',{name:'Search universities, programmes or cities'}).fill('Tidal')
    await button(main,institution.name).click()
    await button(main,'View programmes').click()
    await button(main.locator('#campus-programmes'),degree.name).click()
    await button(main,'Start preparing this programme').click()
    const form=main.locator('.preparation-panel:visible')
    await form.waitFor()
    await main.locator('.funding-link').filter({hasText:'Harbour Tuition Discount'}).click()
    await button(page.getByRole('dialog',{name:'Scholarship details'}),'Close scholarship details').click()
    await form.waitFor()
    await page.goBack()
    await button(main.locator('#campus-programmes'),degree.name).waitFor()
    assert.ok(new URL(page.url()).hash.endsWith('/university/'+institution.university_id))
    assert.deepEqual(requests.filter(r=>r.method!=='GET'),[])
  },{hash:'explore/universities'})
})

test('The companion name stays on a shaded background and clear of the portrait',options,async()=>{
  await withReviewFixture(async(page,{requests})=>{
    const banner=page.locator('.avatar-studio')
    await banner.scrollIntoViewIfNeeded()
    if(process.env.JINGDONG_QA_ISOLATED_COMPONENTS!=='1'){
      await banner.locator('img').evaluateAll(images=>Promise.all(images.map(image=>image.decode())))
    }
    await page.evaluate(()=>document.fonts.ready)
    for(const width of [320,390,1366]){
      await page.setViewportSize({width,height:840})
      const layout=await banner.evaluate(element=>{
        const shade=getComputedStyle(element,'::before')
        const text=element.querySelector('.avatar-studio-copy').getBoundingClientRect()
        const portrait=element.querySelector('.studio-character').getBoundingClientRect()
        return {shaded:shade.display!=='none'&&shade.backgroundImage.includes('gradient'),
          separate:text.right<portrait.left, fits:document.documentElement.scrollWidth<=innerWidth}
      })
      assert.deepEqual(layout,{shaded:true,separate:true,fits:true},`Companion banner at ${width}px`)
    }
    assert.deepEqual(requests.filter(r=>r.method!=='GET'),[])
  },{hash:'settings/agent',width:320})
})

test('Deadline reminders name and open the application plan',options,async()=>{
  await withReviewFixture(async(page,{requests})=>{
    await button(page,'Deadline reminders').click()
    await button(page,'Verify dates in application plan').click()
    await page.waitForURL(url=>url.hash.startsWith('#applications/plan'))
    await page.getByRole('heading',{name:'Application plan',exact:true}).waitFor()
    assert.deepEqual(requests.filter(r=>r.method!=='GET'),[])
  },{hash:'explore/universities'})
})

for(const language of ['en','zh-CN']) test('Settings state the scope of each action once at phone width in '+language,options,async()=>{
  const en=language==='en'
  await withReviewFixture(async(page,{requests})=>{
    const main=page.getByRole('main')
    const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    const text=async(english,chinese)=>main.getByText(en?english:chinese,{exact:true}).waitFor()
    await text('This changes the interface in this browser. Files and drafts keep their original language.','仅改变本浏览器的界面语言，文件和文稿保留原文。')
    await main.getByText(en?/Backups and providers may retain copies/:/备份和服务商可能保留副本/).waitFor()
    await fits()
    await button(main,en?'Agent preferences':'助手偏好').click()
    await text('Existing chats keep their model and permissions.','已有对话保留原模型和授权。')
    assert.equal(await main.locator('#ai-model').getAttribute('aria-describedby'),'model-scope')
    await fits()
    await button(main,en?'Notifications':'通知').click()
    await text('No deadline reminders','没有截止提醒')
    await text('Watch a saved course or confirm a deadline in Plan.','关注已收藏的课程，或在申请计划中确认截止日期。')
    await text('Replies won’t change your application status or authorize actions.','回复不会自动更改申请状态或授权操作。')
    await fits()
    await button(main,en?'Help & feedback':'帮助与反馈').click()
    await text('Feedback is copied only. Your draft stays here until you reload or close this tab.','此表单只会复制反馈。刷新或关闭此标签页后，反馈草稿会清空。')
    assert.ok(await button(main,en?'Copy feedback':'复制反馈').isDisabled())
    await fits()
    assert.deepEqual(requests.filter(row=>row.method!=='GET'),[])
  },{language,width:390,hash:'settings'})
})
