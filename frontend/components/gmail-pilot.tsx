'use client'

import {duplicateFileName, fileDetails} from '@/lib/file-reference'

import * as responses from '@/lib/response-schemas'
import {useCallback, useEffect, useId, useState, type RefObject} from 'react'
import {api, ApiError, json, type Detail} from '@/lib/workspace-api'
import {applicationLabel, selectedAwardName} from '@/lib/application-label'
import {copy} from '../lib/preparation-labels'
import {
  connectionLabel, lastCheck, mailGuidance, mailSize, mailTime, monitoringLabel, monitoringProblem,
} from '../lib/gmail-labels'
import {usePreparationDrafts, type InquiryEdit} from './preparation-provider'
import styles from './gmail-pilot.module.css'

type Authorization = responses.ResponseOf<typeof responses.GmailAuthorizationSchema>
type Status = responses.ResponseOf<typeof responses.GmailStatusSchema>

type Draft = responses.ResponseOf<typeof responses.GmailDraftSchema>

type Evidence = responses.ResponseOf<typeof responses.GmailEvidenceSchema>

type MailView = responses.ResponseOf<typeof responses.GmailMailViewSchema>

function errorCode(error: unknown) {
  return error instanceof ApiError ? error.code : 'mail_records_unavailable'
}

export function GmailSettings() {
  const [status,setStatus] = useState<Status|null>(null)
  const [checking,setChecking] = useState(true)
  const [connectionError,setConnectionError] = useState(false)
  const [account,setAccount] = useState('')
  const [revoke,setRevoke] = useState(false)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [authorization,setAuthorization] = useState<Authorization|null>(null)
  const refresh = useCallback(async () => {
    setChecking(true);setConnectionError(false);setError('')
    try {setStatus(await api('/gmail', responses.GmailStatusSchema))}
    catch(error) {setConnectionError(true);setError(errorCode(error))}
    finally {setChecking(false)}
  },[])
  useEffect(() => {void refresh()},[refresh])
  useEffect(()=>{
    if(!authorization)return
    if(status?.state==='connected'||status?.oauth_flow?.id!==authorization.flow_id) {
      setAuthorization(null)
      return
    }
    const timer=setTimeout(()=>setAuthorization(current=>current?.flow_id===authorization.flow_id?null:current),
      Math.max(0,authorization.expires_at*1000-Date.now()))
    return()=>clearTimeout(timer)
  },[authorization,status])
  useEffect(()=>{
    if(!authorization)return
    const timer=setInterval(()=>void refresh(),2000)
    return()=>clearInterval(timer)
  },[authorization,refresh])
  async function cancelConnection() {
    if(!authorization)return
    const flow=authorization.flow_id
    setAuthorization(null);setBusy(true);setError('')
    try {setStatus(await api('/gmail/cancel', responses.GmailStatusSchema,json({flow_id:flow})))}
    catch(error) {setError(errorCode(error))}
    finally {setBusy(false)}
  }
  async function action(kind:'connect'|'disconnect'|'check') {
    setBusy(true);setError('');setAuthorization(null)
    try {
      if(kind==='connect') {
        if(status?.account && (status.state!=='disconnected'||status.local_removal!=='removed')) {
          const removed=await api('/gmail/disconnect', responses.GmailStatusSchema,json({revoke_project_grant:false}))
          setStatus(removed)
          if(removed.state==='disconnecting')return
          if(removed.local_removal!=='removed' && removed.local_removal!=='not_owned')throw new ApiError('gmail_cleanup_required','')
        }
        const flow=await api('/gmail/connect', responses.GmailAuthorizationSchema,json({account}))
        const latest=await api('/gmail', responses.GmailStatusSchema)
        setStatus(latest)
        if(latest.oauth_flow?.id===flow.flow_id&&latest.state!=='connected')setAuthorization(flow)
      } else {
        const result = await api(`/gmail/${kind}`, responses.GmailStatusSchema, json(kind==='disconnect'?{revoke_project_grant:revoke}:{account:status?.account,generation:status?.generation}))
        setStatus(result)
        if (kind === 'disconnect' && result.state === 'disconnected') setRevoke(false)
      }
      setConnectionError(false)
    } catch(error) {setError(errorCode(error))}
    finally {setBusy(false)}
  }
  const activeAuthorization=authorization&&status?.state!=='connected'&&
    status?.oauth_flow?.id===authorization.flow_id&&Date.now()<authorization.expires_at*1000
  const canDisconnect = status && (status.state !== 'disconnected' || status.local_removal === 'failed')
  return <section className={`settings-section ${styles.panel}`} aria-label={copy("Gmail connection", "Gmail 连接")}>
    <h2>{copy("Gmail inquiries & replies", "Gmail 咨询与回复")}</h2>
    <p role="status">
      {checking ? connectionLabel(null) : connectionError ? copy("Connection check failed", "连接检查失败") : connectionLabel(status)}
      {status?.account && ` · ${status.account}`}
      {status && (status.account || status.last_successful_check !== null) && ` · ${lastCheck(status.last_successful_check)}`}
    </p>
    {status?.monitoring_problem && <p role="alert">{monitoringProblem(status.monitoring_problem, status.monitoring_failed_at)}</p>}
    {status?.restore_notice && <p>{copy(
      "Connect Gmail again in this workspace copy. The original connection is unchanged.",
      "请在此工作区副本中重新连接 Gmail。原工作区的连接不受影响。",
    )}</p>}
    {status?.local_removal==='removed' && <p>{copy("Gmail connection removed from this device.", "已移除此设备上的 Gmail 连接。")}</p>}
    {status?.local_removal==='failed' && <p role="alert">{copy(
      "Couldn’t remove the saved connection. Unlock your password keyring and disconnect again before reconnecting.",
      "无法移除本机保存的连接。请解锁密码密钥环，再次断开连接后重新连接。",
    )}</p>}
    {status?.revocation==='revoked' && <p>{copy("Google confirmed project access was revoked.", "Google 已确认撤销此项目的授权。")}</p>}
    {status?.revocation==='failed' && <p role="alert">{copy(
      "Google hasn’t confirmed revocation. Check your Google Account permissions even if the local connection was removed.",
      "Google 尚未确认撤销授权。即使本机已断开连接，也请检查 Google 账号权限。",
    )}</p>}
    <p>{copy(
      "Lumio checks only the application conversations you choose and never scans your inbox. You approve each email before sending.",
      "知渡只检查你选定的申请会话，不会扫描收件箱。每封邮件都须经你批准后才能发送。",
    )}</p>
    <p>{copy(
      "Wren can draft emails with text you agree to share in chat. Lumio doesn’t share stored incoming mail or mailbox records with Wren.",
      "小渡可用你同意在聊天中分享的文字起草邮件。已保存的来信和邮箱记录不会提供给小渡。",
    )}</p>
    <p>{copy("Google permissions for one account", "Google 授权范围（限一个账号）")}</p>
    <ul>
      <li><strong>gmail.readonly</strong> {copy("Restricted · account-wide access to read mail and settings", "受限权限 · 可读取该账号的所有邮件和设置")}</li>
      <li><strong>gmail.send</strong> {copy("Sensitive · send mail as you", "敏感权限 · 可用你的身份发送邮件")}</li>
    </ul>
    {status?.state !== 'connected' && <label>
      {copy("Expected Gmail address", "要连接的 Gmail 邮箱")}
      <input type="email" disabled={busy} value={account} onChange={event=>{setAccount(event.target.value);if(authorization)void cancelConnection()}} autoComplete="off"/>
    </label>}
    <div className={styles.actions}>
      {status?.state !== 'connected' && <button className="primary-button" disabled={busy||!account} onClick={()=>void action('connect')}>
        {status?.account?copy("Reconnect Gmail", "重新连接 Gmail"):copy("Connect Gmail", "连接 Gmail")}
      </button>}
      <button className="outline-button" disabled={busy||checking} onClick={()=>void refresh()}>{copy("Refresh connection", "刷新连接")}</button>
      {status?.state === 'connected' && <button className="outline-button" disabled={busy||!status.generation} onClick={()=>void action('check')}>
        {copy("Check replies now", "立即检查回复")}
      </button>}
    </div>
    {activeAuthorization && <div>
      <p>
        <a href={authorization.authorization_url} target="_blank" rel="noreferrer">{copy("Continue in Google’s browser consent screen", "前往 Google 页面授权")}</a>
        {' '}{copy("This single-use link expires in five minutes. After consent, return here and refresh.", "链接仅限使用一次，五分钟内有效。授权后请返回此处刷新。")}
      </p>
      <button className="outline-button" disabled={busy} onClick={()=>void cancelConnection()}>{copy("Cancel Google connection", "取消 Google 连接")}</button>
    </div>}
    {error && <p role="alert">{mailGuidance(error)}</p>}
    {status?.oauth_error && status.oauth_error !== error && <p role="alert">{mailGuidance(status.oauth_error, copy(
      "Google authorization didn’t finish. Start a new connection.",
      "Google 授权未完成，请重新连接。",
    ))}</p>}
    <details><summary>{copy("Disconnect and privacy", "断开连接与隐私")}</summary>
      <p>{copy(
        "Reply checks need the local service and a network connection. They catch up after sleep. Lumio won’t send follow-ups automatically, delete mail or change your mailbox.",
        "本地服务运行且网络连接正常时，知渡会检查回复。设备唤醒后会补查。知渡不会自动发送跟进邮件、删除邮件或更改邮箱内容。",
      )}</p>
      <p>{copy(
        "Disconnecting cancels pending work and blocks new requests. A request already in progress can finish. If prompted, finish disconnecting afterwards.",
        "断开连接会取消待处理任务并阻止新请求。已开始的请求仍会完成。如有提示，请在请求结束后完成断开连接。",
      )}</p>
      <p>{copy(
        "Gmail access requires an unlocked Linux password keyring. Lumio never saves credentials in a file. Restoring a backup or copying a workspace requires fresh consent.",
        "访问 Gmail 需要解锁 Linux 密码密钥环。知渡不会将登录凭据存入文件。恢复备份或复制工作区后须重新授权。",
      )}</p>
      {canDisconnect && <label className={styles.check}>
        <input type="checkbox" checked={revoke} onChange={event=>setRevoke(event.target.checked)}/>
        {copy(
          "Also revoke the Google project grant. Other apps and permissions in the same Google project may lose access.",
          "同时撤销此 Google 项目的授权。同一项目下的其他应用和权限也可能失效。",
        )}
      </label>}
    </details>
    {canDisconnect && revoke && <p role="status">{copy(
      "Disconnecting will also request revocation for the entire Google project.",
      "断开连接时也会请求撤销整个 Google 项目的授权。",
    )}</p>}
    {canDisconnect && <button className="outline-button" disabled={busy} onClick={()=>void action('disconnect')}>
      {status?.state==='disconnecting'?copy("Finish disconnecting", "完成断开连接"):copy("Disconnect Gmail", "断开 Gmail 连接")}
    </button>}
    <p>{copy(
      "HIT and ZJU require a non-Gmail registration address. Check each university’s portal for registration and admission updates that may not reach Gmail.",
      "哈工大和浙江大学要求用非 Gmail 邮箱注册。注册和录取通知可能不会发到 Gmail，请在各校申请系统中查看。",
    )}</p>
  </section>
}

function MailEvidence({item}:{item:Evidence}) {
  return <article className={styles.evidence}>
    <h3>{item.subject || copy("No verified subject", "未核实邮件主题")}</h3>
    <p>{item.application_label} · {item.account}</p>
    <p>{copy("From (unverified)", "发件人（未核实）")} {item.from} · {copy("Checked", "检查时间")} {mailTime(item.received_check)}</p>
    <pre>{item.text || copy(
      "Open Gmail to read this message. It has no plain text. Lumio hides active HTML and remote content.",
      "请在 Gmail 中查看此邮件。邮件没有纯文本内容，知渡不会显示动态 HTML 或远程内容。",
    )}</pre>
    {item.attachments.length>0 && <ul>{item.attachments.map((file,index)=><li key={index}>{file.filename} · {mailSize(file.size)} · {copy("not opened", "未打开")}</li>)}</ul>}
    <p>{copy("Verify any request with the university before acting.", "请先向院校核实邮件中的要求，再采取行动。")}</p>
    <details><summary>{copy("Technical details", "技术详情")}</summary>
      <p>{copy("Application", "申请编号")} {item.application_id} · {copy("Conversation", "会话编号")} {item.thread_id} · {copy("Message", "邮件编号")} {item.provider_message_id}</p>
    </details>
  </article>
}

export function GmailNotifications() {
  const [items,setItems] = useState<Evidence[] | null>(null)
  const [error,setError] = useState('')
  const refresh=useCallback(async()=>{try {setItems(await api('/gmail/notifications', responses.GmailEvidenceListSchema));setError('')} catch(error) {setError(errorCode(error))}},[])
  useEffect(()=>{void refresh();const timer=setInterval(()=>void refresh(),30_000);return()=>clearInterval(timer)},[refresh])
  async function mark(id:string) {try {setItems(await api(`/gmail/notifications/${id}/read`, responses.GmailEvidenceListSchema,json({})));setError('')} catch(error) {setError(errorCode(error))}}
  return <section className={styles.panel} aria-label={copy("Gmail notifications", "Gmail 通知")}><h2>{copy("University replies", "院校回复")}</h2>
    <p>{copy("Replies won’t change your application status or authorize actions.", "回复不会自动更改申请状态或授权操作。")}</p>
    <button className="outline-button" onClick={()=>void refresh()}>{copy("Refresh mail notifications", "刷新邮件通知")}</button>
    {error && <p role="alert">{mailGuidance(error)}</p>}
    {!items && !error && <p role="status">{copy("Checking for replies…", "正在检查回复…")}</p>}
    {items?.length===0&&!error&&<p role="status">{copy("No unread university replies.", "没有未读的院校回复。")}</p>}
    {items?.map(item=><div key={item.id}><MailEvidence item={item}/><a href={`#applications/records/${item.application_id}`}>{copy("Review this application’s mail", "核对这份申请的邮件")}</a><button className="outline-button" onClick={()=>void mark(item.id)}>{copy("Mark reply read", "将回复标为已读")}</button></div>)}
  </section>
}

function blankInquiry(): InquiryEdit {
  return {question: '', recipient: '', subject: '', body: '', attachments: [], editing: null}
}

function editableInquiry(draft: Draft): InquiryEdit {
  return {
    question: draft.question, recipient: draft.recipient, subject: draft.subject, body: draft.body,
    attachments: draft.attachments.map(({document_id, version}) => ({document_id, version})),
    editing: {draft_id: draft.draft_id, revision: draft.revision},
  }
}

export function GmailApplication({detail, questionRef}: {
  detail: Detail
  questionRef?: RefObject<HTMLTextAreaElement | null>
}) {
  const app=detail.application
  const formId=useId()
  const path=`/applications/${app.application_id}/gmail`
  const identity=applicationLabel(app.draft.target,app.draft.application_kind,selectedAwardName(app.draft))
  const [view,setView]=useState<MailView|null>(null)
  const [status,setStatus]=useState<Status|null>(null)
  const [error,setError]=useState('')
  const [acting,setBusy]=useState(false)
  const [mailCheck,setMailCheck]=useState<'idle'|'checking'|'checked'>('idle')
  const [selected,setSelected]=useState<Draft|null>(null)
  const {inquiries, inquirySaves} = usePreparationDrafts()
  const [saving, setSaving] = useState(() => inquirySaves.get(app.application_id))
  const busy = acting || Boolean(saving) || mailCheck === 'checking'
  const [compose, setCompose] = useState(() => inquiries.get(app.application_id) ?? blankInquiry())
  const [dirty, setDirty] = useState(() => inquiries.has(app.application_id))
  const {question, recipient, subject, body, attachments, editing} = compose
  const currentAttachments = attachments.filter(choice => detail.documents.some(file =>
    file.document_id === choice.document_id && file.version === choice.version))
  const missingAttachments = currentAttachments.length !== attachments.length
  const [thread,setThread]=useState('')
  const [confirmed,setConfirmed]=useState(false)
  const [correction,setCorrection]=useState('')
  const [approvedMove,setApprovedMove]=useState('')
  const [acknowledgment, setAcknowledgment] = useState('')
  const scope = status?.state === 'connected' && status.account && status.generation
    ? {account: status.account, generation: status.generation} : null
  useEffect(() => {
    setConfirmed(false)
    setApprovedMove('')
    setAcknowledgment('')
  }, [app.application_id, app.version, status?.account, status?.generation, status?.state])
  const refresh=useCallback(async()=>{const [mail,connection]=await Promise.all([api(path, responses.GmailMailViewSchema),api('/gmail', responses.GmailStatusSchema)]);setView(mail);setStatus(connection)},[path])
  useEffect(() => {
    if (!saving) {
      void refresh().catch(error => setError(errorCode(error)))
      return
    }
    let current = true
    void saving.then(({draft, error}) => {
      if (!current) return
      if (draft) {
        setCompose(editableInquiry(draft))
        setDirty(false)
        setSelected(draft)
      }
      setError(error)
      setSaving(undefined)
    })
    return () => {current = false}
  }, [refresh, saving])
  async function checkSavedMail() {
    if (busy) return
    setMailCheck('checking')
    setError('')
    try {
      await refresh()
      setMailCheck('checked')
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      setMailCheck('idle')
      setError(errorCode(error))
    }
  }
  async function act(run:()=>Promise<unknown>) {
    setMailCheck('idle')
    setBusy(true);setError('')
    try {
      await run()
      await refresh()
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      setError(errorCode(error))
      if (error.code === 'gmail_connection_changed' || error.code === 'gmail_possible_duplicate') {
        setConfirmed(false)
        setApprovedMove('')
        setAcknowledgment('')
        try {await refresh()} catch (refreshError) {
          if (!(refreshError instanceof ApiError)) throw refreshError
          setStatus(null)
          setError(errorCode(refreshError))
        }
      }
    }
    finally {setBusy(false)}
  }
  function changeInquiry(changes: Partial<InquiryEdit>) {
    setAcknowledgment('')
    const next = {...compose, ...changes}
    const unsaved = Boolean(next.editing || next.question || next.recipient || next.subject || next.body || next.attachments.length)
    if (unsaved) inquiries.set(app.application_id, next)
    else inquiries.delete(app.application_id)
    setDirty(unsaved)
    setCompose(next)
    setSelected(null)
  }
  function discardInquiry() {
    setAcknowledgment('')
    inquiries.delete(app.application_id)
    setCompose(blankInquiry())
    setDirty(false)
    setSelected(null)
  }
  async function saveInquiry() {
    const payload = {
      action_id: editing?.draft_id ?? crypto.randomUUID(), expected_revision: editing?.revision ?? null,
      application_version: app.version, question, recipient, subject, body, attachments,
    }
    const local = await api(editing ? `${path}/drafts/${editing.draft_id}` : `${path}/drafts`,
      responses.GmailDraftSchema, json(payload, editing ? 'PUT' : 'POST'))
    // Leaving during a save must not erase newer edits made after returning.
    if (inquiries.get(app.application_id) === compose) inquiries.delete(app.application_id)
    if (status?.state !== 'connected') return {draft: local, error: ''}
    try {
      const draft = await api(`${path}/drafts/${local.draft_id}/review`, responses.GmailDraftSchema,
        json({digest: local.digest, revision: local.revision}))
      return {draft, error: ''}
    } catch (error) {
      return {draft: local, error: errorCode(error)}
    }
  }
  function startInquirySave() {
    if (inquirySaves.has(app.application_id)) return
    setMailCheck('idle')
    setError('')
    const pending = saveInquiry()
      .catch(error => ({draft: null, error: errorCode(error)}))
      .finally(() => inquirySaves.delete(app.application_id))
    inquirySaves.set(app.application_id, pending)
    setSaving(pending)
  }
  async function reviewAction(action:'approve'|'revoke') {
    if(!selected)return
    await act(async()=>setSelected(await api(`${path}/drafts/${selected.draft_id}/${action}`, responses.GmailDraftSchema,json({digest:selected.digest,revision:selected.revision}))))
  }
  async function sendApproved(draft: Draft) {
    if (needsAcknowledgment) return
    setAcknowledgment('')
    setSelected({...draft, approved_until: null})
    const result = await api(`${path}/drafts/${draft.draft_id}/send`, responses.GmailAttemptSchema,
      json({digest:draft.digest,revision:draft.revision,acknowledged:matchingIds}))
    if (result.state === 'not_sent') {
      setError(result.error_code === 'gmail_possible_duplicate' ? result.error_code
        : result.error_code === 'gmail_reconnect_required' ? 'mail_not_sent_reconnect' : 'mail_not_sent')
    }
  }
  async function openReview(row:Draft) {
    setAcknowledgment('')
    await act(async()=>{
      const attempted=view?.attempts.some(attempt=>attempt.draft_id===row.draft_id)
      setSelected(status?.state==='connected'&&!attempted
        ?await api(`${path}/drafts/${row.draft_id}/review`, responses.GmailDraftSchema,json({digest:row.digest,revision:row.revision}))
        :row)
    })
  }
  const attempt=view?.attempts.find(row=>row.draft_id===selected?.draft_id)
  const unresolved = view?.attempts.filter(row => row.state === 'outcome_unknown') ?? []
  const matchingIds = unresolved.flatMap(row => {
    const original = view?.drafts.find(item => item.draft_id === row.draft_id)
    if (!original || !selected || selected.draft_id === row.draft_id) return []
    return original.recipient.toLowerCase() === selected.recipient.toLowerCase()
      && original.subject.trim() === selected.subject.trim() && original.body.replace(/\r\n?/g, '\n').trim() === selected.body.replace(/\r\n?/g, '\n').trim()
      ? [row.draft_id] : []
  }).sort()
  const duplicateKey = JSON.stringify([selected?.draft_id, selected?.revision, selected?.digest, matchingIds])
  const needsAcknowledgment = matchingIds.length > 0 && acknowledgment !== duplicateKey
  const oldMatch=view?.associations?.find(row=>row.thread_id===correction&&row.application_id!==app.application_id)
  const moveKey = JSON.stringify([scope, app.application_id, app.version, correction, oldMatch?.application_id,
    oldMatch?.application_version, oldMatch?.revision])
  const confirmedCorrection = approvedMove === moveKey
  return <section className={styles.panel} aria-label={copy("Application Gmail inquiry", "申请邮件咨询")}>
    <h2>{copy("University inquiry & replies", "院校咨询与回复")}</h2><p>{identity}</p>
    <p>{!status && error ? copy("Connection status unavailable", "无法获取连接状态") : connectionLabel(status)}{status?.account&&` · ${status.account}`} · <a href="#settings">{copy("Manage Gmail connection", "管理 Gmail 连接")}</a></p>
    <p>{copy("Draft locally without Gmail. Connect and approve before sending. An inquiry does not submit your application.", "无需连接 Gmail 即可在本机起草邮件。发送前须连接账号并由你批准。咨询院校不会提交申请。")}</p>
    <button className="outline-button" aria-disabled={busy} onClick={()=>void checkSavedMail()}>{copy("Check saved mail", "查看已保存的邮件")}</button>
    {mailCheck==='checking' && <p role="status">{copy('Checking saved mail…', '正在读取已保存的邮件…')}</p>}
    {mailCheck==='checked' && view && <p role="status">{view.drafts.length || view.threads.length || view.messages.length || view.attempts.length
      ? copy('Saved mail refreshed for this application.', '已刷新此申请的邮件记录。')
      : copy('No mail saved for this application yet.', '此申请暂无已保存的邮件。')}</p>}
    {error&&<p role="alert">{mailGuidance(error)}</p>}
    {unresolved.map(row => {
      const original = view?.drafts.find(draft => draft.draft_id === row.draft_id)
      return <section key={row.draft_id} className={styles.evidence} aria-label={copy('Unconfirmed delivery', '发送结果待核实')}>
        <h3>{copy('Delivery not confirmed', '发送结果未确认')}</h3>
        <p>{original?.subject} · {original?.recipient}</p>
        <p>{copy(
          `Check Sent in ${original?.account ?? 'the original account'} before sending again. No result does not prove delivery failed.`,
          `再次发送前，请核对 ${original?.account ?? '原账号'} 的已发邮件。未查到记录不代表发送失败。`,
        )}</p>
        <button type="button" className="outline-button" disabled={busy||!scope||original?.account!==scope.account} onClick={()=>void act(()=>api(
          `${path}/drafts/${row.draft_id}/reconcile`, responses.GmailAttemptSchema, json({...scope}),
        ))}>{copy("Check exact Sent mail", "核对已发邮件")}</button>
      </section>
    })}
    {saving && <p role="status">{copy("Saving inquiry…", "正在保存咨询邮件…")}</p>}
    {!saving && dirty && <p role="status">{copy("Unsaved inquiry for this application. Select “Review inquiry” to save a local draft before reloading or closing this tab.", "咨询邮件尚未保存。刷新或关闭标签页前，请点击“核对咨询邮件”将草稿保存到本机。")}</p>}
    {(dirty || editing || selected) && <button type="button" className="outline-button" disabled={busy} onClick={discardInquiry}>
      {dirty ? copy("Discard unsaved inquiry edits", "放弃未保存的邮件修改") : copy("Start a new inquiry", "新建咨询邮件")}
    </button>}
    <form onSubmit={event => {
      event.preventDefault()
      if (!busy && !missingAttachments) startInquirySave()
    }}>
      <fieldset disabled={busy} className={styles.composer}>
        <label htmlFor={`${formId}-question`}>{copy("Your question", "你的问题")}</label>
        <textarea ref={questionRef} id={`${formId}-question`} required maxLength={2000} value={question} onChange={event => changeInquiry({question: event.target.value})}/>
        <label>{copy("Recipient email (one only)", "收件人邮箱（限一人）")}<input type="email" required value={recipient} onChange={event => changeInquiry({recipient: event.target.value})}/></label>
        <label>{copy("Subject", "主题")}<input required maxLength={200} value={subject} onChange={event => changeInquiry({subject: event.target.value})}/></label>
        <label htmlFor={`${formId}-body`}>{copy("Message", "邮件正文")}</label>
        <textarea id={`${formId}-body`} required maxLength={20000} value={body} onChange={event => changeInquiry({body: event.target.value})}/>
        <fieldset><legend>{copy("Application attachments", "申请附件")}</legend>
          {detail.documents.map(file => <label className={styles.check} key={file.document_id}>
            <input type="checkbox" checked={currentAttachments.some(choice => choice.document_id === file.document_id)}
              onChange={event => changeInquiry({attachments: event.target.checked
                ? [...attachments, {document_id: file.document_id, version: file.version}]
                : attachments.filter(choice => choice.document_id !== file.document_id)})}/>
            {file.filename} · {copy("version", "版本")} {file.version} · {duplicateFileName(file, detail.documents) ? fileDetails(file) : mailSize(file.size)}
          </label>)}
          {detail.documents.length === 0 && <p>{copy("No files linked to this application. Link a document in Documents first.", "此申请尚未关联文件。请先在文档库中关联文件。")}</p>}
          {missingAttachments && <div role="alert">
            <p>{copy("A selected version is unavailable. Remove it and review the current files before continuing.", "所选的文件版本已不可用。请移除该版本并核对当前文件后再继续。")}</p>
            <button className="outline-button" type="button" onClick={() => changeInquiry({attachments: currentAttachments})}>{copy("Remove unavailable versions", "移除不可用的版本")}</button>
          </div>}
        </fieldset>
      </fieldset>
      <button className="outline-button" disabled={busy || missingAttachments}>{copy("Review inquiry", "核对咨询邮件")}</button>
    </form>
    {view?.drafts.map(row=><button className="outline-button" disabled={busy || dirty} key={row.draft_id} onClick={()=>void openReview(row)}>{copy("Review saved inquiry:", "核对已保存的邮件")} {row.subject}</button>)}
    {selected && <section className={styles.evidence} aria-label={copy("Exact email review", "核对待发邮件")}>
      <h3>{copy("Review this email", "核对这封邮件")}</h3>
      <p>{selected.application_id === app.application_id && selected.application_version === app.version
        ? identity : selected.application_label || identity}</p>
      <p>{selected.account
        ? copy(`From: ${selected.account}`, `发件人：${selected.account}`)
        : copy("Connect Gmail and reopen this saved inquiry to verify the sender before approval.", "请先连接 Gmail，再打开已保存的邮件，核实发件账号后批准发送。")}</p>
      <p>{copy(`To: ${selected.recipient}`, `收件人：${selected.recipient}`)}</p>
      <p>{copy(`Subject: ${selected.subject}`, `主题：${selected.subject}`)}</p>
      <pre>{selected.body}</pre>
      {selected.attachments.length > 0 && <ul>{selected.attachments.map(file=>
        <li key={file.document_id}>{file.filename} · {copy("version", "版本")} {file.version} · {duplicateFileName(file, detail.documents) ? fileDetails(file) : mailSize(file.size)}</li>
      )}</ul>}
      {!attempt && <div className={styles.actions}>
        <button className="outline-button" disabled={busy} onClick={()=>changeInquiry(editableInquiry(selected))}>
          {copy("Edit this inquiry", "编辑这封咨询邮件")}
        </button>
        {selected.approved_until !== null && <button className="outline-button" disabled={busy} onClick={()=>void reviewAction('revoke')}>
          {copy("Revoke email approval", "撤销发送批准")}
        </button>}
      </div>}
      {attempt ? <>
        <p role="status">{attempt.state==='sent'
          ? copy("Google confirmed sending this email.", "Google 已确认发送这封邮件。")
          : attempt.state==='not_sent'
            ? mailGuidance("mail_not_sent")
            : copy("Delivery not confirmed. Do not send this inquiry again.", "发送结果未确认。请勿重复发送。")}</p>
      </> : <>
        <button className="outline-button" disabled={busy||!selected.account} onClick={()=>void reviewAction('approve')}>
          {copy("Approve this exact email", "批准发送这封邮件")}
        </button>
        {matchingIds.length > 0 && <label className={styles.check}>
          <input type="checkbox" checked={!needsAcknowledgment} disabled={busy}
            onChange={event => setAcknowledgment(event.target.checked ? duplicateKey : '')}/>
          {copy('An identical email may already have been sent. I checked the earlier attempt and accept the risk of sending twice.',
            '相同邮件可能已发出。我已核对上次发送结果，仍愿意承担重复发送的风险。')}
        </label>}
        <button className="primary-button" disabled={busy||!selected.account||!selected.approved_until||needsAcknowledgment} onClick={()=>void act(()=>sendApproved(selected))}>
          {copy("Send approved email once", "发送一次已批准的邮件")}
        </button>
        {selected.approved_until !== null && <p role="status">{copy("Approved until", "批准有效期至")} {mailTime(selected.approved_until)}</p>}
        <p>{copy("Changes to the email, attachments or application require fresh approval.", "更改邮件、附件或申请后须重新批准。")}</p>
      </>}
      <details><summary>{copy("Technical details", "技术详情")}</summary>
        <p>{copy("Application", "申请编号")} {selected.application_id} · {copy("version", "版本")} {selected.application_version} · {copy("Inquiry revision", "邮件版本")} {selected.revision} · {copy("Fingerprint", "邮件指纹")} {selected.digest}</p>
        {selected.attachments.map(file=><p key={file.document_id}>{file.filename} · SHA-256 {file.sha256}</p>)}
        {attempt && <p>{copy("Send reference", "发送编号")} {attempt.provider_message_id??attempt.message_id}</p>}
      </details>
    </section>}
    <h3>{copy("Conversations & reply checks", "邮件会话与回复检查")}</h3>
    {view?.threads.length===0 && !unresolved.length && <p>{copy(
      "No conversation is being checked for this application. Send an approved inquiry or add an existing conversation.",
      "此申请尚未跟踪邮件回复。请发送已批准的咨询邮件，或添加已有会话。",
    )}</p>}
    {view?.threads.map(row=><article className={styles.evidence} key={`${row.account}:${row.generation}:${row.thread_id}`}>
      <p>{row.application_label} · {row.account}</p>
      <p>{monitoringLabel(row.monitoring)} · {lastCheck(row.last_successful_check)}</p>
      {row.error && <p>{mailGuidance(row.error, copy(
        "Reply check failed. Earlier messages and check times are saved.",
        "检查回复失败。此前的邮件和检查时间均已保留。",
      ))}</p>}
      {row.active && <button className="outline-button" disabled={busy} onClick={()=>void act(()=>api(
        `${path}/threads/${encodeURIComponent(row.thread_id)}`, responses.GmailMailViewSchema, {method:'DELETE'},
      ))}>{copy("Stop checking replies", "停止检查回复")}</button>}
      {(row.monitoring==='needs_reauthorization'||row.monitoring==='stopped') && row.account===status?.account &&
        <button className="outline-button" disabled={busy||!scope} onClick={()=>void act(()=>api(
          `${path}/threads`, responses.GmailMailViewSchema, json({...scope,thread_id:row.thread_id,application_version:app.version,confirmed_application:true}),
        ))}>{copy("Confirm reply checks for this application", "确认检查此申请的回复")}</button>}
      <details><summary>{copy("Technical details", "技术详情")}</summary><p>{copy("Conversation", "会话编号")} {row.thread_id}</p></details>
    </article>)}
    <details><summary>{copy("Add an existing conversation", "添加已有会话")}</summary>
      <p>{copy("Lumio won’t search your inbox.", "知渡不会搜索你的收件箱。")}</p>
      <label>{copy("Gmail conversation ID", "Gmail 会话编号")}<input value={thread} onChange={event=>{setThread(event.target.value);setConfirmed(false)}}/></label>
      <label className={styles.check}><input type="checkbox" disabled={!scope||busy} checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/>
        {copy(`I confirm this conversation belongs to ${identity}, and allow its replies to be checked using ${status?.account||'my connected Gmail account'}.`,
          `我确认此会话属于「${identity}」，并允许使用${status?.account||'我已连接的 Gmail 账号'}检查此会话的回复。`)}</label>
      <button className="outline-button" disabled={busy||!scope||!confirmed||!thread} onClick={()=>void act(()=>api(`${path}/threads`, responses.GmailMailViewSchema,json({...scope,thread_id:thread,application_version:app.version,confirmed_application:true})))}>{copy("Confirm conversation", "确认会话")}</button>
    </details>
    {!!view?.associations?.some(row=>row.application_id!==app.application_id)&&<details><summary>{copy("Correct a conversation match", "更正会话关联")}</summary>
      <label>{copy("Conversation to move", "要移动的会话")}
        <select value={correction} onChange={event=>{setCorrection(event.target.value);setApprovedMove('')}}>
          <option value="">{copy("Choose a saved conversation", "选择已保存的会话")}</option>
          {view.associations.filter(row=>row.application_id!==app.application_id).map(row=>
            <option key={row.thread_id} value={row.thread_id}>
              {row.application_label}{row.last_message_subject?` · ${row.last_message_subject}`:''} · {row.thread_id}
            </option>)}
        </select>
      </label>
      {oldMatch && <>
        <label className={styles.check}>
          <input type="checkbox" checked={confirmedCorrection} onChange={event=>setApprovedMove(event.target.checked ? moveKey : '')}/>
          {copy(
            `Move this conversation and its saved messages from ${oldMatch.application_label} to ${identity}. Keep read and unread status.`,
            `将此会话及已保存的邮件从「${oldMatch.application_label}」移至「${identity}」，保留已读和未读状态。`,
          )}
        </label>
        <button className="outline-button" disabled={busy||!scope||!confirmedCorrection} onClick={()=>void act(async()=>{
          await api(`${path}/threads/correct`, responses.GmailMailViewSchema, json({
            ...scope, thread_id:oldMatch.thread_id, old_application_id:oldMatch.application_id,
            old_application_version:oldMatch.application_version, new_application_version:app.version,
            association_revision:oldMatch.revision, confirmed:true,
          }))
          setCorrection('')
          setApprovedMove('')
        })}>{copy("Correct application match", "更正关联申请")}</button>
      </>}
    </details>}
    {view?.corrections?.map((row,index)=><p key={index}>{copy(
      `Conversation moved from ${row.old_label} to ${row.new_label} on ${mailTime(row.at)}. Read and unread status kept.`,
      `${mailTime(row.at)}，会话已从「${row.old_label}」移至「${row.new_label}」，已读和未读状态均已保留。`,
    )}</p>)}
    {view?.messages.map(item=><MailEvidence key={item.id} item={item}/>)}
  </section>
}
