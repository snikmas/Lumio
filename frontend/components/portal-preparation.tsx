'use client'

import {useEffect, useRef, useState} from 'react'
import {api, ApiError, json, type Application, type Document, type PortalReviewReference} from '@/lib/workspace-api'
import styles from './portal-preparation.module.css'

type Fact = {key:string; value:string; version:number; confirmed_at:string}
type Choice = {document_id:string; version:number}
type Original = Choice & {sha256:string; filename:string; slot:string}
type Source = {url:string; checked_at:string; scope:string; excerpt:string; provenance:string}
type Step = {step:string; label:string; text:string}
type Route = {
  institution:string; faculty:string; programme:string; intake:string; award:string; destination:string
  duration_years:string; registration_note:string; registration_url:string; fact_labels:Record<string,string>
  documents:{slot:string; label:string; minimum:number; text:string}[]
  warnings:string[]; sources:Source[]; human_steps:Step[]
}
type Package = {
  package_id:string; application_id:string; application_version:number; preparation_revision:number
  actor:string; scope:Record<string,string|number|null>; instruction_language:string; facts:Fact[]
  documents:Original[]; warnings:string[]; destination:string; expires_at:string; digest:string
  human_steps:Step[]; sources:Source[]
}
type Approval = {approval_id:string; expires_at:string; revoked_at:string|null; consumed_at:string|null}
type Handoff = {
  handoff_id:string; number:number; version:number; created_at:string; package:Package
  progress:Record<string,{state:string; recorded_at:string; provenance:'applicant_report'}>
  reconciliations:Record<string,{result:string; recorded_at:string}>
}
type View = {
  available:boolean; reason?:string; route:Route
  record:{application_id:string; revision:number; instruction_language:string; registration_mode:string|null; studying_in_china:boolean|null; documents:Record<string,Choice[]>; handoff_id:string|null}
  application_version:number; scope:Record<string,string|null>
  lifecycle:{applicant_reported_at:string|null; submission_unknown_at:string|null; institution_receipt:{text:string}|null; result:{text:string}|null; award_phase:string}
  package:Package|null; package_current:boolean; approval:Approval|null; handoffs:Handoff[]
  pending_steps:{handoff_id:string; step:string}[]; review_issues:string[]; warnings:string[]
  confirmed_application_facts:Record<string,Fact>; linked_application_facts:Record<string,Fact>; fact_conflicts:Record<string,string[]>
}
type Created = {application_id:string; revision:number}
const title = 'Computer Science and Technology · master’s · 2027'
const phaseLabels:Record<string,string> = {unknown:'Not yet checked',inactive:'Not currently applying or receiving funding',applying:'Applying',accepting:'Considering or accepting an award',holding:'Receiving scholarship benefits'}
const statusLabels:Record<string,string> = {waiting:'Waiting for you',user_reported:'Completed — your report',outcome_unknown:'Needs checking'}
const sourceLabels:Record<string,string> = {public_official_guide:'HIT scholarship guide',public_official_major_list:'2027 master’s major list',public_official_portal_entry:'HIT portal introduction',public_official_registration:'HIT first-time registration'}
const message = (error:unknown) => error instanceof ApiError ? error.message : 'Could not read your saved preparation. Check saved records before retrying.'
function dateLabel(value:string, dateOnly=false) {
  const options:Intl.DateTimeFormatOptions = dateOnly
    ? {dateStyle:'medium',timeZone:'UTC'} : {dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Shanghai'}
  return new Intl.DateTimeFormat('en-GB',options).format(new Date(value)) + (dateOnly?'':' · China time (UTC+08:00)')
}
function factValue(fact:Fact) {
  if (['date_of_birth','graduation_date'].includes(fact.key) && /^\d{4}-\d{2}-\d{2}$/.test(fact.value)
    && Number.isFinite(Date.parse(`${fact.value}T00:00:00Z`))) return dateLabel(`${fact.value}T00:00:00Z`,true)
  return fact.value
}
function Sources({sources}:{sources:Source[]}) {
  return <details className={styles.sources}><summary>Official sources</summary>{sources.map(source=><div key={source.url}>
    <a href={source.url} target="_blank" rel="noreferrer">{sourceLabels[source.provenance]??'Official HIT source'}</a>
    <p>{source.excerpt}</p><small>{source.scope} · checked {dateLabel(source.checked_at,true)}</small>
  </div>)}</details>
}
function Scope({kind,award,language}:{kind:string|number|null;award:string|number|null;language:string}) {
  return <div className={styles.scope}><p>Harbin Institute of Technology · Faculty of Computing</p>
    <h3>{title}</h3><p>{kind==='scholarship'?award:'Admission preparation'} · {language} instruction</p></div>
}
function RegistrationNote({route}:{route:Route}) {
  return <p className={styles.notice}>{route.registration_note} <a href={route.registration_url} target="_blank" rel="noreferrer">Official registration guidance</a></p>
}
function NamedStart({linkedAdmissionId,linkedLanguage,onCreated}:{linkedAdmissionId?:string;linkedLanguage?:string;onCreated:(id:string)=>void}) {
  const [route,setRoute]=useState<Route|null>(null),[language,setLanguage]=useState(linkedLanguage??'')
  const [confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const lock=useRef(false),mounted=useRef(true),pending=useRef<Record<string,unknown>|null>(null)
  const key=`lumio-hit-preparation-start:${linkedAdmissionId??'admission'}`
  useEffect(()=>{
    mounted.current=true
    void api<Route>('/portal-pilot/route').then(value=>{if(mounted.current)setRoute(value)}).catch(error=>{if(mounted.current)setError(message(error))})
    try {const saved=JSON.parse(sessionStorage.getItem(key)??'null');if(saved?.action_id){pending.current=saved;setError('Check the earlier creation request to recover the same application.')}} catch {}
    return()=>{mounted.current=false}
  },[key])
  async function start() {
    if(lock.current||(!pending.current&&(!confirmed||!language)))return
    lock.current=true;setBusy(true);setError('')
    const request=pending.current??{action_id:crypto.randomUUID(),application_kind:linkedAdmissionId?'scholarship':'admission',instruction_language:language,linked_admission_id:linkedAdmissionId??null,confirmed_exact_route:true}
    pending.current=request
    try {sessionStorage.setItem(key,JSON.stringify(request))} catch {}
    try {
      const result=await api<Created>('/portal-pilot/applications',json(request))
      try {sessionStorage.removeItem(key)} catch {}
      pending.current=null
      if(mounted.current)onCreated(result.application_id)
    } catch(error) {
      if(error instanceof ApiError&&!['outcome_unknown','connection_failed'].includes(error.code)){
        pending.current=null;try {sessionStorage.removeItem(key)} catch {}
      }
      if(mounted.current)setError(message(error))
    } finally {lock.current=false;if(mounted.current)setBusy(false)}
  }
  return <section className={styles.content}>
    <Scope kind={linkedAdmissionId?'scholarship':'admission'} award={route?.award??'HIT International Students Scholarship'} language={language||'Choose your'}/>
    <p>{linkedAdmissionId?'Prepare a separate scholarship application linked to this admission, for the same applicant and teaching language.':'Prepare your details and selected documents here; continue yourself on HIT’s portal. Admission and scholarship applications stay separate.'}</p>
    {route&&<><RegistrationNote route={route}/><p>Chinese or English instruction · {route.duration_years} years. The scholarship window does not establish the admission deadline.</p><Sources sources={route.sources}/></>}
    <label>Instruction language<select aria-label="Instruction language" value={language} onChange={event=>setLanguage(event.target.value)} disabled={busy||Boolean(pending.current)||Boolean(linkedAdmissionId)}><option value="">Select a language</option><option>Chinese</option><option>English</option></select></label>
    <label className={styles.check}><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} disabled={busy||Boolean(pending.current)}/>This is the exact programme, intake and {linkedAdmissionId?'linked scholarship':'admission'} I want to prepare.</label>
    {error&&<p role="alert">{error}</p>}
    <button type="button" className="primary-button" disabled={busy||!route||(!pending.current&&(!confirmed||!language))} onClick={()=>void start()}>{busy?'Saving preparation…':pending.current?'Recover earlier creation request':linkedAdmissionId?'Prepare linked scholarship':'Start HIT preparation'}</button>
  </section>
}
export function PortalPreparationLauncher({onCreated}:{onCreated:(id:string)=>void}) {
  const [open,setOpen]=useState(false)
  return <details className={styles.panel} open={open} onToggle={event=>setOpen(event.currentTarget.open)}><summary>Prepare HIT · 2027 master’s</summary>{open&&<NamedStart onCreated={id=>{setOpen(false);onCreated(id)}}/>}</details>
}
function ExactPackage({value,route}:{value:Package;route:Route}) {
  return <section aria-label="Package to review" className={styles.package}>
    <Scope kind={value.scope.application_kind} award={value.scope.award} language={value.instruction_language}/>
    <p>Destination: <a href={value.destination} target="_blank" rel="noreferrer">HIT International Student Application System</a> <span className={styles.destination}>{value.destination}</span></p>
    <p>{value.scope.registration_mode==='existing_student'?'Existing HIT student account':'First-time registration · non-Gmail email required'}</p>
    <p>Approval expires {dateLabel(value.expires_at)}. This is a local review cutoff, not an assumed institutional closing time.</p>
    <dl className={styles.facts}>{value.facts.map(fact=><div key={fact.key}><dt>{route.fact_labels[fact.key]??'Confirmed applicant detail'}</dt><dd>{factValue(fact)}</dd></div>)}</dl>
    <h4>Selected originals</h4>
    {value.documents.length?<ul>{value.documents.map(doc=><li key={`${doc.slot}:${doc.document_id}`}><strong>{route.documents.find(rule=>rule.slot===doc.slot)?.label??'Document'}</strong>: {doc.filename} · version {doc.version}</li>)}</ul>:<p>No originals selected. This package is incomplete.</p>}
    <small>These are the reviewed versions. Use Documents to inspect current files; a current download is not a historical copy of this package.</small>
    <h4>Still needs your attention</h4><ul className={styles.warnings}>{value.warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul>
    <Sources sources={value.sources}/>
    <details><summary>Review audit details</summary><dl><dt>Application reference</dt><dd>{value.application_id}</dd><dt>Package reference</dt><dd>{value.package_id}</dd><dt>Integrity fingerprint</dt><dd><code>{value.digest}</code></dd></dl>
      <ul>{value.documents.map(doc=><li key={`${doc.slot}:${doc.document_id}`}>{doc.filename} · version {doc.version}<code>{doc.sha256}</code></li>)}</ul>
    </details>
  </section>
}
function nextHumanStep(handoff?:Handoff) {
  return handoff?.package.human_steps.find(item=>!(handoff.package.scope.registration_mode==='existing_student'&&item.step==='registration')&&handoff.progress[item.step]?.state!=='user_reported')
}
function referenceKey(reference?:PortalReviewReference) {
  return reference?`${reference.application_id}:${reference.application_version}:${reference.preparation_revision}:${reference.package_id??'none'}`:''
}
export function PortalPreparationPanel(props:{application:Application;documents:Document[];onUpdated:()=>void;reviewReference?:PortalReviewReference}) {
  const key=referenceKey(props.reviewReference)
  const [open,setOpen]=useState(Boolean(key))
  const panel=useRef<HTMLDetailsElement>(null)
  useEffect(()=>{if(key){setOpen(true);requestAnimationFrame(()=>{panel.current?.scrollIntoView({block:'start'});panel.current?.focus({preventScroll:true})})}},[props.reviewReference])
  return <details ref={panel} tabIndex={-1} className={styles.panel} open={open} onToggle={event=>setOpen(event.currentTarget.open)}><summary>HIT portal preparation</summary>{open&&<PreparationEditor key={props.application.application_id} {...props}/>}</details>
}
function PreparationEditor({application,documents,onUpdated,reviewReference}:{application:Application;documents:Document[];onUpdated:()=>void;reviewReference?:PortalReviewReference}) {
  const [view,setView]=useState<View|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const [facts,setFacts]=useState<Record<string,string>>({}),[selected,setSelected]=useState<Record<string,Choice[]>>({})
  const [china,setChina]=useState(''),[phase,setPhase]=useState('unknown'),[registration,setRegistration]=useState('')
  const [confirmed,setConfirmed]=useState(false),[sourcesChecked,setSourcesChecked]=useState(false),[approvedScope,setApprovedScope]=useState(false),[dirty,setDirty]=useState(false)
  const [handoffId,setHandoffId]=useState(''),[step,setStep]=useState('registration'),[progress,setProgress]=useState('user_reported')
  const [reconciliation,setReconciliation]=useState(''),[checkedOfficial,setCheckedOfficial]=useState(false)
  const [editing,setEditing]=useState(false)
  const stepControl=useRef<HTMLSelectElement>(null)
  const [acceptedReference,setAcceptedReference]=useState('')
  const expectedReview=referenceKey(reviewReference)
  const selectedHandoff=useRef(handoffId),selectedStep=useRef(step)
  selectedHandoff.current=handoffId;selectedStep.current=step
  // A newer user choice supersedes deferred UI writes, even if they later return to the same step.
  const selectionEpoch=useRef(0),pendingSelectionEpoch=useRef(0)
  const lock=useRef(false),mounted=useRef(true),pending=useRef<Record<string,unknown>|null>(null),readSequence=useRef(0)
  const path=`/applications/${encodeURIComponent(application.application_id)}/portal-preparation`
  async function load(reset=false,reconcileSelection=true) {
    const sequence=++readSequence.current,next=await api<View>(path)
    if(!mounted.current||sequence!==readSequence.current)return
    setView(next);setApprovedScope(false)
    if(next.record){
      setHandoffId(previous=>next.handoffs.some(h=>h.handoff_id===previous)?previous:next.pending_steps[0]?.handoff_id??next.record.handoff_id??'')
      if(reset){
        if(reconcileSelection&&next.package_current&&!next.pending_steps.length&&(!selectedHandoff.current||selectedHandoff.current===next.record.handoff_id)){
          const current=next.handoffs.find(item=>item.handoff_id===next.record.handoff_id&&item.package.package_id===next.package?.package_id)
          const following=nextHumanStep(current)
          if(following&&following.step!==selectedStep.current){
            setStep(following.step);setReconciliation('');setCheckedOfficial(false)
          }
        }
        setEditing(!next.package&&!next.handoffs.length&&!next.lifecycle.applicant_reported_at)
        // Shared facts are authoritative; linked facts are suggestions requiring confirmation.
        setFacts(Object.fromEntries(Object.entries({...next.linked_application_facts,...next.confirmed_application_facts}).map(([key,value])=>[key,value.value])))
        setSelected(next.record.documents);setChina(next.record.studying_in_china===null?'':String(next.record.studying_in_china));setPhase(next.lifecycle.award_phase);setRegistration(next.record.registration_mode??'')
        setConfirmed(false);setSourcesChecked(false);setDirty(false)
      }
    }
    return next
  }
  useEffect(()=>{mounted.current=true;setView(null);setError('');setAcceptedReference('');void load(true).catch(error=>{if(mounted.current)setError(message(error))});return()=>{mounted.current=false}},[path,reviewReference])
  async function act(body:Record<string,unknown>,reset=false) {
    if(lock.current||!view?.record)return
    lock.current=true;readSequence.current++;setBusy(true);setError('')
    const historyAction=body.action==='report'||body.action==='reconcile'
    const request:Record<string,unknown>=pending.current??{...body,action_id:crypto.randomUUID(),...(historyAction?{}:{expected_revision:view.record.revision,expected_application_version:view.application_version})}
    if(!pending.current)pendingSelectionEpoch.current=selectionEpoch.current
    const dispatchedEpoch=pendingSelectionEpoch.current
    const reporting=request.action==='report'||request.action==='reconcile'
    const dispatchedHandoff=reporting?request.handoff_id:selectedHandoff.current
    const dispatchedStep=reporting?request.step:selectedStep.current
    const ownsSelection=()=>selectionEpoch.current===dispatchedEpoch&&selectedHandoff.current===dispatchedHandoff&&selectedStep.current===dispatchedStep
    pending.current=request
    try {
      await api<Created>(path,json(request));pending.current=null
      if(mounted.current){
        if(ownsSelection()){
          if(request.action==='handoff')setHandoffId(String(request.action_id))
          if(['freeze','handoff','report'].includes(String(request.action)))setEditing(false)
        }
        // The action continuation owns auto-advance; its read must not independently reset it.
        const next=await load(reset,false)
        if(ownsSelection()&&request.action==='report'&&request.step!=='submission'&&request.state!=='outcome_unknown'
          &&request.handoff_id===view.record.handoff_id&&next?.package_current
          &&next.record.handoff_id===request.handoff_id&&next.application_version===view.application_version
          &&next.package?.package_id===view.package?.package_id){
          // This applicant's acknowledged progress kept the exact approved operation current.
          // A changed package, historical operation or uncertain/final outcome cannot rebind it.
          setAcceptedReference(expectedReview)
          const following=nextHumanStep(next.handoffs.find(item=>item.handoff_id===request.handoff_id))
          if(following){setStep(following.step);setReconciliation('');setCheckedOfficial(false)}
        }
        onUpdated()
      }
    } catch(error) {
      if(error instanceof ApiError&&!['outcome_unknown','connection_failed'].includes(error.code))pending.current=null
      if(mounted.current)setError(message(error))
    } finally {lock.current=false;if(mounted.current)setBusy(false)}
  }
  if(!view)return <div><p role="status">Reading your saved preparation…</p>{error&&<p role="alert">{error}</p>}<button type="button" className="outline-button" onClick={()=>void load(true).catch(error=>setError(message(error)))}>Read saved preparation</button></div>
  if(!view.record)return <p>{view.reason}</p>
  const pack=view.package,approval=view.approval,handoff=view.handoffs.find(h=>h.handoff_id===handoffId)
  const uncertain=view.pending_steps.length>0,submitted=Boolean(view.lifecycle.applicant_reported_at||view.lifecycle.institution_receipt||view.lifecycle.result)
  const stale=application.version>view.application_version,blocked=busy||Boolean(pending.current)
  const referenceChanged=Boolean(reviewReference && (
    reviewReference.application_id!==application.application_id
    || reviewReference.application_version!==view.application_version
    || reviewReference.preparation_revision!==view.record.revision
    || reviewReference.package_id!==(pack?.package_id??null)
  ) && acceptedReference!==expectedReview)
  const contentBlocked=blocked||stale||!view.available||uncertain||submitted||referenceChanged
  const packageArgs=pack?{package_id:pack.package_id,package_digest:pack.digest}:{}
  const approvalUsable=approval&&!approval.revoked_at&&!approval.consumed_at&&new Date(approval.expires_at).getTime()>Date.now()
  const packageExpired=Boolean(pack&&new Date(pack.expires_at).getTime()<=Date.now())
  const handoffCurrent=Boolean(handoff&&view.package_current&&!packageExpired&&!stale&&!dirty&&!referenceChanged&&handoff.package.package_id===pack?.package_id)
  const historyOnly=Boolean(handoff&&!handoffCurrent)
  const stepInfo=view.route.human_steps.find(item=>item.step===step)
  const selectedUnknown=handoff?.progress[step]?.state==='outcome_unknown'
  const nextStep=nextHumanStep(handoff)
  const nextAction=uncertain?'Check an uncertain portal action':submitted?'Wait for an update from HIT':referenceChanged?'Check the changed saved review':!view.available?'Recheck this application’s destination':dirty?'Save your updated details':!pack?'Confirm your details and documents':packageExpired?'Review your expired package':!view.package_current?'Review your updated package':handoffCurrent?nextStep?.label??'Check your application on HIT’s portal':approvalUsable?'Save your reviewed handoff':'Review and approve your handoff'
  function chooseHandoff(id:string) {selectionEpoch.current++;setHandoffId(id);setReconciliation('');setCheckedOfficial(false)}
  function chooseStep(value:string) {selectionEpoch.current++;setStep(value);setReconciliation('');setCheckedOfficial(false)}
  return <div className={styles.content}>
    <section aria-label="Next action" className={styles.nextAction}><small>YOUR NEXT STEP</small><h2>{nextAction}</h2>
      <p>{uncertain?'Check the exact earlier action on HIT before any retry. Other steps remain unchanged.':submitted?'Completion is recorded from your report or manually entered evidence, not independently confirmed by HIT.':historyOnly?'Review the current package before any further portal work. Earlier reporting and reconciliation remain available below.':'Lumio prepares a reference package. You complete registration, uploads and submission yourself on HIT’s portal.'}</p>
    </section>
    <Scope kind={view.scope.application_kind} award={view.scope.award} language={view.record.instruction_language}/>
    {!view.available&&<p role="alert">{view.reason} Earlier handoffs remain available below for reporting and reconciliation.</p>}
    {error&&<p role="alert">{error}</p>}
    {stale&&<p role="alert">The application changed. Reload saved details before continuing.</p>}
    {referenceChanged&&<div role="alert"><p>The saved review changed since this assistant reply. Its earlier package is not current; inspect the saved details before continuing.</p><button type="button" className="outline-button" disabled={busy} onClick={()=>void load(true).then(loaded=>{if(loaded)setAcceptedReference(expectedReview)}).catch(error=>setError(message(error)))}>Read the current saved review</button></div>}
    {dirty&&<p role="status">You have unsaved changes. Save and review a new package before approval.</p>}
    {pending.current&&<button type="button" disabled={busy} className="outline-button" onClick={()=>void act({},true)}>Recover earlier request</button>}
    <div className="action-row"><button type="button" className="outline-button" disabled={busy} onClick={()=>void load(true).catch(error=>setError(message(error)))}>Reload saved details (discard unsaved edits)</button></div>
    {view.pending_steps.map(pendingStep=>{
      const previous=view.handoffs.find(h=>h.handoff_id===pendingStep.handoff_id)
      return <button type="button" className="outline-button" key={`${pendingStep.handoff_id}:${pendingStep.step}`} onClick={()=>{chooseHandoff(pendingStep.handoff_id);setStep(pendingStep.step);setEditing(false);requestAnimationFrame(()=>{stepControl.current?.focus({preventScroll:true});stepControl.current?.scrollIntoView({block:'center'})})}}>Check {view.route.human_steps.find(item=>item.step===pendingStep.step)?.label.toLowerCase()} · handoff {previous?.number}</button>
    })}
    {view.available&&<>
      <details className={styles.editor} open={editing} onToggle={event=>setEditing(event.currentTarget.open)}><summary>Your details and documents</summary>
        <RegistrationNote route={view.route}/>
        {Object.keys(view.fact_conflicts).length>0&&<div role="alert"><p>Conflicting shared details need explicit confirmation: {Object.keys(view.fact_conflicts).map(key=>view.route.fact_labels[key]).join(', ')}. The current confirmed values are shown below.</p><details><summary>Compare conflicting details and sources</summary><dl>{Object.entries(view.fact_conflicts).map(([key,values])=><div key={key}><dt>{view.route.fact_labels[key]}</dt>{values.map((value,index)=><dd key={index}>{value}</dd>)}</div>)}</dl></details></div>}
        <form onChange={()=>setDirty(true)} onSubmit={event=>{event.preventDefault();void act({action:'save',facts:Object.fromEntries(Object.entries(facts).filter(([,value])=>value.trim())),confirmed_facts:true,confirmed_sources:true,registration_mode:registration,studying_in_china:china==='true',documents:selected,award_phase:phase},true)}}>
          <fieldset disabled={contentBlocked}><legend>Confirm details for this application</legend>
            <label>HIT account route<select aria-label="HIT account route" required value={registration} onChange={event=>setRegistration(event.target.value)}><option value="">Select your situation</option><option value="first_time">First-time applicant · non-Gmail registration</option><option value="existing_student">Current or former HIT student · existing account</option></select></label>
            <p>Passwords and verification codes stay on HIT’s website. Do not enter them here.</p>
            <div className={styles.fields}>{Object.entries(view.route.fact_labels).map(([key,label])=><label key={key}>{label}<input disabled={!registration||(key==='registration_email'&&registration==='existing_student')} required={['legal_name','passport_number'].includes(key)||(key==='registration_email'&&registration==='first_time')} type={['email','registration_email'].includes(key)?'email':'text'} maxLength={300} value={facts[key]??''} onChange={event=>setFacts(previous=>({...previous,[key]:event.target.value}))}/></label>)}</div>
            <label>Currently studying in China?<select aria-label="Currently studying in China?" required value={china} onChange={event=>setChina(event.target.value)}><option value="">Select your situation</option><option value="true">Yes · visa page and performance certificate needed</option><option value="false">No</option></select></label>
            <h4>Select the exact original versions</h4><p>Attach files through this application’s Documents controls first. Confidential recommendations remain with your referees.</p>
            {view.route.documents.map(rule=><details key={rule.slot}><summary>{rule.label} · {(selected[rule.slot]??[]).length} selected</summary><p>{rule.text}</p>{documents.length?documents.map(doc=>{
              const checked=(selected[rule.slot]??[]).some(value=>value.document_id===doc.document_id&&value.version===doc.version)
              return <label key={doc.document_id} className={styles.check}><input aria-label={`${rule.label}: ${doc.display_name||doc.filename} · version ${doc.version}`} type="checkbox" checked={checked} onChange={event=>setSelected(previous=>({...previous,[rule.slot]:event.target.checked?[...(previous[rule.slot]??[]).filter(value=>value.document_id!==doc.document_id),{document_id:doc.document_id,version:doc.version}]:(previous[rule.slot]??[]).filter(value=>value.document_id!==doc.document_id)}))}/>{doc.display_name||doc.filename} · version {doc.version}</label>
            }):<p>No originals attached to this application.</p>}</details>)}
            <label className={styles.check}><input type="checkbox" required checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/>I confirm these applicant details and the suitability of the selected document versions.</label>
            <label className={styles.check}><input type="checkbox" required checked={sourcesChecked} onChange={event=>setSourcesChecked(event.target.checked)}/>I rechecked the official sources and applicable dates. Eligibility and outstanding requirements still need review.</label>
            <button className="primary-button" disabled={!confirmed||!sourcesChecked}>Save confirmed details</button>
          </fieldset>
        </form>
      </details>
      {view.review_issues.length>0&&<ul className={styles.warnings}>{view.review_issues.map(issue=><li key={issue}>{issue}</li>)}</ul>}
      {!submitted&&<button type="button" className="outline-button" disabled={contentBlocked||dirty} onClick={()=>void act({action:'freeze'})}>Review prepared package</button>}
      {pack&&(!approval?.consumed_at?<>
        <ExactPackage value={pack} route={view.route}/>
        {!view.package_current&&<p role="alert">This review no longer matches the current details, document versions or expiry. Review a new package before approval.</p>}
        <label className={styles.check}><input type="checkbox" checked={approvedScope} onChange={event=>setApprovedScope(event.target.checked)}/>I reviewed this applicant, destination, programme, intake, award, language, selected versions, expiry and outstanding requirements. I approve only a local handoff; Lumio will not upload or submit. Fees, declarations and signatures remain mine.</label>
        <button type="button" className="primary-button" disabled={contentBlocked||dirty||!view.package_current||!approvedScope} onClick={()=>void act({action:'approve',...packageArgs})}>Approve this handoff</button>
        {approval&&<div className={styles.approval}><p>Approval {approval.revoked_at?'revoked':approval.consumed_at?'used':'saved'} · expires {dateLabel(approval.expires_at)}</p>
          <button type="button" className="outline-button" disabled={blocked||Boolean(approval.consumed_at)||Boolean(approval.revoked_at)} onClick={()=>void act({action:'revoke',...packageArgs,approval_id:approval.approval_id})}>Revoke approval</button>
          <button type="button" className="primary-button" disabled={contentBlocked||dirty||!view.package_current||!approvalUsable} onClick={()=>void act({action:'handoff',...packageArgs,approval_id:approval.approval_id})}>Save handoff and continue yourself</button>
        </div>}
      </>:<details><summary>Reviewed package</summary><ExactPackage value={pack} route={view.route}/></details>)}
    </>}
    {view.handoffs.length>0&&<section aria-label="Your portal progress" className={styles.progress}>
      <h3>Your portal progress</h3><p>Completed steps below are your reports, not an institutional receipt. A later handoff does not erase an earlier action.</p>
      <label>Handoff to update<select aria-label="Handoff to update" value={handoffId} onChange={event=>chooseHandoff(event.target.value)}>{view.handoffs.map(item=><option value={item.handoff_id} key={item.handoff_id}>Handoff {item.number} · {dateLabel(item.created_at)}{item.handoff_id===view.record.handoff_id?' · latest':''}</option>)}</select></label>
      {handoff&&<>
        <details><summary>Package reviewed for handoff {handoff.number}</summary><ExactPackage value={handoff.package} route={view.route}/></details>
        {historyOnly&&<p role="status">This handoff is history only; it does not authorize further portal work.</p>}
        <a className="outline-button" href={handoff.package.destination} target="_blank" rel="noreferrer">{historyOnly?'Open HIT’s portal to check records':'Open HIT’s portal'}</a>
        <ul className={styles.steps}>{view.route.human_steps.map(item=><li key={item.step}><span>{item.label}</span><strong>{statusLabels[handoff.progress[item.step]?.state??'waiting']}</strong></li>)}</ul>
        <p>Updating handoff {handoff.number}</p>
        <label>Step to update<select ref={stepControl} aria-label="Step to update" value={step} onChange={event=>chooseStep(event.target.value)}>{view.route.human_steps.map(item=><option value={item.step} key={item.step}>{item.label}</option>)}</select></label>
        <p>{historyOnly?'Record what happened to this exact earlier step. This is not a request to perform or retry it.':stepInfo?.text}</p>
        {handoff.progress[step]&&<small>Your report · {dateLabel(handoff.progress[step].recorded_at)}</small>}
        {selectedUnknown?<div className={styles.notice} role="alert"><p>Check this exact step on HIT before any retry. Checking it does not resolve other uncertain steps.</p>
          <label>What did you find?<select aria-label="What did you find?" value={reconciliation} onChange={event=>{selectionEpoch.current++;setReconciliation(event.target.value)}}><option value="">Select the result of your check</option><option value="not_sent">I verified this step was not completed</option><option value="reported_complete">I found this step completed · my report only</option></select></label>
          <label className={styles.check}><input type="checkbox" checked={checkedOfficial} onChange={event=>{selectionEpoch.current++;setCheckedOfficial(event.target.checked)}}/>I checked this step for this handoff in the official portal.</label>
          <button type="button" className="primary-button" disabled={blocked||!reconciliation||!checkedOfficial} onClick={()=>void act({action:'reconcile',handoff_id:handoff.handoff_id,expected_handoff_version:handoff.version,step,result:reconciliation,checked_official_records:true})}>Save this step’s reconciliation</button>
        </div>:<>
          <label>Your update<select aria-label="Your update" value={progress} onChange={event=>{selectionEpoch.current++;setProgress(event.target.value)}}><option value="user_reported">I completed this step</option><option value="waiting">Waiting for me</option><option value="outcome_unknown">I do not know the outcome</option></select></label>
          <button type="button" className="outline-button" disabled={blocked} onClick={()=>void act({action:'report',handoff_id:handoff.handoff_id,expected_handoff_version:handoff.version,step,state:progress})}>Save my progress</button>
        </>}
        <details><summary>{historyOnly?'Instructions saved with this handoff':'Instructions for all portal steps'}</summary><ol>{view.route.human_steps.map(item=><li key={item.step}><strong>{item.label}</strong><p>{item.text}</p></li>)}</ol></details>
      </>}
    </section>}
    {view.scope.application_kind==='scholarship'&&<details><summary>Scholarship stage and funding conditions</summary>
      <label>Current scholarship stage<select aria-label="Current scholarship stage" value={phase} onChange={event=>setPhase(event.target.value)}>{Object.entries(phaseLabels).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label>
      <button type="button" className="outline-button" disabled={blocked||!view.available} onClick={()=>void act({action:'award_phase',phase,confirmed_facts:true})}>Record scholarship stage</button><ul>{view.warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul>
    </details>}
    <Sources sources={view.route.sources}/>
    {view.available&&view.scope.application_kind==='admission'&&<details><summary>Prepare the linked scholarship separately</summary><NamedStart linkedAdmissionId={application.application_id} linkedLanguage={view.record.instruction_language} onCreated={()=>{onUpdated();setError('Scholarship preparation saved. Select its separate application record to continue.')}}/></details>}
  </div>
}
