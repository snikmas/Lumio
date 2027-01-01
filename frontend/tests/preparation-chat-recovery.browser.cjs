const assert=require('node:assert/strict')
const {test}=require('node:test')
const {withReviewFixture,button}=require('./review-preview.cjs')
const F=require('./navigation-catalogue-fixture.cjs')
const english=require('../lib/messages.en.json')
const origin=process.env.JINGDONG_NAVIGATION_QA_URL||process.env.JINGDONG_QA_URL
const options={skip:!origin,timeout:60000}
const oldId=F.chatId
const recoveredId='2a5be909-18bc-4773-8c62-000000000741'
const receiptId='2a5be909-18bc-4773-8c62-000000000742'
const cloud='synthetic-preparation-cloud'
const officialURL='https://preparation-fixture.example.invalid/programmes/exact-course-2028'
const intake='September 2028'
const school={...F.institution,name:'Synthetic Directory University',name_zh:'合成目录大学',coverage_status:'institution_directory',
  official_url:'https://preparation-fixture.example.invalid/',programme_directory_url:null,funding_directory_url:null,
  coverage_note:'Institution identity only; programme and intake need supplied evidence.',gaps:['Programme and intake need supplied evidence.'],evidence:[],programme_count:0,award_count:0}

async function scenario(language,mode,entry,run){
  const programmeDirectories=F.programmeListing(school)
  const label=key=>language==='en'?(english[key]??key):key
  const existing=mode==='held-read'||mode==='failed-read'
  let readReady=!existing
  let receiptSettled=false
  let created=false
  let createAction=null
  let release
  const gate=new Promise(resolve=>{release=resolve})
  let signal
  const readStarted=new Promise(resolve=>{signal=resolve})
  const receiptPath=`/chats/actions/${receiptId}`
  const writes=[]
  const choices=[{route:cloud,provider:'synthetic',provider_label:'Synthetic preparation provider',model:'synthetic',model_label:'Synthetic preparation model',reasoning:'high',selectable:true,availability:'available',reason:''}]
  const chat=id=>({session_id:id,title:id===oldId?'Retained original conversation':'Recovered preparation conversation',route:cloud,
    reservation:false,status:'idle',error_code:null,pending:[],selected_application_id:id===oldId?F.firstApplication.application.application_id:null,
    context_revision:id===oldId?'original-approved-context':'recovered-unapproved-context',cloud_consent:id===oldId,consent_revision:id===oldId?1:0,
    workflow_selection_required:false,workflow_summary:null,workflows:[],preparation:null,actions:[],messages:[]})
  const storage=existing?{'jingdong-chat-id':oldId}:mode==='receipt'?{'lumio-assistant-receipt':JSON.stringify({stage:'reservation',id:receiptId})}:{}
  try{
    await withReviewFixture(async(page,state)=>{
      const sourceRequests=[]
      state.context.on('request',request=>{if(request.url().startsWith('https://preparation-fixture.example.invalid/'))sourceRequests.push(request.url())})
      if(entry==='directory'){
        await page.locator('main').getByRole('button',{name:language==='en'?school.name:school.name_zh,exact:true}).click()
        assert.equal(await button(page,language==='en'?'Prepare from an official programme link':'从官方项目链接开始准备').count(),0)
        await button(page,language==='en'?'Programmes':'项目').click()
        await page.locator('[data-programme-row] > details > summary').filter({hasText:'Synthetic Engineering'}).press('Enter')
        await button(page,language==='en'?'Prepare from source: Synthetic Engineering':'从来源开始准备：Synthetic Engineering').click()
      }else await page.locator('summary').filter({hasText:label('已有官方项目链接？手动准备')}).click()
      const preparation=page.locator('.preparation-panel')
      const url=preparation.getByRole('textbox',{name:label('官方项目链接'),exact:true})
      const intakeInput=preparation.getByRole('textbox',{name:label('入学时间'),exact:true})
      await url.waitFor()
      assert.equal(await url.inputValue(),entry==='directory'?programmeDirectories[school.university_id].sources[0].url:'','institution homepage must never be prefilled')
      await url.fill(officialURL)
      await intakeInput.fill(intake)
      await intakeInput.press('Enter')
      const verifyInputs=async()=>{
        assert.equal(await url.inputValue(),officialURL)
        assert.equal(await intakeInput.inputValue(),intake)
        if(entry==='directory')assert.ok((await preparation.innerText()).includes(language==='en'?school.name:school.name_zh),'institution navigation hint stays with the form')
        assert.deepEqual(sourceRequests,[],'neither homepage nor supplied programme source is fetched on recovery')
      }
      const create=button(preparation,label('创建准备对话'))
      const research=button(preparation,label('研究项目要求'))
      try{
        await run({...state,page,preparation,url,intakeInput,verifyInputs,create,research,writes,label,readStarted,receiptPath,
          recover:()=>{readReady=true;release()},settleReceipt:()=>{receiptSettled=true},chat,createAction:()=>createAction})
      }finally{release()}
      await verifyInputs()
      const unexpectedWrites=state.requests.filter(request=>request.method!=='GET'&&request.path!=='/chats')
      assert.deepEqual(unexpectedWrites,[],'read/inspect/create never falls back to research, select, consent or application writes')
    },{language,hash:entry==='directory'?'explore':'applications/records',storage,fixture:F.workspaceFixture({applications:[F.firstApplication],programmeDirectories}),intercept:async(route,url)=>{
      const path=url.pathname.slice(4),method=route.request().method()
      const ok=data=>route.fulfill({json:{ok:true,data}})
      if(method==='GET'){
        if(path==='/bootstrap'){await ok({csrf:'synthetic-preparation-only',route:cloud,mode:'live'});return true}
        if(path==='/settings/ai'){await ok({version:1,route:cloud,scope:'new_chats_only',choices});return true}
        if(path==='/catalogue'){await ok({entries:[],coverage:'Synthetic institution-only catalogue',preparation_by_id:{},next_offset:null});return true}
        if(path==='/catalogue/universities'){await ok([school]);return true}
        if(path==='/catalogue/explore'){await ok({items:[{university:school,programme_contributed_match:false,matching_programme_count:0,matching_programme_offset:0,matching_programmes:[]}],total:1,offset:0,limit:25,facets:{countries:[school.country],degrees:[],subjects:[]}});return true}
        if(path==='/chats'){await ok(existing?[chat(oldId)]:(created||receiptSettled)?[chat(recoveredId)]:[]);return true}
        if(path===receiptPath&&mode==='receipt'){
          await ok({id:receiptId,operation:'create',state:receiptSettled?'completed':'pending',result:receiptSettled?{ok:true,data:{session_id:recoveredId,route:cloud}}:null});return true
        }
        if(createAction&&path===`/chats/actions/${createAction}`){await ok({id:createAction,operation:'create',state:'completed',result:{ok:true,data:{session_id:recoveredId,route:cloud}}});return true}
        if(path===`/chats/${oldId}`&&existing){
          signal()
          if(mode==='held-read'&&!readReady)await gate
          if(mode==='failed-read'&&!readReady){await route.fulfill({status:503,json:{ok:false,error:{code:'fixture_read_error',message:'Synthetic selected conversation read failed'}}});return true}
          await ok(chat(oldId));return true
        }
        if(path===`/chats/${recoveredId}`&&(created||receiptSettled)){await ok(chat(recoveredId));return true}
        if(path===`/chats/${oldId}/research-jobs`||path===`/chats/${recoveredId}/research-jobs`){await ok(F.researchJobList([]));return true}
      }
      if(method==='POST'&&path==='/chats'){
        const body=route.request().postDataJSON();writes.push({path,body})
        assert.ok(mode==='create-success'||mode==='create-lost','blocked recovery must not create a fallback chat')
        assert.equal(created,false,'creation must not be duplicated')
        assert.equal(body.application_id,undefined)
        assert.equal(body.opportunity_id,undefined)
        createAction=body.action_id;created=true
        if(mode==='create-lost'){await route.abort('failed');return true}
        await ok({session_id:recoveredId,route:cloud});return true
      }
      return false
    }})
  }finally{release()}
}

for(const language of ['en','zh-CN'])for(const mode of ['held-read','failed-read'])test(`${language}: preparation retains typed source while ${mode} blocks fallback creation`,options,async()=>scenario(language,mode,mode==='held-read'?'directory':'manual',async state=>{
  const {page,preparation,verifyInputs,create,research,writes,readStarted,recover,label,chat,requests}=state
  await readStarted
  const recovery=preparation.getByRole('status',{name:language==='en'?'Preparation conversation recovery':'准备对话恢复'})
  await recovery.waitFor()
  assert.equal(await create.isDisabled(),true)
  assert.equal(await research.isDisabled(),true)
  await verifyInputs()
  await button(recovery,language==='en'?'Open Wren to inspect this':'打开助手检查此事项').click()
  const panel=page.locator('#agent-chat-panel')
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('jingdong-chat-id')),oldId)
  await button(panel,label('收起 {0} 助手').replace('{0}',language==='en'?'Wren':'小渡')).click()
  assert.deepEqual(writes,[])
  let response
  if(mode==='failed-read'){
    await button(recovery,language==='en'?'Check retained conversation':'检查已保留对话').click()
    await button(recovery,language==='en'?'Check retained conversation':'检查已保留对话').waitFor()
    assert.equal(await create.isDisabled(),true,'a repeated read failure stays actionable, not an empty-chat claim')
    recover()
    response=page.waitForResponse(res=>new URL(res.url()).pathname===`/api/chats/${oldId}`&&res.status()===200)
    await button(recovery,language==='en'?'Check retained conversation':'检查已保留对话').click()
  }else{
    response=page.waitForResponse(res=>new URL(res.url()).pathname===`/api/chats/${oldId}`&&res.status()===200)
    await button(recovery,language==='en'?'Check retained conversation':'检查已保留对话').click()
    await button(recovery,language==='en'?'Reading retained conversation…':'正在读取已保留对话…').waitFor()
    recover()
  }
  await response
  await preparation.getByText(/Retained original conversation/).waitFor()
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('jingdong-chat-id')),oldId)
  assert.equal(chat(oldId).cloud_consent,true)
  assert.equal(chat(oldId).selected_application_id,F.firstApplication.application.application_id)
  assert.equal(await create.count(),0,'successful read reuses the selected chat instead of creating one')
  assert.deepEqual(writes,[])
  assert.equal(requests.some(request=>request.method!=='GET'),false)
  await verifyInputs()
}))

for(const language of ['en','zh-CN'])test(`${language}: unresolved preparation receipt is inspected exactly and never replaced with a new chat`,options,async()=>scenario(language,'receipt','directory',async state=>{
  const {page,preparation,verifyInputs,create,research,writes,settleReceipt,receiptPath,requests,chat}=state
  const recovery=preparation.getByRole('status',{name:language==='en'?'Preparation conversation recovery':'准备对话恢复'})
  await recovery.waitFor()
  assert.equal(await create.isDisabled(),true)
  assert.equal(await research.isDisabled(),true)
  const read=()=>button(recovery,language==='en'?'Check retained conversation':'检查已保留对话')
  const receipt=page.waitForResponse(response=>new URL(response.url()).pathname===`/api${receiptPath}`)
  await read().click();await receipt
  await read().waitFor()
  assert.equal(await create.isDisabled(),true)
  assert.deepEqual(writes,[])
  await verifyInputs()
  settleReceipt()
  const settled=page.waitForResponse(response=>new URL(response.url()).pathname===`/api${receiptPath}`)
  await read().click();await settled
  await preparation.getByText(/Recovered preparation conversation/).waitFor()
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('jingdong-chat-id')),recoveredId)
  assert.equal(chat(recoveredId).cloud_consent,false)
  assert.equal(await research.isDisabled(),true,'receipt recovery is not cloud approval')
  assert.equal(await create.count(),0)
  assert.deepEqual(writes,[])
  assert.ok(requests.filter(request=>request.path===receiptPath).length>=2)
  assert.equal(requests.some(request=>request.path.startsWith('/chats/actions/')&&request.path!==receiptPath),false)
  await verifyInputs()
}))

for(const language of ['en','zh-CN'])test(`${language}: explicit preparation chat creation reports adopted success without research or approval`,options,async()=>scenario(language,'create-success','manual',async state=>{
  const {page,preparation,create,research,verifyInputs,writes,chat}=state
  await page.waitForFunction(()=>!document.querySelector('.preparation-panel .section-toolbar button').disabled)
  await create.click()
  await preparation.getByRole('status').filter({hasText:language==='en'?'A preparation conversation was opened.':'已打开准备对话。'}).waitFor()
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('jingdong-chat-id')),recoveredId)
  assert.equal(chat(recoveredId).cloud_consent,false)
  assert.equal(chat(recoveredId).selected_application_id,null)
  assert.equal(await research.isDisabled(),true)
  assert.equal(writes.length,1)
  await verifyInputs()
}))

for(const language of ['en','zh-CN'])test(`${language}: lost preparation creation response preserves input and exact retry creates no duplicate`,options,async()=>scenario(language,'create-lost','manual',async state=>{
  const {page,preparation,create,research,verifyInputs,writes,label,requests,createAction,chat}=state
  await page.waitForFunction(()=>!document.querySelector('.preparation-panel .section-toolbar button').disabled)
  await create.click()
  await preparation.getByRole('alert').filter({hasText:language==='en'?'A preparation conversation was not opened.':'未打开准备对话。'}).waitFor()
  assert.equal(await create.isDisabled(),true)
  assert.equal(await research.isDisabled(),true)
  assert.equal(writes.length,1)
  await verifyInputs()
  await button(preparation,language==='en'?'Open Wren to inspect this':'打开助手检查此事项').click()
  const panel=page.locator('#agent-chat-panel')
  await button(panel,language==='en'?'Recover conversation':'恢复对话').click()
  await page.waitForFunction(id=>sessionStorage.getItem('jingdong-chat-id')===id,recoveredId)
  await button(panel,label('收起 {0} 助手').replace('{0}',language==='en'?'Wren':'小渡')).click()
  await preparation.getByText(/Recovered preparation conversation/).waitFor()
  assert.equal(await preparation.getByRole('alert').count(),0,'successful readback removes stale rejection feedback')
  assert.equal(writes.length,1)
  assert.ok(requests.some(request=>request.method==='GET'&&request.path===`/chats/actions/${createAction()}`))
  assert.equal(chat(recoveredId).cloud_consent,false)
  assert.equal(await research.isDisabled(),true)
  await verifyInputs()
}))
