'use client'

import * as responses from '@/lib/response-schemas'

import type {ChapterId} from './guide-chapters'
import {ArrowRight,BookOpen,CalendarDays,Check,ChevronRight,Compass,FileText,FolderOpen,GraduationCap,NotebookPen,UserRound,Wallet,type LucideIcon} from 'lucide-react'
import CompanionArt from './companion-art'
import {QuickTour,useQuickTour} from './first-visit-tour'
import {useEffect,useRef,useState,type ReactNode} from 'react'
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
type PhaseItem = {
  label: string
  hint?: string
  state?: 'done' | 'now' | 'todo'
  icon: LucideIcon
  run: () => void
}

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
  choose:['Programmes','选择项目'],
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

export default function PenHome({awaitingRecords,onGuide,onBudget,tourRequested,onTourOpened,introduction,workspace,journey,selectedApplicationId,onNavigate,onSelectApplication,onOpenAction,onDeadline,onPlan,onTracker,onActiveApplicationChange,onOpenDocuments,onOpenSaved,onOpenFunding,onAsk}:{
  awaitingRecords?:boolean
  onGuide:(chapter:ChapterId)=>void
  onBudget:()=>void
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
  const [profileAttempt,retryProfile]=useState(0)
  const [expandedPlan,setExpandedPlan]=useState<string|null>(null)
  const phaseRef=useRef<HTMLElement|null>(null)
  const homeHeading=useRef<HTMLHeadingElement>(null)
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
  },[workspace.connection?.mode,profileAttempt])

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
  const deadlineSummary=journeyFailed||plans.error||!weekDeadlineCount?'':en?`${weekDeadlineCount} confirmed application ${weekDeadlineCount===1?'deadline':'deadlines'} this week.`:`本周有 ${weekDeadlineCount} 项已确认的申请截止时间。`
  const catalogueSummary=savedFailed||!catalogueWeekCount?'':en?`${catalogueWeekCount} sourced catalogue ${catalogueWeekCount===1?'date':'dates'} this week.`:`本周有 ${catalogueWeekCount} 项有来源的目录日期。`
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
  const applicationCounts=[
    counts.admissions?(en?`${counts.admissions} ongoing ${counts.admissions===1?'admission':'admissions'}`:`${counts.admissions} 份进行中的入学申请`):null,
    counts.funding?(en?`${counts.funding} funding ${counts.funding===1?'application':'applications'}`:`${counts.funding} 份资助申请`):null,
    savedNote??(savedOptionCount?(en?`${savedOptionCount} saved ${savedOptionCount===1?'option':'options'}`:`${savedOptionCount} 个收藏选项`):null),
  ].filter(Boolean).join(' · ')
  const readError=profileState==='error'?(en?'Profile unavailable':'资料未能读取'):journeyFailed?(en?'Could not load your application progress.':'无法读取申请进展。')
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
    :!documentCount?'':en?`${documentCount} ${documentCount===1?'document':'documents'}`:`文档 ${documentCount} 份`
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
    if(!activeApp&&!savedProgrammeCount) return 'upcoming'
    if(key==='submit'&&!journey.ongoing.length) return 'upcoming'
    return index===activeIndex?'active':'upcoming'
  }
  const stateLabel=(state:StopState)=>state==='untracked'?(en?'Not assessed here':'此处未评估'):state==='done'?(en?'Complete':'已完成'):state==='active'?(en?'In progress':'进行中'):(en?'Upcoming':'待开始')

  const stopStatus:Partial<Record<StopKey,string>>={
    choose:savedNote??(savedProgrammeCount?(en?`${savedProgrammeCount} saved${undatedProgrammes?` · ${undatedProgrammes} without a date`:''}`:`已收藏 ${savedProgrammeCount} 个${undatedProgrammes?` · ${undatedProgrammes} 个无日期`:''}`):''),
    plan:preparationSummary,
    funding:fundingSummary,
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
    write:'', funding:'', submit:activeApp?submissionView.detail:'',
  }

  const openDocuments=()=>activeApp?onOpenDocuments(activeApp.application_id):onNavigate('文档')
  const openProfile=()=>onNavigate('我的资料')
  const openProgrammes=()=>onOpenSaved('programme')
  const guide=(id:ChapterId,label:string):PhaseItem=>({label,icon:BookOpen,run:()=>onGuide(id)})
  const programmeGuide=guide('programme',en?'Choosing programmes':'如何选择项目')
  const beforeGuide=guide('direction',en?'Before you start':'开始之前')
  const browse:PhaseItem={label:en?'Explore programmes':'探索项目',icon:Compass,run:explore}
  const documents:PhaseItem={label:en?'Open documents':'打开文档',icon:FolderOpen,run:openDocuments}
  const startPlan:PhaseItem=savedProgrammeCount
    ?{label:en?'Open saved courses':'打开收藏的项目',icon:GraduationCap,run:openProgrammes}
    :browse

  function phaseItems(key:StopKey):PhaseItem[]{
    if(key==='choose'){
      if(savedFailed||sourceCounts.error) return [browse,beforeGuide,programmeGuide]
      if(!savedProgrammeCount) return [
        welcome||savedOptionCount||activeApp?browse:{label:en?'Browse funding':'浏览资助',icon:GraduationCap,run:onOpenFunding},
        beforeGuide,programmeGuide,
      ]
      return [
        {label:en?'Review saved options':'查看收藏',state:'done',icon:GraduationCap,run:()=>onOpenSaved('all')},
        {label:en?'Shortlist three programmes':'收藏三个项目',state:savedProgrammeCount>=3?'done':'now',icon:Compass,run:explore},
        {label:en?'Check verified closing dates':'核对截止日期',state:undatedProgrammes?'now':'done',
          icon:CalendarDays,run:openProgrammes,
          hint:undatedProgrammes?(en?`${undatedProgrammes} without a verified date`:`${undatedProgrammes} 个没有已核对日期`):(en?'All saved programmes have verified deadlines.':'所有收藏项目均有已核对的截止日期。')},
      ]
    }
    if(key==='profile') return [
      {label:en?'Review profile facts':'核对个人资料',icon:UserRound,run:openProfile,
        hint:factsDone?gapsPhrase:undefined,state:factsMissing===null?undefined:factsMissing?'now':'done'},
      {label:en?'Transcript or other evidence':'成绩单或其他佐证',icon:FolderOpen,run:openDocuments,
        state:factsMissing===null?undefined:evidence?'done':'todo',hint:evidence?(en?`${evidence} ${evidence===1?'document':'documents'} linked`:`已关联 ${evidence} 份文档`):undefined},
      beforeGuide,
    ]
    if(key==='plan'){
      if(!activeApp) return [startPlan,programmeGuide,documents]
      const id=activeApp.application_id
      if(plans.error) return [
        {label:en?'Open the application':'打开申请',icon:FileText,run:()=>onOpenAction(id)},
        {label:en?'Review application plan':'查看申请计划',icon:CalendarDays,run:()=>onPlan(id)},
        documents,
      ]
      if(activePlan&&activePlan.version!==activeApp.version&&requirements.length){
        return [{label:en?'Review the changed application plan':'核对更新后的申请计划',icon:FileText,run:()=>onPlan(id)}]
      }
      if(requirements.length) return [...requirements].sort((a,b)=>Number(a.complete)-Number(b.complete))
        .map((item,index):PhaseItem=>({label:item.text,state:item.complete?'done':index===0?'now':'todo',
          icon:FileText,run:()=>onOpenAction(id,item.requirement_id)}))
      return [
        {label:en?'Open the application':'打开申请',state:'done',icon:FileText,run:()=>onOpenAction(id)},
        {label:en?'Record each deadline':'记录每个截止日期',state:activeDeadlineConfirmed?'done':'now',icon:CalendarDays,run:()=>onDeadline(id)},
        {label:en?'Open the requirements checklist':'打开要求清单',state:'now',icon:NotebookPen,run:()=>onPlan(id)},
      ]
    }
    if(key==='funding') return [
      {label:en?'Browse funding':'浏览资助',icon:GraduationCap,run:onOpenFunding},
      {label:profileState==='error'||budgetText?(en?'Review budget':'核对预算'):(en?'Set a budget':'填写预算'),hint:budgetText??undefined,icon:Wallet,run:onBudget},
      guide('funding',en?'Scholarship guide':'奖学金指南'),
    ]
    if(key==='submit'){
      const after=guide('after',en?'After you apply':'递交申请后')
      if(!activeApp) return [startPlan,documents,after]
      const id=activeApp.application_id
      return [
        {label:submissionView.label,hint:submissionView.detail,state:submitted?'done':'now',icon:FileText,run:()=>onOpenAction(id)},
        {label:en?'Review application plan':'查看申请计划',icon:CalendarDays,run:()=>onPlan(id)},
        after,
      ]
    }
    return [
      {label:en?'Open writing':'打开写作',icon:NotebookPen,run:()=>onNavigate('写作')},
      documents,guide('writing',en?'Writing statements':'文书写作指南'),
    ]
  }

  const welcome=journey.status==='ready'&&!journey.applications.length&&profileState==='ready'&&!factsDone&&!savedOptionCount&&!overviewSavedPending&&!overviewSavedFailed&&introduction
  const displayKey=picked??stopOrder[activeIndex]
  const items=phaseItems(displayKey)
  const done=items.filter(item=>item.state==='done').length
  const tracked=items.filter(item=>item.state).length
  const planKey=displayKey==='plan'&&activeApp&&items.length>6
    ?`${activeApp.application_id}:${activeApp.version}`:null
  const visibleItems=planKey&&expandedPlan!==planKey?items.slice(0,6):items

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
    : nextPersonal&&!nextPersonal.confirmed ? (en?`Verify date · ${longDate(nextPersonal.localDate)}`:`待核实日期 · ${longDate(nextPersonal.localDate)}`)
    : nextPersonal ? (en?`Next date · ${longDate(nextPersonal.localDate)}`:`下一日期 · ${longDate(nextPersonal.localDate)}`)
    : (en?'Check dates':'查看日期')
  const showingAction=continueApp&&continueAction&&!journeyPending&&!journeyFailed
  const intake=showingAction?null:activeApp?activeApp.target.intake:values.intake_goal
  const finishedOnly=journey.status==='ready'&&journey.applications.length>0&&!journey.ongoing.length
  const defaultKey=!activeApp&&savedNote?'choose':stopOrder[activeIndex]
  const heroCta=finishedOnly?browse
    :continueApp?{label:continueApp.closed?(en?'View result':'查看结果'):(en?'Continue my application':'继续申请'),run:()=>onOpenAction(continueApp.application_id,continueAction?.requirementId)}
    :defaultKey==='profile'?{label:en?'Complete your profile':'完善个人资料',run:openProfile}
    :defaultKey==='plan'?startPlan
    :savedOptionCount||savedNote?{label:en?'Open Saved':'打开收藏',run:()=>onOpenSaved('all')}:browse
  const heroDescription=finishedOnly?null:showingAction?continueAction.reason:readError?null:heroBody[defaultKey]
  const opensSaved=defaultKey==='choose'&&savedOptionCount>0&&!finishedOnly&&!continueApp
  const hasDeadlines=datedItems.length>0||Boolean(nextEvent)
  const showDates=hasDeadlines||Boolean(checks.length||awardChecks.error)
  const showDateLink=showDates||showComparisonDates
  const loading=pending||overviewSavedPending||awaitingRecords
  const tour=useQuickTour(false,tourRequested,onTourOpened)
  return <div className={styles.home} data-roadmap="">
    <header className={styles.head}>
      <div className="sr-only">
        <h1 ref={homeHeading} tabIndex={-1}>{en?'My roadmap':'我的路线图'}</h1>
      </div>
      {staleCount>0?<button className={styles.refresh} onClick={refreshResults}>{en?`Refresh ${staleCount} ${staleCount===1?'result':'results'}`:`刷新 ${staleCount} 条结果`}</button>:null}
      {!loading&&<>
        <button className={styles.jump} onClick={()=>{
          phaseRef.current?.scrollIntoView({block:'center'})
          phaseRef.current?.focus({preventScroll:true})
        }}>{en?`${checklistLabels[displayKey][0]} checklist`:`${checklistLabels[displayKey][1]}清单`}</button>
        {(journey.applications.length>0||showDateLink)&&<div className={styles.summary}>
          {journey.applications.length>0&&<button onClick={()=>{
            applicationsRef.current?.scrollIntoView({block:'start'})
            applicationsRef.current?.focus({preventScroll:true})
          }}>{en?`${journey.applications.length} ${journey.applications.length===1?'application':'applications'}`:`${journey.applications.length} 份申请`}</button>}
          {showDateLink&&<button data-alert={overdueDates.length>0||nextPersonal?.confirmed===false} onClick={()=>{
            const target = showComparisonDates ? comparisonDatesRef.current : datesRef.current
            target?.scrollIntoView({block:'center'})
            target?.focus({preventScroll:true})
          }}>{dateSummary} <ArrowRight size={12} aria-hidden="true"/></button>}
        </div>}
      </>}
    </header>

    {tour.visible&&<QuickTour key={tour.revision} english={en} onClose={()=>{tour.dismiss();(tourReturnTo.current?.getClientRects().length?tourReturnTo.current:homeHeading.current)?.focus()}}/>}

    {loading?<div role="status" className={styles.skeleton} aria-label={en?'Loading roadmap':'正在加载路线图'}>
      <div className={styles.placeholderBanner}/>
      <div className={styles.placeholderPath}>{stopOrder.map(key=><i key={key}/>)}</div>
      <div className={styles.placeholderTasks}/>
    </div>:<>
    {readError&&<div role="alert" className={styles.card}>
      <p>{readError} {en?'The next action or deadline list may be incomplete.':'下一步建议或截止日期列表可能不完整。'}</p>
      <button className={styles.ghost} onClick={()=>{
        if(profileState==='error')retryProfile(attempt=>attempt+1)
        if(journeyFailed)journey.refresh()
        if(plans.error)void plans.load()
        if(savedFailed)void saved.load()
        if(universities.error)void universities.load()
        if(comparisons.error)void comparisons.load()
        if(sourceCounts.error)void sourceCounts.load()
      }}>{en?'Try again':'重试'}</button>
    </div>}


    <div className={styles.grid}>
      {welcome&&<div className={styles.starters}>{welcome}
        <div className={styles.plate}><img src="/ember/window.webp" alt=""/></div>
      </div>}
      {!welcome&&!journeyFailed&&<section className={styles.hero} aria-labelledby="home-hero-title">
        <div className={styles.heroCopy}>
          <h2 id="home-hero-title">{finishedOnly?(en?'Explore your next options':'探索下一步选择'):continueAction?continueAction.text:headline[defaultKey]}</h2>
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
        <div className={journey.applications.length>1||savedOptionCount>0?styles.journeyHead:'sr-only'}>
          <h2>{en?'Application progress':'申请进度'}</h2>
          <div className={styles.journeyMeta}>
            {journey.applications.length>1?<label className={styles.activeApp}>
              <select aria-label={en?'Active application':'当前申请'} aria-describedby="roadmap-target" value={activeApp?.application_id??''} onChange={event=>onSelectApplication(event.target.value)}>
                {journey.applications.map(a=><option key={a.application_id} value={a.application_id}>{applicationLabel(a.target,a.application_kind,a.scholarship_name)}</option>)}
              </select>
            </label>:savedOptionCount>0&&!overviewSavedFailed&&<p>{en?`${savedOptionCount} saved ${savedOptionCount===1?'option':'options'}`:`收藏共 ${savedOptionCount} 项`}</p>}
          </div>
        </div>
        {activeApp&&journey.applications.length>1&&<p id="roadmap-target" className={showingAction?'sr-only':styles.roadmapTarget}>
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
                <button type="button" className={styles.stopSelect} aria-pressed={current}
                  aria-controls="roadmap-tasks" onClick={()=>setPicked(key)}>
                  <span className={styles.scene} aria-hidden="true">
                    <img src={`/illustrations/${stopArt[key].scene}.webp`} alt="" style={{objectPosition:stopArt[key].position}}/>
                    <span className={styles.node}>{state==='done'?<Check size={14}/>:state==='active'?<i/>:`0${index+1}`}</span>
                  </span>
                  <span className="sr-only">{stateLabel(state)}</span>
                  <span className={styles.stopTitle}>{title}</span>
                  {stopStatus[key]&&<span className={styles.status}>{stopStatus[key]}</span>}
                </button>
              </li>
            })}
          </ol>
        </div>
      </section>

      <div className={styles.rail}>
        <section ref={phaseRef} id="roadmap-tasks" tabIndex={-1} className={styles.phase} aria-label={en?'Current step checklist':'当前步骤清单'}>
          <h2 className="sr-only" aria-live="polite">{en?stopTitle[displayKey][0]:stopTitle[displayKey][1]}</h2>
          {tracked>0&&done>0&&<div className={styles.progress}>
            <div className={styles.track} role="img" aria-label={`${Math.round(done/tracked*100)}%`}><i style={{width:`${done/tracked*100}%`}}/></div>
            <span>{en?`${done} of ${tracked}`:`${done} / ${tracked}`}</span>
          </div>}
          <ul className={styles.phaseList} role="list">
            {visibleItems.map(({label,hint,state,run,icon:Icon},index)=><li key={`${displayKey}:${index}`} data-state={state}>
              <button type="button" onClick={run}>
                {state==='done'?<Check size={17} aria-hidden/>:<Icon size={17} aria-hidden/>}
                <span>{label}{hint&&<span className={styles.hint}>{hint}</span>}</span>
                <ChevronRight size={16} aria-hidden/>
              </button>
            </li>)}
          </ul>
          {displayKey==='plan'&&activeApp&&!plans.error&&requirements.length>0&&<button type="button" className={styles.quiet}
            onClick={()=>onOpenAction(activeApp.application_id)}>{en?'Open the application':'打开申请'}</button>}
          {planKey&&<button type="button" className={styles.quiet} aria-expanded={expandedPlan===planKey}
            onClick={()=>setExpandedPlan(expandedPlan===planKey?null:planKey)}>
            {expandedPlan===planKey?(en?'Show fewer':'收起'):(en?`Show all ${items.length} requirements`:`查看全部 ${items.length} 项要求`)}
          </button>}
          <button type="button" className={styles.ask} onClick={()=>onAsk(en ? `What should I check next for “${stopTitle[displayKey][0]}”?` : `关于“${stopTitle[displayKey][1]}”，我下一步需要核对什么？`)}>
            <CompanionArt/><span>{en?'Ask about this step':'问问这一步'}</span>
          </button>
        </section>
        {!welcome&&<section className={styles.library} aria-label={en?'Knowledge library':'资料库'}>
          <button type="button" onClick={openProfile} aria-label={en?'View profile':'查看资料'}>
            <UserRound size={17} aria-hidden/>{en?'View profile':'查看资料'}
            {factsDone>0&&<span>{en?`${factsDone} of ${factLabels.length} facts`:`${factsDone}/${factLabels.length} 项资料`}</span>}
          </button>
          <button type="button" onClick={openDocuments} aria-label={en?'Documents':'文档'}>
            <FolderOpen size={17} aria-hidden/>{en?'Documents':'文档'}
            {documentLabel&&<span>{documentLabel}</span>}
          </button>
        </section>}
      </div>
    </div>

    {journey.status==='ready'&&journey.applications.length>0&&<section ref={applicationsRef} tabIndex={-1} className={styles.applications} aria-label={en?'Application overview':'申请概览'}>
      <div className={styles.applicationHeading}>
        <h2>{en?'Your applications':'你的申请'}</h2>
        <button className={styles.quiet} onClick={explore}>{en?'Keep exploring':'继续探索'}<ArrowRight size={13} aria-hidden="true"/></button>
      </div>
      {applicationCounts&&<p className={styles.applicationCounts}>{applicationCounts}</p>}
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

    {showDates&&<section ref={datesRef} tabIndex={-1} className={styles.attention} aria-label={en?'Application attention and dates':'申请提醒和日期'}>
      {hasDeadlines&&<div>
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
        {(deadlineSummary||catalogueSummary)&&<p>{deadlineSummary} {catalogueSummary}</p>}
        {nextEvent&&<p>{en?'Catalogue dates are separate from your application deadlines.':'目录日期和个人申请截止日期分开显示。'}</p>}
      </div>}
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
    </section>}

    <HomeComparisonChecks sectionRef={comparisonDatesRef} items={comparisons.data??[]} when={now} onReview={()=>onOpenSaved('all')} className={styles.attention}/>
    <DeviceLeadChecks className={styles.attention} saved={leads.saved} today={now} onReview={()=>onOpenSaved('all')}/>

    {(nextEvent||scholarshipCount||staleCount)?<p className={styles.fine}>
      {nextEvent&&<>{nextEvent.event==='funding_application'||nextEvent.row.kind==='scholarship'?(en?'Funding deadline':'资助申请截止日'):(en?'Admission deadline':'入学申请截止日')}
        {' · '}{label(nextEvent.row.name)} · {nextEvent.date} {nextEvent.time} {nextEvent.timezone||(en?'Time zone unverified':'时区未核实')}{nextEvent.row.stale&&(en?' · Recheck the source':' · 请重新核对来源')}{' '}</>}
      {scholarshipCount>0&&(en?'Saved awards do not confirm eligibility or funding. ':'收藏奖项不代表符合资格或已获得资助。')}
      {staleCount?(en?`${staleCount} saved ${staleCount===1?'record is':'records are'} stale.`:`${staleCount} 条收藏已过期。`):''}
    </p>:null}
    </>}
  </div>
}
