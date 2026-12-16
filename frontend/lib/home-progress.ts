import type {HomeJourneyApplication} from './home-journey'
import type {ResponseOf, PlanItemSchema} from './response-schemas'

export type HomePlan = ResponseOf<typeof PlanItemSchema>
type Submission = NonNullable<HomeJourneyApplication['submission']>
type SubmissionView = {label: string; detail: string; action: string; complete: boolean; reported: boolean; receipt: boolean}
const submissionStates: Record<Submission['state'], SubmissionView> = {
  not_submitted: {label:'Not submitted',detail:'No submission has been recorded.',action:'Review the application before submitting',complete:false,reported:false,receipt:false},
  simulated_success: {label:'Simulation only',detail:'A simulated result is not an institutional submission.',action:'Check the official application record',complete:false,reported:false,receipt:false},
  failed: {label:'Submission failed',detail:'The attempt failed; no successful submission is established.',action:'Review the failed attempt',complete:false,reported:false,receipt:false},
  outcome_unknown: {label:'Submission outcome unknown',detail:'Check the official application record before retrying to avoid a duplicate.',action:'Check the official record before retrying',complete:false,reported:false,receipt:false},
  human_handoff: {label:'Applicant action required',detail:'The application needs a human handoff; submission is not established.',action:'Continue the official handoff',complete:false,reported:false,receipt:false},
  applicant_reported: {label:'Applicant reports submission',detail:'The applicant reported submission; the institution has not independently confirmed it here.',action:'Review the reported submission',complete:false,reported:true,receipt:false},
  institution_acknowledged: {label:'Institution receipt entered by applicant',detail:'An institution receipt was entered manually by the applicant; Lumio has not independently verified it.',action:'Review the recorded receipt',complete:true,reported:false,receipt:true},
}

export function homeSubmission(submission: HomeJourneyApplication['submission']): SubmissionView {
  const view = submissionStates[submission?.state ?? 'not_submitted']
  if (submission?.provenance === 'fixture') return {
    ...view,label:`Fixture · ${view.label}`,detail:`Fixture evidence only. ${view.detail} No real submission is established by this record.`,
    complete:false,reported:false,receipt:false,
  }
  return view
}

// Only shorten known plan prompts. Applicant tasks and official requirements keep their wording.
const planTitles = new Map([
  ['Refresh the source requirements before continuing preparation.', 'Check the official requirements'],
  ['Resolve the consequential target choice before route-specific preparation.', 'Confirm your application details'],
  ['Resume this paused application before starting preparation work.', 'Resume your application'],
  ['Review the listed source gaps and missing evidence with the applicant.', 'Review missing sources and evidence'],
  ['Review the current application package and applicant-owned actions.', 'Review your application and next steps'],
  ['Follow up with the institution on the recorded date.', 'Follow up on the scheduled date'],
  ['Check the institution application portal for an update.', 'Check your application portal'],
])

export function homeNextAction(app: HomeJourneyApplication, plan: HomePlan | undefined, day: string) {
  const submission = homeSubmission(app.submission)
  if (app.submission?.state === 'outcome_unknown') return {text:submission.action,reason:submission.detail,requirementId:undefined}
  const task = app.tasks[0]
  if (task) return {text:task.text,reason:task.kind === 'follow_up' ? `Follow-up due ${app.follow_up_at ?? 'now'}.` : task.kind==='document_request'?'This document request was recorded by the applicant. Open progress to resolve or clear it.':task.kind==='requirement'?'This task is recorded in the application requirements checklist.':submission.detail,
    requirementId:task.requirement_id ?? undefined}
  if (!app.closed && app.follow_up_at && app.follow_up_at <= day) return {text:'Follow up with the institution',reason:`Follow-up due ${app.follow_up_at}.`,requirementId:undefined}
  if (app.closed) return {text:'Review the recorded result',reason:app.result?.text ?? 'This application is closed.',requirementId:undefined}
  if (plan && plan.version !== app.version) return {text:'Review the changed application plan',reason:'The plan and progress were read at different versions. Refresh before relying on the next action.',requirementId:undefined}
  if (plan) {
    const {description,blocker,reason}=plan.next_action
    const detail=blocker??reason
    return {
      text:planTitles.get(description)??description,
      reason:detail==='Initial requirements have not been established.'?'No requirements confirmed yet.':detail,
      requirementId:undefined,
    }
  }
  if (!app.submission && app.stage==='prepare') return {text:'Review application requirements',reason:'Open the application plan to check unresolved requirements and source evidence.',requirementId:undefined}
  return {text:submission.action,reason:submission.detail,requirementId:undefined}
}

export type HomeDate = {applicationId:string;name:string;date:string;kind:'application'|'follow_up';confirmed:boolean;timezone:string|null;recordedAt:string|null;passed:boolean}
function calendarDay(value: string): string | null {
  const day=value.slice(0,10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  const parsed=new Date(`${day}T00:00:00Z`)
  return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===day?day:null
}

export function homeDates(applications: HomeJourneyApplication[], plans: HomePlan[]): HomeDate[] {
  return applications.filter(app=>!app.closed).flatMap(app=>{
    const plan = plans.find(item=>item.application_id===app.application_id)
    const name = [app.target.institution,app.target.programme,app.target.intake].filter(Boolean).join(' · ')
    const dates: HomeDate[] = []
    const deadline=plan?.deadline?calendarDay(plan.deadline):null
    const followUp=app.follow_up_at?calendarDay(app.follow_up_at):null
    if (plan && deadline && app.stage!=='waiting') dates.push({applicationId:app.application_id,name,date:deadline,kind:'application',
      confirmed:plan.version===app.version&&!plan.deadline_needs_review&&!plan.deadline_source_needs_review,timezone:plan.deadline_timezone ?? null,recordedAt:plan.deadline,passed:plan.deadline_passed??false})
    if (followUp) dates.push({applicationId:app.application_id,name,date:followUp,kind:'follow_up',confirmed:true,timezone:null,recordedAt:null,passed:false})
    return dates
  }).sort((a,b)=>Number(b.confirmed)-Number(a.confirmed)||a.date.localeCompare(b.date)||a.name.localeCompare(b.name))
}
