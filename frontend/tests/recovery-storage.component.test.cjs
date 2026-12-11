const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const {workspaceFixture} = require('./navigation-catalogue-fixture.cjs')
const bundle = browserBundle(`
  const React=require('react')
  const {createRoot}=require('react-dom/client')
  const {useWorkspace}=require('../lib/use-workspace.ts')
  function Harness(){
    const w=useWorkspace()
    return React.createElement('div',{'data-ready':Boolean(w.connection&&w.recordsLoaded)},
      React.createElement('button',{onClick:()=>void w.newChat()},'Create chat'),
      React.createElement('button',{onClick:()=>w.sendAssistantMessage('Synthetic question')},'Send question'),
      React.createElement('p',{role:'alert'},w.error||w.assistantError))
  }
  createRoot(document.getElementById('root')).render(React.createElement(Harness))
`,path.join(__dirname,'recovery-storage-entry.cjs'))

for(const [action,key] of [['Create chat','lumio-chat-creation'],['Send question','lumio-assistant-receipt']]){
  test(`${action} cannot dispatch without a retained recovery identity`,async()=>{
    const browser=await chromium.launch({headless:true})
    const fixture=workspaceFixture(), writes=[], errors=[]
    try{
      const page=await browser.newPage()
      page.on('pageerror',error=>errors.push(error.message))
      await page.route('**/*',route=>{
        const request=route.request(),url=new URL(request.url())
        assert.equal(url.origin,'https://recovery-fixture.invalid')
        if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<html lang="en"><div id="root"></div></html>'})
        if(request.method()!=='GET')writes.push(url.pathname)
        return fixture.handle(route)
      })
      await page.goto('https://recovery-fixture.invalid/')
      await page.evaluate(key=>{
        const original=Storage.prototype.setItem
        Storage.prototype.setItem=function(name,value){
          if(name===key)throw new DOMException('Synthetic denied storage','SecurityError')
          return original.call(this,name,value)
        }
      },key)
      await page.addScriptTag({content:bundle.script})
      await page.locator('[data-ready="true"]').waitFor()
      await page.getByRole('button',{name:action,exact:true}).click()
      await page.getByRole('alert').filter({hasText:'Enable site storage'}).waitFor()
      assert.deepEqual(writes,[])
      assert.deepEqual(fixture.unexpected,[])
      assert.deepEqual(errors,[])
    }finally{await browser.close()}
  })
}
