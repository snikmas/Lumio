const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const fs = require('node:fs')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const F = require('./navigation-catalogue-fixture.cjs')
const target = F.firstApplication.application.application_id
const chatId = '2a5be909-18bc-4773-8c62-000000000901'
const routeName = 'codex-subscription:gpt-6.1-sol:high'
const sourceRoot = process.env.LUMIO_QA_OVERLAY_SOURCE ?? path.resolve(__dirname, '..')
const patched = process.env.LUMIO_QA_OVERLAY_PATCH
assert.equal(Boolean(process.env.LUMIO_QA_OVERLAY_SOURCE), Boolean(patched), 'Overlay source and frozen patch paths must be supplied together')
const files = ['lib/use-workspace.ts','lib/chat-creation.ts','components/agent-chat-panel.tsx','components/assistant-turn-progress.tsx','components/connected-workspace.tsx','components/discovery-workspace.tsx','components/pen-saved.tsx']
const overrides = patched ? Object.fromEntries(files.map(file => [path.join(sourceRoot,file),fs.readFileSync(path.join(patched,'frontend',file),'utf8')])) : {}
const prepareName = /^Start prepar(?:ing|ation)$/
const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const {useWorkspace} = require('../lib/use-workspace.ts')
  const Agent = require('../components/agent-chat-panel.tsx').default
  const {Saved} = require('../components/discovery-workspace.tsx')
  const {Applications} = require('../components/connected-workspace.tsx')
  const {useHomeJourney} = require('../lib/home-journey.ts')
  function App() {
    const w = useWorkspace()
    const [opened, open] = React.useState(false)
    const [viewing, setViewing] = React.useState(() => Boolean(sessionStorage.getItem('jingdong-application-id')))
    const journey = useHomeJourney(w.applications.map(app => app.application_id + ':' + app.version).join('|'))
    const openApplication = id => {if(id){w.selectApplication(id);setViewing(true)}}
    window.workspace = w
    return React.createElement(React.Fragment, null,
      React.createElement('button', {onClick: () => w.newChat('${target}')}, 'Open targeted conversation'),
      React.createElement('button', {onClick: () => open(true)}, 'Open Wren'),
      React.createElement('textarea', {id: 'draft', value: w.assistantDraft, onChange: event => w.setAssistantDraft(event.target.value)}),
      React.createElement('output', {id:'selected'}, w.chatId || 'none'),
      viewing
        ? React.createElement(Applications, {workspace:w,openAssistant:()=>open(true),openPlan:openApplication,openDocuments:()=>{},onExplore:()=>setViewing(false),journey})
        : React.createElement(Saved, {workspace:w,onPrepare:openApplication,onPlan:()=>setViewing(true),onExplore:()=>{},onOpenAssistant:()=>open(true)}),
      React.createElement(Agent, {workspace:w,avatar:'wren',journeyApplications:[],open:opened,onOpenChange:open,
        onOpenApplication:openApplication,onOpenResearch:()=>false,layout:{width:400,compact:false,resizable:false,maxWidth:600,setWidth:()=>{}}}))
  }
  createRoot(document.getElementById('root')).render(React.createElement(App))
`, path.join(sourceRoot, 'tests/chat-creation-entry.cjs'), {sourceRoot,overrides})

async function scenario(run, {lost = null, held = false, width = 1440, untargeted = false, existing = false} = {}) {
  const browser = await chromium.launch({headless:true})
  const fixture = F.workspaceFixture({bookmarks:[F.degree],applications:untargeted?[]:[F.firstApplication,F.secondApplication]})
  const records = new Map()
  const writes = [], receipts = new Map(), errors = []
  let created = false, selected = false, dropped = false, receiptAvailable = false, approved = false
  let job = null
  let release, started
  const gate = new Promise(resolve => {release = resolve})
  const requestStarted = new Promise(resolve => {started = resolve})
  const savedId = '2a5be909-18bc-4773-8c62-000000000903'
  const otherChatId = '2a5be909-18bc-4773-8c62-000000000904'
  const workflow = () => job ? {workflow_id:job.workflow_id,workflow_revision:job.current_workflow_revision,
    label:'Synthetic exact programme',phase:job.workflow_phase,result_application_id:job.result_application_id??null,
    pending_clarification:null,progress:{allowed_actions:job.allowed_actions,current_stage:'present_preview',execution_state:'idle',error_code:null}} : null
  const chat = () => ({session_id:chatId,title:'Recovered exact application',route:routeName,reservation:!untargeted,status:'idle',
    error_code:null,pending:[],selected_application_id:job?.result_application_id??(selected?target:null),
    context_revision:job?'research-context':approved?'approved-context':selected?'bound-context':'empty-context',
    cloud_consent:approved,consent_revision:approved?1:0,workflow_summary:workflow(),workflow_selection_required:false,
    workflows:job?[workflow()]:[],preparation:null,messages:[],actions:[]})
  const oldChat = id => ({...chat(),session_id:id,title:id===F.chatId?'Original conversation':'Other conversation',
    reservation:false,selected_application_id:target,context_revision:'original-context',cloud_consent:true,consent_revision:1})
  try {
    const page = await browser.newPage({viewport:{width,height:900},serviceWorkers:'block'})
    page.setDefaultTimeout(5000)
    page.on('pageerror', error => errors.push(error.message))
    if(existing)await page.addInitScript(id=>{if(!sessionStorage.getItem('jingdong-chat-id'))sessionStorage.setItem('jingdong-chat-id',id)},F.chatId)
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url()), p = url.pathname
      const ok = data => route.fulfill({json:{ok:true,data}})
      const notFound = () => route.fulfill({status:404,json:{ok:false,error:{code:'action_not_found',message:'Synthetic absent receipt'}}})
      if (p === '/') return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><body><div id="root"></div></body></html>'})
      assert.equal(url.origin, 'https://checkpoint.example.invalid', 'No network is permitted')
      if (p === '/api/bootstrap') return ok({csrf:'synthetic',route:routeName,mode:'live'})
      if (p === '/api/chats' && request.method() === 'GET') return ok(existing?[oldChat(F.chatId),oldChat(otherChatId)]:[])
      if (existing && [F.chatId,otherChatId].some(id=>p===`/api/chats/${id}`)) return ok(oldChat(p.split('/').at(-1)))
      if (existing && [F.chatId,otherChatId].some(id=>p===`/api/chats/${id}/research-jobs`)) return ok({jobs:[],limit:50,has_more:false})
      if (untargeted && request.method()==='GET') {
        if(p==='/api/applications')return ok([...records.values()].map(record=>record.application))
        if(p==='/api/home/journey')return ok([...records.values()].map(F.journeyRecord))
        if(p===`/api/applications/${savedId}`)return ok(records.get(savedId))
      }
      if (p.startsWith('/api/chats/actions/') || p.startsWith(`/api/chats/${chatId}/actions/`)) {
        if (!receiptAvailable && dropped) return route.abort('connectionreset')
        return receipts.has(p) ? ok(receipts.get(p)) : notFound()
      }
      if (p === `/api/chats/${chatId}`) return ok(chat())
      if (p === `/api/chats/${chatId}/research-jobs` && request.method()==='GET') return ok({jobs:job?[job]:[],limit:50,has_more:false})
      if (job && p===`/api/chats/${chatId}/research-jobs/${job.job_id}` && request.method()==='GET') return ok(job)
      if (p === `/api/chats/${chatId}/consent` && request.method()==='PUT') {
        const payload=request.postDataJSON()
        writes.push({path:p,payload})
        assert.equal(payload.granted,true)
        assert.equal(payload.expected_route,routeName)
        assert.equal(payload.expected_consent_revision,0)
        assert.equal(payload.expected_context,chat().context_revision)
        approved=true
        const data={granted:true,route:routeName,context_revision:chat().context_revision,consent_revision:1}
        receipts.set(`/api/chats/${chatId}/actions/${payload.action_id}`,{id:payload.action_id,state:'complete',result:{ok:true,data}})
        return ok(data)
      }
      if (p === `/api/chats/${chatId}/research-jobs` && request.method()==='POST') {
        const payload=request.postDataJSON()
        writes.push({path:p,payload})
        assert.equal(approved,true,'Research requires explicit consent')
        assert.equal(job,null,'Do not enqueue another research request implicitly')
        assert.equal(payload.expected_context,chat().context_revision)
        assert.equal(payload.opportunity_id,F.degree.opportunity_id)
        const draft={...structuredClone(F.firstApplication.application.draft),target:{...F.degree.target,intake:payload.request.intake,candidate_url:payload.request.source_url}}
        job={...structuredClone(F.previewJob),chat_id:chatId,workflow_revision:1,current_workflow_revision:1,
          request:payload.request,session_route:routeName,preview:{draft},workflow_phase:'preview_ready'}
        return ok(job)
      }
      if (job && p===`/api/chats/${chatId}/research-jobs/${job.job_id}/save` && request.method()==='POST') {
        const payload=request.postDataJSON()
        writes.push({path:p,payload})
        assert.equal(approved,true)
        assert.equal(payload.expected_context,chat().context_revision)
        assert.equal(payload.expected_attempt,job.attempts)
        assert.equal(payload.workflow_revision,job.workflow_revision)
        assert.equal(payload.result_ref,job.result_ref)
        assert.equal(records.size,0,'The save must commit once')
        records.set(savedId,{...structuredClone(F.firstApplication),application:{application_id:savedId,version:1,draft:job.preview.draft}})
        job={...job,current_workflow_revision:2,workflow_phase:'completed',result_application_id:savedId,allowed_actions:['show']}
        return ok({...job,application_id:savedId})
      }
      if (p === '/api/chats' && request.method() === 'POST') {
        const payload = request.postDataJSON()
        writes.push({path:p,payload})
        assert.equal(created,false,'No second reservation may be committed')
        if(untargeted)assert.equal(payload.reservation,undefined)
        else assert.equal(payload.reservation,true)
        created = true
        receipts.set(`/api/chats/actions/${payload.action_id}`, {id:payload.action_id,state:'complete',result:{ok:true,data:{session_id:chatId,route:routeName}}})
        started()
        if (held) await gate
        if (lost === 'reservation' && !dropped) {dropped=true; return route.abort('connectionreset')}
        return ok({session_id:chatId,route:routeName})
      }
      if (p === `/api/chats/${chatId}/actions` && request.method() === 'POST') {
        const payload = request.postDataJSON()
        writes.push({path:p,payload})
        assert.equal(payload.operation,'select','Creation/consent must never dispatch an unrelated message')
        assert.equal(payload.application_id,target)
        assert.equal(payload.expected_context,'empty-context')
        assert.equal(selected,false,'No second target selection may be committed')
        selected=true
        receipts.set(`${p}/${payload.action_id}`, {id:payload.action_id,state:'complete',result:{ok:true,data:{session_id:chatId}}})
        if (lost === 'selection' && !dropped) {dropped=true;return route.abort('connectionreset')}
        return ok({session_id:chatId})
      }
      if (p.startsWith('/api/')) return fixture.handle(route)
      return route.fulfill({status:204,body:''})
    })
    const mount = async () => {
      await page.goto('https://checkpoint.example.invalid/')
      await page.addScriptTag({content:bundle.script})
      await page.waitForFunction(() => window.workspace?.recordsLoaded)
    }
    await mount()
    await run({page,writes,chat,records,savedId,otherChatId,requestStarted,release,mount,recover:()=>{receiptAvailable=true}})
    assert.deepEqual(errors,[])
    assert.deepEqual(fixture.unexpected,[])
  } finally {release();await browser.close()}
}

for (const lost of ['reservation','selection']) test(`lost ${lost} response, reload and explicit recovery retain one exact unconsented chat and draft`,{timeout:30000},async()=>{
  await scenario(async ({page,writes,mount,recover}) => {
    await page.locator('#draft').fill('Synthetic retained application question')
    await page.getByRole('button',{name:'Open targeted conversation',exact:true}).dblclick()
    await page.waitForFunction(() => window.workspace.uncertain && !window.workspace.busy)
    const marker = await page.evaluate(() => JSON.parse(sessionStorage.getItem('lumio-chat-creation')))
    assert.equal(marker.applicationId,target)
    await mount()
    await page.waitForFunction(() => window.workspace.chatCreationPending)
    assert.equal(await page.locator('#draft').inputValue(),'Synthetic retained application question')
    recover()
    await page.getByRole('button',{name:'Open Wren',exact:true}).click()
    await page.getByRole('button',{name:'Recover conversation',exact:true}).click()
    await page.waitForFunction(id => window.workspace.chatId === id && !window.workspace.chatCreationPending,chatId)
    assert.equal(await page.locator('#draft').inputValue(),'Synthetic retained application question')
    assert.equal(await page.evaluate(() => window.workspace.chat.cloud_consent),false)
    assert.equal(await page.evaluate(() => window.workspace.chat.selected_application_id),target)
    assert.equal(await page.evaluate(() => sessionStorage.getItem('lumio-chat-creation')),null)
    assert.equal(writes.length,2)
  },{lost})
})

for (const abandonment of ['navigation','stop']) test(`${abandonment} during reservation does not adopt or bind a late response`,{timeout:30000},async()=>{
  await scenario(async ({page,writes,requestStarted,release}) => {
    await page.getByRole('button',{name:'Open targeted conversation',exact:true}).click()
    await requestStarted
    if (abandonment === 'navigation') await page.evaluate(() => window.workspace.selectApplication('2a5be909-18bc-4773-8c62-000000000202'))
    else await page.evaluate(() => window.workspace.stop())
    release()
    await page.waitForFunction(() => !window.workspace.busy)
    assert.equal(await page.locator('#selected').textContent(),'none')
    assert.equal(writes.length,1)
    assert.equal(await page.evaluate(() => window.workspace.chatCreationPending),true)
  },{held:true})
})

for(const unrelatedApproval of [false,true])test(`actual preparation creation → consent-only approval → research → explicit save/reopen${unrelatedApproval?' replaces an unrelated message approval':''}`,{timeout:30000},async()=>{
  await scenario(async ({page,writes,mount,records,savedId}) => {
    await page.getByRole('button',{name:prepareName,exact:true}).click()
    const source=page.getByLabel('Official programme link',{exact:true})
    assert.equal(await source.inputValue(),F.degree.target.candidate_url)
    await page.getByLabel('Intake',{exact:true}).fill('September 2028')
    await page.getByRole('button',{name:'Create a preparation conversation',exact:true}).click()
    await page.waitForFunction(() => window.workspace.chat !== null && !window.workspace.busy)
    assert.equal(await page.evaluate(()=>window.workspace.chat.selected_application_id),null)
    const research=page.getByRole('button',{name:'Research programme requirements',exact:true})
    assert.equal(await research.isDisabled(),true)
    if(unrelatedApproval){
      await page.getByRole('button',{name:'Open Wren',exact:true}).click()
      await page.locator('#assistant-input').fill('Unrelated question that must not be sent')
      await page.getByRole('button',{name:'Send message',exact:true}).click()
      await page.getByRole('button',{name:'Allow and send',exact:true}).waitFor()
    }
    await page.getByRole('button',{name:'Open Wren for consent',exact:true}).click()
    const notice=page.locator('#assistant-consent-title')
    await notice.waitFor()
    const approve=page.getByRole('button',{name:'Allow cloud processing',exact:true})
    await approve.waitFor()
    assert.equal(await page.getByRole('button',{name:'Allow and send',exact:true}).count(),0)
    assert.equal(await research.isDisabled(),true)
    assert.deepEqual(writes.map(write=>write.payload.operation??'create'),['create'])
    await page.getByRole('button',{name:'Don’t send yet',exact:true}).click()
    assert.equal(await research.isDisabled(),true)
    await page.getByRole('button',{name:'Open Wren for consent',exact:true}).click()
    await approve.click()
    await page.waitForFunction(()=>window.workspace.chat?.cloud_consent&&!window.workspace.busy)
    assert.equal(await notice.count(),0)
    if(unrelatedApproval)assert.equal(await page.locator('#assistant-input').inputValue(),'Unrelated question that must not be sent')
    assert.deepEqual(writes.map(write=>write.path),['/api/chats',`/api/chats/${chatId}/consent`])
    assert.equal(records.size,0)
    await research.click()
    const save=page.getByRole('button',{name:'Confirm and save application',exact:true})
    await save.waitFor()
    assert.equal(records.size,0,'Preview is not a saved application')
    assert.equal(await source.inputValue(),F.degree.target.candidate_url)
    assert.equal(await page.getByLabel('Intake',{exact:true}).inputValue(),'September 2028')
    await save.dblclick()
    await page.locator('.research-jobs').getByRole('button',{name:'View saved applications',exact:true}).click()
    await page.getByRole('heading',{name:/Tideline Institute.*MSc Tidal Engineering/}).waitFor()
    assert.equal(records.size,1)
    const application=records.get(savedId).application
    assert.equal(application.draft.target.intake,'September 2028')
    assert.equal(application.draft.target.candidate_url,F.degree.target.candidate_url)
    await mount()
    await page.getByRole('heading',{name:/Tideline Institute.*MSc Tidal Engineering/}).waitFor()
    assert.equal(await page.evaluate(()=>window.workspace.detail.application.application_id),savedId)
    assert.equal(await page.evaluate(()=>window.workspace.applications.length),1)
    assert.equal(writes.filter(write=>write.path.endsWith('/save')).length,1)
    assert.equal(writes.some(write=>['message','continue'].includes(write.payload.operation)),false)
  },{width:390,untargeted:true})
})

test('normal targeted creation binds once and keeps model consent separate',{timeout:30000},async()=>{
  await scenario(async ({page,writes})=>{
    await page.getByRole('button',{name:'Open targeted conversation',exact:true}).click()
    await page.waitForFunction(() => window.workspace.chat !== null && !window.workspace.busy)
    assert.equal(await page.evaluate(() => window.workspace.chat.selected_application_id),target)
    assert.equal(await page.evaluate(() => window.workspace.chat.cloud_consent),false)
    assert.equal(writes.length,2)
  })
})

test('saved preparation reload retains the applicant-selected intake, not a catalogue default',{timeout:30000},async()=>{
  await scenario(async ({page,mount})=>{
    await page.getByRole('button',{name:prepareName,exact:true}).click()
    await page.getByLabel('Intake',{exact:true}).fill('September 2028')
    await mount()
    await page.getByLabel('Intake',{exact:true}).waitFor()
    assert.equal(await page.getByLabel('Intake',{exact:true}).inputValue(),'September 2028')
    assert.equal(await page.getByLabel('Official programme link',{exact:true}).inputValue(),F.degree.target.candidate_url)
  })
})

for(const existing of [false,true])test(`Stop → edit real composer → reload → recover preserves latest ${existing?'original-chat':'unbound'} draft and identities`,{timeout:30000},async()=>{
  await scenario(async ({page,requestStarted,release,mount,writes})=>{
    if(existing)await page.waitForFunction(()=>window.workspace.chat !== null)
    await page.getByRole('button',{name:'Open Wren',exact:true}).click()
    await page.locator('#assistant-input').fill('Original draft before creation')
    await page.getByRole('button',{name:'Open targeted conversation',exact:true}).click()
    await requestStarted
    await page.evaluate(()=>window.workspace.stop())
    release()
    await page.waitForFunction(()=>!window.workspace.busy)
    const marker=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('lumio-chat-creation')))
    await page.locator('#assistant-input').fill('Updated draft after Stop')
    await mount()
    await page.getByRole('button',{name:'Open Wren',exact:true}).click()
    await page.locator('#assistant-input').waitFor()
    assert.equal(await page.locator('#assistant-input').inputValue(),'Updated draft after Stop')
    assert.equal(await page.evaluate(()=>window.workspace.recoverChatCreation()),true)
    await page.waitForFunction(()=>!window.workspace.busy)
    assert.equal(await page.evaluate(()=>window.workspace.chat.cloud_consent),false)
    assert.equal(await page.evaluate(()=>window.workspace.chat.selected_application_id),target)
    assert.equal(await page.locator('#assistant-input').inputValue(),existing?'':'Updated draft after Stop')
    if(existing){
      await page.evaluate(id=>window.workspace.selectChat(id),F.chatId)
      await page.waitForFunction(id=>window.workspace.chat?.session_id===id,F.chatId)
      assert.equal(await page.locator('#assistant-input').inputValue(),'Updated draft after Stop')
    }
    assert.equal(writes[0].payload.action_id,marker.id)
    assert.equal(writes.length,2)
    assert.equal(await page.evaluate(()=>window.workspace.recoverChatCreation()),false,'Settled recovery must not create another chat')
    assert.equal(writes.length,2)
  },{held:true,existing})
})

test('editing another conversation does not replace the retained originating draft',{timeout:30000},async()=>{
  await scenario(async ({page,requestStarted,release,mount,otherChatId})=>{
    await page.waitForFunction(()=>window.workspace.chat !== null)
    await page.getByRole('button',{name:'Open Wren',exact:true}).click()
    await page.locator('#assistant-input').fill('Origin question')
    await page.getByRole('button',{name:'Open targeted conversation',exact:true}).click()
    await requestStarted
    await page.evaluate(()=>window.workspace.stop())
    release()
    await page.waitForFunction(()=>!window.workspace.busy)
    await page.locator('#assistant-input').fill('Latest origin question')
    await page.evaluate(id=>window.workspace.selectChat(id),otherChatId)
    await page.waitForFunction(id=>window.workspace.chat?.session_id===id,otherChatId)
    await page.locator('#assistant-input').fill('Different conversation question')
    await mount()
    await page.getByRole('button',{name:'Open Wren',exact:true}).click()
    assert.equal(await page.evaluate(()=>window.workspace.recoverChatCreation()),false,'Another selected chat is not the originating context')
    await page.evaluate(id=>window.workspace.selectChat(id),F.chatId)
    await page.waitForFunction(id=>window.workspace.chat?.session_id===id,F.chatId)
    assert.equal(await page.locator('#assistant-input').inputValue(),'Latest origin question')
    assert.equal(await page.evaluate(()=>window.workspace.recoverChatCreation()),true)
  },{held:true,existing:true})
})

test('recovery of an abandoned pending closure reports no adoption until the exact reservation is recovered',{timeout:30000},async()=>{
  await scenario(async ({page,recover,writes})=>{
    await page.getByRole('button',{name:'Open targeted conversation',exact:true}).click()
    await page.waitForFunction(()=>window.workspace.uncertain&&!window.workspace.busy)
    await page.evaluate(id=>window.workspace.selectApplication(id),F.secondApplication.application.application_id)
    recover()
    assert.equal(await page.evaluate(()=>window.workspace.recoverChatCreation()),false)
    assert.equal(await page.evaluate(()=>window.workspace.chatId),null)
    assert.equal(await page.evaluate(()=>window.workspace.recoverChatCreation()),true)
    assert.equal(await page.evaluate(()=>window.workspace.chat.selected_application_id),target)
    assert.equal(writes.length,2)
  },{lost:'reservation'})
})
