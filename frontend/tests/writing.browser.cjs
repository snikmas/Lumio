const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const {test,before,after}=require('node:test')
const {chromium}=require('playwright')
const origin=process.env.JINGDONG_QA_URL
if(!origin||!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin))throw Error('Use an isolated fixture origin')
let browser
before(async()=>{browser=await chromium.launch({headless:true})})
after(async()=>{await browser?.close()})
async function run(fn){const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage();page.setDefaultTimeout(15000);try{const b=(await(await context.request.get(`${origin}/api/bootstrap`)).json()).data;assert.equal(b.mode,'fixture','Never run Writing tests against private/live data');await page.goto(origin);await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'写作',exact:true}).click();await page.getByRole('heading',{name:'写作',exact:true}).waitFor();await fn(page)}finally{await context.close()}}
async function request(page,path,method='GET',body){return page.evaluate(async({path,method,body})=>{const b=(await(await fetch('/api/bootstrap')).json()).data;const r=await fetch('/api'+path,{method,headers:{'X-CSRF-Token':b.csrf,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const e=await r.json();if(!r.ok||!e.ok)throw Error(JSON.stringify(e));return e.data},{path,method,body})}

test('Writing saves original, reviews local suggestion, accepts, exports and reopens retained versions',{timeout:60000},async()=>run(async page=>{
  const title='Synthetic writing '+crypto.randomUUID(),text='  My motivation comes from a real course.  \n\n\nI built a project and will verify its results.  '
  await page.getByRole('textbox',{name:'文稿标题',exact:true}).fill(title)
  await page.getByRole('textbox',{name:'文稿内容',exact:true}).fill(text)
  await page.getByRole('button',{name:'保存原稿',exact:true}).click()
  await page.getByRole('heading',{name:`${title} · v1`,exact:true}).waitFor()
  await page.getByRole('button',{name:'获取本地结构反馈与格式建议',exact:true}).click()
  const review=page.getByRole('region',{name:'本地反馈与建议预览'})
  await review.waitFor();assert.equal(await review.locator('.writing-comparison pre').first().textContent(),text)
  assert.equal(await review.locator('.writing-comparison pre').last().textContent(),'My motivation comes from a real course.\n\nI built a project and will verify its results.')
  await page.getByRole('button',{name:'接受格式建议并保存新版本',exact:true}).click()
  await page.getByRole('heading',{name:`${title} · v2`,exact:true}).waitFor()
  const saved=(await request(page,'/writing')).entries.find(item=>item.title===title)
  const detail=await request(page,`/writing/${saved.draft_id}`);assert.equal(detail.original.text,text);assert.equal(detail.proposal.feedback.model_used,false)
  for(const [name,expected]of[['导出原稿 TXT',text],['导出当前稿 TXT',detail.text]]){
    const event=page.waitForEvent('download');await page.getByRole('link',{name,exact:true}).click();const download=await event;assert.equal(await fs.readFile(await download.path(),'utf8'),expected)
  }
  await page.reload();await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'写作',exact:true}).click()
  await page.getByRole('button',{name:`${title} · v2`,exact:true}).click()
  await page.getByRole('heading',{name:`${title} · v2`,exact:true}).waitFor()
  await page.getByRole('combobox',{name:'查看历史版本',exact:true}).selectOption('1')
  await page.getByRole('heading',{name:'历史版本 v1 · 只读',exact:true}).waitFor();assert.equal(await page.locator('.writing-history pre').textContent(),text)
  await page.getByRole('combobox',{name:'查看历史版本',exact:true}).selectOption('2')
  await page.getByRole('heading',{name:'历史版本 v2 · 只读',exact:true}).waitFor();assert.equal(await page.locator('.writing-history pre').textContent(),detail.text)
}))

test('Writing conflict preserves editor, prevents stale acceptance and allows rejection after review',{timeout:60000},async()=>run(async page=>{
  const title='Synthetic stale writing '+crypto.randomUUID(),text='  Original true account.  ',corrected='Corrected true account from another tab.'
  await page.getByRole('textbox',{name:'文稿标题',exact:true}).fill(title);await page.getByRole('textbox',{name:'文稿内容',exact:true}).fill(text)
  await page.getByRole('button',{name:'保存原稿',exact:true}).click();await page.getByRole('heading',{name:`${title} · v1`,exact:true}).waitFor()
  await page.getByRole('button',{name:'获取本地结构反馈与格式建议',exact:true}).click();await page.getByRole('region',{name:'本地反馈与建议预览'}).waitFor()
  const saved=(await request(page,'/writing')).entries.find(item=>item.title===title)
  await request(page,`/writing/${saved.draft_id}`,'PUT',{action_id:crypto.randomUUID(),expected_version:1,text:corrected})
  await page.getByRole('button',{name:'接受格式建议并保存新版本',exact:true}).click()
  await page.getByRole('button',{name:'读取最新保存稿，保留编辑文字',exact:true}).waitFor()
  assert.equal(await page.getByRole('textbox',{name:'文稿内容',exact:true}).inputValue(),text)
  assert.equal((await request(page,`/writing/${saved.draft_id}`)).text,corrected)
  await page.getByRole('button',{name:'读取最新保存稿，保留编辑文字',exact:true}).click();await page.getByRole('heading',{name:`${title} · v2`,exact:true}).waitFor()
  assert.equal(await page.getByRole('textbox',{name:'文稿内容',exact:true}).inputValue(),text)
  await page.getByRole('button',{name:'使用已读取的保存稿',exact:true}).click();assert.equal(await page.getByRole('textbox',{name:'文稿内容',exact:true}).inputValue(),corrected)
  await page.getByRole('button',{name:'获取本地结构反馈与格式建议',exact:true}).click()
  await page.getByText('没有可自动整理的格式变化。可依据自查问题手动修订。',{exact:true}).waitFor()
  assert.equal(await page.getByRole('button',{name:'接受格式建议并保存新版本',exact:true}).isDisabled(),true)
  await page.getByRole('button',{name:'拒绝这份建议',exact:true}).click();await page.getByText('这份建议已拒绝，文稿保持原样。',{exact:true}).waitFor()
  const retained=await request(page,`/writing/${saved.draft_id}`);assert.equal(retained.version,2);assert.equal(retained.text,corrected);assert.equal(retained.original.text,text)
}))

test('Writing unsaved edits require an explicit navigation discard',{timeout:45000},async()=>run(async page=>{
  await page.getByRole('textbox',{name:'文稿标题',exact:true}).fill('Synthetic uncommitted draft')
  await page.getByRole('textbox',{name:'文稿内容',exact:true}).fill('Keep these unsaved true words.')
  page.once('dialog',dialog=>dialog.dismiss())
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'首页',exact:true}).click()
  assert.equal(await page.getByRole('textbox',{name:'文稿内容',exact:true}).inputValue(),'Keep these unsaved true words.')
  page.once('dialog',dialog=>dialog.accept())
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'首页',exact:true}).click()
  await page.getByRole('textbox',{name:'文稿内容',exact:true}).waitFor({state:'detached'})
}))


test('Writing ignores an older next-page response after returning to page zero',{timeout:60000},async()=>run(async page=>{
  const prefix='Synthetic pagination '+crypto.randomUUID()
  for(let i=0;i<21;i++)await request(page,'/writing','POST',{action_id:crypto.randomUUID(),title:`${prefix} ${i}`,text:'Synthetic pagination draft.'})
  await page.reload();await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'写作',exact:true}).click()
  const list=page.getByRole('region',{name:'本地文稿'})
  await list.getByRole('button',{name:`${prefix} 20 · v1`,exact:true}).waitFor()
  let release,started,delivered
  const held=new Promise(resolve=>release=resolve),intercepted=new Promise(resolve=>started=resolve),completed=new Promise(resolve=>delivered=resolve)
  await page.route('**/api/writing?limit=20&offset=20',async route=>{
    const response=await route.fetch();started();await held;await route.fulfill({response});delivered()
  })
  try{
    await list.getByRole('button',{name:'下一页',exact:true}).click();await intercepted
    const newest=`${prefix} newest`
    await request(page,'/writing','POST',{action_id:crypto.randomUUID(),title:newest,text:'Newest real saved draft.'})
    await list.getByRole('button',{name:'上一页',exact:true}).click()
    await list.getByRole('button',{name:`${newest} · v1`,exact:true}).waitFor()
    release();await completed
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    assert.equal(await list.getByRole('button',{name:'上一页',exact:true}).isDisabled(),true)
    assert.equal(await list.getByRole('button',{name:`${newest} · v1`,exact:true}).count(),1)
    const expected=(await request(page,'/writing?limit=20&offset=0')).entries.map(item=>`${item.title} · v${item.version}`)
    assert.deepEqual(await list.locator('ul button').allTextContents(),expected)
  }finally{release();await page.unroute('**/api/writing?limit=20&offset=20')}
}))
