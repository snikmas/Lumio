'use client'

import {ArrowRight} from 'lucide-react'
import {useEffect,useState} from 'react'
import {useAcademicLabel,useApplicationLabel} from '@/lib/academic-names'
import {currentLanguage} from '@/lib/language'
import type {HomeJourney} from '@/lib/home-journey'
import type {WorkspacePage} from '@/lib/use-workspace-navigation'
import {startUniversityBrowse,type SavedKind} from '@/lib/catalogue-view-state'
import {nextCatalogueDeadline,savedOpportunity} from '@/lib/catalogue'
import {useSavedReads} from '@/lib/use-catalogue'
import type {Workspace} from '@/lib/use-workspace'
import {homeReturnState} from '@/lib/home-return-state'
import WorkspaceRoute from './workspace-route'
import styles from './pen-home.module.css'

const stageOrder=['choose','prepare','submit','waiting','result'] as const

export default function PenHome({workspace,journey,selectedApplicationId,onNavigate,onOpenApplication,onSelectApplication,onOpenAction,onOpenDocuments,onOpenSaved}:{workspace:Workspace;journey:HomeJourney;selectedApplicationId:string|null;onNavigate:(page:WorkspacePage)=>boolean;onOpenApplication:(id?:string)=>boolean;onSelectApplication:(id:string)=>void;onOpenAction:(id?:string,requirementId?:string)=>boolean;onOpenDocuments:(id:string)=>void;onOpenSaved:(kind:SavedKind)=>boolean}) {
  const label=useAcademicLabel()
  const applicationLabel=useApplicationLabel()
  const {saved,universities}=useSavedReads(workspace)
  const en=currentLanguage()==='en'
  const [today,setToday]=useState<Date|null>(null)
  useEffect(()=>{
    setToday(new Date())
    const timer=window.setInterval(()=>setToday(new Date()),60000)
    return()=>window.clearInterval(timer)
  },[])
  const selected=journey.applications.find(a=>a.application_id===selectedApplicationId)
  const task=selected?.tasks[0]
  const requirements=selected?.requirements??[]
  const done=requirements.filter(r=>r.complete).length
  const pending=requirements.length-done
  const stageNumber=selected?stageOrder.indexOf(selected.stage)+1:0
  const stageName=selected?({choose:'Explore',prepare:'Prepare',submit:'Review',waiting:'Waiting',result:'Result'} as const)[selected.stage]:null
  const stageNameZh=selected?({choose:'探索',prepare:'准备',submit:'审阅',waiting:'等待',result:'结果'} as const)[selected.stage]:null
  const returnState=homeReturnState(journey.status,Boolean(selected),saved,universities)
  const ready=returnState.kind==='application'||returnState.kind==='saved'||returnState.kind==='fresh'

  // Deadlines are plain calendar dates, so the whole comparison uses the browser's local
  // calendar, the same one the greeting prints. Comparing UTC days mislabels or hides a
  // deadline near the local midnight boundary.
  const localDay=(date:Date)=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`
  const day=localDay(today??new Date())
  // Only dates that still carry retained evidence reach this list; the helper drops the rest.
  const datedRows=(saved.data??[]).flatMap(item=>{
    const opportunity=savedOpportunity(item)
    const deadline=nextCatalogueDeadline(opportunity,day)
    if(!deadline?.date) return []
    return [{id:item.opportunity_id,date:deadline.date,name:opportunity.name,where:[opportunity.target.institution,opportunity.target.country].filter(Boolean).join(' · ')}]
  }).sort((a,b)=>a.date.localeCompare(b.date))
  const deadlines=datedRows.filter(row=>row.date>=day).slice(0,3)
  const savedCount=saved.data?.length??null
  const universityCount=universities.data?.length??null
  // Saved universities are bookmarks too; the header must not call a university save "nothing".
  const savedTotal=savedCount===null||universityCount===null?null:savedCount+universityCount
  // One failed read must not hide the count the other read already returned.
  const savedLabel=savedTotal!==null?(en?`${savedTotal} saved`:`已收藏 ${savedTotal}`)
    :savedCount!==null?(en?`${savedCount} saved ${savedCount===1?'option':'options'}`:`已收藏 ${savedCount} 个选项`)
    :universityCount!==null?(en?`${universityCount} saved ${universityCount===1?'university':'universities'}`:`已收藏 ${universityCount} 所大学`):null
  const savedReadFailed=(saved.error&&!saved.loading)||(universities.error&&!universities.loading)
  // A read still in flight outranks a sibling read's failure: the answer may still arrive.
  const savedStillLoading=(saved.loading&&saved.data===null)||(universities.loading&&universities.data===null)
  // A read still in flight outranks a sibling read's failure: the answer may still arrive.
  const retainedSaved=saved.data!==null&&(saved.error||saved.loading)
  const daysUntil=(date:string)=>Math.round((Date.parse(`${date}T00:00:00Z`)-Date.parse(`${day}T00:00:00Z`))/86400000)
  const shortDate=(date:string)=>new Intl.DateTimeFormat(en?'en':'zh-CN',{day:'numeric',month:'short',timeZone:'UTC'}).format(new Date(`${date}T00:00:00Z`))
  const relative=(date:string)=>{const days=daysUntil(date)
    if(days===0) return en?'today':'今天'
    if(days===1) return en?'tomorrow':'明天'
    if(days>1) return en?`in ${days} days`:`${days} 天后`
    return en?'passed':'已过期'}

  const contextLine=journey.status==='error'?(en?'Application progress could not be read.':'暂时无法读取申请进度。')
    :journey.status==='loading'?(en?'Application progress is still loading.':'申请进度仍在读取。')
    :journey.applications.length?(en
      ?[`${journey.ongoing.length} in progress`,savedLabel,deadlines[0]?`next deadline ${shortDate(deadlines[0].date)}`:null].filter(Boolean).join(' · ')
      :[`${journey.ongoing.length} 份申请进行中`,savedLabel,deadlines[0]?`最近的截止 ${shortDate(deadlines[0].date)}`:null].filter(Boolean).join(' · '))
    :savedTotal===0?(en?'Nothing saved or in preparation yet.':'暂无收藏，也没有进行中的申请。')
    :savedLabel?(en?`Nothing in preparation yet · ${savedLabel}. Bookmarks are not applications.`:`暂无进行中的申请 · ${savedLabel}。收藏不等于申请。`)
    :savedReadFailed&&!savedStillLoading?(en?'No applications yet. Saved options could not be read.':'暂无申请，收藏暂时无法读取。')
    :(en?'No applications yet. Saved options are still loading.':'暂无申请，收藏仍在读取。')

  function explore(){if(onNavigate('探索'))startUniversityBrowse()}

  const focusTag=!ready?(en?'your retained workspace':'你的工作台记录')
    :selected?(en?`next best step · ${stageName}`:`下一步 · ${stageNameZh}`)
    :(en?'start here':'从这里开始')
  const openItems=en?`${pending} recorded ${pending===1?'requirement is':'requirements are'} still open.`:`已记录的 ${pending} 项要求仍未完成。`
  const noRequirements=en?'This application has no recorded requirements yet.':'这份申请尚未记录具体要求。'
  const focusTitle=journey.status==='error'?(en?'Your next step is unknown until progress can be read.':'读取到进度之前，下一步仍未知。')
    :!ready?(en?'Your next step is still being checked.':'正在核对你的下一步。')
    :task?label(task.text)
    :selected?(requirements.length===0?noRequirements:pending>0?openItems:(en?'Every recorded requirement for this application is complete.':'这份申请已记录的要求都已完成。'))
    :returnState.kind==='saved'?(en?'Pick up where your shortlist left off.':'从候选清单继续。')
    :(en?'Find a programme you want to make room for.':'找到你愿意为之努力的项目。')
  const requirementSummary=requirements.length
    ?(en?`${done} of ${requirements.length} requirements complete, so ${pending===1?'one item is':`${pending} items are`} still open.`:`要求已完成 ${done} / ${requirements.length} 项，还有 ${pending} 项待完成。`)
    :(en?'No requirements have been recorded for this application yet.':'这份申请尚未记录具体要求。')
  const focusWhy=selected?(en
    ?`${applicationLabel(selected.target,selected.application_kind,selected.scholarship_name)} · ${stageName} stage, ${stageNumber} of 5. ${requirementSummary}`
    :`${applicationLabel(selected.target,selected.application_kind,selected.scholarship_name)} · ${stageNameZh}阶段，第 ${stageNumber} / 5 步。${requirementSummary}`)
    :returnState.kind==='saved'?(en?'Review your saved universities, courses or funding before starting preparation. Bookmarks are not applications.':'开始准备前，核对已收藏的大学、项目与资助。收藏不是申请。')
    :!ready?(en?'Unavailable records do not mean your workspace is empty. You can retry the affected read or browse locally.':'记录不可用不代表工作台为空。可以重新读取，或直接浏览目录。')
    :(en?'Explore universities and programmes, keep a shortlist, and check the requirements before starting preparation.':'探索大学与项目，建立候选清单，核对要求后开始准备。')
  return <div className={styles.home}>
    <header className={styles.greeting}>
      <p className={styles.when}><i/>{today?new Intl.DateTimeFormat(en?'en':'zh-CN',{weekday:'long',day:'numeric',month:'long'}).format(today):en?'Your workspace':'你的工作台'}</p>
      <h1>{en?'Where your applications stand':'你的申请进展'}</h1>
      <p className={styles.context}>{contextLine}</p>
    </header>
    {journey.status==='error'&&<div role="alert" className="connection-notice">{en?'Could not load your application progress.':'无法读取申请进度。'} <button onClick={journey.refresh}>{en?'Try again':'重试'}</button></div>}
    {journey.status==='loading'&&<p role="status">{en?'Loading application progress…':'正在读取申请进度…'}</p>}
    <section className={styles.spot}>
      <span className={styles.tape} aria-hidden="true"/>
      <p className={styles.spotTag}><i/>{focusTag}</p>
      <h2>{focusTitle}</h2>
      <p className={styles.spotWhy}>{focusWhy}</p>
      {returnState.kind==='saved'&&returnState.retained&&<p role="status">{en?'Showing known saved options; part of the shortlist is refreshing or unavailable.':'正在显示已读取的收藏；部分清单正在更新或暂不可用。'}</p>}
      {journey.status==='ready'&&!selected&&[saved,universities].map((resource,index)=>resource.error?<div role="alert" key={index}><p>{en?`Could not read saved ${index?'universities':'options'}.`:`无法读取${index?'大学':'项目与资助'}收藏。`}</p><button className="outline-button" onClick={()=>void resource.load()}>{en?`Retry saved ${index?'universities':'options'}`:`重新读取${index?'大学':'项目与资助'}收藏`}</button></div>:resource.loading&&resource.data===null?<p role="status" key={index}>{en?'Loading saved options…':'正在读取收藏…'}</p>:null)}
      <div className={styles.spotActions}>{ready?<button className="primary-button" onClick={()=>selected?onOpenAction(selected.application_id,task?.requirement_id??undefined):returnState.kind==='saved'?onOpenSaved(returnState.section):explore()}>{en?(selected?'Continue my application':returnState.kind==='saved'?'Review saved options':'Explore universities'):(selected?'继续申请':returnState.kind==='saved'?'查看已收藏选项':'探索大学')} <ArrowRight size={15}/></button>:<button className="outline-button" onClick={explore}>{en?'Browse catalogue':'浏览目录'}</button>}<button className="outline-button" onClick={()=>onNavigate('我的资料')}>{en?'Review my profile':'查看个人资料'}</button></div>
      <div className={styles.marginNote}><img src="/workspace/art/scout.webp" alt=""/><p>{en?'Your shortlist, documents and drafts stay in their own places. Open Wren when you want to think something through.':'候选清单、文档与文稿各有位置。想一起理清思路时，打开助手。'}</p></div>
      {selected&&<p className={styles.spotMeta}>{en?`Stage ${stageNumber} of 5 · ${requirements.length?`${done} of ${requirements.length} requirements complete`:'no requirements recorded yet'}`:`第 ${stageNumber} / 5 步 · ${requirements.length?`已完成 ${done} / ${requirements.length} 项要求`:'尚未记录要求'}`}</p>}
    </section>
    <section className={styles.waits} aria-labelledby="home-applications-heading">
      <div className={styles.sectionTitle}><h2 id="home-applications-heading">{en?'Each application, in its own time':'每份申请，各有节奏'}</h2>{journey.status==='ready'&&<span>{journey.ongoing.length} {en?'in progress':'项进行中'}</span>}</div>
      {journey.status==='ready'&&!journey.applications.length?<p>{en?'No applications yet. Saving a lead does not create an application; start preparation and explicitly save its preview.':'暂无申请。收藏线索不会创建申请；研究后需明确确认保存预览。'}</p>:journey.applications.map(a=><button className={styles.wait} key={a.application_id} onClick={()=>onOpenApplication(a.application_id)}>
        <span className={styles.waitWhen}>{en?({choose:'Explore',prepare:'Prepare',submit:'Review',waiting:'Waiting',result:'Result'} as const)[a.stage]:({choose:'探索',prepare:'准备',submit:'审阅',waiting:'等待',result:'结果'} as const)[a.stage]}</span><i/>
        <span><b>{label(a.target.institution)}</b><span>{applicationLabel({...a.target,institution:null},a.application_kind,a.scholarship_name)}</span>{a.tasks[0]&&<small>{label(a.tasks[0].text)}</small>}</span><ArrowRight size={15}/>
      </button>)}
    </section>
    {(deadlines.length>0||(savedTotal??0)>0)&&<section className={styles.deadlines} aria-labelledby="home-deadlines-heading">
      <div className={styles.sectionTitle}><h2 id="home-deadlines-heading">{en?'Next deadlines':'最近的截止时间'}</h2><span>{deadlines.length?(en?`${deadlines.length} dated from retained sources`:`${deadlines.length} 项有来源记录`):datedRows.length?(en?`${datedRows.length} dated, all passed`:`${datedRows.length} 项均已过期`):(en?'none dated yet':'暂无已核对的日期')}</span></div>
      {retainedSaved&&deadlines.length>0&&<p className={styles.deadlineNote}>{en?'These dates come from the last successful read; some saved options may be out of date.':'这些日期来自上次成功读取，部分收藏可能已更新。'}</p>}
      {deadlines.length>0?<ol className={styles.deadlineList} role="list">{deadlines.map(row=><li key={row.id}>
        <span className={styles.deadlineDate}>{shortDate(row.date)}</span><i/>
        <span className={styles.deadlineBody}><b>{label(row.name)}</b><span>{label(row.where)}</span></span>
        <span className={styles.deadlineWhen}>{relative(row.date)}</span>
      </li>)}</ol>
      :<p>{datedRows.length?(en?'Every recorded deadline for your saved options has passed. Check the official page for the next round.':'已收藏选项记录的截止日期都已过期，请到官网查看下一轮。'):(en?'Saved options do not have a dated deadline with retained evidence yet. Check the official page before you plan around a date.':'已收藏的选项还没有带来源证据的截止日期。安排时间前，请先核对官网。')}</p>}
      <p className={styles.deadlineNote}>{en?'Dates come only from retained official sources. Confirm the time zone on the official page before you rely on one.':'日期仅来自已保留的官方来源。依赖某一天前，请到官网核对时区。'}</p>
    </section>}
    <WorkspaceRoute compact application={selected} onNavigate={onNavigate} onOpenApplication={onOpenApplication}/>
    {selected&&<section className={styles.receipt}><div className={styles.sectionTitle}><h2>{en?'The application on your desk':'当前工作中的申请'}</h2><select aria-label={en?'Active application':'当前申请'} value={selectedApplicationId??''} onChange={event=>onSelectApplication(event.target.value)}>{journey.applications.map(a=><option key={a.application_id} value={a.application_id}>{applicationLabel(a.target,a.application_kind,a.scholarship_name)}</option>)}</select></div><p>{en?'Requirements, documents and progress are kept separately for every application.':'每份申请独立记录要求、文档与进度。'}</p><div className="action-row"><button className="outline-button" onClick={()=>onOpenDocuments(selected.application_id)}>{en?'Add documents':'添加文档'}</button><button className="outline-button" onClick={()=>onNavigate('申请')}>{en?'Open application plan':'打开申请计划'}</button></div></section>}
    <p className={styles.signoff}>{en?'One workspace. Your own pace.':'一个工作台，按自己的节奏。'}</p>
  </div>
}
