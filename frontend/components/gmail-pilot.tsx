'use client'

import * as responses from '@/lib/response-schemas'
import {useCallback, useEffect, useId, useState} from 'react'
import {api, ApiError, json, type Detail} from '@/lib/workspace-api'
import {applicationLabel, selectedAwardName} from '@/lib/application-label'
import {copy} from '../lib/preparation-labels'
import {usePreparationDrafts, type InquiryEdit} from './preparation-provider'
import styles from './gmail-pilot.module.css'


type Authorization = responses.ResponseOf<typeof responses.GmailAuthorizationSchema>
type Status = responses.ResponseOf<typeof responses.GmailStatusSchema>

type Draft = responses.ResponseOf<typeof responses.GmailDraftSchema>


type Evidence = responses.ResponseOf<typeof responses.GmailEvidenceSchema>


type MailView = responses.ResponseOf<typeof responses.GmailMailViewSchema>
const when = (value:number|null|undefined) => value ? new Date(value * 1000).toLocaleString() : copy("Not checked yet", "尚未检查")
const connectionLabels = (): Record<string, string> => ({
  connected:copy('Connected','已连接'), disconnected:copy('Not connected','未连接'), connecting:'Connection needs to finish or be removed',
  disconnecting:'Stopping access — a request is finishing', gmail_reconnect_required:'Reconnect to check or send mail',
  gmail_secure_store_locked:'Password keyring is locked', gmail_secure_store_unavailable:copy('Password keyring is unavailable','密码钥匙环不可用'),
})
const monitoringLabels:Record<string,string> = {
  monitoring:'Checking replies', stopped:'Reply checks stopped', stopping:'Stopping reply checks — a request is finishing',
  needs_reauthorization:'Not being checked — confirm access again', archived:'Not being checked — application archived',
  corrected:'Moved to the corrected application',
  historical:'Earlier connection — history only',
}
const guidance:Record<string,string> = {
  gmail_client_not_configured:'Google Desktop OAuth is not set up. Ask the operator to configure the Desktop client before connecting. Do not paste credentials here.',
  gmail_secure_store_locked:'Unlock your Linux password keyring, then try again. Lumio will not save a connection in a file.',
  gmail_secure_store_unavailable:'Linux Secret Service is unavailable. Ask the operator to enable an unlocked password keyring, then try again. There is no file fallback.',
  gmail_account_mismatch:'Google returned a different account. Choose the expected Gmail address in Google and start a fresh connection. Existing inquiries must be checked with their original account.',
  gmail_scope_or_grant_mismatch:'Google did not grant exactly the disclosed mail permissions. Review the consent setup with the operator, then start a fresh connection.',
  gmail_disconnect_first:'Remove the previous saved connection before connecting again. If removal fails, unlock the password keyring and retry removal first.',
  gmail_cleanup_required:'The previous connection has not been removed. Finish disconnecting before starting a fresh connection.',
  gmail_reconnect_required:'Mail access has expired or was removed. Reconnect with the original Gmail account; saved inquiries and replies remain here.',
  gmail_connection_changed:'The connection changed while this action was pending. Check the saved mail records. A send is never retried automatically.',
  gmail_invalid_oauth_state:'This connection link expired or was already used. Start a new connection from Settings.',
  gmail_oauth_denied:'Google consent was not completed. Start a new connection only when you want to grant the disclosed access.',
  gmail_stale_approval:'The reviewed email or its application changed. Reload the application, review the current message and files, then approve again.',
  gmail_stale_draft:'A newer inquiry was saved elsewhere. Check retained mail records and review that version before editing.',
  gmail_stale_application:'This application changed or was archived. Reopen the current application before reviewing mail.',
  gmail_stale_or_foreign_attachment:'An attachment changed or belongs to another application. Select the current files for this application and review again.',
  gmail_approval_required:'Review and approve this exact email again; its approval expired or was removed.',
  gmail_draft_already_attempted:'This inquiry already has a send attempt. Check its saved delivery result; do not send it again.',
  gmail_single_address_required:'Enter one complete email address, without a display name, CC, BCC or a second recipient.',
  gmail_invalid_header:'The recipient, subject or filename contains an unsupported line break or header. Correct it before reviewing.',
  gmail_ambiguous_association:'This conversation is matched to another application. Use “Correct a conversation match” to review both applications and confirm the correction.',
  gmail_association_changed:'The conversation match changed. Refresh the mail records and confirm the old and new applications again.',
  gmail_association_confirmation_required:'Confirm which application this conversation belongs to before checking its replies.',
  gmail_access_busy:'A mail request is finishing. This action has not completed; try again shortly.',
  gmail_disconnect_in_progress:'Another disconnect action is finishing. Refresh the connection state before trying again.',
  gmail_attachment_limit:'Choose at most five attachments, totalling no more than 5 MiB, from this application.',
  gmail_thread_limit:'This connection has reached its conversation limit. Stop an unneeded conversation before adding another.',
  gmail_response_limit:'This conversation is too large to check safely here. Review it directly in Gmail; no inbox-wide fallback will run.',
  gmail_not_found:'Google could not find this conversation. Check the conversation reference in Gmail. Previous replies and check times are preserved.',
  gmail_wrong_thread:'Google returned a different conversation. Nothing was saved; verify the conversation match before checking again.',
  outcome_unknown:'The action could not be confirmed. Check the saved inquiry and its delivery result; do not send it again.',
  application_conflict:'The application changed. Reopen its current record and review the inquiry again.',
  document_not_found:'A selected attachment is missing. Open Documents for this application, select its current files, and review again.',
  invalid_request:'Check the inquiry fields and selected attachment versions before reviewing again.',
}
function errorText(error:unknown) {
  return error instanceof ApiError ? guidance[error.code] ?? 'Mail is temporarily unavailable. Check the connection and saved inquiry before trying again.'
    : 'Could not check the saved mail records. No send is retried automatically.'
}
const connectionLabel = (status:Status|null) => status ? connectionLabels()[status.state] ?? copy("Connection needs attention", "需要检查连接") : copy("Checking connection…", "正在检查连接…")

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
    catch(error) {setConnectionError(true);setError(errorText(error))}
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
    catch(error) {setError(errorText(error))}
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
      } else setStatus(await api(`/gmail/${kind}`, responses.GmailStatusSchema,json(kind==='disconnect'?{revoke_project_grant:revoke}:{})))
    } catch(error) {setError(errorText(error))}
    finally {setBusy(false)}
  }
  const activeAuthorization=authorization&&status?.state!=='connected'&&
    status?.oauth_flow?.id===authorization.flow_id&&Date.now()<authorization.expires_at*1000
  return <section className={`settings-section ${styles.panel}`} aria-label={copy("Gmail connection", "Gmail 连接")}>
    <h2>{copy("Gmail inquiries & replies", "Gmail 咨询和回复")}</h2>
    <p>{copy("Connect one account to send reviewed university inquiries and check only the conversations you choose. Your inbox is not scanned. Stored incoming messages and mailbox evidence are not included in assistant context; outgoing drafts can use text you consent to share in chat.", "连接一个账号，用于发送核对过的院校咨询邮件，且只检查你选定的会话。系统不会扫描收件箱，也不会将收到的邮件或邮箱记录加入助手上下文。发件草稿可使用你同意在聊天中分享的文字。")}</p>
    <p role="status">{checking?copy("Checking connection…", "正在检查连接…"):connectionError?copy("Connection check failed", "连接检查失败"):connectionLabel(status)}{status?.account && ` · ${status.account}`}{copy(". Last complete reply check:", " · 上次完成回复检查")} {when(status?.last_successful_check)}</p>
    {status?.monitoring_problem && <p role="alert">
      Reply monitoring delayed since {when(status.monitoring_failed_at)}. {
        status.monitoring_problem === 'internal'
          ? 'Background checks stopped. Restart the local service. You can still check replies manually.'
          : status.monitoring_problem === 'storage'
          ? 'Local storage is unavailable. Check the workspace and refresh.'
          : status.monitoring_problem === 'busy'
          ? 'Another mailbox operation is active. Refresh after it finishes.'
          : 'A provider check failed. Check replies again or refresh after the next automatic check.'
      }
    </p>}
    {status?.restore_notice && <p>This workspace copy has no usable Gmail connection. The original installation’s connection is untouched. Connect afresh here.</p>}
    {status?.local_removal==='removed' && <p>The saved connection was removed from this installation.</p>}
    {status?.local_removal==='failed' && <p>The saved connection could not be removed. Unlock the password keyring and retry disconnecting before reconnecting.</p>}
    {status?.revocation==='revoked' && <p>Google confirmed project access was revoked.</p>}
    {status?.revocation==='failed' && <p>Google revocation was not confirmed. Local removal is shown separately; review Google Account permissions if needed.</p>}
    <label>{copy("Expected Gmail address", "要连接的 Gmail 邮箱")}<input type="email" disabled={busy} value={account} onChange={event=>{setAccount(event.target.value);if(authorization)void cancelConnection()}} autoComplete="off"/></label>
    <div className={styles.actions}>
      <button className="primary-button" disabled={busy||!account||status?.state==='connected'} onClick={()=>void action('connect')}>{status?.account?copy("Reconnect Gmail", "重新连接 Gmail"):copy("Connect Gmail", "连接 Gmail")}</button>
      <button className="outline-button" disabled={busy||checking} onClick={()=>void refresh()}>{copy("Refresh connection", "刷新连接")}</button>
      <button className="outline-button" disabled={busy||status?.state!=='connected'} onClick={()=>void action('check')}>{copy("Check replies now", "立即检查回复")}</button>
    </div>
    {activeAuthorization&&<div><p><a href={authorization.authorization_url} target="_blank" rel="noreferrer">{copy("Continue in Google’s browser consent screen", "前往 Google 页面授权")}</a>. This one-use link expires in five minutes. Return here and refresh after consent.</p><button className="outline-button" disabled={busy} onClick={()=>void cancelConnection()}>{copy("Cancel Google connection", "取消 Google 连接")}</button></div>}
    {error && <p role="alert">{error}</p>}
    {status?.oauth_error && <p role="alert">{guidance[status.oauth_error]??'Google connection did not finish. Start a fresh connection from Settings.'}</p>}
    <p>{copy("Google grants ", "Google 将授予以下权限 ")}<strong>gmail.readonly {copy("(restricted, account-wide mail and settings views)", "（受限权限，可读取账号下所有邮件和设置）")}</strong> {copy("and", "和")} <strong>gmail.send {copy("(sensitive, send as you)", "（敏感权限，以你的身份发送邮件）")}</strong>{copy(". Lumio restricts its own reads to your chosen application conversations. Every outgoing email needs separate approval.", "。Lumio 只会读取你选定的申请会话。每封发出的邮件都需要单独批准。")}</p>
    <details><summary>{copy("Disconnect and privacy", "断开连接与隐私")}</summary>
      <p>Reply checks run only while this local service and network are available, with catch-up after wake. No automatic follow-ups, deletion or mailbox changes.</p>
      <label className={styles.check}><input type="checkbox" checked={revoke} onChange={event=>setRevoke(event.target.checked)}/>Also revoke the Google project grant. This can invalidate other clients and scopes of this same Google project, not only Lumio.</label>
      <p>Disconnect first stops pending work. If a request was already admitted, access is shown as stopping until it finishes; retry disconnect to finish removal. No new request starts after disconnect completes. A locked or unavailable Linux password keyring blocks access; there is no file fallback. Backups and copied workspaces require fresh consent.</p>
    </details>
    <button className="outline-button" disabled={busy} onClick={()=>void action('disconnect')}>{status?.state==='disconnecting'?copy("Finish disconnecting", "完成断开连接"):copy("Disconnect Gmail", "断开 Gmail 连接")}</button>
    <p>{copy("Portal status is separate. HIT and ZJU require a non-Gmail registration address; this inquiry service does not promise their registration or decision notices in Gmail.", "院校申请系统状态单独记录。哈工大和浙江大学注册时要求使用非 Gmail 邮箱。此咨询服务不保证 Gmail 会收到注册或录取通知。")}</p>
  </section>
}

function MailEvidence({item}:{item:Evidence}) {
  return <article className={styles.evidence}>
    <h3>{item.subject||'Message without a verified subject'}</h3>
    <p>{item.application_label} · {item.account}</p>
    <p>From (unverified): {item.from} · Checked {when(item.received_check)}</p>
    <pre>{item.text||'No plain-text message is available here. Open Gmail to review it; active HTML and remote content are not displayed.'}</pre>
    {item.attachments.length>0 && <ul>{item.attachments.map((file,index)=><li key={index}>{file.filename} · {file.size} {copy("bytes", "字节")} · {copy("not opened", "未打开")}</li>)}</ul>}
    <p>Review the message, then verify any request with the institution before acting.</p>
    <details><summary>{copy("Technical details", "技术详情")}</summary><p>Application {item.application_id} · conversation {item.thread_id} · message {item.provider_message_id}</p></details>
  </article>
}

export function GmailNotifications() {
  const [items,setItems] = useState<Evidence[]>([])
  const [error,setError] = useState('')
  const refresh=useCallback(async()=>{try {setItems(await api('/gmail/notifications', responses.GmailEvidenceListSchema));setError('')} catch(error) {setError(errorText(error))}},[])
  useEffect(()=>{void refresh();const timer=setInterval(()=>void refresh(),30_000);return()=>clearInterval(timer)},[refresh])
  async function mark(id:string) {try {setItems(await api(`/gmail/notifications/${id}/read`, responses.GmailEvidenceListSchema,json({})))} catch(error) {setError(errorText(error))}}
  return <section className={styles.panel} aria-label={copy("Gmail notifications", "Gmail 通知")}><h2>{copy("University replies", "院校回复")}</h2>
    <p>{copy("Mail is evidence to review, not an automatic application status change or permission to act.", "请自行核实邮件内容。邮件不会自动更改申请状态或授权执行操作。")}</p>
    <button className="outline-button" onClick={()=>void refresh()}>{copy("Refresh mail notifications", "刷新邮件通知")}</button>
    {error && <p role="alert">{error}</p>}{items.length===0&&!error&&<p>{copy("No unread university replies.", "没有未读的院校回复。")}</p>}
    {items.map(item=><div key={item.id}><MailEvidence item={item}/><a href={`#applications/records/${item.application_id}`}>{copy("Review this application’s mail", "核对这份申请的邮件")}</a><button className="outline-button" onClick={()=>void mark(item.id)}>{copy("Mark reply read", "将回复标为已读")}</button></div>)}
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

export function GmailApplication({detail}:{detail:Detail}) {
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
  const [confirmedCorrection,setConfirmedCorrection]=useState(false)
  const refresh=useCallback(async()=>{const [mail,connection]=await Promise.all([api(path, responses.GmailMailViewSchema),api('/gmail', responses.GmailStatusSchema)]);setView(mail);setStatus(connection)},[path])
  useEffect(() => {
    if (!saving) {
      void refresh().catch(error => setError(errorText(error)))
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
      setError(copy(errorText(error), '未能读取已保存的邮件，请检查连接后重试。'))
    }
  }
  async function act(run:()=>Promise<unknown>) {
    setMailCheck('idle')
    setBusy(true);setError('')
    try {await run();await refresh()} catch(error) {setError(errorText(error))}
    finally {setBusy(false)}
  }
  function changeInquiry(changes: Partial<InquiryEdit>) {
    const next = {...compose, ...changes}
    const unsaved = Boolean(next.editing || next.question || next.recipient || next.subject || next.body || next.attachments.length)
    if (unsaved) inquiries.set(app.application_id, next)
    else inquiries.delete(app.application_id)
    setDirty(unsaved)
    setCompose(next)
    setSelected(null)
  }
  function discardInquiry() {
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
      return {draft: local, error: errorText(error)}
    }
  }
  function startInquirySave() {
    if (inquirySaves.has(app.application_id)) return
    setMailCheck('idle')
    setError('')
    const pending = saveInquiry()
      .catch(error => ({draft: null, error: errorText(error)}))
      .finally(() => inquirySaves.delete(app.application_id))
    inquirySaves.set(app.application_id, pending)
    setSaving(pending)
  }
  async function reviewAction(action:'approve'|'revoke') {
    if(!selected)return
    await act(async()=>setSelected(await api(`${path}/drafts/${selected.draft_id}/${action}`, responses.GmailDraftSchema,json({digest:selected.digest,revision:selected.revision}))))
  }
  async function sendApproved(draft: Draft) {
    setSelected({...draft, approved_until: null})
    const result = await api(`${path}/drafts/${draft.draft_id}/send`, responses.GmailAttemptSchema,
      json({digest:draft.digest,revision:draft.revision}))
    if (result.state === 'not_sent') {
      setError(result.error_code === 'gmail_reconnect_required'
        ? copy('Email not sent. Reconnect Gmail, then review the saved inquiry again.', '邮件未发送。请重新连接 Gmail，然后再次核对已保存的邮件。')
        : copy('Email not sent. Check the connection and review the saved inquiry before approving again.', '邮件未发送。请检查连接，重新核对已保存的邮件，再次批准。'))
    }
  }
  async function openReview(row:Draft) {
    await act(async()=>{
      const attempted=view?.attempts.some(attempt=>attempt.draft_id===row.draft_id)
      setSelected(status?.state==='connected'&&!attempted
        ?await api(`${path}/drafts/${row.draft_id}/review`, responses.GmailDraftSchema,json({digest:row.digest,revision:row.revision}))
        :row)
    })
  }
  const attempt=view?.attempts.find(row=>row.draft_id===selected?.draft_id)
  const oldMatch=view?.associations?.find(row=>row.thread_id===correction&&row.application_id!==app.application_id)
  return <section className={styles.panel} aria-label={copy("Application Gmail inquiry", "申请邮件咨询")}>
    <h2>{copy("University inquiry & replies", "院校咨询与回复")}</h2><p>{identity}</p>
    <p>{connectionLabel(status)}{status?.account&&` · ${status.account}`}. <a href="#settings">{copy("Manage Gmail connection", "管理 Gmail 连接")}</a></p>
    <p>{copy("You can draft locally without Gmail. Sending requires a connected account and your approval. Emailing the university does not submit your application.", "无需连接 Gmail 即可在本机起草邮件。发送前须连接账号并由你批准。咨询院校不会提交申请。")}</p>
    <button className="outline-button" aria-disabled={busy} onClick={()=>void checkSavedMail()}>{copy("Check saved mail", "查看已保存的邮件")}</button>
    {mailCheck==='checking' && <p role="status">{copy('Checking saved mail…', '正在读取已保存的邮件…')}</p>}
    {mailCheck==='checked' && view && <p role="status">{view.drafts.length || view.threads.length || view.messages.length || view.attempts.length
      ? copy('Saved mail refreshed for this application.', '已刷新此申请的邮件记录。')
      : copy('No mail saved for this application yet.', '此申请暂无已保存的邮件。')}</p>}
    {error&&<p role="alert">{error}</p>}
    {saving && <p role="status">{copy("Saving inquiry…", "正在保存咨询邮件…")}</p>}
    {!saving && dirty && <p role="status">{copy("Unsaved inquiry for this application. It stays in this tab until you reload or close it. Review to save a local draft.", "此申请的咨询邮件尚未保存。刷新或关闭标签页后内容会丢失。点击“核对咨询邮件”即可在本机保存草稿。")}</p>}
    {(dirty || editing || selected) && <button type="button" className="outline-button" disabled={busy} onClick={discardInquiry}>
      {dirty ? copy("Discard unsaved inquiry edits", "放弃未保存的邮件修改") : copy("Start a new inquiry", "新建咨询邮件")}
    </button>}
    <form onSubmit={event => {
      event.preventDefault()
      if (!busy && !missingAttachments) startInquirySave()
    }}>
      <fieldset disabled={busy} className={styles.composer}>
        <label htmlFor={`${formId}-question`}>{copy("Unresolved question", "待确认的问题")}</label>
        <textarea id={`${formId}-question`} required maxLength={2000} value={question} onChange={event => changeInquiry({question: event.target.value})}/>
        <label>{copy("One exact recipient", "收件人邮箱（仅限一人）")}<input type="email" required value={recipient} onChange={event => changeInquiry({recipient: event.target.value})}/></label>
        <label>{copy("Subject", "主题")}<input required maxLength={200} value={subject} onChange={event => changeInquiry({subject: event.target.value})}/></label>
        <label htmlFor={`${formId}-body`}>{copy("Exact message", "完整邮件正文")}</label>
        <textarea id={`${formId}-body`} required maxLength={20000} value={body} onChange={event => changeInquiry({body: event.target.value})}/>
        <fieldset><legend>{copy("Application attachments", "申请附件")}</legend>
          {detail.documents.map(file => <label className={styles.check} key={file.document_id}>
            <input type="checkbox" checked={currentAttachments.some(choice => choice.document_id === file.document_id)}
              onChange={event => changeInquiry({attachments: event.target.checked
                ? [...attachments, {document_id: file.document_id, version: file.version}]
                : attachments.filter(choice => choice.document_id !== file.document_id)})}/>
            {file.filename} · {copy("version", "版本")} {file.version} · {file.size} {copy("bytes", "字节")}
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
    {selected&&<section className={styles.evidence} aria-label={copy("Exact email review", "核对待发邮件")}><h3>{copy("Review this email", "核对这封邮件")}</h3>
      <p>{selected.application_label||identity}</p><p>{copy("From:", "发件人")} {selected.account??copy("Connect Gmail and reopen this saved inquiry to verify the sending account before approval.", "请连接 Gmail 并重新打开已保存的邮件，在批准前核实发件账号。")}</p><p>{copy("To:", "收件人")} {selected.recipient}</p><p>{copy("Subject:", "主题")} {selected.subject}</p><pre>{selected.body}</pre>
      <ul>{selected.attachments.map(file=><li key={file.document_id}>{file.filename} · {copy("version", "版本")} {file.version} · {file.size} {copy("bytes", "字节")}</li>)}</ul>
      {!attempt&&<div className={styles.actions}><button className="outline-button" disabled={busy} onClick={()=>{changeInquiry(editableInquiry(selected))}}>{copy("Edit this inquiry", "编辑这封咨询邮件")}</button><button className="outline-button" disabled={busy||!selected.approved_until} onClick={()=>void reviewAction('revoke')}>{copy("Revoke email approval", "撤销邮件发送批准")}</button></div>}
      {attempt?<><p role="status">{attempt.state==='sent'?copy("Sent — Google returned matching send evidence.", "已发送，Google 返回了匹配的发送记录。"):copy("Delivery not confirmed. Do not send this inquiry again.", "发送结果未确认。请勿重复发送。")}</p>{attempt.state==='outcome_unknown'&&<><p>{copy(`Reconnect with ${selected.account} if access expired, then check Sent mail. An absent result or timeout does not prove non-delivery.`, `如果授权过期，请重新连接 ${selected.account}，再核对已发邮件。未找到结果或检查超时均不能证明邮件未发送。`)}</p><button className="outline-button" disabled={busy} onClick={()=>void act(()=>api(`${path}/drafts/${selected.draft_id}/reconcile`, responses.GmailAttemptSchema,json({})))}>{copy("Check exact Sent mail", "核对已发邮件")}</button></>}</>
        :<><button className="outline-button" disabled={busy||!selected.account} onClick={()=>void reviewAction('approve')}>{copy("Approve this exact email", "批准发送这封邮件")}</button><button className="primary-button" disabled={busy||!selected.account||!selected.approved_until} onClick={()=>void act(()=>sendApproved(selected))}>{copy("Send approved email once", "发送一次已批准的邮件")}</button><p>{selected.approved_until?`${copy("Approved until", "批准有效期至")} ${when(selected.approved_until)}.`:copy("Review and approve before sending.", "请先核对并批准邮件。")} {copy("An edit, changed attachment or application change needs fresh approval.", "更改邮件、附件或申请后须重新批准。")}</p></>}
      <details><summary>{copy("Technical details", "技术详情")}</summary><p>Application {selected.application_id} · {copy("version", "版本")} {selected.application_version} · inquiry revision {selected.revision} · fingerprint {selected.digest}</p>{selected.attachments.map(file=><p key={file.document_id}>{file.filename}: SHA-256 {file.sha256}</p>)}{attempt&&<p>Send reference {attempt.provider_message_id??attempt.message_id}</p>}</details>
    </section>}
    <h3>{copy("Conversations & reply checks", "邮件会话与回复检查")}</h3>
    {view?.threads.length===0&&<p>{copy("No conversation is being checked for this application yet. A reviewed inquiry can start one.", "此申请尚未跟踪邮件回复。核对咨询邮件后即可开始。")}</p>}
    {view?.threads.map(row=><article className={styles.evidence} key={`${row.account}:${row.generation}:${row.thread_id}`}>
      <p>{row.application_label} · {row.account}</p><p>{monitoringLabels[row.monitoring]??'Reply checks need attention'} · Last complete check: {when(row.last_successful_check)}</p>
      {row.error&&<p>{guidance[row.error]??'Replies could not be checked. Previous messages and check times are preserved.'}</p>}
      <button className="outline-button" disabled={busy||!row.active} onClick={()=>void act(()=>api(`${path}/threads/${encodeURIComponent(row.thread_id)}`, responses.GmailMailViewSchema,{method:'DELETE'}))}>Stop checking replies</button>
      {(row.monitoring==='needs_reauthorization'||row.monitoring==='stopped')&&row.account===status?.account&&<button className="outline-button" disabled={busy||status?.state!=='connected'} onClick={()=>void act(()=>api(`${path}/threads`, responses.GmailMailViewSchema,json({thread_id:row.thread_id,application_version:app.version,confirmed_application:true})))}>Confirm reply checks for this application</button>}
      <details><summary>{copy("Technical details", "技术详情")}</summary><p>Conversation {row.thread_id}</p></details>
    </article>)}
    <details><summary>{copy("Add an existing conversation", "添加已有会话")}</summary>
      <p>{copy(`Only add a Gmail conversation you have explicitly identified for ${identity}. Lumio does not search your inbox to find it.`,
        `请仅添加你已确认属于「${identity}」的 Gmail 会话。知渡不会搜索你的收件箱。`)}</p>
      <label>{copy("Gmail conversation ID", "Gmail 会话编号")}<input value={thread} onChange={event=>{setThread(event.target.value);setConfirmed(false)}}/></label>
      <label className={styles.check}><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/>
        {copy(`I confirm this conversation belongs to ${identity}, and allow its replies to be checked using ${status?.account||'my connected Gmail account'}.`,
          `我确认此会话属于「${identity}」，并允许使用${status?.account||'我已连接的 Gmail 账号'}检查此会话的回复。`)}</label>
      <button className="outline-button" disabled={busy||!confirmed||!thread} onClick={()=>void act(()=>api(`${path}/threads`, responses.GmailMailViewSchema,json({thread_id:thread,application_version:app.version,confirmed_application:true})))}>{copy("Confirm conversation", "确认会话")}</button>
    </details>
    {!!view?.associations?.some(row=>row.application_id!==app.application_id)&&<details><summary>{copy("Correct a conversation match", "更正会话关联")}</summary>
      <label>Conversation to move<select value={correction} onChange={event=>{setCorrection(event.target.value);setConfirmedCorrection(false)}}><option value="">{copy("Choose a saved conversation", "选择已保存的会话")}</option>{view.associations.filter(row=>row.application_id!==app.application_id).map(row=><option key={row.thread_id} value={row.thread_id}>Mail for {row.application_label}{row.last_message_subject?` · ${row.last_message_subject}`:''} · {row.thread_id}</option>)}</select></label>
      {oldMatch&&<><p>From: {oldMatch.application_label}</p><p>To: {identity}</p><label className={styles.check}><input type="checkbox" checked={confirmedCorrection} onChange={event=>setConfirmedCorrection(event.target.checked)}/>Move this conversation and its saved messages from {oldMatch.application_label} to {identity}. Preserve which messages were read.</label>
        <button className="outline-button" disabled={busy||!confirmedCorrection} onClick={()=>void act(async()=>{await api(`${path}/threads/correct`, responses.GmailMailViewSchema,json({thread_id:oldMatch.thread_id,old_application_id:oldMatch.application_id,old_application_version:oldMatch.application_version,new_application_version:app.version,association_revision:oldMatch.revision,confirmed:true}));setCorrection('');setConfirmedCorrection(false)})}>{copy("Correct application match", "更正关联申请")}</button></>}
    </details>}
    {view?.corrections?.map((row,index)=><p key={index}>Conversation moved from {row.old_label} to {row.new_label} on {when(row.at)}. Previous read states were kept.</p>)}
    {view?.messages.map(item=><MailEvidence key={item.id} item={item}/>)}
  </section>
}
