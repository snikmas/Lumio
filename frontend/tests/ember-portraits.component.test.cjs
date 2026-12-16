const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const fs = require('node:fs')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const {ASSISTANT_AVATARS, avatarSource, avatarNeedsCrop, resolveAvatar} = require('../lib/assistant-avatars.ts')
const root = path.resolve(__dirname, '..')
const portraits = ['lin','eli','noor','finn']
const bundle = browserBundle(`
  const React = require('react'), {createRoot} = require('react-dom/client')
  const Settings = require('../components/workspace-settings.tsx').default
  const {useAssistantAppearance} = require('../lib/use-assistant-appearance.ts')
  const {default:Art, CompanionAvatar} = require('../components/companion-art.tsx')
  function App() {
    const appearance = useAssistantAppearance()
    const workspace = {chats:[],connection:{route:'fixture'},refresh:()=>{}}
    return React.createElement(CompanionAvatar.Provider,{value:appearance.avatar},
      React.createElement('div',{id:'identity'},'Wren',
        ...['launcher','message','welcome'].map(id=>React.createElement(Art,{key:id,className:'test-'+id}))),
      React.createElement(Settings,{appearance,workspace,motion:false,onMotionChange:()=>{},onResetLayout:()=>{},
        language:window.testLanguage,section:'agent'}))
  }
  createRoot(document.getElementById('root')).render(React.createElement(App))
`, path.join(__dirname,'ember-portrait-entry.cjs'), {overrides:{
  [path.join(root,'components/gmail-pilot.tsx')]: 'exports.GmailSettings=()=>null',
}})

test('four portrait IDs extend the existing saved choices with complete image assets and crop contracts',()=>{
  assert.deepEqual(ASSISTANT_AVATARS.map(option=>option.id),['girl-02','girl-01','boy-01','boy-02',...portraits])
  for(const id of portraits) {
    assert.equal(resolveAvatar(id),id)
    assert.equal(avatarNeedsCrop(id),false)
    assert(fs.statSync(path.join(root,'public',avatarSource(id))).size>0)
  }
  for(const id of ['girl-01','boy-01','boy-02'])assert.equal(avatarNeedsCrop(id),true)
  assert.equal(resolveAvatar('unknown'),'girl-02')
})

for(const language of ['en','zh-CN'])test(`new Wren portraits use the real picker, persist and synchronize context (${language})`,async()=>{
  const browser=await chromium.launch({headless:true})
  try {
    const context=await browser.newContext({viewport:{width:390,height:900},serviceWorkers:'block'})
    await context.addInitScript(value=>{
      if(location.origin!=='https://portraits.invalid')return
      window.testLanguage=value
      localStorage.setItem('lumio-language',value)
    },language)
    const requests=[],errors=[]
    context.on('page',page=>page.on('pageerror',error=>errors.push(error.message)))
    await context.route('**/*',route=>{
      const url=new URL(route.request().url())
      assert.equal(url.origin,'https://portraits.invalid')
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div>'})
      requests.push({method:route.request().method(),path:url.pathname})
      assert(!url.pathname.startsWith('/api/'),'appearance cannot dispatch workspace actions')
      assert(/^\/(avatars|illustrations|workspace\/art)\//.test(url.pathname))
      return route.fulfill({path:path.join(root,'public',url.pathname)})
    })
    const css=fs.readFileSync(path.join(root,'app/companion.css'),'utf8')+'\n'+bundle.css
    async function mount(page) {
      await page.goto('https://portraits.invalid/')
      await page.evaluate(value=>document.documentElement.lang=value,language)
      await page.addStyleTag({content:css})
      await page.addScriptTag({content:bundle.script})
      await page.locator('input[name="assistant-avatar"]').first().waitFor()
    }
    async function source(page,id) {
      await page.waitForFunction(source=>{
        const images=[...document.querySelectorAll('#identity img, .studio-character img')]
        return images.length===4&&images.every(image=>image.getAttribute('src')===source&&image.complete&&image.naturalWidth>0)
      },`/workspace/art/${id}.webp`)
      assert.equal(await page.locator('#identity').innerText(),'Wren')
      assert.equal(await page.locator('#identity .companion-art-full-portrait').count(),0)
    }
    const page=await context.newPage()
    await mount(page)
    assert.equal(await page.locator('input[name="assistant-avatar"]').count(),8)
    for(const id of portraits) {
      const radio=page.locator(`input[value="${id}"]`)
      await radio.check()
      await source(page,id)
      assert.equal(await page.evaluate(()=>localStorage.getItem('jingdong-assistant-avatar-v1')),id)
      await mount(page)
      await source(page,id)
      assert.equal(await page.locator(`input[value="${id}"]`).isChecked(),true)
    }
    const another=await context.newPage()
    await mount(another)
    await source(another,'finn')
    await page.locator('input[value="lin"]').check()
    await source(another,'lin')
    assert.equal(await another.locator('input[value="lin"]').isChecked(),true)
    assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
})
