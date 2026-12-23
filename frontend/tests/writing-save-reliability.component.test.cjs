const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const root = path.resolve(__dirname, '..')
const {workspaceFixture}=require('./navigation-catalogue-fixture.cjs')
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
      visible&&navigation.page==='写作'?React.createElement(Writing,{workspace,draftId:navigation.writingDraftId,onDraftChange:navigation.rememberWritingDraft,onDirtyChange:navigation.onWritingDirtyChange,leaveIntent:navigation.writingLeaveIntent,onAsk:()=>{}}):React.createElement('p',null,'Editor unmounted'))
  }
  createRoot(document.getElementById('root')).render(React.createElement(App))
`,path.join(root,'tests/writing-save-reliability-entry.cjs'))
const realBundle=browserBundle(`
  const React=require('react'),{createRoot}=require('react-dom/client')
  const Writing=require('../components/writing-workspace.tsx').default
  const {useWorkspace}=require('../lib/use-workspace.ts')
  const {useWorkspaceNavigation}=require('../lib/use-workspace-navigation.ts')
  function App(){
    const w=useWorkspace(),navigation=useWorkspaceNavigation(null,()=>{})
    window.workspace=w
    window.startOther=()=>{window.otherWork=w.execute(()=>new Promise(resolve=>{window.finishOther=resolve}),'assistant')}
    return React.createElement(React.Fragment,null,
      React.createElement('button',{onClick:()=>navigation.navigate('首页')},'Home'),
      navigation.page==='写作'?React.createElement(Writing,{workspace:w,draftId:navigation.writingDraftId,
        onDraftChange:navigation.rememberWritingDraft,onDirtyChange:navigation.onWritingDirtyChange,
        leaveIntent:navigation.writingLeaveIntent,onAsk:()=>{}}):React.createElement('p',null,'Editor unmounted'))
  }
  createRoot(document.getElementById('root')).render(React.createElement(App))
`,path.join(root,'tests/writing-real-workspace-entry.cjs'))
async function scenario(run,{failure=null,newDraft=false,catalogue=false,hold=false,brief=null,realWorkspace=false,language='en'}={}){
  const browser=await chromium.launch({headless:true})
  let enter,release
  const entered=new Promise(resolve=>{enter=resolve}),gate=new Promise(resolve=>{release=resolve})
  const fixture=workspaceFixture()
  const state={failure,offsets:[],exports:[],libraryExports:[],revisions:new Map([[1,'Original text']]),writes:[],draft:{draft_id:id,title:'Original draft',text:'Original text',version:1,versions:[{version:1,kind:'original',created_at:date,proposal_id:null}],proposal:null,brief,brief_version:brief?1:0}}
  try{
    const page=await browser.newPage({serviceWorkers:'block'})
    page.setDefaultTimeout(6000)
    const errors=[];page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url()),p=url.pathname
      assert.equal(url.origin,'https://writing-save-fixture.invalid')
      const ok=data=>route.fulfill({json:{ok:true,data}})
      if(p==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html lang="${language}"><div id="root"></div></html>`})
      if(p==='/illustrations/workspace-reading-room.webp'&&request.method()==='GET'){
        return route.fulfill({path:path.join(root,'public',p),contentType:'image/webp'})
      }
      if(p==='/api/bootstrap')return ok({csrf:'synthetic',route:'fixture',mode:'fixture'})
      if(p==='/api/saved'&&request.method()==='GET'&&!realWorkspace)return ok([])
      if(p==='/api/assessments')return ok({entries:[],total_count:0,next_offset:null})
      if(p==='/api/writing'&&request.method()==='GET'){
        const entries=newDraft?[]:[{draft_id:id,title:state.draft.title,version:state.draft.version}]
        if(catalogue){
          const earlier=Array.from({length:40},(_,index)=>({
            draft_id:id.slice(0,-2)+String(index+10),title:'Earlier essay '+(index+1),version:1,
          }))
          entries.unshift(...earlier)
        }
        const offset=Number(url.searchParams.get('offset'))
        const end=offset+Number(url.searchParams.get('limit')||20)
        state.offsets.push(offset)
        if(state.failure==='listing'&&offset===20){
          return route.fulfill({status:503,json:{ok:false,error:{code:'writing_storage_error',message:'Synthetic listing failed'}}})
        }
        return ok({entries:entries.slice(offset,end),total_count:entries.length,next_offset:end<entries.length?end:null})
      }
      if(p===`/api/writing/${id}`&&request.method()==='GET')return ok(state.draft)
      if(p===`/api/writing/${id}/export`){
        const version=Number(url.searchParams.get('version'));state.exports.push(version)
        return route.fulfill({contentType:'text/plain',body:state.revisions.get(version)})
      }
      if(p===`/api/writing/${id}/library`){
        const body=request.postDataJSON();state.libraryExports.push({body,text:state.revisions.get(body.version)})
        return ok({entry_type:'export',document_id:'synthetic-export',filename:'Synthetic.txt',kind:'other',size:20,version:1,display_name:null,metadata_version:1,draft_id:id,draft_version:body.version,format:body.format})
      }
      if((p==='/api/writing'&&request.method()==='POST')||(p===`/api/writing/${id}`&&request.method()==='PUT')){
        const body=request.postDataJSON();state.writes.push({p,body});enter()
        if(hold)await gate
        if(state.failure==='lost')return route.abort('connectionreset')
        if(state.failure)return route.fulfill({status:409,json:{ok:false,error:{code:state.failure==='conflict'?'writing_conflict':'writing_storage_error',message:'Synthetic save rejected'}}})
        state.draft={...state.draft,title:body.title||state.draft.title,text:body.text,rich_text:body.rich_text,version:p==='/api/writing'?1:state.draft.version+1}
        state.draft.versions=[{version:state.draft.version,kind:'manual',created_at:date,proposal_id:null},...state.draft.versions.filter(item=>item.version!==state.draft.version)]
        state.revisions.set(state.draft.version,state.draft.text)
        return ok(state.draft)
      }
      if(realWorkspace)return fixture.handle(route)
      assert.fail(`Unexpected request ${request.method()} ${p}`)
    })
    await page.goto(`https://writing-save-fixture.invalid/#writing${newDraft||catalogue?'':'/'+id}`)
    const selected=realWorkspace?realBundle:bundle
    await page.addStyleTag({content:selected.css});await page.addScriptTag({content:selected.script})
    if(realWorkspace)await page.waitForFunction(()=>window.workspace?.recordsLoaded&&!window.workspace.busy)
    await run(page,state,{entered,release})
    assert.deepEqual(errors,[])
    assert.deepEqual(fixture.unexpected,[])
  }finally{release();await browser.close()}
}
const button=(page,name)=>page.getByRole('button',{name,exact:true})
for(const language of ['en','zh-CN'])test(`draft search covers every page and opens the matching editor in ${language}`,async()=>{
  const en=language==='en'
  await scenario(async(page,state)=>{
    await page.setViewportSize({width:en?1440:390,height:850})
    const search=page.getByRole('searchbox',{name:en?'Search drafts':'搜索文稿'})
    const editor=page.getByRole('textbox',{name:en?'Draft content':'文稿内容',exact:true})
    const open=button(page,en?'Open draft: Original draft':'打开文稿: Original draft')
    await search.waitFor()
    assert.deepEqual(state.offsets,[0,20,40])
    assert.equal(await editor.count(),0)
    assert.equal(await open.count(),0)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await button(page,en?'Next page':'下一页').click()
    await page.getByText('Earlier essay 21',{exact:true}).waitFor()
    await search.fill('unmatched title')
    await page.getByText(en?'No titles match your search.':'没有匹配的文稿标题。').waitFor()
    await search.fill('  ORIGINAL  ')
    await page.getByText(en?'1 draft':'1 篇',{exact:true}).waitFor()
    await open.click()
    await page.getByTestId('writing-draft-meta').waitFor()
    assert.equal(await editor.innerText(),'Original text')
    assert.equal(await search.count(),0)
    assert.equal(new URL(page.url()).hash,'#writing/'+id)
    await button(page,en?'Drafts':'文稿').click()
    await search.waitFor()
    assert.equal(await search.inputValue(),'  ORIGINAL  ')
    assert.ok(await open.evaluate(node=>node===document.activeElement))
    assert.equal(await editor.count(),0)
    assert.equal(new URL(page.url()).hash,'#writing')
    assert.equal(state.writes.length,0)
  },{catalogue:true,language})
})

test('a failed second draft page offers a retry without showing partial results',async()=>{
  await scenario(async(page,state)=>{
    const alert=page.getByRole('alert').filter({hasText:'Could not load your drafts'})
    await alert.waitFor()
    assert.deepEqual(state.offsets,[0,20])
    assert.equal(await page.getByRole('searchbox').count(),0)
    assert.equal(await page.getByRole('textbox',{name:'Draft content'}).count(),0)
    await button(alert,'New draft').click({trial:true})
    state.failure=null
    await button(alert,'Reload my drafts').click()
    await page.getByRole('searchbox').fill('Original')
    await button(page,'Open draft: Original draft').waitFor()
    assert.deepEqual(state.offsets,[0,20,0,20,40])
    assert.equal(await alert.count(),0)
    assert.equal(state.writes.length,0)
  },{catalogue:true,failure:'listing'})
})

for(const failure of ['rejected','lost','conflict'])test(`failed ${failure} save retains the editor when Drafts navigation is requested`,async()=>{
  await scenario(async(page,state)=>{
    const editor=page.getByRole('textbox',{name:'Draft content',exact:true})
    await editor.fill('Important unsaved words')
    await button(page,'Drafts').click()
    await page.getByRole('alert').filter({hasText:failure==='lost'?'Your save was not confirmed':'This change was not saved'}).waitFor()
    assert.equal(await editor.textContent(),'Important unsaved words')
    assert.equal(await page.locator('[data-view=editor]').count(),1)
    assert.equal(new URL(page.url()).hash,'#writing/'+id)
    assert.deepEqual(state.offsets,[])
    assert.equal(state.writes.length,1)
    assert.equal(state.draft.text,'Original text')
  },{failure})
})

test('confirmed save permits Drafts navigation with the latest text persisted',async()=>{
  await scenario(async(page,state)=>{
    await page.getByRole('textbox',{name:'Draft content',exact:true}).fill('Latest confirmed words')
    await button(page,'Drafts').click()
    await page.locator('[data-view=library]').waitFor()
    assert.equal(state.draft.text,'Latest confirmed words')
    assert.equal(state.writes.length,1)
  })
})

for(const inFlight of [true,false])test(`new-draft unmount ${inFlight?'joins an in-flight autosave':'flushes the autosave window'} without duplicate creation`,async()=>{
  await scenario(async(page,state,{entered,release})=>{
    await page.getByRole('region',{name:'Drafts',exact:true}).waitFor({state:'detached'})
    await page.getByText('More',{exact:true}).click()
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
    await page.getByRole('alert').filter({hasText:'This change was not saved'}).waitFor()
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


for(const language of ['en','zh-CN'])test(`Drafts opens the empty catalogue on request in ${language}`,async()=>{
  const en=language==='en'
  await scenario(async(page,state)=>{
    await page.setViewportSize({width:390,height:844})
    const title=page.getByRole('textbox',{name:en?'Draft title':'文稿标题',exact:true})
    await title.waitFor()
    await button(page,en?'Drafts':'文稿').press('Enter')
    const heading=page.getByRole('heading',{name:en?'Drafts':'文稿',exact:true})
    await heading.waitFor()
    assert.ok(await heading.evaluate(node=>node===document.activeElement))
    await page.getByText(en?'No saved drafts yet.':'还没有保存的文稿。',{exact:true}).waitFor()
    assert.equal(await page.getByRole('searchbox').count(),0)
    assert.equal(await title.count(),0)
    await button(page,en?'New draft':'新文稿').press('Enter')
    await title.waitFor()
    assert.ok(await title.evaluate(node=>node===document.activeElement))
    assert.equal(state.writes.length,0)
  },{newDraft:true,language})
})

test('empty writing desk keeps the approved paper and local margin without sample data',async()=>{
  await scenario(async page=>{
    await page.setViewportSize({width:1450,height:1000})
    await page.getByRole('heading',{name:'Statements',exact:true}).waitFor()
    await page.getByRole('region',{name:'Drafts',exact:true}).waitFor({state:'detached'})
    const editor=page.getByRole('textbox',{name:'Draft content',exact:true})
    await editor.waitFor()
    assert.equal(await page.getByRole('heading',{name:'Start your first draft'}).count(),0)
    assert.equal(await button(page,'New draft').count(),0)
    assert.equal(await button(page,'Add a prompt').count(),1)
    assert.equal(await page.getByRole('heading',{name:'Local checks',exact:true}).count(),0)
    assert.equal(await page.getByRole('heading',{name:'Versions',exact:true}).count(),0)
    const paper=await editor.boundingBox()
    const checks=await page.getByRole('region',{name:'Checks and versions'}).boundingBox()
    assert.ok(paper&&checks&&checks.x>paper.x+paper.width)
    assert.equal(await page.getByText('Statement · Edinburgh',{exact:true}).count(),0)
    assert.equal(await page.getByText(/min read/).count(),0)
    await page.getByText('More',{exact:true}).click()
    assert.equal(await button(page,'New draft').count(),1)
    await page.setViewportSize({width:390,height:844})
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
    await page.evaluate(()=>{document.documentElement.lang='zh-CN'})
    await button(page,'New draft').click()
    await page.getByRole('heading',{name:'申请文稿',exact:true}).waitFor()
    await page.getByRole('textbox',{name:'文稿内容',exact:true}).waitFor()
    await button(page,'添加写作要求').waitFor()
  },{newDraft:true})
})

test('paragraphs follow nonempty editor blocks and stock phrases update locally',async()=>{
  await scenario(async(page,state)=>{
    const body=page.getByRole('textbox',{name:'Draft content',exact:true})
    await body.fill('I am passionate about botany.')
    await body.press('End')
    await body.press('Enter')
    await page.keyboard.type('I studied trees.')
    await page.getByText('2 paragraphs',{exact:true}).waitFor()
    await page.getByText('passionate about',{exact:true}).waitFor()
    await body.press('Enter')
    assert.equal(await page.getByText('2 paragraphs',{exact:true}).count(),1)
    assert.equal(state.writes.length,0)
  },{newDraft:true})
})

test('saved draft export options fit the narrow paper and close with Escape',async()=>{
  await scenario(async(page,state)=>{
    await page.setViewportSize({width:320,height:800})
    const toggle=page.locator('details > summary').filter({hasText:/^Export$/})
    await toggle.click()
    const menu=toggle.locator('+ div')
    const rect=await menu.boundingBox()
    assert.ok(rect.x>=0&&rect.x+rect.width<=320)
    assert.equal(await menu.getByRole('combobox').count(),2)
    await menu.getByRole('combobox').first().focus()
    await page.keyboard.press('Escape')
    assert.equal(await menu.isVisible(),false)
    assert.ok(await toggle.evaluate(node=>node===document.activeElement))
    assert.equal(state.writes.length,0)
  })
})

test('Writing keeps the full More menu inside the paper when footer actions wrap',async()=>{
  await scenario(async(page,state)=>{
    const toggle=page.locator('details > summary').filter({hasText:/^More$/})
    await toggle.click()
    const menu=toggle.locator('+ div')
    for(const width of [320,350,390,1161]){
      await page.setViewportSize({width,height:800})
      const rect=await menu.boundingBox()
      assert.ok(rect.x>=0&&rect.x+rect.width<=width,`Menu must fit at ${width}px`)
      await menu.getByRole('button',{name:'My drafts',exact:true}).click({trial:true})
    }
    assert.equal(state.writes.length,0)
  })
})


test('open export keeps v1 and its bytes pinned while autosave creates a newer revision',async()=>{
  await scenario(async(page,state)=>{
    await page.setViewportSize({width:375,height:760})
    const toggle=page.locator('details > summary').filter({hasText:/^Export$/})
    const editor=page.getByRole('textbox',{name:'Draft content',exact:true})
    await editor.fill('A newer essay that must not replace the selected export.')
    await toggle.click()
    await page.getByText('Unsaved edits are excluded.',{exact:true}).waitFor()
    const selector=page.getByRole('combobox',{name:'Export saved version'})
    await selector.selectOption('1')
    await page.getByTestId('writing-draft-meta').filter({hasText:'Version 2'}).waitFor()
    assert.equal(await selector.inputValue(),'1')
    assert.equal(await page.getByRole('button',{name:/ · v1$/}).count(),0)
    await button(page,'Save to Documents').click()
    assert.deepEqual(state.libraryExports.map(item=>({version:item.body.version,text:item.text})),[{version:1,text:'Original text'}])
    const download=page.waitForEvent('download')
    await button(page,'Download TXT').click()
    const file=await download
    const bytes=require('node:fs').readFileSync(await file.path())
    assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'),require('node:crypto').createHash('sha256').update('Original text').digest('hex'))
    assert.deepEqual(state.exports,[1])
  })
})

test('paste-first creation and a title edit during a slow save preserve the latest title and text',async()=>{
  await scenario(async(page,state,{entered,release})=>{
    const editor=page.getByRole('textbox',{name:'Draft content',exact:true})
    await editor.fill('Essay pasted before its intended title.')
    await entered
    const title=page.getByRole('textbox',{name:'Draft title',exact:true})
    await title.fill('My intended title')
    await title.dispatchEvent('compositionstart')
    release()
    await page.getByTestId('writing-draft-meta').waitFor()
    assert.equal(await title.inputValue(),'My intended title')
    await title.dispatchEvent('compositionend')
    await page.waitForFunction(()=>document.querySelector('[data-testid="writing-draft-meta"]')?.textContent==='Version 2')
    assert.equal(state.draft.title,'My intended title')
    assert.equal(state.draft.text,'Essay pasted before its intended title.')
    assert.deepEqual([...state.revisions.values()],['Essay pasted before its intended title.','Essay pasted before its intended title.'])
    await title.fill('A later title edit')
    await button(page,'Save new revision').click()
    assert.equal(state.draft.title,'A later title edit')
    assert.equal(state.draft.version,3)
  },{newDraft:true,hold:true})
})

for(const unit of [null,'characters'])test(`Chinese and mixed-script counts respect the ${unit??'unknown'} institution unit`,async()=>{
  await scenario(async(page,state)=>{
    const editor=page.getByRole('textbox',{name:'Draft content',exact:true})
    const text='申请'.repeat(240)+'English words. １２３！'
    await editor.fill(text)
    const checks=page.getByRole('region',{name:'Checks and versions'})
    const counts=page.getByText(/estimated words · \d+ characters/)
    assert.equal(await counts.count(),1)
    assert.match(await counts.innerText(),new RegExp(Array.from(text).length+' characters$'))
    assert.equal(await checks.getByText('1 word',{exact:true}).count(),0)
    assert.match(await checks.innerText(),unit==='characters'?/characters over the limit/:/Counting unit unconfirmed/)
    const first=checks.locator('[data-state]').first()
    assert.notEqual(await first.getAttribute('data-state'),'ok')
  },{brief:{opportunity_id:null,target_label:'Synthetic course',kind:'custom',prompt:'Official synthetic prompt',word_limit:100,limit_unit:unit,source_url:''}})
})


for(const newDraft of [false,true])test(`confirmed navigation discard sends no unsent ${newDraft?'new draft':'revision'}`,async()=>{
  await scenario(async(page,state)=>{
    await page.getByRole('textbox',{name:'Draft content',exact:true}).fill('Deliberately discarded unsent essay.')
    assert.equal(state.writes.length,0)
    const offered=page.waitForEvent('dialog')
    const leaving=button(page,'Home').click()
    const dialog=await offered
    assert.equal(dialog.message(),'Discard unsaved draft edits and leave?')
    assert.equal(state.writes.length,0)
    await dialog.accept();await leaving
    await page.getByText('Editor unmounted',{exact:true}).waitFor()
    await page.waitForTimeout(1400)
    assert.equal(state.writes.length,0)
    assert.equal(state.draft.text,'Original text')
  },{newDraft})
})

test('discard during an in-flight save leaves that save intact and never flushes newer title edits',async()=>{
  await scenario(async(page,state,{entered,release})=>{
    await page.getByRole('textbox',{name:'Draft content',exact:true}).fill('Already dispatched essay.')
    await entered
    await page.getByRole('textbox',{name:'Draft title',exact:true}).fill('Discard this unsent title')
    const offered=page.waitForEvent('dialog'),leaving=button(page,'Home').click()
    const dialog=await offered
    await dialog.accept();await leaving
    await page.getByText('Editor unmounted',{exact:true}).waitFor()
    const settled=page.waitForResponse(response=>response.url().endsWith('/api/writing/'+id)&&response.request().method()==='PUT')
    release();await settled
    await page.waitForTimeout(1400)
    assert.equal(state.writes.length,1)
    assert.equal(state.draft.text,'Already dispatched essay.')
    assert.equal(state.draft.title,'Original draft')
  },{hold:true})
})

test('real workspace defers autosave behind unrelated assistant work and saves the latest edit after idle',async()=>{
  await scenario(async(page,state)=>{
    await page.evaluate(()=>window.startOther())
    await page.waitForFunction(()=>window.workspace.busy)
    const editor=page.getByRole('textbox',{name:'Draft content',exact:true})
    await editor.fill('First edit during unrelated work.')
    await page.waitForTimeout(1400)
    assert.equal(state.writes.length,0)
    assert.equal(await page.getByRole('alert').filter({hasText:/Your save was not confirmed|This change was not saved/}).count(),0)
    await editor.fill('Latest unsent edit during unrelated work.')
    await page.waitForTimeout(1400)
    assert.equal(state.writes.length,0)
    await page.evaluate(()=>window.finishOther())
    await page.getByTestId('writing-draft-meta').filter({hasText:'Version 2'}).waitFor()
    assert.equal(state.writes.length,1)
    assert.equal(state.draft.text,'Latest unsent edit during unrelated work.')
    assert.equal(await page.getByRole('alert').filter({hasText:/Your save was not confirmed|This change was not saved/}).count(),0)
    assert.equal(await page.getByText('Edits save automatically',{exact:true}).count(),0)
  },{realWorkspace:true})
})

for(const failure of ['rejected','lost'])test(`real ${failure} save stays latched until explicit recovery, including further typing`,async()=>{
  await scenario(async(page,state)=>{
    const editor=page.getByRole('textbox',{name:'Draft content',exact:true})
    await editor.fill('A genuine save attempt.')
    await page.getByRole('alert').filter({hasText:failure==='lost'?'Your save was not confirmed':'This change was not saved'}).waitFor()
    await editor.fill('Keep newer edits without automatically repeating the failed save.')
    await page.waitForTimeout(1400)
    assert.equal(state.writes.length,1)
    assert.equal(await page.getByText('Edits save automatically',{exact:true}).count(),0)
    assert.equal(await page.getByText(failure==='lost'?'Save unconfirmed':'Not saved',{exact:true}).count(),1)
    if(failure==='lost')assert.equal(await page.evaluate(()=>window.workspace.uncertain),true)
    else{
      state.failure=null
      await button(page,'Save new revision').click()
      await page.getByTestId('writing-draft-meta').filter({hasText:'Version 2'}).waitFor()
      assert.equal(state.writes.length,2)
      assert.equal(state.draft.text,'Keep newer edits without automatically repeating the failed save.')
      assert.equal(await page.getByRole('alert').filter({hasText:/Your save was not confirmed|This change was not saved/}).count(),0)
    }
  },{failure,realWorkspace:true})
})

test('The prompt action saves a typed draft and opens its collapsed tools', async()=>{
  await scenario(async page=>{
    const body=page.getByRole('textbox',{name:'Draft content',exact:true})
    await body.fill('One')
    await button(page,'Add a prompt').waitFor()
    assert.equal(await page.getByRole('tab',{name:'Prompt',exact:true}).count(),0)
    await page.getByText('1 estimated word · 3 characters',{exact:true}).waitFor()
    const add=button(page,'Add a prompt')
    await add.waitFor()
    await page.getByText('Prompt & feedback',{exact:true}).click()
    await add.press('Enter')
    const tab=page.getByRole('tab',{name:'Prompt',selected:true,exact:true})
    await tab.waitFor()
    await tab.and(page.locator(':focus')).waitFor()
    const prompt=page.getByRole('textbox',{name:'Exact official prompt'})
    await prompt.waitFor()
    const tools=page.getByText('Prompt & feedback',{exact:true})
    await tools.click()
    await tab.waitFor({state:'hidden'})
    await add.press('Enter')
    await tab.and(page.locator(':focus')).waitFor()
    await prompt.focus()
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    assert.ok(await prompt.evaluate(node=>node===document.activeElement))
  },{newDraft:true})
})

for (const language of ['en','zh-CN']) test(`body-only initial rejection retries with the generated title in ${language}`, async()=>{
  const en=language==='en'
  await scenario(async(page,state,{entered})=>{
    await page.setViewportSize({width:en?1440:390,height:850})
    const editor=page.getByRole('textbox',{name:en?'Draft content':'文稿内容',exact:true})
    const body=en?'My fieldwork in coastal engineering':'我的海岸工程实习经历'
    await editor.fill(body)
    await entered
    await page.getByRole('alert').filter({hasText:en?'This change was not saved':'本次修改未保存'}).waitFor()
    assert.equal(await editor.textContent(),body)
    assert.equal(state.writes.length,1)
    const save=button(page,en?'Save original draft':'保存原稿')
    assert.equal(await save.isEnabled(),true)
    state.failure=null
    await save.click()
    await page.getByText(en?'Saved locally.':'已保存在本地。',{exact:true}).waitFor()
    assert.deepEqual(state.writes.map(row=>row.body.title),[body,body])
    assert.equal(state.draft.version,1)
    assert.equal(state.draft.text,body)
    assert.equal(state.draft.title,body)
  },{language,newDraft:true,failure:'rejected'})
})
