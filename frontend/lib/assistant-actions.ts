import {saveRecoveryMarker, recoveryStorageMessage} from './recovery-storage'
import type {z} from 'zod/v4'
import {actionReceiptSchema} from './response-schemas'
import {api, ApiError, json, type ActionReceipt} from './workspace-api'

export function receiptResult<T>(receipt: ActionReceipt<T>) {
  if (receipt.state === 'pending' || !receipt.result) {
    throw new ApiError('outcome_unknown', '请求仍在执行。请检查保留记录。')
  }
  if (receipt.state === 'interrupted') {
    throw new ApiError('request_interrupted', '请求已停止。可检查保留的对话并恢复未完成的工作。')
  }
  if (!receipt.result.ok) throw new ApiError(receipt.result.error.code, receipt.result.error.message)
  return receipt.result.data
}

export type AssistantMutation<T> = {id: string; perform: (checkCurrent: () => void) => Promise<T>}

/** After an interrupted acknowledgement, check the durable receipt before deciding whether to replay. */
export function assistantMutation<S extends z.ZodType>(path: string, schema: S, receiptPath: string, id: string, body: object | Blob, options: {method?: string; recoverReservation?: boolean; previouslyAttempted?: boolean; receiptOnlyOnRetry?: boolean} = {}): AssistantMutation<z.output<S>> {
  const receiptSchema = actionReceiptSchema(schema)
  let attempted = Boolean(options.previouslyAttempted)
  let result: z.output<S> | undefined
  return {
    id,
    async perform(checkCurrent: () => void): Promise<z.output<S>> {
      if (result !== undefined) return result
      if (attempted) {
        try {
          const receipt = await api(receiptPath, receiptSchema)
          if (!(options.recoverReservation && receipt.state === 'pending')) {
            result = receiptResult(receipt)
            return result
          }
        } catch (failure) {
          if (failure instanceof ApiError && failure.code === 'malformed_response') throw new ApiError('outcome_unknown', failure.message)
          if (!(failure instanceof ApiError && failure.code === 'action_not_found')) throw failure
          if (options.receiptOnlyOnRetry) throw failure
        }
      }
      checkCurrent()
      attempted = true
      const request = body instanceof Blob ? {method: 'POST', body} : json({action_id: id, ...body}, options.method)
      if (options.receiptOnlyOnRetry) body = {}
      result = await api(path, schema, request)
      return result
    },
  }
}

export type AssistantReceiptMarker =
  | {stage: 'reservation'; id: string}
  | {stage: 'approval' | 'dispatch'; id: string; chatId: string}

const receiptStorageKey = 'lumio-assistant-receipt'
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

export function restoreAssistantReceipt(): AssistantReceiptMarker | null {
  try {
    const marker = JSON.parse(sessionStorage.getItem(receiptStorageKey) ?? 'null')
    if (!marker || typeof marker.id !== 'string' || !uuid.test(marker.id)) return null
    if (marker.stage === 'reservation') return {stage: marker.stage, id: marker.id}
    if (['approval', 'dispatch'].includes(marker.stage) && typeof marker.chatId === 'string' && uuid.test(marker.chatId)) {
      return {stage: marker.stage, id: marker.id, chatId: marker.chatId}
    }
  } catch { /* Session storage may be disabled. */ }
  return null
}

export function rememberAssistantReceipt(marker: AssistantReceiptMarker | null) {
  if (marker) {
    if (!saveRecoveryMarker(receiptStorageKey, marker)) throw new ApiError('recovery_storage_unavailable', recoveryStorageMessage)
    return
  }
  try { sessionStorage.removeItem(receiptStorageKey) }
  catch { /* A retained completed receipt can be safely reconciled again. */ }
}

export function assistantReceiptPath(marker: AssistantReceiptMarker) {
  const scope = marker.stage === 'reservation' ? '/chats' : `/chats/${marker.chatId}`
  return `${scope}/actions/${marker.id}`
}

const recoveryMessages: Record<string, string> = {
  file_review_unsupported: '无法读取完整文本。请尝试较短的文字版 PDF 或 DOCX，或粘贴需要审阅的内容。',
  file_review_unavailable: '当前模型无法审阅文档。请移除文件，或选择支持的模型并新建对话。',
  document_conflict: '文档版本已更改。请移除后重新选择。',
  subscription_quota_exceeded: '所选模型的额度已用完。额度恢复后，可在此对话中继续。',
  provider_insufficient_funds: '当前提供方的余额不足。恢复余额后，可在此对话中继续。',
  budget_exceeded: '所选模型的预算不足。恢复额度后，可在此对话中继续。',
  provider_network_error: '模型连接中断。请检查网络，再继续保留的对话。',
  provider_timeout: '模型响应超时。请检查连接，再继续保留的对话。',
  provider_auth_unavailable: '模型登录不可用。请检查本机的提供方登录状态。',
  subscription_unavailable: 'ChatGPT 订阅连接不可用。请检查本机的 Codex CLI 和 ChatGPT 登录状态。',
  provider_configuration_error: '当前模型配置无法启动。请检查本地连接设置。',
  subscription_model_unavailable: '当前模型不可用。请检查模型权限，或在设置中为新对话选择可用模型。',
  provider_model_unavailable: '当前模型不可用。请检查模型权限，或在设置中为新对话选择可用模型。',
  route_unavailable: '当前模型不可用。请打开模型设置，检查连接或选择可用的新对话默认模型。',
  route_unconfigured: '当前模型不可用。请用原有模型配置启动本地服务。',
  session_mode_mismatch: '此对话需要原有模型与来源配置。请检查设置或用已配置的模型开始新对话。',
  context_limit: '本轮对话过长。继续时，小渡将不读取过大的工具结果，并会要求缩小查询范围。完整对话记录仍会保存。你也可以停止本轮，再发送更具体的请求。',
  context_conflict: '对话、工作目标或授权已变化。请核对当前对话后重新发送。',
  cloud_consent_required: '请重新核对此对话的云端授权后发送。',
  cloud_consent_revoked: '对话授权已撤销。再次发送前需重新确认授权。',
  consent_context_required: '暂时无法核实对话授权。请刷新对话记录。',
  consent_conflict: '对话授权已变化。请核对后重新发送。',
  stopped: '请求已停止。可检查保留的对话并恢复未完成的工作。',
  session_stopped: '请求已停止。可检查保留的对话并恢复未完成的工作。',
}

export function assistantRecoveryMessage(code: string | null | undefined) {
  return code ? recoveryMessages[code] : undefined
}
