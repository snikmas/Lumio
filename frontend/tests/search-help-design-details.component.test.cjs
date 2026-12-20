const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')

const bundle = browserBundle(`
  const React=require('react'),{createRoot}=require('react-dom/client')
  const Search=require('../components/workspace-search.tsx').default
  const Help=require('../components/pen-help.tsx').default
  const styles=require('../components/pen-workspace.module.css')
  window.actions=[]
  const act=(...args)=>{window.actions.push(args);return !window.blockNavigation}
  function App(){
    const [feedback,onFeedback]=React.useState({category:0,message:''})
    return React.createElement('div',{className:styles.shell+' workspace-shell', 'data-studio':true},
      React.createElement('header',{style:{display:'flex',justifyContent:'flex-end'}},React.createElement(Search,{
        defaultTab:'universities',applications:[],onNavigate:key=>act('page',key),onSearch:(query,tab)=>act('catalogue',query,tab),
        onApplication:key=>act('application',key),onComparison:key=>act('comparison',key)})),
      React.createElement(Help,{feedback,onFeedback,onGuide:key=>act('guide',key),onSettings:()=>act('settings')}))
  }
  createRoot(document.getElementById('root')).render(React.createElement(App))
`,path.join(__dirname,'search-help-design-details-entry.cjs'))

const tokens='*{box-sizing:border-box} body{margin:0;padding:20px;font-family:Arial} :root{--display-font:Georgia;--paper:#282624;--paper-2:#36312b;--sheet:#302d29;--ink:#f2e8d9;--ink2:#d1c5b7;--line:#4b443e;--line2:#655b50;--olive:#efba79;--olive-deep:#efba79;--olive-wash:#4c3c29;--r-s:6px;--r-m:10px} button,input{font:inherit} .sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}'

async function scenario(run,{language='en',width=1440,touch=false,mac=false,failed=false}={}){
  const browser=await chromium.launch({headless:true})
  try{
    const page=await browser.newPage({viewport:{width,height:900},hasTouch:touch}),errors=[]
    page.setDefaultTimeout(4000)
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',route=>{
      const request=route.request(),p=new URL(request.url()).pathname
      assert.equal(request.method(),'GET')
      if(p==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="'+language+'"><div id="root"></div></html>'})
      if(p.startsWith('/workspace/fonts/'))return route.fulfill({status:204,body:''})
      if(p==='/api/bootstrap')return route.fulfill({json:{ok:true,data:{csrf:'synthetic',route:'fixture',mode:'fixture'}}})
      if(p==='/api/funding-comparisons')return failed
        ?route.fulfill({status:503,json:{ok:false,error:{code:'source_unavailable',message:'Synthetic comparison failure'}}})
        :route.fulfill({json:{ok:true,data:[]}})
      assert.fail('Unexpected request '+p)
    })
    await page.goto('https://search-help.invalid/')
    if(mac)await page.evaluate(()=>Object.defineProperty(navigator,'platform',{value:'MacIntel'}))
    await page.addStyleTag({content:tokens+bundle.css})
    await page.addScriptTag({content:bundle.script})
    const en=language==='en'
    await page.getByRole('button',{name:en?'Search workspace':'搜索工作台',exact:true}).waitFor()
    const dialog=page.getByRole('dialog',{name:en?'Search workspace':'搜索工作台',exact:true})
    const input=dialog.getByRole('textbox',{name:en?'Search':'搜索',exact:true})
    await run(page,{en,dialog,input})
    assert.deepEqual(errors,[])
  }finally{await browser.close()}
}

for(const language of ['en','zh-CN']){
  test(`search keeps typing focus and the selected destination through reordered results (${language})`,async()=>scenario(async(page,{en,dialog,input})=>{
    await page.keyboard.press('Control+k')
    await input.fill('prof')
    await input.press('ArrowDown')
    assert.equal(await input.evaluate(el=>el===document.activeElement),true)
    await page.keyboard.type('ile')
    assert.equal(await input.inputValue(),'profile')
    assert.match(await dialog.locator('[data-search-active]').innerText(),en?/Search the catalogue/:/搜索大学和项目/)
    assert.equal(await dialog.getByRole('status',{name:en?'Selected search result':'已选搜索结果'}).innerText(),await dialog.locator('[data-search-active]').innerText())
    await input.press('Enter')
    assert.deepEqual(await page.evaluate(()=>window.actions),[['catalogue','profile','universities']])
    assert.equal(await dialog.count(),0)
    await page.keyboard.press('Control+k')
    await input.fill('prof')
    for(let n=0;n<3;n++)await input.press('ArrowDown')
    await page.keyboard.type('ile')
    const active=dialog.locator('[data-search-active]')
    assert.equal(await active.innerText(),en?'Profile':'个人资料')
    await input.press('Enter')
    assert.deepEqual((await page.evaluate(()=>window.actions)).at(-1),['page','我的资料'])
  },{language}))

  test(`search preserves default Enter, guarded navigation, composition and ordinary Tab (${language})`,async()=>scenario(async(page,{en,dialog,input})=>{
    await page.keyboard.press('Control+k')
    await input.fill('   ');await input.press('Enter')
    assert.equal(await dialog.isVisible(),true)
    await page.evaluate(()=>{window.blockNavigation=true})
    await input.fill(en?'Documents':'文档');await input.press('Enter')
    assert.deepEqual(await page.evaluate(()=>window.actions),[['page','文档']])
    assert.equal(await dialog.isVisible(),true)
    await page.evaluate(()=>{window.blockNavigation=false;window.actions=[]})
    await input.fill(en?'profile':'个人资料')
    await input.dispatchEvent('compositionstart')
    const previous=await dialog.locator('[data-search-active]').getAttribute('id')
    await input.press('ArrowDown');await input.press('Enter')
    assert.equal(await dialog.locator('[data-search-active]').getAttribute('id'),previous)
    assert.deepEqual(await page.evaluate(()=>window.actions),[])
    await input.dispatchEvent('compositionend')
    await input.dispatchEvent('keydown',{key:'ArrowDown',isComposing:true})
    assert.equal(await dialog.locator('[data-search-active]').getAttribute('id'),previous)
    await input.press('Enter')
    assert.deepEqual(await page.evaluate(()=>window.actions),[['page','我的资料']])
    await page.keyboard.press('Control+k');await input.fill('Tideline');await input.press('Enter')
    assert.deepEqual((await page.evaluate(()=>window.actions)).at(-1),['catalogue','Tideline','universities'])
    await page.keyboard.press('Control+k');await input.fill('profile');await input.press('ArrowUp')
    await input.press('Tab')
    const close=dialog.getByRole('button',{name:en?'Close search':'关闭搜索',exact:true})
    assert.equal(await close.evaluate(el=>el===document.activeElement),true)
    await page.keyboard.press('Tab')
    assert.equal(await dialog.getByRole('button',{name:en?'Profile':'个人资料',exact:true}).evaluate(el=>el===document.activeElement),true)
    await page.keyboard.press('Enter')
    assert.deepEqual((await page.evaluate(()=>window.actions)).at(-1),['page','我的资料'])
  },{language}))

  for(const width of [320,390,1440])test(`global hint and Help search have one usable field at ${width}px (${language})`,async()=>scenario(async(page,{en,dialog,input})=>{
    const help=page.getByRole('searchbox',{name:en?'Search help articles':'搜索帮助文章',exact:true})
    await help.focus()
    const styles=await help.evaluate(el=>({border:getComputedStyle(el).borderTopWidth,outline:getComputedStyle(el).outlineStyle,
      frame:getComputedStyle(el.closest('label')).outlineStyle,svg:el.closest('label').querySelector('svg').getBoundingClientRect().toJSON(),input:el.getBoundingClientRect().toJSON()}))
    assert.equal(styles.border,'0px');assert.equal(styles.outline,'none');assert.equal(styles.frame,'solid')
    assert(Math.abs(styles.svg.y+styles.svg.height/2-styles.input.y-styles.input.height/2)<1)
    await help.fill('no matching synthetic article')
    await page.getByRole('status').filter({hasText:en?'No matching articles.':'没有匹配的文章。'}).waitFor()
    await help.fill(en?'Wren':'小渡')
    await page.getByRole('button',{name:en?/Work with Wren/:/使用小渡助手/}).click()
    assert.deepEqual((await page.evaluate(()=>window.actions)).at(-1),['settings'])
    await page.keyboard.press('Control+k')
    assert.equal(await input.getAttribute('placeholder'),en?'Search Lumio':'搜索知渡')
    const description=page.locator('[id="'+await input.getAttribute('aria-describedby')+'"]')
    assert.match(await description.innerText(),en?/university, programme, scholarship or saved comparison/:/大学、项目、奖学金或已保存的比较/)
    const fits=await input.evaluate(el=>{const canvas=document.createElement('canvas'),c=canvas.getContext('2d');c.font=getComputedStyle(el).font;return c.measureText(el.placeholder).width<=el.clientWidth})
    assert.equal(fits,true)
    await input.press('Escape');assert.equal(await dialog.count(),0)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  },{language,width}))
}

test('search shortcut shows on deliberate hover and focus, dismisses with Escape and activates immediately on touch',async()=>{
  await scenario(async page=>{
    const button=page.getByRole('button',{name:'Search workspace',exact:true}),hint=page.getByRole('tooltip')
    await button.hover();assert.equal(await hint.count(),0)
    await hint.waitFor();assert.match(await hint.innerText(),/Search\s+Ctrl\+K/)
    await hint.hover();assert.equal(await hint.isVisible(),true)
    await page.mouse.move(0,0);assert.equal(await hint.count(),0)
    await button.focus();await hint.waitFor();await button.press('Escape');assert.equal(await hint.count(),0)
    await button.press('Enter');await page.getByRole('dialog',{name:'Search workspace',exact:true}).waitFor()
  })
  await scenario(async page=>{
    const button=page.getByRole('button',{name:'Search workspace',exact:true})
    await button.focus();assert.match(await page.getByRole('tooltip').innerText(),/⌘ K/)
    await button.tap();await page.getByRole('dialog',{name:'Search workspace',exact:true}).waitFor()
    assert.equal(await page.getByRole('tooltip').count(),0)
  },{touch:true,width:390,mac:true})
})

test('comparison load failure keeps retry tabbable beside search results',async()=>scenario(async(page,{dialog,input})=>{
  await page.keyboard.press('Control+k')
  const retry=dialog.getByRole('button',{name:'Retry',exact:true})
  await retry.waitFor();await input.fill('profile');await input.press('ArrowDown')
  assert.equal(await input.evaluate(el=>el===document.activeElement),true)
  await input.press('Tab');await page.keyboard.press('Tab')
  assert.equal(await retry.evaluate(el=>el===document.activeElement),true)
  await page.keyboard.press('Enter');await retry.waitFor()
  await dialog.getByRole('button',{name:'Profile',exact:true}).click()
  assert.deepEqual(await page.evaluate(()=>window.actions),[['page','我的资料']])
},{failed:true}))
