'use client'

import {ArrowRight} from 'lucide-react'
import {currentLanguage} from '@/lib/language'
import type {HomeJourneyApplication} from '@/lib/home-journey'
import type {WorkspacePage} from '@/lib/use-workspace-navigation'
import {startUniversityBrowse,useCatalogueViewState} from '@/lib/catalogue-view-state'
import styles from './pen-home.module.css'

const stages: {en:string;zh:string;description:string;descriptionZh:string;page:WorkspacePage;funding?:boolean}[] = [
  {en:'Explore',zh:'探索',description:'Find programmes and check the official entry requirements.',descriptionZh:'查找项目，核对官方入学要求。',page:'探索'},
  {en:'About you',zh:'个人资料',description:'Keep your education, experience and evidence together.',descriptionZh:'整理教育、经历与证明材料。',page:'我的资料'},
  {en:'Make a plan',zh:'制定计划',description:'Save your shortlist. Each preparation keeps its own requirements.',descriptionZh:'收藏候选项目，每份申请独立记录要求。',page:'收藏'},
  {en:'Write',zh:'写作',description:'Work on your own draft, save versions and export when ready.',descriptionZh:'撰写自己的文稿，保存版本并导出。',page:'写作'},
  {en:'Funding',zh:'资助',description:'Check award eligibility, coverage and separate deadlines.',descriptionZh:'核对资助资格、覆盖范围与独立截止日期。',page:'探索',funding:true},
  {en:'Submit and track',zh:'提交与跟进',description:'Review the exact package. Record updates separately for every application.',descriptionZh:'审阅准确的材料包，分别记录每份申请的进展。',page:'申请'},
]

export default function WorkspaceRoute({application,compact=false,onNavigate,onOpenApplication}:{application?:HomeJourneyApplication;compact?:boolean;onNavigate:(page:WorkspacePage)=>boolean;onOpenApplication:(id?:string)=>boolean}) {
  const [,updateExplore]=useCatalogueViewState('explore')
  const en=currentLanguage()==='en'
  function open(stage:typeof stages[number]){
    if(stage.page==='申请'){onOpenApplication(application?.application_id);return}
    if(!onNavigate(stage.page))return
    if(stage.funding)updateExplore({tab:'scholarships',selected:null,selectedUniversityId:null,offset:0})
    else if(stage.page==='探索')startUniversityBrowse()
  }
  return <section className={compact?styles.trail:styles.fullRoute} aria-labelledby={compact?'home-journey-heading':'workspace-route-heading'}>
    <div className={styles.sectionTitle}><h2 id={compact?'home-journey-heading':'workspace-route-heading'} tabIndex={-1}>{en?'Your route':'申请路线'}</h2>{compact&&<button onClick={()=>onNavigate('申请')}>{en?'See the whole thing':'查看完整路线'} <ArrowRight size={13}/></button>}</div>
    {!compact&&<p>{en?'Six places to work, at your own pace. Progress and deadlines belong to each application—not to this guide.':'六个工作环节，按自己的节奏前进。进度与截止日期属于每份申请，而不是这份指南。'}</p>}
    <div className={compact?styles.route:styles.path}>{stages.map((stage,index)=><div key={stage.en} className={compact?styles.routeNode:styles.step}>
      {compact?<button onClick={()=>open(stage)}><i>{index+1}</i><span>{en?stage.en:stage.zh}</span></button>:<><div className={styles.stepRail}><i>{index+1}</i>{index<stages.length-1&&<span/>}</div><div className={styles.stepCard}><h3>{en?stage.en:stage.zh}</h3><p>{en?stage.description:stage.descriptionZh}</p><button className="outline-button" onClick={()=>open(stage)}>{en?'Open workspace':'打开工作区'} <ArrowRight size={14}/></button></div></>}
    </div>)}</div>
  </section>
}
