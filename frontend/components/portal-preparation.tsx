'use client'

import PreparationNotice from './preparation-notice'
import * as responses from '@/lib/response-schemas'
import {saveRecoveryMarker, recoveryStorageMessage} from '../lib/recovery-storage'
import {useEffect, useRef, useState} from 'react'
import {api, ApiError, json, type Application, type Document, type PortalReviewReference} from '@/lib/workspace-api'
import {copy, portalLabel} from '../lib/preparation-labels'
import {usePreparationDrafts, type PortalEdit} from './preparation-provider'
import styles from './portal-preparation.module.css'

type Fact = responses.ResponseOf<typeof responses.PortalFactSchema>

type Source = responses.ResponseOf<typeof responses.PortalSourceSchema>

type Route = responses.ResponseOf<typeof responses.PortalRouteSchema>
type Package = responses.ResponseOf<typeof responses.PortalPackageSchema>

type Handoff = responses.ResponseOf<typeof responses.PortalHandoffSchema>
type View = responses.ResponseOf<typeof responses.PortalViewSchema>

const title = 'Computer Science and Technology · master’s · 2027'
const phaseLabels:Record<string,string> = {unknown:'Not yet checked',inactive:'Not currently applying or receiving funding',applying:'Applying',accepting:'Considering or accepting an award',holding:'Receiving scholarship benefits'}
const statusLabels:Record<string,string> = {waiting:'Waiting for you',user_reported:'Completed — your report',outcome_unknown:'Needs checking'}
const sourceLabels:Record<string,string> = {public_official_master_guide:'HIT master’s admissions guide',public_official_guide:'HIT scholarship guide',public_official_major_list:'2027 master’s major list',public_official_portal_entry:'HIT portal introduction',public_official_registration:'HIT first-time registration'}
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
  return <details className={styles.sources}><summary>{copy("Official sources", "官方来源")}</summary>{sources.map(source=><div key={source.url}>
    <a href={source.url} target="_blank" rel="noreferrer">{sourceLabels[source.provenance]??'Official HIT source'}</a>
    <p>{source.excerpt}</p><small>{source.scope} · checked {dateLabel(source.checked_at,true)}</small>
  </div>)}</details>
}
function Scope({kind,award,language}:{kind:string|number|null;award:string|number|null;language:string}) {
  return <div className={styles.scope}><p>{copy("Harbin Institute of Technology · Faculty of Computing", "哈尔滨工业大学 · 计算学部")}</p>
    <h3>{copy(title, "计算机科学与技术 · 硕士 · 2027")}</h3><p>{kind==='scholarship'?award:copy('Admission preparation', '入学申请准备')} · {copy(`${language} instruction`, language==='English'?'英文授课':language==='Chinese'?'中文授课':'选择授课语言')}</p></div>
}
function RegistrationNote({route}:{route:Route}) {
  return <p className={styles.notice}>{route.registration_note} <a href={route.registration_url} target="_blank" rel="noreferrer">{copy("Official registration guidance", "官方注册指南")}</a></p>
}
function NamedStart({linkedAdmissionId,linkedLanguage,onCreated}:{linkedAdmissionId?:string;linkedLanguage?:string;onCreated:(id:string)=>void}) {
  const [route,setRoute]=useState<Route|null>(null),[language,setLanguage]=useState(linkedLanguage??'')
  const [confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const lock=useRef(false),mounted=useRef(true),pending=useRef<Record<string,unknown>|null>(null)
  const key=`lumio-hit-preparation-start:${linkedAdmissionId??'admission'}`
  useEffect(()=>{
    mounted.current=true
    void api('/portal-pilot/route', responses.PortalRouteSchema).then(value=>{if(mounted.current)setRoute(value)}).catch(error=>{if(mounted.current)setError(message(error))})
    try {const saved=JSON.parse(sessionStorage.getItem(key)??'null');if(saved?.action_id){pending.current=saved;setError('Check the earlier creation request to recover the same application.')}} catch {}
    return()=>{mounted.current=false}
  },[key])
  async function start() {
    if(lock.current||(!pending.current&&(!confirmed||!language)))return
    lock.current=true;setBusy(true);setError('')
    const request=pending.current??{action_id:crypto.randomUUID(),application_kind:linkedAdmissionId?'scholarship':'admission',instruction_language:language,linked_admission_id:linkedAdmissionId??null,confirmed_exact_route:true,resume_existing:true}
    pending.current=request
    if (!saveRecoveryMarker(key,request)) {
      setError(recoveryStorageMessage)
      lock.current=false;setBusy(false)
      return
    }
    try {
      const result=await api('/portal-pilot/applications', responses.PortalCreatedSchema,json(request))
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
    <p>{linkedAdmissionId?copy("Prepare a separate scholarship application linked to this admission, for the same applicant and teaching language.", "为同一申请人和授课语言单独准备关联的奖学金申请。"):copy("Prepare your details and selected documents here; continue yourself on HIT’s portal. Admission and scholarship applications stay separate.", "在此准备资料和文档，再自行前往哈工大申请系统操作。入学与奖学金申请分别记录。")}</p>
    {route&&<><RegistrationNote route={route}/><p>{copy(`Chinese or English instruction · ${route.duration_years} years. The scholarship window does not establish the admission deadline.`,`中文或英文授课 · ${route.duration_years} 年。入学申请截止时间须单独核实。`)}</p>{route.sources.filter(source => source.provenance === 'public_official_master_guide').map(source => <p key={source.url}>{source.excerpt}</p>)}<p>{copy("Confirm the closing time with HIT before applying.", "申请前请向哈工大确认截止时间。")}</p><Sources sources={route.sources}/></>}
    <label>{copy("Instruction language", "授课语言")}<select aria-label={copy("Instruction language", "授课语言")} value={language} onChange={event=>setLanguage(event.target.value)} disabled={busy||Boolean(pending.current)||Boolean(linkedAdmissionId)}><option value="">{copy("Select a language", "选择授课语言")}</option><option value="Chinese">{copy("Chinese", "中文")}</option><option value="English">{copy("English", "英文")}</option></select></label>
    <label className={styles.check}><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} disabled={busy||Boolean(pending.current)}/>{copy(`This is the exact programme, intake and ${linkedAdmissionId?'linked scholarship':'admission'} I want to prepare.`,
      linkedAdmissionId ? '我已确认项目、入学批次和要准备的关联奖学金申请。' : '我已确认项目、入学批次和要准备的入学申请。')}</label>
    <p>{copy("Starting again opens your saved preparation for this route and teaching language. No forms are sent.", "再次开始将打开该申请路径和授课语言下已保存的记录。不会发送表单。")}</p>
    {error&&<p role="alert">{error}</p>}
    <button type="button" className="primary-button" disabled={busy||!route||(!pending.current&&(!confirmed||!language))} onClick={()=>void start()}>{busy?copy("Saving preparation…", "正在保存准备记录…"):pending.current?copy("Recover earlier creation request", "恢复之前的创建请求"):linkedAdmissionId?copy("Prepare linked scholarship", "准备关联奖学金申请"):copy("Start HIT preparation", "开始准备哈工大申请")}</button>
  </section>
}
export function PortalPreparationLauncher({onCreated,showProgramme=false}:{onCreated:(id:string)=>void;showProgramme?:boolean}) {
  const [open,setOpen]=useState(false)
  return <details className={styles.panel} open={open} onToggle={event=>setOpen(event.currentTarget.open)}><summary>{showProgramme ? copy('Prepare at HIT · ' + title, '准备哈工大申请 · 计算机科学与技术 · 硕士 · 2027') : copy("Prepare HIT · 2027 master’s", "准备哈工大 2027 年硕士申请")}</summary>{open&&<NamedStart onCreated={id=>{setOpen(false);onCreated(id)}}/>}</details>
}
function ExactPackage({value,route}:{value:Package;route:Route}) {
  return <section aria-label="Package to review" className={styles.package}>
    <Scope kind={value.scope.application_kind} award={value.scope.award} language={value.instruction_language}/>
    <p>Destination: <a href={value.destination} target="_blank" rel="noreferrer">HIT International Student Application System</a> <span className={styles.destination}>{value.destination}</span></p>
    <p>{value.scope.registration_mode==='existing_student'?'Existing HIT student account':'First-time registration · non-Gmail email required'}</p>
    <p>Approval expires {dateLabel(value.expires_at)}. This is a local review cutoff, not an assumed institutional closing time.</p>
    <dl className={styles.facts}>{value.facts.map(fact=><div key={fact.key}><dt>{portalLabel(fact.key, route.fact_labels[fact.key] ?? 'Confirmed applicant detail')}</dt><dd>{factValue(fact)}</dd></div>)}</dl>
    <h4>{copy("Selected originals", "已选原件")}</h4>
    {value.documents.length?<ul>{value.documents.map(doc=><li key={`${doc.slot}:${doc.document_id}`}><strong>{portalLabel(doc.slot, route.documents.find(rule=>rule.slot===doc.slot)?.label ?? 'Document')}</strong>: {doc.filename} · {copy("version", "版本")} {doc.version}</li>)}</ul>:<p>{copy("No originals selected. This package is incomplete.", "尚未选择原件。材料包不完整。")}</p>}
    <small>These are the reviewed versions. Use Documents to inspect current files; a current download is not a historical copy of this package.</small>
    <h4>{copy("Still needs your attention", "仍需留意的事项")}</h4><ul className={styles.warnings}>{value.warnings.map((warning,index)=><li key={index}><PreparationNotice text={warning}/></li>)}</ul>
    <Sources sources={value.sources}/>
    <details><summary>{copy("Review audit details", "查看审阅详情")}</summary><dl><dt>{copy("Application reference", "申请编号")}</dt><dd>{value.application_id}</dd><dt>{copy("Package reference", "材料包编号")}</dt><dd>{value.package_id}</dd><dt>{copy("Integrity fingerprint", "完整性指纹")}</dt><dd><code>{value.digest}</code></dd></dl>
      <ul>{value.documents.map(doc=><li key={`${doc.slot}:${doc.document_id}`}>{doc.filename} · {copy("version", "版本")} {doc.version}<code>{doc.sha256}</code></li>)}</ul>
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
  const {portal} = usePreparationDrafts()
  const key=referenceKey(props.reviewReference)
  const [open,setOpen]=useState(Boolean(key))
  const panel=useRef<HTMLDetailsElement>(null)
  useEffect(()=>{if(key){setOpen(true);requestAnimationFrame(()=>{panel.current?.scrollIntoView({block:'start'});panel.current?.focus({preventScroll:true})})}},[props.reviewReference])
  return <details ref={panel} tabIndex={-1} className={styles.panel} open={open} onToggle={event=>setOpen(event.currentTarget.open)}><summary>{copy("HIT portal preparation", "哈工大申请系统准备")}</summary>{open&&<PreparationEditor drafts={portal} key={props.application.application_id} {...props}/>}</details>
}
function PreparationEditor({application,documents,onUpdated,reviewReference,drafts}:{drafts:Map<string, PortalEdit>;application:Application;documents:Document[];onUpdated:()=>void;reviewReference?:PortalReviewReference}) {
  const [view,setView]=useState<View|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const id = application.application_id
  const [edit,setEdit] = useState(() => drafts.get(id))
  const [phase,setPhase] = useState('unknown')
  const dirty = Boolean(edit)
  const [confirmed,setConfirmed]=useState(false),[sourcesChecked,setSourcesChecked]=useState(false),[approvedScope,setApprovedScope]=useState(false)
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
  async function load(reset=false,reconcileSelection=true,discard?: PortalEdit) {
    const sequence=++readSequence.current,next=await api(path, responses.PortalViewSchema)
    if(!mounted.current||sequence!==readSequence.current)return
    if (next.record && next.record.application_id !== id) throw new Error('Application mismatch')
    if (discard && drafts.get(id) === discard) {
      drafts.delete(id)
      setEdit(undefined)
    }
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
        setEditing(drafts.has(id) || (!next.package && !next.handoffs.length && !next.lifecycle.applicant_reported_at))
        setPhase(next.lifecycle.award_phase)
        setConfirmed(false)
        setSourcesChecked(false)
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
      await api(path, responses.PortalCreatedSchema,json(request));pending.current=null
      if (request.action === 'save' && edit && drafts.get(id) === edit) {
        drafts.delete(id)
        if (mounted.current) setEdit(undefined)
      }
      if(mounted.current){
        if(ownsSelection()){
          if(request.action==='handoff')setHandoffId(String(request.action_id))
          if(['freeze','handoff','report'].includes(String(request.action)))setEditing(false)
        }
        // The action continuation owns auto-advance; its read must not independently reset it.
        const next=await load(reset,false)
        if(ownsSelection()&&request.action==='report'&&request.step!=='submission'&&request.state!=='outcome_unknown'
          &&request.handoff_id===view.record.handoff_id&&next?.record&&next.package_current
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
  if(!view)return <div><p role="status">{copy("Reading your saved preparation…", "正在读取已保存的准备记录…")}</p>{error&&<p role="alert">{error}</p>}<button type="button" className="outline-button" onClick={()=>void load(true).catch(error=>setError(message(error)))}>{copy("Read saved preparation", "读取已保存的准备记录")}</button></div>
  if (!view.record) {
    const unbound = 'No named preparation is bound to this application. Use manual source checks and human handoff.'
    return <p>{view.reason === unbound
      ? copy(unbound, '此申请尚未关联哈工大申请系统的准备记录。请自行核对官方来源并手动完成后续步骤。')
      : view.reason}</p>
  }
  const fields: PortalEdit = edit ?? {
    revision: view.record.revision,
    registration: view.record.registration_mode ?? '',
    china: view.record.studying_in_china === null ? '' : String(view.record.studying_in_china),
    documents: view.record.documents,
    facts: Object.fromEntries(Object.entries({...view.linked_application_facts, ...view.confirmed_application_facts})
      .map(([key, value]) => [key, value.value])),
  }
  const {facts, documents: selected, registration, china} = fields
  const changedRevision = fields.revision !== view.record.revision
  const originals = documents.filter(file => !file.format)
  const currentSelections = Object.fromEntries(Object.entries(selected).map(([slot, choices]) => [
    slot, choices.filter(choice => originals.some(file => file.document_id === choice.document_id && file.version === choice.version)),
  ]))
  const missingSelections = Object.keys(selected).some(slot => selected[slot].length !== currentSelections[slot].length)
  function update(changes: Partial<PortalEdit>) {
    const next = {...fields, ...changes}
    drafts.set(id, next)
    setEdit(next)
    setApprovedScope(false)
    setConfirmed(false)
    setSourcesChecked(false)
  }
  const pack=view.package,approval=view.approval,handoff=view.handoffs.find(h=>h.handoff_id===handoffId)
  const uncertain=view.pending_steps.length>0,submitted=Boolean(view.lifecycle.applicant_reported_at||view.lifecycle.institution_receipt||view.lifecycle.result)
  const stale=application.version>view.application_version,blocked=busy||Boolean(pending.current)
  const referenceChanged=Boolean(reviewReference && (
    reviewReference.application_id!==application.application_id
    || reviewReference.application_version!==view.application_version
    || reviewReference.preparation_revision!==view.record.revision
    || reviewReference.package_id!==(pack?.package_id??null)
  ) && acceptedReference!==expectedReview)
  const contentBlocked=blocked||changedRevision||stale||!view.available||uncertain||submitted||referenceChanged
  const packageArgs=pack?{package_id:pack.package_id,package_digest:pack.digest}:{}
  const approvalUsable=approval&&!approval.revoked_at&&!approval.consumed_at&&new Date(approval.expires_at).getTime()>Date.now()
  const packageExpired=Boolean(pack&&new Date(pack.expires_at).getTime()<=Date.now())
  const handoffCurrent=Boolean(handoff&&view.package_current&&!packageExpired&&!stale&&!dirty&&!referenceChanged&&handoff.package.package_id===pack?.package_id)
  const historyOnly=Boolean(handoff&&!handoffCurrent)
  const stepInfo=view.route.human_steps.find(item=>item.step===step)
  const selectedUnknown=handoff?.progress[step]?.state==='outcome_unknown'
  const nextStep=nextHumanStep(handoff)
  const nextAction=uncertain?copy("Check an uncertain portal action", "核实结果不明的申请操作"):submitted?copy("Wait for an update from HIT", "等待哈工大更新"):referenceChanged?copy("Check the changed saved review", "核对已变化的审阅记录"):!view.available?copy("Recheck this application’s destination", "重新核对此申请的目标院校和系统"):dirty?copy("Save your updated details", "保存修改后的资料"):!pack?copy("Confirm your details and documents", "确认资料和文档"):packageExpired?copy("Review your expired package", "重新核对已过期的材料包"):!view.package_current?copy("Review your updated package", "核对更新后的材料包"):handoffCurrent?nextStep?.label??copy("Check your application on HIT’s portal", "在哈工大申请系统核对申请"):approvalUsable?copy("Save your reviewed handoff", "保存核对过的交接记录"):copy("Review and approve your handoff", "核对并批准交接")
  function chooseHandoff(id:string) {selectionEpoch.current++;setHandoffId(id);setReconciliation('');setCheckedOfficial(false)}
  function chooseStep(value:string) {selectionEpoch.current++;setStep(value);setReconciliation('');setCheckedOfficial(false)}
  return <div className={styles.content}>
    <section aria-label={copy("Next action", "下一步")} className={styles.nextAction}><small>{copy("YOUR NEXT STEP", "下一步")}</small><h2>{nextAction}</h2>
      <p>{uncertain?'Check the exact earlier action on HIT before any retry. Other steps remain unchanged.':submitted?'Completion is recorded from your report or manually entered evidence, not independently confirmed by HIT.':historyOnly?'Review the current package before any further portal work. Earlier reporting and reconciliation remain available below.':copy("Lumio prepares a reference package. You complete registration, uploads and submission yourself on HIT’s portal.", "Lumio 会整理供参考的材料包。请本人在哈工大申请系统完成注册、上传和提交。")}</p>
    </section>
    <Scope kind={view.scope.application_kind} award={view.scope.award} language={view.record.instruction_language}/>
    {!view.available&&<p role="alert">{view.reason} Earlier handoffs remain available below for reporting and reconciliation.</p>}
    {error&&<p role="alert">{error}</p>}
    {stale&&<p role="alert">{copy("The application changed. Reload saved details before continuing.", "申请已有变化。请重新读取已保存的资料后再继续。")}</p>}
    {referenceChanged&&<div role="alert"><p>{copy("The saved review changed since this assistant reply. Its earlier package is not current; inspect the saved details before continuing.", "自助手回复以来，已保存的审阅记录发生变化。请先核对最新资料再继续。")}</p><button type="button" className="outline-button" disabled={busy} onClick={()=>void load(true).then(loaded=>{if(loaded)setAcceptedReference(expectedReview)}).catch(error=>setError(message(error)))}>{copy("Read the current saved review", "读取最新的审阅记录")}</button></div>}
    {dirty&&<p role="status">{copy("Unsaved edits stay in this tab until reload or close. Save and review a new package before approval.", "未保存的修改仅保留在当前标签页，刷新或关闭后会丢失。批准前请先保存并核对新的材料包。")}</p>}
    {changedRevision && <div>
      <p role="alert">{copy("The saved preparation changed while you were editing. Copy any changes you need before reloading the saved details.", "编辑期间已保存的准备记录发生变化。请先复制需要保留的修改，再重新读取资料。")}</p>
      <label>{copy("Your unsaved details (read only)", "未保存的资料（只读）")}
        <textarea readOnly rows={6} value={[
          registration && (registration === 'first_time' ? copy('First-time applicant', '首次申请') : copy('Existing HIT account', '已有哈工大账号')),
          china && (china === 'true' ? copy('Studying in China', '在中国学习') : copy('Not studying in China', '未在中国学习')),
          ...Object.entries(facts).map(([key, value]) => portalLabel(key, view.route.fact_labels[key] ?? key) + ' · ' + value),
          ...Object.entries(selected).flatMap(([slot, choices]) => choices.map(choice => {
            const label = view.route.documents.find(rule => rule.slot === slot)?.label ?? slot
            const file = originals.find(doc => doc.document_id === choice.document_id && doc.version === choice.version)
            const name = file?.display_name || file?.filename || copy('Unavailable original', '原件不可用')
            return [portalLabel(slot, label), name, copy('version', '版本') + ' ' + choice.version].join(' · ')
          })),
        ].filter(Boolean).join('\n')}/>
      </label>
    </div>}
    {missingSelections && !editing && view.available && <p role="alert">{copy("Open your details and documents to review changed originals.", "请打开“你的资料和文档”，核对变更后的原件。")}</p>}
    {pending.current&&<button type="button" disabled={busy} className="outline-button" onClick={()=>void act({},true)}>{copy("Recover earlier request", "恢复之前的请求")}</button>}
    <div className="action-row"><button type="button" className="outline-button" disabled={blocked} onClick={()=>void load(true,true,edit).catch(error=>setError(message(error)))}>{copy("Reload saved details (discard unsaved edits)", "重新读取已保存的资料（放弃未保存的修改）")}</button></div>
    {view.pending_steps.map(pendingStep=>{
      const previous=view.handoffs.find(h=>h.handoff_id===pendingStep.handoff_id)
      return <button type="button" className="outline-button" key={`${pendingStep.handoff_id}:${pendingStep.step}`} onClick={()=>{chooseHandoff(pendingStep.handoff_id);setStep(pendingStep.step);setEditing(false);requestAnimationFrame(()=>{stepControl.current?.focus({preventScroll:true});stepControl.current?.scrollIntoView({block:'center'})})}}>Check {view.route.human_steps.find(item=>item.step===pendingStep.step)?.label.toLowerCase()} · handoff {previous?.number}</button>
    })}
    {view.available&&<>
      <details className={styles.editor} open={editing} onToggle={event=>setEditing(event.currentTarget.open)}><summary>{copy("Your details and documents", "你的资料和文档")}</summary>
        <RegistrationNote route={view.route}/>
        {Object.keys(view.fact_conflicts).length>0&&<div role="alert"><p>Conflicting shared details need explicit confirmation: {Object.keys(view.fact_conflicts).map(key=>view.route.fact_labels[key]).join(', ')}. The current confirmed values are shown below.</p><details><summary>Compare conflicting details and sources</summary><dl>{Object.entries(view.fact_conflicts).map(([key,values])=><div key={key}><dt>{view.route.fact_labels[key]}</dt>{values.map((value,index)=><dd key={index}>{value}</dd>)}</div>)}</dl></details></div>}
        <form onSubmit={event=>{event.preventDefault();if(contentBlocked || missingSelections || !confirmed || !sourcesChecked)return;void act({action:'save',facts:Object.fromEntries(Object.entries(facts).filter(([,value])=>value.trim())),confirmed_facts:true,confirmed_sources:true,registration_mode:registration,studying_in_china:china==='true',documents:selected,award_phase:phase},true)}}>
          <fieldset disabled={contentBlocked}><legend>{copy("Confirm details for this application", "确认本次申请的资料")}</legend>
            <label>{copy("HIT account route", "哈工大账号类型")}<select aria-label={copy("HIT account route", "哈工大账号类型")} required value={registration} onChange={event=>update({registration:event.target.value})}><option value="">{copy("Select your situation", "请选择你的情况")}</option><option value="first_time">{copy("First-time applicant · non-Gmail registration", "首次申请 · 使用非 Gmail 邮箱注册")}</option><option value="existing_student">{copy("Current or former HIT student · existing account", "哈工大在校生或校友 · 使用已有账号")}</option></select></label>
            <p>{copy("Passwords and verification codes stay on HIT’s website. Do not enter them here.", "仅在哈工大网站输入密码和验证码。请勿在此填写。")}</p>
            <div className={styles.fields}>{Object.entries(view.route.fact_labels).map(([key,label])=><label key={key}>{portalLabel(key, label)}<input disabled={!registration||(key==='registration_email'&&registration==='existing_student')} required={['legal_name','passport_number'].includes(key)||(key==='registration_email'&&registration==='first_time')} type={['email','registration_email'].includes(key)?'email':'text'} maxLength={300} value={facts[key]??''} onChange={event=>update({facts:{...facts,[key]:event.target.value}})}/></label>)}</div>
            <label>{copy("Currently studying in China?", "目前是否在中国学习？")}<select aria-label={copy("Currently studying in China?", "目前是否在中国学习？")} required value={china} onChange={event=>update({china:event.target.value})}><option value="">{copy("Select your situation", "请选择你的情况")}</option><option value="true">{copy("Yes · visa page and performance certificate needed", "是 · 需提供签证页和在校表现证明")}</option><option value="false">{copy("No", "否")}</option></select></label>
            <h4>{copy("Select the exact original versions", "选择原件及具体版本")}</h4><p>{copy("Attach files through this application’s Documents controls first. Confidential recommendations remain with your referees.", "请先在此申请中关联文档。保密推荐信由推荐人保管。")}</p>
            {missingSelections && <div role="alert">
              <p>{copy("A selected original has changed or is no longer attached. Remove unavailable versions and choose the current files.", "选中的原件已更改或取消关联。请移除不可用的版本并重新选择当前文件。")}</p>
              <button type="button" className="outline-button" onClick={() => update({documents: currentSelections})}>{copy("Remove unavailable versions", "移除不可用的版本")}</button>
            </div>}
            {view.route.documents.map(rule=><details key={rule.slot}><summary>{portalLabel(rule.slot, rule.label)} · {(selected[rule.slot]??[]).length} {copy("selected", "项已选")}</summary><p>{rule.text}</p>{originals.length?originals.map(doc=>{
              const checked=(selected[rule.slot]??[]).some(value=>value.document_id===doc.document_id&&value.version===doc.version)
              return <label key={doc.document_id} className={styles.check}><input aria-label={`${portalLabel(rule.slot, rule.label)}: ${doc.display_name||doc.filename} · ${copy("version", "版本")} ${doc.version}`} type="checkbox" checked={checked} onChange={event => {
                const others = (selected[rule.slot] ?? []).filter(choice => choice.document_id !== doc.document_id)
                const choices = event.target.checked ? [...others, {document_id: doc.document_id, version: doc.version}] : others
                update({documents: {...selected, [rule.slot]: choices}})
              }}/>{doc.display_name||doc.filename} · {copy("version", "版本")} {doc.version}</label>
            }):<p>{copy("No originals attached to this application.", "此申请尚未关联原件。")}</p>}</details>)}
            <label className={styles.check}><input type="checkbox" required checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/>{copy("I confirm these applicant details and the suitability of the selected document versions.", "我确认上述申请人资料无误，且所选文件版本适用于此申请。")}</label>
            <label className={styles.check}><input type="checkbox" required checked={sourcesChecked} onChange={event=>setSourcesChecked(event.target.checked)}/>{copy("I rechecked the official sources and applicable dates. Eligibility and outstanding requirements still need review.", "我已复核官方来源和适用日期。资格及未完成的要求仍需核实。")}</label>
            <button className="primary-button" disabled={missingSelections||!confirmed||!sourcesChecked}>{copy("Save confirmed details", "保存已确认的资料")}</button>
          </fieldset>
        </form>
      </details>
      {view.review_issues.length>0&&<ul className={styles.warnings}>{view.review_issues.map(issue=><li key={issue}>{issue}</li>)}</ul>}
      {!submitted&&<button type="button" className="outline-button" disabled={contentBlocked||missingSelections||dirty} onClick={()=>void act({action:'freeze'})}>{copy("Review prepared package", "核对准备好的材料包")}</button>}
      {pack&&(!approval?.consumed_at?<>
        <ExactPackage value={pack} route={view.route}/>
        {!view.package_current&&<p role="alert">{copy("This review no longer matches the current details, document versions or expiry. Review a new package before approval.", "审阅记录与当前资料、文件版本或有效期不一致。批准前请重新核对材料包。")}</p>}
        <label className={styles.check}><input type="checkbox" checked={approvedScope} onChange={event=>setApprovedScope(event.target.checked)}/>{copy("I reviewed this applicant, destination, programme, intake, award, language, selected versions, expiry and outstanding requirements. I approve only a local handoff; Lumio will not upload or submit. Fees, declarations and signatures remain mine.", "我已核对申请人、目标院校与系统、项目、入学批次、奖项、语言、所选版本、有效期和尚未满足的要求。我只批准本机交接。Lumio 不会上传或提交。缴费、声明和签名均由我本人完成。")}</label>
        <button type="button" className="primary-button" disabled={contentBlocked||missingSelections||dirty||!view.package_current||!approvedScope} onClick={()=>void act({action:'approve',...packageArgs})}>{copy("Approve this handoff", "批准本次交接")}</button>
        {approval&&<div className={styles.approval}><p>Approval {approval.revoked_at?'revoked':approval.consumed_at?'used':'saved'} · expires {dateLabel(approval.expires_at)}</p>
          <button type="button" className="outline-button" disabled={blocked||Boolean(approval.consumed_at)||Boolean(approval.revoked_at)} onClick={()=>void act({action:'revoke',...packageArgs,approval_id:approval.approval_id})}>{copy("Revoke approval", "撤销批准")}</button>
          <button type="button" className="primary-button" disabled={contentBlocked||missingSelections||dirty||!view.package_current||!approvalUsable} onClick={()=>void act({action:'handoff',...packageArgs,approval_id:approval.approval_id})}>{copy("Save handoff and continue yourself", "保存交接记录并自行继续")}</button>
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
      <button type="button" className="outline-button" disabled={blocked||!view.available} onClick={()=>void act({action:'award_phase',phase,confirmed_facts:true})}>Record scholarship stage</button><ul>{view.warnings.map((warning,index)=><li key={index}><PreparationNotice text={warning}/></li>)}</ul>
    </details>}
    <Sources sources={view.route.sources}/>
    {view.available&&view.scope.application_kind==='admission'&&<details><summary>{copy("Prepare the linked scholarship separately", "单独准备关联的奖学金申请")}</summary><NamedStart linkedAdmissionId={application.application_id} linkedLanguage={view.record.instruction_language} onCreated={()=>{onUpdated();setError('Scholarship preparation saved. Select its separate application record to continue.')}}/></details>}
  </div>
}
