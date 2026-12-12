'use client'

import {useEffect, useState} from 'react'
import {z} from 'zod/v4'
import {api, json} from '@/lib/workspace-api'

const ruleSchema = z.object({award_key:z.string(), intake:z.string(), applicant_category:z.string(), action:z.string(), scope:z.string(), text:z.string()})
const viewSchema = z.object({
  action:z.string(), application_version:z.number(), reviews:z.array(z.object({token:z.string(), reviewed:z.boolean()})), rules:z.array(ruleSchema), source_urls:z.array(z.string()),
  conflicts:z.array(z.object({application_id:z.string(),institution:z.string().nullable(),phase:z.string(),rule:z.string(),source_urls:z.array(z.string())})),
  unknowns:z.array(z.string()), linked_admission_id:z.string().nullable(),
  dependency:z.object({consideration:z.string(),portal_url:z.string().nullable(),account:z.string().nullable(),required_application_number:z.string().nullable(),prerequisite:z.string().nullable(),deadline_text:z.string().nullable()}).nullable(),
})
type View = z.infer<typeof viewSchema>

export function FundingRulesPanel({applicationId,revision}:{applicationId:string;revision:number}) {
  const [open,setOpen]=useState(false),[action,setAction]=useState('applying')
  const [view,setView]=useState<View|null>(null),[error,setError]=useState(''),[retry,setRetry]=useState(0)
  useEffect(()=>{
    if(!open)return
    let current=true
    setView(null);setError('')
    void api(`/applications/${encodeURIComponent(applicationId)}/funding-rules?action=${action}`,viewSchema)
      .then(result=>{if(current)setView(result)})
      .catch(()=>{if(current)setError('Could not check funding rules. Reload before relying on an earlier check.')})
    return ()=>{current=false}
  },[applicationId,revision,action,open,retry])
  async function confirm(token:string) {
    if(!view)return
    try {
      await api(`/applications/${encodeURIComponent(applicationId)}/funding-rules/confirm`,viewSchema,
        json({expected_version:view.application_version,review_token:token,checked_official_source_and_scope:true}))
      setRetry(value=>value+1)
    } catch {setView(null);setError('Rule changed or confirmation failed. Recheck the saved official scope.')}
  }
  return <details open={open} onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>Funding steps and award conflicts</summary>
    <label>Check before this action <select value={action} onChange={event=>setAction(event.target.value)}>
      <option value="applying">Applying</option><option value="accepting">Accepting an award</option><option value="holding">Holding scholarship benefits</option>
    </select></label>
    <p>A rule about holding benefits does not by itself prohibit applying. Unrelated admission applications remain available.</p>
    {error&&<p role="alert">{error}</p>}
    {!view&&!error&&<p role="status">Checking saved award rules…</p>}
    <button type="button" className="outline-button" onClick={()=>setRetry(value=>value+1)}>Recheck current records</button>
    {view&&<>
      {view.conflicts.map(conflict=><div role="alert" key={`${conflict.application_id}:${conflict.rule}`}>
        <p><strong>Resolve before {action}:</strong> {conflict.institution||'Another university'} · {conflict.phase} · application reference {conflict.application_id}</p>
        <p>{conflict.rule}</p>
        {conflict.source_urls.map(url=><p key={url}><a href={url} target="_blank" rel="noreferrer">Read the official restriction</a></p>)}
        <p>Choose which award to pursue, or verify the scope with the university before continuing. Update the other application’s phase only after confirming its actual status.</p>
      </div>)}
      {view.unknowns.map(text=><p role="status" key={text}>{text}</p>)}
      {!!view.rules.length&&<details><summary>Recorded rules and scope — review candidates before relying on them</summary><ul>{view.rules.map((rule,index)=><li key={index}>{rule.action}: {rule.text}<br/>{rule.award_key} · {rule.intake} · {rule.applicant_category} · {rule.scope==='single_university'?'One university':'Other awards'}{view.reviews[index]?.reviewed?<p>Source and scope reviewed</p>:<p><button type="button" className="outline-button" onClick={()=>void confirm(view.reviews[index].token)}>I checked this exact rule, award, intake and applicant category against the official source</button></p>}</li>)}</ul></details>}
      {view.source_urls.map(url=><p key={url}><a href={url} target="_blank" rel="noreferrer">Review the recorded award instructions</a></p>)}
      <p>Rule confirmation only records your review of the displayed source and scope. It does not authorize files, account access, inquiries or submissions.</p>
      <h4>Award application dependencies</h4>
      <p>Check these recorded details against the official instructions for your intake before using a portal or creating an account.</p>
      {view.dependency?<>
        <p>{view.dependency.consideration==='automatic'?'Admission includes automatic award consideration.':view.dependency.consideration==='separate_application'?'A separate award application step is required.':'Automatic consideration or separate application is unconfirmed.'}</p>
        {view.dependency.portal_url&&<p><a href={view.dependency.portal_url} target="_blank" rel="noreferrer">Open the recorded award portal · verify official instructions</a> · guided manual handoff</p>}
        <p>Account: {view.dependency.account||'Check official instructions; no account requirement recorded.'}</p>
        <p>Admission application number: {view.dependency.required_application_number||'Requirement unconfirmed; do not assume one is needed.'}</p>
        <p>{view.dependency.prerequisite||'Prerequisites need checking.'}</p>
        <p>Award deadline: {view.dependency.deadline_text||'Unconfirmed — check the official award instructions.'}</p>
      </>:<p>Portal, account, admission number, automatic consideration and award deadline are unconfirmed. Research the official award instructions, or ask Wren to draft a university inquiry for your approval.</p>}
      {view.linked_admission_id&&<p>Linked admission reference: {view.linked_admission_id}. Its deadline and decision are separate; check that application’s timeline.</p>}
    </>}
  </details>
}
