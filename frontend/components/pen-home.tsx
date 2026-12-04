'use client'

import {ArrowRight} from 'lucide-react'
import {useEffect,useState} from 'react'
import {useAcademicLabel,useApplicationLabel} from '@/lib/academic-names'
import {currentLanguage} from '@/lib/language'
import type {HomeJourney} from '@/lib/home-journey'
import type {WorkspacePage} from '@/lib/use-workspace-navigation'
import {startUniversityBrowse,type SavedKind} from '@/lib/catalogue-view-state'
import {useSavedReads} from '@/lib/use-catalogue'
import type {Workspace} from '@/lib/use-workspace'
import {homeReturnState} from '@/lib/home-return-state'
import {homeApplicationState,type HomeApplicationState} from '@/lib/home-content'
import {applicationProgress} from '@/lib/workspace-shell'
import HomeContentDeadlines from './home-content-deadlines'
import WorkspaceRoute from './workspace-route'
import styles from './pen-home.module.css'

export default function PenHome({workspace,journey,selectedApplicationId,onNavigate,onOpenApplication,onSelectApplication,onOpenAction,onOpenDocuments,onOpenSaved}:{workspace:Workspace;journey:HomeJourney;selectedApplicationId:string|null;onNavigate:(page:WorkspacePage)=>boolean;onOpenApplication:(id?:string)=>boolean;onSelectApplication:(id:string)=>void;onOpenAction:(id?:string,requirementId?:string)=>boolean;onOpenDocuments:(id:string)=>void;onOpenSaved:(kind:SavedKind)=>boolean}) {
  const label=useAcademicLabel()
  const applicationLabel=useApplicationLabel()
  const {saved,universities}=useSavedReads(workspace)
  const en=currentLanguage()==='en'
  const stateLabels:Record<HomeApplicationState,string>=en?{choose:'Explore',prepare:'Prepare',submit:'Review',waiting:'Waiting',result:'Result recorded',closed:'Closed'}:{choose:'探索',prepare:'准备',submit:'审阅',waiting:'等待',result:'已记录结果',closed:'已关闭'}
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
  const progress=applicationProgress(journey.applications)
  const returnState=homeReturnState(journey.status,Boolean(selected),saved,universities)
  const ready=returnState.kind==='application'||returnState.kind==='saved'||returnState.kind==='fresh'
  function explore(){if(onNavigate('探索'))startUniversityBrowse()}
  return <div className={styles.home}>
    <header className={styles.greeting}>
      <p className={styles.when}><i/>{today?new Intl.DateTimeFormat(en?'en':'zh-CN',{weekday:'long',day:'numeric',month:'long'}).format(today):en?'Your workspace':'你的工作台'}</p>
      <h1>{en?'Your next chapter starts here':'下一章，从这里开始'}</h1>
      <p>{en?'One thing at a time. The rest has its own place.':'一次做好一件事，其余的各有归处。'}</p>
    </header>
    {journey.status==='error'&&<div role="alert" className="connection-notice">{en?'Could not load your application progress.':'无法读取申请进度。'} <button onClick={journey.refresh}>{en?'Try again':'重试'}</button></div>}
    {journey.status==='loading'&&<p role="status">{en?'Loading application progress…':'正在读取申请进度…'}</p>}
    <section className={styles.overview} aria-labelledby="home-overview-heading">
      <div className={styles.sectionTitle}><h2 id="home-overview-heading">{en?'Your workspace at a glance':'工作台概览'}</h2></div>
      {journey.status==='ready'?<><p>{en?`${journey.ongoing.length} open · ${journey.ongoing.filter(a=>a.stage==='waiting').length} waiting · ${journey.applications.filter(a=>a.stage==='result').length} with results · ${journey.applications.filter(a=>a.closed&&a.stage!=='result').length} closed`:`${journey.ongoing.length} 项进行中 · ${journey.ongoing.filter(a=>a.stage==='waiting').length} 项等待中 · ${journey.applications.filter(a=>a.stage==='result').length} 项已记录结果 · ${journey.applications.filter(a=>a.closed&&a.stage!=='result').length} 项已关闭`}</p><p>{progress.total?(en?`${progress.complete} of ${progress.total} recorded requirements complete across applications`:`各份申请共完成 ${progress.complete} / ${progress.total} 项已记录要求`):(en?'No requirements recorded yet.':'尚未记录申请要求。')}</p></>:<p>{en?'Application overview is not available yet.':'申请概览暂不可用。'}</p>}
      <div className={styles.overviewLinks}>{[saved,universities].map((resource,index)=><button key={index} className="outline-button" onClick={()=>onOpenSaved('all')}>{en?(index?'Saved universities':'Saved courses & funding'):(index?'已收藏大学':'已收藏项目与资助')} · {resource.data===null?'—':resource.data.length}{resource.data!==null&&(resource.loading||resource.error)?(en?' · last read':' · 上次读取'):''}</button>)}</div>
      {[saved,universities].map((resource,index)=>resource.error?<div role="alert" key={index}><p>{en?`Could not read saved ${index?'universities':'options'}.`:`无法读取${index?'大学':'项目与资助'}收藏。`}</p><button className="outline-button" onClick={()=>void resource.load()}>{en?`Retry saved ${index?'universities':'options'}`:`重新读取${index?'大学':'项目与资助'}收藏`}</button></div>:resource.loading&&resource.data===null?<p role="status" key={index}>{en?'Loading saved options…':'正在读取收藏…'}</p>:null)}
    </section>
    <section className={styles.spot}>
      <span className={styles.tape} aria-hidden="true"/>
      <p className={styles.spotTag}><i/>{!ready?(en?'your retained workspace':'你的工作台记录'):en?(task?'your next recorded action':selected?'the application on your desk':returnState.kind==='saved'?'your saved options':'a place to begin'):(task?'已记录的下一步':selected?'当前工作中的申请':returnState.kind==='saved'?'已收藏的选项':'从这里开始')}</p>
      <h2>{!ready?(en?'Your next step is still being checked.':'正在核对你的下一步。'):task?label(task.text):selected?en?'Check where this application stands.':'查看这份申请的当前进展。':returnState.kind==='saved'?(en?'Pick up where your shortlist left off.':'从候选清单继续。'):en?'Find a programme you want to make room for.':'找到你愿意为之努力的项目。'}</h2>
      <p className={styles.spotWhy}>{selected?applicationLabel(selected.target,selected.application_kind,selected.scholarship_name):returnState.kind==='saved'?(en?'Review your saved universities, courses or funding before starting preparation. Bookmarks are not applications.':'开始准备前，核对已收藏的大学、项目与资助。收藏不是申请。'):!ready?(en?'Unavailable records do not mean your workspace is empty. You can retry the affected read or browse locally.':'记录不可用不代表工作台为空。可以重新读取，或直接浏览目录。'):en?'Explore universities and programmes, keep a shortlist, and check the requirements before starting preparation.':'探索大学与项目，建立候选清单，核对要求后开始准备。'}</p>
      {returnState.kind==='saved'&&returnState.retained&&<p role="status">{en?'Showing known saved options; part of the shortlist is refreshing or unavailable.':'正在显示已读取的收藏；部分清单正在更新或暂不可用。'}</p>}
      <div className={styles.spotActions}>{ready?<button className="primary-button" onClick={()=>selected?onOpenAction(selected.application_id,task?.requirement_id??undefined):returnState.kind==='saved'?onOpenSaved(returnState.section):explore()}>{en?(selected?'Continue my application':returnState.kind==='saved'?'Review saved options':'Explore universities'):(selected?'继续申请':returnState.kind==='saved'?'查看已收藏选项':'探索大学')} <ArrowRight size={15}/></button>:<button className="outline-button" onClick={explore}>{en?'Browse catalogue':'浏览目录'}</button>}<button className="outline-button" onClick={()=>onNavigate('我的资料')}>{en?'Review my profile':'查看个人资料'}</button></div>
      <div className={styles.marginNote}><img src="/workspace/art/scout.webp" alt=""/><p>{en?'Your shortlist, documents and drafts stay in their own places. Open Wren when you want to think something through.':'候选清单、文档与文稿各有位置。想一起理清思路时，打开助手。'}</p></div>
      {selected&&<p className={styles.spotMeta}>{requirements.length?en?`${done} of ${requirements.length} recorded requirements complete`:`已完成 ${done} / ${requirements.length} 项已记录要求`:en?'Requirements have not been recorded yet.':'尚未记录申请要求。'}</p>}
    </section>
    {selected&&<section className={styles.receipt} aria-labelledby="home-selected-heading">
      <div className={styles.sectionTitle}><h2 id="home-selected-heading">{en?'The application on your desk':'当前工作中的申请'}</h2><select aria-label={en?'Active application':'当前申请'} value={selectedApplicationId??''} onChange={event=>onSelectApplication(event.target.value)}>{journey.applications.map(a=><option key={a.application_id} value={a.application_id}>{applicationLabel(a.target,a.application_kind,a.scholarship_name)}</option>)}</select></div>
      <h3 className={styles.selectedName}>{applicationLabel(selected.target,selected.application_kind,selected.scholarship_name)}</h3>
      <p>{stateLabels[homeApplicationState(selected)]}{selected.stage==='waiting'&&` · ${selected.submission?.state==='institution_acknowledged'?(en?'Institution receipt entered by applicant':'申请人已录入院校回执'):selected.applicant_reported?(en?'Submission reported by applicant':'申请人报告已提交'):(en?'See recorded submission':'查看提交记录')}`}</p>
      {selected.result&&<p>{en?'Recorded result: ':'已记录结果：'}{label(selected.result.text)}</p>}
      {selected.closed&&selected.stage!=='result'&&<p>{en?'This application is closed; its recorded checklist remains available.':'此申请已关闭，仍可查看已记录的要求。'}</p>}
      {requirements.length?<><p>{en?`${done} of ${requirements.length} recorded requirements complete`:`已完成 ${done} / ${requirements.length} 项已记录要求`}</p><progress className={styles.progress} aria-label={en?'Selected application requirements complete':'当前申请已完成要求'} value={done} max={requirements.length}/>
        <ul className={styles.checklist}>{[false,true].map(complete=>requirements.filter(requirement=>requirement.complete===complete).map(requirement=><li key={requirement.requirement_id}><button onClick={()=>onOpenAction(selected.application_id,requirement.requirement_id)}><span className={styles.requirementState} data-complete={complete}>{complete?(en?'Complete':'已完成'):(en?'To review':'待处理')}</span><span>{label(requirement.text)}</span><ArrowRight size={15} aria-hidden="true"/></button></li>))}</ul></>:<p>{en?'No requirements recorded yet. Open this application to review its sources and next step.':'尚未记录要求。打开申请，查看来源与下一步。'}</p>}
      {!selected.closed&&requirements.length>0&&done===requirements.length&&<p>{en?'All recorded requirements are complete. Review the application for any remaining steps.':'已记录要求均已完成。请查看申请是否还有其他步骤。'}</p>}
      <div className="action-row"><button className="outline-button" onClick={()=>onOpenDocuments(selected.application_id)}>{en?'Add documents':'添加文档'}</button><button className="outline-button" onClick={()=>onNavigate('我的资料')}>{en?'Review profile':'核对个人资料'}</button><button className="outline-button" onClick={()=>onOpenApplication(selected.application_id)}>{en?'Open this application':'打开此申请'}</button><button className="outline-button" onClick={()=>onNavigate('申请')}>{en?'Open application plan':'打开申请计划'}</button></div>
    </section>}
    <section className={styles.waits} aria-labelledby="home-applications-heading">
      <div className={styles.sectionTitle}><h2 id="home-applications-heading">{en?'Each application, in its own time':'每份申请，各有节奏'}</h2>{journey.status==='ready'&&<span>{journey.ongoing.length} {en?'in progress':'项进行中'}</span>}</div>
      {journey.status==='ready'&&!journey.applications.length?<p>{en?'No applications yet. Saving a lead does not create an application; start preparation and explicitly save its preview.':'暂无申请。收藏线索不会创建申请；研究后需明确确认保存预览。'}</p>:journey.applications.map(a=><button className={styles.wait} key={a.application_id} onClick={()=>onOpenApplication(a.application_id)}>
        <span className={styles.waitWhen}>{stateLabels[homeApplicationState(a)]}</span><i/>
        <span><b>{label(a.target.institution)}</b><span>{applicationLabel({...a.target,institution:null},a.application_kind,a.scholarship_name)}</span><small>{a.requirements.length?(en?`${a.requirements.filter(r=>r.complete).length} / ${a.requirements.length} requirements complete`:`已完成 ${a.requirements.filter(r=>r.complete).length} / ${a.requirements.length} 项要求`):(en?'No requirements recorded':'尚未记录要求')}</small>{a.result?<small>{label(a.result.text)}</small>:a.tasks[0]?<small>{label(a.tasks[0].text)}</small>:a.stage==='waiting'&&!a.closed?<small>{en?'Waiting for a recorded response':'等待记录后续回复'}</small>:null}</span><ArrowRight size={15}/>
      </button>)}
    </section>
    <HomeContentDeadlines workspace={workspace} journey={journey} today={today} onOpenApplication={onOpenApplication}/>
    <WorkspaceRoute compact application={selected} onNavigate={onNavigate} onOpenApplication={onOpenApplication}/>
    <p className={styles.signoff}>{en?'One workspace. Your own pace.':'一个工作台，按自己的节奏。'}</p>
  </div>
}
