const {chinese} = require('./academic-labels.cjs')
const assert=require('node:assert/strict')
const {test,before,after}=require('node:test')
const {chromium}=require('playwright')
const origin=process.env.JINGDONG_QA_URL
if(!origin||!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin))throw Error('Use isolated fixture origin')
let browser
before(async()=>{browser=await chromium.launch({headless:true})})
after(async()=>{await browser?.close()})
async function run(fn){const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage();page.setDefaultTimeout(15000);try{const b=(await(await context.request.get(`${origin}/api/bootstrap`)).json()).data;assert.equal(b.mode,'fixture');await page.goto(origin);await page.getByText('离线样例',{exact:true}).waitFor();await fn(page,context)}finally{await context.close()}}
const nav=(p,name)=>p.getByRole('navigation',{name:'主导航'}).getByRole('button',{name,exact:true}).click()
const noteToggle=row=>row.locator('summary').filter({hasText:/^个人备注/})
async function chooseChat(page,id){
 await page.getByRole('button',{name:'问小渡',exact:true}).click()
 const assistant=page.locator('#agent-chat-panel')
 await assistant.getByText('对话历史',{exact:true}).click()
 await assistant.getByRole('combobox',{name:'选择对话',exact:true}).selectOption(id)
}
async function request(page,path,method='GET',body){return page.evaluate(async({path,method,body})=>{const b=await(await fetch('/api/bootstrap')).json();const r=await fetch('/api'+path,{method,headers:{'X-CSRF-Token':b.data.csrf,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,...await r.json()}},{path,method,body})}

test('maintained catalogue boundaries, notes, filter return and refresh persist', {timeout:45000},async()=>run(async page=>{
 const catalogue=(await request(page,'/catalogue?limit=100')).data
 const manchester=catalogue.entries.find(item=>item.kind==='programme'&&item.name==='MSc Advanced Computer Science'&&item.target.institution==='The University of Manchester')
 assert.ok(manchester)
 assert.equal(catalogue.preparation_by_id[manchester.opportunity_id].available,false)
 await nav(page,'探索')
 await page.getByRole('button',{name:'项目与资助',exact:true}).click()
 await page.getByRole('textbox',{name:'搜索大学、项目、学科或资助'}).fill('not-covered-university');await page.getByRole('heading',{name:'已覆盖目录中没有匹配结果'}).waitFor();await page.getByRole('button',{name:'清除筛选'}).click()
 const row=page.locator('.opportunity-row').filter({has:page.getByRole('button',{name:chinese(manchester.name),exact:true})})
 const prepare=row.getByRole('button',{name:'开始准备',exact:true})
 assert.equal(await prepare.isDisabled(),true)
 assert.ok(await prepare.getAttribute('aria-describedby'))
 if(await row.getByRole('button',{name:'收藏',exact:true}).count())await row.getByRole('button',{name:'收藏',exact:true}).click()
 await row.getByRole('button',{name:'取消收藏',exact:true}).waitFor()
 await row.getByRole('button',{name:'查看详情'}).click()
 const detail=page.locator('.opportunity-detail')
 await detail.getByRole('heading',{name:'费用与预算边界'}).waitFor()
 await detail.locator('.cost-list').getByText(/GBP\s+41400.*每学年/).waitFor()
 await page.getByRole('button',{name:'返回列表'}).click()
 await nav(page,'收藏')
 const note='Synthetic shortlist note '+crypto.randomUUID()
 const field=row.getByRole('textbox',{name:'个人备注',exact:true})
 await noteToggle(row).click()
 await field.fill(note)
 await row.getByRole('button',{name:'保存备注',exact:true}).click()
 await row.getByText('备注已保存',{exact:true}).waitFor()
 await page.reload()
 await nav(page,'收藏')
 await noteToggle(row).getByText(/已有备注/).waitFor()
 await noteToggle(row).click()
 assert.equal(await field.inputValue(),note)
}))

test('unsaved note survives a remote revision and requires explicit conflict choice',{timeout:45000},async()=>run(async page=>{
 await nav(page,'收藏')
 const saved=(await request(page,'/saved')).data[0]
 const row=page.locator('.opportunity-row').filter({has:page.locator(`[id="title-${saved.opportunity_id}"]`)})
 const toggle=noteToggle(row)
 const field=row.getByRole('textbox',{name:'个人备注',exact:true})
 await toggle.press('Enter')
 await field.fill('Local draft must survive')
 await toggle.press('Space')
 await field.waitFor({state:'hidden'})
 await toggle.getByText(/有未保存的修改/).waitFor()
 const result=await request(page,`/saved/${saved.opportunity_id}/note`,'PUT',{action_id:crypto.randomUUID(),expected_revision:saved.revision,note:'Remote confirmed note'})
 assert.equal(result.ok,true)
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
 await toggle.press('Enter')
 await row.getByText('备注已在其他页面更新。你的未保存文字仍保留在上方。').waitFor()
 assert.equal(await field.inputValue(),'Local draft must survive')
 assert.equal(await row.getByRole('button',{name:'保存备注',exact:true}).isDisabled(),true)
 await row.getByRole('button',{name:'采用最新备注',exact:true}).click()
 assert.equal(await field.inputValue(),'Remote confirmed note')
}))

test('Profile original upload response loss retries same identity, shared library and reload',{timeout:60000},async()=>run(async page=>{
 await nav(page,'我的资料');await page.getByRole('textbox',{name:'教育背景',exact:true}).waitFor();const text='Synthetic manual profile '+crypto.randomUUID();await page.getByRole('textbox',{name:'教育背景',exact:true}).fill(text);await page.getByRole('button',{name:'确认并保存资料'}).click();await page.getByText('资料已保存。已有申请不会自动改写。').waitFor()
 const filename='synthetic-profile-'+crypto.randomUUID()+'.pdf',actions=[];let lose=true
 await page.route('**/api/documents',async route=>{if(route.request().method()!=='POST')return route.continue();actions.push(route.request().headers()['x-action-id']);if(lose){lose=false;await route.fetch();return route.abort('connectionreset')}return route.continue()})
 await page.locator('input[type=file]').setInputFiles({name:filename,mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nSynthetic QA only\n%%EOF')});await page.getByRole('button',{name:'上传并关联资料'}).click();await page.getByRole('button',{name:'重试同一请求',exact:true}).click();await page.locator('.profile-document-list').getByText(filename,{exact:true}).waitFor();assert.equal(actions.length,2);assert.equal(actions[0],actions[1]);const docs=(await request(page,'/documents')).data.filter(d=>d.filename===filename);assert.equal(docs.length,1);assert.equal(docs[0].profile_associated,true)
 await page.reload();await nav(page,'我的资料');assert.equal(await page.getByRole('textbox',{name:'教育背景',exact:true}).inputValue(),text);await page.locator('.profile-document-list').getByText(filename,{exact:true}).waitFor();await nav(page,'文档');const row=page.locator('.document-row').filter({hasText:filename});await row.getByText(/已关联我的资料/).waitFor()
}))

test('Profile reload freezes edits and application snapshot lists exact original associations',{timeout:45000},async()=>run(async page=>{
 await nav(page,'我的资料');await page.getByRole('textbox',{name:'教育背景',exact:true}).waitFor();let release;const gate=new Promise(r=>release=r);await page.route('**/api/profile',async route=>{if(route.request().method()==='GET'){await gate;await route.continue()}else await route.continue()});await page.getByRole('button',{name:'重新读取已保存版本'}).click();assert.equal(await page.getByRole('textbox',{name:'教育背景',exact:true}).isDisabled(),true);release();await page.getByRole('textbox',{name:'教育背景',exact:true}).waitFor();await page.unroute('**/api/profile');
 const applications=(await request(page,'/applications')).data
 if(!applications.length){const chat=(await request(page,'/chats','POST',{action_id:crypto.randomUUID(),title:'Synthetic snapshot regression'})).data;let view=(await request(page,`/chats/${chat.session_id}`)).data;await request(page,`/chats/${chat.session_id}/actions`,'POST',{action_id:crypto.randomUUID(),expected_context:view.context_revision,operation:'preparation',preparation_operation:'start',arguments:{source_url:'https://www.manchester.ac.uk/study/undergraduate/courses/2027/00558/bsc-computer-science-and-mathematics/',intake:'September 2027'}});view=(await request(page,`/chats/${chat.session_id}`)).data;const result=await request(page,`/chats/${chat.session_id}/actions`,'POST',{action_id:crypto.randomUUID(),expected_context:view.context_revision,operation:'preparation',preparation_operation:'save',arguments:{workflow_id:view.workflow_summary.workflow_id,workflow_revision:view.workflow_summary.workflow_revision}});assert.equal(result.ok,true);await page.reload()}
 await nav(page,'申请');await page.getByRole('combobox',{name:'选择申请',exact:true}).selectOption({index:1});await page.getByRole('button',{name:'预览将用于本申请的资料'}).click();await page.getByRole('heading',{name:'将关联的资料原件'}).waitFor();const profile=(await request(page,'/profile')).data;assert(profile.documents.length>0);for(const doc of profile.documents)await page.locator('.snapshot-review').getByText(new RegExp(doc.filename.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))).waitFor()
 await page.getByRole('button',{name:'确认使用这些资料'}).click();await page.waitForTimeout(500);const apps=(await request(page,'/applications')).data;const id=await page.getByRole('combobox',{name:'选择申请',exact:true}).inputValue();const detail=(await request(page,`/applications/${id}`)).data;assert(detail.profile_snapshot);assert.equal(detail.profile_snapshot.profile_version,profile.version);assert(apps.length>0)
}))

test('delayed profile snapshot cannot be accepted after application version changes',{timeout:45000},async()=>run(async page=>{
 await nav(page,'申请');await page.getByRole('combobox',{name:'选择申请',exact:true}).selectOption({index:1});await page.getByRole('button',{name:'预览将用于本申请的资料'}).waitFor();const id=await page.getByRole('combobox',{name:'选择申请',exact:true}).inputValue();const before=(await request(page,`/applications/${id}`)).data;let release,intercepted;const gate=new Promise(r=>release=r),started=new Promise(r=>intercepted=r)
 await page.route(`**/api/applications/${id}/profile-snapshot`,async route=>{const response=await route.fetch();const body=await response.json();intercepted();await gate;await route.fulfill({json:body})})
 await page.getByRole('button',{name:'预览将用于本申请的资料'}).click();await started
 await page.route(`**/api/applications/${id}`,route=>route.fulfill({json:{ok:true,data:{...before,application:{...before.application,version:before.application.version+1}}}}));const polled=page.waitForResponse(r=>r.url().endsWith(`/api/applications/${id}`));await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await polled;await page.waitForTimeout(100);release();await page.waitForTimeout(300);assert.equal(await page.getByRole('button',{name:'确认使用这些资料'}).count(),0)
}))

test('university breadth, funding classification and comparison use current catalogue', {timeout:45000},async()=>run(async page=>{
 await nav(page,'探索');await page.locator('.university-card').first().waitFor()
 assert((await page.locator('.university-card').count())>=50)
 await page.getByRole('button',{name:'项目与资助',exact:true}).click()
 await page.getByText('更多筛选',{exact:true}).click()
 await page.getByRole('combobox',{name:'资助提供方',exact:true}).selectOption('university')
 await page.getByRole('combobox',{name:'资助类型',exact:true}).selectOption('tuition_discount')
 assert((await page.locator('.opportunity-row').count())>=1)
 assert(await page.locator('.opportunity-row').filter({hasText:'全额资助（含生活费）'}).count()===0)
 await page.getByRole('combobox',{name:'资助提供方',exact:true}).selectOption('')
 await page.getByRole('combobox',{name:'资助类型',exact:true}).selectOption('')
 const rows=page.locator('.opportunity-row')
 await rows.nth(0).getByRole('button',{name:'加入对比',exact:true}).click()
 await rows.nth(1).getByRole('button',{name:'加入对比',exact:true}).click()
 const comparison=page.getByRole('region',{name:'项目对比'})
 const expandComparison=async()=>{await comparison.locator('summary').filter({hasText:/^展开详细对比/}).click();await comparison.getByRole('table').waitFor()}
 assert.equal(await comparison.getByRole('table').isVisible(),false)
 await expandComparison()
 assert.equal(await comparison.getByRole('columnheader').count(),3)
 await nav(page,'文档');await nav(page,'探索');await expandComparison();assert.equal(await comparison.getByRole('columnheader').count(),3)
 await page.evaluate(()=>sessionStorage.clear());await page.reload();await nav(page,'探索');await expandComparison();assert.equal(await comparison.getByRole('columnheader').count(),3)
 await page.getByRole('button',{name:'项目与资助',exact:true}).click()
 await comparison.getByRole('button',{name:'清空对比'}).click()
 assert.equal(await comparison.count(),0)
 await page.getByRole('textbox',{name:'搜索大学、项目、学科或资助'}).fill('University of Toronto')
 assert((await rows.count())>0)
 await rows.first().getByRole('button',{name:'查看详情'}).click()
 await page.getByRole('button',{name:'返回列表'}).click()
 assert.equal(await page.getByRole('textbox',{name:'搜索大学、项目、学科或资助'}).inputValue(),'University of Toronto')
}))

test('preference receipt submits the displayed proposal directly to the host', {timeout:45000},async()=>run(async page=>{
 const chat=(await request(page,'/chats','POST',{action_id:crypto.randomUUID(),title:'Synthetic preference UI'})).data
 const token='abcdef1234567890abcd',command=`confirm preference ${token}`
 let submitted=false
 // Presentation/dispatch fixture; persistence and consent are covered by backend graph tests.
 await page.route(`**/api/chats/${chat.session_id}`,async route=>{
  const response=await route.fetch(),body=await response.json()
  body.data.messages=[
   {id:'ui-user',role:'human',text:'Please remember Canada'},
   {id:'ui-proposal',role:'tool',name:'update_preferences',preference_review_status:submitted?'confirmed':'pending',text:JSON.stringify({ok:true,data:{saved:false,proposal:{token,operation:'update_preferences',patch:{destinations:['Canada']},expected_version:0,confirmation:command}}})},
   ...(submitted?[{id:'ui-receipt',role:'ai',text:'偏好已更新。'}]:[]),
  ]
  await route.fulfill({json:body})
 })
 await page.route(`**/api/chats/${chat.session_id}/actions`,async route=>{
  const body=route.request().postDataJSON()
  assert.equal(body.operation,'confirm_preference')
  assert.deepEqual(body.arguments,{token,proposal_message_id:'ui-proposal'})
  assert.equal(body.message,undefined)
  submitted=true
  await route.fulfill({json:{ok:true,data:{status:'confirmed',version:1}}})
 })
 await page.reload();await chooseChat(page,chat.session_id)
 const receipt=page.getByRole('region',{name:'确认偏好变更'})
 await receipt.getByText('Canada',{exact:true}).waitFor()
 assert.equal(await receipt.getByText(command,{exact:true}).count(),0)
 const refreshed=page.waitForResponse(r=>r.url().endsWith(`/chats/${chat.session_id}`)&&submitted)
 await receipt.getByRole('button',{name:'确认保存偏好'}).click()
 await refreshed
 assert.equal(submitted,true)
 await page.getByText('偏好已更新。',{exact:true}).waitFor()
 assert.equal(await page.getByRole('button',{name:'确认保存偏好'}).count(),0)
}))

test('programme opener sends a one-question reference and renders retained evidence', {timeout:60000},async()=>run(async page=>{
 const {data:catalogue}=await request(page,'/catalogue?limit=100')
 const item=catalogue.entries.find(row=>row.name==='MSc Advanced Computer Science'&&row.target.institution==='The University of Manchester')
 assert.ok(item)
 await nav(page,'探索')
 await page.getByRole('button',{name:'项目与资助',exact:true}).click()
 await page.getByRole('textbox',{name:'搜索大学、项目、学科或资助'}).fill(item.name)
 const row=page.locator('.opportunity-row').filter({has:page.getByRole('button',{name:chinese(item.name),exact:true})})
 await row.getByRole('button',{name:'查看详情'}).click()
 await page.getByRole('button',{name:'打开助手',exact:true}).click()
 const assistant=page.locator('#agent-chat-panel')
 const compose=assistant.getByRole('textbox',{name:'给小渡发送消息'})
 const dispatch=page.waitForRequest(req=>req.method()==='POST'&&/\/chats\/[^/]+\/actions$/.test(req.url()))
 await compose.fill('这个项目的要求是什么？')
 await assistant.getByRole('button',{name:'发送消息',exact:true}).click()
 const call=(await dispatch).postDataJSON()
 assert.deepEqual(call.catalogue_reference,{opportunity_id:item.opportunity_id,filters:{query:item.name}})
 const sources=assistant.getByText(/本次回答查阅的来源/).locator('..')
 await sources.locator('summary').click()
 await sources.getByText(/IELTS/).first().waitFor()
 await sources.getByText(/核对日期/).first().waitFor()
 await sources.getByText(/适用范围/).first().waitFor()
 assert.equal(await sources.getByRole('link',{name:'打开原始来源'}).first().getAttribute('href'),item.evidence[0].url)
 await assistant.getByRole('button',{name:'收起 小渡 助手',exact:true}).click()
 await page.getByRole('button',{name:'问小渡',exact:true}).click()
 const general=page.waitForRequest(req=>req.method()==='POST'&&/\/chats\/[^/]+\/actions$/.test(req.url()))
 await compose.fill('如何开始准备申请？')
 await assistant.getByRole('button',{name:'发送消息',exact:true}).click()
 assert.equal((await general).postDataJSON().catalogue_reference,undefined)
}))

test('chat catalogue write refreshes mounted discovery and confirmed preferences preserve a dirty profile', {timeout:60000,skip:process.env.JINGDONG_SCRIPTED_CHAT!=='1'},async()=>run(async page=>{
 const catalogue=(await request(page,'/catalogue?limit=100')).data.entries,saved=(await request(page,'/saved')).data
 const item=catalogue.find(e=>e.kind==='programme'&&!saved.some(s=>s.opportunity_id===e.opportunity_id))
 assert(item)
 const chat=(await request(page,'/chats','POST',{action_id:crypto.randomUUID(),title:'Synthetic real graph UI updates'})).data
 await page.reload();await nav(page,'探索');await page.getByRole('button',{name:'项目与资助',exact:true}).click()
 await page.getByRole('textbox',{name:'搜索大学、项目、学科或资助'}).fill(item.name)
 const row=page.locator('.opportunity-row').filter({has:page.getByRole('button',{name:chinese(item.name),exact:true})})
 await row.getByRole('button',{name:'收藏',exact:true}).waitFor()
 await chooseChat(page,chat.session_id)
 async function send(text){await page.getByRole('textbox',{name:'给小渡发送消息'}).fill(text);await page.getByRole('button',{name:'发送消息',exact:true}).click()}
 await send(`save catalogue ${item.opportunity_id} revision 0`)
 await row.getByRole('button',{name:'取消收藏',exact:true}).waitFor()
 assert((await request(page,'/saved')).data.some(s=>s.opportunity_id===item.opportunity_id))
 await nav(page,'我的资料')
 const subject=page.getByRole('combobox',{name:'意向专业',exact:true}),destinations=page.getByRole('list',{name:'已选目的地'})
 await subject.waitFor();const draft='Preserve manual subject '+crypto.randomUUID();await subject.fill(draft)
 const profile=(await request(page,'/profile')).data
 await send(`remember destinations Canada version ${profile.version}`)
 await page.getByRole('button',{name:'确认保存偏好',exact:true}).click()
 await page.getByRole('region',{name:'资料更新冲突'}).waitFor()
 assert.equal(await subject.inputValue(),draft)
 assert.equal(await page.getByRole('button',{name:'确认并保存资料',exact:true}).isDisabled(),true)
 await page.getByRole('button',{name:'保留我的修改并核对最新资料',exact:true}).click()
 await destinations.getByRole('button',{name:'移除Canada',exact:true}).waitFor();assert.equal(await subject.inputValue(),draft)
 await subject.click()
 await page.getByRole('button',{name:'手动保留意向专业',exact:true}).click()
 await page.getByRole('button',{name:'确认并保存资料',exact:true}).click()
 await page.getByText('资料已保存。已有申请不会自动改写。',{exact:true}).waitFor()
 const latest=(await request(page,'/profile')).data
 assert.equal(latest.fields.subject_goal,draft);assert.deepEqual(latest.fields.destinations,['Canada'])
 // With no manual changes, a later chat write refreshes visible fields directly.
 await send(`remember destinations Australia version ${latest.version}`)
 await page.getByRole('button',{name:'确认保存偏好',exact:true}).click()
 await destinations.getByRole('button',{name:'移除Australia',exact:true}).waitFor()
 assert.equal(await page.getByRole('region',{name:'资料更新冲突'}).count(),0)
}))
