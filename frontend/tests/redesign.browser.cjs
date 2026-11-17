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
async function request(page,path,method='GET',body){return page.evaluate(async({path,method,body})=>{const b=await(await fetch('/api/bootstrap')).json();const r=await fetch('/api'+path,{method,headers:{'X-CSRF-Token':b.data.csrf,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,...await r.json()}},{path,method,body})}

test('maintained catalogue boundaries, notes, filter return and refresh persist', {timeout:45000},async()=>run(async page=>{
 await nav(page,'探索');await page.locator('.opportunity-row').first().waitFor();assert.equal(await page.getByRole('button',{name:'开始准备',exact:true}).isDisabled(),true)
 await page.getByRole('textbox',{name:'搜索大学、项目、学科或资助'}).fill('not-covered-university');await page.getByRole('heading',{name:'已覆盖目录中没有匹配结果'}).waitFor();await page.getByRole('button',{name:'清除筛选'}).click()
 const row=page.locator('.opportunity-row').filter({hasText:'MSc Advanced Computer Science'});if(await row.getByRole('button',{name:'收藏',exact:true}).count())await row.getByRole('button',{name:'收藏',exact:true}).click();await row.getByRole('button',{name:'取消收藏',exact:true}).waitFor()
 await row.getByRole('button',{name:'查看详情'}).click();await page.getByRole('heading',{name:'费用与预算边界'}).waitFor();await page.getByRole('button',{name:'返回列表'}).click()
 await nav(page,'收藏');const note='Synthetic shortlist note '+crypto.randomUUID();await page.getByRole('textbox',{name:'个人备注'}).first().fill(note);await page.getByRole('button',{name:'保存备注'}).first().click();await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='保存备注'&&b.disabled));await page.reload();await nav(page,'收藏');assert.equal(await page.getByRole('textbox',{name:'个人备注'}).first().inputValue(),note)
}))

test('unsaved note survives a remote revision and requires explicit conflict choice',{timeout:45000},async()=>run(async page=>{
 await nav(page,'收藏');const field=page.getByRole('textbox',{name:'个人备注'}).first();await field.waitFor();await field.fill('Local draft must survive')
 const saved=(await request(page,'/saved')).data[0];const result=await request(page,`/saved/${saved.opportunity_id}/note`,'PUT',{action_id:crypto.randomUUID(),expected_revision:saved.revision,note:'Remote confirmed note'});assert.equal(result.ok,true)
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.getByText('备注已在其他页面更新。你的未保存文字仍保留在上方。').waitFor();assert.equal(await field.inputValue(),'Local draft must survive');assert.equal(await page.getByRole('button',{name:'保存备注'}).first().isDisabled(),true);await page.getByRole('button',{name:'采用最新备注'}).click();assert.equal(await field.inputValue(),'Remote confirmed note')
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
 await nav(page,'申请');await page.getByRole('combobox',{name:'选择申请',exact:true}).selectOption({index:1});await page.getByRole('button',{name:'预览个人资料快照'}).click();await page.getByRole('heading',{name:'将关联的资料原件'}).waitFor();const profile=(await request(page,'/profile')).data;assert(profile.documents.length>0);for(const doc of profile.documents)await page.locator('.snapshot-review').getByText(new RegExp(doc.filename.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))).waitFor()
 await page.getByRole('button',{name:'确认应用这份资料快照'}).click();await page.waitForTimeout(500);const apps=(await request(page,'/applications')).data;const id=await page.getByRole('combobox',{name:'选择申请',exact:true}).inputValue();const detail=(await request(page,`/applications/${id}`)).data;assert(detail.profile_snapshot);assert.equal(detail.profile_snapshot.profile_version,profile.version);assert(apps.length>0)
}))

test('delayed profile snapshot cannot be accepted after application version changes',{timeout:45000},async()=>run(async page=>{
 await nav(page,'申请');await page.getByRole('combobox',{name:'选择申请',exact:true}).selectOption({index:1});await page.getByRole('button',{name:'预览个人资料快照'}).waitFor();const id=await page.getByRole('combobox',{name:'选择申请',exact:true}).inputValue();const before=(await request(page,`/applications/${id}`)).data;let release,intercepted;const gate=new Promise(r=>release=r),started=new Promise(r=>intercepted=r)
 await page.route(`**/api/applications/${id}/profile-snapshot`,async route=>{const response=await route.fetch();const body=await response.json();intercepted();await gate;await route.fulfill({json:body})})
 await page.getByRole('button',{name:'预览个人资料快照'}).click();await started
 await page.route(`**/api/applications/${id}`,route=>route.fulfill({json:{ok:true,data:{...before,application:{...before.application,version:before.application.version+1}}}}));const polled=page.waitForResponse(r=>r.url().endsWith(`/api/applications/${id}`));await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await polled;await page.waitForTimeout(100);release();await page.waitForTimeout(300);assert.equal(await page.getByRole('button',{name:'确认应用这份资料快照'}).count(),0)
}))
