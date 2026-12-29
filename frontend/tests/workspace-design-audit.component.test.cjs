const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const F = require('./navigation-catalogue-fixture.cjs')

const bundle = browserBundle(`
  const React = require('react'), {createRoot} = require('react-dom/client')
  const Home = require('../components/pen-home.tsx').default
  const {Profile} = require('../components/profile-workspace.tsx')
  const {Documents} = require('../components/documents-workspace.tsx')
  const workspace = {connection:{mode:'fixture'},chat:null,recordsLoaded:true,recordsReadError:false,documents:[],applications:[],busy:false,uncertain:false}
  const tabs = React.createElement('nav', {'aria-label':'Profile sections',style:{display:'flex',gap:16,padding:'16px 0'}},
    ...['Facts','Experience','Documents'].map(title=>React.createElement('button',{key:title,onClick:()=>window.renderPage(title==='Documents'?'documents':'profile')},title)))
  const root = createRoot(document.getElementById('root'))
  window.renderPage = mode => root.render(mode==='home'
    ? React.createElement(Home,{workspace,journey:{status:'ready',applications:window.apps,ongoing:window.apps,refresh:()=>{}},selectedApplicationId:null,
      introduction:window.firstVisit?React.createElement('p',{},'First visit starters'):undefined,
      onNavigate:()=>true,onSelectApplication:()=>{},onOpenAction:()=>true,onDeadline:()=>true,onPlan:()=>true,onTracker:()=>{},onOpenDocuments:()=>{},onOpenSaved:()=>true,onOpenFunding:()=>true,onAsk:()=>{}})
    : mode==='profile'?React.createElement(Profile,{workspace,tabs:()=>tabs})
    : React.createElement(Documents,{workspace,tabs,openDraft:()=>{},onStartWriting:()=>{window.writingOpened=true}}))
  window.renderPage(window.mode)
`, path.join(__dirname, 'workspace-design-audit-entry.cjs'))

const emptyProfile = {version:1,documents:[],fields:{education:'',background:'',degree_goal:null,subject_goal:'',destinations:[],intake_goal:'',study_preferences:'',budget:null}}
const labels = {
  en:{education:'Add education',scores:'Add a test score',languages:'Add language notes',edit:'Edit profile facts',back:'View saved profile',school:'School / institution',funding:'Funding',browse:'Browse funding',profile:'View profile',empty:'Your library is empty',upload:'Upload document'},
  'zh-CN':{education:'添加教育背景',scores:'添加考试成绩',languages:'添加语言备注',edit:'编辑个人资料',back:'查看已保存资料',school:'学校 / 院校',funding:'资助',browse:'浏览资助',profile:'查看资料',empty:'文档库为空',upload:'上传文档'},
}

async function fixture(run, {lang='en',mode='home',width=390,touch=false,firstVisit=false,applications=[]}={}) {
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage({viewport:{width,height:800},hasTouch:touch,timezoneId:'Asia/Shanghai'})
    page.setDefaultTimeout(4000)
    await page.clock.setFixedTime(new Date('2026-12-20T10:00:00+08:00'))
    const errors=[]
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url())
      assert.equal(request.method(),'GET','Audit interactions do not write applicant data')
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html lang="${lang}"><div id="root"></div></html>`})
      const data={
        '/api/bootstrap':{csrf:'synthetic',route:'fixture',mode:'fixture'},
        '/api/profile':emptyProfile,'/api/library':{entries:[]},'/api/plan':[],
        '/api/saved':[],'/api/saved/universities':[],
        '/api/source-bookmarks/counts':{programme:0,scholarship:0},'/api/funding-comparisons/dates':[],
      }[url.pathname]
      if(data!==undefined)return route.fulfill({json:{ok:true,data}})
      if(/^\/illustrations\/[a-z-]+\.webp$/.test(url.pathname)){
        return route.fulfill({path:path.join(__dirname,'../public',url.pathname)})
      }
      if(/\.(webp|png)$/.test(url.pathname))return route.fulfill({status:204,body:''})
      assert.fail('Unexpected request '+url.pathname)
    })
    await page.goto('https://audit.invalid/')
    await page.evaluate(value=>Object.assign(window,value),{mode,apps:applications,firstVisit})
    await page.addStyleTag({content:`body{margin:0;padding:20px;background:#282624;color:#f2e8d9;font-family:Arial} *{box-sizing:border-box} button,input,select,textarea{font:inherit} :root{--display-font:Georgia,serif;--ink:#f2e8d9;--ink2:#d1c5b7;--ink3:#baafa4;--line:#4b443e;--line2:#655b50;--sheet:#302d29;--olive:#efba79;--olive-deep:#efba79;--olive-line:#a57f54}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)} [hidden]{display:none!important} `+bundle.css})
    await page.addScriptTag({content:bundle.script})
    await page.getByRole('heading',{level:1}).waitFor()
    await run(page,labels[lang])
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
}

for(const lang of ['en','zh-CN']) {
  test(`Home exposes checklist, follows visual tab order and keeps the chosen milestone stationary in ${lang}`,async()=>{
    await fixture(async(page,l)=>{
      const funding=page.getByRole('region',{name:lang==='en'?'Your route':'申请路线'}).getByRole('button',{name:new RegExp(l.funding)})
      await funding.scrollIntoViewIfNeeded()
      await page.locator('#roadmap-tasks li button').first().waitFor()
      const before=await funding.boundingBox()
      await funding.click()
      const after=await funding.boundingBox()
      assert.ok(Math.abs(before.y-after.y)<=1,`Milestone moved ${after.y-before.y}px`)
      const checklist=page.getByRole('region',{name:lang==='en'?'Current step checklist':'当前步骤清单'})
      const browse=checklist.getByRole('button',{name:l.browse,exact:true})
      await browse.waitFor()
      assert.equal(await checklist.locator('details,dialog,[aria-modal=true]').count(),0)
      assert.equal(await checklist.getByRole('listitem').count(),3)
      assert.equal(await checklist.getByRole('img').count(),0)
      assert.equal(await funding.locator('..').getAttribute('data-state'),'untracked')
      await browse.focus()
      for(const next of [lang==='en'?'Set a budget':'填写预算',lang==='en'?'Scholarship guide':'奖学金指南',lang==='en'?'Ask about this step':'问问这一步',l.profile]){
        await page.keyboard.press('Tab')
        assert.equal(await page.locator(':focus').innerText(),next)
      }
    },{lang})
  })

  test(`Home first visit keeps the overview without missing-item counts in ${lang}`,async()=>{
    await fixture(async(page)=>{
      await page.getByText('First visit starters').waitFor()
      const route=page.getByRole('region',{name:lang==='en'?'Your route':'申请路线'})
      assert.equal(await route.getByRole('button').count(),6)
      const artwork=route.locator('ol button img[alt=""]')
      assert.equal(await artwork.count(),6)
      assert.ok(await artwork.evaluateAll(async images=>{
        await Promise.all(images.map(image=>image.decode()))
        return images.every(image=>image.clientWidth>=44&&image.clientHeight>=44)
      }))
      assert.doesNotMatch(await route.innerText(),lang==='en'?/0 saved|Nothing saved|missing|Start an application/:/已收藏 0|尚未收藏|还差|请先创建/)
      assert.equal(await page.getByRole('region',{name:lang==='en'?'Knowledge library':'资料库'}).count(),0)
      await artwork.nth(4).click()
      const funding=route.getByRole('button',{name:new RegExp(labels[lang].funding),pressed:true})
      await funding.waitFor()
      assert.equal(await funding.locator('img').count(),1)
    },{lang,firstVisit:true})
  })

  test(`Profile empty actions share placement and keyboard editing starts with school in ${lang}`,async()=>{
    await fixture(async(page,l)=>{
      const actions=[l.education,l.scores,l.languages].map(name=>page.getByRole('button',{name,exact:true}))
      for(const action of actions)assert.ok(await action.isVisible())
      const classes=await Promise.all(actions.map(action=>action.getAttribute('class')))
      assert.equal(new Set(classes).size,1)
      await actions[0].focus()
      await page.keyboard.press('Enter')
      await page.getByRole('heading',{name:l.edit,exact:true}).waitFor()
      const first=page.locator('form.profile-form input').first()
      assert.ok(await first.evaluate(element=>element===document.activeElement))
      const heading=await page.getByRole('heading',{name:l.edit,exact:true}).boundingBox()
      const back=await page.getByRole('button',{name:l.back,exact:true}).boundingBox()
      assert.ok(heading.y>=0&&back.y>=0&&back.y+back.height<800)
    },{lang,mode:'profile'})
  })

  test(`Documents keeps the Profile tab row at the same height in ${lang}`,async()=>{
    await fixture(async(page)=>{
      const tabs=page.getByRole('navigation',{name:'Profile sections'})
      const before=await tabs.boundingBox()
      await tabs.getByRole('button',{name:'Documents',exact:true}).click()
      await page.locator('[data-library=documents]').waitFor()
      assert.equal((await tabs.boundingBox()).y,before.y)
    },{lang,mode:'profile'})
  })

  test(`Documents keeps upload with handling conditions above a compact illustration in ${lang}`,async()=>{
    await fixture(async(page,l)=>{
      await page.getByRole('heading',{name:l.empty,exact:true}).waitFor()
      const intro=page.locator('[data-library="documents"]')
      const upload=intro.getByRole('button',{name:l.upload,exact:true})
      const note=page.locator('#document-handling')
      assert.match(await note.innerText(),lang==='en'?/won’t verify.*separate permission/:/不会验证.*单独授权/)
      assert.ok((await upload.boundingBox()).y<(await intro.locator('img').boundingBox()).y)
      assert.ok((await intro.locator('img').boundingBox()).height<=132)
      await upload.click()
      await page.locator('#document-upload input[type=file]').waitFor()
      assert.equal(await page.getByRole('button',{name:l.upload,exact:true}).count(),1)
      assert.equal(await page.evaluate(()=>window.writingOpened),undefined)
    },{lang,mode:'documents'})
  })
}

test('Home hides the illustration column with its image and retains the application before Continue',async()=>{
  const app=F.journeyRecord(structuredClone(F.firstApplication))
  await fixture(async page=>{
    const action=page.getByRole('button',{name:'Continue my application',exact:true})
    await action.waitFor()
    const section=action.locator('xpath=ancestor::section')
    const context=section.locator('p').filter({hasText:app.target.institution}).first()
    assert.ok(await context.evaluate((element)=>Boolean(element.compareDocumentPosition(element.parentElement.querySelector('button'))&Node.DOCUMENT_POSITION_FOLLOWING)))
    assert.equal(await context.locator('img').count(),0)
    assert.equal(await section.evaluate(element=>getComputedStyle(element).gridTemplateColumns.split(' ').length),1)
  },{applications:[app],width:497})
})

test('Tablet touch actions retain 44px hit areas',async()=>{
  await fixture(async page=>{
    for(const button of await page.locator('header button').all())assert.ok((await button.boundingBox()).height>=44)
  },{width:810,touch:true})
  await fixture(async(page,l)=>{
    const action=page.getByRole('button',{name:l.scores,exact:true})
    assert.ok((await action.boundingBox()).height>=44)
  },{width:810,touch:true,mode:'profile'})
})

for (const width of [390,1440]) test('Home keeps a milestone steady at the top of a populated page at '+width,async()=>{
  const app=F.journeyRecord(structuredClone(F.firstApplication))
  app.target.programme='Computer Science and Mathematics with a year abroad and a research placement'
  await fixture(async page=>{
    await page.getByRole('button',{name:'Continue my application',exact:true}).waitFor()
    const route=page.getByRole('region',{name:'Your route',exact:true})
    for (const label of [/Build profile/,/Funding/]) {
      const step=route.getByRole('button',{name:label}).and(route.locator('button[aria-pressed]'))
      await page.evaluate(()=>window.scrollTo(0,0))
      const before=await step.boundingBox()
      assert.ok(before.y+before.height/2<800)
      await step.click()
      const after=await step.boundingBox()
      assert.ok(Math.abs(before.y-after.y)<=1,'Step moved by '+(after.y-before.y)+'px')
    }
    await page.setViewportSize({width:width===390?1440:390,height:800})
    await page.waitForFunction(()=>!document.querySelector('section[aria-labelledby="home-hero-title"]').style.minHeight)
  },{applications:[app],width,touch:width===390})
})
