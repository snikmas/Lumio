'use client'

import {useState} from 'react'
import {Check, Clock3, Compass, FileCheck2, Flag, Send, Maximize2, Minimize2} from 'lucide-react'
import {OriginalAcademicNames, useAcademicLabel} from '@/lib/academic-names'
import {intakeLabel} from '@/lib/catalogue-display'
import type {HomeJourney, HomeJourneyApplication, HomeJourneyStage} from '@/lib/home-journey'
import {t} from '@/lib/language'
import styles from './home-progress.module.css'

type Stage = HomeJourneyStage

const milestones = [
  {stage: 'choose', label: '选择', icon: Compass},
  {stage: 'prepare', label: '准备', icon: FileCheck2},
  {stage: 'submit', label: '提交', icon: Send},
  {stage: 'waiting', label: '等待', icon: Clock3},
  {stage: 'result', label: '结果', icon: Flag},
] as const
const stageIndex = (stage: Stage) => milestones.findIndex(milestone => milestone.stage === stage)

type ApplicationAction = (applicationId: string, requirementId?: string) => void
type Props = {
  journey: HomeJourney
  selectedApplicationId: string | null
  savedCount: number | null
  savedError: boolean
  onRetrySaved: () => void
  onExplore: () => void
  onOpenSaved: () => void
  onOpenOngoing: () => void
  onOpenAction: ApplicationAction
  onOpenAcknowledgement: (applicationId: string) => void
  onSelectApplication: (applicationId: string) => void
}

function Count({label, value, unavailable, onClick, expanded, requiresPositiveValue}: {
  label: string
  value: number | null
  unavailable?: boolean
  onClick: () => void
  expanded?: boolean
  requiresPositiveValue?: boolean
}) {
  return <button type="button" className={styles.count} onClick={onClick}
    disabled={value === null || (requiresPositiveValue && value === 0)} aria-expanded={expanded}>
    <strong>{value === null ? t(unavailable ? '暂不可用' : '读取中') : value}</strong>
    <span>{t(label)}</span>
  </button>
}

function taskLabel(task: HomeJourneyApplication['tasks'][number], academicLabel: ReturnType<typeof useAcademicLabel>) {
  if (task.kind === 'follow_up') return t('与学校跟进')
  if (task.kind === 'submission_review') return t('提交前核对申请')
  return academicLabel(task.text)
}

function ProgrammeName({application, showNextTask}: {application: HomeJourneyApplication; showNextTask?: boolean}) {
  const academicLabel = useAcademicLabel()
  const {programme, institution, intake} = application.target
  const task = showNextTask ? application.tasks[0] : undefined
  return <span className={styles.programmeName}>
    <strong>{academicLabel(application.scholarship_name) || academicLabel(programme) || academicLabel(institution)}</strong>
    <small>{[application.application_kind === 'scholarship' ? t('奖学金申请') : null, application.scholarship_name ? academicLabel(programme) : null, programme ? academicLabel(institution) : null, intakeLabel(intake)].filter(Boolean).join(' · ')}</small>
    {task && <small>{t('需要你处理：{0}', taskLabel(task, academicLabel))}</small>}
  </span>
}

function milestoneComplete(application: HomeJourneyApplication, stage: Stage) {
  const {requirements, submission} = application
  const acknowledged = submission?.state === 'institution_acknowledged'
  switch (stage) {
    case 'choose': return true
    case 'prepare': return requirements.length > 0 && requirements.every(requirement => requirement.complete)
    case 'submit': return acknowledged || submission?.state === 'applicant_reported'
    case 'waiting': return acknowledged && Boolean(application.result)
    case 'result': return Boolean(application.result)
  }
}

function MilestoneDetail({compact, stage, application, onExplore, onOpenSaved, onOpenAction, onOpenAcknowledgement}: {
  compact: boolean
  stage: Stage
  application?: HomeJourneyApplication
  onExplore: () => void
  onOpenSaved: () => void
  onOpenAction: ApplicationAction
  onOpenAcknowledgement: (id: string) => void
}) {
  const academicLabel = useAcademicLabel()
  if (stage === 'choose') {
    if (!application) return <><p>{t('选择想申请的项目，即可开始准备。')}</p>
      <div className="action-row">
        <button type="button" className="primary-button" onClick={onExplore}>{t('探索大学')}</button>
        <button type="button" className="outline-button" onClick={onOpenSaved}>{t('打开收藏列表')}</button>
      </div></>
    const {institution, programme, intake} = application.target
    return <>
      <p>{[academicLabel(institution), academicLabel(programme), intakeLabel(intake)].filter(Boolean).join(' · ')}</p>
      <OriginalAcademicNames values={[institution, programme]}/>
    </>
  }
  if (!application) return <p>{t('开始准备项目后，这里会显示进度。')}</p>

  const {application_id: id, requirements, submission, follow_up_at: followUpAt, result} = application
  if (stage === 'prepare') {
    const missing = requirements.filter(requirement => !requirement.complete)
    return <>
      <p>{requirements.length ? t('已完成 {0} 项，共 {1} 项', requirements.length - missing.length, requirements.length) : t('尚无已确认的申请要求。')}</p>
      {requirements.length > 0 && <ul className={styles.taskList}>{(compact ? missing.slice(0, 1) : requirements).map(requirement =>
        <li key={requirement.requirement_id}>
          <span>{academicLabel(requirement.text)}</span>
          {requirement.complete ? <span className={styles.completedRequirement}><Check size={16} aria-hidden="true"/>{t('已完成')}</span> :
            <button type="button" className="text-action" aria-label={t('打开要求：{0}', academicLabel(requirement.text))}
            onClick={() => onOpenAction(id, requirement.requirement_id)}>{t('打开要求')}</button>}
        </li>
      )}</ul>}
    </>
  }
  if (stage === 'submit') {
    const labels = {
      not_submitted: '尚无提交记录。',
      simulated_success: '已完成模拟提交。',
      failed: '最近一次提交尝试失败。',
      outcome_unknown: '最近一次提交结果待确认。',
      human_handoff: '需由申请人继续提交。',
      applicant_reported: '申请人已报告提交。',
      institution_acknowledged: '学校已确认收到申请。',
    } as const
    return <>
      <p>{t(labels[submission?.state ?? 'not_submitted'])}</p>
    </>
  }
  if (stage === 'waiting') {
    return <>
      <p>{t(submission?.state === 'institution_acknowledged' ? '学校已确认收到申请。' : '尚无学校确认收到申请的记录。')}</p>
      {submission?.state === 'institution_acknowledged' && submission.receipt && <p>{submission.receipt}</p>}
      {submission?.state === 'applicant_reported' && <p>{t('申请人已报告提交。')}</p>}
      {followUpAt && <p>{t('跟进日期：{0}', followUpAt)}</p>}
      {submission?.state === 'institution_acknowledged' && <button type="button" className="outline-button" onClick={() => onOpenAcknowledgement(id)}>{t('查看学校确认')}</button>}
    </>
  }
  return result ? <p>{result.text}</p> : <p>{t('尚无申请结果记录。')}</p>
}

export default function HomeProgress({
  journey, selectedApplicationId, savedCount, savedError, onRetrySaved, onExplore,
  onOpenSaved, onOpenOngoing, onOpenAction, onOpenAcknowledgement, onSelectApplication,
}: Props) {
  const academicLabel = useAcademicLabel()
  const application = journey.applications.find(item => item.application_id === selectedApplicationId)
  const [inspection, setInspection] = useState<{applicationId: string | null; stage: Stage} | null>(null)
  const [showActions, setShowActions] = useState(false)
  const [expanded, setExpanded] = useState(true)
  const currentStage = application?.stage ?? 'choose'
  const viewedStage = inspection && inspection.applicationId === selectedApplicationId ? inspection.stage : currentStage
  const reachableTasks = journey.actionable.flatMap(item => item.tasks.map(task => ({item, task})))
  const ready = journey.status === 'ready'
  const unavailable = journey.status === 'error'

  function openActions() {
    if (reachableTasks.length === 1) {
      const {item, task} = reachableTasks[0]
      onOpenAction(item.application_id, task.requirement_id ?? undefined)
    } else {
      setShowActions(open => !open)
    }
  }

  return <section className="journey-section" aria-labelledby="home-journey-heading">
    <div className={styles.counts} role="group" aria-label={t('申请概览')}>
      <Count label="进行中的申请" value={ready ? journey.ongoing.length : null} unavailable={unavailable} onClick={onOpenOngoing}/>
      <Count label="需要你处理" requiresPositiveValue value={ready ? journey.actionable.length : null} unavailable={unavailable}
        onClick={openActions} expanded={reachableTasks.length > 1 ? showActions : undefined}/>
      <Count label="收藏" value={savedError ? null : savedCount} unavailable={savedError} onClick={onOpenSaved}/>
    </div>
    {unavailable && <p role="alert">{t('暂时无法读取申请旅程。')} <button type="button" className="text-action" onClick={journey.refresh}>{t('重新读取申请旅程')}</button></p>}
    {savedError && <p role="alert">{t('暂时无法读取收藏数量。')} <button type="button" className="text-action" onClick={onRetrySaved}>{t('重新读取收藏')}</button></p>}
    {ready && showActions && reachableTasks.length > 0 && <div className={styles.detail}>
      <h3>{t('需要你处理')}</h3>
      <ul className={styles.taskList}>{reachableTasks.map(({item, task}) => <li key={`${item.application_id}:${task.kind}:${task.requirement_id ?? ""}`}>
        <ProgrammeName application={item}/>
        <button type="button" className="text-action" onClick={() => onOpenAction(item.application_id, task.requirement_id ?? undefined)}>{taskLabel(task, academicLabel)}</button>
      </li>)}</ul>
    </div>}
    <div className={`home-section-heading ${styles.journeyHeading}`}>
      <h2 id="home-journey-heading" tabIndex={-1}>{t('申请旅程')}</h2>
      <button type="button" className={styles.viewToggle} aria-expanded={expanded} aria-controls="home-journey-map"
        onClick={() => setExpanded(value => !value)}>
        {expanded ? <Minimize2 size={16} aria-hidden="true"/> : <Maximize2 size={16} aria-hidden="true"/>}
        {t(expanded ? '紧凑视图' : '展开旅程')}
      </button>
    </div>
    {ready && <>
      {journey.applications.length > 0 && <ul className={styles.programmes} role="list" aria-label={t('我的申请项目')}>{journey.applications.map(item =>
        <li key={item.application_id}><button type="button" aria-pressed={item.application_id === selectedApplicationId} onClick={() => {
          if (item.application_id !== selectedApplicationId) setInspection(null)
          onSelectApplication(item.application_id)
        }}>
          <ProgrammeName application={item} showNextTask={!item.closed}/>
          <span className={styles.stageLabel}>{t(milestones[stageIndex(item.stage)].label)}</span>
        </button></li>
      )}</ul>}
      <div id="home-journey-map" className={`${styles.landscape} ${expanded ? styles.expanded : styles.compact}`}>
      <ol className={styles.milestones} role="list" aria-label={t('申请里程碑')}>{milestones.map(({stage, label, icon: Icon}, index) => {
        const completed = application && index < stageIndex(currentStage) && milestoneComplete(application, stage)
        return <li key={stage}>
          <button type="button" aria-current={application && stage === currentStage ? 'step' : undefined} aria-expanded={stage === viewedStage}
            aria-description={completed ? t('已完成') : undefined} aria-controls="home-milestone-detail" onClick={() => setInspection({applicationId: selectedApplicationId, stage})}>
            <span className={styles.milestoneIcon}>{completed ? <Check size={16} aria-hidden="true"/> : <Icon size={16} aria-hidden="true"/>}</span>
            <span>{t(label)}</span>
          </button>
        </li>
      })}</ol>
      </div>
      <div className={styles.detail} id="home-milestone-detail" aria-live="polite">
        <h3>{t(milestones[stageIndex(viewedStage)].label)}</h3>
        <MilestoneDetail compact={!expanded} stage={viewedStage} application={application} onExplore={onExplore} onOpenSaved={onOpenSaved} onOpenAction={onOpenAction} onOpenAcknowledgement={onOpenAcknowledgement}/>
        {application && <button type="button" className={`outline-button ${styles.openPlan}`}
          onClick={() => onOpenAction(application.application_id)}>{t('查看申请计划')}</button>}
      </div>
    </>}
  </section>
}
