const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const F = require('./navigation-catalogue-fixture.cjs')

const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const {useWorkspace} = require('../lib/use-workspace.ts')
  const Agent = require('../components/agent-chat-panel.tsx').default
  function App() {
    const w = useWorkspace()
    window.w = w
    return React.createElement(Agent, {
      workspace:w, avatar:'wren', journeyApplications:[], open:true, onOpenChange:()=>{},
      onOpenApplication:()=>{}, onOpenResearch:()=>false,
      layout:{width:400,compact:false,resizable:false,maxWidth:600,setWidth:()=>{}},
    })
  }
  createRoot(document.getElementById('root')).render(React.createElement(App))
`, path.join(__dirname, 'chat-context-recovery-entry.cjs'))

for (const language of ['en', 'zh-CN']) test(`reopened context-limit chat explains Continue in ${language}`, async () => {
  const browser = await chromium.launch({headless:true})
  const fixture = F.workspaceFixture()
  const writes = [], errors = []
  let chat = {
    session_id:F.chatId,title:'Retained long turn',route:'fixture',reservation:false,
    status:'error',error_code:'context_limit',pending:['model'],selected_application_id:null,
    workflow_selection_required:false,context_revision:'context',cloud_consent:true,
    consent_revision:1,workflow_summary:null,messages:[],workflows:[],preparation:null,actions:[],
  }
  try {
    const page = await browser.newPage({serviceWorkers:'block'})
    page.setDefaultTimeout(7000)
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(id => sessionStorage.setItem('jingdong-chat-id', id), F.chatId)
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url()), p = url.pathname
      assert.equal(url.origin,'https://checkpoint.example.invalid','No external network')
      const ok = data => route.fulfill({json:{ok:true,data}})
      if(p==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html lang="${language}"><div id="root"></div></html>`})
      if(p.startsWith('/avatars/')||p.startsWith('/ember/'))return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg"/>'})
      if(p==='/api/chats')return ok([chat])
      if(p===`/api/chats/${F.chatId}`)return ok(chat)
      if(p===`/api/chats/${F.chatId}/research-jobs`)return ok({jobs:[],limit:50,has_more:false})
      if(p===`/api/chats/${F.chatId}/actions`&&request.method()==='POST'){
        writes.push(request.postDataJSON())
        chat={...chat,status:'idle',error_code:null,pending:[]}
        return ok({session_id:F.chatId})
      }
      return fixture.handle(route)
    })
    await page.goto('https://checkpoint.example.invalid/')
    await page.addScriptTag({content:bundle.script})
    await page.waitForFunction(()=>window.w?.chat?.error_code==='context_limit')
    const label=language==='en'?'Continue without oversized results':'不读取过大结果并继续'
    const retained=language==='en'?'Full conversation history stays saved':'完整对话记录仍会保存'
    assert.ok(await page.getByRole('alert').textContent().then(text=>text.includes(retained)))
    await page.getByRole('button',{name:label,exact:true}).waitFor()
    assert.equal(writes.length,0,'Opening a retained error must not continue automatically')
    await page.reload()
    await page.addScriptTag({content:bundle.script})
    await page.waitForFunction(()=>window.w?.chat?.error_code==='context_limit')
    assert.equal(await page.evaluate(()=>window.w.assistantError),'','No transient error is needed')
    assert.ok((await page.getByRole('alert').textContent()).includes(retained))
    await page.getByRole('button',{name:label,exact:true}).click()
    await page.waitForFunction(()=>window.w?.chat?.error_code===null)
    assert.equal(writes.length,1)
    assert.equal(writes[0].operation,'continue')
    assert.deepEqual(errors,[])
    assert.deepEqual(fixture.unexpected,[])
  } finally {await browser.close()}
})
