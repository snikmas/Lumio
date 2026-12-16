'use client'

import {useEffect, useState} from 'react'
import {z} from 'zod/v4'
import {api, json} from '@/lib/workspace-api'

const executionSchema = z.object({
  revision: z.number(), state: z.string(),
  plan: z.object({
    digest: z.string(), destination: z.literal('https://portal.synthetic.invalid'),
    fields: z.record(z.string(), z.string()),
    documents: z.array(z.object({filename:z.string(), version:z.number(), sha256:z.string()})),
    human_steps:z.array(z.string()), provenance:z.literal('synthetic_execution'),
  }),
  receipt:z.object({receipt_id:z.string().nullable(), institution_confirmed:z.literal(false)}).nullable(),
})
const viewSchema=z.object({available:z.boolean(), mode:z.string(), execution:executionSchema.nullable()})
type Execution=z.output<typeof executionSchema>

export function PortalExecutionPanel({handoffId,restart}:{handoffId:string;restart:()=>void}) {
  const [available,setAvailable]=useState<boolean|null>(null)
  const [execution,setExecution]=useState<Execution|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [confirmed,setConfirmed]=useState(false)
  const [human,setHuman]=useState(false)
  const path='/portal-sandbox'
  useEffect(()=>{
    let active=true
    void api(`${path}/${encodeURIComponent(handoffId)}`,viewSchema).then(view=>{
      if(active){setAvailable(view.available);setExecution(view.execution);setHuman(false);setConfirmed(false)}
    }).catch(error=>{if(active){setAvailable(false);setError(error instanceof Error?error.message:'Saved sandbox state could not be read.')}})
    return ()=>{active=false}
  },[path,handoffId])
  async function act(action:string) {
    setBusy(true);setError('')
    try {
      const result=await api(path,executionSchema,json({action,action_id:crypto.randomUUID(),
        handoff_id:handoffId,expected_revision:execution?.revision??0,
        plan_digest:execution?.plan.digest??null,
        confirmed_exact_package:confirmed,human_steps_completed:human}))
      setExecution(result);setConfirmed(false);setHuman(false)
    } catch(error) {setError(error instanceof Error?error.message:'Reload the saved operation before continuing.')}
    finally {setBusy(false)}
  }
  async function reload() {
    setBusy(true);setError('')
    try {const view=await api(`${path}/${encodeURIComponent(handoffId)}`,viewSchema);setAvailable(view.available);setExecution(view.execution);setHuman(false);setConfirmed(false)}
    catch(error){setError(error instanceof Error?error.message:'Saved state could not be read.')}
    finally{setBusy(false)}
  }
  if(!available)return <section aria-label="Synthetic portal execution">
    <p role={error?'alert':'status'}>{error||(available===null?'Loading the isolated portal exercise…':'The isolated portal exercise is unavailable.')}</p>
    <button type="button" disabled={busy} onClick={()=>void reload()} data-secondary>Reload saved state</button>
  </section>
  return <section aria-label="Synthetic portal execution">
    <h2>Sample application</h2>
    {error&&<p role="alert">{error}</p>}
    {!execution?<button type="button" disabled={busy} onClick={()=>void act('create')}>Review form and document</button>:<>
      <p role="status">{execution.state.replaceAll('_',' ')}</p>
      <dl><div><dt>Test destination</dt><dd>{execution.plan.destination}</dd></div>{Object.entries(execution.plan.fields).map(([key,value])=><div key={key}><dt>{key.replaceAll('_',' ')}</dt><dd>{value}</dd></div>)}</dl>
      {execution.plan.documents.map(doc=><details key={doc.sha256}><summary>{doc.filename} · version {doc.version}</summary><code>SHA-256 · {doc.sha256}</code></details>)}
      <p>Applicant steps · {execution.plan.human_steps.map(value=>value.replaceAll('_',' ')).join(', ')}</p>
      {['review','human_pause','not_received'].includes(execution.state)&&<>
        <label><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/>I approve the displayed test destination, answers and file versions.</label>
        {execution.state!=='review'&&<label><input type="checkbox" checked={human} onChange={event=>setHuman(event.target.checked)}/>Simulate completing sign-in and declarations as the applicant.</label>}
        <button type="button" disabled={busy||!confirmed||(execution.state!=='review'&&!human)} onClick={()=>void act(execution.state==='review'?'authorize_preparation':'approve_dispatch')}>{execution.state==='review'?'Authorize synthetic form and uploads':'Approve exact synthetic submission'}</button>
      </>}
      {execution.state==='authorized'&&<button type="button" disabled={busy} onClick={()=>void act('prepare')}>Fill synthetic form and upload approved files</button>}
      {execution.state==='approved'&&<button type="button" disabled={busy} onClick={()=>void act('dispatch')}>Submit approved synthetic package</button>}
      {['preparing','preparation_unknown','dispatching','outcome_unknown'].includes(execution.state)&&<button type="button" disabled={busy} onClick={()=>void act('reconcile')}>Reconcile exact operation before retry</button>}
      {['review','authorized','human_pause','approved','not_received'].includes(execution.state)&&<button type="button" disabled={busy} onClick={()=>void act('revoke')} data-secondary>Revoke approval</button>}
      {execution.receipt?.receipt_id&&<p>Test receipt · {execution.receipt.receipt_id}. No application went to a university.</p>}
      {['received','revoked'].includes(execution.state)&&<button type="button" disabled={busy} onClick={restart}>Start a new rehearsal</button>}
    </>}
    <button type="button" disabled={busy} onClick={()=>void reload()} data-secondary>Reload saved state</button>
  </section>
}
