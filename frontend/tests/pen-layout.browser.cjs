const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {workspaceFixture} = require('./navigation-catalogue-fixture.cjs')
const {assertPreviewReady} = require('./review-preview.cjs')
const origin = process.env.JINGDONG_NAVIGATION_QA_URL

async function surface(run, intercept = () => false, {storageUnavailable=false} = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  assertPreviewReady(origin)
  const browser = await chromium.launch({headless:true})
  try {
    const context = await browser.newContext({viewport:{width:1600,height:1100},serviceWorkers:'block',reducedMotion:'reduce'})
    await context.addInitScript(({storageUnavailable}) => {
      localStorage.setItem('lumio-language','en')
      const key='jingdong-workspace-layout-v3'
      if(storageUnavailable){
        const get=Storage.prototype.getItem,set=Storage.prototype.setItem
        Storage.prototype.getItem=function(name){if(name===key)throw new DOMException('Synthetic unavailable layout storage','SecurityError');return get.call(this,name)}
        Storage.prototype.setItem=function(name,value){if(name===key)throw new DOMException('Synthetic unavailable layout storage','SecurityError');return set.call(this,name,value)}
      }else if(!localStorage.getItem(key))localStorage.setItem('jingdong-workspace-layout-v2',JSON.stringify({assistant:500,sidebar:300,collapsed:false,motion:true}))
    },{storageUnavailable})
    const fixture = workspaceFixture()
    const errors = []
    await context.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (await intercept(route,url)) return
      if (url.pathname === '/api/assessments' && route.request().method() === 'GET') {
        return route.fulfill({json:{ok:true,data:{entries:[],total_count:0,next_offset:null}}})
      }
      if (url.pathname.startsWith('/api/')) return fixture.handle(route)
      return route.continue()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    page.on('pageerror',error => errors.push(error.message))
    await page.goto(origin,{waitUntil:'networkidle'})
    await page.locator('.main-area[data-page="首页"] h1').waitFor()
    await run(page)
    assert.deepEqual(errors,[])
    assert.deepEqual(fixture.unexpected,[])
  } finally { await browser.close() }
}
const navigation = page => page.getByRole('navigation',{name:'Main navigation'})
const minimize = page => page.getByRole('button',{name:'Minimize Wren',exact:true}).click()
async function dismissConfirmation(page, control, expected) {
  let warning
  page.once('dialog', dialog => { warning=dialog.message(); return dialog.dismiss() })
  await control.click()
  assert.equal(warning,expected)
}
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
const noOverflow = async page => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),false)

test('Ember sides dock by default, resize independently and retain collapse choices',{skip:!origin,timeout:45000},async()=>surface(async page=>{
  const panel=page.locator('#agent-chat-panel'),main=page.locator('.main-area'),sidebar=page.locator('.sidebar')
  const navSeparator=page.getByRole('separator',{name:'Resize navigation',exact:true})
  assert.equal(await panel.getAttribute('aria-hidden'),'false')
  assert.equal(Math.round((await sidebar.boundingBox()).width),178)
  assert.equal(Math.round((await panel.boundingBox()).width),298)
  assert.equal(Math.round((await main.boundingBox()).x),178)
  assert.equal(Math.round((await main.boundingBox()).width),1124)
  assert.equal(await page.locator('.workspace-shell').evaluate(node=>node.classList.contains('companion-motion-enabled')),true)
  await navSeparator.focus()
  await navSeparator.press('ArrowRight')
  await settle(page)
  assert.equal(Math.round((await sidebar.boundingBox()).width),190)
  const navHandle=await navSeparator.boundingBox()
  await page.mouse.move(navHandle.x+navHandle.width/2,navHandle.y+150)
  await page.mouse.down()
  await page.mouse.move(224,150,{steps:5})
  await page.mouse.up()
  await settle(page)
  assert.equal(Math.round((await sidebar.boundingBox()).width),224)
  const separator=panel.getByRole('separator')
  await separator.focus()
  await separator.press('ArrowLeft')
  await settle(page)
  assert.equal(Math.round((await panel.boundingBox()).width),322)
  const handle=await separator.boundingBox()
  await page.mouse.move(handle.x+handle.width/2,handle.y+150)
  await page.mouse.down()
  await page.mouse.move(handle.x+handle.width/2-60,handle.y+150,{steps:5})
  await page.mouse.up()
  await settle(page)
  const preferred=(await panel.boundingBox()).width
  assert.ok(preferred>=380&&preferred<=384)
  assert.equal(Math.round((await main.boundingBox()).x+(await main.boundingBox()).width),Math.round((await panel.boundingBox()).x))
  await page.waitForFunction(expected=>Math.abs(JSON.parse(localStorage.getItem('jingdong-workspace-layout-v3')).assistant-expected)<2,preferred)
  await page.reload({waitUntil:'networkidle'})
  assert.equal(await panel.getAttribute('aria-hidden'),'false')
  assert.equal(Math.round((await sidebar.boundingBox()).width),224)
  assert.ok(Math.abs((await panel.boundingBox()).width-preferred)<2)
  await page.getByRole('button',{name:'Collapse sidebar',exact:true}).click()
  assert.equal(await sidebar.isVisible(),false)
  await page.getByRole('button',{name:'Expand sidebar',exact:true}).click()
  assert.equal(Math.round((await sidebar.boundingBox()).width),224)
  await panel.getByRole('button',{name:'Minimize Wren',exact:true}).click()
  await page.reload({waitUntil:'networkidle'})
  assert.equal(await panel.getAttribute('aria-hidden'),'true')
  await page.getByRole('button',{name:'Open Wren',exact:true}).click()
  await page.setViewportSize({width:710,height:900})
  await settle(page)
  assert.equal(await panel.getAttribute('aria-modal'),'true')
  assert.ok((await panel.boundingBox()).width<=670)
  await noOverflow(page)
  await page.setViewportSize({width:390,height:844})
  await settle(page)
  assert.equal(Math.round((await panel.boundingBox()).width),390)
  assert.equal(await panel.getByRole('separator').count(),0)
  assert.equal(await main.getAttribute('inert'),'')
  await panel.press('Escape')
  assert.equal(await panel.getAttribute('aria-hidden'),'true')
  assert.equal(await main.getAttribute('inert'),null)
  await page.getByRole('button',{name:'Toggle sidebar',exact:true}).click()
  const drawer=page.getByRole('dialog',{name:'Workspace navigation',exact:true})
  assert.equal(await drawer.isVisible(),true)
  await drawer.press('Escape')
  assert.equal(await sidebar.isVisible(),false)
  await noOverflow(page)
}))

test('Profile keeps provenance and bottom save controls; reload and budget save retain their contracts',{skip:!origin,timeout:45000},async()=>{
  let profile={version:1,confirmed_at:null,documents:[],extraction:{available:false},fields:{school:{kind:'custom',label:'Synthetic College'},education:'Synthetic education',background:'Synthetic confirmed project.',budget:null,degree_goal:'master',destinations:[],education_note:'',intake_goal:'',study_preferences:'',subject_goal:''}}
  let saved
  await surface(async page=>{
    await minimize(page)
    await navigation(page).getByRole('button',{name:'Profile',exact:true}).click()
    const overview = page.getByRole('complementary',{name:'Profile completeness',exact:true})
    const education = page.getByRole('region',{name:'Education',exact:true})
    await overview.waitFor()
    const overviewBox=await overview.boundingBox(), educationBox=await education.boundingBox()
    assert.equal(Math.round(overviewBox.width),300)
    assert.ok(overviewBox.x>educationBox.x+educationBox.width)
    const institution=education.getByText('Institution',{exact:true}).locator('..')
    await institution.getByText('Synthetic College',{exact:true}).waitFor()
    await institution.getByText('You entered',{exact:true}).waitFor()
    const notes=education.getByText('Degree and result',{exact:true}).locator('..')
    await notes.getByText('Synthetic education',{exact:true}).waitFor()
    await notes.getByText('From your notes',{exact:true}).waitFor()
    await page.getByRole('button',{name:'Edit Budget',exact:true}).click()
    const form=page.locator('form.profile-form')
    const budget=form.getByRole('group',{name:'Budget (optional)',exact:true})
    await budget.getByRole('checkbox').check()
    const amount=budget.getByRole('spinbutton')
    await amount.fill('24000')
    const save=form.getByRole('button',{name:'Confirm and save profile',exact:true})
    const lastField=await budget.boundingBox(), saveBox=await save.boundingBox()
    assert.ok(saveBox.y>=lastField.y+lastField.height)
    await dismissConfirmation(page,form.getByRole('button',{name:'Reload saved version',exact:true}),
      'Discard unsaved edits and reload your profile?')
    assert.equal(await amount.inputValue(),'24000')
    const response=page.waitForResponse(reply=>new URL(reply.url()).pathname==='/api/profile'&&reply.request().method()==='PUT')
    await save.click()
    assert.equal((await response).ok(),true)
    await page.waitForFunction(()=>document.querySelector('form.profile-form button.primary-button')?.disabled)
    await form.getByRole('status').filter({hasText:'Profile saved.'}).waitFor()
    assert.deepEqual(saved.fields.budget,{amount:'24000',currency:'CNY',period:'year'})
    assert.equal(saved.fields.education,'Synthetic education')
    assert.equal(saved.confirmed,true)
    assert.equal(saved.expected_version,1)
    await page.setViewportSize({width:390,height:844})
    await noOverflow(page)
    assert.ok((await amount.boundingBox()).width>150)
  },async(route,url)=>{
    if(url.pathname!=='/api/profile'||!['GET','PUT'].includes(route.request().method()))return false
    if(route.request().method()==='PUT'){
      saved=route.request().postDataJSON()
      profile={...profile,version:profile.version+1,fields:{...profile.fields,...saved.fields}}
    }
    await route.fulfill({json:{ok:true,data:profile}})
    return true
  })
})

test('Writing keeps the document left, real local checks right, and guards IME and dirty navigation',{skip:!origin,timeout:45000},async()=>{
  const id='00000000-0000-4000-8000-000000000097'
  let draft={draft_id:id,title:'Synthetic layout statement',version:1,text:'Synthetic saved evidence.',versions:[{version:1,kind:'original',created_at:'2026-01-01T00:00:00Z',proposal_id:null}],proposal:null}
  const original={...draft.versions[0],text:draft.text}
  let proposed=false
  await surface(async page=>{
    await minimize(page)
    await navigation(page).getByRole('button',{name:'Writing',exact:true}).click()
    await page.getByRole('button',{name:`Open draft: ${draft.title}`,exact:true}).click()
    const version=page.getByTestId('writing-draft-meta')
    await version.waitFor()
    assert.equal(await version.innerText(),'Version 1')
    const title=page.getByRole('textbox',{name:'Draft title',exact:true})
    assert.equal(await title.inputValue(),draft.title)
    const editor=page.getByRole('textbox',{name:'Draft content',exact:true})
    const tools=page.getByRole('region',{name:'Checks and versions',exact:true})
    assert.equal(await editor.innerText(),original.text)
    const editorBox=await editor.boundingBox(), toolsBox=await tools.boundingBox()
    assert.ok(toolsBox.x>editorBox.x+editorBox.width)
    const workspace=await page.locator('.main-area .page-content').evaluate(node=>node.clientWidth-
      parseFloat(getComputedStyle(node).paddingLeft)-parseFloat(getComputedStyle(node).paddingRight))
    assert.equal(Math.round(toolsBox.width),Math.round(Math.max(320,workspace*0.30)))
    const tabs=tools.getByRole('tablist',{name:'Writing tools',exact:true})
    await tabs.getByRole('tab',{name:'Prompt',exact:true}).click()
    await tools.getByRole('tabpanel',{name:'Prompt',exact:true})
      .getByRole('textbox',{name:'Exact official prompt',exact:true}).waitFor()
    await editor.dispatchEvent('compositionstart')
    await editor.fill('Synthetic revised evidence.')
    const save=page.getByRole('button',{name:'Save new revision',exact:true})
    assert.equal(await save.isDisabled(),true)
    await editor.dispatchEvent('compositionend')
    await dismissConfirmation(page,navigation(page).getByRole('button',{name:'Guide',exact:true}),
      'Discard unsaved draft edits and leave?')
    assert.equal(await editor.innerText(),'Synthetic revised evidence.')
    await save.click()
    await version.filter({hasText:/^Version 2$/}).waitFor()
    assert.equal(await title.inputValue(),draft.title)
    assert.equal(draft.text,'Synthetic revised evidence.')
    await tabs.getByRole('tab',{name:'Review',exact:true}).click()
    await tools.getByRole('button',{name:'Review structure and formatting locally',exact:true}).click()
    await tools.getByText('Synthetic local check: paragraph retained.',{exact:true}).waitFor()
    assert.equal(proposed,true)
    await page.getByRole('region',{name:'Draft editor',exact:true}).locator('summary').filter({hasText:'More'}).click()
    await page.getByRole('button',{name:'Version history',exact:true}).click()
    await page.getByRole('combobox',{name:'View version history',exact:true}).selectOption('1')
    await page.getByTestId('writing-history').getByText('Synthetic saved evidence.',{exact:true}).waitFor()
    await page.getByRole('button',{name:'Close writing panel',exact:true}).click()
    await page.setViewportSize({width:390,height:844})
    await noOverflow(page)
    assert.ok((await tools.boundingBox()).y>(await editor.boundingBox()).y)
  },async(route,url)=>{
    if(!url.pathname.startsWith('/api/writing'))return false
    const method=route.request().method()
    let data
    if(url.pathname==='/api/writing'&&method==='GET')data={entries:[{draft_id:id,title:draft.title,version:draft.version}],total_count:1,next_offset:null}
    else if(url.pathname===`/api/writing/${id}/versions/1`&&method==='GET')data=original
    else if(url.pathname===`/api/writing/${id}/proposals`&&method==='POST'){
      assert.equal(route.request().postDataJSON().expected_version,draft.version)
      proposed=true
      draft={...draft,proposal:{proposal_id:'synthetic-proposal',base_version:draft.version,before:draft.text,text:draft.text,status:'proposed',changed:false,stale:false,feedback:{counts:{paragraphs:1,english_words:3,han_characters:0},checks:['Synthetic local check: paragraph retained.'],review_prompts:['Does the evidence explain your contribution?'],limitations:'Synthetic fixture; local structure only.'}}}
      data=draft
    }else if(url.pathname===`/api/writing/${id}`&&['GET','PUT'].includes(method)){
      if(method==='PUT'){
        const body=route.request().postDataJSON()
        assert.equal(body.expected_version,draft.version)
        draft={...draft,text:body.text,rich_text:body.rich_text,version:draft.version+1,versions:[...draft.versions,{version:draft.version+1,kind:'manual',created_at:'2026-01-02T00:00:00Z',proposal_id:null}]}
      }
      data=draft
    }else throw Error(`Unexpected synthetic Writing route: ${url.pathname}`)
    await route.fulfill({json:{ok:true,data}})
    return true
  })
})

test('Review and Guide retain source composition without invented assessments or reading counters',{skip:!origin,timeout:45000},async()=>surface(async page=>{
  await navigation(page).getByRole('button',{name:'Review',exact:true}).click()
  const sections=page.getByRole('navigation',{name:'Review sections'})
  await sections.getByRole('button',{name:'Analysis',exact:true}).click()
  await page.getByText('Set up a review to compare feedback.',{exact:true}).waitFor()
  assert.equal(await page.getByRole('heading',{name:'Panel overview · independent opinions'}).count(),0)
  await sections.getByRole('button',{name:'Panel',exact:true}).click()
  const perspectives=page.getByRole('tablist',{name:'Review perspectives'})
  for(const [name,question] of [
    ['Evidence Lin','What needs proof?'],['Strengths Eli','What stands out?'],
    ['Opportunities Noor','What could you build on?'],['Programme fit Finn','Why this programme?'],
  ]){
    const tab=perspectives.getByRole('tab',{name,exact:true})
    await tab.click()
    assert.equal(await tab.getAttribute('aria-selected'),'true')
    const reader=page.getByRole('tabpanel',{name,exact:true})
    await reader.getByRole('heading',{name:question,exact:true}).waitFor()
    await page.getByText('Example guidance · these perspectives have not reviewed your profile.',{exact:true}).waitFor()
    await reader.getByText('Try this in your draft',{exact:true}).waitFor()
    assert.doesNotMatch(await reader.innerText(),/Takeaway|Impression|Evidence cited|Concerns/)
  }
  await sections.getByRole('button',{name:'History',exact:true}).click()
  await page.getByRole('heading',{name:'Review history',exact:true}).waitFor()
  await page.getByText('No assessments recorded.',{exact:true}).waitFor()
  await minimize(page)
  await navigation(page).getByRole('button',{name:'Guide',exact:true}).click()
  await page.getByRole('heading',{name:'The application guide',exact:true}).waitFor()
  const before=page.getByRole('button',{name:/Before you start/})
  await before.waitFor()
  await page.getByRole('button',{name:/Choosing programmes/}).click()
  const article=page.getByRole('article'), contents=page.getByRole('complementary',{name:'On this page',exact:true})
  const a=await article.boundingBox(), c=await contents.boundingBox()
  assert.equal(Math.round(c.width),244)
  assert.ok(c.x>=a.x+a.width+43)
  await contents.getByRole('link',{name:'Separate the deadlines',exact:true}).click()
  assert.equal(await page.locator('#guide-programme-2').evaluate(node=>node===document.activeElement),true)
  await page.setViewportSize({width:390,height:844})
  await contents.getByRole('button',{name:'On this page',exact:true}).click()
  await contents.getByRole('link',{name:'Separate the deadlines',exact:true}).waitFor()
  const allChapters=page.getByRole('button',{name:'All chapters',exact:true})
  await allChapters.click()
  const headingInView = async name => {
    const heading=page.getByRole('heading',{name,exact:true,level:1})
    await heading.and(page.locator(':focus')).waitFor()
    const box=await heading.boundingBox()
    const {height,width}=page.viewportSize()
    assert.ok(box.y>=0&&box.y+box.height<=height&&box.x>=0&&box.x+box.width<=width,JSON.stringify(box))
  }
  await before.click()
  await headingInView('Build your application on confirmed facts')
  const footer=page.getByRole('navigation',{name:'Chapter navigation',exact:true})
  const chapterHeading=page.getByRole('heading',{level:1})
  const next=footer.getByRole('button',{name:'Next: Choosing programmes',exact:true})
  await next.scrollIntoViewIfNeeded()
  assert.ok((await chapterHeading.boundingBox()).y<0)
  await next.focus()
  await next.press('Enter')
  await headingInView('Read requirements without filling the gaps yourself')
  const previous=footer.getByRole('button',{name:'Previous: Before you start',exact:true})
  await previous.scrollIntoViewIfNeeded()
  assert.ok((await chapterHeading.boundingBox()).y<0)
  await previous.focus()
  await previous.press('Enter')
  await headingInView('Build your application on confirmed facts')
  await allChapters.click()
  await headingInView('The application guide')
  await before.focus()
  for(const [key,title] of [['ArrowRight','Choosing programmes'],['ArrowLeft','Before you start'],['End','After you apply'],['Home','Before you start'],['End','After you apply']]){
    await page.keyboard.press(key)
    await settle(page)
    const chapter=page.getByRole('button',{name:new RegExp(title)})
    assert.equal(await chapter.evaluate(node=>node===document.activeElement),true)
  }
  await page.keyboard.press('Enter')
  await headingInView('Keep every application’s next step visible')
  const returnToIndex=footer.getByRole('button',{name:'All chapters',exact:true})
  await returnToIndex.scrollIntoViewIfNeeded()
  await returnToIndex.focus()
  await returnToIndex.press('Enter')
  await headingInView('The application guide')
  await noOverflow(page)
}))

test('layout reset keeps retained motion while restoring Wren width rather than legacy sidebar preferences',{skip:!origin,timeout:45000},async()=>surface(async page=>{
  await page.goto(`${origin}/#settings`,{waitUntil:'networkidle'})
  const motion=page.locator('.settings-layout input[type=checkbox]')
  const panel=page.locator('#agent-chat-panel')
  await panel.getByRole('separator').press('ArrowLeft')
  await settle(page)
  assert.equal(Math.round((await panel.boundingBox()).width),322)
  await minimize(page)
  assert.equal(await panel.getAttribute('aria-hidden'),'true')
  assert.equal(await motion.isChecked(),true)
  await page.getByRole('button',{name:'Restore default layout',exact:true}).click()
  await page.getByText('Default layout restored.',{exact:true}).waitFor()
  assert.equal(await motion.isChecked(),true)
  assert.equal(Math.round((await page.locator('.sidebar').boundingBox()).width),178)
  await page.locator('#agent-chat-panel[aria-hidden=false]').waitFor()
  await settle(page)
  assert.equal(Math.round((await page.locator('#agent-chat-panel').boundingBox()).width),298)
  await page.reload({waitUntil:'networkidle'})
  assert.equal(await motion.isChecked(),true)
}))

test('unavailable layout storage keeps Wren usable and discloses page-only preferences',{skip:!origin,timeout:45000},async()=>surface(async page=>{
  await page.goto(`${origin}/#settings`,{waitUntil:'networkidle'})
  await page.getByText('Layout preferences cannot be stored in this browser. These settings last for this page.',{exact:true}).waitFor()
  await minimize(page)
  await page.getByRole('button',{name:'Open Wren',exact:true}).click()
  const panel=page.locator('#agent-chat-panel'),separator=panel.getByRole('separator')
  await page.locator('#agent-chat-panel:focus').waitFor()
  await page.keyboard.press('Tab')
  assert.equal(await separator.evaluate(node=>node===document.activeElement),true)
  await page.keyboard.press('ArrowLeft')
  await separator.and(page.locator('[aria-valuenow="322"]')).waitFor()
  assert.equal(Math.round((await panel.boundingBox()).width),322)
  await panel.getByRole('button',{name:'Minimize Wren',exact:true}).click()
  await page.getByRole('button',{name:'Restore default layout',exact:true}).click()
  await page.locator('#agent-chat-panel[aria-hidden=false]').waitFor()
  await settle(page)
  assert.equal(Math.round((await panel.boundingBox()).width),298)
},()=>false,{storageUnavailable:true}))
