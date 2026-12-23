const assert=require('node:assert/strict')
const {test}=require('node:test')
const path=require('node:path')
const {chromium}=require('playwright')
const {browserBundle}=require('./component-loader.cjs')
const root=path.resolve(__dirname,'..')
const id='808e5d54-6fa8-4d97-ab10-000000000001'
const bundle=browserBundle(`
  const React=require('react'),{createRoot}=require('react-dom/client')
  const Writing=require('../components/writing-workspace.tsx').default
  const Review=require('../components/pen-review.tsx').default
  function App(){const [busy,setBusy]=React.useState(false),[draftId,setDraftId]=React.useState(null)
    const w={busy,uncertain:false,execute:async task=>{setBusy(true);try{await task();return true}finally{setBusy(false)}}}
    return window.reviewView?React.createElement(Review,{onWriting:()=>{}}):React.createElement(Writing,{workspace:w,draftId,onDraftChange:setDraftId,onAsk:()=>{},focusMode:false,onFocusModeChange:()=>{}})
  }
  createRoot(document.getElementById('root')).render(React.createElement(App))
`,path.join(root,'tests/writing-design-details-entry.cjs'),{overrides:{
  [path.join(root,'components/assessment-panel.tsx')]:`exports.AssessmentPanel=()=>null`,
}})
const tokens='*{box-sizing:border-box}body{margin:0} :root{--surface:#fffcf5;--paper:#f9f5eb;--ink:#352d24;--ink2:#63584e;--ink3:#75695d;--line:#ded5c6;--line2:#cabba7;--olive:#68512b;--olive-deep:#68512b;--olive-wash:#f4e4c4;--display-font:Georgia} button,input,select{font:inherit}.page-content{padding:16px} .sr-only{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}'
async function scenario(run,{width=390,language='en',review=false}={}){
  const browser=await chromium.launch({headless:true})
  try{
    const page=await browser.newPage({viewport:{width,height:900}}),errors=[]
    page.on('pageerror',error=>errors.push(error.message));page.setDefaultTimeout(6000)
    let saved=null
    await page.route('**/*',route=>{
      const req=route.request(),p=new URL(req.url()).pathname
      const ok=data=>route.fulfill({json:{ok:true,data}})
      if(p==='/')return route.fulfill({contentType:'text/html',body:`<html lang="${language}"><div id="root"></div></html>`})
      if(p==='/api/bootstrap')return ok({csrf:'fixture',route:'fixture',mode:'fixture'})
      if(p==='/api/saved')return ok([])
      if(p==='/api/writing'&&req.method()==='GET')return ok({entries:saved?[{draft_id:id,title:saved.title,version:saved.version}]:[],total_count:saved?1:0,next_offset:null})
      if(p==='/api/writing'&&req.method()==='POST'){
        const body=req.postDataJSON();saved={...body,draft_id:id,version:1,versions:[{version:1,kind:'original',created_at:'2026-12-20T00:00:00Z',proposal_id:null}],proposal:null,brief:null,brief_version:0}
        return ok(saved)
      }
      if(p==='/api/profile')return ok({version:1,fields:{education:'',background:'',degree_goal:null,subject_goal:'',destinations:[],intake_goal:'',study_preferences:'',budget:null},documents:[]})
      return route.fulfill({status:204,body:''})
    })
    await page.goto('https://writing-details.invalid/')
    await page.evaluate(({language,review})=>{localStorage.setItem('lumio-language',language);window.reviewView=review},{language,review})
    await page.addStyleTag({content:tokens+bundle.css});await page.addScriptTag({content:bundle.script})
    await run(page)
    assert.deepEqual(errors,[])
  }finally{await browser.close()}
}
for(const language of ['en','zh-CN'])for(const width of [320,390,1440])test(`first autosave preserves the editor rectangle and drafts access at ${width}px in ${language}`,async()=>scenario(async page=>{
  const en=language==='en',editor=page.getByRole('textbox',{name:en?'Draft content':'文稿内容',exact:true})
  await editor.fill(en?'My first sentence':'我的第一句话')
  const before=await editor.boundingBox()
  await page.getByTestId('writing-draft-meta').filter({hasText:en?'Version 1':'版本 1'}).waitFor()
  const after=await editor.boundingBox()
  assert.equal(after.x,before.x);assert.equal(after.y,before.y);assert.equal(after.width,before.width)
  assert.equal(await editor.textContent(),en?'My first sentence':'我的第一句话')
  assert.equal(await editor.evaluate(el=>el===document.activeElement),true)
  const history=page.getByRole('group',{name:en?'Edit history':'编辑历史',exact:true})
  const [undo,redo]=await history.locator('button').all()
  const a=await undo.boundingBox(),b=await redo.boundingBox();assert.equal(a.y,b.y)
  assert(a.width>=44&&a.height>=44&&b.width>=44&&b.height>=44)
  await page.getByText(en?'More':'更多',{exact:true}).click()
  await page.getByRole('button',{name:en?'My drafts':'我的文稿',exact:true}).click()
  const drafts=page.getByRole('region',{name:en?'Drafts':'文稿',exact:true})
  await drafts.getByRole('button',{name:/My first sentence|我的第一句话/}).waitFor()
  assert.equal(await editor.count(),0)
  assert.equal(await page.getByRole('dialog').count(),0)
},{width,language}))
test('More closes on Escape, outside pointer and focus exit without stealing editor focus',async()=>scenario(async page=>{
  const more=page.getByText('More',{exact:true}),details=more.locator('..'),editor=page.getByRole('textbox',{name:'Draft content'})
  await more.click();await more.press('Escape');assert.equal(await details.getAttribute('open'),null);assert.equal(await more.evaluate(el=>el===document.activeElement),true)
  await more.click();await editor.click();assert.equal(await details.getAttribute('open'),null);assert.equal(await editor.evaluate(el=>el===document.activeElement),true)
  await more.click();await page.getByRole('button',{name:'My drafts',exact:true}).focus();await editor.focus();assert.equal(await details.getAttribute('open'),null)
}))
test('shortcut hints remain readable when the pointer moves onto them',async()=>scenario(async page=>{
  const bold=page.getByRole('button',{name:'Bold',exact:true})
  await bold.hover()
  const hint=page.getByRole('tooltip').filter({hasText:'Ctrl+B'})
  await hint.waitFor()
  const box=await hint.boundingBox()
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2,{steps:20})
  assert.ok(await hint.isVisible())
  await page.mouse.move(0,0)
  await hint.waitFor({state:'hidden'})
}))
test('formatting shortcuts appear on keyboard focus, dismiss with Escape and preserve selected text',async()=>scenario(async page=>{
  const editor=page.getByRole('textbox',{name:'Draft content'});await editor.fill('Selected writing')
  await editor.evaluate(el=>{const range=document.createRange();range.selectNodeContents(el);const selection=document.getSelection();selection.removeAllRanges();selection.addRange(range)})
  const bold=page.getByRole('button',{name:'Bold',exact:true});await bold.focus()
  await page.getByRole('tooltip').filter({hasText:'Ctrl+B'}).waitFor();await bold.press('Escape');assert.equal(await page.getByRole('tooltip').count(),0)
  await bold.press('Enter');await editor.locator('b,strong').waitFor()
  await page.getByRole('combobox',{name:'Paragraph style'}).selectOption('heading1');await editor.locator('h1').waitFor()
}))
for(const language of ['en','zh-CN'])test(`Review identifies examples before its perspectives in ${language}`,async()=>scenario(async page=>{
  const en=language==='en',note=page.getByText(en?'Example guidance · these perspectives have not reviewed your profile.':'示例建议 · 以下视角尚未审阅你的资料。',{exact:true})
  const tabs=page.getByRole('tablist',{name:en?'Review perspectives':'审阅视角'})
  assert((await note.boundingBox()).y<(await tabs.boundingBox()).y)
  await page.getByText(en?'You approve what you share before each review.':'每次审阅前，由你确认分享的内容。',{exact:true}).waitFor()
  await page.getByText(en?'0 of 8 core facts · Original files excluded':'基本资料 0 / 8 项 · 不含原始文件',{exact:true}).waitFor()
},{language,review:true}))

for(const language of ['en','zh-CN'])test(`the compact prompt target opens from its edge and fields have visible boundaries in ${language}`,async()=>scenario(async page=>{
  const en=language==='en',button=page.getByRole('button',{name:en?'Add a prompt':'添加写作要求',exact:true})
  const rect=await button.boundingBox();assert(rect.height>=44)
  await button.click({position:{x:rect.width-2,y:rect.height-2}})
  const dialog=page.getByRole('dialog',{name:en?'Add a prompt':'添加写作要求',exact:true})
  const prompt=dialog.getByRole('textbox',{name:en?'Exact official prompt':'官方题目原文',exact:true})
  await prompt.waitFor()
  assert.equal(await prompt.evaluate(el=>getComputedStyle(el).borderTopColor),'rgb(139, 123, 109)')
  await dialog.getByRole('textbox',{name:en?'Draft title':'文稿标题',exact:true}).waitFor()
},{language}))
test('More retains its actions while the first autosave finishes',async()=>scenario(async page=>{
  await page.getByRole('textbox',{name:'Draft content'}).fill('First saved thought')
  const more=page.getByText('More',{exact:true}),details=more.locator('..')
  await more.click();const before=await details.innerText()
  await page.getByTestId('writing-draft-meta').filter({hasText:'Version 1'}).waitFor()
  assert.notEqual(await details.getAttribute('open'),null)
  assert.equal(await details.innerText(),before)
}))
