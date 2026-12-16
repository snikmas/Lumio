const assert=require('node:assert/strict')
const {test}=require('node:test')
const path=require('node:path')
const {chromium}=require('playwright')
const {browserBundle}=require('./component-loader.cjs')
const F=require('./navigation-catalogue-fixture.cjs')
const bundle=browserBundle(`
  const React=require('react'),{createRoot}=require('react-dom/client'),{flushSync}=require('react-dom')
  const history=require('../lib/assistant-history.ts')
  const original=history.messageTime
  window.timeCalls=0
  history.messageTime=(...args)=>{if(args[0]==='2026-12-16T02:03:00Z')window.timeCalls++;return original(...args)}
  const {useWorkspace}=require('../lib/use-workspace.ts')
  const Agent=require('../components/agent-chat-panel.tsx').default
  function App(){
    const w=useWorkspace(),[language,setLanguage]=React.useState('en')
    window.workspace=w
    window.switchLanguage=()=>{document.documentElement.lang='zh-CN';setLanguage('zh-CN')}
    return React.createElement('div',{'data-language':language},React.createElement(Agent,{
      workspace:w,avatar:'wren',journeyApplications:[],open:true,onOpenChange:()=>{},onOpenApplication:()=>{},onOpenResearch:()=>false,
      layout:{width:400,compact:false,resizable:false,maxWidth:600,setWidth:()=>{}}}))
  }
  window.inputSample=value=>{
    const field=document.getElementById('assistant-input'),start=performance.now()
    flushSync(()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,value)
      field.dispatchEvent(new Event('input',{bubbles:true}))
    })
    return performance.now()-start
  }
  createRoot(document.getElementById('root')).render(React.createElement(App))
`,path.join(__dirname,'assistant-transcript-performance-entry.cjs'))
const rows=[]
for(const count of [0,100,200])test(`${count} timestamped messages create no formatters and rebuild no transcript messages on six draft changes`,async()=>{
  const browser=await chromium.launch({headless:true})
  const fixture=F.workspaceFixture(),errors=[]
  const chat={session_id:F.chatId,title:'Synthetic transcript',route:'fixture',reservation:false,status:'idle',error_code:null,pending:[],selected_application_id:null,workflow_selection_required:false,context_revision:'synthetic-context',cloud_consent:false,consent_revision:0,workflow_summary:null,workflows:[],preparation:null,actions:[],messages:Array.from({length:count},(_,i)=>({id:`message-${i}`,role:i%2?'ai':'human',text:`Synthetic retained message ${i}`,created_at:'2026-12-16T02:03:00Z'}))}
  if(count){
    chat.messages[0].file_review={documents:[{document_id:F.chatId,version:1}],route:'synthetic-provider',approved_once:true}
    chat.messages[1].text='Pending work stopped.'
    chat.messages[2].file_review=chat.messages[0].file_review
    chat.messages[2].file_review_reply_retained=true
  }
  try{
    const page=await browser.newPage({viewport:{width:640,height:400},serviceWorkers:'block'})
    page.setDefaultTimeout(6000)
    page.on('pageerror',error=>errors.push(error.message))
    await page.addInitScript(id=>{
      sessionStorage.setItem('jingdong-chat-id',id)
      const Original=Intl.DateTimeFormat
      window.formatters=0
      Intl.DateTimeFormat=new Proxy(Original,{construct(target,args){window.formatters++;return Reflect.construct(target,args)}})
    },F.chatId)
    await page.route('**/*',route=>{
      const url=new URL(route.request().url()),p=url.pathname
      assert.equal(url.origin,'https://transcript.example.invalid')
      const ok=data=>route.fulfill({json:{ok:true,data}})
      if(p==='/')return route.fulfill({contentType:'text/html',body:'<html lang="en"><div id="root"></div></html>'})
      if(p==='/api/chats')return ok([chat])
      if(p===`/api/chats/${F.chatId}`)return ok(chat)
      if(p===`/api/chats/${F.chatId}/research-jobs`)return ok({jobs:[],limit:50,has_more:false})
      if(p.startsWith('/api/'))return fixture.handle(route)
      return route.fulfill({status:204,body:''})
    })
    await page.goto('https://transcript.example.invalid/')
    await page.addStyleTag({content:bundle.css+'\n.assistant-panel{position:fixed;inset:0 0 0 auto;display:flex;flex-direction:column;width:400px}.assistant-messages{min-height:0;overflow:auto;flex:1}.assistant-message{min-height:30px}'})
    await page.addScriptTag({content:bundle.script})
    await page.waitForFunction(()=>window.workspace?.chat&&!window.workspace.busy&&window.workspace.recordsLoaded)
    await page.locator('#assistant-input').focus()
    const before=await page.evaluate(()=>{
      window.retainedTranscript=document.querySelector('.assistant-messages')
      return {calls:window.timeCalls,formatters:window.formatters}
    })
    const samples=[]
    for(let event=0;event<6;event++)samples.push(await page.evaluate(event=>window.inputSample('Draft '+event),event))
    const after=await page.evaluate(()=>({calls:window.timeCalls,formatters:window.formatters,draft:window.workspace.assistantDraft,focused:document.activeElement?.id,same:window.retainedTranscript===document.querySelector('.assistant-messages')}))
    assert.equal(after.formatters-before.formatters,0)
    assert.equal(after.calls-before.calls,0)
    assert.equal(after.draft,'Draft 5')
    assert.equal(after.focused,'assistant-input')
    assert.equal(after.same,true)
    const transcript=page.getByRole('region',{name:'Chat messages',exact:true})
    assert.equal(await transcript.getAttribute('tabindex'),'0')
    assert.equal(await transcript.getAttribute('aria-live'),'polite')
    if(count){
      await page.getByText(/Review delivery is unconfirmed/).waitFor()
      assert.equal(await page.getByText('Review reply retained in this chat.',{exact:true}).count(),1)
      await transcript.focus()
      assert.equal(await transcript.evaluate(el=>el===document.activeElement),true)
      assert(await transcript.evaluate(el=>el.scrollHeight>el.clientHeight))
      await page.evaluate(()=>window.switchLanguage())
      await page.getByRole('region',{name:'聊天记录',exact:true}).waitFor()
      const expected=await page.evaluate(()=>new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date('2026-12-16T02:03:00Z')))
      assert.equal(await page.locator('time').first().textContent(),expected)
    }
    rows.push({messages:count,formattersPerEvent:0,transcriptMessageRendersPerEvent:0,dispatchMilliseconds:samples.map(value=>Number(value.toFixed(2)))})
    assert.deepEqual(errors,[])
    assert.deepEqual(fixture.unexpected,[])
  }finally{await browser.close()}
})
test.after(()=>console.info('Synthetic Chromium input samples:',JSON.stringify(rows)))

test('a lost default model save cannot replace or clear a pending conversation',async()=>{
  const browser=await chromium.launch({headless:true})
  const fixture=F.workspaceFixture(),writes=[]
  try{
    const page=await browser.newPage({serviceWorkers:'block'})
    page.setDefaultTimeout(6000)
    const marker=JSON.stringify({id:F.chatId,origin:null,applicationId:null,draft:'First message',title:'New chat'})
    await page.addInitScript(value=>sessionStorage.setItem('lumio-chat-creation',value),marker)
    await page.route('**/*',route=>{
      const request=route.request(),url=new URL(request.url()),p=url.pathname
      assert.equal(url.origin,'https://transcript.example.invalid')
      if(p==='/')return route.fulfill({contentType:'text/html',body:'<html lang="en"><div id="root"></div></html>'})
      if(request.method()!=='GET'){
        writes.push(p)
        return route.abort('connectionreset')
      }
      if(p.startsWith('/api/'))return fixture.handle(route)
      return route.fulfill({status:204,body:''})
    })
    await page.goto('https://transcript.example.invalid/')
    await page.addScriptTag({content:bundle.script})
    await page.waitForFunction(()=>window.workspace?.chatCreationPending&&window.workspace.recordsLoaded&&!window.workspace.busy)
    await page.evaluate(()=>window.workspace.saveAiSettings('fixture',1))
    await page.waitForFunction(()=>window.workspace.uncertain)
    const blocked=await page.evaluate(async()=>{
      const w=window.workspace
      const result=await w.recoverChatCreation()
      w.acknowledgeChatCreation()
      return [w.chatCreationBlocked,result,w.recoveryOperation.owner]
    })
    assert.deepEqual(blocked,[true,false,'workspace'])
    assert.deepEqual(writes,['/api/settings/ai'])
    await page.evaluate(()=>{
      const w=window.workspace
      w.acknowledgeOperation(w.recoveryOperation.id,'workspace')
    })
    await page.waitForFunction(()=>!window.workspace.uncertain)
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('lumio-chat-creation')),marker)
    assert.equal(await page.evaluate(()=>window.workspace.chatCreationPending),true)
    assert.deepEqual(fixture.unexpected,[])
  }finally{await browser.close()}
})
