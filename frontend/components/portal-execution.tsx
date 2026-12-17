'use client'

import {useEffect, useState} from 'react'
import {z} from 'zod/v4'
import {api, ApiError, json} from '@/lib/workspace-api'
import type {Language} from '@/lib/language'

const executionState = z.enum([
  'review', 'authorized', 'preparing', 'preparation_unknown', 'human_pause', 'approved',
  'dispatching', 'outcome_unknown', 'received', 'not_received', 'revoked',
])
const states: Record<z.output<typeof executionState>, [string, string]> = {
  review: ['Review the form and file.', '请核对表单和文件。'],
  authorized: ['Form entry and upload approved.', '已批准填写表单和上传文件。'],
  preparing: ['Form entry and upload in progress.', '正在填写表单和上传文件。'],
  preparation_unknown: ['Form entry or upload unconfirmed. Check before retrying.', '尚未确认填报或上传结果，请核实后再重试。'],
  human_pause: ['Waiting for the applicant’s steps.', '正在等待申请人完成登录和签名。'],
  approved: ['Submission approved.', '已批准提交。'],
  dispatching: ['Test submission in progress.', '正在模拟提交。'],
  outcome_unknown: ['Submission unconfirmed. Check before retrying.', '提交结果待确认，请核实后再重试。'],
  received: ['The test portal received the sample application.', '模拟系统已收到示例申请。'],
  not_received: ['The test portal didn’t receive the application. Review it before approving again.', '模拟系统未收到申请，请重新核对后再批准。'],
  revoked: ['Approval revoked.', '授权已撤回。'],
}

const executionSchema = z.object({
  revision: z.number(), state: executionState,
  plan: z.object({
    digest: z.string(), destination: z.literal('https://portal.synthetic.invalid'),
    fields: z.record(z.string(), z.string()),
    documents: z.array(z.object({filename: z.string(), version: z.number(), sha256: z.string()})),
    human_steps: z.array(z.string()), provenance: z.literal('synthetic_execution'),
  }),
  receipt: z.object({receipt_id: z.string().nullable(), institution_confirmed: z.literal(false)}).nullable(),
})
const viewSchema = z.object({available: z.boolean(), mode: z.literal('synthetic_execution'), execution: executionSchema.nullable()})
type Execution = z.output<typeof executionSchema>

const labels = new Map<string, [string, string]>([
  ['legal_name', ['Legal name', '证件姓名']],
  ['passport_number', ['Passport number', '护照号码']],
  ['registration_email', ['Registration email', '注册邮箱']],
  ['authentication', ['Sign in', '登录']],
  ['declarations_signature', ['Review declarations and sign', '核对声明并签名']],
])

type Action = 'create' | 'authorize_preparation' | 'prepare' | 'approve_dispatch' | 'dispatch' | 'reconcile' | 'revoke'
const path = '/portal-sandbox'

export function PortalExecutionPanel({handoffId, language, restarting, restart}: {
  handoffId: string; language: Language; restarting: boolean; restart: () => void
}) {
  const [available, setAvailable] = useState<boolean | null>(null)
  const [execution, setExecution] = useState<Execution | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [readVersion, setReadVersion] = useState(0)
  const [confirmed, setConfirmed] = useState(false)
  const [human, setHuman] = useState(false)
  const en = language === 'en'
  const label = (name: string) => labels.get(name)?.[en ? 0 : 1] ?? name.replaceAll('_', ' ')
  const viewPath = path + '/' + encodeURIComponent(handoffId)
  const readError = en ? 'Couldn’t load the saved rehearsal. Reload it to continue.' : '无法读取演练记录，请重新加载后继续。'

  useEffect(() => {
    let active = true
    setBusy(true)
    setError('')
    void api(viewPath, viewSchema).then(view => {
      if (!active) return
      setAvailable(view.available)
      setExecution(view.execution)
      setHuman(false)
      setConfirmed(false)
    }).catch(error => {
      if (!(error instanceof ApiError)) throw error
      if (active) setError(readError)
    }).finally(() => {if (active) setBusy(false)})
    return () => {active = false}
  }, [viewPath, readError, readVersion])

  async function act(action: Action) {
    setBusy(true)
    setError('')
    try {
      const result = await api(path, executionSchema, json({
        action, action_id: crypto.randomUUID(), handoff_id: handoffId,
        expected_revision: execution?.revision ?? 0, plan_digest: execution?.plan.digest ?? null,
        confirmed_exact_package: confirmed, human_steps_completed: human,
      }))
      setExecution(result)
      setConfirmed(false)
      setHuman(false)
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      setError(error.code === 'outcome_unknown'
        ? en ? 'Result unknown. Reload the saved rehearsal before retrying.' : '操作结果待确认，请先重新加载演练记录再重试。'
        : en ? 'Couldn’t complete this step. Reload the rehearsal to check its status.' : '此步骤未完成，请重新加载演练记录以核实状态。')
    } finally {
      setBusy(false)
    }
  }

  const disabled = busy || restarting
  const isReview = execution?.state === 'review'
  const title = en ? 'Synthetic portal execution' : '模拟申请操作'
  const reloadButton = <button type="button" disabled={disabled} onClick={() => setReadVersion(version => version + 1)} data-secondary>
    {en ? 'Reload saved state' : '重新加载演练记录'}
  </button>
  if (!available) return <section aria-label={title}>
    <p role={error ? 'alert' : 'status'}>{error || (available === null
      ? en ? 'Loading the rehearsal…' : '正在加载演练…'
      : en ? 'The test portal is unavailable.' : '模拟系统暂不可用。')}</p>
    {reloadButton}
  </section>
  return <section aria-label={title}>
    <h2>{en ? 'Sample application' : '示例申请'}</h2>
    {error && <p role="alert">{error}</p>}
    {!execution ? <button type="button" disabled={disabled} onClick={() => void act('create')}>
      {en ? 'Review form and file' : '核对表单和文件'}
    </button> : <>
      <p role="status">{states[execution.state][en ? 0 : 1]}</p>
      <dl>
        <div><dt>{en ? 'Test destination' : '模拟提交地址'}</dt><dd>{execution.plan.destination}</dd></div>
        {Object.entries(execution.plan.fields).map(([key, value]) => <div key={key}>
          <dt>{label(key)}</dt><dd>{value}</dd>
        </div>)}
      </dl>
      {execution.plan.documents.map(doc => <details key={doc.sha256}>
        <summary>{doc.filename} · {en ? 'version' : '版本'} {doc.version}</summary>
        <code>SHA-256 · {doc.sha256}</code>
      </details>)}
      <p>{en ? 'Applicant steps' : '申请人操作'} · {execution.plan.human_steps.map(label).join(en ? ', ' : '、')}</p>
      {['review', 'human_pause', 'not_received'].includes(execution.state) && <>
        <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)}/>
          {en ? 'I approve the displayed test destination, answers and file versions.' : '我同意使用上方所示的模拟提交地址、表单答案和文件版本。'}
        </label>
        {!isReview && <label><input type="checkbox" checked={human} onChange={event => setHuman(event.target.checked)}/>
          {en ? 'Simulate signing in, reviewing declarations and signing as the applicant.' : '模拟申请人本人登录、核对声明并签名。'}
        </label>}
        <button type="button" disabled={disabled || !confirmed || (!isReview && !human)}
          onClick={() => void act(isReview ? 'authorize_preparation' : 'approve_dispatch')}>
          {isReview
            ? en ? 'Approve test form and upload' : '批准模拟填表和上传'
            : en ? 'Approve this exact test submission' : '批准提交本次核对的模拟申请'}
        </button>
      </>}
      {execution.state === 'authorized' && <button type="button" disabled={disabled} onClick={() => void act('prepare')}>
        {en ? 'Fill test form and upload approved files' : '填写模拟表单并上传已批准的文件'}
      </button>}
      {execution.state === 'approved' && <button type="button" disabled={disabled} onClick={() => void act('dispatch')}>
        {en ? 'Submit approved test application' : '提交已批准的模拟申请'}
      </button>}
      {['preparing', 'preparation_unknown', 'dispatching', 'outcome_unknown'].includes(execution.state) &&
        <button type="button" disabled={disabled} onClick={() => void act('reconcile')}>
          {en ? 'Check this operation before retrying' : '重试前核实本次操作'}
        </button>}
      {['review', 'authorized', 'human_pause', 'approved', 'not_received'].includes(execution.state) &&
        <button type="button" disabled={disabled} onClick={() => void act('revoke')} data-secondary>
          {en ? 'Revoke approval' : '撤回授权'}
        </button>}
      {execution.receipt?.receipt_id && <p>
        {en ? 'Test receipt' : '模拟回执'} · {execution.receipt.receipt_id}
        {en ? '. No application went to a university.' : '。未向任何院校发送申请。'}
      </p>}
      {['received', 'revoked'].includes(execution.state) && <button type="button" disabled={disabled} onClick={restart}>
        {en ? 'Start a new rehearsal' : '开始新的演练'}
      </button>}
    </>}
    {reloadButton}
  </section>
}
