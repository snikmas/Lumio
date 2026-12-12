'use client'

import * as responses from '@/lib/response-schemas'
import {useCallback, useEffect, useId, useState} from 'react'
import {api, ApiError, json, type Detail} from '@/lib/workspace-api'
import {applicationLabel, selectedAwardName} from '@/lib/application-label'
import styles from './gmail-pilot.module.css'


type Authorization = responses.ResponseOf<typeof responses.GmailAuthorizationSchema>
type Status = responses.ResponseOf<typeof responses.GmailStatusSchema>

type Draft = responses.ResponseOf<typeof responses.GmailDraftSchema>


type Evidence = responses.ResponseOf<typeof responses.GmailEvidenceSchema>


type MailView = responses.ResponseOf<typeof responses.GmailMailViewSchema>
const when = (value:number|null|undefined) => value ? new Date(value * 1000).toLocaleString() : 'Not checked yet'
const connectionLabels:Record<string,string> = {
  connected:'Connected', disconnected:'Not connected', connecting:'Connection needs to finish or be removed',
  disconnecting:'Stopping access — a request is finishing', gmail_reconnect_required:'Reconnect to check or send mail',
  gmail_secure_store_locked:'Password keyring is locked', gmail_secure_store_unavailable:'Password keyring is unavailable',
}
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
const connectionLabel = (status:Status|null) => status ? connectionLabels[status.state] ?? 'Connection needs attention' : 'Checking connection…'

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
  return <section className={`settings-section ${styles.panel}`} aria-label="Gmail connection">
    <h2>Gmail inquiries & replies</h2>
    <p>Connect one account to send reviewed university inquiries and check only the conversations you choose. Your inbox is not scanned. Stored incoming messages and mailbox evidence are not included in assistant context; outgoing drafts can use text you consent to share in chat.</p>
    <p role="status">{checking?'Checking connection…':connectionError?'Connection check failed':connectionLabel(status)}{status?.account && ` · ${status.account}`}. Last complete reply check: {when(status?.last_successful_check)}.</p>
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
    <label>Expected Gmail address<input type="email" disabled={busy} value={account} onChange={event=>{setAccount(event.target.value);if(authorization)void cancelConnection()}} autoComplete="off"/></label>
    <div className={styles.actions}>
      <button className="primary-button" disabled={busy||!account||status?.state==='connected'} onClick={()=>void action('connect')}>{status?.account?'Reconnect Gmail':'Connect Gmail'}</button>
      <button className="outline-button" disabled={busy||checking} onClick={()=>void refresh()}>Refresh connection</button>
      <button className="outline-button" disabled={busy||status?.state!=='connected'} onClick={()=>void action('check')}>Check replies now</button>
    </div>
    {activeAuthorization&&<div><p><a href={authorization.authorization_url} target="_blank" rel="noreferrer">Continue in Google’s browser consent screen</a>. This one-use link expires in five minutes. Return here and refresh after consent.</p><button className="outline-button" disabled={busy} onClick={()=>void cancelConnection()}>Cancel Google connection</button></div>}
    {error && <p role="alert">{error}</p>}
    {status?.oauth_error && <p role="alert">{guidance[status.oauth_error]??'Google connection did not finish. Start a fresh connection from Settings.'}</p>}
    <p>Google grants <strong>gmail.readonly (restricted, account-wide mail and settings views)</strong> and <strong>gmail.send (sensitive, send as you)</strong>. Lumio restricts its own reads to your chosen application conversations. Every outgoing email needs separate approval.</p>
    <details><summary>Disconnect and privacy</summary>
      <p>Reply checks run only while this local service and network are available, with catch-up after wake. No automatic follow-ups, deletion or mailbox changes.</p>
      <label className={styles.check}><input type="checkbox" checked={revoke} onChange={event=>setRevoke(event.target.checked)}/>Also revoke the Google project grant. This can invalidate other clients and scopes of this same Google project, not only Lumio.</label>
      <p>Disconnect first stops pending work. If a request was already admitted, access is shown as stopping until it finishes; retry disconnect to finish removal. No new request starts after disconnect completes. A locked or unavailable Linux password keyring blocks access; there is no file fallback. Backups and copied workspaces require fresh consent.</p>
    </details>
    <button className="outline-button" disabled={busy} onClick={()=>void action('disconnect')}>{status?.state==='disconnecting'?'Finish disconnecting':'Disconnect Gmail'}</button>
    <p>Portal status is separate. HIT and ZJU require a non-Gmail registration address; this inquiry service does not promise their registration or decision notices in Gmail.</p>
  </section>
}

function MailEvidence({item}:{item:Evidence}) {
  return <article className={styles.evidence}>
    <h3>{item.subject||'Message without a verified subject'}</h3>
    <p>{item.application_label} · {item.account}</p>
    <p>From (unverified): {item.from} · Checked {when(item.received_check)}</p>
    <pre>{item.text||'No plain-text message is available here. Open Gmail to review it; active HTML and remote content are not displayed.'}</pre>
    {item.attachments.length>0 && <ul>{item.attachments.map((file,index)=><li key={index}>{file.filename} · {file.size} bytes · not opened</li>)}</ul>}
    <p>Review the message, then verify any request with the institution before acting.</p>
    <details><summary>Technical details</summary><p>Application {item.application_id} · conversation {item.thread_id} · message {item.provider_message_id}</p></details>
  </article>
}

export function GmailNotifications() {
  const [items,setItems] = useState<Evidence[]>([])
  const [error,setError] = useState('')
  const refresh=useCallback(async()=>{try {setItems(await api('/gmail/notifications', responses.GmailEvidenceListSchema));setError('')} catch(error) {setError(errorText(error))}},[])
  useEffect(()=>{void refresh();const timer=setInterval(()=>void refresh(),30_000);return()=>clearInterval(timer)},[refresh])
  async function mark(id:string) {try {setItems(await api(`/gmail/notifications/${id}/read`, responses.GmailEvidenceListSchema,json({})))} catch(error) {setError(errorText(error))}}
  return <section className={styles.panel} aria-label="Gmail notifications"><h2>University replies</h2>
    <p>Mail is evidence to review, not an automatic application status change or permission to act.</p>
    <button className="outline-button" onClick={()=>void refresh()}>Refresh mail notifications</button>
    {error && <p role="alert">{error}</p>}{items.length===0&&!error&&<p>No unread university replies.</p>}
    {items.map(item=><div key={item.id}><MailEvidence item={item}/><a href={`#applications/records/${item.application_id}`}>Review this application’s mail</a><button className="outline-button" onClick={()=>void mark(item.id)}>Mark reply read</button></div>)}
  </section>
}

export function GmailApplication({detail}:{detail:Detail}) {
  const app=detail.application
  const formId=useId()
  const path=`/applications/${app.application_id}/gmail`
  const identity=applicationLabel(app.draft.target,app.draft.application_kind,selectedAwardName(app.draft))
  const [view,setView]=useState<MailView|null>(null)
  const [status,setStatus]=useState<Status|null>(null)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [selected,setSelected]=useState<Draft|null>(null)
  const [editing,setEditing]=useState<Draft|null>(null)
  const [question,setQuestion]=useState('')
  const [recipient,setRecipient]=useState('')
  const [subject,setSubject]=useState('')
  const [body,setBody]=useState('')
  const [files,setFiles]=useState<string[]>([])
  const [thread,setThread]=useState('')
  const [confirmed,setConfirmed]=useState(false)
  const [correction,setCorrection]=useState('')
  const [confirmedCorrection,setConfirmedCorrection]=useState(false)
  const refresh=useCallback(async()=>{const [mail,connection]=await Promise.all([api(path, responses.GmailMailViewSchema),api('/gmail', responses.GmailStatusSchema)]);setView(mail);setStatus(connection)},[path])
  useEffect(()=>{void refresh().catch(error=>setError(errorText(error)))},[refresh])
  async function act(run:()=>Promise<unknown>) {
    setBusy(true);setError('')
    try {await run();await refresh()} catch(error) {setError(errorText(error))}
    finally {setBusy(false)}
  }
  function changed(set:(value:string)=>void,value:string) {set(value);setSelected(null)}
  async function reviewAction(action:'approve'|'revoke') {
    if(!selected)return
    await act(async()=>setSelected(await api(`${path}/drafts/${selected.draft_id}/${action}`, responses.GmailDraftSchema,json({digest:selected.digest,revision:selected.revision}))))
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
  return <section className={styles.panel} aria-label="Application Gmail inquiry">
    <h2>University inquiry & replies</h2><p>{identity}</p>
    <p>{connectionLabel(status)}{status?.account&&` · ${status.account}`}. <a href="#settings">Manage Gmail connection</a></p>
    <p>Prepare an inquiry here or ask the assistant to draft one using consented chat inputs. Local drafting does not need a connected account. This is independent email, not a portal submission or a promise of portal decision notices.</p>
    <button className="outline-button" disabled={busy} onClick={()=>void act(refresh)}>Check saved mail</button>
    {error&&<p role="alert">{error}</p>}
    <button className="outline-button" disabled={busy} onClick={()=>{setSelected(null);setEditing(null);setQuestion('');setRecipient('');setSubject('');setBody('');setFiles([])}}>Start a new inquiry</button>
    <form onSubmit={event=>{event.preventDefault();void act(async()=>{
      const payload={action_id:editing?.draft_id??crypto.randomUUID(),expected_revision:editing?.revision??null,application_version:app.version,question,recipient,subject,body,attachments:files.map(id=>({document_id:id,version:detail.documents.find(file=>file.document_id===id)!.version}))}
      const local=await api(editing?`${path}/drafts/${editing.draft_id}`:`${path}/drafts`, responses.GmailDraftSchema,json(payload,editing?'PUT':'POST'))
      const draft=status?.state==='connected'?await api(`${path}/drafts/${local.draft_id}/review`, responses.GmailDraftSchema,json({digest:local.digest,revision:local.revision})):local
      setSelected(draft);setEditing(draft)
    })}}>
      <label htmlFor={`${formId}-question`}>Unresolved question</label><textarea id={`${formId}-question`} required maxLength={2000} value={question} onChange={event=>changed(setQuestion,event.target.value)}/>
      <label>One exact recipient<input type="email" required value={recipient} onChange={event=>changed(setRecipient,event.target.value)}/></label>
      <label>Subject<input required maxLength={200} value={subject} onChange={event=>changed(setSubject,event.target.value)}/></label>
      <label htmlFor={`${formId}-body`}>Exact message</label><textarea id={`${formId}-body`} required maxLength={20000} value={body} onChange={event=>changed(setBody,event.target.value)}/>
      <fieldset><legend>Application attachments</legend>{detail.documents.map(file=><label className={styles.check} key={file.document_id}><input type="checkbox" checked={files.includes(file.document_id)} onChange={event=>{setSelected(null);setFiles(event.target.checked?[...files,file.document_id]:files.filter(id=>id!==file.document_id))}}/>{file.filename} · version {file.version} · {file.size} bytes</label>)}{detail.documents.length===0&&<p>No files linked to this application. Link a document in Documents first.</p>}</fieldset>
      <button className="outline-button" disabled={busy}>Review inquiry</button>
    </form>
    {view?.drafts.map(row=><button className="outline-button" disabled={busy} key={row.draft_id} onClick={()=>void openReview(row)}>Review saved inquiry: {row.subject}</button>)}
    {selected&&<section className={styles.evidence} aria-label="Exact email review"><h3>Review this email</h3>
      <p>{selected.application_label||identity}</p><p>From: {selected.account??'Connect Gmail and reopen this saved inquiry to verify the sending account before approval.'}</p><p>To: {selected.recipient}</p><p>Subject: {selected.subject}</p><pre>{selected.body}</pre>
      <ul>{selected.attachments.map(file=><li key={file.document_id}>{file.filename} · version {file.version} · {file.size} bytes</li>)}</ul>
      {!attempt&&<div className={styles.actions}><button className="outline-button" disabled={busy} onClick={()=>{setEditing(selected);setQuestion(selected.question);setRecipient(selected.recipient);setSubject(selected.subject);setBody(selected.body);setFiles(selected.attachments.map(file=>file.document_id));setSelected(null)}}>Edit this inquiry</button><button className="outline-button" disabled={busy||!selected.approved_until} onClick={()=>void reviewAction('revoke')}>Revoke email approval</button></div>}
      {attempt?<><p role="status">{attempt.state==='sent'?'Sent — Google returned matching send evidence.':'Delivery not confirmed. Do not send this inquiry again.'}</p>{attempt.state==='outcome_unknown'&&<><p>Reconnect with {selected.account} if access expired, then check Sent mail. An absent result or timeout does not prove non-delivery.</p><button className="outline-button" disabled={busy} onClick={()=>void act(()=>api(`${path}/drafts/${selected.draft_id}/reconcile`, responses.GmailAttemptSchema,json({})))}>Check exact Sent mail</button></>}</>
        :<><button className="outline-button" disabled={busy||!selected.account} onClick={()=>void reviewAction('approve')}>Approve this exact email</button><button className="primary-button" disabled={busy||!selected.account||!selected.approved_until} onClick={()=>void act(()=>api(`${path}/drafts/${selected.draft_id}/send`, responses.GmailAttemptSchema,json({digest:selected.digest,revision:selected.revision})))}>Send approved email once</button><p>{selected.approved_until?`Approved until ${when(selected.approved_until)}.`:'Review and approve before sending.'} An edit, changed attachment or application change needs fresh approval.</p></>}
      <details><summary>Technical details</summary><p>Application {selected.application_id} · version {selected.application_version} · inquiry revision {selected.revision} · fingerprint {selected.digest}</p>{selected.attachments.map(file=><p key={file.document_id}>{file.filename}: SHA-256 {file.sha256}</p>)}{attempt&&<p>Send reference {attempt.provider_message_id??attempt.message_id}</p>}</details>
    </section>}
    <h3>Conversations & reply checks</h3>
    {view?.threads.length===0&&<p>No conversation is being checked for this application yet. A reviewed inquiry can start one.</p>}
    {view?.threads.map(row=><article className={styles.evidence} key={`${row.account}:${row.generation}:${row.thread_id}`}>
      <p>{row.application_label} · {row.account}</p><p>{monitoringLabels[row.monitoring]??'Reply checks need attention'} · Last complete check: {when(row.last_successful_check)}</p>
      {row.error&&<p>{guidance[row.error]??'Replies could not be checked. Previous messages and check times are preserved.'}</p>}
      <button className="outline-button" disabled={busy||!row.active} onClick={()=>void act(()=>api(`${path}/threads/${encodeURIComponent(row.thread_id)}`, responses.GmailMailViewSchema,{method:'DELETE'}))}>Stop checking replies</button>
      {(row.monitoring==='needs_reauthorization'||row.monitoring==='stopped')&&row.account===status?.account&&<button className="outline-button" disabled={busy||status?.state!=='connected'} onClick={()=>void act(()=>api(`${path}/threads`, responses.GmailMailViewSchema,json({thread_id:row.thread_id,application_version:app.version,confirmed_application:true})))}>Confirm reply checks for this application</button>}
      <details><summary>Technical details</summary><p>Conversation {row.thread_id}</p></details>
    </article>)}
    <details><summary>Add an existing conversation</summary><p>Only add a Gmail conversation you have explicitly identified for {identity}. Lumio does not search your inbox to find it.</p>
      <label>Gmail conversation ID<input value={thread} onChange={event=>{setThread(event.target.value);setConfirmed(false)}}/></label>
      <label className={styles.check}><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/>I confirm this conversation belongs to {identity}, and allow its replies to be checked using {status?.account||'my connected Gmail account'}.</label>
      <button className="outline-button" disabled={busy||!confirmed||!thread} onClick={()=>void act(()=>api(`${path}/threads`, responses.GmailMailViewSchema,json({thread_id:thread,application_version:app.version,confirmed_application:true})))}>Confirm conversation</button>
    </details>
    {!!view?.associations?.some(row=>row.application_id!==app.application_id)&&<details><summary>Correct a conversation match</summary>
      <label>Conversation to move<select value={correction} onChange={event=>{setCorrection(event.target.value);setConfirmedCorrection(false)}}><option value="">Choose a saved conversation</option>{view.associations.filter(row=>row.application_id!==app.application_id).map(row=><option key={row.thread_id} value={row.thread_id}>Mail for {row.application_label}</option>)}</select></label>
      {oldMatch&&<><p>From: {oldMatch.application_label}</p><p>To: {identity}</p><label className={styles.check}><input type="checkbox" checked={confirmedCorrection} onChange={event=>setConfirmedCorrection(event.target.checked)}/>Move this conversation and its saved messages from {oldMatch.application_label} to {identity}. Preserve which messages were read.</label>
        <button className="outline-button" disabled={busy||!confirmedCorrection} onClick={()=>void act(async()=>{await api(`${path}/threads/correct`, responses.GmailMailViewSchema,json({thread_id:oldMatch.thread_id,old_application_id:oldMatch.application_id,old_application_version:oldMatch.application_version,new_application_version:app.version,association_revision:oldMatch.revision,confirmed:true}));setCorrection('');setConfirmedCorrection(false)})}>Correct application match</button></>}
    </details>}
    {view?.corrections?.map((row,index)=><p key={index}>Conversation moved from {row.old_label} to {row.new_label} on {when(row.at)}. Previous read states were kept.</p>)}
    {view?.messages.map(item=><MailEvidence key={item.id} item={item}/>)}
  </section>
}
