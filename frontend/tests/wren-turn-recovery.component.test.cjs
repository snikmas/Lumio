const assert = require('node:assert/strict')
const path = require('node:path')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const F = require('./navigation-catalogue-fixture.cjs')
const english = require('../lib/messages.en.json')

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
      onOpenApplication:()=>{}, onOpenResearch:()=>false, onOpenSettings:()=>true,
      onOpenCatalogue:()=>{window.browsed=true; return true},
      layout:{width:330,compact:false,resizable:false,maxWidth:600,setWidth:()=>{}},
    })
  }
  createRoot(document.getElementById('root')).render(React.createElement(App))
`, path.join(__dirname, 'wren-turn-recovery-entry.cjs'))

const question = 'Synthetic programme question'
const actionId = '2a5be909-18bc-4773-8c62-000000000987'
const chatPath = `/api/chats/${F.chatId}`
const session = {session_id:F.chatId, title:'Synthetic chat', route:'fixture', reservation:false,
  selected_application_id:null, workflow_selection_required:false, context_revision:'context', cloud_consent:false,
  consent_revision:0, workflow_summary:null, workflows:[], preparation:null}
const idle = {status:'idle', error_code:null, pending:[], messages:[], actions:[]}
const pending = {status:'pending', error_code:null, pending:['model'], messages:[{role:'human',id:'turn',text:question}],
  actions:[{id:actionId,operation:'message',state:'pending',result:null}],
  turn_progress:{current_human_message_id:'turn', pending_stage:'model', successful_tool_results:1, failed_tool_results:0,
    unknown_tool_results:0, last_tool:null, final_answer_retained:false}}

async function scenario(language, run) {
  const browser = await chromium.launch({headless:true})
  const fixture = F.workspaceFixture()
  const writes = [], receipts = [], errors = []
  const chat = {...session,...idle}
  const gate = Promise.withResolvers()
  try {
    const page = await browser.newPage({viewport:{width:330,height:780},serviceWorkers:'block'})
    page.setDefaultTimeout(5000)
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(id => sessionStorage.setItem('jingdong-chat-id', id), F.chatId)
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url()), p = url.pathname
      assert.equal(url.origin,'https://wren.example.invalid')
      const ok = data => route.fulfill({json:{ok:true,data}})
      if (p === '/') return route.fulfill({contentType:'text/html',body:`<!doctype html><html lang="${language}"><div id="root"></div></html>`})
      if (request.method() !== 'GET') {
        assert.equal(p,`${chatPath}/actions`)
        const body = request.postDataJSON()
        writes.push(body)
        if (body.operation === 'message' && await gate.promise === 'lost') return route.abort('connectionreset')
        Object.assign(chat,idle)
        return ok({session_id:F.chatId})
      }
      if (p === '/api/chats') return ok([chat])
      if (p === chatPath) return ok(chat)
      if (p === `${chatPath}/research-jobs`) return ok({jobs:[],limit:50,has_more:false})
      if (p.startsWith(`${chatPath}/actions/`)) {
        receipts.push(p)
        return ok(chat.actions[0])
      }
      if (p.startsWith('/api/')) return fixture.handle(route)
      return route.fulfill({status:204,body:''})
    })
    const mount = async () => {
      await page.goto('https://wren.example.invalid/')
      await page.addStyleTag({content:bundle.css+'\n*{box-sizing:border-box}body{margin:0}.assistant-panel{width:330px;display:flex;flex-direction:column}.assistant-messages{display:flex;flex-direction:column}'})
      await page.addScriptTag({content:bundle.script})
      await page.waitForFunction(() => window.w?.chat && window.w.recordsLoaded)
    }
    await mount()
    const transcript = page.locator('.assistant-messages')
    const en = language === 'en'
    const button = key => transcript.getByRole('button',{name:en ? english[key] : key, exact:true})
    const recovery = transcript.getByRole('group',{name:en?'Reply recovery':'回复恢复'})
    const more = transcript.getByText(en?'More options':'更多选项',{exact:true})
    await run({page,chat,writes,receipts,gate,mount,transcript,en,button,recovery,more})
    assert.deepEqual(errors,[])
    assert.deepEqual(fixture.unexpected,[])
  } finally {gate.resolve(); await browser.close()}
}

for (const language of ['en','zh-CN']) {
  test(`a live send stays a single status as polling exposes a pending checkpoint (${language})`, () => scenario(language,
    async ({page,chat,writes,gate,transcript,en,recovery}) => {
      await page.locator('#assistant-input').fill(question)
      const dispatch = page.waitForRequest(`**${chatPath}/actions`)
      await page.locator('#assistant-input').press('Enter')
      const request = await dispatch
      await transcript.getByRole('status').waitFor()
      assert.equal(await recovery.count(),0)
      Object.assign(chat,pending,{actions:[{...pending.actions[0],id:request.postDataJSON().action_id}]})
      await page.evaluate(() => window.w.refresh())
      const status = transcript.getByRole('status')
      await status.getByRole('region',{name:en?'Retained turn progress':'本轮已保留进度'}).waitFor()
      assert.equal(await status.count(),1)
      assert.equal(await recovery.count(),0)
      assert.equal(await transcript.getByRole('alert').count(),0)
      assert.equal(await page.locator('.assistant-stop').isEnabled(),true)
      assert.doesNotMatch(await transcript.innerText(),/unfinished|未完成|正在核对请求|being checked/)
      gate.resolve()
      await page.waitForFunction(() => !window.w.busy && !window.w.pendingTurn)
      assert.equal(await status.count(),0)
      assert.equal(await recovery.count(),0)
      assert.deepEqual(writes.map(w => w.operation),['message'])
    }))

  test(`reloaded receipt checks are read-only; only a settled checkpoint can resume (${language})`, () => scenario(language,
    async ({page,chat,receipts,writes,mount,button,recovery,more,en}) => {
      Object.assign(chat,pending)
      await page.evaluate(marker => sessionStorage.setItem('lumio-assistant-receipt',JSON.stringify(marker)),
        {stage:'dispatch',id:actionId,chatId:F.chatId})
      await mount()
      await page.waitForFunction(() => window.w.assistantReadbackRequired && window.w.assistantStatus)
      assert.equal(await recovery.count(),1)
      const progress = recovery.getByRole('region',{name:en?'Retained turn progress':'本轮已保留进度'})
      const records = progress.locator('summary')
      assert.equal(await records.innerText(),en?'1 retained result':'已保留 1 条结果')
      assert.equal(await progress.locator('details').evaluate(node=>node.open),false)
      await records.press('Enter')
      await progress.getByText(en?'1 successful result':'成功 1',{exact:true}).waitFor()
      await records.press('Enter')
      assert.equal(await button('明确继续').count(),0)
      assert.equal(await button('检查保留记录').isEnabled(),true)
      await more.press('Enter')
      assert.equal(await button('已检查记录，结束重试').isEnabled(),true)
      assert.equal(await button('重试同一请求').count(),0)
      await recovery.getByRole('button',{name:en?'Browse catalogue directly':'直接浏览目录'}).click()
      assert.equal(await page.evaluate(() => window.browsed),true)
      assert.equal(await recovery.evaluate(el => el.scrollWidth > el.clientWidth),false)
      await page.locator('#assistant-input').fill('Synthetic unsent draft')
      Object.assign(chat,{status:'error',error_code:'provider_timeout',actions:[{...pending.actions[0],state:'done',
        result:{ok:false,error:{code:'provider_timeout',message:'Synthetic timeout'}}}]})
      await button('检查保留记录').click()
      await button('明确继续').waitFor()
      assert.equal(await recovery.getByRole('alert').count(),1)
      assert.equal(await page.locator('#assistant-input').inputValue(),'Synthetic unsent draft')
      assert.deepEqual(receipts,[`${chatPath}/actions/${actionId}`,`${chatPath}/actions/${actionId}`])
      assert.deepEqual(writes,[])
      await button('明确继续').click()
      await page.waitForFunction(() => !window.w.busy && !window.w.pendingTurn)
      assert.deepEqual(writes.map(w => w.operation),['continue'])
      assert.equal(await recovery.count(),0)
    }))
}

test('a running chat and an unconfirmed receipt without a local request are distinct', () => scenario('en',
  async ({page,chat,writes,button,recovery,transcript}) => {
    Object.assign(chat,pending,{status:'running'})
    await page.evaluate(() => window.w.refresh())
    await transcript.getByRole('status').waitFor()
    assert.equal(await recovery.count(),0)
    Object.assign(chat,{status:'idle',pending:[]})
    await page.evaluate(() => window.w.refresh())
    await recovery.waitFor()
    assert.equal(await button('检查保留记录').isEnabled(),true)
    assert.equal(await button('明确继续').count(),0)
    assert.equal(await button('重试同一请求').count(),0)
    assert.deepEqual(writes,[])
  }))

test('lost dispatch keeps exact retry available without a second message', () => scenario('en',
  async ({page,chat,gate,button,writes,receipts}) => {
    gate.resolve('lost')
    await page.locator('#assistant-input').fill(question)
    await page.locator('#assistant-input').press('Enter')
    await button('重试同一请求').waitFor()
    assert.equal(await button('明确继续').count(),0)
    const id = writes[0].action_id
    chat.actions = [{id,operation:'message',state:'done',result:{ok:true,data:{session_id:F.chatId}}}]
    await button('重试同一请求').click()
    await page.waitForFunction(() => !window.w.uncertain && !window.w.busy)
    assert.deepEqual(receipts,[`${chatPath}/actions/${id}`])
    assert.equal(writes.length,1)
    assert.equal(await page.locator('#assistant-input').inputValue(),'')
  }))
