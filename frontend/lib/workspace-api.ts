import {t} from './language'
import type {ManualReviewReceipt} from '@/components/manual-source-review'
import type {AnswerCitation} from '@/components/answer-citations'

export type Target = { institution: string | null; programme: string | null; country: string | null; intake: string | null; candidate_url: string }
export type Evidence = { evidence_id: string; url: string; excerpt: string; mode: string; checked_at: string; applicable_scope?: string }
export type Requirement = { requirement_id: string; text: string; applicable_scope?: string; evidence_ids: string[]; evidence_state: string }
type SourcedDraftDetail = { applicable_scope: string; evidence_ids: string[]; evidence_state: string }
type Money = { amount: string | null; currency: string }
export type DraftFee = SourcedDraftDetail & {
  fee_id: string; description: string; money: Money; period: 'academic_year' | 'semester' | 'subject' | 'once'
  academic_year: string | null; student_category: string; fee_category: string | null; note: string
}
export type Scholarship = SourcedDraftDetail & {
  scholarship_id: string; name: string; note: string; application_url: string | null; application_method: string
  benefits: { description: string; money: Money | null; tuition_percent: string | null; period: 'academic_year' | 'once' | 'programme' | null }[]
  conditions: string[]; consideration_state: 'unassessed' | 'needs_review' | 'not_applicable' | 'applicable'
}
export type ApplicationKind = 'admission' | 'scholarship'
export type Draft = { target: Target; requirements: Requirement[]; evidence: Evidence[]; source_gaps: string[]; requirements_complete: boolean; fees: DraftFee[]; scholarships: Scholarship[]; application_kind: ApplicationKind; scholarship_target_id: string | null; next_action: { description: string; reason: string; blocker: string | null } }
export type Application = { application_id: string; version: number; draft: Draft }
export type Document = { document_id: string; filename: string; kind: string; size: number; version: number; display_name?: string | null; metadata_version?: number; profile_associated?: boolean; application_ids?: string[] }
export type ApplicationJourney = { application_id: string; stage: 'choose' | 'prepare' | 'submit' | 'waiting' | 'result' }
export type Detail = { journey?: ApplicationJourney; manual_reviews?: ManualReviewReceipt[]; application: Application; documents: Document[]; status: { progress: string; blockers: string[]; unknowns: string[]; next_action: Draft['next_action']; source_modes: string[] } }
export type Workflow = { workflow_id: string; workflow_revision: number; label: string; phase: string; result_application_id: string | null; pending_clarification: { question_revision: number; clarification: { question: string } } | null; progress?: { allowed_actions: string[]; current_stage: string; execution_state: string; error_code: string | null } }
export type Preparation = { ok: boolean; kind?: string; error?: {code: string; message: string}; data?: { draft?: Draft; application?: Application; application_id?: string; historical_preview?: {draft: Draft}; workflow?: Workflow } }
export type ActionReceipt<T = unknown> = {id: string; operation: string; state: string; created_at: string; result: {ok: true; data: T} | {ok: false; error: {code: string; message: string}} | null}
export type PortalReviewReference = {application_id:string; application_version:number; preparation_revision:number; package_id:string|null}
type ChatMessage = {
  id: string; role: string; text: string; created_at?: string; display_text?: string; name?: string
  citations?: AnswerCitation[]
  preference_reply?: 'proposal' | 'cancelled' | 'forgotten' | 'saved'
  preference_review_status?: 'pending' | 'confirmed' | 'dismissed' | 'expired'
  research_job_id?: string
  portal_review?: PortalReviewReference
}
export type TurnProgress = {
  current_human_message_id: string | null
  pending_stage: 'model' | 'tool' | 'none' | 'unknown'
  successful_tool_results: number
  failed_tool_results: number
  unknown_tool_results: number
  last_tool: {name: string | null; outcome: 'success' | 'failed' | 'cancelled' | 'unknown'} | null
  final_answer_retained: boolean
}
export type Chat = { session_id: string; title: string; route: string; reservation: boolean; status: string; error_code: string | null; pending: string[]; selected_application_id: string | null; workflow_selection_required: boolean; context_revision: string; cloud_consent: boolean; consent_revision: number; workflow_summary: Workflow | null; messages: ChatMessage[]; workflows: Workflow[]; preparation: Preparation | null; actions: ActionReceipt[]; turn_progress?: TurnProgress }
export type ReservedChat = Pick<Chat, 'session_id' | 'route'>
export type ConsentGrant = Pick<Chat, 'route' | 'context_revision' | 'consent_revision'> & {granted: boolean}
export type ChatSummary = Pick<Chat, 'session_id' | 'title' | 'route' | 'status' | 'selected_application_id'> & {created_at?: string; updated_at?: string}
export type AIChoice = {route:string;provider:string;provider_label:string;model:string;model_label:string;reasoning:string;selectable:boolean;availability:string;reason:string}
export type AISettings = {version:number;route:string;scope:'new_chats_only';choices:AIChoice[]}
export type Connection = {route: string; mode: string; local_translation?: boolean; academic_names?: Record<string, string>}
export function modelChoice(settings: AISettings | null, route: string | null | undefined) {
  return settings?.choices.find(choice => choice.route === route)
}
export function reasoningLabel(reasoning?: string) {
  if (reasoning === 'high') return t("高")
  if (reasoning === 'none') return t("不适用")
  return reasoning
}
export type ResearchRequest = {source_url?: string | null; intake?: string | null; allow_provisional?: boolean; refresh?: boolean; application_id?: string | null}
export type ResearchJob = {
  job_id: string; chat_id: string; workflow_id: string; workflow_revision: number; current_workflow_revision: number;
  workflow_phase?: Workflow['phase'];
  request_revision: number; request: ResearchRequest; state: 'queued' | 'running' | 'completed' | 'awaiting_clarification' | 'failed' | 'interrupted' | 'cancelled';
  attempts: number; session_route: string | null; current_stage: string | null; last_committed_stage: string | null;
  manual_review_available?: boolean; allowed_actions: string[]; error_code: string | null; failure?: {message: string}; result_ref: string | null;
  clarification?: Workflow['pending_clarification']; preview?: {draft: Draft}; result_application_id?: string | null;
  application_id?: string; preparation?: Preparation; dispatched_work_may_finish?: boolean;
}
export type ResearchJobList = {jobs: ResearchJob[]; limit: number; has_more: boolean}

export class ApiError extends Error {
  constructor(public code: string, message: string) { super(message) }
}
let csrf: string | null = null
let bootstrapPromise: Promise<Connection> | null = null

export async function bootstrap(): Promise<Connection> {
  if (!bootstrapPromise) bootstrapPromise = (async () => {
    const response = await fetch('/api/bootstrap', {cache: 'no-store', credentials: 'same-origin'})
    const envelope = await response.json()
    if (!response.ok || !envelope.ok) throw new ApiError('connection_failed', "无法连接本地服务，请检查启动命令。")
    csrf = envelope.data.csrf
    return {route: envelope.data.route, mode: envelope.data.mode, local_translation: envelope.data.local_translation, academic_names: envelope.data.academic_names}
  })().catch(error => {bootstrapPromise = null; throw error})
  return bootstrapPromise
}

export async function api<T>(path: string, options: RequestInit = {}, reconnect = true): Promise<T> {
  await bootstrap()
  const headers = new Headers(options.headers)
  if (options.body && typeof options.body === 'string') headers.set('Content-Type', 'application/json')
  if (options.method && options.method !== 'GET') headers.set('X-CSRF-Token', csrf!)
  let response: Response
  try { response = await fetch(`/api${path}`, {...options, headers, credentials: 'same-origin', cache: 'no-store'}) }
  catch { throw new ApiError('outcome_unknown', "连接中断。请查看已保存的记录；操作不会自动重发。") }
  if (response.status === 401) {
    bootstrapPromise = null; csrf = null
    // Reconnect reads only. Mutations always keep their original action identity.
    if (reconnect && (!options.method || options.method === 'GET')) return api(path, options, false)
  }
  let envelope
  try { envelope = await response.json() }
  catch { throw new ApiError('outcome_unknown', "服务响应中断。请检查记录后重试同一请求。") }
  if (!response.ok || !envelope.ok) throw new ApiError(envelope.error?.code || 'request_failed', envelope.error?.message || "请求失败，请刷新检查。")
  return envelope.data as T
}

export const json = (body: object, method = 'POST'): RequestInit => ({method, body: JSON.stringify(body)})
