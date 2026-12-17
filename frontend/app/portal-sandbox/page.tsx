'use client'

import Link from 'next/link'
import {ArrowLeft, ArrowRight, FlaskConical} from 'lucide-react'
import {useEffect, useState} from 'react'
import {z} from 'zod/v4'
import {api, ApiError, json} from '@/lib/workspace-api'
import {currentLanguage, type Language} from '@/lib/language'
import {PortalExecutionPanel} from '@/components/portal-execution'
import styles from './sandbox.module.css'

const statusSchema = z.object({available: z.boolean(), mode: z.literal('synthetic_execution')})
const startSchema = z.object({application_id: z.string(), handoff_id: z.string(), mode: z.literal('synthetic_execution')})
type Started = z.output<typeof startSchema>

function savedLanguage(): Language {
  try {
    const preference = localStorage.getItem('lumio-language')
    if (preference === 'zh-CN' || preference === 'en') return preference
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error
  }
  return currentLanguage()
}

export default function PortalSandboxPage() {
  const [language, setLanguage] = useState<Language>('en')
  const [available, setAvailable] = useState<boolean | null>(null)
  const [started, setStarted] = useState<Started | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'status' | 'start' | null>(null)
  const en = language === 'en'

  useEffect(() => {
    const preference = savedLanguage()
    document.documentElement.lang = preference
    setLanguage(preference)
    let active = true
    void api('/portal-sandbox/status', statusSchema).then(status => {
      if (active) setAvailable(status.available)
    }).catch(error => {
      if (!(error instanceof ApiError)) throw error
      if (active) setError('status')
    })
    return () => {active = false}
  }, [])

  async function start() {
    setBusy(true)
    setError(null)
    try {
      setStarted(await api('/portal-sandbox/start', startSchema, json({confirmed_synthetic_only: true})))
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      setError('start')
    } finally {
      setBusy(false)
    }
  }

  return <main className={styles.page}>
    <div className={styles.content}>
      <header>
        <Link href="/"><ArrowLeft size={16}/> {en ? 'Lumio' : '知渡'}</Link>
        <span><FlaskConical size={16}/> {en ? 'Isolated test portal' : '独立模拟申请系统'}</span>
      </header>
      <h1>{en ? 'Application rehearsal' : '申请演练'}</h1>
      <p className={styles.intro}>{en
        ? 'Practise with a fictional student and a sample file. This temporary workspace won’t contact a university or open your files.'
        : '本次演练使用虚构学生的资料和示例文件。临时工作区不会联系院校，也不会打开你的文件。'}</p>
      {error === 'status' && <p role="alert">{en
        ? 'Couldn’t check the test portal. Reload this page to try again.'
        : '无法检查模拟系统的状态，请刷新页面重试。'}</p>}
      {error === 'start' && <p role="alert">{en
        ? 'Couldn’t confirm the start of the rehearsal. Reload this page to resume.'
        : '无法确认演练是否已开始，请刷新页面后继续。'}</p>}
      {available === null && !error && <p>{en ? 'Checking the local portal…' : '正在检查本地模拟系统…'}</p>}
      {available === false && <p role="status">{en
        ? 'This rehearsal is available only in sample mode.'
        : '仅在演示模式下可进行演练。'}</p>}
      {available && !started && <section>
        <h2>{en ? 'Before you start' : '开始前'}</h2>
        <ol>
          <li>{en ? 'Check the form and file before approving the upload.' : '核对表单和文件后，再批准上传。'}</li>
          <li>{en ? 'Pause for applicant-only steps.' : '遇到须由申请人亲自完成的步骤时，暂停并按提示操作。'}</li>
          <li>{en ? 'Approve the exact submission and check the test receipt.' : '核准本次提交的具体内容，提交后查看模拟回执。'}</li>
        </ol>
        <button type="button" disabled={busy} onClick={() => void start()}>
          {en ? 'Start or resume rehearsal' : '开始或继续演练'} <ArrowRight size={16}/>
        </button>
      </section>}
      {started && <PortalExecutionPanel key={started.handoff_id} handoffId={started.handoff_id}
        language={language} restarting={busy} restart={() => void start()}/>}
    </div>
  </main>
}
