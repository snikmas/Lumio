'use client'

import {ArrowRight} from 'lucide-react'
import {useEffect,useState} from 'react'
import {useAcademicLabel} from '@/lib/academic-names'
import {currentLanguage} from '@/lib/language'
import type {HomeJourney} from '@/lib/home-journey'
import type {WorkspacePage} from '@/lib/use-workspace-navigation'
import {startUniversityBrowse} from '@/lib/catalogue-view-state'
import WorkspaceRoute from './workspace-route'
import styles from './pen-home.module.css'

export default function PenHome({journey,selectedApplicationId,onNavigate,onOpenApplication,onSelectApplication,onOpenAction}:{journey:HomeJourney;selectedApplicationId:string|null;onNavigate:(page:WorkspacePage)=>boolean;onOpenApplication:(id?:string)=>boolean;onSelectApplication:(id:string)=>void;onOpenAction:(id?:string,requirementId?:string)=>boolean}) {
  const label=useAcademicLabel()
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
  function explore(){if(onNavigate('探索'))startUniversityBrowse()}
  return <div className={styles.home}>
    <header className={styles.greeting}>
      <p className={styles.when}><i/>{today?new Intl.DateTimeFormat(en?'en':'zh-CN',{weekday:'long',day:'numeric',month:'long'}).format(today):en?'Your workspace':'你的工作台'}</p>
      <h1>{en?'Your next chapter starts here':'下一章，从这里开始'}</h1>
      <p>{en?'One thing at a time. The rest has its own place.':'一次做好一件事，其余的各有归处。'}</p>
    </header>
    {journey.status==='error'&&<div role="alert" className="connection-notice">{en?'Could not load your application progress.':'无法读取申请进度。'} <button onClick={journey.refresh}>{en?'Try again':'重试'}</button></div>}
    {journey.status==='loading'&&<p role="status">{en?'Loading application progress…':'正在读取申请进度…'}</p>}
    <section className={styles.spot}>
      <span className={styles.tape} aria-hidden="true"/>
      <p className={styles.spotTag}><i/>{en?(task?'your next recorded action':selected?'the application on your desk':'a place to begin'):(task?'已记录的下一步':selected?'当前工作中的申请':'从这里开始')}</p>
      <h2>{task?label(task.text):selected?en?'Check where this application stands.':'查看这份申请的当前进展。':en?'Find a programme you want to make room for.':'找到你愿意为之努力的项目。'}</h2>
      <p className={styles.spotWhy}>{selected?`${label(selected.target.institution)} · ${label(selected.target.programme)}`:en?'Explore universities and programmes, keep a shortlist, and check the requirements before starting preparation.':'探索大学与项目，建立候选清单，核对要求后开始准备。'}</p>
      <div className={styles.spotActions}><button className="primary-button" onClick={()=>selected?onOpenAction(selected.application_id,task?.requirement_id??undefined):explore()}>{en?(selected?'Continue my application':'Explore universities'):(selected?'继续申请':'探索大学')} <ArrowRight size={15}/></button><button className="outline-button" onClick={()=>onNavigate('我的资料')}>{en?'Review my profile':'查看个人资料'}</button></div>
      <div className={styles.marginNote}><img src="/workspace/art/scout.webp" alt=""/><p>{en?'Your shortlist, documents and drafts stay in their own places. Open Wren when you want to think something through.':'候选清单、文档与文稿各有位置。想一起理清思路时，打开助手。'}</p></div>
      {selected&&<p className={styles.spotMeta}>{requirements.length?en?`${done} of ${requirements.length} recorded requirements complete`:`已完成 ${done} / ${requirements.length} 项已记录要求`:en?'Requirements have not been recorded yet.':'尚未记录申请要求。'}</p>}
    </section>
    <section className={styles.waits} aria-labelledby="home-applications-heading">
      <div className={styles.sectionTitle}><h2 id="home-applications-heading">{en?'Each application, in its own time':'每份申请，各有节奏'}</h2>{journey.status==='ready'&&<span>{journey.ongoing.length} {en?'in progress':'项进行中'}</span>}</div>
      {journey.status==='ready'&&!journey.applications.length?<p>{en?'No applications yet. Save a programme and start preparation to see it here.':'暂无申请。收藏项目并开始准备后，会显示在这里。'}</p>:journey.applications.map(a=><button className={styles.wait} key={a.application_id} onClick={()=>onOpenApplication(a.application_id)}>
        <span className={styles.waitWhen}>{en?({choose:'Explore',prepare:'Prepare',submit:'Review',waiting:'Waiting',result:'Result'} as const)[a.stage]:({choose:'探索',prepare:'准备',submit:'审阅',waiting:'等待',result:'结果'} as const)[a.stage]}</span><i/>
        <span><b>{label(a.target.institution)}</b><span>{label(a.target.programme)}</span>{a.tasks[0]&&<small>{label(a.tasks[0].text)}</small>}</span><ArrowRight size={15}/>
      </button>)}
    </section>
    <WorkspaceRoute compact application={selected} onNavigate={onNavigate} onOpenApplication={onOpenApplication}/>
    {selected&&<section className={styles.receipt}><div className={styles.sectionTitle}><h2>{en?'The application on your desk':'当前工作中的申请'}</h2><select aria-label={en?'Active application':'当前申请'} value={selectedApplicationId??''} onChange={event=>onSelectApplication(event.target.value)}>{journey.applications.map(a=><option key={a.application_id} value={a.application_id}>{label(a.target.institution)} · {label(a.target.programme)}</option>)}</select></div><p>{en?'Requirements, documents and progress are kept separately for every application.':'每份申请独立记录要求、文档与进度。'}</p><div className="action-row"><button className="outline-button" onClick={()=>onNavigate('文档')}>{en?'Add documents':'添加文档'}</button><button className="outline-button" onClick={()=>onNavigate('申请')}>{en?'Open application plan':'打开申请计划'}</button></div></section>}
    <p className={styles.signoff}>{en?'One workspace. Your own pace.':'一个工作台，按自己的节奏。'}</p>
  </div>
}
