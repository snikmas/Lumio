'use client'

import {useEffect, useRef, useState} from 'react'
import {api, json} from '@/lib/workspace-api'
import {currentLanguage} from '@/lib/language'
import type {Catalogue, Opportunity} from '@/lib/catalogue'
import {useAcademicLabel} from '@/lib/academic-names'
import {outlineText, type AssessmentEvidence, type AssessmentKind, type AssessmentListing, type AssessmentRecord} from '@/lib/assessments'
import styles from './assessment-panel.module.css'

const readerLabels = {balanced:'Balanced',sceptical:'Sceptical',opportunity:'Opportunity',fit_story:'Fit and story'}
const readerArt = {balanced:'balanced',sceptical:'sceptical',opportunity:'opportunity',fit_story:'fit'}
const labels = {matches:'Compare selected options',profile_review:'Review my profile',writing_review:'Review this draft',writing_outline:'Create an outline'}
const statusLabels = {preview:'Ready for your consent',running:'Review in progress',succeeded:'Completed',failed:'Could not complete',interrupted:'Interrupted'}

function Evidence({items,title}:{items:AssessmentEvidence[];title:string}) {
  if (!items.length) return null
  return <section><h4>{title}</h4><ul>{items.map((item,index)=><li key={index}>{item.text}{item.source_refs.length>0&&<details className={styles.references}><summary>Evidence references</summary><ul>{item.source_refs.map(ref=><li key={ref}>{ref}</li>)}</ul></details>}</li>)}</ul></section>
}

function OpportunityPicker({selected,onChange,disabled}:{selected:string[];onChange:(ids:string[])=>void;disabled:boolean}) {
  const [options,setOptions]=useState<Opportunity[]>([])
  const [state,setState]=useState<'loading'|'ready'|'error'>('loading')
  const [attempt,setAttempt]=useState(0)
  const [query,setQuery]=useState('')
  const label=useAcademicLabel()
  useEffect(()=>{
    let active=true
    async function read(){
      setState('loading')
      try {
        const items:Opportunity[]=[]
        let offset:number|null=0
        while(offset!==null){
          const page:Catalogue=await api<Catalogue>(`/catalogue?limit=100&offset=${offset}`)
          items.push(...page.entries)
          if(page.next_offset!==null&&page.next_offset<=offset)throw new Error('Invalid catalogue page')
          offset=page.next_offset
        }
        if(active){setOptions(items);setState('ready')}
      }catch{if(active)setState('error')}
    }
    void read()
    return()=>{active=false}
  },[attempt])
  const filtered=options.filter(item=>`${item.name} ${item.name_en??''} ${item.name_zh??''} ${item.target.institution??''}`.toLowerCase().includes(query.toLowerCase()))
  return <fieldset className={styles.picker} disabled={disabled}><legend>Programme or scholarship context <span>Choose up to 4</span></legend>
    {state==='loading'?<p role="status">Loading sourced options…</p>:state==='error'?<p role="alert">Options could not be loaded. <button className="outline-button" onClick={()=>setAttempt(value=>value+1)}>Reload options</button></p>:<>
      <label>Find an option<input value={query} onChange={event=>setQuery(event.target.value)} placeholder="Programme, scholarship or university"/></label>
      <div className={styles.optionList}>{filtered.length?filtered.map(item=><label key={item.opportunity_id}><input type="checkbox" checked={selected.includes(item.opportunity_id)} disabled={!selected.includes(item.opportunity_id)&&selected.length>=4} onChange={event=>onChange(event.target.checked?[...selected,item.opportunity_id]:selected.filter(id=>id!==item.opportunity_id))}/><span>{label(item.name)}<small>{label(item.target.institution??'')} · {item.kind==='programme'?'Programme':'Scholarship'}</small></span></label>):<p>No matching options.</p>}</div>
      <p>{selected.length} selected. Only these sourced records will be included.</p>
    </>}
  </fieldset>
}

export function AssessmentPanel({kind,draftId,disabled=false,view='all',onApplyOutline,onApplySuggestion}: {
  kind:AssessmentKind;draftId?:string;disabled?:boolean;view?:'all'|'readers'|'history'
  onApplyOutline?:(text:string,record:AssessmentRecord)=>void
  onApplySuggestion?:(before:string,after:string,record:AssessmentRecord)=>void
}) {
  const en=currentLanguage()==='en'
  const [selected,setSelected]=useState<string[]>([])
  const [record,setRecord]=useState<AssessmentRecord|null>(null)
  const [history,setHistory]=useState<AssessmentListing>({entries:[],total_count:0,next_offset:null})
  const [historyLoading,setHistoryLoading]=useState(true)
  const [historyError,setHistoryError]=useState('')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [consent,setConsent]=useState(false)
  const mounted=useRef(true)
  const sequence=useRef(0)
  const historySequence=useRef(0)
  const runActions=useRef(new Map<string,string>())
  const writing=kind==='writing_review'||kind==='writing_outline'
  const locked=busy||disabled
  const scope=`kind=${kind}${draftId?`&draft_id=${encodeURIComponent(draftId)}`:''}`
  async function loadHistory(offset=0){
    const request=++historySequence.current
    setHistoryLoading(true);setHistoryError('')
    try{
      const result=await api<AssessmentListing>(`/assessments?${scope}&limit=20&offset=${offset}`)
      if(mounted.current&&request===historySequence.current)setHistory(previous=>offset?{...result,entries:[...previous.entries,...result.entries]}:result)
    }catch{if(mounted.current&&request===historySequence.current)setHistoryError('Review history could not be loaded.')}
    finally{if(mounted.current&&request===historySequence.current)setHistoryLoading(false)}
  }
  useEffect(()=>{
    mounted.current=true
    setRecord(null);setConsent(false);setError('');setSelected([])
    setHistory({entries:[],total_count:0,next_offset:null})
    void loadHistory()
    return()=>{mounted.current=false;++sequence.current;++historySequence.current}
  },[kind,draftId])
  async function read(id:string){
    const request=++sequence.current
    setBusy(true);setError('');setConsent(false)
    try{const result=await api<AssessmentRecord>(`/assessments/${id}`);if(mounted.current&&request===sequence.current)setRecord(result)}
    catch{if(mounted.current&&request===sequence.current)setError('This review could not be loaded. Refresh the saved result to check its status.')}
    finally{if(mounted.current&&request===sequence.current)setBusy(false)}
  }
  async function preview(){
    const request=++sequence.current
    setBusy(true);setError('');setConsent(false);setRecord(null)
    try{
      const result=await api<AssessmentRecord>('/assessments/preview',json({action_id:crypto.randomUUID(),kind,...(writing?{draft_id:draftId}:{opportunity_ids:selected})}))
      if(mounted.current&&request===sequence.current){setRecord(result);void loadHistory()}
    }catch(error){if(mounted.current&&request===sequence.current)setError((error as Error).message)}
    finally{if(mounted.current&&request===sequence.current)setBusy(false)}
  }
  async function run(){
    if(!record||!consent||record.status!=='preview'||record.stale)return
    const snapshot=record
    const request=++sequence.current
    const action=runActions.current.get(snapshot.assessment_id)??crypto.randomUUID()
    runActions.current.set(snapshot.assessment_id,action)
    setBusy(true);setError('')
    try{
      const result=await api<AssessmentRecord>(`/assessments/${snapshot.assessment_id}/run`,json({action_id:action,expected_fingerprint:snapshot.fingerprint,consent:true}))
      if(mounted.current&&request===sequence.current){setRecord(result);setConsent(false);void loadHistory()}
    }catch(error){if(mounted.current&&request===sequence.current){setError(`${(error as Error).message} Refresh the saved result before starting a new review.`);setConsent(false)}}
    finally{if(mounted.current&&request===sequence.current)setBusy(false)}
  }
  const result=record?.result
  const canApply=!!record&&record.status==='succeeded'&&!record.stale&&!locked
  return <div className={styles.panel}>
    {view!=='history'&&<section className={styles.start} aria-label="Start an AI assessment">
      <h2>{en?labels[kind]:kind==='matches'?'比较所选项目':kind==='profile_review'?'审阅我的资料':kind==='writing_outline'?'创建提纲':'审阅此文稿'}</h2>
      <p>{writing?'Start with your saved prompt and draft.':'Use your confirmed profile and the sourced options you choose.'} You can inspect everything before it is sent to the selected AI provider.</p>
      {!writing&&<OpportunityPicker selected={selected} disabled={locked} onChange={ids=>{setSelected(ids);setRecord(null);setConsent(false)}}/>}
      {kind==='profile_review'&&<p className={styles.hint}>A programme is optional. Four readers will consider your evidence, open questions and next steps.</p>}
      {disabled&&<p role="status">Finish saving your changes before starting or applying a review.</p>}
      <button className="primary-button" disabled={locked||(writing&&!draftId)||(kind==='matches'&&!selected.length)} onClick={()=>void preview()}>{busy?'Working…':'Preview review inputs'}</button>
    </section>}
    {error&&<p className={styles.error} role="alert">{error}</p>}
    {record&&<section className={styles.record} aria-label="Saved AI assessment">
      <div className={styles.recordMeta}><strong>{statusLabels[record.status]}</strong><span>{new Date(record.created_at).toLocaleString()}</span><span>{record.route}</span></div>
      {record.fixture&&<p className={styles.warning}>Synthetic fixture result. No live AI review was performed.</p>}
      {record.stale&&<p className={styles.warning} role="status">Your inputs have changed since this review. Create a new preview to review the current version.</p>}
      <details className={styles.inputs} open={record.status==='preview'}><summary>Inputs for this review</summary><p>Profile version {record.inputs.profile_version}{record.inputs.draft_version!=null?` · Draft version ${record.inputs.draft_version} · Prompt version ${record.inputs.brief_version}`:''}</p>{record.inputs.opportunities.length>0&&<ul>{record.inputs.opportunities.map(item=><li key={item.id}>{item.label}</li>)}</ul>}<p>Exact data shared with the selected provider:</p><pre>{JSON.stringify(record.inputs.data,null,2)}</pre></details>
      {record.status==='preview'&&!record.stale&&<div className={styles.consent}><label><input type="checkbox" checked={consent} disabled={locked} onChange={event=>setConsent(event.target.checked)}/><span>I agree to send these displayed inputs to {record.route} for this review.</span></label><button className="primary-button" disabled={!consent||locked} onClick={()=>void run()}>Run AI review</button></div>}
      {record.status==='running'&&<p role="status">This review is still running. You can leave this page and return to its history. Refresh to check for a saved result.</p>}
      {record.error&&<p className={styles.error} role="alert">{record.error.message} Create a new preview to try again.</p>}
      <button className="outline-button" disabled={busy} onClick={()=>void read(record.assessment_id)}>Refresh saved result</button>
      {result&&<div className={styles.result}><p className={styles.opinion}>AI perspective based on the displayed inputs. Check requirements with the institution; this is not an admission decision or probability.</p>
        <h2>{result.summary}</h2>
        {view!=='readers'&&<><Evidence title="Supporting evidence" items={result.evidence}/><Evidence title="Questions to resolve" items={result.concerns}/>{result.actions.length>0&&<section><h3>Suggested next steps</h3><ul>{result.actions.map((action,index)=><li key={index}>{action}</li>)}</ul></section>}</>}
        {result.readers.length>0&&<div className={styles.readers}>{result.readers.map(reader=><section key={reader.perspective}><header><img src={`/workspace/art/reader-${readerArt[reader.perspective]}.webp`} alt=""/><h3>{readerLabels[reader.perspective]}</h3></header><strong>{reader.takeaway}</strong><p>{reader.impression}</p><Evidence title="Evidence" items={reader.evidence}/><Evidence title="Open questions" items={reader.concerns}/></section>)}</div>}
        {result.matches.map(match=><section className={styles.match} key={match.opportunity_id}><h3>{record.inputs.opportunities.find(item=>item.id===match.opportunity_id)?.label??'Selected option'}</h3><span className={styles.status}>{match.status.replaceAll('_',' ')}</span><p>{match.rationale}</p><ul>{match.requirements.map((requirement,index)=><li key={index}><strong>{requirement.status==='supported'?'Evidence available':requirement.status==='gap'?'Gap to address':'Not established'}: </strong>{requirement.text}{requirement.source_refs.length>0&&<details className={styles.references}><summary>Evidence references</summary><ul>{requirement.source_refs.map(ref=><li key={ref}>{ref}</li>)}</ul></details>}</li>)}</ul></section>)}
        {result.rubric.length>0&&<dl className={styles.rubric}>{result.rubric.map((item,index)=><div key={index}><dt>{item.criterion}</dt><dd>{item.assessment}</dd></div>)}</dl>}
        {result.outline.length>0&&<section><h3>Suggested outline</h3>{result.outline.map((section,index)=><section key={index}><h4>{section.heading}</h4><ul>{section.points.map((point,i)=><li key={i}>{point}</li>)}</ul></section>)}{onApplyOutline&&<button className="outline-button" disabled={!canApply} onClick={()=>onApplyOutline(outlineText(result),record)}>Use outline in editor</button>}</section>}
        {result.suggestions.length>0&&<section><h3>Proposed revisions</h3>{result.suggestions.map((suggestion,index)=><section className={styles.suggestion} key={index}><p><strong>Current passage</strong></p><blockquote>{suggestion.before}</blockquote><p><strong>Suggested passage</strong></p><blockquote>{suggestion.after}</blockquote><p>{suggestion.reason}</p>{onApplySuggestion&&<button className="outline-button" disabled={!canApply} onClick={()=>onApplySuggestion(suggestion.before,suggestion.after,record)}>Use this revision in editor</button>}</section>)}</section>}
      </div>}
    </section>}
    <section className={styles.history} aria-label="AI assessment history"><header><h2>{writing?'Draft review history':'Review history'}</h2><button className="outline-button" disabled={historyLoading} onClick={()=>void loadHistory()}>Refresh history</button></header>
      {historyError?<p role="alert">{historyError}</p>:historyLoading&&!history.entries.length?<p role="status">Loading review history…</p>:!history.entries.length?<p>No reviews saved yet. Open Analysis or start with a preview to create one.</p>:<ul>{history.entries.map(item=><li key={item.assessment_id}><button disabled={busy} onClick={()=>void read(item.assessment_id)}><span>{new Date(item.created_at).toLocaleString()}</span><strong>{statusLabels[item.status]}{item.stale?' · Inputs changed':''}</strong><small>{item.inputs.opportunities.map(option=>option.label).join(', ')||'Profile and saved writing context'}</small></button></li>)}</ul>}
      {history.next_offset!==null&&<button className="outline-button" disabled={historyLoading} onClick={()=>void loadHistory(history.next_offset!)}>Load older reviews</button>}
    </section>
  </div>
}
