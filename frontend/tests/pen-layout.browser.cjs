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
      const key='jingdong-workspace-layout-v2'
      if(storageUnavailable){
        const get=Storage.prototype.getItem,set=Storage.prototype.setItem
        Storage.prototype.getItem=function(name){if(name===key)throw new DOMException('Synthetic unavailable layout storage','SecurityError');return get.call(this,name)}
        Storage.prototype.setItem=function(name,value){if(name===key)throw new DOMException('Synthetic unavailable layout storage','SecurityError');return set.call(this,name,value)}
      }else if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({assistant:500,sidebar:300,collapsed:false,motion:true}))
    },{storageUnavailable})
    const fixture = workspaceFixture()
    const errors = []
    await context.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (await intercept(route,url)) return
      if (url.pathname.startsWith('/api/')) return fixture.handle(route)
      return route.continue()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    page.on('pageerror',error => errors.push(error.message))
    await page.goto(origin,{waitUntil:'networkidle'})
    await page.getByRole('heading',{name:'Your next chapter starts here',exact:true}).waitFor()
    await run(page, fixture)
    assert.deepEqual(errors,[])
    assert.deepEqual(fixture.unexpected,[])
  } finally { await browser.close() }
}
const navigation = page => page.getByRole('navigation',{name:'Main navigation'})
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
const noOverflow = async page => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),false)

test('Wren starts collapsed, resizes content with the panel, persists width and clamps its overlay',{skip:!origin,timeout:45000},async()=>surface(async page=>{
  const panel = page.locator('#agent-chat-panel')
  const main = page.locator('.main-area')
  assert.equal(await panel.getAttribute('aria-hidden'),'true')
  const collapsed = await main.boundingBox()
  assert.equal(collapsed.x,92)
  assert.equal((await page.locator('.sidebar').boundingBox()).width,92)
  assert.equal(await page.getByRole('separator',{name:/sidebar/i}).count(),0)
  assert.equal(await page.locator('.workspace-shell').evaluate(node=>node.classList.contains('companion-motion-enabled')),true)
  assert.equal(collapsed.width,1450)
  await page.getByRole('button',{name:'Open Wren',exact:true}).click()
  const separator = panel.getByRole('separator')
  await separator.focus()
  assert.equal(Math.round((await panel.boundingBox()).width),500)
  await separator.press('ArrowLeft')
  await settle(page)
  let box = await panel.boundingBox()
  assert.equal(Math.round(box.width),524)
  assert.equal(Math.round((await main.boundingBox()).x+(await main.boundingBox()).width),Math.round(box.x))
  const handle = await separator.boundingBox()
  await page.mouse.move(handle.x+handle.width/2,handle.y+150)
  await page.mouse.down()
  await page.mouse.move(handle.x+handle.width/2-60,handle.y+150,{steps:5})
  await page.mouse.up()
  await settle(page)
  box = await panel.boundingBox()
  assert.ok(box.width>570 && box.width<600)
  const preferred = box.width
  await page.waitForFunction(expected=>Math.abs(JSON.parse(localStorage.getItem('jingdong-workspace-layout-v2')).assistant-expected)<2,preferred)
  await page.reload({waitUntil:'networkidle'})
  assert.equal(await panel.getAttribute('aria-hidden'),'true')
  await page.getByRole('button',{name:'Open Wren',exact:true}).click()
  await page.waitForFunction(expected=>Math.abs(document.querySelector('#agent-chat-panel').getBoundingClientRect().width-expected)<2,preferred)
  assert.equal(await page.locator('.workspace-shell').evaluate(node=>node.classList.contains('companion-motion-enabled')),true)
  await page.setViewportSize({width:710,height:900})
  await separator.press('End')
  await settle(page)
  assert.ok((await panel.boundingBox()).width<=630)
  assert.equal(await panel.getAttribute('aria-modal'),null)
  assert.equal(await main.getAttribute('inert'),null)
  await noOverflow(page)
  await page.setViewportSize({width:390,height:844})
  await settle(page)
  assert.equal(Math.round((await panel.boundingBox()).width),390)
  assert.equal(await panel.getAttribute('aria-modal'),'true')
  assert.equal(await panel.getByRole('separator').count(),0)
  assert.equal(await main.getAttribute('inert'),'')
  await panel.press('Escape')
  assert.equal(await panel.getAttribute('aria-hidden'),'true')
  assert.equal(await main.getAttribute('inert'),null)
  assert.equal(await page.getByRole('button',{name:'Ask Wren',exact:true}).evaluate(node=>node===document.activeElement),true)
  await noOverflow(page)
}))

test('Profile keeps provenance and bottom save controls; reload and budget save retain their contracts',{skip:!origin,timeout:45000},async()=>{
  let profile={version:1,confirmed_at:null,documents:[],extraction:{available:false},fields:{education:'Synthetic education',background:'Synthetic confirmed project.',budget:null,degree_goal:'master',destinations:[],education_note:'',intake_goal:'',study_preferences:'',subject_goal:''}}
  let saved
  await surface(async page=>{
    await page.getByLabel('Open workspace menu',{exact:true}).click()
    await page.getByRole('button',{name:'My profile',exact:true}).click()
    await page.getByRole('button',{name:'Edit facts',exact:true}).waitFor()
    const overview = page.locator('.profile-content').locator('aside')
    assert.equal(Math.round((await overview.boundingBox()).width),252)
    const education = page.getByRole('heading',{name:'Education',exact:true}).locator('..')
    const row=education.locator('dl>div').last()
    assert.equal(await row.locator('dd').innerText(),'Synthetic education')
    await page.getByRole('article',{name:'Saved profile',exact:true}).getByText('Saved information · You entered',{exact:true}).waitFor()
    await page.getByRole('button',{name:'Edit facts',exact:true}).click()
    const form=page.locator('form.profile-form')
    const budget=form.getByRole('group',{name:'Budget (optional)',exact:true})
    await budget.getByRole('checkbox').check()
    const amount=budget.getByRole('spinbutton')
    await amount.fill('24000')
    const save=form.getByRole('button',{name:'Confirm and save profile',exact:true})
    const lastField=await budget.boundingBox(), saveBox=await save.boundingBox()
    assert.ok(saveBox.y>=lastField.y+lastField.height)
    page.once('dialog',dialog=>dialog.dismiss())
    await form.getByRole('button',{name:'Reload saved version',exact:true}).click()
    assert.equal(await amount.inputValue(),'24000')
    const response=page.waitForResponse(reply=>new URL(reply.url()).pathname==='/api/profile'&&reply.request().method()==='PUT')
    await save.click()
    assert.equal((await response).ok(),true)
    await page.waitForFunction(()=>document.querySelector('form.profile-form button.primary-button')?.disabled)
    assert.equal(saved.fields.budget.amount,'24000')
    assert.equal(saved.confirmed,true)
    assert.equal(saved.expected_version,1)
    await page.setViewportSize({width:390,height:844})
    await noOverflow(page)
    assert.ok((await amount.boundingBox()).width>150)
  },async(route,url)=>{
    if(url.pathname!=='/api/profile')return false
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
  let draft={draft_id:id,title:'Synthetic layout statement',brief_version:1,brief:{opportunity_id:null,target_label:'Synthetic programme',kind:'custom',prompt:'Explain your confirmed project and next step.',word_limit:650,source_url:''},version:1,text:'Synthetic saved evidence.',versions:[{version:1,kind:'original',created_at:'2026-01-01T00:00:00Z',proposal_id:null}],proposal:null}
  const revisions=new Map([[1,{...draft,kind:'original'}]])
  let proposed=false
  await surface(async page=>{
    await navigation(page).getByRole('button',{name:'Write',exact:true}).click()
    await page.getByRole('button',{name:`Open draft: ${draft.title}`,exact:true}).click()
    await page.getByRole('heading',{name:`${draft.title} · v1`,exact:true}).waitFor()
    const editor=page.getByRole('textbox',{name:'Draft content',exact:true})
    const tools=page.getByRole('complementary',{name:'Writing tools',exact:true})
    const editorBox=await editor.boundingBox(), toolsBox=await tools.boundingBox()
    assert.ok(toolsBox.x>editorBox.x+editorBox.width)
    assert.equal(Math.round(toolsBox.width),268)
    const tabs=tools.getByRole('tablist',{name:'Writing tools',exact:true})
    await tabs.getByRole('tab',{name:'Prompt',exact:true}).click()
    await tools.getByRole('heading',{name:'Official prompt',exact:true}).waitFor()
    await tools.getByText('Explain your confirmed project and next step.',{exact:true}).waitFor()
    await tools.getByRole('button',{name:'Edit prompt',exact:true}).waitFor()
    await editor.dispatchEvent('compositionstart')
    await editor.fill('Synthetic revised evidence.')
    const save=page.getByRole('button',{name:'Save new revision',exact:true})
    assert.equal(await save.isDisabled(),true)
    await editor.dispatchEvent('compositionend')
    page.once('dialog',dialog=>dialog.dismiss())
    await page.getByRole('navigation',{name:'Writing sections'}).getByRole('button',{name:'Drafts',exact:true}).click()
    assert.equal(await editor.innerText(),'Synthetic revised evidence.')
    await save.click()
    await page.getByRole('heading',{name:`${draft.title} · v2`,exact:true}).waitFor()
    await tabs.getByRole('tab',{name:'Review',exact:true}).click()
    const assessment=page.getByRole('region',{name:'Start an AI assessment',exact:true})
    await assessment.getByRole('heading',{name:'Review this draft',exact:true}).waitFor()
    assert.equal(await assessment.getByRole('button',{name:'Preview review inputs',exact:true}).isDisabled(),false)
    await tools.getByRole('button',{name:'Review structure and formatting locally',exact:true}).click()
    await tools.getByText('Synthetic local check: paragraph retained.',{exact:true}).waitFor()
    assert.equal(proposed,true)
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
    if(url.pathname==='/api/writing')data={entries:[{draft_id:id,title:draft.title,version:draft.version}],total_count:1,next_offset:null}
    else if(url.pathname===`/api/writing/${id}/versions/1`)data=revisions.get(1)
    else if(url.pathname===`/api/writing/${id}/proposals`){
      proposed=true
      draft={...draft,proposal:{proposal_id:'synthetic-proposal',base_version:draft.version,before:draft.text,text:draft.text,status:'proposed',changed:false,stale:false,feedback:{counts:{paragraphs:1,english_words:3,han_characters:0},checks:['Synthetic local check: paragraph retained.'],review_prompts:['Does the evidence explain your contribution?'],limitations:'Synthetic fixture; local structure only.'}}}
      data=draft
    }else if(url.pathname===`/api/writing/${id}`){
      if(method==='PUT'){
        const body=route.request().postDataJSON()
        assert.equal(body.expected_version,draft.version)
        draft={...draft,text:body.text,rich_text:body.rich_text,version:draft.version+1,versions:[...draft.versions,{version:draft.version+1,kind:'manual',created_at:'2026-01-02T00:00:00Z',proposal_id:null}]}
        revisions.set(draft.version,{...draft,kind:'manual'})
      }
      data=draft
    }else throw Error(`Unexpected synthetic Writing route: ${url.pathname}`)
    await route.fulfill({json:{ok:true,data}})
    return true
  })
})

test('Review requires preview before assessment results; Guide retains reading controls and article navigation',{skip:!origin,timeout:45000},async()=>surface(async page=>{
  await navigation(page).getByRole('button',{name:'Applications',exact:true}).click()
  await page.getByRole('navigation',{name:'Application sections',exact:true}).getByRole('button',{name:'Review',exact:true}).click()
  const assessment=page.getByRole('region',{name:'Start an AI assessment',exact:true})
  await assessment.getByRole('heading',{name:'Review my profile',exact:true}).waitFor()
  await assessment.getByRole('button',{name:'Preview review inputs',exact:true}).waitFor()
  assert.equal(await page.getByRole('region',{name:'Saved AI assessment',exact:true}).count(),0)
  const reviewNavigation=page.getByRole('navigation',{name:'Review sections'})
  await reviewNavigation.getByRole('button',{name:'Reader panel',exact:true}).click()
  await page.getByRole('heading',{name:'Four readers. Different perspectives.',exact:true}).waitFor()
  assert.equal(await page.getByRole('region',{name:'Saved AI assessment',exact:true}).count(),0)
  await reviewNavigation.getByRole('button',{name:'History',exact:true}).click()
  await page.getByRole('region',{name:'AI assessment history',exact:true}).getByText('No reviews saved yet. Open Analysis or start with a preview to create one.',{exact:true}).waitFor()
  await navigation(page).getByRole('button',{name:'Guide',exact:true}).click()
  await page.getByRole('heading',{name:'The application guide',exact:true}).waitFor()
  await page.getByText('0 of 5 chapters read · 0 bookmarked',{exact:true}).waitFor()
  await page.getByRole('button',{name:'Mark read: Before you start',exact:true}).waitFor()
  await page.getByRole('heading',{name:'Before you start',exact:true}).waitFor()
  await page.getByRole('tab',{name:'Choosing programmes',exact:true}).click()
  const article=page.getByRole('article'), contents=page.getByRole('complementary',{name:'On this page',exact:true})
  const a=await article.boundingBox(), c=await contents.boundingBox()
  assert.equal(Math.round(c.width),200)
  assert.ok(c.x>=a.x+a.width+23)
  await contents.getByRole('link',{name:'Separate the deadlines',exact:true}).click()
  assert.equal(await page.locator('#guide-programme-2').evaluate(node=>node===document.activeElement),true)
  await page.setViewportSize({width:390,height:844})
  await page.getByRole('tab',{name:'All chapters',exact:true}).click()
  const headingInView = async name => {
    await page.getByRole('heading',{name,exact:true,level:1}).waitFor()
    await page.waitForFunction(title => {
      const heading=document.activeElement
      if(!(heading instanceof HTMLHeadingElement)||heading.textContent!==title)return false
      const box=heading.getBoundingClientRect()
      return box.top>=0&&box.bottom<=innerHeight&&box.left>=0&&box.right<=innerWidth
    },name)
  }
  await page.getByRole('heading',{name:'Before you start',exact:true}).click()
  await headingInView('Build your application on confirmed facts')
  const footer=page.getByRole('navigation',{name:'Chapter navigation',exact:true})
  const next=footer.getByRole('button',{name:'Next: Choosing programmes',exact:true})
  await next.scrollIntoViewIfNeeded()
  assert.ok((await article.getByRole('heading',{level:1}).boundingBox()).y<0)
  await next.focus()
  await next.press('Enter')
  await headingInView('Read requirements without filling the gaps yourself')
  const previous=footer.getByRole('button',{name:'Previous: Before you start',exact:true})
  await previous.scrollIntoViewIfNeeded()
  assert.ok((await article.getByRole('heading',{level:1}).boundingBox()).y<0)
  await previous.focus()
  await previous.press('Enter')
  await headingInView('Build your application on confirmed facts')
  await page.getByRole('tab',{name:'Before you start',exact:true}).focus()
  for(const [key,title] of [['ArrowRight','Choosing programmes'],['ArrowLeft','Before you start'],['End','After you apply'],['Home','All chapters'],['End','After you apply']]){
    await page.keyboard.press(key)
    await settle(page)
    const tab=page.getByRole('tab',{name:title,exact:true})
    assert.equal(await tab.getAttribute('aria-selected'),'true')
    assert.equal(await tab.evaluate(node=>node===document.activeElement),true)
  }
  const allChapters=footer.getByRole('button',{name:'All chapters',exact:true})
  await allChapters.scrollIntoViewIfNeeded()
  await allChapters.focus()
  await allChapters.press('Enter')
  await headingInView('The application guide')
  await noOverflow(page)
}))

test('layout reset keeps retained motion while restoring Wren width rather than legacy sidebar preferences',{skip:!origin,timeout:45000},async()=>surface(async page=>{
  await page.goto(`${origin}/#settings`,{waitUntil:'networkidle'})
  const motion=page.locator('.settings-layout input[type=checkbox]')
  assert.equal(await motion.isChecked(),true)
  await page.getByRole('button',{name:'Restore default layout',exact:true}).click()
  await page.getByText('Default layout restored.',{exact:true}).waitFor()
  assert.equal(await motion.isChecked(),true)
  assert.equal(Math.round((await page.locator('.sidebar').boundingBox()).width),92)
  await page.getByRole('button',{name:'Open Wren',exact:true}).click()
  await settle(page)
  assert.equal(Math.round((await page.locator('#agent-chat-panel').boundingBox()).width),336)
  await page.reload({waitUntil:'networkidle'})
  assert.equal(await motion.isChecked(),true)
}))

test('unavailable layout storage keeps Wren usable and discloses page-only preferences',{skip:!origin,timeout:45000},async()=>surface(async page=>{
  await page.goto(`${origin}/#settings`,{waitUntil:'networkidle'})
  await page.getByText('Layout preferences cannot be stored in this browser. These settings last for this page.',{exact:true}).waitFor()
  await page.getByRole('button',{name:'Open Wren',exact:true}).click()
  const panel=page.locator('#agent-chat-panel'),separator=panel.getByRole('separator')
  await separator.focus();await separator.press('ArrowLeft');await settle(page)
  assert.equal(Math.round((await panel.boundingBox()).width),360)
  await panel.getByRole('button',{name:'Minimize Wren',exact:true}).click()
  await page.getByRole('button',{name:'Restore default layout',exact:true}).click()
  await page.getByRole('button',{name:'Open Wren',exact:true}).click()
  await settle(page)
  assert.equal(Math.round((await panel.boundingBox()).width),336)
},()=>false,{storageUnavailable:true}))
