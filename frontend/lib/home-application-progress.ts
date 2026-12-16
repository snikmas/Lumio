import type {HomeJourneyApplication} from './home-journey'
import {homeDates, type HomePlan} from './home-progress'

export function homeApplicationCounts(applications: HomeJourneyApplication[]) {
  const ongoing = applications.filter(app => !app.closed)
  return {
    admissions: ongoing.filter(app => app.application_kind !== 'scholarship').length,
    funding: ongoing.filter(app => app.application_kind === 'scholarship').length,
    preparing: ongoing.filter(app => app.stage === 'choose' || app.stage === 'prepare' || app.stage === 'submit').length,
    waiting: ongoing.filter(app => app.stage === 'waiting').length,
  }
}

export function homeApplicationState(app: HomeJourneyApplication, en: boolean) {
  if (app.closed) return app.result ? (en ? 'Result recorded' : '已记录结果') : (en ? 'Closed' : '已关闭')
  if (app.submission?.state === 'outcome_unknown') return en ? 'Submission needs checking' : '需核对提交状态'
  if (app.stage === 'waiting' && app.tasks.some(task => task.kind === 'requirement' || task.kind === 'document_request')) return en ? 'Document requested' : '需要补充材料'
  const states = {choose: ['Choosing', '选择中'], prepare: ['Preparing', '准备中'], submit: ['Review before submission', '提交前审阅'], waiting: ['Waiting', '等待中'], result: ['Result recorded', '已记录结果']}
  return states[app.stage][en ? 0 : 1]
}

/** Prioritize known tasks across records without changing the selected application. */
export function homeRecommendation(applications: HomeJourneyApplication[], plans: HomePlan[], day: string) {
  const dates = homeDates(applications, plans).filter(event => event.confirmed)
  function rank(app: HomeJourneyApplication) {
    if (app.submission?.state === 'outcome_unknown') return -1
    if (plans.some(plan => plan.application_id === app.application_id && plan.version !== app.version)) return 0
    const event = dates.find(item => item.applicationId === app.application_id)
    if (event && !event.passed && event.date <= day) return 1
    if (app.tasks.some(task => task.kind === 'requirement' || task.kind === 'document_request')) return 2
    if (app.tasks.length || (app.follow_up_at && app.follow_up_at <= day)) return 3
    if (app.stage === 'prepare' || app.stage === 'submit' || app.stage === 'choose') return 4
    return 5
  }
  function due(app: HomeJourneyApplication) {
    return dates.find(event => event.applicationId === app.application_id && !event.passed && (event.kind === 'application' || event.date <= day))?.date ?? '9999-12-31'
  }
  return applications.filter(app => !app.closed).sort((a, b) => {
    const priority = rank(a) - rank(b)
    if (rank(a) <= 0 || rank(b) <= 0) return priority
    return due(a).localeCompare(due(b)) || priority
  })[0] ?? null
}
