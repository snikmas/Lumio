import {localDay} from './calendar-day'
import type {HomeJourneyApplication} from './home-journey'
import type {ResponseOf, PlanItemSchema} from './response-schemas'
import {z} from 'zod/v4'
import {applicationStatusText} from './application-status-text'
import {currentLanguage} from './language'

export type HomePlan = ResponseOf<typeof PlanItemSchema>
type Submission = NonNullable<HomeJourneyApplication['submission']>
type SubmissionView = {label: string; detail: string; action: string; complete: boolean; reported: boolean; receipt: boolean}
type LocalizedText = [english:string, chinese:string]
const submissionStates: Record<Submission['state'], {label:LocalizedText; detail:LocalizedText; action:LocalizedText}> = {
  not_submitted: {
    label:['Not submitted','尚未提交'],
    detail:['No submission has been recorded.','暂无提交记录。'],
    action:['Review the application before submitting','提交前检查申请'],
  },
  simulated_success: {
    label:['Simulation only','仅为模拟'],
    detail:['A simulated result is not an institutional submission.','模拟结果不代表已向学校提交。'],
    action:['Check the official application record','核对官方申请记录'],
  },
  failed: {
    label:['Submission failed','提交失败'],
    detail:['The attempt failed. No successful submission is established.','本次提交失败，尚未确认成功提交。'],
    action:['Review the failed attempt','查看失败的提交记录'],
  },
  outcome_unknown: {
    label:['Submission outcome unknown','提交结果待核实'],
    detail:['Check the official application record before retrying to avoid a duplicate.','重试前请核对官方申请记录，避免重复提交。'],
    action:['Check the official record before retrying','重试前核对官方记录'],
  },
  human_handoff: {
    label:['Applicant action required','需要你操作'],
    detail:['Complete the handoff yourself. Submission is unconfirmed.','请自行完成后续操作，尚未确认提交。'],
    action:['Continue the official handoff','前往官方入口继续办理'],
  },
  applicant_reported: {
    label:['Applicant reports submission','你已记录提交'],
    detail:['You reported a submission. The institution has not independently confirmed it here.','你记录了提交情况，尚未收到学校的独立确认。'],
    action:['Review the reported submission','查看你的提交记录'],
  },
  institution_acknowledged: {
    label:['Institution receipt entered by applicant','你已录入学校回执'],
    detail:['You entered an institution receipt manually. Lumio has not independently verified it.','你手动录入了学校回执，Lumio 尚未独立核实。'],
    action:['Review the recorded receipt','查看已录入的回执'],
  },
}

export function homeSubmission(submission: HomeJourneyApplication['submission']): SubmissionView {
  const state = submission?.state ?? 'not_submitted'
  const copy = submissionStates[state]
  const language = currentLanguage() === 'en' ? 0 : 1
  const label = copy.label[language]
  const detail = copy.detail[language]
  const action = copy.action[language]
  if (submission?.provenance === 'fixture') return {
    label: language === 0 ? `Fixture · ${label}` : `演示 · ${label}`,
    detail: language === 0 ? `Fixture evidence only. ${detail} No real submission is established by this record.` : `仅为演示记录。${detail}本记录不代表真实提交。`,
    action, complete:false, reported:false, receipt:false,
  }
  const receipt = state === 'institution_acknowledged'
  return {label, detail, action, complete:receipt, reported:state === 'applicant_reported', receipt}
}

// Only shorten known plan prompts. Applicant tasks and official requirements keep their wording.
const planTitles = new Map<string,LocalizedText>([
  ['Refresh the source requirements before continuing preparation.', ['Check the official requirements','核对官方申请要求']],
  ['Resolve the consequential target choice before route-specific preparation.', ['Confirm your application details','确认申请信息']],
  ['Resume this paused application before starting preparation work.', ['Resume your application','恢复申请']],
  ['Review the listed source gaps and missing evidence with the applicant.', ['Review missing sources and evidence','核对缺少的来源和材料']],
  ['Review the current application package and applicant-owned actions.', ['Review your application and next steps','检查申请和后续步骤']],
  ['Follow up with the institution on the recorded date.', ['Follow up on the scheduled date','按计划联系学校']],
  ['Check the institution application portal for an update.', ['Check your application portal','查看学校申请系统的最新进展']],
])

export function homeNextAction(app: HomeJourneyApplication, plan: HomePlan | undefined, day: string) {
  const en = currentLanguage() === 'en'
  const submission = homeSubmission(app.submission)
  function action(text:string, reason:string, requirementId?:string) {
    return {text, reason, requirementId}
  }
  if (app.submission?.state === 'outcome_unknown') return action(submission.action, submission.detail)
  if (plan && plan.version !== app.version) return action(
    en ? 'Review the changed application plan' : '查看更新后的申请计划',
    en ? 'The plan and progress were read at different versions. Open the application to check its latest requirements.'
      : '申请计划和进展的版本不一致，请打开申请核对最新要求。',
  )
  const task = app.tasks[0]
  if (task?.kind === 'requirement') return action(task.text,
    en ? 'This task is recorded in the application requirements checklist.' : '此项任务已列入申请要求清单。', task.requirement_id)
  if (task?.kind === 'document_request') return action(task.text,
    en ? 'This document request was recorded by the applicant. Open progress to resolve or clear it.' : '这是你记录的补充材料请求。请打开申请进展处理或清除该请求。')
  if (task?.kind === 'submission_review') return action(
    !en && task.text === 'Review the application before submitting' ? '提交前检查申请' : task.text, submission.detail)
  if (task?.kind === 'follow_up' || (!app.closed && app.follow_up_at && app.follow_up_at <= day)) return action(
    en ? 'Follow up with the institution' : '联系学校跟进申请',
    en ? `Follow-up due ${app.follow_up_at ?? 'now'}.` : `跟进日期：${app.follow_up_at ?? '现在'}。`,
  )
  if (app.closed) return action(en ? 'Review the recorded result' : '查看已记录的结果',
    app.result?.text ?? (en ? 'This application is closed.' : '此申请已结束。'))
  if (plan) {
    const {description,blocker,reason} = plan.next_action
    const detail = blocker ?? reason
    const title = planTitles.get(description)
    const explanation = en && detail === 'Initial requirements have not been established.' ? 'No requirements confirmed yet.'
      : !en && detail === 'Derived from the durable preparation state.' ? '根据已保存的申请进展生成。'
      : applicationStatusText(detail)
    return action(title ? title[en ? 0 : 1] : applicationStatusText(description), explanation)
  }
  if (!app.submission && app.stage === 'prepare') return action(
    en ? 'Review application requirements' : '核对申请要求',
    en ? 'Open the application plan to check unresolved requirements and source evidence.' : '打开申请计划，检查待处理的要求和来源。',
  )
  return action(submission.action, submission.detail)
}

export type HomeDate = {
  applicationId: string
  name: string
  date: string
  localDate: string
  sortTime: number
  kind: 'application' | 'follow_up'
  confirmed: boolean
  timezone: string | null
  recordedAt: string | null
  overdue: boolean
}

const deadlineTimestamp = z.iso.datetime({offset:true})
const calendarDay = z.iso.date()

function cutoffTime(value: string) {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && deadlineTimestamp.safeParse(value).success ? new Date(parsed) : null
}

export function confirmedDeadline(app: HomeJourneyApplication | null, plan: HomePlan | undefined) {
  return !!(app && plan?.deadline && plan.version === app.version && !plan.deadline_needs_review
    && !plan.deadline_source_needs_review && cutoffTime(plan.deadline))
}

export function homeDates(applications: HomeJourneyApplication[], plans: HomePlan[], now: Date): HomeDate[] {
  const today = localDay(now)
  return applications.filter(app => !app.closed).flatMap(app => {
    const plan = plans.find(item => item.application_id === app.application_id)
    const name = [app.target.institution, app.target.programme, app.target.intake].filter(Boolean).join(' · ')
    const dates: HomeDate[] = []
    if (plan?.deadline && app.stage !== 'waiting' && calendarDay.safeParse(plan.deadline.slice(0,10)).success) {
      // Keep the source's calendar label, but compare cutoffs as instants across time zones.
      const date = plan.deadline.slice(0,10)
      const cutoff = cutoffTime(plan.deadline)
      dates.push({
        applicationId: app.application_id, name, date, kind: 'application',
        localDate: cutoff ? localDay(cutoff) : date,
        sortTime: cutoff?.getTime() ?? Number.MAX_SAFE_INTEGER,
        confirmed: confirmedDeadline(app, plan),
        timezone: plan.deadline_timezone ?? null, recordedAt: plan.deadline,
        overdue: !!plan.deadline_passed || (cutoff !== null && cutoff <= now),
      })
    }
    const followUp = app.follow_up_at
    if (followUp && calendarDay.safeParse(followUp).success) dates.push({
      applicationId: app.application_id, name, date: followUp, kind: 'follow_up',
      localDate: followUp, sortTime: Date.parse(`${followUp}T00:00:00`),
      confirmed: true, timezone: null, recordedAt: null, overdue: followUp < today,
    })
    return dates
  }).sort((a,b) => Number(b.confirmed)-Number(a.confirmed) || a.sortTime-b.sortTime || a.name.localeCompare(b.name))
}
