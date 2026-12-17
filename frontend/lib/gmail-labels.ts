import {currentLanguage} from './language'
import {copy} from './preparation-labels'
import type {GmailStatusSchema, ResponseOf} from './response-schemas'

type Status = ResponseOf<typeof GmailStatusSchema>
type Pair = readonly [english: string, chinese: string]
type Labels = Readonly<Record<string, Pair>>

function label(labels: Labels, key: string, fallback: string) {
  return Object.hasOwn(labels, key) ? copy(...labels[key]) : fallback
}

export function mailTime(seconds: number) {
  return new Date(seconds * 1000).toLocaleString(currentLanguage())
}

export function lastCheck(seconds: number | null) {
  return seconds === null
    ? copy('No reply checks completed yet', '暂无成功检查记录')
    : copy(`Last complete check: ${mailTime(seconds)}`, `上次检查完成时间：${mailTime(seconds)}`)
}

export function mailSize(size: number) {
  return copy(`${size} ${size === 1 ? 'byte' : 'bytes'}`, `${size} 字节`)
}

const connections: Labels = {
  connected: ['Connected', '已连接'],
  disconnected: ['Not connected', '未连接'],
  connecting: ['Finish connecting or cancel', '请完成连接或取消'],
  disconnecting: [
    'Disconnecting. Once the current request ends, select “Finish disconnecting”.',
    '正在断开连接。当前请求结束后，请点击“完成断开连接”。',
  ],
  gmail_reconnect_required: ['Reconnect to check or send mail', '请重新连接以查收或发送邮件'],
  gmail_secure_store_locked: ['Unlock your password keyring', '请解锁密码密钥环'],
  gmail_secure_store_unavailable: ['Password keyring unavailable', '密码密钥环不可用'],
}

export function connectionLabel(status: Status | null) {
  return status
    ? label(connections, status.state, copy('Check your connection', '请检查连接'))
    : copy('Checking connection…', '正在检查连接…')
}

const monitoring: Labels = {
  monitoring: ['Checking replies', '正在检查回复'],
  stopped: ['Reply checks stopped', '已停止检查回复'],
  stopping: ['Stopping reply checks after this request', '当前请求结束后将停止检查回复'],
  needs_reauthorization: ['Reply checks paused. Confirm access again.', '已暂停检查回复，请重新授权。'],
  archived: ['Application archived. Reply checks stopped.', '申请已归档，已停止检查回复。'],
  corrected: ['Moved to the correct application', '已移至正确的申请'],
  historical: ['Previous connection · history only', '此前的连接 · 仅保留历史记录'],
}

export function monitoringLabel(state: string) {
  return label(monitoring, state, copy('Check your reply settings', '请检查回复设置'))
}

const monitoringProblems: Record<NonNullable<Status['monitoring_problem']>, Pair> = {
  internal: [
    'Restart the local service to resume automatic checks. You can still check replies manually.',
    '请重启本地服务以恢复自动检查。你仍可手动检查回复。',
  ],
  storage: ['Local storage is unavailable. Check your workspace and refresh.', '本地存储不可用，请检查工作区后刷新。'],
  busy: ['Wait for the current mail request to finish, then refresh.', '请等待当前邮件请求完成后刷新。'],
  provider: [
    'Check replies again or refresh after the next automatic check.',
    '请重新检查回复，或等下次自动检查后再刷新。',
  ],
}

export function monitoringProblem(problem: NonNullable<Status['monitoring_problem']>, since?: number | null) {
  const delay = since == null
    ? copy('Reply checks are delayed.', '回复检查有延迟。')
    : copy(`Reply checks delayed since ${mailTime(since)}.`, `自 ${mailTime(since)} 起，回复检查出现延迟。`)
  return `${delay} ${copy(...monitoringProblems[problem])}`
}

const guidance: Labels = {
  gmail_client_not_configured: [
    'Google Desktop OAuth is not set up. Ask your administrator to configure it. Never paste credentials here.',
    '尚未设置 Google 桌面应用授权。请联系管理员配置 OAuth，切勿在此粘贴登录凭据。',
  ],
  gmail_secure_store_locked: [
    'Unlock your Linux password keyring and try again. Lumio won’t save credentials in a file.',
    '请解锁 Linux 密码密钥环后重试。知渡不会将登录凭据存入文件。',
  ],
  gmail_secure_store_unavailable: [
    'Ask your administrator to enable Linux Secret Service and unlock the password keyring. Lumio won’t save credentials in a file.',
    '请联系管理员启用 Linux Secret Service 并解锁密码密钥环。知渡不会将登录凭据存入文件。',
  ],
  gmail_account_mismatch: [
    'Choose the expected Gmail address in Google and reconnect. Use the original account for saved inquiries.',
    '请重新连接，在 Google 中选择你填写的 Gmail 账号。查看已保存的咨询邮件须使用原账号。',
  ],
  gmail_scope_or_grant_mismatch: [
    'The permissions Google granted differ from those shown here. Ask your administrator to check them before reconnecting.',
    'Google 授予的权限与此处列出的权限不符。请联系管理员核对后重新连接。',
  ],
  gmail_disconnect_first: [
    'Disconnect the previous account first. If that fails, unlock your password keyring and try disconnecting again.',
    '请先断开原账号的连接。若失败，请解锁密码密钥环再试。',
  ],
  gmail_cleanup_required: ['Finish disconnecting before reconnecting.', '请先完成断开连接，再重新连接。'],
  gmail_reconnect_required: [
    'Access expired or was revoked. Reconnect the original Gmail account. Your saved inquiries and replies are still here.',
    '授权已过期或被撤销。请重新连接原 Gmail 账号，已保存的咨询邮件和回复仍在。',
  ],
  gmail_possible_duplicate: [
    'An identical email may have been sent. Check saved mail and review the earlier attempt.',
    '相同的邮件可能已发送。请查看已保存的邮件，核对上次发送结果。',
  ],
  gmail_connection_changed: [
    'The connection changed. Check saved mail before continuing. Lumio won’t resend automatically.',
    '连接已变更，请先检查已保存的邮件。知渡不会自动重发。',
  ],
  gmail_invalid_oauth_state: [
    'This link expired or was already used. Start a new connection in Settings.',
    '此链接已过期或已使用。请在设置中重新连接。',
  ],
  gmail_oauth_denied: [
    'Google authorization wasn’t completed. Reconnect only if you agree to the permissions shown.',
    '未完成 Google 授权。请在同意所列权限后再重新连接。',
  ],
  gmail_stale_approval: [
    'The reviewed email or its application changed. Reload the application and review the email and files before approving again.',
    '已核对的邮件或申请有变动。请重新加载申请，核对邮件和附件后再批准发送。',
  ],
  gmail_stale_draft: [
    'A newer draft is available. Check saved mail and review the latest version before editing.',
    '草稿已有更新。请查看已保存的邮件，核对最新版本后再编辑。',
  ],
  gmail_stale_application: [
    'This application changed or was archived. Reopen it before reviewing mail.',
    '申请已变更或归档。请重新打开申请后再核对邮件。',
  ],
  gmail_application_identity_required: [
    'Complete the application details before preparing an inquiry.',
    '请先补全申请信息，再起草咨询邮件。',
  ],
  gmail_stale_or_foreign_attachment: [
    'An attachment changed or belongs to another application. Select the current files for this application and review again.',
    '附件已变更或属于其他申请。请重新选择本申请的最新文件并核对。',
  ],
  gmail_approval_required: [
    'Approval expired or was revoked. Review this email and approve it again.',
    '发送批准已过期或撤销。请重新核对并批准发送这封邮件。',
  ],
  gmail_draft_already_attempted: [
    'A send was already attempted. Check the saved result and do not send this inquiry again.',
    '已尝试发送这封咨询邮件。请查看发送记录，切勿重复发送。',
  ],
  gmail_single_address_required: [
    'Enter one email address without a display name, CC or BCC.',
    '请只填写一个邮箱地址，勿添加姓名、抄送或密送地址。',
  ],
  gmail_invalid_header: [
    'Remove unsupported line breaks or headers from the recipient, subject or filename.',
    '请移除收件人、主题或文件名中不支持的换行符或邮件头。',
  ],
  gmail_ambiguous_association: [
    'This conversation belongs to another application. Review both applications before moving it.',
    '此会话已关联其他申请。请先核对两份申请，再更正关联。',
  ],
  gmail_association_changed: [
    'The conversation match changed. Refresh saved mail and check both applications again.',
    '会话关联已变更。请刷新已保存的邮件，重新核对两份申请。',
  ],
  gmail_association_confirmation_required: [
    'Confirm which application this conversation belongs to before checking replies.',
    '请先确认该会话对应的申请，再检查回复。',
  ],
  gmail_access_busy: ['A mail request is still running. Try again shortly.', '仍有邮件请求正在处理，请稍后重试。'],
  gmail_disconnect_in_progress: [
    'Disconnection is still in progress. Refresh the connection before trying again.',
    '正在断开连接。请刷新连接状态后再试。',
  ],
  gmail_attachment_limit: [
    'Choose up to five files from this application, totalling no more than 5 MiB.',
    '请从本申请中选择最多 5 个文件，总大小不得超过 5 MiB。',
  ],
  gmail_thread_limit: [
    'Stop checking another conversation before adding one. You’ve reached the limit.',
    '会话数量已达上限。请先停止检查一个会话，再添加新会话。',
  ],
  gmail_response_limit: [
    'This conversation is too large. Review it in Gmail. Lumio won’t search your inbox.',
    '会话内容过多，请在 Gmail 中查看。知渡不会搜索你的收件箱。',
  ],
  gmail_not_found: [
    'Google couldn’t find the conversation. Verify its ID in Gmail. Earlier replies and check times are saved.',
    'Google 未找到此会话。请在 Gmail 中核对会话编号。此前的回复和检查时间均已保留。',
  ],
  gmail_wrong_thread: [
    'Google returned a different conversation. Nothing was saved. Confirm the match before checking again.',
    'Google 返回了其他会话，内容未保存。请核对会话关联后再检查。',
  ],
  gmail_message_not_found: ['This reply is unavailable. Refresh mail notifications.', '此回复不可用，请刷新邮件通知。'],
  gmail_evidence_mismatch: [
    'The sent email didn’t match this inquiry. Check Sent in Gmail and do not send again.',
    '已发邮件与此咨询邮件不符。请在 Gmail 中核对已发邮件，切勿重新发送。',
  ],
  outcome_unknown: [
    'Check the saved inquiry and its delivery result. Do not send it again until you can confirm what happened.',
    '发送结果尚未确认。请查看咨询邮件和发送记录，切勿重复发送。',
  ],
  application_conflict: ['The application changed. Reopen it and review the inquiry again.', '申请已变更。请重新打开申请并核对咨询邮件。'],
  document_not_found: [
    'An attachment is missing. Check Documents for this application and select the current files.',
    '找不到附件。请在文档库中查看本申请的文件，重新选择最新版本。',
  ],
  invalid_request: ['Check the inquiry fields and attachment versions.', '请核对咨询邮件内容和附件版本。'],
  mail_records_unavailable: [
    'Couldn’t check saved mail. Lumio won’t resend automatically.',
    '无法读取已保存的邮件。知渡不会自动重发。',
  ],
  mail_not_sent: [
    'Email not sent. Check the connection and review the saved inquiry before approving again.',
    '邮件未发送。请检查连接，重新核对已保存的邮件后再批准发送。',
  ],
  mail_not_sent_reconnect: [
    'Email not sent. Reconnect Gmail and review the saved inquiry again.',
    '邮件未发送。请重新连接 Gmail，再核对已保存的邮件。',
  ],
}

export function mailGuidance(code: string, fallback = copy(
  'Mail is unavailable. Check the connection and saved mail before trying again.',
  '邮件服务暂不可用。请先检查连接和已保存的邮件，再重试。',
)) {
  return label(guidance, code, fallback)
}
