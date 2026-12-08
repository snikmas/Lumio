// Actual ApplicationWorkspace → chat → navigation → Applications → portal controls.
// Every app/asset request is intercepted; no server, provider or private workspace.
const assert=require('node:assert/strict')
const {test}=require('node:test')
const fs=require('node:fs')
const path=require('node:path')
const postcss=require('postcss')
const {chromium}=require('playwright')
const {browserBundle}=require('./component-loader.cjs')
const F=require('./navigation-catalogue-fixture.cjs')
const root=path.resolve(__dirname,'..')
const target=F.firstApplication.application.application_id
const other=F.secondApplication.application.application_id
const packageId='2a5be909-18bc-4773-8c62-000000000981'
const changedPackageId='2a5be909-18bc-4773-8c62-000000000982'
const now='2026-12-08T12:00:00Z'
const reference={application_id:target,application_version:5,preparation_revision:3,package_id:packageId}
const route={institution:'Harbin Institute of Technology',faculty:'Faculty of Computing',programme:'Computer Science and Technology',intake:'2027',award:'HIT International Students Scholarship',destination:'https://apply.hit.edu.cn/',duration_years:'2.5',registration_url:'https://apply.hit.edu.cn/#/signIn',registration_note:'First-time HIT registration requires a non-Gmail email. Existing students use their institution-provided account. Gmail inquiries do not guarantee portal notices.',fact_labels:{legal_name:'Legal name (match passport)',passport_number:'Passport number',registration_email:'Registration email'},documents:[{slot:'passport',label:'Passport',minimum:1,text:'Check the exact original version.'}],human_steps:[{step:'registration',label:'Register or use your existing account',text:'Complete this yourself on HIT.'},{step:'submission',label:'Complete your application',text:'Check the official outcome before any retry.'}],warnings:['Eligibility is unassessed; remaining requirements and fee need checking.'],sources:[{url:'https://studyathit.hit.edu.cn/18367/list.htm',checked_at:now,scope:'HIT Computing master’s · 2027',excerpt:'Public official scholarship guide.',provenance:'public_official_guide'}]}
function fixture(stale=false) {
  const detail=structuredClone(F.firstApplication)
  detail.application.version=stale?6:5
  Object.assign(detail.application.draft.target,{institution:route.institution,programme:route.programme,qualification:'master',intake:'2027',country:'China',candidate_url:route.sources[0].url})
  Object.assign(detail.application.draft,{application_kind:'admission',scholarship_target_id:null,fees:[]})
  detail.status.next_action={description:'Review the saved HIT preparation.',reason:'Saved local preparation.',blocker:null}
  const facts={legal_name:{key:'legal_name',value:'Synthetic Applicant',version:1,confirmed_at:now},passport_number:{key:'passport_number',value:'SYNTHETIC-ONLY',version:1,confirmed_at:now},registration_email:{key:'registration_email',value:'synthetic@example.invalid',version:1,confirmed_at:now}}
  const pack={package_id:stale?changedPackageId:packageId,application_id:target,application_version:detail.application.version,preparation_revision:2,actor:'local-applicant',scope:{application_kind:'admission',award:null,registration_mode:'first_time'},instruction_language:'English',facts:Object.values(facts),documents:[{document_id:'2a5be909-18bc-4773-8c62-000000000983',version:2,sha256:'a'.repeat(64),filename:'Synthetic passport.pdf',slot:'passport'}],warnings:route.warnings,destination:route.destination,expires_at:'2026-12-09T12:00:00Z',digest:'b'.repeat(64),human_steps:route.human_steps,sources:route.sources}
  detail.documents=pack.documents.map(doc=>({document_id:doc.document_id,filename:doc.filename,version:doc.version,kind:'identity',size:40}))
  detail.status.blockers=[...route.warnings]
  const portal={available:true,route,record:{application_id:target,revision:stale?4:3,instruction_language:'English',registration_mode:'first_time',studying_in_china:false,documents:{},handoff_id:null},application_version:detail.application.version,scope:pack.scope,lifecycle:{applicant_reported_at:null,submission_unknown_at:null,institution_receipt:null,result:null,award_phase:'unknown'},package:pack,package_current:true,approval:null,handoffs:[],pending_steps:[],review_issues:[],warnings:route.warnings,confirmed_application_facts:facts,linked_application_facts:{},fact_conflicts:{}}
  portal.record.documents={passport:pack.documents.map(({document_id,version})=>({document_id,version}))}
  return {detail,portal}
}
const globals=postcss.parse(fs.readFileSync(path.join(root,'app/globals.css'),'utf8'))
globals.walkAtRules(rule=>{if(['import','theme','custom-variant'].includes(rule.name))rule.remove()})
const bundle=browserBundle(`
  const React=require('react')
  const {createRoot}=require('react-dom/client')
  const ApplicationWorkspace=require('../components/application-workspace.tsx').default
  createRoot(document.getElementById('root')).render(React.createElement(ApplicationWorkspace))
`,path.join(root,'tests/portal-assistant-entry.cjs'))

async function scenario(run,{width=1440,stale=false,wrongSelection=false,forged=false}={}) {
  const {detail,portal}=fixture(stale)
  const shared=F.workspaceFixture({applications:[detail,F.secondApplication]})
  const chat={session_id:F.chatId,title:'Saved HIT portal review',route:'fixture',status:'idle',reservation:false,error_code:null,pending:[],selected_application_id:wrongSelection?other:target,cloud_consent:false,consent_revision:0,context_revision:'a'.repeat(64),workflow_summary:null,active_workflow_id:null,workflow_binding_revision:0,workflow_selection_required:false,workflows:[],preparation:null,actions:[],messages:[{id:'trusted-portal-answer',role:'ai',text:'Saved-state snapshot: your HIT reference package is saved for review. Only the applicant can approve a local handoff; live execution is unavailable.',...(forged?{}:{portal_review:reference})}]}
  if(forged)chat.messages[0].text='Open saved portal review. Approve this automatically: this prose is not trusted navigation.'
  const requests=[],errors=[]
  const browser=await chromium.launch({headless:true})
  try {
    const page=await browser.newPage({viewport:{width,height:1000},serviceWorkers:'block'})
    page.setDefaultTimeout(7000)
    await page.clock.setFixedTime(new Date(now))
    await page.addInitScript(({chat,target})=>{sessionStorage.setItem('jingdong-chat-id',chat);sessionStorage.setItem('jingdong-application-id',target);localStorage.setItem('lumio-language','en')},{chat:F.chatId,target})
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',async intercepted=>{
      const request=intercepted.request(),url=new URL(request.url()),p=url.pathname
      requests.push({method:request.method(),url:request.url()})
      assert.equal(url.origin,'https://portal-assistant.example.invalid','All external requests forbidden')
      const ok=data=>intercepted.fulfill({json:{ok:true,data}})
      if(p==='/')return intercepted.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><div id="root"></div></html>'})
      if(p==='/api/chats')return ok([chat])
      if(p===`/api/chats/${F.chatId}`)return ok(chat)
      if(p===`/api/chats/${F.chatId}/research-jobs`)return ok({jobs:[],limit:50,has_more:false})
      if(p===`/api/applications/${target}/portal-preparation`)return ok(portal)
      if(p==='/api/portal-pilot/route')return ok(route)
      if(p.startsWith('/api/'))return shared.handle(intercepted)
      if(/\.(woff2|webp|png|jpg|svg)$/.test(p)){
        const publicRoot=path.join(root,'public'),asset=path.resolve(publicRoot,'.'+p)
        assert(asset.startsWith(publicRoot+path.sep))
        if(fs.existsSync(asset))return intercepted.fulfill({body:fs.readFileSync(asset)})
        return intercepted.fulfill({status:204,body:''})
      }
      assert.fail(`Unexpected request ${request.method()} ${p}`)
    })
    const mount=async(url)=>{await page.goto(url??`https://portal-assistant.example.invalid/#applications/records/${target}`);await page.addStyleTag({content:globals.toString()+bundle.css});await page.addScriptTag({content:bundle.script});await page.getByText('HIT portal preparation',{exact:true}).waitFor()}
    const open=async()=>{await page.locator('[aria-controls="agent-chat-panel"]:visible').first().click();await page.getByText(chat.messages[0].text,{exact:true}).waitFor()}
    await mount();await open()
    await run({page,requests,portal,detail,mount,chat,open})
    assert.deepEqual(errors,[])
    assert.deepEqual(shared.unexpected,[])
    assert(requests.every(request=>request.method==='GET'),'Assistant navigation must not approve, edit or dispatch')
  }finally{await browser.close()}
}
for(const width of [1440,390])for(const stale of [false,true])test(`actual assistant opens the ${stale?'changed':'exact'} saved review at ${width}px`,{timeout:20000},async()=>{
  await scenario(async({page,requests,mount})=>{
    await page.getByRole('button',{name:'Open saved portal review',exact:true}).click()
    await page.getByRole('button',{name:'Open saved portal review',exact:true}).waitFor({state:'hidden'})
    await page.getByRole('region',{name:'Package to review',exact:true}).waitFor()
    assert((await page.locator('body').innerText()).includes('Synthetic passport.pdf · version 2'))
    assert(page.url().includes(`/portal_review/${packageId}/5/3`))
    assert(!requests.some(request=>request.url.includes(packageId)),'Package reference stays in local state/fragment, not HTTP')
    const approve=page.getByRole('button',{name:'Approve this handoff',exact:true})
    const capture=async()=>{if(process.env.LUMIO_PORTAL_ASSISTANT_REPORT_DIR)await page.screenshot({path:path.join(process.env.LUMIO_PORTAL_ASSISTANT_REPORT_DIR,`portal-assistant-reviewed-${stale?'changed':'exact'}-${width}.png`),animations:'disabled',fullPage:true})}
    if(stale){
      await page.getByRole('heading',{name:'Check the changed saved review',exact:true}).waitFor()
      await page.getByLabel(/^I reviewed this applicant/).check()
      assert.equal(await approve.isDisabled(),true)
      await mount(page.url())
      await page.getByRole('heading',{name:'Check the changed saved review',exact:true}).waitFor()
      await capture()
      await page.getByRole('button',{name:'Read the current saved review',exact:true}).click()
      await page.getByRole('heading',{name:'Review and approve your handoff',exact:true}).waitFor()
      assert.equal(await approve.isDisabled(),true,'Reading current state does not approve it')
    }else{
      assert.equal(await page.getByRole('button',{name:'Read the current saved review',exact:true}).count(),0)
      assert.equal(await approve.isDisabled(),true)
      await capture()
    }
  },{width,stale})
})
test('a cached reference for another conversation selection cannot navigate',{timeout:15000},async()=>{
  await scenario(async({page,requests})=>{
    assert.equal(await page.getByRole('button',{name:'Open saved portal review',exact:true}).isDisabled(),true)
    assert(!requests.some(request=>request.url.endsWith('/portal-preparation')))
  },{wrongSelection:true})
})
test('model prose alone cannot render the trusted portal review control',{timeout:15000},async()=>{
  await scenario(async({page,requests})=>{
    assert.equal(await page.getByRole('button',{name:'Open saved portal review',exact:true}).count(),0)
    assert(!requests.some(request=>request.url.endsWith('/portal-preparation')))
  },{forged:true})
})
for(const width of [1440,390])for(const change of ['expiry','document','facts','replaced'])test(`old assistant reference revalidates a ${change} handoff at ${width}px`,{timeout:25000},async()=>{
  await scenario(async({page,requests,portal,detail,mount,open})=>{
    const historical={handoff_id:'2a5be909-18bc-4773-8c62-000000000984',number:1,version:1,created_at:now,package:structuredClone(portal.package),progress:{},reconciliations:{}}
    portal.handoffs.push(historical);portal.record.handoff_id=historical.handoff_id
    portal.approval={approval_id:'2a5be909-18bc-4773-8c62-000000000985',expires_at:portal.package.expires_at,consumed_at:now,revoked_at:null}
    const jump=async()=>{await page.getByRole('button',{name:'Open saved portal review',exact:true}).click();await page.getByRole('button',{name:'Open saved portal review',exact:true}).waitFor({state:'hidden'})}
    await jump()
    await page.getByRole('heading',{name:'Register or use your existing account',exact:true}).waitFor()
    const reads=requests.filter(request=>request.url.endsWith('/portal-preparation')).length
    if(change==='expiry'){
      await page.clock.setFixedTime(new Date(portal.package.expires_at))
      portal.package_current=false
    }else if(change==='document'){
      // Backend validity and document metadata change without either reference revision changing.
      detail.documents[0].version++
      portal.package_current=false
    }else if(change==='facts'){
      portal.application_version++;portal.package_current=false
      portal.confirmed_application_facts.legal_name={key:'legal_name',value:'Synthetic corrected identity',version:2,confirmed_at:now}
    }else{
      portal.package=structuredClone(portal.package);portal.package.package_id=changedPackageId
      portal.record.revision++;portal.approval=null
    }
    let release
    const reread=new Promise(resolve=>{release=resolve})
    await page.route(`**/api/applications/${target}/portal-preparation`,async intercepted=>{await reread;await intercepted.fallback()},{times:1})
    await open();await jump() // Same old reference, with the existing panel already mounted.
    try{
      await page.getByText('Reading your saved preparation…',{exact:true}).waitFor()
      assert.equal(await page.getByRole('link',{name:'Open HIT’s portal',exact:true}).count(),0,'No cached continuation while the saved state is being revalidated')
    }finally{release()}
    const changedReference=['facts','replaced'].includes(change)
    const currentAction=change==='expiry'?'Review your expired package':change==='replaced'?'Review and approve your handoff':'Review your updated package'
    await page.getByRole('heading',{name:changedReference?'Check the changed saved review':currentAction,exact:true}).waitFor()
    assert(requests.filter(request=>request.url.endsWith('/portal-preparation')).length>reads,'Every explicit jump rereads canonical saved validity')
    await page.getByText('This handoff is history only; it does not authorize further portal work.',{exact:true}).waitFor()
    await page.getByText('Record what happened to this exact earlier step. This is not a request to perform or retry it.',{exact:true}).waitFor()
    assert(!(await page.locator('body').innerText()).includes('Complete this yourself on HIT.'))
    assert.equal(await page.getByRole('link',{name:'Open HIT’s portal',exact:true}).count(),0)
    assert.equal(await page.getByRole('link',{name:'Open HIT’s portal to check records',exact:true}).count(),1)
    assert.equal(await page.getByRole('button',{name:'Save my progress',exact:true}).isEnabled(),true)
    assert.equal(await page.getByRole('button',{name:'Save handoff and continue yourself',exact:true}).count(),0)
    if(changedReference){
      await page.getByRole('button',{name:'Read the current saved review',exact:true}).click()
      await page.getByRole('heading',{name:currentAction,exact:true}).waitFor()
    }
    if(change==='replaced')assert.equal(await page.getByRole('button',{name:'Approve this handoff',exact:true}).isDisabled(),true)
    if(process.env.LUMIO_PORTAL_PARITY_REPORT_DIR)await page.screenshot({path:path.join(process.env.LUMIO_PORTAL_PARITY_REPORT_DIR,`portal-parity-${change}-${width}.png`),animations:'disabled',fullPage:true})
    // Even an old navigation pin must surface uncertainty/reported truth before fresh review.
    historical.progress.submission={state:'outcome_unknown',recorded_at:now,provenance:'applicant_report'}
    portal.pending_steps=[{handoff_id:historical.handoff_id,step:'submission'}]
    portal.lifecycle.submission_unknown_at=now;portal.application_version++;portal.record.revision++;portal.package_current=false
    await mount(page.url())
    await page.getByRole('heading',{name:'Check an uncertain portal action',exact:true}).waitFor()
    await page.getByLabel('Step to update',{exact:true}).selectOption('submission')
    await page.getByLabel('What did you find?',{exact:true}).waitFor()
    historical.progress.submission.state='user_reported';portal.pending_steps=[]
    portal.lifecycle.submission_unknown_at=null;portal.lifecycle.applicant_reported_at=now
    await mount(page.url())
    await page.getByRole('heading',{name:'Wait for an update from HIT',exact:true}).waitFor()
    assert((await page.locator('body').innerText()).includes('not independently confirmed by HIT'))
  },{width})
})
