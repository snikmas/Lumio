const assert=require('node:assert/strict')
const {test}=require('node:test')
const {chromium}=require('playwright')
const bundle=require('./isolated-workspace.cjs')
const F=require('./navigation-catalogue-fixture.cjs')

async function scenario(run,{language='en',width=390,motion='no-preference',hash='#documents',assistantWidth=298}={}) {
  const browser=await chromium.launch({headless:true})
  const fixture=F.workspaceFixture({applications:[F.firstApplication]})
  try {
    const page=await browser.newPage({viewport:{width,height:840},hasTouch:width<700,reducedMotion:motion})
    page.setDefaultTimeout(6000)
    const errors=[]
    page.on('pageerror',error=>errors.push(error.message))
    await page.addInitScript(({language,assistantWidth})=>{
      localStorage.setItem('lumio-language',language)
      localStorage.setItem('lumio-welcome-dismissed','yes')
      localStorage.setItem('lumio-quick-tour-dismissed','yes')
      localStorage.setItem('jingdong-workspace-layout-v3',JSON.stringify({assistant:assistantWidth,assistantOpen:false,motion:true}))
    },{language,assistantWidth})
    await page.route('**/*',route=>{
      const url=new URL(route.request().url())
      assert.equal(url.origin,'https://wren-design.invalid','No external requests')
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html><div id="root"></div></html>'})
      if(url.pathname.startsWith('/api/'))return fixture.handle(route)
      if(/\.(webp|png|jpg|svg|woff2)$/.test(url.pathname))return route.fulfill({status:204,body:''})
      assert.fail('Unexpected request '+url.pathname)
    })
    await page.goto('https://wren-design.invalid/'+hash)
    await page.addStyleTag({content:bundle.css})
    await page.addScriptTag({content:bundle.script})
    const en=language==='en'
    const launcher=page.getByRole('button',{name:en?'Open Wren':'打开小渡',exact:true})
    await launcher.waitFor()
    const panel=page.locator('#agent-chat-panel')
    await run({page,panel,launcher,en})
    assert.deepEqual(errors,[])
    assert.deepEqual(fixture.unexpected,[])
    assert.equal(fixture.requests.some(request=>request.method!=='GET'),false)
  } finally {await browser.close()}
}

for(const language of ['en','zh-CN'])for(const width of [390,1440])for(const motion of ['no-preference','reduce']) {
  test(`Wren opens and dismisses immediately, restores focus, and closes History on focus leave: ${language}, ${width}, ${motion}`,async()=>{
    await scenario(async({page,panel,launcher,en})=>{
      await launcher.focus()
      await page.keyboard.press('Enter')
      assert.equal(await panel.evaluate(el=>el===document.activeElement),true)
      await page.keyboard.press('Tab')
      assert.equal(await panel.evaluate(el=>el.contains(document.activeElement)),true)
      await page.keyboard.press('Escape')
      assert.equal(await launcher.evaluate(el=>el===document.activeElement),true)
      assert.equal(await panel.evaluate(el=>getComputedStyle(el).visibility),'hidden')
      assert.equal(await page.locator('.assistant-backdrop').count(),0)

      await page.keyboard.press('Enter')
      // Exercise Escape without waiting for an opening animation or visible-state assertion.
      await page.keyboard.press('Escape')
      assert.equal(await launcher.evaluate(el=>el===document.activeElement),true)
      await page.keyboard.press('Enter')
      await page.locator('#assistant-input').waitFor()
      assert.equal(await panel.getByRole('heading',{name:en?'How can I help?':'有什么可以帮你？',exact:true}).count(),0)
      assert.equal(await panel.locator('[class*=welcomeArt]').count(),0)
      assert.match(await panel.innerText(),en?/Offline sample workspace/:/离线样例/)
      assert.equal(await panel.locator('.assistant-avatar').count(),1)
      for(const control of await panel.locator('header').getByRole('button').all()) {
        if(await control.isDisabled())continue
        const box=await control.boundingBox()
        // The separate conversation selector is text, outside the header action toolbar.
        if(await control.getAttribute('aria-describedby'))continue
        assert.ok(box.width>=44&&box.height>=44,`Header action is ${box.width} × ${box.height}`)
      }
      const history=panel.locator('details').filter({has:page.locator('summary[aria-label="'+(en?'History':'历史')+'"]')})
      const summary=history.locator('summary')
      await summary.focus()
      await page.keyboard.press('Enter')
      assert.equal(await history.getAttribute('open'),'')
      let escaped=false
      for(let index=0;index<8;index++) {
        await page.keyboard.press('Tab')
        if(!await history.evaluate(el=>el.contains(document.activeElement))) {escaped=true;break}
      }
      assert.equal(escaped,true)
      const focusAfterHistory=await page.locator(':focus').getAttribute('aria-label')
      assert.equal(await history.getAttribute('open'),null)
      assert.equal(await page.locator(':focus').getAttribute('aria-label'),focusAfterHistory)

      const collapse=panel.locator('button.assistant-icon-button')
      if(width<700)await collapse.tap()
      else await collapse.click()
      // A visible closing sheet must never coexist with an interactive page beneath it.
      assert.equal(await panel.evaluate(el=>getComputedStyle(el).visibility),'hidden')
      assert.equal(await page.locator('.assistant-backdrop').count(),0)
      assert.equal(await page.locator('main').first().getAttribute('inert'),null)
      assert.equal(await launcher.evaluate(el=>el===document.activeElement),true)
    },{language,width,motion})
  })
}

for(const language of ['en','zh-CN'])for(const motion of ['no-preference','reduce']) {
  test(`Home keeps its illustrated welcome and a prefilled step focuses typing: ${language}, ${motion}`,async()=>{
    await scenario(async({page,panel,launcher,en})=>{
      await launcher.click()
      await panel.getByRole('heading',{name:en?'How can I help?':'有什么可以帮你？',exact:true}).waitFor()
      assert.equal(await panel.locator('[class*=welcomeArt]').count(),1)
      await panel.locator('button.assistant-icon-button').click()
      const step=page.getByRole('button',{name:en?'Ask about this step':'问问这一步',exact:true})
      await step.click()
      const input=page.locator('#assistant-input')
      assert.equal(await input.evaluate(el=>el===document.activeElement),true)
      assert.ok((await input.inputValue()).length>0)
      const draft=await input.inputValue()
      await page.keyboard.press('Escape')
      assert.equal(await step.evaluate(el=>el===document.activeElement),true)
      await step.click()
      assert.equal(await input.evaluate(el=>el===document.activeElement),true)
      assert.equal(await input.inputValue(),draft)
    },{language,motion,hash:'#home'})
  })
}

for(const language of ['en','zh-CN'])test(`Application chat arrow stays with its label in ${language}`,async()=>{
  await scenario(async({page,panel,launcher,en})=>{
    await launcher.click()
    const action=panel.getByRole('button',{name:new RegExp(en?'New application chat':'新建申请对话')})
    await action.waitFor()
    const geometry=await action.locator('strong').evaluate(el=>{
      const label=document.createRange()
      label.selectNodeContents(el.firstChild)
      const text=label.getBoundingClientRect(),icon=el.querySelector('svg').getBoundingClientRect()
      return {text:{top:text.top,bottom:text.bottom},icon:{top:icon.top,bottom:icon.bottom}}
    })
    assert.ok(geometry.icon.top<geometry.text.bottom&&geometry.icon.bottom>geometry.text.top)
    await page.keyboard.press('Escape')
  },{language,hash:'#applications/records/'+F.firstApplication.application.application_id})
})

for(const width of [390,1440])test(`Writing opens with typing focus at ${width}`,async()=>{
  await scenario(async({page,launcher})=>{
    await launcher.focus()
    await page.keyboard.press('Enter')
    assert.equal(await page.locator('#assistant-input').evaluate(el=>el===document.activeElement),true)
    await page.keyboard.press('Escape')
    assert.equal(await launcher.evaluate(el=>el===document.activeElement),true)
  },{width,hash:'#writing'})
})

test('minimum dock width keeps 44px header actions within the panel',async()=>{
  await scenario(async({panel,launcher})=>{
    await launcher.click()
    const bounds=await panel.boundingBox()
    assert.equal(bounds.width,260)
    const actions=panel.locator('header button:not([aria-describedby]),header summary')
    for(const action of await actions.all()) {
      const box=await action.boundingBox()
      assert.ok(box.width>=44&&box.height>=44)
      assert.ok(box.x>=bounds.x&&box.x+box.width<=bounds.x+bounds.width)
    }
  },{width:1440,assistantWidth:260})
})
