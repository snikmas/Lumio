'use client'

import {t} from '../lib/language'
import {useWorkflowLabel} from '@/lib/academic-names'
import {useEffect, useState} from 'react'
import {ArrowRight} from 'lucide-react'
import {type AssistantAvatar} from '@/lib/assistant-avatars'
import {api} from '@/lib/workspace-api'
import {savedOpportunity, type SavedItem} from '@/lib/catalogue'
import {isHomeWelcomeRetired, retireHomeWelcome} from '@/lib/home-welcome'
import type {useHomeJourney} from '@/lib/home-journey'
import HomeProgress from './home-progress'
import styles from './home-progress.module.css'
import type {Workspace} from '@/lib/use-workspace'
import {preparationStateText} from '@/lib/application-status-text'

type DestinationPage = '探索' | '收藏' | '我的资料' | '文档'


export default function HomeWorkspace({workspace:w,onNavigate,onContinue,onOpenResearch,journey,selectedApplicationId,onSelectApplication,onOpenOngoing,onOpenAction,onOpenAcknowledgement}:{
  workspace: Workspace
  journey: ReturnType<typeof useHomeJourney>
  selectedApplicationId: string | null
  onSelectApplication: (applicationId: string) => void
  onOpenOngoing: () => void
  onOpenAction: (applicationId: string, requirementId?: string) => void
  onOpenAcknowledgement: (applicationId: string) => void
  avatar: AssistantAvatar
  onNavigate: (page:DestinationPage) => void
  onContinue: (applicationId?:string) => void
  onOpenResearch?: (jobId:string) => void
}) {
  const workflowLabel = useWorkflowLabel()
  const [welcomeRetired,setWelcomeRetired] = useState(false)
  const [savedCount,setSavedCount] = useState<number|null>(null)
  const [savedError,setSavedError] = useState(false)
  const [attempt,setAttempt] = useState(0)

  useEffect(() => {
    let alive = true
    setWelcomeRetired(isHomeWelcomeRetired())
    setSavedError(false)
    void Promise.all([api<SavedItem[]>('/saved'), api<unknown[]>('/saved/universities')]).then(([items, schools]) => {
      if (!alive) return
      if (items.some(item => savedOpportunity(item)?.kind === 'programme')) {
        retireHomeWelcome()
        setWelcomeRetired(true)
      }
      setSavedCount(items.length + schools.length)
    }).catch(() => {if (alive) setSavedError(true)})
    return () => {alive = false}
  }, [attempt])

  const task = w.chat?.workflow_summary
  const researchJob = w.researchChatCurrent ? w.research.jobs.find(job=>job.workflow_id === task?.workflow_id && job.allowed_actions.includes('show')) : undefined
  const unfinishedResearch = task && !task.result_application_id
  return <div className="home-dashboard">
    <div className="dashboard content-wrap">
      {w.recordsReadError && <div className="connection-notice" role="alert"><p>{t("暂时无法读取最新申请和文档，已显示的记录可能不是最新版本。")}</p><button className="outline-button" onClick={()=>void w.refresh()}>{t("重新读取申请和文档")}</button></div>}
      {!welcomeRetired && !savedError && savedCount !== null && w.recordsLoaded && !w.recordsReadError && w.applications.length === 0 &&
        journey.status === "ready" && journey.applications.length === 0 && <section className={`home-hero ${styles.welcome}`}>
        <div className="home-hero-copy">
          <h1>{t("想去哪所大学？")}</h1>
          <div className={styles.welcomeActions}>
            <button type="button" className="primary-button" onClick={()=>onNavigate('探索')}>{t("探索大学")} <ArrowRight size={18}/></button>
            <button type="button" className="text-action" onClick={()=>{
              retireHomeWelcome()
              document.getElementById('home-journey-heading')?.focus()
              setWelcomeRetired(true)
            }}>{t("关闭欢迎卡片")}</button>
          </div>
        </div>

      </section>}

      <div className="home-journey">
        <HomeProgress journey={journey} selectedApplicationId={selectedApplicationId} savedCount={savedCount} savedError={savedError}
          onRetrySaved={()=>setAttempt(value=>value+1)} onExplore={()=>onNavigate('探索')} onOpenSaved={()=>onNavigate('收藏')}
          onOpenOngoing={onOpenOngoing} onOpenAction={onOpenAction} onOpenAcknowledgement={onOpenAcknowledgement} onSelectApplication={onSelectApplication}/>

        {unfinishedResearch && <section className="home-resume" aria-label={t("继续当前准备")}>
          <div className="home-resume-item">
            <div><span>{t("继续项目研究 ·")} {preparationStateText(task.phase)}</span><h2>{workflowLabel(task.label)}</h2></div>
            <button className="outline-button" onClick={()=>researchJob && onOpenResearch ? onOpenResearch(researchJob.job_id) : onContinue()}>{t("继续这项研究")} <ArrowRight size={16}/></button>
          </div>
        </section>}
      </div>
    </div>
  </div>
}
