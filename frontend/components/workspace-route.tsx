'use client'

import {ArrowRight} from 'lucide-react'
import {useApplicationLabel} from '@/lib/academic-names'
import {currentLanguage} from '@/lib/language'
import type {HomeJourneyApplication} from '@/lib/home-journey'
import type {WorkspacePage} from '@/lib/use-workspace-navigation'
import {startUniversityBrowse,useCatalogueViewState} from '@/lib/catalogue-view-state'
import styles from './pen-home.module.css'
import routeStyles from './workspace-route.module.css'

const stages: {en:string;zh:string;description:string;descriptionZh:string;page:WorkspacePage;funding?:boolean}[] = [
  {en:'Explore',zh:'探索',description:'Find programmes and check the official entry requirements.',descriptionZh:'查找项目，核对官方入学要求。',page:'探索'},
  {en:'About you',zh:'个人资料',description:'Keep your education, experience and evidence together.',descriptionZh:'整理教育、经历与证明材料。',page:'我的资料'},
  {en:'Make a plan',zh:'制定计划',description:'Save your shortlist. Each preparation keeps its own requirements.',descriptionZh:'收藏候选项目，每份申请独立记录要求。',page:'收藏'},
  {en:'Write',zh:'写作',description:'Work on your own draft, save versions and export when ready.',descriptionZh:'撰写自己的文稿，保存版本并导出。',page:'写作'},
  {en:'Funding',zh:'资助',description:'Check award eligibility, coverage and separate deadlines.',descriptionZh:'核对资助资格、覆盖范围与独立截止日期。',page:'探索',funding:true},
  {en:'Submit and track',zh:'提交与跟进',description:'Review the exact package. Record updates separately for every application.',descriptionZh:'审阅准确的材料包，分别记录每份申请的进展。',page:'申请'},
]

// The header count is derived: six stops, but Explore hosts two of them.
const workspaceCount=new Set(stages.map(stage=>stage.page)).size
const stageOrder=['choose','prepare','submit','waiting','result'] as const
const stageNames={choose:['Explore','探索'],prepare:['Prepare','准备'],submit:['Review','审阅'],waiting:['Waiting','等待'],result:['Result','结果']} as const

// One vignette per stop. All shape, no coastline: a milestone map, not a place map.
const vignettes=[
  <svg key="explore" viewBox="0 0 160 100" aria-hidden="true" focusable="false">
    <circle className={routeStyles.artButter} cx="118" cy="27" r="13"/>
    <path className={routeStyles.artSoft} d="M0 68 Q30 44 60 60 Q88 75 112 60 Q136 46 160 64 V100 H0 Z"/>
    <path className={routeStyles.artClay} d="M0 82 Q36 68 70 78 Q108 89 160 72 V100 H0 Z"/>
    <path className={routeStyles.artLine} d="M12 88 C52 78 96 92 148 78"/>
  </svg>,
  <svg key="about" viewBox="0 0 160 100" aria-hidden="true" focusable="false">
    <rect className={routeStyles.artInk} x="24" y="22" width="48" height="62" rx="8"/>
    <rect className={routeStyles.artSheet} x="54" y="14" width="54" height="70" rx="9"/>
    <rect className={routeStyles.artFrame} x="54.7" y="14.7" width="52.6" height="68.6" rx="8.3"/>
    <circle className={routeStyles.artSoft} cx="82" cy="36" r="10"/>
    <path className={routeStyles.artLine} d="M66 56 H96 M66 66 H88"/>
  </svg>,
  <svg key="plan" viewBox="0 0 160 100" aria-hidden="true" focusable="false">
    <rect className={routeStyles.artInk} x="22" y="24" width="30" height="28" rx="7"/>
    <rect className={routeStyles.artClay} x="58" y="24" width="30" height="28" rx="7"/>
    <rect className={routeStyles.artInk} x="94" y="24" width="30" height="28" rx="7"/>
    <rect className={routeStyles.artInk} x="22" y="60" width="30" height="22" rx="7"/>
    <rect className={routeStyles.artClay} x="58" y="60" width="30" height="22" rx="7"/>
    <path className={routeStyles.artLine} d="M100 66 l6 6 12 -13"/>
  </svg>,
  <svg key="write" viewBox="0 0 160 100" aria-hidden="true" focusable="false">
    <rect className={routeStyles.artSheet} x="30" y="18" width="76" height="64" rx="8"/>
    <rect className={routeStyles.artFrame} x="30.7" y="18.7" width="74.6" height="62.6" rx="7.3"/>
    <path className={routeStyles.artLine} d="M44 36 H92 M44 48 H92 M44 60 H74"/>
    <circle className={routeStyles.artClay} cx="112" cy="76" r="12"/>
    <rect className={routeStyles.artDot} x="108" y="60" width="8" height="6" rx="2"/>
  </svg>,
  <svg key="funding" viewBox="0 0 160 100" aria-hidden="true" focusable="false">
    <circle className={routeStyles.artSoft} cx="58" cy="46" r="24"/>
    <circle className={routeStyles.artClay} cx="100" cy="46" r="24"/>
    <circle className={routeStyles.artRing} cx="79" cy="54" r="24"/>
    <path className={routeStyles.artLine} d="M34 84 H126"/>
  </svg>,
  <svg key="submit" viewBox="0 0 160 100" aria-hidden="true" focusable="false">
    <rect className={routeStyles.artSheet} x="28" y="28" width="86" height="54" rx="8"/>
    <rect className={routeStyles.artFrame} x="28.7" y="28.7" width="84.6" height="52.6" rx="7.3"/>
    <path className={routeStyles.artLine} d="M30 36 L71 62 L112 36"/>
    <circle className={routeStyles.artDot} cx="128" cy="22" r="6"/>
    <path className={routeStyles.artClay} d="M96 66 l6 6 12 -13"/>
  </svg>,
]

export default function WorkspaceRoute({application,compact=false,onNavigate,onOpenApplication}:{application?:HomeJourneyApplication;compact?:boolean;onNavigate:(page:WorkspacePage)=>boolean;onOpenApplication:(id?:string)=>boolean}) {
  const [,updateExplore]=useCatalogueViewState('explore')
  const applicationLabel=useApplicationLabel()
  const en=currentLanguage()==='en'
  function open(stage:typeof stages[number]){
    if(stage.page==='申请'){onOpenApplication(application?.application_id);return}
    if(!onNavigate(stage.page))return
    if(stage.funding)updateExplore({tab:'scholarships',selected:null,selectedUniversityId:null,offset:0})
    else if(stage.page==='探索')startUniversityBrowse()
  }
  function explore(){if(onNavigate('探索'))startUniversityBrowse()}

  if(compact) return <section className={styles.trail} aria-labelledby="home-journey-heading">
    <div className={styles.sectionTitle}><h2 id="home-journey-heading" tabIndex={-1}>{en?'Your route':'申请路线'}</h2><button onClick={()=>onNavigate('申请')}>{en?'See the whole thing':'查看完整路线'} <ArrowRight size={13}/></button></div>
    <div className={styles.route}>{stages.map((stage,index)=><div key={stage.en} className={styles.routeNode}>
      <button onClick={()=>open(stage)}><i>{index+1}</i><span>{en?stage.en:stage.zh}</span></button>
    </div>)}</div>
  </section>

  const total=application?.requirements.length??0
  const done=application?.requirements.filter(requirement=>requirement.complete).length??0
  const percent=total?Math.round(done/total*100):0
  const task=application?.tasks[0]
  const stagePosition=application?stageOrder.indexOf(application.stage)+1:0
  const stageName=application?stageNames[application.stage][en?0:1]:null
  const progressLabel=en?`${done} of ${total} requirements complete`:`已完成 ${done} / ${total} 项要求`

  return <section className={routeStyles.page} aria-labelledby="workspace-route-heading">
    <header className={routeStyles.head}>
      <div className={routeStyles.headText}>
        <p className={routeStyles.eyebrow}>{en?'Six stops':'六个停靠点'}</p>
        <h2 id="workspace-route-heading" tabIndex={-1} className={routeStyles.title}>{en?'The application route':'申请路线'}</h2>
        <p className={routeStyles.lede}>{en?'Six places to work, at your own pace. Progress and deadlines belong to each application—not to this guide.':'六个工作环节，按自己的节奏前进。进度与截止日期属于每份申请，而不是这份指南。'}</p>
      </div>
      <p className={routeStyles.meta}>{en?`${stages.length} stops · ${workspaceCount} workspaces`:`${stages.length} 个停靠点 · ${workspaceCount} 个工作区`}</p>
    </header>
    <div className={routeStyles.layout}>
      <div className={routeStyles.mapPanel}>
        <div className={routeStyles.map}>{stages.map((stage,index)=><div key={stage.en} className={routeStyles.cell}>
          <button className={routeStyles.stop} onClick={()=>open(stage)}>
            <span className={routeStyles.pin} aria-hidden="true">{String(index+1).padStart(2,'0')}</span>
            <span className={routeStyles.tile} aria-hidden="true">{vignettes[index]}</span>
            <span className={routeStyles.name}>{en?stage.en:stage.zh}</span>
            <span className={routeStyles.desc}>{en?stage.description:stage.descriptionZh}</span>
            <span className={routeStyles.open}>{en?'Open workspace':'打开工作区'} <ArrowRight size={12}/></span>
          </button>
          {index===2&&<span className={routeStyles.elbow} aria-hidden="true"/>}
        </div>)}</div>
      </div>
      <aside className={routeStyles.aside}>
        <section className={routeStyles.card} aria-labelledby="route-where-heading">
          <h3 id="route-where-heading" className={routeStyles.cardTitle}>{en?'Where you are':'你所在的位置'}</h3>
          {application?<>
            <p className={routeStyles.programme}>{applicationLabel(application.target,application.application_kind,application.scholarship_name)}</p>
            <p className={routeStyles.stage}>{en?`Stage ${stagePosition} of 5 · ${stageName}`:`第 ${stagePosition} / 5 步 · ${stageName}`}</p>
            {total>0?<>
              <div className={routeStyles.bar} role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label={progressLabel}>
                <span className={routeStyles.barFill} style={{width:`${percent}%`}}/>
              </div>
              <p className={routeStyles.barLabel}>{progressLabel}</p>
            </>:<p className={routeStyles.barLabel}>{en?'No requirements recorded yet.':'尚未记录具体要求。'}</p>}
            {task&&<p className={routeStyles.task}><span className={routeStyles.taskLabel}>{en?'Next':'下一步'}</span>{task.text}</p>}
            <button className={`outline-button ${routeStyles.cardAction}`} onClick={()=>onOpenApplication(application.application_id)}>{en?'Open this application':'打开这份申请'} <ArrowRight size={13}/></button>
          </>:<>
            <p className={routeStyles.emptyNote}>{en?'No application is open in this workspace yet.':'这个工作台里还没有打开的申请。'}</p>
            <button className={`outline-button ${routeStyles.cardAction}`} onClick={explore}>{en?'Explore universities':'探索大学'} <ArrowRight size={13}/></button>
          </>}
        </section>
        <section className={routeStyles.card} aria-labelledby="route-read-heading">
          <h3 id="route-read-heading" className={routeStyles.cardTitle}>{en?'How to read this map':'如何阅读这张地图'}</h3>
          <p className={routeStyles.cardLine}>{en?'Each stop opens its own workspace.':'每个停靠点都会打开对应的工作区。'}</p>
          <p className={routeStyles.cardLine}>{en?'Progress and deadlines belong to each application, not to this guide.':'进度与截止日期属于每份申请，而不是这张地图。'}</p>
        </section>
      </aside>
    </div>
  </section>
}
