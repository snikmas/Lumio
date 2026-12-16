'use client'

import Link from 'next/link'
import {ArrowLeft, ArrowRight, FlaskConical} from 'lucide-react'
import styles from './sandbox.module.css'
import {useEffect, useState} from 'react'
import {z} from 'zod/v4'
import {api,json} from '@/lib/workspace-api'
import {PortalExecutionPanel} from '@/components/portal-execution'

const statusSchema=z.object({available:z.boolean(),mode:z.string()})
const startSchema=z.object({application_id:z.string(),handoff_id:z.string(),mode:z.literal('synthetic_execution')})
type Started=z.output<typeof startSchema>

export default function PortalSandboxPage() {
  const [available,setAvailable]=useState<boolean|null>(null)
  const [started,setStarted]=useState<Started|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>{let active=true;void api('/portal-sandbox/status',statusSchema).then(status=>{if(active)setAvailable(status.available)}).catch(error=>{if(active)setError(error instanceof Error?error.message:'Unable to read sandbox availability.')});return()=>{active=false}},[])
  async function start() {
    setBusy(true);setError('')
    try {setStarted(await api('/portal-sandbox/start',startSchema,json({confirmed_synthetic_only:true})))}
    catch(error){setError(error instanceof Error?error.message:'Unable to start the exercise.')}
    finally{setBusy(false)}
  }
  return <main className={styles.page}>
    <div className={styles.content}>
      <header>
        <Link href="/"><ArrowLeft size={16}/> Lumio</Link>
        <span><FlaskConical size={16}/> Isolated test portal</span>
      </header>
      <h1>Application rehearsal</h1>
      <p className={styles.intro}>Practise sending a sample application. This temporary workspace uses a fictional applicant and a generated document. It never contacts a university or opens your files.</p>
      {error&&<p role="alert">{error}</p>}
      {available===null&&!error&&<p>Checking the local portal…</p>}
      {available===false&&<p role="status">This exercise is available in fixture mode only.</p>}
      {available&&!started&&<section>
        <h2>Before you start</h2>
        <ol>
          <li>Check the sample form and file before approving the upload.</li>
          <li>Pause for the steps that only the applicant can complete.</li>
          <li>Approve the exact submission, then check the test receipt.</li>
        </ol>
        <button type="button" disabled={busy} onClick={()=>void start()}>Start or resume rehearsal <ArrowRight size={16}/></button>
      </section>}
      {started&&<PortalExecutionPanel key={started.handoff_id} handoffId={started.handoff_id} restart={()=>void start()}/>}
    </div>
  </main>
}
