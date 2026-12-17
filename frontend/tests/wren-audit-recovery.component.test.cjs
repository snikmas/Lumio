// Complete source workspace, synthetic APIs and files; no running service or provider.
const assert=require('node:assert/strict')
const {test}=require('node:test')
const {chromium}=require('playwright')
const bundle=require('./isolated-workspace.cjs')
const F=require('./navigation-catalogue-fixture.cjs')
const file={name:'Synthetic retained.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF synthetic retained bytes')}
const documentId='2a5be909-18bc-4773-8c62-000000000998'
const chat={session_id:F.chatId,title:'Synthetic recovery chat',route:'fixture',status:'idle',reservation:false,error_code:null,pending:[],selected_application_id:null,cloud_consent:false,consent_revision:0,context_revision:'synthetic-context',workflow_summary:null,workflow_selection_required:false,workflows:[],preparation:null,actions:[],messages:[]}

async function scenario(run,{lostChat=false,lostReview=false}={}){
  const browser=await chromium.launch({headless:true})
  const fixture=F.workspaceFixture()
  const documents=new Map(),writes=[],errors=[]
  let dropped=false
  try{
    const page=await browser.newPage({viewport:{width:390,height:840},serviceWorkers:'block'})
    page.setDefaultTimeout(6000)
    page.on('pageerror',error=>errors.push(error.message))
    await page.addInitScript(chat=>{
      sessionStorage.setItem('jingdong-chat-id',chat)
      localStorage.setItem('lumio-language','en')
      localStorage.setItem('lumio-welcome','dismissed')
    },F.chatId)
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url()),p=url.pathname
      assert.equal(url.origin,'https://wren-audit.example.invalid','No external network permitted')
      const ok=data=>route.fulfill({json:{ok:true,data}})
      if(p==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><div id="root"></div></html>'})
      if(p==='/api/chats'&&request.method()==='GET')return ok([chat])
      if(p===`/api/chats/${F.chatId}`)return ok(chat)
      if(p===`/api/chats/${F.chatId}/research-jobs`)return ok({jobs:[],limit:50,has_more:false})
      if(p===`/api/chats/${F.chatId}/file-review`){
        writes.push({kind:'temporary',bytes:request.postDataBuffer(),type:request.headers()['content-type']})
        if(lostReview)return route.abort('connectionreset')
        return ok({session_id:F.chatId})
      }
      if(p.startsWith(`/api/chats/${F.chatId}/actions/`) && request.method()==='GET'){
        return route.fulfill({status:404,json:{ok:false,error:{code:'action_not_found',message:'No receipt.'}}})
      }
      if(p==='/api/chats'&&request.method()==='POST'){
        writes.push({kind:'chat',body:request.postDataJSON()})
        assert(lostChat)
        return route.abort('connectionreset')
      }
      if(p.startsWith('/api/chats/actions/'))return route.abort('connectionreset')
      if(p==='/api/documents'&&request.method()==='GET')return ok([...documents.values()])
      if(p==='/api/library')return ok({entries:[...documents.values()].map(doc=>({...doc,entry_type:'original'}))})
      if(p==='/api/documents'&&request.method()==='POST'){
        const id=request.headers()['x-action-id']
        writes.push({kind:'document',id,bytes:request.postDataBuffer()})
        if(!documents.has(id))documents.set(id,{document_id:documentId,filename:file.name,size:file.buffer.length,version:1,kind:'other',display_name:null,metadata_version:1})
        if(!dropped){dropped=true;return route.abort('connectionreset')}
        return ok(documents.get(id))
      }
      if(p.startsWith('/api/'))return fixture.handle(route)
      if(/\.(woff2|webp|png|jpg|svg)$/.test(p))return route.fulfill({status:204,body:''})
      assert.fail(`Unexpected ${request.method()} ${p}`)
    })
    const mount=async()=>{
      await page.goto('https://wren-audit.example.invalid/#documents')
      await page.addStyleTag({content:bundle.css});await page.addScriptTag({content:bundle.script})
      await page.getByRole('heading',{name:'Document library',exact:true}).waitFor()
    }
    const open=async()=>{
      await page.getByRole('button',{name:'Open Wren',exact:true}).click()
      await page.locator('#assistant-input').waitFor({state:'visible'})
    }
    await mount()
    await run({page,mount,open,writes,documents})
    assert.deepEqual(errors,[])
    assert.deepEqual(fixture.unexpected,[])
  }finally{await browser.close()}
}

test('mobile initiating composer retains upload recovery and draft across close and reload, with one document',async()=>{
  await scenario(async({page,mount,open,writes,documents})=>{
    await open()
    await page.locator('#assistant-input').fill('Keep this question with my interrupted file.')
    await page.getByRole('button',{name:'Add a file',exact:true}).click()
    await page.getByRole('radio',{name:'Keep in Documents',exact:true}).check()
    await page.locator('#agent-chat-panel input[type=file]').setInputFiles(file)
    const recovery=page.getByRole('region',{name:'Upload recovery'})
    await recovery.getByRole('button',{name:'Recover this upload',exact:true}).waitFor()
    const marker=JSON.parse(await page.evaluate(()=>sessionStorage.getItem('lumio-wren-upload')))
    assert.equal(marker.id,writes[0].id)
    assert.match(await recovery.innerText(),/no file review was requested/)
    await page.getByRole('button',{name:'Minimize Wren',exact:true}).click()
    await open()
    assert.equal(await page.locator('#assistant-input').inputValue(),'Keep this question with my interrupted file.')
    await mount();await open()
    await recovery.getByText('Reselect the same file to recover the same action',{exact:false}).waitFor()
    assert.equal(await page.locator('#assistant-input').inputValue(),marker.draft)
    await recovery.locator('input[type=file]').setInputFiles({...file,buffer:Buffer.from('different bytes')})
    await page.getByText('The file differs from the interrupted upload.',{exact:false}).waitFor()
    assert.equal(writes.length,1)
    await recovery.locator('input[type=file]').setInputFiles(file)
    await page.getByRole('button',{name:'Remove Synthetic retained.pdf',exact:true}).waitFor()
    assert.equal(documents.size,1)
    assert.equal(writes.length,2)
    assert.equal(writes[0].id,writes[1].id)
    assert.deepEqual(writes[0].bytes,writes[1].bytes)
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('lumio-wren-upload')),null)
    assert.equal(await page.locator('#assistant-input').inputValue(),marker.draft)
  })
})

test('retained conversation controls cannot retry or dismiss an unrelated document operation',async()=>{
  await scenario(async({page,mount,open,writes,documents})=>{
    await open()
    await page.getByRole('button',{name:'Start a new conversation',exact:true}).click()
    await page.getByRole('button',{name:'Recover conversation',exact:true}).waitFor()
    const chatMarker=await page.evaluate(()=>sessionStorage.getItem('lumio-chat-creation'))
    await mount()
    await page.getByRole('button',{name:'Upload document',exact:true}).click()
    await page.locator('#document-upload input[type=file]').setInputFiles(file)
    await page.getByRole('button',{name:'Save original locally',exact:true}).click()
    await page.getByRole('button',{name:'Retry the same request',exact:true}).waitFor()
    await open()
    for(const name of ['Recover conversation','Leave this recovery']){
      const control=page.getByRole('button',{name,exact:true})
      assert.equal(await control.isDisabled(),true)
      await control.dispatchEvent('click')
    }
    assert.equal(writes.filter(item=>item.kind==='document').length,1)
    assert.equal(writes.filter(item=>item.kind==='chat').length,1)
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('lumio-chat-creation')),chatMarker)
    assert.match(await page.locator('#agent-chat-panel').innerText(),/Local document upload: Synthetic retained.pdf/)
    await page.getByRole('button',{name:'Open workspace recovery',exact:true}).click()
    await page.getByRole('button',{name:'Retry the same request',exact:true}).click()
    await page.getByText('Original saved.',{exact:true}).waitFor()
    assert.equal(documents.size,1)
    assert.equal(writes[1].id,writes[2].id)
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('lumio-chat-creation')),chatMarker)
  },{lostChat:true})
})

for(const lostReview of [false,true])test(`one-use files leave this tab only on approval, with no document upload or replay (lost receipt ${lostReview})`,async()=>{
  await scenario(async({page,mount,open,writes,documents})=>{
    await open()
    await page.locator('#assistant-input').fill('Check my file')
    await page.getByRole('button',{name:'Add a file',exact:true}).click()
    assert(await page.getByRole('radio',{name:'Use once',exact:true}).isChecked())
    await page.locator('#agent-chat-panel input[type=file]').setInputFiles(file)
    const remove=page.getByRole('button',{name:`Remove ${file.name}`})
    await remove.waitFor()
    await page.getByRole('button',{name:'Send message',exact:true}).click()
    const allow=page.getByRole('button',{name:'Allow once'})
    await allow.waitFor()
    assert.deepEqual(writes,[])
    const sent=page.waitForRequest('**/file-review')
    await allow.click()
    await sent
    await remove.waitFor({state:'detached'})
    assert.equal(writes.length,1)
    const [{kind,bytes,type}]=writes
    assert.equal(kind,'temporary')
    assert.equal(type,'application/octet-stream')
    const separator=bytes.indexOf(10)
    const header=JSON.parse(bytes.subarray(0,separator).toString())
    assert.equal(header.message,'Check my file')
    assert.equal(header.file_review.approved_once,true)
    assert.equal(header.file_review.route,'fixture')
    assert.equal(header.file_review.documents.length,1)
    assert.deepEqual(header.attachments,[{document_id:header.file_review.documents[0].document_id,size:file.buffer.length,suffix:'.pdf'}])
    assert.equal(bytes.includes(file.name),false)
    assert.deepEqual(bytes.subarray(separator+1),file.buffer)
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('lumio-wren-upload')),null)
    assert.equal((await page.evaluate(()=>JSON.stringify([sessionStorage,localStorage]))).includes(file.name),false)
    await page.reload()
    await mount();await open()
    assert.equal(await remove.count(),0)
    assert.equal(writes.length,1)
    assert.equal(documents.size,0)
  },{lostReview})
})
