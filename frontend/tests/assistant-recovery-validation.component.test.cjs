const path = require('node:path')
const root = path.resolve(__dirname, '..', '..')
const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require(path.join(root, 'frontend/node_modules/playwright'))
const {browserBundle} = require(path.join(root, 'frontend/tests/component-loader.cjs'))
const F = require(path.join(root, 'frontend/tests/navigation-catalogue-fixture.cjs'))
const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const {useWorkspace} = require('../lib/use-workspace.ts')
  function App() {const w = useWorkspace(); window.w = w; return null}
  createRoot(document.getElementById('root')).render(React.createElement(App))
`, path.join(root, 'frontend/tests/reviewer-recovery-entry.cjs'))

test('uncertain assistant action survives malformed receipts and storage failure without replay', async () => {
  const browser = await chromium.launch({headless: true})
  try {
    const page = await browser.newPage()
    let id, writes = 0, validReceipt = false
    const errors=[]
    page.on('pageerror',error=>errors.push(error.message))
    const chat = {
      session_id: F.chatId, title: 'Synthetic', route: 'fixture', reservation: false,
      status: 'idle', error_code: null, pending: [], selected_application_id: null,
      workflow_selection_required: false, context_revision: 'context', cloud_consent: true,
      consent_revision: 1, workflow_summary: null, messages: [], workflows: [], preparation: null, actions: [],
    }
    const fixture = F.workspaceFixture()
    await page.addInitScript(id => sessionStorage.setItem('jingdong-chat-id', id), F.chatId)
    await page.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url()), p = url.pathname
      assert.equal(url.origin, 'https://checkpoint.example.invalid')
      const ok = data => route.fulfill({json: {ok: true, data}})
      if (p === '/') return route.fulfill({contentType: 'text/html', body: '<div id="root"></div>'})
      if (p === '/api/chats') return ok([chat])
      if (p === `/api/chats/${F.chatId}`) return ok(chat)
      if (p === `/api/chats/${F.chatId}/research-jobs`) return ok({jobs: [], limit: 50, has_more: false})
      if (p === `/api/chats/${F.chatId}/actions`) {
        writes++
        id = req.postDataJSON().action_id
        return ok({session_id: 5})
      }
      if (p === `/api/chats/${F.chatId}/actions/${id}`) {
        return ok({id, state: 'complete', result: {ok: true, data: {session_id: validReceipt ? F.chatId : 5}}})
      }
      return fixture.handle(route)
    })
    await page.goto('https://checkpoint.example.invalid/')
    await page.addScriptTag({content: bundle.script})
    await page.waitForFunction(() => window.w?.recordsLoaded && window.w.chat)
    await page.evaluate(() => window.w.sendAssistantMessage('Synthetic unknown outcome'))
    await page.waitForFunction(() => window.w.uncertain && !window.w.busy)
    assert.equal(await page.evaluate(()=>window.w.assistantUncertain),true)
    const marker=await page.evaluate(()=>sessionStorage.getItem('lumio-assistant-receipt'))
    assert.equal(JSON.parse(marker).id,id)
    await page.evaluate(()=>window.w.retry())
    assert.equal(await page.evaluate(()=>window.w.uncertain),true)
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('lumio-assistant-receipt')),marker)
    assert.equal(writes,1)
    await page.evaluate(()=>{
      window.originalSet=Storage.prototype.setItem
      Storage.prototype.setItem=function(key,value){
        if(key==='lumio-assistant-receipt')throw new DOMException('Synthetic denial','SecurityError')
        return window.originalSet.call(this,key,value)
      }
    })
    await page.evaluate(()=>window.w.retry())
    assert.equal(await page.evaluate(()=>window.w.uncertain),true)
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('lumio-assistant-receipt')),marker)
    assert.equal(writes,1)
    await page.evaluate(()=>{Storage.prototype.setItem=window.originalSet})
    validReceipt=true
    await page.evaluate(()=>window.w.retry())
    assert.equal(await page.evaluate(()=>window.w.uncertain),false)
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('lumio-assistant-receipt')),null)
    assert.equal(writes,1)
    await page.evaluate(()=>window.w.action('select',{application_id:null}))
    assert.equal(await page.evaluate(()=>window.w.assistantUncertain),true)
    const actionId=id
    await page.evaluate(()=>window.w.retry())
    assert.equal(id,actionId)
    assert.equal(await page.evaluate(()=>window.w.assistantUncertain),true)
    await page.evaluate(()=>window.w.acknowledge())
    await page.waitForFunction(()=>!window.w.uncertain)
    await page.evaluate(()=>window.w.execute(async()=>{throw new Error('Unrelated save failed')}))
    assert.equal(await page.evaluate(()=>window.w.uncertain),true)
    assert.equal(await page.evaluate(()=>window.w.assistantUncertain),false)
    assert.deepEqual(errors,[])
    assert.deepEqual(fixture.unexpected,[])
  } finally {await browser.close()}
})
