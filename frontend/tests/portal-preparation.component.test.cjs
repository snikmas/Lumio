// Actual components + production global/shell styles. All transport is intercepted; no server.
const assert = require('node:assert/strict')
const {test} = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const postcss = require('postcss')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const root = path.resolve(__dirname, '..')
const id = '2a5be909-18bc-4773-8c62-000000000871'
const other = '2a5be909-18bc-4773-8c62-000000000872'
const guide = 'https://studyathit.hit.edu.cn/18367/list.htm'
const destination = 'https://apply.hit.edu.cn/'
const now = '2026-12-08T12:00:00.000Z'
const labels = {registration:'Register or use your existing account',authentication:'Sign in to HIT',verification:'Complete verification',form_entry:'Enter application details',upload:'Upload your reviewed documents',fee:'Pay the application fee',declarations_signature:'Review declarations and sign',submission:'Complete your application'}
const instructions = {registration:'First-time applicants use a non-Gmail address. Existing students use their institution-provided account.',authentication:'Sign in yourself on HIT\'s official website. Your password stays there.',verification:'Complete verification on HIT; never paste codes here.',form_entry:'Check the major, intake, teaching language and application type.',upload:'Upload only the reviewed versions after checking portal constraints.',fee:'Pay the fee yourself on the official site.',declarations_signature:'Review the declarations and sign yourself.',submission:'Check the official portal outcome before any retry.'}
const route = {
  institution:'Harbin Institute of Technology',faculty:'Faculty of Computing',programme:'Computer Science and Technology',intake:'2027',award:'HIT International Students Scholarship',destination,duration_years:'2.5',
  registration_url:destination+'#/signIn',registration_note:'First-time HIT registration asks for a non-Gmail email. Current or former HIT students use their institution-provided account. This does not prohibit Gmail as a general contact address; Gmail inquiries do not guarantee portal notices. No forwarding or second mailbox is configured.',
  fact_labels:{legal_name:'Legal name (match passport)',email:'Contact email (optional)',registration_email:'Registration email',passport_number:'Passport number',nationality:'Nationality (eligibility needs individual review)',date_of_birth:'Date of birth',current_qualification:'Current qualification',graduation_date:'Graduation / expected graduation date'},
  documents:Object.entries({passport:'Passport',degrees:'Degree certificates',transcripts:'Academic transcripts',language:'Language evidence',study_plan:'Study plan',recommendations:'Recommendation letters',medical:'Medical examination',noncriminal:'Non-criminal record',china_study:'Current studies in China',supervisor:'Supervisor acceptance',achievements:'Awards and research'}).map(([slot,label])=>({slot,label,minimum:slot==='passport'?1:0,text:slot==='passport'?'Passport bio-page; expiry later than September 2027.':`Check the sourced ${label.toLowerCase()} requirements.`})),
  warnings:['Individual eligibility still needs checking.','Recommendation letters need two originals or a referee handoff.','Application fee amount is unverified; pay only on the official portal.'],
  sources:[{url:guide,checked_at:now,scope:'HIT Computing master’s · 2027 · linked scholarship',excerpt:'Public scholarship guide: applying simultaneously and receiving multiple scholarship benefits are distinct restrictions.',provenance:'public_official_guide'},{url:destination+'#/signIn',checked_at:now,scope:'HIT first-time registration only; not general contact email',excerpt:'Email (Please register with a non Gmail email)',provenance:'public_official_registration'}],
  human_steps:Object.entries(labels).map(([step,label])=>({step,label,text:instructions[step]})),
}
const original = {document_id:'2a5be909-18bc-4773-8c62-000000000873',version:2,filename:'<img src=x onerror=alert(1)> synthetic passport.pdf',kind:'identity',size:40}
const globalStyles = postcss.parse(fs.readFileSync(path.join(root,'app/globals.css'),'utf8'))
globalStyles.walkAtRules(rule=>{if(['import','theme','custom-variant'].includes(rule.name))rule.remove()})
const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const pen = require('../components/pen-workspace.module.css')
  const {PortalPreparationLauncher,PortalPreparationPanel} = require('../components/portal-preparation.tsx')
  const {PreparationProvider} = require('../components/preparation-provider.tsx')
  function App() {
    const [selected,select] = React.useState(sessionStorage.getItem('test-selected') || '')
    const [doc,setDoc] = React.useState(${JSON.stringify(original)})
    const choose=id=>{sessionStorage.setItem('test-selected',id);select(id)}
    window.replaceOriginal=()=>setDoc(previous=>({...previous,version:3}))
    return React.createElement('div',{className:pen.shell},React.createElement('main',{className:'page-content',style:{padding:'24px',maxWidth:'1100px'}},
      React.createElement('h1',null,'Application preparation'),
      React.createElement(PortalPreparationLauncher,{onCreated:choose}),
      selected&&React.createElement('label',{className:'task-selector'},'Selected application',React.createElement('select',{id:'application-select','aria-label':'Selected application',value:selected,onChange:event=>choose(event.target.value)},
        React.createElement('option',{value:'${id}'},'HIT · Computer Science and Technology · master’s · 2027 · Admission'),
        React.createElement('option',{value:'${other}'},'Other university · 2028 · Admission'))),
      selected&&React.createElement(PortalPreparationPanel,{key:selected,application:{application_id:selected,version:1,draft:{}},documents:[doc],onUpdated:()=>{}})))
  }
  createRoot(document.getElementById('root')).render(React.createElement(PreparationProvider,null,React.createElement(App)))
`,path.join(root,'tests/portal-preparation-entry.cjs'))

function initial() {
  return {available:true,route,record:{application_id:id,revision:1,instruction_language:'English',registration_mode:null,fact_keys:[],studying_in_china:null,documents:{},handoff_id:null},application_version:1,
    scope:{application_kind:'admission',award:null},lifecycle:{applicant_reported_at:null,submission_unknown_at:null,institution_receipt:null,result:null,award_phase:'unknown'},
    package:null,package_current:false,approval:null,handoffs:[],pending_steps:[],review_issues:[],warnings:route.warnings,confirmed_application_facts:{},linked_application_facts:{},fact_conflicts:{}}
}
async function scenario(run,{width=1440,loseCreation=false,holdSave=false}={}) {
  const browser=await chromium.launch({headless:true})
  let view=initial(),created=false,dropped=false,activeSaves=0
  const requests=[],errors=[],receipts=new Map()
  let started,release
  const entered=new Promise(resolve=>{started=resolve}),gate=new Promise(resolve=>{release=resolve})
  try {
    const page=await browser.newPage({viewport:{width,height:1000},serviceWorkers:'block'})
    await page.clock.setFixedTime(new Date(now))
    page.setDefaultTimeout(5000)
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',async intercepted=>{
      const request=intercepted.request(),url=new URL(request.url()),p=url.pathname
      const ok=data=>intercepted.fulfill({json:{ok:true,data}})
      assert.equal(url.origin,'https://portal-fixture.invalid','All external requests forbidden')
      if(p==='/')return intercepted.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><div id="root"></div></html>'})
      if(['/workspace/fonts/fraunces-normal.woff2','/workspace/fonts/fraunces-italic.woff2','/workspace/fonts/inter-normal.woff2'].includes(p))return intercepted.fulfill({contentType:'font/woff2',body:fs.readFileSync(path.join(root,'public',p))})
      if(p==='/api/bootstrap')return ok({csrf:'synthetic',route:'fixture',mode:'fixture'})
      if(p==='/api/portal-pilot/route')return ok(route)
      if(p==='/api/portal-pilot/applications'){
        const body=request.postDataJSON();requests.push({path:p,body})
        if(!receipts.has(body.action_id)){
          assert.equal(created,false,'One local application, including lost-response recovery')
          assert.equal(body.application_kind,'admission');assert.equal(body.instruction_language,'English');assert.equal(body.confirmed_exact_route,true)
          created=true;receipts.set(body.action_id,{application_id:id,revision:1})
        }
        if(loseCreation&&!dropped){dropped=true;return intercepted.abort('connectionreset')}
        return ok(receipts.get(body.action_id))
      }
      if(p===`/api/applications/${other}/portal-preparation`)return ok({available:false,reason:'This destination and intake are unsupported. Use a human handoff.'})
      if(p===`/api/applications/${id}/portal-preparation`){
        if(request.method()==='GET')return ok(structuredClone(view))
        const body=request.postDataJSON();requests.push({path:p,body})
        assert.equal(request.headers()['x-csrf-token'],'synthetic')
        if(receipts.has(body.action_id))return ok(receipts.get(body.action_id))
        const historyAction=['report','reconcile'].includes(body.action)
        if(!historyAction){assert.equal(body.expected_revision,view.record.revision);assert.equal(body.expected_application_version,view.application_version)}
        if(body.action==='save'){
          activeSaves++;assert.equal(activeSaves,1)
          if(holdSave){started();await gate}
          assert.equal(body.confirmed_facts,true);assert.equal(body.confirmed_sources,true)
          assert.equal(body.documents.passport[0].version,2)
          view.confirmed_application_facts=Object.fromEntries(Object.entries(body.facts).map(([key,value])=>[key,{key,value,version:1,confirmed_at:now}]))
          view.record.fact_keys=Object.keys(body.facts);view.record.registration_mode=body.registration_mode
          view.record.documents=body.documents;view.record.studying_in_china=body.studying_in_china
          view.application_version++;view.package=null;view.approval=null;activeSaves--
        }else if(body.action==='freeze'){
          view.package={package_id:'synthetic-package',application_id:id,application_version:view.application_version,preparation_revision:view.record.revision,actor:'local-applicant',scope:{...view.scope,registration_mode:view.record.registration_mode},instruction_language:'English',facts:Object.values(view.confirmed_application_facts),documents:[{...original,slot:'passport',sha256:'a'.repeat(64)}],warnings:route.warnings,destination,expires_at:'2026-12-09T12:00:00.000Z',digest:'b'.repeat(64),human_steps:route.human_steps,sources:route.sources}
          view.package_current=true
        }else if(body.action==='approve'){
          assert.equal(body.package_digest,view.package.digest)
          view.approval={approval_id:'synthetic-approval',expires_at:view.package.expires_at,consumed_at:null,revoked_at:null}
        }else if(body.action==='handoff'){
          assert.equal(body.approval_id,'synthetic-approval');view.approval.consumed_at=now
          view.handoffs.push({handoff_id:body.action_id,number:view.handoffs.length+1,version:1,created_at:now,package:structuredClone(view.package),progress:{},reconciliations:{},institution_confirmed:false})
          view.record.handoff_id=body.action_id
        }else if(historyAction){
          const handoff=view.handoffs.find(item=>item.handoff_id===body.handoff_id)
          assert(handoff,'The exact historical operation must exist')
          assert.equal(body.expected_handoff_version,handoff.version)
          if(body.action==='report')handoff.progress[body.step]={state:body.state,recorded_at:now,provenance:'applicant_report'}
          else {
            assert.equal(body.checked_official_records,true)
            assert.equal(handoff.progress[body.step].state,'outcome_unknown')
            handoff.progress[body.step]={state:body.result==='not_sent'?'waiting':'user_reported',recorded_at:now,provenance:'applicant_report'}
            handoff.reconciliations[body.step]={result:body.result,recorded_at:now}
          }
          handoff.version++;view.application_version++
          view.pending_steps=view.handoffs.flatMap(h=>Object.entries(h.progress).filter(([,p])=>p.state==='outcome_unknown').map(([step])=>({handoff_id:h.handoff_id,step})))
          view.package_current=false
        }else assert.fail(`Unexpected operation ${body.action}`)
        view.record.revision++
        const result={application_id:id,revision:view.record.revision};receipts.set(body.action_id,result)
        return ok(result)
      }
      assert.fail(`Unexpected request ${request.method()} ${p}`)
    })
    const mount=async(language='en')=>{
      await page.goto('https://portal-fixture.invalid/')
      await page.evaluate(value=>{document.documentElement.lang=value},language)
      await page.addStyleTag({content:globalStyles.toString()+bundle.css});await page.addScriptTag({content:bundle.script});await page.evaluate(()=>document.fonts.ready)}
    const screenshot=async state=>{if(process.env.LUMIO_PORTAL_REPORT_DIR)await page.screenshot({path:path.join(process.env.LUMIO_PORTAL_REPORT_DIR,`portal-fix-${state}-${width}.png`),fullPage:true})}
    await mount()
    await run({page,requests,view:()=>view,mount,entered,release,screenshot})
    assert.deepEqual(errors,[])
  }finally{release();await browser.close()}
}
async function create(page) {
  await page.getByText('Prepare HIT · 2027 master’s',{exact:true}).click()
  await page.getByLabel('Instruction language',{exact:true}).selectOption('English')
  await page.getByLabel(/^This is the exact programme/).check()
  await page.getByRole('button',{name:'Start HIT preparation',exact:true}).click()
  await page.getByLabel('Selected application',{exact:true}).waitFor()
}
async function edit(page) {
  await page.getByText('HIT portal preparation',{exact:true}).click()
  assert.equal(await page.getByLabel('Registration email',{exact:true}).isDisabled(),true)
  assert((await page.locator('body').innerText()).includes('First-time HIT registration asks for a non-Gmail email.'))
  await page.getByLabel('HIT account route',{exact:true}).selectOption('first_time')
  await page.getByLabel('Legal name (match passport)',{exact:true}).fill('Synthetic Applicant')
  await page.getByLabel('Registration email',{exact:true}).fill('synthetic@example.invalid')
  await page.getByLabel('Passport number',{exact:true}).fill('SYNTH-ONLY')
  await page.getByLabel('Currently studying in China?',{exact:true}).selectOption('false')
  await page.getByText('Passport · 0 selected',{exact:true}).click()
  await page.getByLabel(/^Passport: <img src=x/).check()
  await page.getByLabel(/^I confirm these applicant details/).check()
  await page.getByLabel(/^I rechecked the official sources/).check()
}
async function freeze(page) {
  await page.getByRole('button',{name:'Save confirmed details',exact:true}).dblclick()
  const button=page.getByRole('button',{name:'Review prepared package',exact:true})
  await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='Review prepared package').disabled)
  await button.click()
  await page.getByRole('region',{name:'Package to review',exact:true}).waitFor()
}
async function approve(page) {
  await page.getByLabel(/^I reviewed this applicant/).check()
  await page.getByRole('button',{name:'Approve this handoff',exact:true}).click()
  await page.getByRole('button',{name:'Save handoff and continue yourself',exact:true}).waitFor()
}
async function handoff(page) {
  await approve(page)
  await page.getByRole('button',{name:'Save handoff and continue yourself',exact:true}).click()
  await page.getByRole('region',{name:'Your portal progress',exact:true}).waitFor()
}

for(const width of [1440,390])test(`readable normal/review/uncertain/resumed workflow with exact versions at ${width}px`,{timeout:20000},async()=>{
  await scenario(async({page,requests,view,mount,screenshot})=>{
    await create(page);await edit(page)
    await screenshot('normal')
    await freeze(page)
    assert.equal(await page.locator('img').count(),0)
    const text=await page.locator('body').innerText()
    for(const raw of [id,'b'.repeat(64),'legal_name','passport_number','public_official_guide','2026-12-09T12:00:00'])assert(!text.includes(raw),`Audit value must not be primary content: ${raw}`)
    assert(text.includes('China time (UTC+08:00)'))
    assert.equal(await page.locator('a[href*="/download"]').count(),0,'A historical package never links mutable current bytes')
    await screenshot('review')
    await approve(page)
    await page.getByText('Your details and documents',{exact:true}).click()
    await page.getByLabel('Legal name (match passport)',{exact:true}).fill('Unsaved different applicant')
    assert.equal(await page.getByRole('button',{name:'Save handoff and continue yourself',exact:true}).isDisabled(),true)
    await page.getByRole('button',{name:'Reload saved details (discard unsaved edits)',exact:true}).click()
    await page.getByRole('button',{name:'Save handoff and continue yourself',exact:true}).click()
    await page.getByRole('region',{name:'Your portal progress',exact:true}).waitFor()
    await page.getByLabel('Step to update',{exact:true}).selectOption('submission')
    await page.getByLabel('Your update',{exact:true}).selectOption('outcome_unknown')
    await page.getByRole('button',{name:'Save my progress',exact:true}).click()
    await page.getByRole('heading',{name:'Check an uncertain portal action',exact:true}).waitFor()
    assert.equal(await page.getByRole('button',{name:'Review prepared package',exact:true}).isDisabled(),true)
    await page.getByRole('button',{name:'Check handoff 1 · Complete your application',exact:true}).click()
    await page.waitForFunction(()=>document.activeElement===document.querySelector('select[aria-label="Step to update"]'))
    await screenshot('uncertain')
    await page.getByLabel('What did you find?',{exact:true}).selectOption('not_sent')
    await page.getByLabel(/^I checked this step for this handoff/).check()
    await page.getByRole('button',{name:'Save this step’s reconciliation',exact:true}).click()
    await page.getByLabel('Your update',{exact:true}).waitFor()
    await mount();await page.getByText('HIT portal preparation',{exact:true}).click()
    await page.getByRole('region',{name:'Your portal progress',exact:true}).waitFor()
    assert.equal(view().handoffs[0].progress.submission.state,'waiting')
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true)
    await screenshot('resumed')
    assert.equal(requests.filter(request=>request.body.action==='save').length,1)
    assert.equal(requests.filter(request=>request.body.action==='handoff').length,1)
    assert.equal(requests.some(request=>['upload','submit','login','register'].includes(request.body.action)),false)
  },{width})
})

test('lost creation response reload recovers the same application and explicit route',{timeout:15000},async()=>{
  await scenario(async({page,requests,mount})=>{
    await page.getByText('Prepare HIT · 2027 master’s',{exact:true}).click()
    await page.getByLabel('Instruction language',{exact:true}).selectOption('English')
    await page.getByLabel(/^This is the exact programme/).check()
    await page.getByRole('button',{name:'Start HIT preparation',exact:true}).click()
    await page.getByRole('button',{name:'Recover earlier creation request',exact:true}).waitFor()
    await mount();await page.getByText('Prepare HIT · 2027 master’s',{exact:true}).click()
    await page.getByRole('button',{name:'Recover earlier creation request',exact:true}).click()
    await page.getByLabel('Selected application',{exact:true}).waitFor()
    assert.equal(requests.length,2);assert.equal(requests[0].body.action_id,requests[1].body.action_id)
  },{loseCreation:true})
})

test('navigation ignores late save completion for the previous application',{timeout:15000},async()=>{
  await scenario(async({page,entered,release})=>{
    await create(page);await edit(page)
    await page.getByRole('button',{name:'Save confirmed details',exact:true}).click();await entered
    await page.getByLabel('Selected application',{exact:true}).selectOption(other)
    await page.getByText('HIT portal preparation',{exact:true}).click()
    await page.getByText('This destination and intake are unsupported. Use a human handoff.',{exact:true}).waitFor()
    release();await page.waitForTimeout(30)
    assert.equal(await page.getByLabel('Selected application',{exact:true}).inputValue(),other)
    assert.equal(await page.getByLabel('Passport number',{exact:true}).count(),0)
  },{holdSave:true})
})

test('reload shows a changed shared name rather than shadowing it with a portal copy',{timeout:15000},async()=>{
  await scenario(async({page,view})=>{
    await create(page);await edit(page);await freeze(page)
    view().confirmed_application_facts.legal_name.value='Updated shared applicant'
    view().package_current=false;view().application_version++
    await page.getByRole('button',{name:'Reload saved details (discard unsaved edits)',exact:true}).click()
    await page.getByRole('heading',{name:'Review your updated package',exact:true}).waitFor()
    await page.getByText('Your details and documents',{exact:true}).click()
    assert.equal(await page.getByLabel('Legal name (match passport)',{exact:true}).inputValue(),'Updated shared applicant')
    await page.getByLabel(/^I reviewed this applicant/).check()
    assert.equal(await page.getByRole('button',{name:'Approve this handoff',exact:true}).isDisabled(),true)
  })
})

test('an earlier uncertain payment is selectable and reconciliation addresses only that handoff/step',{timeout:15000},async()=>{
  await scenario(async({page,view,requests})=>{
    await create(page);await edit(page);await freeze(page);await handoff(page)
    const first=view().handoffs[0],second=structuredClone(first)
    first.progress.fee={state:'outcome_unknown',recorded_at:now,provenance:'applicant_report'};first.version++
    second.handoff_id='2a5be909-18bc-4773-8c62-000000000874';second.number=2;second.progress={}
    view().handoffs.push(second);view().record.handoff_id=second.handoff_id
    view().pending_steps=[{handoff_id:first.handoff_id,step:'fee'}]
    await page.getByRole('button',{name:'Reload saved details (discard unsaved edits)',exact:true}).click()
    await page.getByRole('button',{name:'Check handoff 1 · Pay the application fee',exact:true}).click()
    assert.equal(await page.getByLabel('Handoff to update',{exact:true}).inputValue(),first.handoff_id)
    assert.equal(await page.getByLabel('Step to update',{exact:true}).inputValue(),'fee')
    await page.waitForFunction(()=>document.activeElement===document.querySelector('select[aria-label="Step to update"]'))
    await page.getByLabel('What did you find?',{exact:true}).selectOption('reported_complete')
    await page.getByLabel(/^I checked this step for this handoff/).check()
    await page.getByRole('button',{name:'Reload saved details (discard unsaved edits)',exact:true}).click()
    assert.equal(await page.getByLabel('Handoff to update',{exact:true}).inputValue(),first.handoff_id)
    assert.equal(await page.getByLabel('Step to update',{exact:true}).inputValue(),'fee')
    assert.equal(await page.getByLabel('What did you find?',{exact:true}).inputValue(),'reported_complete')
    assert.equal(await page.getByLabel(/^I checked this step for this handoff/).isChecked(),true)
    await page.getByRole('button',{name:'Save this step’s reconciliation',exact:true}).click()
    await page.getByLabel('Your update',{exact:true}).waitFor()
    const command=requests.at(-1).body
    assert.equal(command.handoff_id,first.handoff_id);assert.equal(command.step,'fee')
    assert.equal(Object.keys(second.progress).length,0)
    assert.equal(view().lifecycle.applicant_reported_at,null)
  })
})

test('reopening a current review preserves a deliberately selected historical step',{timeout:15000},async()=>{
  await scenario(async({page,view})=>{
    await create(page);await edit(page);await freeze(page);await handoff(page)
    const first=view().handoffs[0],second=structuredClone(first)
    second.handoff_id='2a5be909-18bc-4773-8c62-000000000874';second.number=2
    second.package.package_id='synthetic-replacement-package'
    second.progress.registration={state:'user_reported',recorded_at:now,provenance:'applicant_report'}
    view().handoffs.push(second);view().record.handoff_id=second.handoff_id
    view().package=structuredClone(second.package);view().package_current=true
    await page.getByRole('button',{name:'Reload saved details (discard unsaved edits)',exact:true}).click()
    await page.getByLabel('Handoff to update',{exact:true}).selectOption(first.handoff_id)
    await page.getByLabel('Step to update',{exact:true}).selectOption('fee')
    await page.getByRole('button',{name:'Reload saved details (discard unsaved edits)',exact:true}).click()
    assert.equal(await page.getByLabel('Handoff to update',{exact:true}).inputValue(),first.handoff_id)
    assert.equal(await page.getByLabel('Step to update',{exact:true}).inputValue(),'fee')
    await page.getByText('This handoff is history only; it does not authorize further portal work.',{exact:true}).waitFor()
    // A choice made while the canonical reread is pending must also win over its old closure.
    await page.getByLabel('Handoff to update',{exact:true}).selectOption(second.handoff_id)
    let entered,release
    const started=new Promise(resolve=>{entered=resolve}),paused=new Promise(resolve=>{release=resolve})
    await page.route(`**/api/applications/${id}/portal-preparation`,async intercepted=>{entered();await paused;await intercepted.fallback()},{times:1})
    await page.getByRole('button',{name:'Reload saved details (discard unsaved edits)',exact:true}).click()
    await started
    const response=page.waitForResponse(reply=>reply.url().endsWith(`/applications/${id}/portal-preparation`)&&reply.request().method()==='GET')
    try{
      await page.getByLabel('Handoff to update',{exact:true}).selectOption(first.handoff_id)
      await page.getByLabel('Step to update',{exact:true}).selectOption('fee')
    }finally{release()}
    await response
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    assert.equal(await page.getByLabel('Handoff to update',{exact:true}).inputValue(),first.handoff_id)
    assert.equal(await page.getByLabel('Step to update',{exact:true}).inputValue(),'fee')
  })
})

test('reopening the active uncertain handoff preserves its selected reconciliation identity',{timeout:15000},async()=>{
  await scenario(async({page,view,requests})=>{
    await create(page);await edit(page);await freeze(page);await handoff(page)
    const active=view().handoffs[0]
    active.progress.fee={state:'outcome_unknown',recorded_at:now,provenance:'applicant_report'};active.version++
    view().pending_steps=[{handoff_id:active.handoff_id,step:'fee'}]
    await page.getByRole('button',{name:'Reload saved details (discard unsaved edits)',exact:true}).click()
    await page.getByRole('button',{name:'Check handoff 1 · Pay the application fee',exact:true}).click()
    await page.getByLabel('What did you find?',{exact:true}).selectOption('not_sent')
    await page.getByLabel(/^I checked this step for this handoff/).check()
    await page.getByRole('button',{name:'Reload saved details (discard unsaved edits)',exact:true}).click()
    assert.equal(await page.getByLabel('Handoff to update',{exact:true}).inputValue(),active.handoff_id)
    assert.equal(await page.getByLabel('Step to update',{exact:true}).inputValue(),'fee')
    assert.equal(await page.getByLabel('What did you find?',{exact:true}).inputValue(),'not_sent')
    assert.equal(await page.getByLabel(/^I checked this step for this handoff/).isChecked(),true)
    await page.getByRole('button',{name:'Save this step’s reconciliation',exact:true}).click()
    await page.getByLabel('Your update',{exact:true}).waitFor()
    const command=requests.at(-1).body
    assert.equal(command.action,'reconcile');assert.equal(command.handoff_id,active.handoff_id)
    assert.equal(command.step,'fee');assert.equal(command.result,'not_sent')
    assert.equal(view().lifecycle.applicant_reported_at,null)
  })
})


test('HIT creation does not dispatch when its recovery identity cannot be retained', async()=>{
  await scenario(async({page,requests})=>{
    await page.evaluate(()=>{
      const original=Storage.prototype.setItem
      Storage.prototype.setItem=function(key,value){
        if(key.startsWith('lumio-hit-preparation-start:'))throw new DOMException('Synthetic storage denial','SecurityError')
        return original.call(this,key,value)
      }
    })
    await page.getByText('Prepare HIT · 2027 master’s',{exact:true}).click()
    await page.getByLabel('Instruction language',{exact:true}).selectOption('English')
    await page.getByLabel(/^This is the exact programme/).check()
    await page.getByRole('button',{name:'Start HIT preparation',exact:true}).click()
    await page.getByRole('alert').filter({hasText:'Enable site storage'}).waitFor()
    assert.equal(requests.filter(r=>r.path==='/api/portal-pilot/applications').length,0)
    assert.equal(await page.getByRole('button',{name:'Recover earlier creation request',exact:true}).isEnabled(),true)
  })
})

test('HIT edits survive collapse and switching, never restore confirmations, and can be discarded', async () => {
  await scenario(async ({page, requests}) => {
    await create(page)
    await edit(page)
    const summary = page.getByText('HIT portal preparation', {exact: true})
    const name = page.getByLabel('Legal name (match passport)', {exact: true})
    const selector = page.getByLabel('Selected application', {exact: true})
    await summary.click()
    await name.waitFor({state: 'detached'})
    await summary.click()
    assert.equal(await name.inputValue(), 'Synthetic Applicant')
    assert.equal(await page.getByLabel(/^I confirm these applicant details/).isChecked(), false)
    assert.equal(await page.getByLabel(/^I rechecked the official sources/).isChecked(), false)
    await selector.selectOption(other)
    await summary.click()
    await page.getByText(/This destination and intake are unsupported/).waitFor()
    assert.equal(await name.count(), 0)
    await selector.selectOption(id)
    await summary.click()
    assert.equal(await name.inputValue(), 'Synthetic Applicant')
    await page.getByText('Passport · 1 selected', {exact:true}).waitFor()
    assert.equal(await page.evaluate(() => [sessionStorage, localStorage].some(storage =>
      Object.values(storage).some(value => /Synthetic Applicant|SYNTH-ONLY/.test(value)))), false)
    await page.evaluate(() => window.replaceOriginal())
    const remove = page.getByRole('button', {name: 'Remove unavailable versions'})
    await remove.waitFor()
    await page.getByLabel(/^I confirm these applicant details/).check()
    await page.getByLabel(/^I rechecked the official sources/).check()
    assert.equal(await page.getByRole('button', {name: 'Save confirmed details'}).isDisabled(), true)
    await remove.click()
    await page.getByText('Passport · 0 selected', {exact:true}).waitFor()
    assert.equal(await page.getByLabel(/^I confirm these applicant details/).isChecked(), false)
    await page.getByRole('button', {name: 'Reload saved details (discard unsaved edits)'}).click()
    await page.getByText(/Unsaved edits stay/).waitFor({state: 'hidden'})
    assert.equal(await name.inputValue(), '')
    await summary.click()
    await name.waitFor({state: 'detached'})
    await summary.click()
    assert.equal(await name.inputValue(), '')
    assert.equal(requests.filter(row => row.body.action === 'save').length, 0)
  }, {width: 390})
})

test('Chinese portal recovery retains user-entered text and localizes stale versions', async () => {
  await scenario(async ({page}) => {
    await create(page)
    await edit(page)
    await page.getByText('HIT portal preparation', {exact: true}).click()
    await page.getByLabel('Legal name (match passport)').waitFor({state: 'detached'})
    await page.evaluate(() => {
      document.documentElement.lang = 'zh-CN'
      window.replaceOriginal()
    })
    await page.getByText('哈工大申请系统准备', {exact: true}).click()
    assert.equal(await page.getByLabel('法定姓名（与护照一致）').inputValue(), 'Synthetic Applicant')
    await page.getByRole('button', {name: '移除不可用的版本'}).click()
    await page.getByText('护照 · 0 项已选').click()
    await page.getByRole('checkbox', {name: /护照.*版本 3/}).waitFor()
    await page.getByRole('button', {name: /放弃未保存的修改/}).click()
    await page.getByText(/未保存的修改仅保留/).waitFor({state: 'hidden'})
    assert.equal(await page.getByLabel('法定姓名（与护照一致）').inputValue(), '')
  }, {width: 390})
})

test('Chinese review preserves original data and reconciles only a confirmed handoff step',async()=>{
  await scenario(async({page,mount,requests,view})=>{
    await create(page);await edit(page);await freeze(page)
    view().package.warnings=[...view().package.warnings,
      'Incomplete reference package: Degree certificates needs 1 explicitly selected original(s), or a human/referee handoff.']
    await mount('zh-CN')
    await page.getByText('哈工大申请系统准备',{exact:true}).click()
    const pack=page.getByRole('region',{name:'待核对的材料包',exact:true})
    await pack.getByText('Synthetic Applicant',{exact:true}).waitFor()
    assert.match(await pack.innerText(),/北京时间（UTC\+08:00）/)
    assert.ok((await pack.innerText()).includes(original.filename))
    await pack.getByText(/请为“学位证书”选择 1 份原件/).waitFor()
    assert.equal(await pack.getByRole('link',{name:/HIT International Student Application System/}).getAttribute('href'),destination)
    await pack.getByText('官方来源',{exact:true}).click()
    assert.equal(await pack.getByRole('link',{name:'哈工大奖学金指南'}).getAttribute('href'),guide)
    await pack.getByText(route.sources[0].excerpt,{exact:true}).waitFor()
    await pack.getByText(/核对日期 2026年12月8日/).first().waitFor()
    const action=name=>page.getByRole('button',{name,exact:true})
    assert.ok(await action('批准本次交接').isDisabled())
    await page.getByLabel(/^我已核对申请人/).check()
    await action('批准本次交接').click()
    await page.getByText(/批准已保存 · 有效期至/).waitFor()
    await action('保存交接记录并自行继续').click()
    const progress=page.getByRole('region',{name:'申请系统进度',exact:true})
    const step=progress.getByLabel('要更新的步骤',{exact:true})
    assert.equal(await progress.getByLabel('要更新的交接记录').inputValue(),view().record.handoff_id)
    await step.selectOption({label:'登录哈工大申请系统'})
    await progress.getByText('请本人登录哈工大官网，密码只在官网输入。',{exact:true}).first().waitFor()
    await step.selectOption({label:'缴纳申请费'})
    await progress.getByLabel('进度记录',{exact:true}).selectOption({label:'我不确定结果'})
    await action('保存进度').click()
    await action('核实交接 1 · 缴纳申请费').click()
    await progress.getByLabel('核实结果',{exact:true}).selectOption('not_sent')
    assert.ok(await action('保存这一步的核实结果').isDisabled())
    await progress.getByLabel('我已在官方申请系统核对本次交接的这一步。').check()
    await action('保存这一步的核实结果').click()
    await progress.getByLabel('进度记录',{exact:true}).waitFor()
    assert.equal(view().handoffs[0].progress.fee.state,'waiting')
    assert.equal(requests.at(-1).body.step,'fee')
    assert.equal(requests.at(-1).body.handoff_id,view().record.handoff_id)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true)
    assert.deepEqual(requests.slice(1).map(entry=>entry.body.action),['save','freeze','approve','handoff','report','reconcile'])
  },{width:390})
})

test('stale HIT edits are selectable by keyboard without enabling another save', async () => {
  await scenario(async ({page, view, requests}) => {
    await create(page)
    await edit(page)
    const summary = page.getByText('HIT portal preparation', {exact: true})
    await summary.click()
    await page.getByLabel('Legal name (match passport)').waitFor({state: 'detached'})
    view().record.revision++
    await summary.click()
    const recovered = page.getByRole('textbox', {name: 'Your unsaved details (read only)'})
    await recovered.focus()
    await recovered.press('Control+a')
    assert.ok(await recovered.evaluate(field => document.activeElement === field && field.readOnly
      && field.selectionStart === 0 && field.selectionEnd === field.value.length))
    assert.match(await recovered.inputValue(), /Synthetic Applicant/)
    assert.match(await recovered.inputValue(), /SYNTH-ONLY/)
    assert.ok(await page.getByRole('button', {name: 'Save confirmed details'}).isDisabled())
    assert.equal(requests.length, 1)
    await page.getByRole('button', {name: /Reload saved details/}).click()
    await recovered.waitFor({state: 'detached'})
    assert.equal(await page.getByLabel('Legal name (match passport)').inputValue(), '')
  }, {width: 390})
})
