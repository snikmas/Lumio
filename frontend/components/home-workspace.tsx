'use client'

import {t} from '../lib/language'
import {intakeLabel} from '../lib/catalogue-display'
import {OriginalAcademicNames, useAcademicLabel, useWorkflowLabel} from '@/lib/academic-names'
import {useEffect, useState} from 'react'
import {ArrowRight, Compass, FileCheck2, Files, GraduationCap, UserRound} from 'lucide-react'
import {avatarSource, type AssistantAvatar} from '@/lib/assistant-avatars'
import {api} from '@/lib/workspace-api'
import type {Workspace} from '@/lib/use-workspace'
import {applicationStatusText, preparationStateText} from '@/lib/application-status-text'

type DestinationPage = '探索' | '收藏' | '我的资料' | '文档'
const heroAvatars: Record<string,string> = {
  '/avatars/girl-02.png': '/avatars/girl-02-hero.webp',
  '/avatars/boy-01.png': '/avatars/boy-01-hero.webp',
}

export function homeApplication(workspace: Workspace) {
  const detailed = workspace.detail?.application
  if (detailed?.application_id === workspace.applicationId) return detailed
  return workspace.applications.find(item => item.application_id === workspace.applicationId) ?? workspace.applications[0]
}

export default function HomeWorkspace({workspace:w,avatar,onNavigate,onContinue,onOpenApplication,onOpenResearch}:{
  workspace: Workspace
  avatar: AssistantAvatar
  onNavigate: (page:DestinationPage) => void
  onContinue: (applicationId?:string) => void
  onOpenApplication: (tab:'records'|'plan', applicationId?:string) => void
  onOpenResearch?: (jobId:string) => void
}) {
  const chineseName = useAcademicLabel()
  const workflowLabel = useWorkflowLabel()
  const [savedCount,setSavedCount] = useState<number|null>(null)
  const [savedError,setSavedError] = useState(false)
  const [attempt,setAttempt] = useState(0)
  const welcomeArt = avatarSource(avatar,'welcome')

  useEffect(() => {
    let alive = true
    setSavedError(false)
    void Promise.all([api<unknown[]>('/saved'), api<unknown[]>('/saved/universities')]).then(([opportunities, schools]) => {
      if (alive) setSavedCount(opportunities.length + schools.length)
    }).catch(() => {if (alive) setSavedError(true)})
    return () => {alive = false}
  }, [attempt])

  const detail = w.detail?.application.application_id === w.applicationId ? w.detail : null
  const application = homeApplication(w)
  const current = application?.draft.target
  const task = w.chat?.workflow_summary
  const applicationId = application?.application_id ?? task?.result_application_id ?? undefined
  const nextAction = detail?.status.next_action.description ?? application?.draft.next_action.description
  const researchJob = w.researchChatCurrent ? w.research.jobs.find(job=>job.workflow_id === task?.workflow_id && job.allowed_actions.includes('show')) : undefined
  const unfinishedResearch = task && !task.result_application_id
  const recordsCaption = (count:number, empty:string, noun:string) => w.recordsReadError ? t("记录暂未读到") : !w.recordsLoaded ? t("正在读取记录…") : count ? `${count} ${noun}` : empty
  const steps = [
    {title:t("找到方向"), detail:t("填写学位和入学季"), open:()=>onNavigate('我的资料'), icon:UserRound},
    {title:t("探索与收藏"), detail:savedError ? t("收藏暂未读到") : savedCount === null ? t("正在读取收藏…") : savedCount ? t("{0} 个已收藏条目", savedCount) : t("收藏想申请的项目"), open:()=>onNavigate('探索'), icon:Compass},
    {title:t("建立申请"), detail:recordsCaption(w.applications.length,t("核对项目与入学季"),t("份已保存申请")), open:()=>onOpenApplication('records'), icon:GraduationCap},
    {title:t("整理材料"), detail:recordsCaption(w.documents.length,t("上传成绩单等原件"),t("份本地原件")), open:()=>onNavigate('文档'), icon:Files},
    {title:t("核对下一步"), detail:t("查看还缺哪些材料"), open:()=>onOpenApplication('plan',applicationId), icon:FileCheck2},
  ]

  return <div className="home-dashboard">
    <div className="dashboard content-wrap">
      {(application || unfinishedResearch) && <section className="home-resume" aria-label={t("继续当前准备")}>
        {application && <div className="home-resume-item">
          <div><span>{t("继续你的申请")}</span><h2>{[chineseName(current?.institution), chineseName(current?.programme)].filter(Boolean).join(' · ')}</h2><p>{intakeLabel(current?.intake)}</p>
            {nextAction && <p>{chineseName(applicationStatusText(nextAction))}</p>}
            <OriginalAcademicNames values={[current?.institution, current?.programme]}/></div>
          <div className="action-row"><button className="primary-button" onClick={()=>onContinue(application.application_id)}>{t("继续准备这份申请")} <ArrowRight size={16}/></button>
            <button className="outline-button" onClick={()=>onOpenApplication('plan',application.application_id)}>{t("查看申请计划")}</button></div>
        </div>}
        {unfinishedResearch && <div className="home-resume-item">
          <div><span>{t("继续项目研究 ·")} {preparationStateText(task.phase)}</span><h2>{workflowLabel(task.label)}</h2><p>{t("查看已保存的进度，继续补充信息或核对研究结果。")}</p></div>
          <button className="outline-button" onClick={()=>researchJob && onOpenResearch ? onOpenResearch(researchJob.job_id) : onContinue()}>{t("继续这项研究")} <ArrowRight size={16}/></button>
        </div>}
      </section>}
      {w.recordsReadError && <div className="connection-notice" role="alert"><p>{t("暂时无法读取最新申请和文档，已显示的记录可能不是最新版本。")}</p><button className="outline-button" onClick={()=>void w.refresh()}>{t("重新读取申请和文档")}</button></div>}
      <section className="home-hero">
        <div className="home-hero-copy">
          <h1>{t("想去哪所大学？")}</h1>
          <p>{t("逛逛校园，看看各校有哪些专业，再去官网核对入学要求。")}</p>
          <button className="primary-button" onClick={()=>onNavigate('探索')}>{t("探索大学")} <ArrowRight size={18}/></button>
        </div>
        <div className="home-hero-artwork" aria-hidden="true">
          <img src="/illustrations/campus-autumn-background.webp" width={1440} height={480} alt="" className="home-campus-art"/>
          <img src={heroAvatars[welcomeArt] ?? welcomeArt} width={540} height={720} alt="" className="home-hero-avatar"/>
        </div>
      </section>

      <div className="home-journey">
        <section className="journey-section" aria-label={t("申请旅程地图")}>
          <div className="home-section-heading">
            <div><h2>{t("申请旅程")}</h2></div>
            <button className="text-action" onClick={()=>onNavigate('收藏')}>{t("我的收藏")}</button>
          </div>
          <div className="journey-landscape">
            <ol className="journey-stops" role="list">{steps.map(({title,detail,open,icon:Icon})=><li key={title}>
              <button onClick={open}>
                <span className="journey-stop-icon"><Icon size={18} aria-hidden="true"/></span>
                <strong>{title}</strong><span className="journey-caption">{detail}</span>
              </button>
            </li>)}</ol>
          </div>
          {savedError && <p role="alert">{t("暂时无法读取收藏数量。")}<button className="text-action" onClick={()=>setAttempt(value=>value+1)}>{t("重新读取收藏")}</button></p>}
        </section>
      </div>
    </div>
  </div>
}
