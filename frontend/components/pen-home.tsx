'use client'

import * as responses from '@/lib/response-schemas'

import {ArrowRight,CalendarDays,Check,ChevronDown,Lock} from 'lucide-react'
import CompanionArt from './companion-art'
import {QuickTour,useQuickTour} from './first-visit-tour'
import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import {useAcademicLabel,useApplicationLabel} from '@/lib/academic-names'
import {sourceTime} from '@/lib/deadline-display'
import {currentLanguage} from '@/lib/language'
import type {HomeJourney} from '@/lib/home-journey'
import type {WorkspacePage} from '@/lib/use-workspace-navigation'
import {startUniversityBrowse,type SavedKind} from '@/lib/catalogue-view-state'
import {catalogueClosings,cataloguePassed,compareCatalogueDates,savedOpportunity,type SavedItem} from '@/lib/catalogue'
import {readSourceCounts} from '@/lib/source-bookmarks'
import {SOURCE_STATUS_REFRESH_MS,useCatalogueRead,useSavedReads} from '@/lib/use-catalogue'
import {confirmedDeadline,homeDates,homeNextAction,homeSubmission} from '@/lib/home-progress'
import {localDay} from '@/lib/calendar-day'
import {homeApplicationCounts,homeApplicationState,homeRecommendation} from '@/lib/home-application-progress'
import type {Workspace} from '@/lib/use-workspace'
import {api} from '@/lib/workspace-api'
import {profileFactValues, type ProfileData} from '@/lib/profile-editor'
import {formatValue} from './profile-field-display'
import {DeviceLeadChecks,useLeads} from './funding-leads'
import {readComparisonDates} from '@/lib/funding-comparisons'
import {HomeComparisonChecks} from './comparison-check'
import {useAwardChecks} from './award-links'
import {useComparisonReminders} from './comparison-reminder'
import {checkDateStatus, planCheckKey, useCheckDates} from '@/lib/plan-check-dates'
import styles from './pen-home.module.css'

const readPlans=()=>api('/plan',responses.PlanItemListSchema)
const stageOrder=['choose','prepare','submit','waiting','result'] as const
// The six drawn milestones collapse the five recorded stages; the index is where
// the applicant's real stage lands, so the route points at the stage the record holds.
const drawnIndex:Record<typeof stageOrder[number],number>={choose:0,prepare:2,submit:5,waiting:5,result:5}

type StopKey='choose'|'profile'|'plan'|'write'|'funding'|'submit'
type StopState='done'|'active'|'upcoming'|'untracked'
type PhaseItem={label:string;hint?:string;state:'done'|'now'|'todo'|'locked'}

const stopOrder:StopKey[]=['choose','profile','plan','write','funding','submit']

const stopArt:Record<StopKey,{scene:string;position:string}>={
  choose:{scene:'campus-walk',position:'12% 58%'},
  profile:{scene:'workspace-reading-room',position:'40% 60%'},
  plan:{scene:'workspace-riverwalk',position:'65% 55%'},
  write:{scene:'workspace-reading-room',position:'100% 50%'},
  funding:{scene:'campus-autumn-background',position:'75% 60%'},
  submit:{scene:'workspace-quadrangle',position:'86% 62%'},
}

const checklistLabels:Record<StopKey,[string,string]>={
  choose:['Shortlist','候选'], profile:['Profile','资料'], plan:['Plan','规划'],
  write:['Writing','写作'], funding:['Funding','资助'], submit:['Submission','提交'],
}

const stopTitle:Record<StopKey,[string,string]>={
  choose:['Choose courses','选择项目'],
  profile:['Build profile','完善资料'],
  plan:['Plan applications','规划申请'],
  write:['Write statements','撰写文书'],
  funding:['Funding','资助'],
  submit:['Submit and track','提交与跟进'],
}

// The eight facts the profile page records, in the order it asks for them.
const factLabels:[keyof ProfileData['fields'],string,string][]=[
  ['education','Education history','教育经历'],
  ['background','Grades and test scores','成绩与考试'],
  ['degree_goal','Degree goal','学位目标'],
  ['intake_goal','Intake','入学时间'],
  ['destinations','Destinations','意向地区'],
  ['study_preferences','Study preferences','就读偏好'],
  ['budget','Budget','预算'],
  ['intended_subject','Subject','专业方向'],
]

export default function PenHome({tourRequested,onTourOpened,introduction,workspace,journey,selectedApplicationId,onNavigate,onSelectApplication,onOpenAction,onDeadline,onPlan,onTracker,onActiveApplicationChange,onOpenDocuments,onOpenSaved,onOpenFunding,onAsk}:{
  tourRequested?:boolean;onTourOpened?:()=>void
  introduction?:ReactNode
  workspace:Workspace;journey:HomeJourney;selectedApplicationId:string|null
  onNavigate:(page:WorkspacePage)=>boolean;onSelectApplication:(id:string)=>void
  onDeadline:(id:string)=>boolean;onPlan:(id:string)=>boolean;onTracker:()=>void
  onActiveApplicationChange?:(id:string|null)=>void
  onOpenAction:(id?:string,requirementId?:string)=>boolean;onOpenDocuments:(id:string)=>void;onOpenSaved:(kind:SavedKind,id?:string)=>boolean
  onOpenFunding:()=>boolean;onAsk:(topic:string)=>void
}) {
  const label=useAcademicLabel()
  const applicationLabel=useApplicationLabel()
  const {saved,universities}=useSavedReads(workspace)
  const sourceCounts=useCatalogueRead(readSourceCounts)
  const programmeLinks=sourceCounts.data?.programme??0
  const scholarshipLinks=sourceCounts.data?.scholarship??0
  const comparisons=useCatalogueRead(readComparisonDates)
  const plans=useCatalogueRead(readPlans,{refreshInterval:SOURCE_STATUS_REFRESH_MS,revisionKey:journey.applications.map(app=>`${app.application_id}:${app.version}`).join('|')})
  const en=currentLanguage()==='en'
  const [today,setToday]=useState<Date|null>(null)
  const [profile,setProfile]=useState<ProfileData|null>(null)
  const [profileState,setProfileState]=useState<'loading'|'ready'|'error'>('loading')
  const [picked,setPicked]=useState<StopKey|null>(null)
  const [checklistOpen,setChecklistOpen]=useState(false)
  const [expandedPlan,setExpandedPlan]=useState<string|null>(null)
  const phaseRef=useRef<HTMLElement|null>(null)
  const homeHeading=useRef<HTMLHeadingElement>(null)
  const heroRef=useRef<HTMLElement>(null)
  const selectedStopAnchor=useRef<{element:HTMLButtonElement;top:number}|null>(null)
  useLayoutEffect(()=>{
    const anchor=selectedStopAnchor.current
    if(!anchor) return
    selectedStopAnchor.current=null
    const delta=anchor.element.getBoundingClientRect().top-anchor.top
    window.scrollBy({top:delta,behavior:'instant'})
    const hero=heroRef.current
    if(!hero)return
    // At the top of the page, scrolling cannot absorb a shorter summary.
    const remaining=anchor.top-anchor.element.getBoundingClientRect().top
    if(remaining<=1)return
    const width=hero.offsetWidth
    hero.style.minHeight=`${hero.getBoundingClientRect().height+remaining}px`
    const resize=new ResizeObserver(()=>{
      if(hero.offsetWidth===width)return
      hero.style.minHeight=''
      resize.disconnect()
    })
    resize.observe(hero)
    return ()=>{resize.disconnect();hero.style.minHeight=''}
  },[picked,selectedApplicationId])
  const tourReturnTo=useRef<HTMLElement|null>(null)
  useEffect(()=>{if(tourRequested&&document.activeElement instanceof HTMLElement)tourReturnTo.current=document.activeElement},[tourRequested])

  useEffect(()=>{setPicked(null)},[selectedApplicationId])

  useEffect(()=>{
    setToday(new Date())
    const timer=window.setInterval(()=>setToday(new Date()),60000)
    return()=>window.clearInterval(timer)
  },[])
  useEffect(()=>{
    let alive=true
    setProfileState('loading')
    void api('/profile', responses.ProfileDataSchema).then(value=>{
      if(!alive) return
      setProfile(value)
      setProfileState('ready')
    }).catch(()=>{if(alive)setProfileState('error')})
    return()=>{alive=false}
  },[workspace.connection?.mode])

  const now=today??new Date()
  const day=localDay(now)
  const daysUntil=(date:string)=>Math.round((Date.parse(`${date}T00:00:00Z`)-Date.parse(`${day}T00:00:00Z`))/86400000)
  const longDate=(date:string)=>new Intl.DateTimeFormat(en?'en':'zh-CN',{day:'numeric',month:'long',timeZone:'UTC'}).format(new Date(`${date}T00:00:00Z`))
  const leads=useLeads()

  const savedPending=saved.loading&&saved.data===null
  const savedFailed=Boolean(saved.error)&&!saved.loading
  const journeyPending=journey.status==='loading'
  const journeyFailed=journey.status==='error'
  const planPending=plans.loading&&plans.data===null
  const pending=savedPending||journeyPending||planPending||profileState==='loading'
  const readFailed=savedFailed||journeyFailed||plans.error||profileState==='error'
  const readNote=pending?(en?'Still reading your workspace…':'正在读取你的工作区…')
    :readFailed?(en?'Part of your workspace could not be read.':'部分工作区内容未能读取。')
      :null

  /** Every saved record, reduced to what the page can state without guessing. */
  const savedRows=(saved.data??[]).flatMap((item:SavedItem)=>{
    const opportunity=savedOpportunity(item)
    if(!opportunity) return []
    const kind:SavedKind=item.snapshot.kind==='scholarship'?'scholarship':'programme'
    return [{kind,name:opportunity.name,stale:item.stale,deadlines:item.current===null ? [] : catalogueClosings(opportunity)}]
  })
  const allEvents=savedRows.flatMap(row=>row.deadlines.map(event=>({...event,row})))
    .filter(event=>!cataloguePassed(event,now))
    .sort((a,b)=>compareCatalogueDates(a,b)||a.row.name.localeCompare(b.row.name))
  const nextEvent=allEvents[0]??null
  const personalDates=homeDates(journey.applications,plans.data??[],now)
  const datedItems=[...personalDates].sort((a,b)=>a.sortTime-b.sortTime)
  const mode=workspace.connection?.mode
  const appChecks=useCheckDates(mode?journey.ongoing:[],app=>planCheckKey(mode??'',app.application_id))
  const awardChecks=useAwardChecks(scholarshipLinks>0, mode??'local')
  const reminders=useComparisonReminders(comparisons.data??[], now)
  const checks=[
    ...appChecks.map(({item,date})=>({
      key:'app-'+item.application_id, date, title:applicationLabel(item.target,item.application_kind,item.scholarship_name),
      open:()=>onPlan(item.application_id), label:null,
    })),
    ...awardChecks.items.map(({id,date,title})=>({
      key:'award-'+id, date, title, open:onTracker, label:null,
    })),
    ...reminders.map(({id,date,title,label})=>({
      key:'batch-'+id, date, title, open:()=>onOpenSaved('all'), label,
    })),
  ].sort((a,b)=>a.date.localeCompare(b.date))
  const upcomingPersonal=personalDates.filter(event=>event.confirmed&&!event.overdue)
  const weekDeadlineCount=upcomingPersonal.filter(event=>event.kind==='application'&&daysUntil(event.localDate)<=7).length
  const catalogueWeekCount=allEvents.filter(event=>daysUntil(event.date)<=7).length
  const nextPersonal=datedItems.find(event=>!event.overdue)
  const deadlineSummary=journeyPending||planPending?(en?'Application deadlines are still loading.':'正在读取申请截止时间。')
    :journeyFailed||plans.error?(en?'Application deadlines could not be fully read.':'部分申请截止时间未能读取。')
    :en?`${weekDeadlineCount} confirmed application ${weekDeadlineCount===1?'deadline':'deadlines'} this week.`:`本周有 ${weekDeadlineCount} 项已确认的申请截止时间。`
  const catalogueSummary=savedPending?(en?'Catalogue dates are still loading.':'正在读取目录日期。')
    :savedFailed?(en?'Saved catalogue dates could not be read.':'无法读取已收藏的目录日期。')
    :en?`${catalogueWeekCount} sourced catalogue ${catalogueWeekCount===1?'date':'dates'} this week.`:`本周有 ${catalogueWeekCount} 项有来源的目录日期。`
  const overdueDates=personalDates.filter(event=>event.confirmed&&event.overdue)
  const noDates=journey.status==='ready'&&!planPending&&!plans.error&&!savedPending&&!savedFailed
    &&personalDates.length===0&&!nextEvent
  const priority=homeRecommendation(journey.applications,plans.data??[],personalDates,day)
  const selected=journey.applications.find(app=>app.application_id===selectedApplicationId)
  const activeApp=selected??priority??journey.applications[0]??null
  const activeId=activeApp?.application_id??null
  useEffect(()=>{onActiveApplicationChange?.(activeId)},[activeId,onActiveApplicationChange])
  const activePlan=plans.data?.find(item=>item.application_id===activeId)
  const activeDeadlineConfirmed=confirmedDeadline(activeApp,activePlan)
  const requirements=activeApp?.requirements??[]
  const submissionView=homeSubmission(activeApp?.submission??null)
  const submitted=submissionView.complete
  const continueApp=priority?activeApp:null
  const continueAction=continueApp?homeNextAction(continueApp,activePlan,day):null
  const continueDate=personalDates.find(event=>event.applicationId===activeId&&event.confirmed)
  const other=priority&&priority.application_id!==activeId?priority:null
  const otherPlan=plans.data?.find(item=>item.application_id===other?.application_id)
  const otherAction=other&&(other.tasks.length||other.submission?.state==='outcome_unknown'
    ||(otherPlan&&otherPlan.version!==other.version)||personalDates.some(event=>event.applicationId===other.application_id))
    ?homeNextAction(other,otherPlan,day):null
  const counts=homeApplicationCounts(journey.applications)
  const comparisonCount=comparisons.data?.length??0
  const comparisonLabel=en?`${comparisonCount} saved funding ${comparisonCount===1?'comparison':'comparisons'}`:`已保存 ${comparisonCount} 份资助比较`
  const savedOptionCount=(saved.data?.length??0)+(universities.data?.length??0)+leads.saved.length+comparisonCount+programmeLinks+scholarshipLinks
  const overviewSavedPending=(sourceCounts.loading&&sourceCounts.data===null)||!leads.loaded||savedPending||(universities.loading&&universities.data===null)||(comparisons.loading&&comparisons.data===null)
  const overviewSavedFailed=sourceCounts.error||(leads.loaded&&!leads.writable)||savedFailed||universities.error||comparisons.error
  const savedNote=overviewSavedPending?(en?'Reading saved options…':'正在读取收藏…')
    :overviewSavedFailed?(en?'Saved options unavailable':'收藏未能读取'):null
  const readError=journeyFailed?(en?'Could not load your application progress.':'无法读取申请进展。')
    :comparisons.error?(en?'Could not read workspace comparisons.':'无法读取工作区比较。')
    :plans.error||savedFailed||universities.error||sourceCounts.error?(en?'Part of your workspace could not be read.':'部分工作区内容未能读取。'):null
  const staleCount=savedRows.filter(row=>row.stale).length

  // Facts come from the profile's own field list; evidence is counted separately.
  const fields=profile?.fields??null
  const values=profileFactValues(fields)
  const filledFacts=profileState==='ready'?factLabels.filter(([key])=>Boolean(values[key as keyof typeof values])):[]
  const factsDone=profileState==='ready'?filledFacts.length:0
  const factsMissing=profileState==='ready'?factLabels.length-filledFacts.length:null
  const evidence=profile?.documents?.length??0
  const documentCount=workspace.recordsLoaded&&!workspace.recordsReadError?workspace.documents.length:null
  const documentLabel=documentCount===null
    ?workspace.recordsReadError?(en?'Documents unavailable':'无法读取文档'):(en?'Loading documents…':'正在读取文档…')
    :en?`${documentCount} ${documentCount===1?'document':'documents'}`:`文档 ${documentCount} 份`
  const missingFacts=factLabels.filter(item=>!filledFacts.includes(item)).map(([,textEn,textZh])=>en?textEn:textZh)
  const gapsPhrase=pending?(en?'Reading your profile…':'正在读取资料…')
    :profileState==='error'?(en?'Profile could not be read':'资料未能读取')
      :factsMissing?(en?`${factsMissing} profile ${factsMissing===1?'fact':'facts'} still missing`:`还有 ${factsMissing} 项资料未填写`)
        :(en?'Every profile fact recorded':'资料已全部记录')
  const profileOpen=pending||profileState==='error'?null:(factsMissing??0)+(evidence?0:1)

  function explore(){if(onNavigate('探索'))startUniversityBrowse()}
  function refreshResults(){void saved.load();void universities.load()}

  const programmes=savedRows.filter(row=>row.kind==='programme')
  const savedProgrammeCount=programmes.length+programmeLinks
  const undatedProgrammes=programmeLinks+programmes.filter(row=>!row.deadlines.some(event=>event.event!=='funding_application'&&!cataloguePassed(event,now))).length
  const scholarshipCount=scholarshipLinks+savedRows.filter(row=>row.kind==='scholarship').length
  const fundingSummary=[
    scholarshipCount?(en?`${scholarshipCount} ${scholarshipCount===1?'award':'awards'} saved`:`已收藏 ${scholarshipCount} 个资助`):null,
    comparisonCount?comparisonLabel:null,
  ].filter(Boolean).join(' · ')
  const savedBreakdown=[
    universities.data?.length?(en?`${universities.data.length} ${universities.data.length===1?'university':'universities'}`:`${universities.data.length} 所大学`):null,
    leads.saved.length?(en?`${leads.saved.length} ${leads.saved.length===1?'lead':'leads'} in this browser`:`此浏览器中的 ${leads.saved.length} 条线索`):null,
  ].filter(Boolean).join(' · ')
  const preparationSummary=[
    counts.preparing?(en?`${counts.preparing} preparing`:`${counts.preparing} 份准备中`):null,
    counts.waiting?(en?`${counts.waiting} waiting`:`${counts.waiting} 份等待中`):null,
  ].filter(Boolean).join(' · ')
  const submissionViews=journey.applications.map(a=>homeSubmission(a.submission))
  const receiptCount=submissionViews.filter(view=>view.receipt).length
  const reportCount=submissionViews.filter(view=>view.reported).length
  const budgetText=fields?.budget?.amount.trim()?formatValue(fields.budget):null

  const activeIndex=activeApp?(activeApp.tasks[0]?.kind==='requirement' ? 2 : drawnIndex[activeApp.stage]):savedProgrammeCount>0?(profileOpen?1:2):0

  // Completion is read from each step's own values, never from route position.
  const complete:Record<StopKey,boolean>={
    choose:programmes.length>0||journey.ongoing.length>0,
    profile:profileState==='ready'&&factsMissing===0&&evidence>0,
    plan:activeDeadlineConfirmed&&activePlan?.blocker_count===0&&requirements.length>0&&requirements.every(item=>item.complete),
    write:false,
    funding:false,
    submit:submitted&&!activeApp?.tasks.length&&!overdueDates.some(event=>event.applicationId===activeApp?.application_id),
  }
  const stateOf=(index:number):StopState=>{
    const key=stopOrder[index]
    if(key==='write'||key==='funding') return 'untracked'
    if(journeyPending||journeyFailed) return 'upcoming'
    if(complete[key]) return 'done'
    if(key==='submit'&&!journey.ongoing.length) return 'upcoming'
    return index===activeIndex?'active':'upcoming'
  }
  const stateLabel=(state:StopState)=>state==='untracked'?(en?'Not assessed here':'此处未评估'):state==='done'?(en?'Complete':'已完成'):state==='active'?(en?'In progress':'进行中'):(en?'Upcoming':'待开始')

  const stopStatus:Record<StopKey,string>={
    choose:savedNote??readNote??(journey.ongoing.length&&!savedProgrammeCount
      ? (en?'Application started':'已开始申请') : savedProgrammeCount?(en?`${savedProgrammeCount} saved${undatedProgrammes?` · ${undatedProgrammes} without a date`:''}`:`已收藏 ${savedProgrammeCount} 个${undatedProgrammes?` · ${undatedProgrammes} 个无日期`:''}`):(savedOptionCount?(en?'No programmes bookmarked':'暂无收藏项目'):(en?'Nothing saved yet':'尚未收藏'))),
    profile:readNote??(factsMissing
      ?(en?`${factsMissing} ${factsMissing===1?'fact':'facts'} missing`:`还差 ${factsMissing} 项资料`)
      :evidence?(en?'Complete':'已完成'):(en?'Add evidence':'添加佐证材料')),
    plan:readNote??(preparationSummary||(savedProgrammeCount?(en?'Check requirements to start':'先核对申请条件'):(en?'Choose a programme to start':'选择项目后开始'))),
    write:en?'View drafts':'查看文稿',
    funding:savedNote??readNote??(fundingSummary||(en?'None saved':'暂无收藏')),
    submit:journeyPending||journeyFailed?readNote??'':activeApp?submissionView.label:(en?'Start an application first':'请先创建申请'),
  }

  const headline:Record<StopKey,string>={
    choose:fundingSummary&&!savedNote&&!savedProgrammeCount&&!savedBreakdown?(en?'Review saved funding':'查看已收藏的资助')
      :savedOptionCount||savedNote?(en?'Review your shortlist':'查看候选清单'):(en?'Find your first programme':'寻找第一个申请项目'),
    profile:en?'Complete your profile':'完善个人资料',
    plan:en?'Plan your applications':'规划申请',
    write:en?'Work on your statement':'撰写申请文书',
    funding:en?'Check scholarship eligibility':'核对奖学金资格',
    submit:en?'Track your applications':'跟进申请',
  }

  const heroBody:Record<StopKey,string>={
    choose:savedNote??readNote??(!savedProgrammeCount&&savedOptionCount
      ?savedBreakdown
      :savedProgrammeCount
      ?(undatedProgrammes
        ?(en?`Missing verified deadlines for ${undatedProgrammes} of ${savedProgrammeCount} saved ${savedProgrammeCount===1?'programme':'programmes'}.`:`已收藏的 ${savedProgrammeCount} 个项目中有 ${undatedProgrammes} 个尚无已核对的截止日期。`)
        :(en?'All saved programmes have verified deadlines.':'所有收藏项目均有已核对的截止日期。'))
      :(en?'Save programmes to compare fees, deadlines and requirements.':'收藏项目，比较费用、截止日期和申请要求。')),
    profile:readNote??(en
      ?`${gapsPhrase}${missingFacts.length?`: ${missingFacts.slice(0,3).join(', ')}${missingFacts.length>3?` and ${missingFacts.length-3} more`:''}`:''}.`
      :`${gapsPhrase}${missingFacts.length?`：${missingFacts.slice(0,3).join('、')}${missingFacts.length>3?` 等 ${missingFacts.length} 项`:''}`:''}。`),
    plan:readNote??(journey.applications.length
      ?(en?'Review requirements and deadlines for each application.':'逐一核对申请要求和截止日期。')
      :savedProgrammeCount?(en?'Open a saved course and check its requirements. Use the official page for a link-only course.':'打开已收藏的项目核对申请要求。若只收藏了链接，请到官网查看。')
      :(en?'Choose a programme in Explore and review its requirements to start a plan.':'在探索页选择项目，查看申请要求并开始规划。')),
    write:en?'Open Writing to edit drafts and compare saved versions.':'前往写作页编辑文稿，比较已保存的版本。',
    funding:savedNote??readNote??(en
      ?(budgetText?`Your stated budget is ${budgetText}. ${scholarshipCount?`${scholarshipCount} ${scholarshipCount===1?'award is':'awards are'} saved.`:'No award is saved yet.'}`:'No budget is recorded, so affordability cannot be checked.')
      :(budgetText?`你填写的预算是 ${budgetText}。${scholarshipCount?`已收藏 ${scholarshipCount} 个资助。`:'还没有收藏资助。'}`:'尚未记录预算，因此无法核对负担能力。')),
    submit:readNote??(journey.applications.length
      ?(en?`${receiptCount} institution ${receiptCount===1?'receipt':'receipts'} entered by applicant · ${reportCount} applicant-reported ${reportCount===1?'submission':'submissions'}. ${submissionView.detail}`
        :`你已录入 ${receiptCount} 份学校回执，记录了 ${reportCount} 次提交。${submissionView.detail}`)
      :(en?'Create an application first. Nothing is sent from this page.':'请先创建申请。本页不会发送任何内容。')),
  }

  function phaseItems(key:StopKey):PhaseItem[]{
    if(key==='choose') return [
      {label:en?'Save a first programme':'收藏第一个项目',state:savedProgrammeCount?'done':'now'},
      {label:en?'Keep three on the shortlist':'清单保持三个项目',state:savedProgrammeCount>=3?'done':savedProgrammeCount?'now':'todo'},
      {label:en?'Check verified closing dates':'核对截止日期',state:savedProgrammeCount?(undatedProgrammes?'now':'done'):'todo',
        hint:undatedProgrammes?(en?`${undatedProgrammes} without a verified date`:`${undatedProgrammes} 个没有已核对日期`):undefined},
    ]
    if(key==='profile'){
      const openIndex=factLabels.findIndex(item=>!filledFacts.includes(item))
      const items:PhaseItem[]=factLabels.map(([,labelEn,zh],index)=>({
        label:en?labelEn:zh,
        state:filledFacts.includes(factLabels[index])?'done':index===openIndex?'now':'todo',
      }))
      items.push({label:en?'Transcript or other evidence':'成绩单或其他佐证',state:evidence?'done':'todo',hint:evidence?(en?`${evidence} ${evidence===1?'document':'documents'} linked`:`已关联 ${evidence} 份文档`):undefined})
      return items
    }
    if(key==='plan'&&activeApp&&requirements.length) return [...requirements]
      .sort((a,b)=>Number(a.complete)-Number(b.complete))
      .map((item,index):PhaseItem=>({label:item.text,state:item.complete?'done':index===0?'now':'todo'}))
    if(key==='plan') return [
      {label:en?'Create an application':'创建一份申请',state:journey.applications.length?'done':'now'},
      {label:en?'Record each deadline':'记录每个截止日期',state:activeDeadlineConfirmed?'done':journey.applications.length?'now':'locked'},
      {label:en?'Open the requirements checklist':'打开要求清单',state:activeApp?.requirements.length?'done':journey.applications.length?'now':'locked'},
    ]
    if(key==='funding') return [
      {label:en?'Save an award worth checking':'收藏值得核对的资助',state:scholarshipCount?'done':'now'},
      {label:en?'Compare it with your budget':'与预算对照',state:'todo',hint:budgetText?undefined:(en?'No budget recorded yet':'尚未记录预算')},
    ]
    if(key==='submit') return [
      {label:en?'Create an application first':'先创建一份申请',state:journey.applications.length?'done':'locked'},
      {label:submissionView.label,hint:submissionView.detail,state:submitted?'done':journey.applications.length?'now':'locked'},
    ]
    return [{label:en?'Drafts are kept in Writing':'文稿保存在写作页',hint:en?'This page does not count drafts':'本页不统计文稿数量',state:'todo'}]
  }

  function phaseFor(key:StopKey){
    const items=phaseItems(key)
    const done=items.filter(item=>item.state==='done').length
    const pendingCount=pending||readFailed
    const cta:Record<StopKey,{label:string;run:()=>unknown}>={
      choose:{label:savedOptionCount||savedNote?(en?'Open Saved':'打开收藏'):(en?'Explore programmes':'探索项目'),run:()=>savedOptionCount||savedNote?onOpenSaved('all'):explore()},
      profile:{label:en?'Continue this step':'继续这一步',run:()=>onNavigate('我的资料')},
      plan:{label:activeApp?(en?'Open the application':'打开申请'):savedProgrammeCount?(en?'Open saved courses':'打开收藏的项目'):(en?'Open explore':'去探索'),run:()=>activeApp?onOpenAction(activeApp.application_id):savedProgrammeCount?onOpenSaved('programme'):explore()},
      write:{label:en?'Open writing':'打开写作',run:()=>onNavigate('写作')},
      funding:{label:en?'Browse funding':'浏览资助',run:()=>onOpenFunding()},
      submit:{label:activeApp?submissionView.action:(en?'See what is required':'查看所需材料'),run:()=>activeApp?onOpenAction(activeApp.application_id):explore()},
    }
    const note:Record<StopKey,string>={
      choose:en?'Choose a programme to start a plan. You can add profile details as needed.':'选择项目后即可规划。需要时再补充个人资料。',
      profile:en?'Check your details before using them in an application.':'后续每一步都读取这些资料。',
      plan:en?'Each application keeps its own requirements; nothing is shared between them.':'每份申请各自记录要求，互不共享。',
      write:en?'Documents also has shortcuts to your saved drafts.':'你也可以从文档页打开已保存的文稿。',
      funding:budgetText?(en?`Your stated budget is ${budgetText}.`:`你填写的预算是 ${budgetText}。`):(en?'No budget recorded yet, so affordability cannot be checked.':'尚未记录预算，无法核对负担能力。'),
      submit:journey.applications.length?(en?'Nothing is submitted from this page.':'本页不会提交任何内容。'):(en?'Create an application to unlock this step.':'创建申请后即可开始这一步。'),
    }
    return {
      items: pendingCount?[{label:readNote??'',state:'todo' as const}]:items,
      done: pendingCount?0:done,
      bar: pendingCount||key==='write'||key==='funding'||!items.length?0:Math.round((done/items.length)*100),
      count: pendingCount?'—':key==='write'||key==='funding'?(en?'Not assessed':'未评估'):(en?`${done} of ${items.length}`:`${done} / ${items.length}`),
      cta:cta[key],
      note:note[key],
    }
  }

  const displayKey:StopKey=picked??stopOrder[activeIndex]
  const displayIndex=stopOrder.indexOf(displayKey)
  const phase=phaseFor(displayKey)
  const planKey=displayKey==='plan'&&activeApp&&phase.items.length>6
    ?`${activeApp.application_id}:${activeApp.version}`:null
  const visibleItems=planKey&&expandedPlan!==planKey?phase.items.slice(0,6):phase.items

  const dateLine=today?new Intl.DateTimeFormat(en?'en-GB':'zh-CN',{weekday:'long',day:'numeric',month:'long'}).format(today):''
  const applicationsRef=useRef<HTMLElement>(null)
  const datesRef=useRef<HTMLElement>(null)
  const comparisonDatesRef = useRef<HTMLElement>(null)
  const hasComparisonDate = comparisons.data?.some(item => item.route.deadline || item.award?.deadline
    || item.estimate.prerequisite || item.estimate.deposit)
  const showComparisonDates = noDates && !checks.length && !comparisons.error && hasComparisonDate
  const upcomingCheck=checks[0]?.date
  const checkFirst=upcomingCheck&&(!nextPersonal||upcomingCheck<nextPersonal.localDate)
  const dateSummary=overdueDates.length
    ? (en?`${overdueDates.length} overdue`:`${overdueDates.length} 项逾期`)
    : checkFirst ? (en?`Personal check · ${longDate(upcomingCheck)}`:`个人核对 · ${longDate(upcomingCheck)}`)
    : showComparisonDates ? (en?'Check comparison dates':'核对比较日期')
    : noDates && !overviewSavedPending && !overviewSavedFailed ? (en?'No application deadlines':'暂无申请截止日期')
    : nextPersonal&&!nextPersonal.confirmed ? (en?`Verify date · ${longDate(nextPersonal.localDate)}`:`待核实日期 · ${longDate(nextPersonal.localDate)}`)
    : nextPersonal ? (en?`Next date · ${longDate(nextPersonal.localDate)}`:`下一日期 · ${longDate(nextPersonal.localDate)}`)
    : (en?'Check dates':'查看日期')
  const showingAction=!picked&&continueApp&&continueAction&&!journeyPending&&!journeyFailed
  const intake=showingAction?null:activeApp?activeApp.target.intake:values.intake_goal
  const finishedOnly=journey.status==='ready'&&journey.applications.length>0&&!journey.ongoing.length
  const heroCta=finishedOnly&&!picked
    ?{label:en?'Explore programmes':'探索项目',run:explore}
    :continueApp&&!picked
    ?{label:continueApp.closed?(en?'View result':'查看结果'):(en?'Continue my application':'继续申请'),run:()=>onOpenAction(continueApp.application_id,continueAction?.requirementId)}
    :phase.cta

  const heroDescription=finishedOnly&&!picked
    ?(en?'Your results are below. You can start another application.':'结果保留在下方。你可以开始新的申请。')
    :showingAction?continueAction.reason:heroBody[displayKey]
  const opensSaved=displayKey==='choose'&&savedOptionCount>0&&(picked||(!finishedOnly&&!continueApp))

  const welcome=journey.status==='ready'&&!journey.applications.length&&profileState==='ready'&&!factsDone&&!picked&&!savedOptionCount&&!overviewSavedPending&&!overviewSavedFailed&&introduction
  const tour=useQuickTour(false,tourRequested,onTourOpened)
  return <div className={styles.home}>
    <header className={styles.head}>
      <div className={styles.headCopy}>
        <h1 ref={homeHeading} tabIndex={-1}>{en?'My roadmap':'我的路线图'}</h1>
      </div>
      <div className={styles.date}><span>{dateLine}</span>
        {staleCount>0?<button className={styles.refresh} onClick={refreshResults}>{en?`Refresh ${staleCount} ${staleCount===1?'result':'results'}`:`刷新 ${staleCount} 条结果`}</button>:null}
      </div>
        <div className={styles.summary}>
          {!welcome&&<button className={styles.quiet} onClick={()=>{setChecklistOpen(true);phaseRef.current?.scrollIntoView({block:'center'});phaseRef.current?.focus({preventScroll:true})}}>
            {en?`${checklistLabels[displayKey][0]} checklist`:`${checklistLabels[displayKey][1]}清单`}
          </button>}
          {!welcome&&<>
          {journey.status==='ready'&&journey.applications.length>0&&<>
            <button onClick={()=>{
              applicationsRef.current?.scrollIntoView({block:'start'})
              applicationsRef.current?.focus({preventScroll:true})
            }}>{en?`${journey.applications.length} ${journey.applications.length===1?'application':'applications'}`:`${journey.applications.length} 份申请`}</button>
          </>}
          <button data-alert={overdueDates.length>0||nextPersonal?.confirmed===false} onClick={()=>{
            const target = showComparisonDates ? comparisonDatesRef.current : datesRef.current
            target?.scrollIntoView({block:'center'})
            target?.focus({preventScroll:true})
          }}>{dateSummary} <ArrowRight size={12} aria-hidden="true"/></button>
          </>}
        </div>
    </header>

    {tour.visible&&<QuickTour key={tour.revision} english={en} onClose={()=>{tour.dismiss();(tourReturnTo.current?.getClientRects().length?tourReturnTo.current:homeHeading.current)?.focus()}}/>}

    {readError&&<div role="alert" className={styles.card}>
      <p>{readError} {en?'The next action or deadline list may be incomplete.':'下一步建议或截止日期列表可能不完整。'}</p>
      <button className={styles.ghost} onClick={()=>{
        if(journeyFailed)journey.refresh()
        if(plans.error)void plans.load()
        if(savedFailed)void saved.load()
        if(universities.error)void universities.load()
        if(comparisons.error)void comparisons.load()
        if(sourceCounts.error)void sourceCounts.load()
      }}>{en?'Try again':'重试'}</button>
    </div>}


    <div className={styles.grid}>
      {welcome&&<div className={styles.starters}>{welcome}</div>}
      {!welcome&&<section ref={heroRef} className={styles.hero} aria-labelledby="home-hero-title">
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{picked?(en?'Milestone':'里程碑'):(en?'Your next step':'下一步')}{!picked&&continueApp?null:` · 0${displayIndex+1} ${en?'of 06':'/ 06'}`}</p>
          <h2 id="home-hero-title">{!picked&&journeyFailed?(en?'Your next step is unknown until progress can be read.':'读取申请进展后才能确定下一步。'):!picked&&journeyPending?(en?'Reading your application progress…':'正在读取申请进展…'):!picked&&finishedOnly?(en?'Explore your next options':'探索下一步选择'):!picked&&continueAction?continueAction.text:headline[displayKey]}</h2>
          {(heroDescription||(showingAction&&continueDate))&&<p className={styles.heroBody}>{heroDescription}
            {showingAction&&continueDate&&<>
              {heroDescription&&' · '}{continueDate.kind==='follow_up'?(en?'Follow-up':'跟进'):(en?'Application deadline':'申请截止')} {longDate(continueDate.date)}
              {continueDate.timezone&&` (${continueDate.timezone})`}
            </>}
          </p>}
          {showingAction&&<p className={styles.context}>
            {applicationLabel(continueApp.target,continueApp.application_kind,continueApp.scholarship_name)}
          </p>}
          <div className={styles.heroActions}>
            <button className={styles.primary} onClick={()=>heroCta.run()}>{heroCta.label}<ArrowRight size={15} aria-hidden="true"/></button>
          </div>
          {other&&otherAction&&<button type="button" className={styles.quiet}
            onClick={()=>onOpenAction(other.application_id,otherAction.requirementId)}>
            {en?'Also check':'另需核对'} · {applicationLabel(other.target,other.application_kind,other.scholarship_name)} · {otherAction.text}
            <ArrowRight size={14} aria-hidden="true"/>
          </button>}
        </div>
        <div className={styles.heroArt}>
          <div className={styles.plate}><img src="/ember/window.webp" alt=""/></div>
          {intake&&<span className={styles.caption}>{intake}</span>}
        </div>
      </section>}


      <section className={styles.journey} aria-label={en?'Your route':'申请路线'}>
        <div className={styles.journeyHead}>
          <h2>{en?'Application progress':'申请进度'}</h2>
          <div className={styles.journeyMeta}>
            {journey.applications.length>1?<label className={styles.activeApp}>
              <select aria-label={en?'Active application':'当前申请'} aria-describedby="roadmap-target" value={activeApp?.application_id??''} onChange={event=>onSelectApplication(event.target.value)}>
                {journey.applications.map(a=><option key={a.application_id} value={a.application_id}>{applicationLabel(a.target,a.application_kind,a.scholarship_name)}</option>)}
              </select>
            </label>:<p>{welcome||overviewSavedPending||overviewSavedFailed?(en?'6 milestones':'6 个里程碑'):
              en?`6 milestones · ${savedOptionCount} saved`:`6 个里程碑 · 已收藏 ${savedOptionCount} 个`}</p>}
          </div>
        </div>
        {activeApp&&journey.applications.length>1&&<p id="roadmap-target" className={styles.roadmapTarget}>
          {applicationLabel(activeApp.target,activeApp.application_kind,activeApp.scholarship_name)}
        </p>}
        {comparisonCount>0&&!opensSaved&&!comparisons.error&&<button type="button" className={styles.quiet} onClick={()=>onOpenSaved('all')}>
          {en?`Review saved comparisons · ${comparisonCount}`:`查看已保存的比较 · ${comparisonCount}`}
        </button>}
        {leads.message&&<p role="status">{leads.message}</p>}
        {leads.saved.length>0&&<button type="button" className={styles.quiet} onClick={()=>onOpenSaved('all')}>
          {en?`Funding leads in this browser only · ${leads.saved.length}`:`仅此浏览器保存的资助线索 · ${leads.saved.length}`}
        </button>}
        <div className={styles.path}>
          <ol className={styles.pathList} role="list">
            {stopOrder.map((key,index)=>{
              const state=stateOf(index)
              const current=key===displayKey
              const title=en?stopTitle[key][0]:stopTitle[key][1]
              return <li key={key} className={styles.stop} data-state={state} aria-current={current?'step':undefined}>
                <button type="button" className={styles.stopSelect} aria-pressed={current} onClick={event=>{
                  selectedStopAnchor.current={element:event.currentTarget,top:event.currentTarget.getBoundingClientRect().top}
                  setPicked(picked===key?null:key);setChecklistOpen(true)
                }}>
                  <span className={styles.scene} aria-hidden="true">
                    <img src={`/illustrations/${stopArt[key].scene}.webp`} alt="" style={{objectPosition:stopArt[key].position}}/>
                    <span className={styles.node}>{state==='done'?<Check size={14}/>:state==='active'?<i/>:`0${index+1}`}</span>
                  </span>
                  <span className={state==='untracked'?'sr-only':styles.kicker}>{stateLabel(state)}</span>
                  <span className={styles.stopTitle}>{title}</span>
                  {!welcome&&<span className={styles.status}><span className={styles.pip} aria-hidden="true"/>{stopStatus[key]}</span>}
                </button>
              </li>
            })}
          </ol>
        </div>
      </section>

      {welcome?<p className={styles.welcomeHint}>{en?'Choose a starting point above, or open a milestone to see what is involved.':'选择上方的起点，或打开里程碑了解所需步骤。'}</p>:<aside className={styles.rail} aria-label={en?'Milestone detail':'里程碑详情'}>
        <section ref={phaseRef} tabIndex={-1} className={styles.phase} aria-live="polite" aria-label={en?'Current step checklist':'当前步骤清单'}>
          <details open={checklistOpen} onToggle={event=>setChecklistOpen(event.currentTarget.open)}>
          <summary className={styles.phaseTop}>
            <div>
              <p className={styles.eyebrow}>{en?'Phase':'阶段'} 0{displayIndex+1}</p>
              <h2 className={styles.phaseTitle}>{en?stopTitle[displayKey][0]:stopTitle[displayKey][1]}</h2>
            </div>
            <span className={styles.phaseDisclosure}>
              <span className={styles.count}>{phase.count}</span>
              <span className={styles.disclosureLabel}>{checklistOpen
                ?(en?'Hide checklist':'收起清单')
                :en?`Show ${phase.items.length} ${phase.items.length===1?'requirement':'requirements'}`:`查看 ${phase.items.length} 项要求`}
                <ChevronDown size={16} aria-hidden="true"/>
              </span>
            </span>
          </summary>
          <div className={styles.track} role="img" aria-label={`${phase.bar}%`}><i style={{width:`${phase.bar}%`}}/></div>
          <ul className={styles.phaseList} role="list">
            {visibleItems.map((item,index)=><li key={`${index}:${item.label}`} data-state={item.state}>
              <span className={styles.bx} aria-hidden="true">
                {item.state==='done'?<Check size={10}/>:item.state==='now'?<i/>:item.state==='locked'?<Lock size={9}/>:null}
              </span>
              <span>{item.label}{item.hint?<><br/><span className={styles.hint}>{item.hint}</span></>:null}</span>
            </li>)}
          </ul>
          {planKey&&<button type="button" className={styles.quiet} aria-expanded={expandedPlan===planKey}
            onClick={()=>setExpandedPlan(expandedPlan===planKey?null:planKey)}>
            {expandedPlan===planKey?(en?'Show fewer':'收起'):(en?`Show all ${phase.items.length} requirements`:`查看全部 ${phase.items.length} 项要求`)}
          </button>}
          <p className={styles.note}>{phase.note}</p>
          <button className={styles.primaryWide} onClick={()=>phase.cta.run()}>{phase.cta.label}</button>
          </details>
        </section>

        <section className={styles.card} aria-labelledby="home-knowledge-title">
          <div className={styles.cardTop}>
            <h2 id="home-knowledge-title" className={styles.cardTitle}>{en?'Knowledge library':'资料库'}</h2>
            <svg className={styles.shelf} viewBox="0 0 56 56" aria-hidden="true">
              <rect x="7" y="34" width="42" height="3" rx="1" fill="#C9D0B7"/>
              <rect x="11" y="20" width="7" height="14" rx="1" fill="#8B9678"/>
              <rect x="19.5" y="15" width="8" height="19" rx="1" fill="#5C6B4B"/>
              <rect x="29" y="23" width="6.5" height="11" rx="1" fill="#B98C4E"/>
              <rect x="37" y="18" width="6" height="16" rx="1" fill="#D9D2BF"/>
              <rect x="19.5" y="17.5" width="8" height="1.6" fill="#EDEFE1" opacity=".7"/>
              <rect x="37" y="20.5" width="6" height="1.6" fill="#B9B29E" opacity=".7"/>
              <path d="M12 41h30" stroke="#B5BCA2" strokeWidth="1.4"/>
            </svg>
          </div>
          <p className={styles.kFine}>
            {profileState==='loading'?(en?'Reading your profile…':'正在读取资料…')
              :profileState==='error'?(en?'Profile unavailable':'无法读取资料')
              :en?`${factsDone} of ${factLabels.length} facts`:`${factsDone}/${factLabels.length} 项资料`}
            {' · '}{documentLabel}
          </p>
          <div className={styles.kActions}>
            <button className={styles.ghost} onClick={()=>onNavigate('我的资料')}>{en?'View profile':'查看资料'}</button>
            <button className={styles.ghost} onClick={()=>activeApp?onOpenDocuments(activeApp.application_id):onNavigate('文档')}>{en?'Documents':'文档'}</button>
          </div>
        </section>

        <section className={styles.wren}>
          <div className={styles.wrenWho}><CompanionArt/><b>{en?'Wren':'小渡'}</b></div>
          <button className={styles.ask} onClick={()=>onAsk(en ? `What should I check next for “${stopTitle[displayKey][0]}”?` : `关于“${stopTitle[displayKey][1]}”，我下一步需要核对什么？`)}>{en?'Ask about this step':'问问这一步'}<ArrowRight size={14} aria-hidden="true"/></button>
        </section>
      </aside>}
    </div>

    {journey.status==='ready'&&journey.applications.length>0&&<section ref={applicationsRef} tabIndex={-1} className={styles.applications} aria-label={en?'Application overview':'申请概览'}>
      <div className={styles.applicationHeading}>
        <h2>{en?'Your applications':'你的申请'}</h2>
        <button className={styles.quiet} onClick={explore}>{en?'Keep exploring':'继续探索'}<ArrowRight size={13} aria-hidden="true"/></button>
      </div>
      <p className={styles.applicationCounts}>{en?`${counts.admissions} ongoing ${counts.admissions===1?'admission':'admissions'} · ${counts.funding} funding ${counts.funding===1?'application':'applications'}`:`${counts.admissions} 份进行中的入学申请 · ${counts.funding} 份资助申请`}{' · '}{overviewSavedPending?(en?'Saved options loading':'正在读取收藏'):overviewSavedFailed?(en?'Saved options unavailable':'收藏未能读取'):(en?`${savedOptionCount} saved ${savedOptionCount===1?'option':'options'}`:`${savedOptionCount} 个收藏选项`)}</p>
      <ul className={styles.applicationCards}>{journey.applications.map(app=>{
        const action=homeNextAction(app,(plans.data??[]).find(item=>item.application_id===app.application_id),day)
        return <li key={app.application_id} data-selected={app.application_id===activeApp?.application_id}>
          <p className={styles.applicationState}>{app.application_kind==='scholarship'?(en?'Funding':'资助'):(en?'Admission':'入学')}{' · '}{homeApplicationState(app,en)}</p>
          <button className={styles.applicationName} onClick={()=>onOpenAction(app.application_id,action.requirementId)}>{applicationLabel(app.target,app.application_kind,app.scholarship_name)}<ArrowRight size={14} aria-hidden="true"/></button>
          <p>{homeSubmission(app.submission).label}</p>
          {app.submission?.state==='outcome_unknown'&&app.applicant_reported&&
            <p>{en?'Your submission report is saved. The uncertain attempt still needs checking.':'已保存你的提交记录。仍需核实结果不明的操作。'}</p>}
          {(!showingAction||app.application_id!==activeId)&&(!otherAction||app.application_id!==other?.application_id)&&<p>{action.text}</p>}
          {journey.applications.length>1&&<button className={styles.quiet} aria-pressed={app.application_id===activeApp?.application_id} onClick={()=>onSelectApplication(app.application_id)}>{en?'Show roadmap':'查看路线图'}</button>}
        </li>
      })}</ul>
    </section>}

    <section ref={datesRef} tabIndex={-1} className={styles.attention} aria-label={en?'Application attention and dates':'申请提醒和日期'}>
      <div>
        <h2><CalendarDays size={18} aria-hidden="true"/>{en?'Deadlines and follow-ups':'截止日期与跟进'}</h2>
        {datedItems.length>0&&<ul className={styles.attentionList}>{datedItems.map(event=>{
          const title=event.kind==='follow_up'?(en?'Personal follow-up':'个人跟进')
            :event.confirmed?(en?'Confirmed application deadline':'已确认的申请截止时间'):(en?'Application date needs source review':'需核对申请日期来源')
          const recorded = event.recordedAt && sourceTime(event.recordedAt, event.timezone)
          return <li key={`${event.applicationId}:${event.kind}`}>
            <button onClick={()=>event.kind==='follow_up'?onOpenAction(event.applicationId):onDeadline(event.applicationId)}>
              <span>{event.name}<span className={styles.detail} data-alert={event.overdue||!event.confirmed}>{title} · {longDate(event.date)}{recorded && <time dateTime={recorded.date + 'T' + recorded.time}> · {recorded.time} ({recorded.zone})</time>}
              {event.overdue&&(en?' · Overdue':' · 已逾期')}</span></span>
              <ArrowRight size={16} aria-hidden="true"/>
            </button>
          </li>
        })}</ul>}
        {noDates?<p>{en?'No application deadlines or follow-ups recorded.':'暂无申请截止日期或跟进记录。'}</p>
          :(journeyPending||journeyFailed||planPending||plans.error||savedPending||savedFailed
            ||datedItems.some(event=>event.kind==='application'&&event.confirmed)||catalogueWeekCount>0)&&<p>{deadlineSummary} {catalogueSummary}</p>}
        {nextEvent&&<p>{en?'Catalogue dates are separate from your application deadlines.':'目录日期和个人申请截止日期分开显示。'}</p>}
      </div>
      {awardChecks.error&&<p role="alert">{en?'Could not load award checks.':'无法读取奖学金核对日期。'}{' '}
        <button type="button" onClick={()=>void awardChecks.retry()}>{en?'Retry':'重试'}</button></p>}
      {checks.length>0&&<div>
        <h2>{en?'Personal checks in this browser':'本浏览器中的个人核对日期'}</h2>
        <ul className={styles.attentionList}>{checks.map(({key, title, date, open, label})=><li key={key}>
          <button type="button" onClick={open}>
            <span>{title}<span className={styles.detail} data-alert={date<=day}>
              {label ?? <>{checkDateStatus(date,day)} · <time dateTime={date}>{date}</time></>}
            </span></span><ArrowRight size={16} aria-hidden="true"/>
          </button>
        </li>)}</ul>
        {awardChecks.items.length>0&&<button type="button" className="outline-button" onClick={onTracker}>{en?'Open tracker':'打开跟踪'}</button>}
        {reminders.length>0&&<button type="button" className="outline-button" onClick={()=>onOpenSaved('all')}>{en?'Review reminders in Saved':'在收藏中查看提醒'}</button>}
      </div>}
    </section>

    <HomeComparisonChecks sectionRef={comparisonDatesRef} items={comparisons.data??[]} when={now} onReview={()=>onOpenSaved('all')} className={styles.attention}/>
    <DeviceLeadChecks className={styles.attention} saved={leads.saved} today={now} onReview={()=>onOpenSaved('all')}/>

    {(nextEvent||factsDone||scholarshipCount||staleCount)?<p className={styles.fine}>
      {nextEvent&&<>{nextEvent.event==='funding_application'||nextEvent.row.kind==='scholarship'?(en?'Funding deadline':'资助申请截止日'):(en?'Admission deadline':'入学申请截止日')}
        {' · '}{label(nextEvent.row.name)} · {nextEvent.date} {nextEvent.time} {nextEvent.timezone||(en?'Time zone unverified':'时区未核实')}{nextEvent.row.stale&&(en?' · Recheck the source':' · 请重新核对来源')}{' '}</>}
      {scholarshipCount>0&&(en?'Saved awards do not confirm eligibility or funding. ':'收藏奖项不代表符合资格或已获得资助。')}
      {staleCount?(en?`${staleCount} saved ${staleCount===1?'record is':'records are'} stale.`:`${staleCount} 条收藏已过期。`):''}
    </p>:null}
  </div>
}
