import {z} from 'zod/v4'
import * as responses from './response-schemas'
import {currentLanguage, t} from './language'

export type Target = responses.ResponseOf<typeof responses.TargetSchema>
export type Evidence = responses.ResponseOf<typeof responses.EvidenceSchema>
export type Requirement = responses.ResponseOf<typeof responses.RequirementSchema>


export type DraftFee = responses.ResponseOf<typeof responses.DraftFeeSchema>
export type Scholarship = responses.ResponseOf<typeof responses.ScholarshipSchema>
export type ApplicationKind = responses.ResponseOf<typeof responses.ApplicationKindSchema>
export type Draft = responses.ResponseOf<typeof responses.DraftSchema>
export type Application = responses.ResponseOf<typeof responses.ApplicationSchema>
export type Document = responses.ResponseOf<typeof responses.DocumentSchema>
export type ApplicationJourney = responses.ResponseOf<typeof responses.ApplicationJourneySchema>
export type Detail = responses.ResponseOf<typeof responses.DetailSchema>
export type Workflow = responses.ResponseOf<typeof responses.WorkflowSchema>
export type Preparation = responses.ResponseOf<typeof responses.PreparationSchema>
export type ActionReceipt<T = responses.ResponseOf<typeof responses.ChatActionResultSchema>> = {id: string; operation?: string; state: string; created_at?: string; result: {ok: true; data: T} | {ok: false; error: {code: string; message: string}} | null}
export type PortalReviewReference = responses.ResponseOf<typeof responses.PortalReviewReferenceSchema>

export type TurnProgress = responses.ResponseOf<typeof responses.TurnProgressSchema>
export type ExploreFilters = responses.ResponseOf<typeof responses.ExploreFiltersSchema>
export type Chat = responses.ResponseOf<typeof responses.ChatSchema>
export type ReservedChat = responses.ResponseOf<typeof responses.ReservedChatSchema>
export type ConsentGrant = responses.ResponseOf<typeof responses.ConsentGrantSchema>
export type ChatSummary = responses.ResponseOf<typeof responses.ChatSummarySchema>
export type AIChoice = responses.ResponseOf<typeof responses.AIChoiceSchema>
export type AISettings = responses.ResponseOf<typeof responses.AISettingsSchema>
export type Connection = responses.ResponseOf<typeof responses.ConnectionSchema>
export function modelChoice(settings: AISettings | null, route: string | null | undefined) {
  return settings?.choices.find(choice => choice.route === route)
}
export function reasoningLabel(reasoning?: string) {
  if (reasoning === 'high') return t("高")
  if (reasoning === 'none') return t("不适用")
  return reasoning
}
export type ResearchRequest = responses.ResponseOf<typeof responses.ResearchRequestSchema>
export type ResearchJob = responses.ResponseOf<typeof responses.ResearchJobSchema>
export type ResearchJobList = responses.ResponseOf<typeof responses.ResearchJobListSchema>

export class ApiError extends Error {
  constructor(public code: string, message: string) { super(message) }
}
let csrf: string | null = null
let bootstrapPromise: Promise<Connection> | null = null
const errorEnvelopeSchema = z.object({ok: z.literal(false), error: responses.ErrorSchema})
const successEnvelopeSchema = z.object({ok: z.literal(true), data: z.unknown()})
const bootstrapSchema = responses.ConnectionSchema.extend({csrf: z.string().min(1)})

function malformedResponse(uncertainOutcome = false) {
  return new ApiError(uncertainOutcome ? 'outcome_unknown' : 'malformed_response', 'The local service returned an invalid response. Reload the saved records before retrying.')
}

async function responseData<S extends z.ZodType>(response: Response, schema: S, uncertainOutcome = false): Promise<z.output<S>> {
  let value: unknown
  try { value = await response.json() }
  catch (error) {
    if (error instanceof SyntaxError) throw malformedResponse(uncertainOutcome)
    throw new ApiError('outcome_unknown', "服务响应中断。请检查记录后重试同一请求。")
  }
  const failure = errorEnvelopeSchema.safeParse(value)
  if (failure.success) {
    const {code, message} = failure.data.error
    if (code === 'storage_busy') {
      throw new ApiError(code, currentLanguage() === 'en'
        ? 'Another change is being saved. Wait a moment and try again.'
        : '正在保存其他更改，请稍后重试。')
    }
    throw new ApiError(code, message)
  }
  if (!response.ok) throw malformedResponse(uncertainOutcome)
  const envelope = successEnvelopeSchema.safeParse(value)
  if (!envelope.success || !Object.hasOwn(envelope.data, 'data')) throw malformedResponse(uncertainOutcome)
  const parsed = schema.safeParse(envelope.data.data)
  if (!parsed.success) throw malformedResponse(uncertainOutcome)
  return parsed.data
}

export async function bootstrap(): Promise<Connection> {
  if (!bootstrapPromise) bootstrapPromise = (async () => {
    let response: Response
    try { response = await fetch('/api/bootstrap', {cache: 'no-store', credentials: 'same-origin'}) }
    catch { throw new ApiError('connection_failed', "无法连接本地服务，请检查启动命令。") }
    const {csrf: token, ...connection} = await responseData(response, bootstrapSchema)
    csrf = token
    return connection
  })().catch(error => {bootstrapPromise = null; throw error})
  return bootstrapPromise
}

export async function api<S extends z.ZodType>(path: string, schema: S, options: RequestInit = {}): Promise<z.output<S>> {
  return request(path, schema, options, true)
}

async function request<S extends z.ZodType>(path: string, schema: S, options: RequestInit, reconnect: boolean): Promise<z.output<S>> {
  await bootstrap()
  const method = (options.method ?? 'GET').toUpperCase()
  const headers = new Headers(options.headers)
  if (options.body && typeof options.body === 'string') headers.set('Content-Type', 'application/json')
  if (method !== 'GET') headers.set('X-CSRF-Token', csrf!)
  let response: Response
  try { response = await fetch(`/api${path}`, {...options, headers, credentials: 'same-origin', cache: 'no-store'}) }
  catch { throw new ApiError('outcome_unknown', "连接中断。请查看已保存的记录；操作不会自动重发。") }
  if (response.status === 401) {
    bootstrapPromise = null; csrf = null
    // A fresh bootstrap may replay one read, never a mutation.
    if (reconnect && method === 'GET') return request(path, schema, options, false)
  }
  return responseData(response, schema, method !== 'GET')
}

export const json = (body: object, method = 'POST'): RequestInit => ({method, body: JSON.stringify(body)})
