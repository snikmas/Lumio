const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const root = path.resolve(__dirname, '..')
const id='808e5d54-6fa8-4d97-ab10-000000000001'
const date='2026-12-12T00:00:00+00:00'
const bundle=browserBundle(`
  const React=require('react'),{createRoot}=require('react-dom/client')
  const Writing=require('../components/writing-workspace.tsx').default
  const {useWorkspaceNavigation}=require('../lib/use-workspace-navigation.ts')
  function App(){
    const [visible,show]=React.useState(true),[busy,setBusy]=React.useState(false),[uncertain,setUncertain]=React.useState(false)
    const navigation=useWorkspaceNavigation(null,()=>{})
    const running=React.useRef(false)
    const workspace={busy,uncertain,execute:async task=>{
      if(running.current)return false
      running.current=true;setBusy(true)
      try{await task();setUncertain(false);return true}
      catch(error){window.lastSaveError=error.message;setUncertain(['outcome_unknown','connection_failed'].includes(error.code));return false}
      finally{running.current=false;setBusy(false)}
    }}
    return React.createElement(React.Fragment,null,
      React.createElement('button',{onClick:()=>show(false)},'Force leave'),
      React.createElement('button',{onClick:()=>navigation.navigate('首页')},'Home'),
      React.createElement('button',{onClick:()=>navigation.navigate('我的资料')},'Profile'),
      visible&&navigation.page==='写作'?React.createElement(Writing,{workspace,draftId:navigation.writingDraftId,onDraftChange:navigation.rememberWritingDraft,onDirtyChange:navigation.onWritingDirtyChange,onAsk:()=>{}}):React.createElement('p',null,'Editor unmounted'))
  }
  createRoot(document.getElementById('root')).render(React.createElement(App))
`,path.join(root,'tests/writing-save-reliability-entry.cjs'))
async function scenario(run,{failure=null,newDraft=false,hold=false}={}){
  const browser=await chromium.launch({headless:true})
  let enter,release
  const entered=new Promise(resolve=>{enter=resolve}),gate=new Promise(resolve=>{release=resolve})
  const state={writes:[],draft:{draft_id:id,title:'Original draft',text:'Original text',version:1,versions:[{version:1,kind:'original',created_at:date,proposal_id:null}],proposal:null,brief:null,brief_version:0}}
  try{
    const page=await browser.newPage({serviceWorkers:'block'})
    page.setDefaultTimeout(6000)
    const errors=[];page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url()),p=url.pathname
      assert.equal(url.origin,'https://writing-save-fixture.invalid')
      const ok=data=>route.fulfill({json:{ok:true,data}})
      if(p==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div>'})
      if(p==='/illustrations/workspace-reading-room.webp'&&request.method()==='GET'){
        return route.fulfill({path:path.join(root,'public',p),contentType:'image/webp'})
      }
      if(p==='/api/bootstrap')return ok({csrf:'synthetic',route:'fixture',mode:'fixture'})
      if(p==='/api/assessments')return ok({entries:[],total_count:0,next_offset:null})
      if(p==='/api/writing'&&request.method()==='GET')return ok({entries:newDraft?[]:[{draft_id:id,title:state.draft.title,version:state.draft.version}],total_count:newDraft?0:1,next_offset:null})
      if(p===`/api/writing/${id}`&&request.method()==='GET')return ok(state.draft)
      if((p==='/api/writing'&&request.method()==='POST')||(p===`/api/writing/${id}`&&request.method()==='PUT')){
        const body=request.postDataJSON();state.writes.push({p,body});enter()
        if(hold)await gate
        if(failure==='lost')return route.abort('connectionreset')
        if(failure)return route.fulfill({status:409,json:{ok:false,error:{code:failure==='conflict'?'writing_conflict':'writing_storage_error',message:'Synthetic save rejected'}}})
        state.draft={...state.draft,title:body.title||state.draft.title,text:body.text,rich_text:body.rich_text,version:newDraft?1:state.draft.version+1}
        return ok(state.draft)
      }
      assert.fail(`Unexpected request ${request.method()} ${p}`)
    })
    await page.goto(`https://writing-save-fixture.invalid/#writing${newDraft?'':'/'+id}`)
    await page.addStyleTag({content:bundle.css});await page.addScriptTag({content:bundle.script})
    await run(page,state,{entered,release})
    assert.deepEqual(errors,[])
  }finally{release();await browser.close()}
}
const button=(page,name)=>page.getByRole('button',{name,exact:true})
for(const failure of ['rejected','lost','conflict'])test(`failed ${failure} save retains the editor when Drafts navigation is requested`,async()=>{
  await scenario(async(page,state)=>{
    const editor=page.getByRole('textbox',{name:'Draft content',exact:true})
    await editor.fill('Important unsaved words')
    await button(page,'Drafts').click()
    await page.getByRole('alert').filter({hasText:'Your save was not confirmed'}).waitFor()
    assert.equal(await editor.textContent(),'Important unsaved words')
    assert.equal(await page.getByRole('heading',{name:'Your writing',exact:true}).count(),0)
    assert.equal(state.writes.length,1)
    assert.equal(state.draft.text,'Original text')
  },{failure})
})

test('confirmed save permits Drafts navigation with the latest text persisted',async()=>{
  await scenario(async(page,state)=>{
    await page.getByRole('textbox',{name:'Draft content',exact:true}).fill('Latest confirmed words')
    await button(page,'Drafts').click()
    await page.getByRole('heading',{name:'Your writing',exact:true}).waitFor()
    assert.equal(state.draft.text,'Latest confirmed words')
    assert.equal(state.writes.length,1)
  })
})

for(const inFlight of [true,false])test(`new-draft unmount ${inFlight?'joins an in-flight autosave':'flushes the autosave window'} without duplicate creation`,async()=>{
  await scenario(async(page,state,{entered,release})=>{
    await page.getByRole('heading',{name:'Start your first draft'}).waitFor()
    assert.equal(await page.getByRole('searchbox').count(),0)
    assert.equal(await button(page,'New draft').count(),1)
    await button(page,'New draft').click()
    await page.getByRole('textbox',{name:'Draft title',exact:true}).fill('New synthetic draft')
    await page.getByRole('textbox',{name:'Draft content',exact:true}).fill('Keep this single saved draft')
    if(inFlight)await entered
    await button(page,'Force leave').click()
    await page.getByText('Editor unmounted',{exact:true}).waitFor()
    await entered
    assert.equal(state.writes.length,1)
    const response=page.waitForResponse(response=>response.url().endsWith('/api/writing')&&response.request().method()==='POST')
    release()
    await page.waitForFunction(()=>window.lastSaveError===undefined)
    // Wait for the held response to settle before checking for a second POST.
    await response
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    assert.equal(state.writes.length,1)
    assert.equal(state.draft.text,'Keep this single saved draft')
  },{newDraft:true,hold:true})
})

test('outer Home and Profile navigation asks before unmounting a conflicted writing editor',async()=>{
  await scenario(async page=>{
    const editor=page.getByRole('textbox',{name:'Draft content',exact:true})
    await editor.fill('Keep conflicted writing')
    await button(page,'Drafts').click()
    await page.getByRole('alert').filter({hasText:'Your save was not confirmed'}).waitFor()
    const prompts=[]
    page.on('dialog',async dialog=>{prompts.push(dialog.message());await dialog.dismiss()})
    for(const destination of ['Home','Profile']){
      await button(page,destination).click()
      assert.equal(await editor.textContent(),'Keep conflicted writing')
      assert.match(new URL(page.url()).hash,/^#writing/)
    }
    assert.equal(prompts.length,2)
    assert(prompts.every(prompt=>/unsaved/i.test(prompt)))
  },{failure:'conflict'})
})
