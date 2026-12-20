const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const {AssessmentSchema, WritingDraftSchema} = require('../lib/response-schemas.ts')
const root = path.resolve(__dirname, '..')
const draftId = '95e8a0e0-c66a-40a2-b0a8-000000000001'
const courseId = '95e8a0e0-c66a-40a2-b0a8-000000000002'
const date = '2026-12-12T00:00:00+00:00'
const displayDate = new Intl.DateTimeFormat('en', {dateStyle: 'medium', timeStyle: 'short',timeZone:'UTC'}).format(new Date(date))
const fields = {education:'Synthetic university',background:'Synthetic project',degree_goal:'master',subject_goal:'Computing',destinations:['China'],intake_goal:'2027',study_preferences:'',budget:null}
const course = {opportunity_id:courseId,university_id:null,kind:'programme',name:'Synthetic computing course',
  target:{institution:'Synthetic university',programme:'Computing',country:'China',intake:'2027',candidate_url:'https://university.invalid/requirements'},
  fees:[],evidence:[{evidence_id:'synthetic-source',url:'https://university.invalid/requirements',excerpt:'Synthetic English qualification requirement',mode:'fixture',checked_at:date}],unknowns:[],mode:'fixture',catalogue:{subject:'Computing',checked_at:date,funding_state:'unknown',funding_ids:[],programme_ids:[],costs:[],requirements:[],application_method:'unknown',deadline:null,coverage_note:'Synthetic'}}
function result(kind) {
  return {summary:'Grounded synthetic assessment',evidence:[],concerns:[],actions:['Check the official requirement'],
    readers:kind==='profile_review'?['balanced','sceptical','opportunity','fit_story'].map(perspective=>({perspective,takeaway:'Evidence retained',impression:'A bounded opinion',evidence:[],concerns:[]})):[],
    matches:kind==='matches'?[{opportunity_id:courseId,status:'needs_review',rationale:'Language evidence is missing',requirements:[{text:'English qualification',status:'unknown',source_refs:[]}]}]:[],
    outline:kind==='writing_outline'?[{heading:'Your contribution',points:['Describe the confirmed project']}]:[],
    suggestions:kind==='writing_review'?[{before:'Synthetic text',after:'My synthetic project',reason:'Be specific'}]:[],
    rubric:kind==='writing_review'?[{criterion:'Evidence',assessment:'Add a concrete outcome'}]:[]}
}
function record(kind='profile_review',{version=8,status='preview',id='assessment-1',draft,ids=[]}={}) {
  const writing=draft?{draft_id:draftId,version:draft.version,brief_version:draft.brief_version,title:draft.title,text:draft.text,brief:draft.brief}:null
  const opportunities=ids.map(id=>({id,label:course.name}))
  return {assessment_id:id,kind,status,created_at:date,started_at:status==='preview'?null:date,completed_at:status==='succeeded'?date:null,
    route:'fixture',fingerprint:'a'.repeat(64),fixture:true,stale:false,
    source_versions:{profile:version,draft:draft?.version??null,brief:draft?.brief_version??null,opportunities:Object.fromEntries(ids.map(id=>[id,'source-digest']))},
    inputs:{profile_version:version,draft_id:draft?draftId:null,draft_version:draft?.version??null,brief_version:draft?.brief_version??null,opportunities,
      data:{kind,profile:{version,fields},opportunities:ids.map(id=>({id,name:course.name,requirements:['English qualification']})),writing,allowed_source_refs:{'profile.education':{kind:'confirmed_profile_field',field:'education'}}}},
    result:status==='succeeded'?result(kind):null,error:null,usage:null}
}
const reviewBundle = browserBundle(`
  const React=require('react'),{createRoot}=require('react-dom/client')
  const Review=require('../components/pen-review.tsx').default
  createRoot(document.getElementById('root')).render(React.createElement(Review,{matches:location.hash==='#matches',onWriting:()=>{},onAsk:()=>{throw Error('Generic chat must not run an assessment')}}))
`,path.join(root,'tests/assessment-review-entry.cjs'))
const writingBundle = browserBundle(`
  const React=require('react'),{createRoot}=require('react-dom/client')
  const Writing=require('../components/writing-workspace.tsx').default
  const workspace={busy:false,uncertain:false,execute:async task=>{try{await task();return true}catch(error){window.lastWorkspaceError=error.message;return false}}}
  function WritingScreen(){
    const [focusMode,onFocusModeChange]=React.useState(false)
    return React.createElement(Writing,{workspace,draftId:'${draftId}',onAsk:()=>{},focusMode,onFocusModeChange})
  }
  createRoot(document.getElementById('root')).render(React.createElement(WritingScreen))
`,path.join(root,'tests/assessment-writing-entry.cjs'))

async function scenario(run,{matches=false,emptySaved=false,writing=false,history=[],historyFailure=false,loseRun=false,failRun=false,width=1280,setup=true,language='en'}={}) {
  const browser=await chromium.launch({headless:true})
  const state={profileVersion:8,records:structuredClone(history),requests:[],dispatches:0,historyFailure,loseRun,failRun,
    draft:{draft_id:draftId,title:'Synthetic statement',text:'Synthetic text',version:1,versions:[{version:1,kind:'original',created_at:date,proposal_id:null}],proposal:null,brief:null,brief_version:0}}
  try {
    const page=await browser.newPage({timezoneId:'UTC',viewport:{width,height:1000},serviceWorkers:'block'})
    page.setDefaultTimeout(6000)
    await page.addInitScript(value=>{if(location.origin==='https://assessment-fixture.invalid')localStorage.setItem('lumio-language',value)},language)
    const errors=[]
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url()),p=url.pathname
      assert.equal(url.origin,'https://assessment-fixture.invalid','External transport forbidden')
      const ok=data=>route.fulfill({json:{ok:true,data}})
      if(p==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><div id="root"></div></html>'})
      if(!p.startsWith('/api/'))return route.fulfill({status:204,body:''})
      if(p==='/api/bootstrap')return ok({csrf:'synthetic',route:'fixture',mode:'fixture'})
      if(p==='/api/profile')return ok({version:state.profileVersion,fields,documents:[]})
      if(p==='/api/saved')return ok(emptySaved?[]:[{opportunity_id:courseId,snapshot:course,current:course,note:'',revision:1,status:'saved',stale:false}])
      if(p==='/api/writing')return ok({entries:[{draft_id:draftId,title:state.draft.title,version:state.draft.version}],total_count:1,next_offset:null})
      if(p===`/api/writing/${draftId}`){
        if(request.method()==='PUT'){
          const body=request.postDataJSON();state.requests.push({p,body})
          assert.equal(body.expected_version,state.draft.version)
          state.draft.text=body.text;state.draft.rich_text=body.rich_text;state.draft.version++
          state.draft.versions.unshift({version:state.draft.version,kind:'manual',created_at:date,proposal_id:null})
        }
        return ok(state.draft)
      }
      if(p===`/api/writing/${draftId}/brief`){
        const body=request.postDataJSON();state.requests.push({p,body})
        assert.equal(body.expected_brief_version,state.draft.brief_version)
        state.draft.brief=body.brief;state.draft.brief_version++
        return ok(state.draft)
      }
      if(p==='/api/assessments'&&request.method()==='GET'){
        if(state.historyFailure)return route.fulfill({status:503,json:{ok:false,error:{code:'assessment_storage_error',message:'Synthetic history read failure'}}})
        const entries=state.records.filter(item=>item.kind===url.searchParams.get('kind'))
        if(writing)assert.equal(url.searchParams.get('draft_id'),draftId)
        const offset=Number(url.searchParams.get('offset')||0),limit=Number(url.searchParams.get('limit')||20)
        return ok({entries:entries.slice(offset,offset+limit),total_count:entries.length,next_offset:offset+limit<entries.length?offset+limit:null})
      }
      if(p==='/api/assessments/preview'){
        const body=request.postDataJSON();state.requests.push({p,body})
        assert.equal(request.headers()['x-csrf-token'],'synthetic')
        assert(body.action_id)
        if(body.kind.startsWith('writing_')){assert.equal(body.draft_id,draftId);assert(state.draft.brief?.prompt)}
        const preview=record(body.kind,{version:state.profileVersion,id:`assessment-${state.records.length+1}`,ids:body.opportunity_ids,draft:body.draft_id?state.draft:undefined})
        if (body.kind === 'profile_review') {
          preview.review_mode = 'independent_v1'
          if (state.livePreview) {
            preview.fixture = false
            preview.route = 'synthetic:review:high'
          }
        }
        state.records.unshift(preview)
        return ok(preview)
      }
      const match=p.match(/^\/api\/assessments\/([^/]+)(\/run|\/cancel)?$/)
      if(match){
        const saved=state.records.find(item=>item.assessment_id===match[1]);assert(saved)
        if(match[2]==='/cancel'){
          const body=request.postDataJSON()
          assert.equal(body.expected_fingerprint,saved.fingerprint)
          assert.equal(request.headers()['x-csrf-token'],'synthetic')
          assert(body.action_id)
          saved.status='cancelled'
          saved.dispatch_count=0
          return ok(saved)
        }
        if(match[2]){
          const body=request.postDataJSON();state.requests.push({p,body})
          assert.equal(body.consent,true);assert.equal(body.expected_fingerprint,saved.fingerprint);assert(body.action_id)
          if(saved.source_versions.profile!==state.profileVersion)return route.fulfill({status:409,json:{ok:false,error:{code:'assessment_stale',message:'Saved inputs changed. Inspect a new preview.'}}})
          state.dispatches++
          saved.status=state.failRun?'failed':'succeeded';saved.result=state.failRun?null:result(saved.kind)
          saved.error=state.failRun?{code:'assessment_provider_failed',message:'Synthetic provider rejected the run'}:null
          if(state.loseRun){state.loseRun=false;return route.abort('connectionreset')}
        }
        saved.stale=saved.source_versions.profile!==state.profileVersion
        return ok(saved)
      }
      assert.fail(`Unexpected request ${request.method()} ${p}`)
    })
    await page.goto(`https://assessment-fixture.invalid/${matches?'#matches':''}`)
    await page.evaluate(value=>document.documentElement.lang=value,language)
    const bundle=writing?writingBundle:reviewBundle
    await page.addStyleTag({content:bundle.css})
    await page.addScriptTag({content:bundle.script})
    if(setup&&!writing&&!matches){
      const controls=page.locator('#review-assessment-controls')
      await controls.waitFor()
      if(!await controls.evaluate(element=>element.open))await controls.locator(':scope > summary').click()
    }
    await run(page,state)
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
}
const button=(page,name)=>page.getByRole('button',{name,exact:true})
const consent=page=>page.getByRole('checkbox',{name:/I consent/})
async function runPreview(page){
  assert.equal(await button(page,'Run assessment').isDisabled(),true)
  await consent(page).check()
  await button(page,'Run assessment').click()
}

test('Review puts real setup before a compact named selector without inventing results',async()=>{
  await scenario(async(page,state)=>{
    const readers=page.getByRole('tablist',{name:'Review perspectives'})
    await readers.waitFor()
    assert.equal(await readers.getByRole('tab').count(),4)
    assert.deepEqual(await readers.getByRole('tab').allTextContents(),['EvidenceLin','StrengthsEli','OpportunitiesNoor','Programme fitFinn'])
    assert.equal(await readers.getByText('Pending',{exact:true}).count(),0)
    const summary=page.getByRole('complementary',{name:'Panel summary'})
    assert.equal(await summary.getByRole('heading',{name:'Synthesis',exact:true}).count(),0)
    assert.equal(await summary.getByText('No review actions recorded yet.',{exact:true}).count(),0)
    await page.getByText('Example guidance · these perspectives have not reviewed your profile.',{exact:true}).waitFor()
    await page.getByText('You approve what you share before each review.',{exact:true}).waitFor()
    await button(page,'Analysis').click()
    await page.getByText('Set up a review to compare feedback.',{exact:true}).waitFor()
    assert.equal(await page.getByText('No synthesis yet',{exact:true}).count(),0)
    await button(page,'Panel').click()
    const setup=page.locator('#review-assessment-controls > summary')
    assert((await setup.boundingBox()).y<(await readers.boundingBox()).y)
    assert.equal(await button(page,'Preview assessment').isVisible(),false)
    await readers.getByRole('tab',{name:/Strengths/}).click()
    await page.getByRole('heading',{name:'What stands out?',exact:true}).waitFor()
    await readers.getByRole('tab',{name:/Evidence/}).click()
    await page.getByRole('heading',{name:'What needs proof?',exact:true}).waitFor()
    assert.equal(await button(page,'Set up a review').count(),0)
    await setup.click()
    await button(page,'Preview assessment').waitFor()
    assert.equal(await setup.evaluate(node=>node===document.activeElement),true)
    assert.equal(state.requests.length,0)
    assert.equal(state.dispatches,0)
  },{setup:false})
})

test('Review keeps selection and exact preview consent while switching views or closing setup',async()=>{
  await scenario(async(page,state)=>{
    await button(page,'Preview assessment').click()
    await consent(page).check()
    await page.getByRole('tab',{name:/Opportunities/}).click()
    for(const tab of ['Analysis','History','Panel'])await button(page,tab).click()
    assert.equal(await consent(page).isChecked(),true)
    assert.equal(await page.getByRole('tab',{name:/Opportunities/}).getAttribute('aria-selected'),'true')
    const setup=page.locator('#review-assessment-controls > summary')
    await setup.click()
    assert.equal(await consent(page).isVisible(),false)
    await setup.click()
    assert.equal(await consent(page).isChecked(),true)
    assert.equal(state.dispatches,0)
    assert.equal(state.requests.length,1)
  })
})

test('Chinese named perspectives preserve keyboard selection and clearly identify example guidance',async()=>{
  await scenario(async(page,state)=>{
    const readers=page.getByRole('tablist',{name:'审阅视角'})
    await readers.waitFor()
    assert.deepEqual(await readers.getByRole('tab').allTextContents(),['证据Lin','优势Eli','发展机会Noor','项目契合度Finn'])
    const active=readers.getByRole('tab',{selected:true})
    await active.focus()
    await page.keyboard.press('ArrowRight')
    assert.equal(await readers.getByRole('tab',{selected:true}).getAttribute('id'),'reader-tab-balanced')
    await page.getByRole('heading',{name:'亮点在哪里？',exact:true}).waitFor()
    await page.getByText('示例建议 · 以下视角尚未审阅你的资料。',{exact:true}).waitFor()
    await page.getByText('审阅仅供参考，无法预测录取结果。',{exact:true}).waitFor()
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
    assert.equal(state.requests.length,0)
    assert.equal(state.dispatches,0)
  },{setup:false,language:'zh-CN',width:390})
})

test('Review preserves old source versions, runs only with exact consent, and reruns after a profile edit',async()=>{
  await scenario(async(page,state)=>{
    await page.getByRole('status').filter({hasText:'Profile v4 · succeeded'}).waitFor()
    await page.getByRole('alert').filter({hasText:'assessment is stale'}).waitFor()
    await page.getByRole('heading',{name:'What needs proof?',exact:true}).waitFor()
    await page.getByRole('article').getByText('Profile v4',{exact:true}).waitFor()
    await page.getByText('Current profile v8',{exact:true}).waitFor()
    await button(page,'Analysis').click()
    await page.getByText('Selected assessment reads profile v4 · succeeded',{exact:true}).waitFor()
    await page.getByText('Current profile v8',{exact:true}).waitFor()
    await button(page,'History').click()
    await button(page,`${displayDate} · profile v4 · succeeded · stale`).waitFor()
    assert.match(await page.locator('b').filter({hasText:'Profile v4'}).textContent(),/Profile v4/)
    await button(page,'Preview new assessment').click()
    await page.getByRole('region', {name:'Assessment inputs'}).waitFor()
    assert.equal(await page.locator('pre').isVisible(),false)
    await page.getByText('Exact assessment input and source references').click()
    await page.getByText('Preview fingerprint:').waitFor()
    assert.match(await page.locator('pre').textContent(),/Synthetic university/)
    await runPreview(page)
    await page.getByRole('status').filter({hasText:'Profile v8 · succeeded'}).waitFor()
    state.profileVersion=9
    await button(page,'Check saved assessment').click()
    await page.getByRole('alert').filter({hasText:'assessment is stale'}).waitFor()
    await button(page,'Preview new assessment').click()
    assert.equal(await consent(page).isChecked(),false)
    await runPreview(page)
    await page.getByRole('status').filter({hasText:'Profile v9 · succeeded'}).waitFor()
    await page.getByText('Assessment history',{exact:true}).click()
    await button(page,`${displayDate} · profile v4 · succeeded · stale`).click()
    await page.getByText('Profile v4 · succeeded',{exact:false}).first().waitFor()
    assert.equal(state.requests.filter(item=>item.p.endsWith('/run')).length,2)
    assert.equal(state.records.length,3)
  },{history:[{...record('profile_review',{version:4,status:'succeeded',id:'assessment-old'}),stale:true}]})
})

test('a history read failure is visible and retry can reveal a genuinely empty history',async()=>{
  await scenario(async(page,state)=>{
    await page.getByRole('alert').filter({hasText:'history could not be read'}).waitFor()
    await page.getByText('Assessment history',{exact:true}).click()
    await page.getByRole('alert').filter({hasText:'history could not be read'}).waitFor()
    assert.equal(await page.getByText('No assessments recorded.',{exact:true}).count(),0)
    state.historyFailure=false
    await button(page,'Reload history').click()
    await page.getByText('No assessments recorded.',{exact:true}).waitFor()
  },{historyFailure:true})
})

test('profile changes after consent reject the old preview before dispatch and require fresh consent',async()=>{
  await scenario(async(page,state)=>{
    await button(page,'Preview assessment').click()
    await consent(page).check()
    state.profileVersion=9
    await button(page,'Run assessment').click()
    await page.getByRole('alert').filter({hasText:'assessment is stale'}).waitFor()
    assert.equal(state.dispatches,0)
    assert.equal(await button(page,'Run assessment').isDisabled(),true)
    await button(page,'Preview new assessment').click()
    assert.equal(await consent(page).isChecked(),false)
    await runPreview(page)
    await page.getByRole('status').filter({hasText:'Profile v9 · succeeded'}).waitFor()
    assert.equal(state.dispatches,1)
  })
})

test('a running record cannot be dispatched again and interrupted recovery remains explicit',async()=>{
  await scenario(async(page,state)=>{
    await page.getByRole('status').filter({hasText:'assessment is still running'}).waitFor()
    assert.equal(await button(page,'Preview new assessment').isDisabled(),true)
    assert.equal(await button(page,'Run assessment').count(),0)
    await button(page,'Check saved assessment').click()
    state.records[0].status='interrupted'
    state.records[0].error={code:'assessment_interrupted',message:'Synthetic run was interrupted; outcome unknown'}
    await button(page,'Check saved assessment').click()
    await page.getByRole('alert').filter({hasText:'Synthetic run was interrupted'}).waitFor()
    assert.equal(state.dispatches,0)
    assert.equal(await button(page,'Preview new assessment').isEnabled(),true)
  },{setup:false,history:[record('profile_review',{status:'running'})]})
})

test('history pagination keeps earlier reviews available with their original profile versions',async()=>{
  await scenario(async page=>{
    await page.getByText('Assessment history',{exact:true}).click()
    const oldest=`${displayDate} · profile v1 · succeeded · stale`
    assert.equal(await button(page,oldest).count(),0)
    await button(page,'Load older assessments').click()
    await button(page,oldest).click()
    await page.getByRole('status').filter({hasText:'Profile v1 · succeeded'}).waitFor()
    assert.equal(await button(page,'Load older assessments').count(),0)
  },{history:Array.from({length:21},(_,i)=>({...record('profile_review',{version:21-i,status:'succeeded',id:`history-${i}`}),stale:true}))})
})

for (const language of ['en','zh-CN']) test(`Empty Matches offers browsing and past assessments without a dead preview (${language})`,async()=>{
  await scenario(async(page,state)=>{
    const en = language === 'en'
    await page.getByText(en ? 'Only saved records with requirements can be assessed. A course or award with only “Save link” stays in Saved for you to check manually.'
      : '只有含申请条件的收藏记录可用于评估。若课程或奖学金只有“收藏链接”，请到收藏中打开原网页自行核实。',{exact:true}).waitFor()
    assert(await button(page,en ? 'Browse universities' : '浏览大学').isEnabled())
    assert.equal(await button(page,en ? 'Preview assessment' : '预览评估').count(),0)
    await page.getByText(en ? 'Assessment history' : '评估历史',{exact:true}).click()
    await page.getByText(en ? 'No assessments recorded.' : '暂无评估记录。',{exact:true}).waitFor()
    assert.deepEqual(state.requests,[])
  },{matches:true,emptySaved:true,width:390,language})
})

test('Matches selects sourced options and renders requirement-level uncertainty on mobile',async()=>{
  await scenario(async(page,state)=>{
    await page.getByRole('checkbox',{name:course.name,exact:true}).waitFor()
    await page.getByText('Choose 1–4 saved courses or scholarships',{exact:true}).waitFor()
    await page.getByText(/do not predict admission/).waitFor()
    assert.equal(await button(page,'Preview assessment').isDisabled(),true)
    await page.getByRole('checkbox',{name:course.name,exact:true}).check()
    await button(page,'Preview assessment').click()
    await consent(page).waitFor()
    assert.deepEqual(state.requests[0].body.opportunity_ids,[courseId])
    await page.getByRole('checkbox',{name:course.name,exact:true}).uncheck()
    assert.equal(await consent(page).isDisabled(),true)
    await page.getByRole('checkbox',{name:course.name,exact:true}).check()
    await runPreview(page)
    await page.getByRole('heading',{name:`${course.name} · needs review`}).waitFor()
    assert.match(await page.getByRole('article',{name:'Saved assessment result'}).textContent(),/unknown · English qualification/)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
  },{matches:true,width:390})
})

test('lost run response blocks another dispatch until durable readback; failed runs remain explicit',async()=>{
  await scenario(async(page,state)=>{
    await button(page,'Preview assessment').click()
    await runPreview(page)
    await page.getByRole('alert').filter({hasText:'The run outcome is unknown'}).waitFor()
    assert.equal(await button(page,'Preview new assessment').isDisabled(),true)
    await button(page,'Check saved assessment').click()
    await page.getByRole('status').filter({hasText:'Profile v8 · succeeded'}).waitFor()
    assert.equal(state.requests.filter(item=>item.p.endsWith('/run')).length,1)
    state.failRun=true
    await button(page,'Preview new assessment').click()
    await runPreview(page)
    await page.getByRole('alert').filter({hasText:'Synthetic provider rejected'}).waitFor()
    assert.equal(await button(page,'Run assessment').count(),0)
    assert.equal(state.records[0].status,'failed')
    assert.equal(state.records[1].status,'succeeded')
  },{loseRun:true})
})

test('Writing saves a versioned prompt and runs feedback and outline without replacing the draft',async()=>{
  await scenario(async(page,state)=>{
    await page.getByRole('heading',{name:'AI writing feedback'}).waitFor()
    assert.equal(await button(page,'Preview assessment').isDisabled(),true)
    await page.getByRole('tab',{name:'Prompt',exact:true}).click()
    await page.getByRole('textbox',{name:'Target label (required)'}).fill('Synthetic target')
    await page.getByRole('textbox',{name:'Exact official prompt'}).fill('Explain your project and intended contribution.')
    await page.getByRole('spinbutton',{name:'Length limit (optional)'}).fill('500')
    await button(page,'Save prompt').click()
    await page.getByRole('heading',{name:'Prompt v1'}).waitFor()
    await page.getByRole('tab',{name:'Review',exact:true}).click()
    await button(page,'Preview assessment').click()
    assert.match(await page.locator('pre').textContent(),/Explain your project/)
    await runPreview(page)
    await page.getByRole('heading',{name:'Evidence',exact:true}).waitFor()
    await page.getByText('Add a concrete outcome',{exact:true}).waitFor()
    await page.getByRole('tab',{name:'Outline',exact:true}).click()
    await button(page,'Preview assessment').click()
    await runPreview(page)
    await page.getByRole('heading',{name:'Your contribution',exact:true}).waitFor()
    assert.equal(state.draft.text,'Synthetic text')
    assert.equal(state.draft.version,1)
    assert.deepEqual(state.requests.filter(item=>item.p==='/api/assessments/preview').map(item=>item.body.kind),['writing_review','writing_outline'])
    await page.getByRole('tab',{name:'Review',exact:true}).click()
    await page.getByText('Add a concrete outcome',{exact:true}).waitFor()
    await page.getByRole('textbox',{name:'Draft content',exact:true}).fill('Synthetic text with a new outcome')
    await page.getByTestId('writing-draft-meta').filter({hasText:'Version 2'}).waitFor()
    assert.equal(await page.getByRole('textbox',{name:'Draft title',exact:true}).inputValue(),'Synthetic statement')
    await page.getByRole('alert').filter({hasText:'assessment is stale'}).waitFor()
    assert.equal(state.records.find(item=>item.kind==='writing_review').source_versions.draft,1)
    await button(page,'Preview new assessment').click()
    await page.getByRole('status').filter({hasText:'draft v2 · prompt v1 · preview'}).waitFor()
    assert.equal(await consent(page).isChecked(),false)
  },{writing:true})
})

test('wire parsing retains nullable versions, full results and exact source metadata and rejects malformed records',()=>{
  const saved=record('matches',{status:'succeeded',ids:[courseId]})
  assert.deepEqual(AssessmentSchema.parse(saved),saved)
  assert.equal(AssessmentSchema.safeParse({...saved,created_at:'not a timestamp'}).success,false)
  assert.equal(AssessmentSchema.safeParse({...saved,stale:'false'}).success,false)
  assert.equal(AssessmentSchema.safeParse({...saved,status:'made-up'}).success,false)
  const {source_versions,...missingVersions}=saved
  assert.equal(AssessmentSchema.safeParse(missingVersions).success,false)
  const brief={opportunity_id:null,target_label:'Synthetic',kind:'custom',prompt:'Describe the project',word_limit:null,source_url:''}
  assert.deepEqual(WritingDraftSchema.parse({draft_id:draftId,title:'Synthetic',text:'Text',version:1,versions:[],proposal:null,brief,brief_version:2}).brief,brief)
})

for (const width of [390, 1440]) {
  test(`Saved prompt edits survive tool changes, guard AI and require confirmation to discard at ${width}px`,async()=>{
    await scenario(async(page,state)=>{
      const prompt = page.getByRole('textbox',{name:'Exact official prompt'})
      const limit = page.getByRole('spinbutton',{name:'Length limit (optional)'})
      const tools = page.getByRole('tablist',{name:'Writing tools'})
      const mode = name => tools.getByRole('tab',{name,exact:true})
      await mode('Prompt').click()
      await page.getByRole('textbox',{name:'Target label (required)'}).fill('Synthetic target')
      await prompt.fill('Previous question')
      await limit.fill('500')
      await button(page,'Save prompt').click()
      await page.getByRole('heading',{name:'Prompt v1'}).waitFor()
      assert.ok((await prompt.boundingBox()).width >= 240)
      await prompt.fill('Revised question')
      await limit.fill('250')
      await mode('Prompt').press('ArrowRight')
      await mode('Outline').and(page.locator('[aria-selected=true]')).waitFor()
      await button(page,'Preview assessment').waitFor()
      assert.ok(await button(page,'Preview assessment').isDisabled())
      await mode('Review').click()
      assert.ok(await button(page,'Preview assessment').isDisabled())
      await button(page,'Return to prompt').click()
      assert.equal(await prompt.inputValue(),'Revised question')
      assert.equal(await limit.inputValue(),'250')
      page.once('dialog',dialog=>dialog.dismiss())
      if(width===390)await page.getByText('More',{exact:true}).click()
      await button(page,'New draft').click()
      assert.equal(await limit.inputValue(),'250')
      await button(page,'Focus mode').click()
      assert.ok(await prompt.isHidden())
      await button(page,'Show tools').click()
      assert.equal(await prompt.inputValue(),'Revised question')
      page.once('dialog',dialog=>dialog.accept())
      await button(page,'Discard prompt edits').click()
      assert.equal(await prompt.inputValue(),'Previous question')
      assert.equal(await limit.inputValue(),'500')
      await prompt.fill('Revised question')
      await limit.fill('250')
      await button(page,'Save prompt').click()
      await page.getByRole('heading',{name:'Prompt v2'}).waitFor()
      await mode('Outline').click()
      await button(page,'Preview assessment').click()
      await consent(page).waitFor()
      assert.equal(state.records[0].inputs.data.writing.brief.word_limit,250)
      assert.equal(state.records[0].inputs.data.writing.brief.prompt,'Revised question')
      assert.equal(state.dispatches,0)
    },{writing:true,width})
  })
}

test('Successful profile review focuses the actual result and preserves the input disclosure',async()=>{
  await scenario(async (page,state)=>{
    await button(page,'Preview assessment').click()
    const preview=page.getByRole('region',{name:'Assessment inputs'})
    await preview.getByText(/Confirmed profile/).click()
    await preview.getByText('Synthetic project',{exact:true}).waitFor()
    await page.getByText('Exact assessment input and source references').click()
    assert.deepEqual(JSON.parse(await page.locator('pre').innerText()),state.records[0].inputs.data)
    await page.evaluate(()=>{
      window.readerArrivals=[]
      document.addEventListener('focus',event=>{
        if(event.target.id==='review-reader-panel'){
          window.readerArrivals.push({top:event.target.getBoundingClientRect().top,ready:event.target.innerText.includes('Evidence retained')})
        }
      },true)
    })
    await runPreview(page)
    await page.waitForFunction(()=>document.activeElement?.id==='review-reader-panel')
    const panel=page.getByRole('tabpanel')
    await panel.getByText('Evidence retained',{exact:true}).waitFor()
    const top=(await panel.boundingBox()).y
    assert.ok(top>=0 && top<400)
    await button(page,'Run the panel again').click()
    await button(page,'Read review results').click()
    await page.waitForFunction(()=>document.activeElement?.id==='review-reader-panel')
    const arrivals=await page.evaluate(()=>window.readerArrivals)
    assert.equal(arrivals.length,2)
    for(const arrival of arrivals){
      assert.ok(arrival.ready)
      assert.ok(arrival.top>=0 && arrival.top<400)
    }
    assert.equal(state.dispatches,1)
  },{width:390})
})

test('Matches drops four removed historical selections before enabling the current shortlist', async()=>{
  const ids = [3,4,5,6].map(number=>courseId.slice(0,-1)+number)
  const previous = record('matches',{id:'old-comparison', ids, status:'succeeded'})
  await scenario(async(page,state)=>{
    await page.getByRole('article',{name:'Saved assessment result'}).waitFor()
    const option = page.getByRole('checkbox',{name:course.name,exact:true})
    await option.waitFor()
    assert(await option.isEnabled())
    const preview = button(page,'Preview new assessment')
    assert(await preview.isDisabled())
    await page.getByText(/4 previous selections are no longer saved/).waitFor()
    await option.press('Space')
    await preview.press('Enter')
    await consent(page).and(page.locator(':enabled')).waitFor()
    assert.deepEqual(state.requests.map(request=>request.body.opportunity_ids), [[courseId]])
    assert.equal(state.dispatches,0)
    assert.deepEqual(state.records[1],previous)
  },{matches:true, history:[previous], width:390})
})

test('Matches keeps valid selections and requires a fresh preview when one source is removed', async()=>{
  const previous = record('matches',{id:'old-preview', ids:[courseId, 'removed']})
  await scenario(async(page,state)=>{
    await page.getByText(/1 previous selection is no longer saved/).waitFor()
    assert(await page.getByRole('checkbox',{name:course.name,exact:true}).isChecked())
    assert(await consent(page).isDisabled())
    assert(await button(page,'Run assessment').isDisabled())
    await button(page,'Preview new assessment').click()
    await consent(page).and(page.locator(':enabled')).waitFor()
    assert.deepEqual(state.requests.map(request=>request.body.opportunity_ids), [[courseId]])
    assert.equal(await consent(page).isChecked(),false)
    assert.equal(state.dispatches,0)
  },{matches:true, history:[previous]})
})

test('review consent identifies four isolated requests and distinguishes local samples',async()=>{
  await scenario(async(page,state)=>{
    state.livePreview = true
    await button(page,'Preview assessment').click()
    await page.getByText(/four separate AI requests/).waitFor()
    await page.getByRole('checkbox',{name:/I consent to four independent reviews.*synthetic:review:high/}).waitFor()
    assert.equal(await button(page,'Run assessment').isDisabled(),true)
    assert.equal(state.dispatches,0)
  })
  await scenario(async(page)=>{
    await button(page,'Preview assessment').click()
    await page.getByText(/Four sample reviews run locally/).waitFor()
    assert.equal(await page.getByText(/four separate AI requests/).count(),0)
  })
})

test('a queued assessment can be stopped after reopening without another run',async()=>{
  await scenario(async(page,state)=>{
    await button(page,'Stop unsent requests').click()
    await page.getByText('Stopped before any provider request was sent.').waitFor()
    assert.equal(state.dispatches,0)
    assert.equal(await button(page,'Run assessment').count(),0)
    await button(page,'Check saved assessment').click()
    await page.getByText('Stopped before any provider request was sent.').waitFor()
  },{setup:false,history:[record('profile_review',{status:'running'})]})
})
