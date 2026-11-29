'use client'

import {ArrowRight} from 'lucide-react'
import {useAcademicLabel} from '@/lib/academic-names'
import type {HomeJourney} from '@/lib/home-journey'
import type {WorkspacePage} from '@/lib/use-workspace-navigation'
import {useCatalogueViewState,startUniversityBrowse} from '@/lib/catalogue-view-state'
import styles from './pen-home.module.css'

const stages: {title:string;art:string;page:WorkspacePage}[] = [
  {title:'Choose courses',art:'nrjeR',page:'探索'}, {title:'Build profile',art:'bDYMp',page:'我的资料'},
  {title:'Plan applications',art:'N8HChz',page:'申请'}, {title:'Write statements',art:'Fxowq',page:'写作'},
  {title:'Funding',art:'Q8ceV',page:'探索'}, {title:'Submit and track',art:'dHJ7J',page:'申请'},
]
export default function PenHome({journey,selectedApplicationId,onNavigate,onOpenApplication,onSelectApplication,onOpenAction}:{journey:HomeJourney;selectedApplicationId:string|null;onNavigate:(page:WorkspacePage)=>boolean;onOpenApplication:(id?:string)=>boolean;onSelectApplication:(id:string)=>void;onOpenAction:(id?:string,requirementId?:string)=>boolean}) {
  const label=useAcademicLabel()
  const [,updateExplore]=useCatalogueViewState('explore')
  function openStage(s:typeof stages[number]){if(s.title==='Submit and track')return onOpenApplication(selected?.application_id);if(onNavigate(s.page)){if(s.title==='Funding')updateExplore({tab:'scholarships',selected:null,selectedUniversityId:null,offset:0});else if(s.page==='探索')startUniversityBrowse()}}
  const selected=journey.applications.find(a=>a.application_id===selectedApplicationId)
  const task=selected?.tasks[0]
  const requirements=selected?.requirements??[]
  const done=requirements.filter(r=>r.complete).length
  const currentStage=selected?(selected.stage==='choose'?0:selected.stage==='prepare'?1:5):0
  return <div className={styles.home}>
    <header className={styles.greeting}><div><h1>Your next chapter starts here</h1><p>{journey.status==='ready'?`${journey.ongoing.length} applications in flight`:'Your application workspace'} · One step at a time</p></div><span className={styles.status}>Your workspace, together</span></header>
    {journey.status==='error'&&<div role="alert" className="connection-notice">Could not load your application progress. <button onClick={journey.refresh}>Try again</button></div>}
    {journey.status==='loading'&&<p role="status">Loading application progress…</p>}
    <section className={styles.hero}><div><small>NEXT BEST STEP · {task?'YOUR APPLICATION':'BUILD YOUR SHORTLIST'}</small><h2>{task?label(task.text):'Find the right course for your next chapter.'}</h2><p>{selected?`${label(selected.target.institution)} · ${label(selected.target.programme)}`:'Explore universities, save the courses that interest you, and build your application plan with Scout.'}</p><button className="primary-button" onClick={()=>selected?onOpenAction(selected.application_id,task?.requirement_id??undefined):openStage(stages[0])}>{selected?'Continue my application':'Explore universities'} <ArrowRight size={15}/></button></div><img src="/pen/ClZz1.svg" alt="A student preparing for her next chapter"/></section>
    <section aria-labelledby="home-journey-heading"><div className={styles.sectionTitle}><div><h2 id="home-journey-heading" tabIndex={-1}>APPLICATION ROUTE</h2><p>Make room for every part of your journey.</p></div>{selected&&<select aria-label="Active application" value={selectedApplicationId??''} onChange={e=>onSelectApplication(e.target.value)}>{journey.applications.map(a=><option key={a.application_id} value={a.application_id}>{label(a.target.institution)} · {label(a.target.programme)}</option>)}</select>}</div><div className={styles.route}>{stages.map((s,i)=><button key={s.title} aria-current={i===currentStage?'step':undefined} onClick={()=>openStage(s)}><img src={`/pen/${s.art}.svg`} alt=""/><span className={styles.track}><b>{i+1}</b></span><span>{s.title}</span></button>)}</div></section>
    <section className={styles.applications}><h2>WHERE EACH APPLICATION IS</h2>{journey.status==='ready'&&!journey.applications.length?<p>No applications yet. Save a course and start preparation to see its progress here.</p>:<div>{journey.applications.map(a=><button key={a.application_id} onClick={()=>onOpenApplication(a.application_id)}><strong>{label(a.target.institution)}</strong><span>{label(a.target.programme)}</span><small>{a.stage==='prepare'?'Build profile':a.stage==='choose'?'Choose courses':a.stage==='submit'?'Submit':a.stage==='waiting'?'Awaiting update':'Recorded result'}</small></button>)}</div>}</section>
    <div className={styles.summary}><section><div className={styles.sectionTitle}><h2>Application readiness</h2><strong>{requirements.length?`${done} / ${requirements.length}`:'Not assessed'}</strong></div><p>{requirements.length?`${requirements.length-done} recorded requirements still need attention.`:'Requirements appear when you start preparing a course.'}</p>{requirements.length>0&&<progress value={done} max={requirements.length}/>}<div className="action-row"><button className="primary-button" onClick={()=>onNavigate('我的资料')}>Review profile</button><button className="outline-button" onClick={()=>onNavigate('文档')}>Add documents</button></div></section><section><h2>NEXT ACTIONS</h2>{journey.actionable.length?journey.actionable.slice(0,3).map(a=><button className={styles.task} key={a.application_id} onClick={()=>onOpenAction(a.application_id,a.tasks[0]?.requirement_id??undefined)}><span>{label(a.target.institution)}</span><strong>{label(a.tasks[0].text)}</strong></button>):<p>No recorded actions yet. Start with a course you want to explore.</p>}</section></div>
    <div className={styles.tasks}>{stages.slice(0,5).map((s,i)=><button key={s.title} onClick={()=>openStage(s)}><small>{i===0?'START HERE':'EXPLORE'}</small><h3>{s.title}</h3><span>Open workspace <ArrowRight size={14}/></span></button>)}</div><p className={styles.notice}>Your application plan · Requirements and progress are recorded separately for each application. Confirm deadlines and eligibility with the institution.</p>
  </div>
}
