const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const F = require('./navigation-catalogue-fixture.cjs')
const {previewIdentity,assertSamePreview} = require('./preview-identity.cjs')

const origin = process.env.JINGDONG_QA_URL
const A = F.firstApplication.application.application_id
const B = F.secondApplication.application.application_id
const oldA = F.chatId
const oldB = '2a5be909-18bc-4773-8c62-000000000391'
const fresh = '2a5be909-18bc-4773-8c62-000000000392'
const cloud = 'synthetic-cloud-only'
const cv = {entry_type:'original',document_id:'2a5be909-18bc-4773-8c62-000000000397',
  filename:'Synthetic CV.pdf',display_name:null,kind:'other',version:3,metadata_version:1,size:256}
const revision = id => id === fresh ? 'new-context' : 'old-context'
const waitOptions = {skip: !origin, timeout: 60000}

async function visit(run, {existing = true, hold = null, failBinding = false, lost = null, failConsent = false} = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const isolated = process.env.JINGDONG_QA_ISOLATED_COMPONENTS === '1' ? require('./isolated-workspace.cjs') : null
  const identity = isolated ? null : await previewIdentity(origin)
  const browser = await chromium.launch({headless:true})
  let release
  const gate = new Promise(resolve => {release=resolve})
  let signal
  const started = new Promise(resolve => {signal=resolve})
  try {
    const context = await browser.newContext({viewport:{width:1440,height:950}, serviceWorkers:'block'})
    await context.addInitScript(({existing,oldA}) => {
      localStorage.setItem('lumio-language','en')
      if(existing)sessionStorage.setItem('jingdong-chat-id',oldA)
    },{existing,oldA})
    const fixture = F.workspaceFixture({applications:[F.firstApplication,F.secondApplication]})
    const chats = new Map([
      [oldA,{id:oldA,title:'Original A conversation',app:A,consent:true}],
      [oldB,{id:oldB,title:'Prior B conversation',app:B,consent:true}],
    ])
    const writes = []
    const receipts = new Map()
    const chat = row => ({session_id:row.id,title:row.title,route:cloud,status:'idle',reservation:!row.app,
      error_code:null,pending:[],selected_application_id:row.app,context_revision:revision(row.id)+(row.consent?'-approved':''),
      cloud_consent:row.consent,consent_revision:row.consent?1:0,workflow_selection_required:false,
      workflow_summary:null,workflows:[],preparation:null,messages:[],actions:[]})
    await context.route('**/*',async route => {
      const request=route.request(), url=new URL(request.url())
      if(url.origin!==origin)return route.abort()
      if(!url.pathname.startsWith('/api/')){
        if(!isolated)return route.continue()
        if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><body><div id="root"></div></body></html>'})
        return route.fulfill({status:204,body:''})
      }
      const path=url.pathname.slice(4), method=request.method()
      const ok=data=>route.fulfill({json:{ok:true,data}})
      const fail=(code,message)=>route.fulfill({status:409,json:{ok:false,error:{code,message}}})
      if(method==='GET') {
        if(path==='/library')return ok({entries:[cv],total_count:1})
        if(path==='/bootstrap')return ok({csrf:'synthetic-context-only',route:cloud,mode:'live'})
        if(path==='/settings/ai')return ok({version:1,route:cloud,scope:'new_chats_only',choices:[{route:cloud,provider:'synthetic',provider_label:'Synthetic provider',model:'synthetic',model_label:'Synthetic model',reasoning:'high',selectable:true,availability:'available',reason:''}]})
        if(path==='/chats')return ok([...chats.values()].filter(row=>row.app).map(row=>chat(row)))
        if(receipts.has(path))return ok(receipts.get(path))
        const row=chats.get(path.split('/')[2])
        if(row&&path===`/chats/${row.id}`)return ok(chat(row))
        if(row&&path===`/chats/${row.id}/research-jobs`)return ok(F.researchJobList([]))
      }
      if(method==='POST'&&path==='/chats') {
        const body=request.postDataJSON();writes.push({path,body})
        assert.equal(chats.has(fresh),false,'named New chat must not create twice')
        assert.equal(body.reservation,true)
        chats.set(fresh,{id:fresh,title:'New B conversation',app:null,consent:false})
        const data={session_id:fresh,route:cloud}
        receipts.set(`/chats/actions/${body.action_id}`,{id:body.action_id,operation:'create',state:'done',result:{ok:true,data}})
        if(hold==='create'){signal();await gate}
        if(lost==='create')return route.abort('failed')
        return ok(data)
      }
      const row=chats.get(path.split('/')[2])
      if(row&&method!=='GET') {
        const body=request.postDataJSON();writes.push({path,body})
        if(path===`/chats/${row.id}/actions`&&body.operation==='select') {
          assert.equal(row.id,fresh,'never repin an old chat')
          assert.equal(body.application_id,B)
          assert.equal(body.expected_context,'new-context')
          if(hold==='select'){signal();await gate}
          if(failBinding)return fail('context_conflict','Synthetic binding conflict')
          row.app=B
          const data={session_id:fresh}
          receipts.set(`${path}/${body.action_id}`,{id:body.action_id,operation:'select',state:'done',result:{ok:true,data}})
          if(lost==='select')return route.abort('failed')
          return ok(data)
        }
        if(path===`/chats/${row.id}/consent`) {
          assert.equal(row.id,fresh)
          assert.equal(body.expected_context,'new-context')
          assert.equal(body.expected_consent_revision,0)
          if(failConsent)return fail('consent_conflict','Synthetic stale consent')
          row.consent=body.granted
          return ok({route:cloud,granted:true,context_revision:'new-context-approved',consent_revision:1})
        }
        if(path===`/chats/${row.id}/actions`&&body.operation==='message') {
          assert.equal(row.id,fresh)
          assert.equal(row.app,B)
          assert.equal(row.consent,true)
          assert.equal(body.expected_context,'new-context-approved')
          return ok({session_id:row.id})
        }
      }
      return fixture.handle(route)
    })
    const page=await context.newPage();page.setDefaultTimeout(10000)
    const errors=[]
    page.on('pageerror',error=>errors.push(error.message))
    await page.goto(`${origin}/#applications/records/${B}`,{waitUntil:'domcontentloaded'})
    if(isolated){await page.addStyleTag({content:isolated.css});await page.addScriptTag({content:isolated.script})}
    await page.getByRole('heading',{name:/MSc Materials Design/}).waitFor()
    if (!await page.locator('#assistant-input').isVisible()) await page.getByRole('button',{name:'Open Wren',exact:true}).click()
    const panel=page.locator('#agent-chat-panel')
    const choice=panel.getByRole('button',{name:/^New application chat .*MSc Materials Design.*September 2027.*Admission/})
    await choice.waitFor()
    await run({page,panel,choice,writes,chats,started,release})
    assert.deepEqual(fixture.unexpected,[])
    assert.deepEqual(errors,[])
    if(!isolated)assertSamePreview(identity,await previewIdentity(origin))
  } finally {release();await browser.close()}
}

const input=panel=>panel.locator('#assistant-input')
const selected=page=>page.evaluate(()=>sessionStorage.getItem('jingdong-chat-id'))
async function choose({panel,choice}) {
  await choice.click()
  await panel.getByRole('complementary',{name:'Current conversation context'}).getByText(/MSc Materials Design/).waitFor()
}

test('explicit new B chat never resumes prior B or inherits approved A draft and consent',waitOptions,async()=>visit(async state=>{
  const {page,panel,choice,writes,chats}=state
  await input(panel).fill('Draft owned by A')
  assert.equal(await selected(page),oldA)
  assert.deepEqual(writes,[])
  await choose(state)
  assert.equal(await selected(page),fresh)
  assert.equal(await input(panel).inputValue(),'')
  assert.equal(chats.get(fresh).consent,false)
  assert.equal(chats.get(oldA).app,A)
  assert.equal(chats.get(oldA).consent,true)
  assert.deepEqual(writes.map(write=>write.body.operation||'create'),['create','select'])
  await panel.getByLabel('History',{exact:true}).click()
  await panel.locator(`[data-chat-id="${oldA}"]`).click()
  await panel.getByRole('complementary',{name:'Current conversation context'}).getByText(/MSc Tidal Engineering/).waitFor()
  assert.equal(await input(panel).inputValue(),'Draft owned by A')
  assert.equal(writes.length,2)
}))

test('no-chat explicit binding retains only unbound draft and first send independently requires approval',waitOptions,async()=>visit(async state=>{
  const {page,panel,writes,chats}=state
  await input(panel).fill('Ask about B without uploading originals')
  await choose(state)
  assert.equal(await input(panel).inputValue(),'Ask about B without uploading originals')
  assert.equal(chats.get(fresh).consent,false)
  await panel.getByRole('button',{name:'Send message',exact:true}).click()
  await panel.getByText('Synthetic provider',{exact:false}).last().waitFor()
  await panel.getByRole('button',{name:'Don’t send yet',exact:true}).click()
  assert.equal(writes.length,2)
  assert.equal(await input(panel).inputValue(),'Ask about B without uploading originals')
  await panel.getByRole('button',{name:'Send message',exact:true}).click()
  const message=page.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/actions')&&response.request().postDataJSON()?.operation==='message')
  await panel.getByRole('button',{name:'Allow and send',exact:true}).click()
  await message
  await page.waitForFunction(()=>!document.querySelector('#assistant-input').readOnly)
  assert.deepEqual(writes.map(write=>write.body.operation||(write.body.granted?'consent':'create')),['create','select','consent','message'])
},{existing:false}))


for(const existing of [true,false])for(const hold of ['create','select'])for(const transition of ['leave','leave-return','close-reopen'])
test(`delayed ${hold} cannot revive after ${transition} with ${existing?'chat A':'an unbound draft'}`,waitOptions,async()=>visit(async state=>{
  const {page,panel,choice,writes,chats,started,release}=state
  const draft=existing?'Keep A draft':'Keep the unbound draft'
  await input(panel).fill(draft)
  await choice.click()
  await started
  assert.equal(await choice.isDisabled(),true)
  if(transition==='close-reopen'){
    await panel.getByRole('button',{name:'Minimize Wren',exact:true}).click()
    await page.getByRole('button',{name:'Open Wren',exact:true}).click()
    await choice.waitFor()
  }else{
    await page.locator('.side-nav').getByRole('button',{name:'Home',exact:true}).click()
    await page.getByRole('heading',{name:'Your applications',exact:true}).waitFor()
    if(transition==='leave-return'){
      await page.getByRole('region',{name:'Application overview'}).getByRole('button',{name:/MSc Materials Design/}).click()
      await page.waitForURL(`**/#applications/records/${B}`)
      await choice.waitFor()
    }
  }
  release()
  await page.waitForFunction(()=>!document.querySelector('.main-area > .connection-notice[role="status"]'))
  assert.equal(await selected(page),existing?oldA:null)
  assert.equal(await input(panel).inputValue(),draft)
  assert.equal(writes.filter(write=>write.path==='/chats').length,1)
  assert.equal(writes.filter(write=>write.body.operation==='select').length,hold==='select'?1:0)
  assert.equal(chats.get(fresh).app,hold==='select'?B:null,'a committed binding is retained, not undone')
  assert.equal(chats.get(fresh).consent,false)
  assert.equal(chats.get(oldA).app,A)
  assert.equal(chats.get(oldA).consent,true)
  assert.equal(writes.some(write=>write.path.endsWith('/consent')||write.body.operation==='message'),false)
},{existing,hold}))

test('failed binding preserves original context and draft without a fallback message',waitOptions,async()=>visit(async state=>{
  const {page,panel,choice,writes}=state
  await input(panel).fill('Keep failed-binding draft with A')
  await choice.click()
  await panel.getByRole('alert').getByText('Synthetic binding conflict',{exact:true}).waitFor()
  assert.equal(await selected(page),oldA)
  assert.equal(await input(panel).inputValue(),'Keep failed-binding draft with A')
  assert.equal(writes.length,2)
},{failBinding:true}))

for(const lost of ['create','select'])test(`lost ${lost} acknowledgement resolves exact receipt without another chat or binding`,waitOptions,async()=>visit(async state=>{
  const {page,panel,choice,writes}=state
  await choice.click()
  await panel.getByRole('button',{name:'Retry the same request',exact:true}).waitFor()
  await panel.getByRole('button',{name:'Retry the same request',exact:true}).click()
  await panel.getByRole('complementary',{name:'Current conversation context'}).getByText(/MSc Materials Design/).waitFor()
  assert.equal(await selected(page),fresh)
  assert.deepEqual(writes.map(write=>write.body.operation||'create'),['create','select'])
},{lost}))

test('stale consent cannot send the bound draft',waitOptions,async()=>visit(async state=>{
  const {panel,writes,chats}=state
  await choose(state)
  await input(panel).fill('Consent must match B')
  await panel.getByRole('button',{name:'Send message',exact:true}).click()
  await panel.getByRole('button',{name:'Allow and send',exact:true}).click()
  await panel.getByRole('alert').waitFor()
  assert.equal(writes.some(write=>write.body.operation==='message'),false)
  assert.equal(chats.get(fresh).consent,false)
  assert.equal(await input(panel).inputValue(),'Consent must match B')
},{existing:false,failConsent:true}))

test('header binds a new chat, separate file and cloud approvals cover only the exact message',waitOptions,async()=>visit(async ({panel,writes})=>{
  const button = name => panel.getByRole('button',{name,exact:true})
  await button('Add a file').click()
  await button('Choose from my documents').click()
  await panel.locator('button[data-document-id]').click()
  await button('Remove Synthetic CV.pdf').waitFor()
  assert.deepEqual(writes,[])
  await button('Choose what to work on').click()
  await panel.getByRole('group',{name:'Choose what to work on'}).getByRole('button',{name:/MSc Materials Design/}).click()
  await panel.locator('.assistant-header').getByText(/MSc Materials Design/).waitFor()
  await button('Remove Synthetic CV.pdf').waitFor()
  await button('Send message').click()
  await button('Go back').click()
  assert.equal(writes.length,2)
  await button('Send message').click()
  await button('Allow once').click()
  await button('Allow and send').waitFor()
  await panel.getByText(/For this review, the provider receives only your question/).waitFor()
  await panel.getByText(/This also allows later messages/).waitFor()
  assert.equal(writes.length,2)
  await button('Allow and send').click()
  await button('Remove Synthetic CV.pdf').waitFor({state:'detached'})
  assert.deepEqual(writes.map(({body})=>body.operation||(body.granted?'consent':'create')),['create','select','consent','message'])
  const {body}=writes.at(-1)
  assert.equal(body.message,'Review the selected files.')
  assert.deepEqual(body.file_review,{documents:[{document_id:cv.document_id,version:3}],route:cloud,approved_once:true})
  assert.ok(!JSON.stringify(body).includes(cv.filename))
  await input(panel).fill('Next ordinary question')
  await button('Send message').click()
  await input(panel).evaluate(el=>el.blur())
  await panel.page().waitForFunction(()=>!document.querySelector('#assistant-input').value)
  assert.equal(writes.length,5)
  assert.equal(writes.at(-1).body.file_review,undefined)
},{existing:false}))
