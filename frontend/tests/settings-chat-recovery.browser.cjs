const assert=require('node:assert/strict')
const {test}=require('node:test')
const {withReviewFixture,button}=require('./review-preview.cjs')
const F=require('./navigation-catalogue-fixture.cjs')
const english=require('../lib/messages.en.json')
const origin=process.env.JINGDONG_NAVIGATION_QA_URL||process.env.JINGDONG_QA_URL
const oldId=F.chatId
const newId='2a5be909-18bc-4773-8c62-000000000493'
const oldRoute='synthetic-settings-old'
const newRoute='synthetic-settings-new'

for(const language of ['en','zh-CN'])test(`${language}: Settings cannot create a new chat through unfinished work and offers inspect/stop recovery`,{skip:!origin,timeout:60000},async()=>{
  const label=key=>language==='en'?(english[key]??key):key
  const choices=[oldRoute,newRoute].map(route=>({route,provider:'synthetic',provider_label:'Synthetic settings provider',model:route,model_label:route,reasoning:'high',selectable:true,availability:'available',reason:''}))
  let settings={version:1,route:oldRoute,scope:'new_chats_only',choices}
  let pending=true
  let created=false
  const writes=[]
  const chat=id=>({session_id:id,title:id===oldId?'Retained pending conversation':'New settings conversation',route:id===oldId?oldRoute:newRoute,
    reservation:false,status:id===oldId&&pending?'pending':'idle',error_code:id===oldId&&pending?'provider_timeout':null,
    pending:id===oldId&&pending?['model']:[],selected_application_id:id===oldId?F.firstApplication.application.application_id:null,
    context_revision:id===oldId?'retained-context':'fresh-context',cloud_consent:id===oldId,consent_revision:id===oldId?1:0,
    workflow_selection_required:false,workflow_summary:null,workflows:[],preparation:null,actions:[],messages:[]})
  const before=chat(oldId)
  await withReviewFixture(async(page,{requests})=>{
    const models=page.locator('.settings-models')
    const create=button(models,label('使用默认模型新建对话'))
    await models.getByRole('combobox',{name:label('新对话默认模型'),exact:true}).waitFor()
    await page.locator('#settings-chat-recovery').waitFor()
    assert.equal(await create.isDisabled(),true)
    await models.getByRole('combobox',{name:label('新对话默认模型'),exact:true}).selectOption(newRoute)
    await button(models,label('保存默认模型')).click()
    await models.getByText(label('默认模型已保存，仅用于新对话。'),{exact:true}).waitFor()
    assert.equal(settings.route,newRoute)
    assert.equal(await create.isDisabled(),true,'saving a new default does not bypass pending work')
    assert.equal(created,false)
    const recovery=page.locator('#settings-chat-recovery')
    assert.match(await recovery.innerText(),language==='en'?/unfinished work.*inspect retained records.*explicitly stop/s:/未完成的工作.*检查已保留的记录.*明确停止/s)
    const readsBefore=requests.filter(request=>request.method==='GET'&&request.path===`/chats/${oldId}`).length
    const readback=page.waitForResponse(response=>new URL(response.url()).pathname===`/api/chats/${oldId}`)
    await button(recovery,label('检查保留记录')).click()
    await readback
    assert.ok(requests.filter(request=>request.method==='GET'&&request.path===`/chats/${oldId}`).length>readsBefore)
    assert.equal(created,false)
    assert.deepEqual(writes.map(write=>write.path),['/settings/ai'])
    assert.equal(chat(oldId).route,before.route)
    assert.equal(chat(oldId).cloud_consent,before.cloud_consent)
    await button(recovery,language==='en'?'Open Wren to resolve this':'打开助手处理此事项').click()
    const panel=page.locator('#agent-chat-panel')
    await button(panel,label('停止生成')).click()
    await button(panel,label('停止生成')).waitFor({state:'hidden'})
    assert.equal(pending,false)
    assert.equal(chat(oldId).cloud_consent,true,'foreground Stop does not revoke existing approval')
    await button(panel,label('收起 {0} 助手').replace('{0}',language==='en'?'Wren':'小渡')).click()
    await page.waitForFunction(()=>!document.querySelector('.settings-chat > button').disabled)
    await create.click()
    await page.waitForFunction(id=>sessionStorage.getItem('jingdong-chat-id')===id,newId)
    await models.getByText(language==='en'?'A new conversation was created with the saved default model. Its cloud approval is separate.':'已使用保存的默认模型新建对话。新对话需要独立的云端授权。',{exact:true}).waitFor()
    assert.equal(chat(newId).route,newRoute)
    assert.equal(chat(newId).cloud_consent,false)
    assert.equal(chat(newId).selected_application_id,null)
    assert.equal(chat(oldId).route,oldRoute)
    assert.equal(chat(oldId).cloud_consent,true)
    assert.deepEqual(writes.map(write=>write.path),['/settings/ai',`/chats/${oldId}/stop`,'/chats'])
    assert.equal(writes.some(write=>write.path.endsWith('/consent')||write.body?.operation==='message'||write.body?.operation==='select'),false)
  },{language,hash:'settings/agent',storage:{'jingdong-chat-id':oldId},fixture:F.workspaceFixture({applications:[F.firstApplication]}),intercept:async(route,url)=>{
    const path=url.pathname.slice(4),method=route.request().method()
    const ok=data=>route.fulfill({json:{ok:true,data}})
    if(method==='GET'){
      if(path==='/bootstrap'){await ok({csrf:'synthetic-settings-only',route:settings.route,mode:'live'});return true}
      if(path==='/settings/ai'){await ok(settings);return true}
      if(path==='/chats'){await ok(created?[chat(newId),chat(oldId)]:[chat(oldId)]);return true}
      if(path===`/chats/${oldId}`||created&&path===`/chats/${newId}`){await ok(chat(path.split('/')[2]));return true}
      if(path===`/chats/${oldId}/research-jobs`||created&&path===`/chats/${newId}/research-jobs`){await ok(F.researchJobList([]));return true}
    }
    if(method==='PUT'&&path==='/settings/ai'){
      const body=route.request().postDataJSON();writes.push({path,body})
      assert.equal(body.route,newRoute);assert.equal(body.expected_version,1)
      settings={...settings,route:newRoute,version:2};await ok(settings);return true
    }
    if(method==='POST'&&path===`/chats/${oldId}/stop`){writes.push({path,body:route.request().postDataJSON()});pending=false;await ok(chat(oldId));return true}
    if(method==='POST'&&path==='/chats'){
      const body=route.request().postDataJSON();writes.push({path,body})
      assert.equal(pending,false);assert.equal(created,false);assert.equal(body.application_id,undefined)
      created=true;await ok({session_id:newId,route:newRoute});return true
    }
    return false
  }})
})
