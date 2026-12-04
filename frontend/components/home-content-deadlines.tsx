'use client'

import {ArrowRight} from 'lucide-react'
import {useApplicationLabel} from '@/lib/academic-names'
import {currentLanguage} from '@/lib/language'
import type {HomeJourney} from '@/lib/home-journey'
import {homeDeadlineParts,homeUpcomingDeadlines,type HomeDeadline} from '@/lib/home-content'
import {api} from '@/lib/workspace-api'
import {SOURCE_STATUS_REFRESH_MS,useCatalogueRead} from '@/lib/use-catalogue'
import type {Workspace} from '@/lib/use-workspace'
import styles from './pen-home.module.css'

const readDeadlines=()=>api<HomeDeadline[]>('/plan')

export default function HomeContentDeadlines({workspace,journey,today,onOpenApplication}:{workspace:Workspace;journey:HomeJourney;today:Date|null;onOpenApplication:(id?:string)=>boolean}) {
  const en=currentLanguage()==='en'
  const applicationLabel=useApplicationLabel()
  const revisions=workspace.applications.map(application=>`${application.application_id}:${application.version}`).join('|')
  const read=useCatalogueRead(readDeadlines,{refreshInterval:SOURCE_STATUS_REFRESH_MS,revisionKey:revisions})
  const applications=journey.applications.filter(application=>workspace.applications.some(record=>record.application_id===application.application_id&&record.version===application.version))
  const dates=today?homeUpcomingDeadlines(read.data??[],applications,today):[]
  const ready=journey.status==='ready'&&workspace.recordsLoaded&&!workspace.recordsReadError
  return <section className={styles.waits} aria-labelledby="home-deadlines-heading">
    <div className={styles.sectionTitle}><h2 id="home-deadlines-heading">{en?'Next recorded deadlines':'接下来已记录的截止时间'}</h2></div>
    <p>{en?'Dates belong to each application and its recorded source; check scope and source before relying on them.':'日期属于各份申请及其记录来源；请先核对适用范围与来源。'}</p>
    {read.error&&<div role="alert"><p>{en?'Could not refresh recorded dates. Any dates below are from the last read.':'无法更新已记录日期；下方如有日期，来自上次读取。'}</p><button className="outline-button" onClick={()=>void read.load()}>{en?'Retry dates':'重新读取日期'}</button></div>}
    {workspace.recordsReadError&&<div role="alert"><p>{en?'Application records are unavailable; dates cannot be matched.':'申请记录暂不可用，无法匹配日期。'}</p><button className="outline-button" onClick={()=>void workspace.refresh()}>{en?'Retry application records':'重新读取申请记录'}</button></div>}
    {!workspace.recordsReadError&&(journey.status==='loading'||!workspace.recordsLoaded||!today||read.loading&&read.data===null)&&<p role="status">{en?'Loading recorded dates…':'正在读取已记录日期…'}</p>}
    {journey.status==='error'&&<p>{en?'Dates will appear when application progress is available.':'申请进度恢复后将显示相关日期。'}</p>}
    {read.loading&&read.data!==null&&<p role="status">{en?'Refreshing recorded dates…':'正在更新已记录日期…'}</p>}
    {ready&&today&&dates.map(record=>{
      const application=applications.find(item=>item.application_id===record.application_id)!
      const parts=homeDeadlineParts(record.deadline,record.deadline_timezone)
      const review=record.deadline_needs_review||record.deadline_source_needs_review||!record.deadline_source
      return <button className={styles.deadline} key={record.application_id} onClick={()=>onOpenApplication(record.application_id)}>
        <time dateTime={record.deadline}><b>{parts.date}</b><span>{parts.time??(en?'Time not recorded':'未记录时间')} · {parts.timezone??(en?'Time zone not recorded':'未记录时区')}</span></time>
        <span><b>{applicationLabel(application.target,application.application_kind,application.scholarship_name)}</b><small>{en?'Application deadline':'申请截止时间'} · {review?(en?'Recorded source needs review':'记录来源待复核'):(en?'Applicant-confirmed source':'申请人已确认来源')}</small>{record.deadline_source&&<small>{record.deadline_source}</small>}</span><ArrowRight size={15} aria-hidden="true"/>
      </button>
    })}
    {ready&&today&&!read.loading&&!read.error&&!dates.length&&<p>{en?'No future recorded deadlines for open applications. Past dates and closed applications are not shown here.':'进行中的申请暂无未来的已记录截止时间。此处不列出已过日期与已关闭申请。'}</p>}
  </section>
}
