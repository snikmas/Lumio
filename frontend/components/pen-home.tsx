'use client'

import * as responses from '@/lib/response-schemas'

import {ArrowRight,CalendarDays,Check,Files,Lock} from 'lucide-react'
import {useEffect,useRef,useState} from 'react'
import {useAcademicLabel,useApplicationLabel} from '@/lib/academic-names'
import {currentLanguage} from '@/lib/language'
import type {HomeJourney} from '@/lib/home-journey'
import type {WorkspacePage} from '@/lib/use-workspace-navigation'
import {startUniversityBrowse,type SavedKind} from '@/lib/catalogue-view-state'
import {nextCatalogueDeadline,savedOpportunity} from '@/lib/catalogue'
import {SOURCE_STATUS_REFRESH_MS,useCatalogueRead,useSavedReads} from '@/lib/use-catalogue'
import {homeDates,homeNextAction,homeSubmission} from '@/lib/home-progress'
import {homeApplicationCounts,homeApplicationState,homeRecommendation} from '@/lib/home-application-progress'
import type {Workspace} from '@/lib/use-workspace'
import {api} from '@/lib/workspace-api'
import {profileFactValues, profileCompleteness, type ProfileData} from '@/lib/profile-editor'
import {profileIntent} from '@/lib/profile-intent'
import {money,tuitionOf} from '@/lib/opportunity-facts'
import {applicantName,defaultApplicantName,firstName} from '@/lib/applicant-name'
import styles from './pen-home.module.css'
import type {SavedItem} from '@/lib/catalogue'

const readPlans=()=>api('/plan',responses.PlanItemListSchema)
const stageOrder=['choose','prepare','submit','waiting','result'] as const
// The six drawn milestones collapse the five recorded stages; the index is where
// the applicant's real stage lands, so the route points at the stage the record holds.
const drawnIndex:Record<typeof stageOrder[number],number>={choose:0,prepare:1,submit:5,waiting:5,result:5}

type StopKey='choose'|'profile'|'plan'|'write'|'funding'|'submit'
type StopState='done'|'active'|'upcoming'|'blocked'|'untracked'
type PhaseItem={label:string;hint?:string;state:'done'|'now'|'todo'|'locked'}

const stopOrder:StopKey[]=['choose','profile','plan','write','funding','submit']

const stopArt:Record<StopKey,{src:string;position:string;caption:[string,string]}>={
  choose:{src:'/illustrations/campus-walk.webp',position:'12% 58%',caption:['Shortlist','候选清单']},
  profile:{src:'/illustrations/workspace-reading-room.webp',position:'46% 60%',caption:['Profile','资料']},
  plan:{src:'/illustrations/workspace-riverwalk.webp',position:'58% 55%',caption:['Plan','规划']},
  write:{src:'/illustrations/workspace-reading-room.webp',position:'78% 40%',caption:['Writing','写作']},
  funding:{src:'/illustrations/campus-autumn-background.webp',position:'50% 60%',caption:['Funding','资助']},
  submit:{src:'/illustrations/campus-walk.webp',position:'96% 62%',caption:['Submit','提交']},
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
  ['budget','Annual budget','年度预算'],
  ['intended_subject','Subject','专业方向'],
]

type Fit='safer'|'realistic'|'stretch'
type DeadlineEvent={date:string;label:string|null;time:string|null;timezone:string|null}

function verifiedDeadlines(item:SavedItem):DeadlineEvent[] {
  const opportunity=savedOpportunity(item)
  if(!opportunity) return []
  const evidence=new Set((opportunity.evidence??[]).map(source=>source.evidence_id))
  return (opportunity.catalogue?.deadlines??[]).flatMap(deadline=>{
    const date=deadline.date
    if(!date||!/^\d{4}-\d{2}-\d{2}$/.test(date)) return []
    const parsed=new Date(`${date}T00:00:00Z`)
    if(!Number.isFinite(parsed.valueOf())||parsed.toISOString().slice(0,10)!==date) return []
    if(!deadline.evidence_ids.some(id=>evidence.has(id))) return []
    return [{date,label:deadline.label||null,time:deadline.time,timezone:deadline.timezone}]
  })
}

export default function PenHome({workspace,journey,selectedApplicationId,onNavigate,onSelectApplication,onOpenAction,onOpenDocuments,onOpenSaved,onOpenFunding,onAsk}:{
  workspace:Workspace;journey:HomeJourney;selectedApplicationId:string|null
  onNavigate:(page:WorkspacePage)=>boolean;onSelectApplication:(id:string)=>void
  onOpenAction:(id?:string,requirementId?:string)=>boolean;onOpenDocuments:(id:string)=>void;onOpenSaved:(kind:SavedKind,id?:string)=>boolean
  onOpenFunding:()=>boolean;onAsk:()=>void
}) {
  const label=useAcademicLabel()
  const applicationLabel=useApplicationLabel()
  const {saved,universities}=useSavedReads(workspace)
  const plans=useCatalogueRead(readPlans,{refreshInterval:SOURCE_STATUS_REFRESH_MS,revisionKey:journey.applications.map(app=>`${app.application_id}:${app.version}`).join('|')})
  const en=currentLanguage()==='en'
  const [today,setToday]=useState<Date|null>(null)
  const [profile,setProfile]=useState<ProfileData|null>(null)
  const [profileState,setProfileState]=useState<'loading'|'ready'|'error'>('loading')
  const [name,setName]=useState(defaultApplicantName)
  const [picked,setPicked]=useState<StopKey|null>(null)
  const [path,setPath]=useState('')
  const phaseRef=useRef<HTMLElement|null>(null)
  const pathRef=useRef<SVGSVGElement|null>(null)
  const trackRef=useRef<HTMLDivElement|null>(null)
  const nodesRef=useRef<(HTMLElement|null)[]>([])

  useEffect(()=>{setPicked(null)},[selectedApplicationId])

  useEffect(()=>{
    setToday(new Date())
    setName(applicantName())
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

  // The road is drawn through the node centres, so it rewinds with the page.
  useEffect(()=>{
    const svg=pathRef.current
    const track=trackRef.current
    if(!svg||!track) return
    const draw=()=>{
      const box=track.getBoundingClientRect()
      const nodes=nodesRef.current
        .filter((node):node is HTMLElement=>Boolean(node))
        .map(node=>{
          const own=node.getBoundingClientRect()
          return {x:own.left-box.left+own.width/2,y:own.top-box.top+own.height/2}
        })
      if(nodes.length<2) return
      svg.setAttribute('viewBox',`0 0 ${box.width} ${box.height}`)
      const first=nodes[0]
      let d=`M ${first.x} ${Math.max(2,first.y-34)} L ${first.x} ${first.y}`
      for(let index=1;index<nodes.length;index++){
        const previous=nodes[index-1],current=nodes[index]
        const bow=(index%2?1:-1)*24
        const height=current.y-previous.y
        d+=` C ${previous.x+bow} ${previous.y+height*0.34}, ${current.x+bow} ${current.y-height*0.34}, ${current.x} ${current.y}`
      }
      setPath(d)
    }
    draw()
    let cancelled=false
    const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(draw)
    if(observer) observer.observe(track)
    else window.addEventListener('resize',draw)
    void document.fonts?.ready.then(()=>{if(!cancelled)draw()}).catch(()=>{})
    return()=>{
      cancelled=true
      observer?.disconnect()
      window.removeEventListener('resize',draw)
    }
  },[])

  const selected=journey.applications.find(a=>a.application_id===selectedApplicationId)??null
  const activeApp=selected??journey.applications[0]??null
  const requirements=activeApp?.requirements??[]
  const submission=activeApp?.submission??null
  const submissionView=homeSubmission(submission)
  const submitted=submissionView.complete

  const localDay=(date:Date)=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`
  const day=localDay(today??new Date())
  const daysUntil=(date:string)=>Math.round((Date.parse(`${date}T00:00:00Z`)-Date.parse(`${day}T00:00:00Z`))/86400000)
  const longDate=(date:string)=>new Intl.DateTimeFormat(en?'en':'zh-CN',{day:'numeric',month:'long',timeZone:'UTC'}).format(new Date(`${date}T00:00:00Z`))
  const intent=profileIntent(profile?.fields)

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
    const deadline=nextCatalogueDeadline(opportunity,day)?.date??null
    const catalogue=opportunity.catalogue??null
    const verifiedFields=(catalogue?.deadlines?.length??0)+(catalogue?.costs?.length??0)+(opportunity.fees?.length??0)
    const level=/master|msc|mba|mres|mphil|phd|doctor/i.test(opportunity.name)?'postgraduate'
      :/bachelor|bsc|beng|ba\b|hons|undergraduate/i.test(opportunity.name)?'bachelor':null
    const country=opportunity.target.country??null
    const tuition=tuitionOf(opportunity)
    const kind:SavedKind=item.snapshot.kind==='scholarship'?'scholarship':'programme'
    // A transparent rating, not an admission chance: level, destination and how
    // much of the record is actually verified. The footnote says so.
    let score=0
    if(country&&intent?.country&&country===intent.country) score+=1
    if(level&&intent?.degree&&level===intent.degree) score+=1
    if(verifiedFields>0) score+=1
    if((opportunity.unknowns?.length??0)===0) score+=1
    const fit:Fit=score>=3?'safer':score===2?'realistic':'stretch'
    return [{
      id:item.opportunity_id,kind,fit,country,level,deadline,tuition,
      name:opportunity.name,
      institution:opportunity.target.institution??null,
      stale:item.stale,
      where:[opportunity.target.institution,country].filter(Boolean).join(' · '),
      deadlines:verifiedDeadlines(item),
    }]
  })
  const datedRows=savedRows.filter(row=>row.deadline).sort((a,b)=>(a.deadline??'').localeCompare(b.deadline??''))
  const allEvents=savedRows.flatMap(row=>row.deadlines.map(event=>({...event,row})))
    .filter(event=>daysUntil(event.date)>=0)
    .sort((a,b)=>a.date.localeCompare(b.date)||a.row.name.localeCompare(b.row.name))
  const nextEvent=allEvents[0]??null
  const personalDates=homeDates(journey.applications,plans.data??[])
  const upcomingPersonal=personalDates.filter(event=>event.confirmed&&!event.passed&&daysUntil(event.date)>=0)
  const weekDeadlineCount=upcomingPersonal.filter(event=>event.kind==='application'&&daysUntil(event.date)<=7).length
  const catalogueWeekCount=allEvents.filter(event=>daysUntil(event.date)<=7).length
  const nextPersonal=upcomingPersonal[0]??null
  const overdueDates=personalDates.filter(event=>event.confirmed&&(event.passed||daysUntil(event.date)<0))
  const noDates=journey.status==='ready'&&!planPending&&!plans.error&&!savedPending&&!savedFailed
    &&personalDates.length===0&&!nextEvent
  const activePlan=(plans.data??[]).find(item=>item.application_id===activeApp?.application_id)
  const nextAction=activeApp?homeNextAction(activeApp,activePlan,day):null
  const recommended=homeRecommendation(journey.applications,plans.data??[],day)
  const recommendedAction=recommended?homeNextAction(recommended,(plans.data??[]).find(item=>item.application_id===recommended.application_id),day):null
  const recommendedDate=personalDates.find(event=>event.applicationId===recommended?.application_id&&event.confirmed&&(recommended?.stage!=='waiting'||event.kind==='follow_up'))
  const counts=homeApplicationCounts(journey.applications)
  const savedOptionCount=(saved.data?.length??0)+(universities.data?.length??0)
  const overviewSavedPending=savedPending||(universities.loading&&universities.data===null)
  const overviewSavedFailed=savedFailed||Boolean(universities.error)
  const staleCount=savedRows.filter(row=>row.stale).length

  const hour=today?.getHours()??9
  const greeting=hour<12?(en?'Good morning':'早上好'):hour<18?(en?'Good afternoon':'下午好'):(en?'Good evening':'晚上好')

  // Facts come from the profile's own field list; evidence is counted separately.
  const fields=profile?.fields??null
  const values=profileFactValues(fields)
  const filledFacts=profileState==='ready'?factLabels.filter(([key])=>Boolean(values[key as keyof typeof values])):[]
  const factsDone=profileState==='ready'?filledFacts.length:0
  const factsMissing=profileState==='ready'?factLabels.length-filledFacts.length:null
  const factsPct=profileState==='ready'?profileCompleteness(fields):null
  const evidence=profile?.documents?.length??0
  const missingFacts=factLabels.filter(item=>!filledFacts.includes(item)).map(([,textEn,textZh])=>en?textEn:textZh)
  const gapsPhrase=pending?(en?'Reading your profile…':'正在读取资料…')
    :profileState==='error'?(en?'Profile could not be read':'资料未能读取')
      :factsMissing?(en?`${factsMissing} profile ${factsMissing===1?'fact':'facts'} still missing`:`还有 ${factsMissing} 项资料未填写`)
        :(en?'Every profile fact recorded':'资料已全部记录')
  const profileOpen=pending||profileState==='error'?null:(factsMissing??0)+(evidence?0:1)

  function explore(){if(onNavigate('探索'))startUniversityBrowse()}
  function refreshResults(){void saved.load();void universities.load()}

  const savedProgrammeCount=savedRows.filter(row=>row.kind==='programme').length
  const scholarshipCount=savedRows.filter(row=>row.kind==='scholarship').length
  const submissionViews=journey.applications.map(a=>homeSubmission(a.submission))
  const receiptCount=submissionViews.filter(view=>view.receipt).length
  const reportCount=submissionViews.filter(view=>view.reported).length
  const undatedCount=savedRows.length-datedRows.length
  const budgetText=intent?.budget?`${money({amount:String(intent.budget.amount),currency:intent.budget.currency})} ${en?'a year':'每年'}`:null

  const activeIndex=activeApp?drawnIndex[activeApp.stage]:savedProgrammeCount>0?(profileOpen?1:2):0

  // Completion is read from each step's own values, never from route position.
  const complete:Record<StopKey,boolean>={
    choose:savedProgrammeCount>0,
    profile:profileState==='ready'&&factsMissing===0&&evidence>0,
    plan:Boolean(activeApp&&activePlan?.deadline&&activePlan.version===activeApp.version&&!activePlan.deadline_needs_review&&!activePlan.deadline_source_needs_review&&activePlan.blocker_count===0)&&requirements.length>0&&requirements.every(item=>item.complete),
    write:false,
    funding:false,
    submit:submitted&&!activeApp?.tasks.length&&!overdueDates.some(event=>event.applicationId===activeApp?.application_id),
  }
  const stateOf=(index:number):StopState=>{
    const key=stopOrder[index]
    if(key==='write'||key==='funding') return 'untracked'
    if(journeyPending||journeyFailed) return 'upcoming'
    if(complete[key]) return 'done'
    if(key==='submit'&&!journey.ongoing.length) return 'blocked'
    return index===activeIndex?'active':'upcoming'
  }
  const stateLabel=(state:StopState)=>state==='untracked'?(en?'Not assessed here':'此处未评估'):state==='done'?(en?'Complete':'已完成'):state==='active'?(en?'In progress':'进行中'):state==='blocked'?(en?'Blocked':'受阻'):(en?'Upcoming':'待开始')

  const stopStatus:Record<StopKey,string>={
    choose:readNote??(savedProgrammeCount?(en?`${savedProgrammeCount} saved${undatedCount?` · ${undatedCount} without a date`:''}`:`已收藏 ${savedProgrammeCount} 个${undatedCount?` · ${undatedCount} 个无日期`:''}`):(en?'Nothing saved yet':'尚未收藏')),
    profile:readNote??(profileOpen?(en?`${factsMissing} facts missing${evidence?'':' · add evidence'}`:`还差 ${profileOpen} 项`):(en?'Complete':'已完成')),
    plan:readNote??(journey.ongoing.length?(en?`${counts.preparing} preparing · ${counts.waiting} waiting`:`${counts.preparing} 份准备中 · ${counts.waiting} 份等待中`):(en?'Opens after the profile':'资料齐备后开启')),
    write:en?'Open Writing to see your drafts':'此处不统计',
    funding:readNote??(scholarshipCount?(en?`${scholarshipCount} ${scholarshipCount===1?'award':'awards'} saved`:`已收藏 ${scholarshipCount} 个资助`):(en?'None saved':'暂无收藏')),
    submit:journeyPending||journeyFailed?readNote??'':activeApp?submissionView.label:(en?'Blocked: no application yet':'受阻：还没有申请'),
  }

  const stopDescription:Record<StopKey,string>={
    choose:readNote??(savedProgrammeCount
      ?(en?`${savedProgrammeCount} ${savedProgrammeCount===1?'programme':'programmes'} saved.${undatedCount?` ${undatedCount} still ${undatedCount===1?'has':'have'} no verified closing date.`:' Every saved record carries a verified date.'}`
        :`已收藏 ${savedProgrammeCount} 个项目。${undatedCount?`其中 ${undatedCount} 个没有已核对的截止日期。`:'每个收藏都有已核对日期。'}`)
      :(en?'Save programmes from Explore to compare them side by side.':'还没有收藏，因此无法把项目和你的资料对照。')),
    profile:readNote??(en
      ?`${gapsPhrase}. Add your education, grades and study goals in Profile.`
      :`${gapsPhrase}。工作区其余部分读取的就是这些资料。`),
    plan:readNote??(journey.ongoing.length
      ?(en?`${counts.preparing} preparing · ${counts.waiting} waiting. Each application keeps its own requirements.`:`${counts.preparing} 份准备中 · ${counts.waiting} 份等待中。每份申请各有自己的要求。`)
      :(en?'Turn saved programmes into dated applications. Opens once the profile can be compared.':'把收藏的项目变成有日期的申请；资料可比对后开启。')),
    write:en?'Draft, review and keep every version. Wren reads your notes; it never writes over them.':'撰写、审阅并保留每个版本。Wren 阅读你的文稿，不会覆写。',
    funding:readNote??(en
      ?`Check scholarships and fee waivers for ${savedProgrammeCount?`your ${savedProgrammeCount} saved ${savedProgrammeCount===1?'programme':'programmes'}`:'your study plans'}${budgetText?` and your ${budgetText} budget`:''}.`
      :`值得为已收藏的 ${savedProgrammeCount} 个项目${budgetText?`和每年 ${budgetText} 预算`:''}核对的奖学金与费用减免。`),
    submit:readNote??(en?'Send applications and follow every answer in one thread.':'提交申请，并在同一处跟进每一个答复。'),
  }

  const headline:Record<StopKey,string>={
    choose:en?(savedProgrammeCount?'Review your shortlist':'Find your first programme'):'查看候选清单',
    profile:en?"Tell us what you're working with.":'先把你手头的资料说清楚。',
    plan:en?'Turn your shortlist into a plan.':'把清单变成一份计划。',
    write:en?'Say it in your own words.':'用你自己的话写。',
    funding:en?'Check what you actually qualify for.':'核对你真正符合条件的资助。',
    submit:en?'Send it, then follow the answer.':'提交，然后跟进答复。',
  }

  const heroBody:Record<StopKey,string>={
    choose:readNote??(savedProgrammeCount
      ?(en?`All ${savedProgrammeCount} saved. ${undatedCount?`${undatedCount} cannot show a closing date yet, so ${undatedCount===1?'it stays':'they stay'} out of the deadline list.`:'Every saved record has a verified closing date.'}`
        :`已收藏 ${savedProgrammeCount} 个。${undatedCount?`${undatedCount} 个还没有截止日期，因此不会出现在截止列表里。`:'每个收藏都有已核对的截止日期。'}`)
      :(en?'Explore universities and save programmes to compare their requirements, fees and deadlines.':'没有收藏时，这里无法排序、计时或对比。')),
    profile:readNote??(en
      ?`${gapsPhrase}${missingFacts.length?`: ${missingFacts.slice(0,3).join(', ')}${missingFacts.length>3?` and ${missingFacts.length-3} more`:''}`:''}. Every programme you save is compared with this record.`
      :`${gapsPhrase}${missingFacts.length?`：${missingFacts.slice(0,3).join('、')}${missingFacts.length>3?` 等 ${missingFacts.length} 项`:''}`:''}。你收藏的每个项目都会与这份资料对照。`),
    plan:readNote??(journey.applications.length
      ?(en?`${journey.applications.length} ${journey.applications.length===1?'application carries':'applications carry'} its own requirements and its own deadline.`:`${journey.applications.length} 份申请各自记录要求与截止日期。`)
      :(en?'Plan opens when the profile has grades, destinations and a transcript.':'资料具备成绩、意向地区和成绩单后，规划才会开启。')),
    write:en?'Nothing here reads or stores your drafts. Writing keeps them, with every version you save.':'本页不读取也不保存你的文稿，写作页会连同每个已保存版本一起保管。',
    funding:readNote??(en
      ?(budgetText?`Your stated budget is ${budgetText}. ${scholarshipCount?`${scholarshipCount} ${scholarshipCount===1?'award is':'awards are'} saved.`:'No award is saved yet.'}`:'No budget is recorded, so affordability cannot be checked.')
      :(budgetText?`你填写的预算是每年 ${budgetText}。${scholarshipCount?`已收藏 ${scholarshipCount} 个资助。`:'还没有收藏资助。'}`:'尚未记录预算，因此无法核对负担能力。')),
    submit:readNote??(journey.applications.length
      ?`${receiptCount} institution ${receiptCount===1?'receipt':'receipts'} entered by applicant · ${reportCount} applicant-reported ${reportCount===1?'submission':'submissions'}. ${submissionView.detail}`
      :(en?'Blocked: submitting needs an application record. Nothing is sent from this page.':'受阻：提交需要一条申请记录。本页不会发送任何内容。')),
  }

  function phaseItems(key:StopKey):PhaseItem[]{
    if(key==='choose') return [
      {label:en?'Save a first programme':'收藏第一个项目',state:savedProgrammeCount?'done':'now'},
      {label:en?'Keep three on the shortlist':'清单保持三个项目',state:savedProgrammeCount>=3?'done':savedProgrammeCount?'now':'todo'},
      {label:en?'Check verified closing dates':'核对截止日期',state:savedProgrammeCount?(undatedCount?'now':'done'):'todo',
        hint:undatedCount?(en?`${undatedCount} without a verified date`:`${undatedCount} 个没有已核对日期`):undefined},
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
    if(key==='plan'&&activeApp&&requirements.length) return requirements.slice(0,6).map((item,index):PhaseItem=>
      ({label:item.text,state:item.complete?'done':requirements.slice(0,index).every(previous=>previous.complete)?'now':'todo'}))
    if(key==='plan') return [
      {label:en?'Create an application':'创建一份申请',state:journey.applications.length?'done':profileOpen?'locked':'now'},
      {label:en?'Record each deadline':'记录每个截止日期',state:activePlan?.deadline&&!activePlan.deadline_needs_review&&!activePlan.deadline_source_needs_review?'done':journey.applications.length?'now':'locked'},
      {label:en?'Open the requirements checklist':'打开要求清单',state:selected?.requirements.length?'done':journey.applications.length?'now':'locked'},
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
      choose:{label:en?(savedProgrammeCount?'Review your shortlist':'Explore programmes'):'查看候选清单',run:()=>savedRows.length?onOpenSaved('all'):explore()},
      profile:{label:en?'Continue this step':'继续这一步',run:()=>onNavigate('我的资料')},
      plan:{label:activeApp?(en?'Open the application':'打开申请'):(en?'Open explore':'去探索'),run:()=>activeApp?onOpenAction(activeApp.application_id):explore()},
      write:{label:en?'Open writing':'打开写作',run:()=>onNavigate('写作')},
      funding:{label:en?'Browse funding':'浏览资助',run:()=>onOpenFunding()},
      submit:{label:activeApp?submissionView.action:(en?'See what is required':'查看所需材料'),run:()=>activeApp?onOpenAction(activeApp.application_id):explore()},
    }
    const note:Record<StopKey,string>={
      choose:en?'Aim for a mix you can compare. Plan opens once the profile can be read against it.':'目标是一组可对比的组合。资料可比对后，规划就会开启。',
      profile:en?'Check your details before using them in an application.':'后续每一步都读取这些资料。',
      plan:en?'Each application keeps its own requirements; nothing is shared between them.':'每份申请各自记录要求，互不共享。',
      write:en?'Drafts stay in Writing until you export them.':'在你导出之前，文稿只保存在写作页。',
      funding:budgetText?(en?`Your stated budget is ${budgetText}.`:`你填写的预算是每年 ${budgetText}。`):(en?'No budget recorded yet, so affordability cannot be checked.':'尚未记录预算，无法核对负担能力。'),
      submit:journey.applications.length?(en?'Nothing is submitted from this page.':'本页不会提交任何内容。'):(en?'Create an application to unlock this step.':'受阻：有申请记录后自动解除。'),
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

  const documentInsight=readNote??(evidence===0&&savedRows.length
    ?(en?`${savedRows.length} saved ${savedRows.length===1?'option has':'options have'} no supporting document linked. Eligibility checks stay limited until one is.`
      :`已收藏的 ${savedRows.length} 个选项都没有关联佐证文档，在补上之前资格核对仍然有限。`)
    :null)
  const undatedInsight=!documentInsight&&undatedCount>0
    ?(en?`${undatedCount} of ${savedRows.length} saved records publish no verified closing date, so ${undatedCount===1?'it stays':'they stay'} out of the deadline list.`
      :`已收藏的 ${savedRows.length} 个记录中有 ${undatedCount} 个没有已核对的截止日期，因此不会出现在截止列表里。`)
    :null
  const insight=(journeyFailed||journeyPending?readNote:null)
    ??(nextAction?`${nextAction.text.replace(/[.]$/, '')}. ${nextAction.reason}`:null)
    ??(overdueDates.length?`${overdueDates.length} overdue application dates or follow-ups need checking.`:null)
    ??(nextPersonal?`${nextPersonal.kind==='follow_up'?'Follow-up':'Application deadline'}: ${nextPersonal.name} · ${longDate(nextPersonal.date)}.`:null)
    ??documentInsight??undatedInsight
    ??(en?'No pending task is recorded in the data read here. Check Plan for application details.':'已读取的记录中没有待办事项，请在规划页核对申请详情。')

  const dateLine=today?new Intl.DateTimeFormat(en?'en-GB':'zh-CN',{weekday:'long',day:'numeric',month:'long'}).format(today):''
  const applicationsRef=useRef<HTMLElement>(null)
  const datesRef=useRef<HTMLElement>(null)
  const intake=activeApp?.target.intake||values.intake_goal
  const dateSummary=overdueDates.length
    ? (en?`${overdueDates.length} overdue`:`${overdueDates.length} 项逾期`)
    : noDates ? (en?'No dates recorded':'暂无日期')
    : nextPersonal ? (en?`Next date · ${longDate(nextPersonal.date)}`:`下一日期 · ${longDate(nextPersonal.date)}`)
    : (en?'Check dates':'查看日期')
  const showingAction=!picked&&recommended&&recommendedAction&&!journeyPending&&!journeyFailed
  const finishedOnly=journey.status==='ready'&&journey.applications.length>0&&!journey.ongoing.length
  const heroCta=finishedOnly&&!picked
    ?{label:en?'Explore programmes':'探索项目',run:explore}
    :recommended&&!picked
    ?{label:en?'Continue my application':'继续申请',run:()=>onOpenAction(recommended.application_id,recommendedAction?.requirementId)}
    :phase.cta

  return <div className={styles.home}>
    <header className={styles.head}>
      <div className={styles.headCopy}>
        <p className={`${styles.eyebrow} ${styles.eyebrowOlive}`}>
          {en?'Your application journey':'申请之旅'}{intake&&` · ${intake} ${en?'intake':'入学'}`}
        </p>
        <h1>{greeting}{name?`${en?', ':'，'}${firstName(name)}`:''}{en?'.':'。'}</h1>
        <div className={styles.summary}>
          {journey.status==='ready'&&journey.applications.length>0&&<>
            <button onClick={()=>{
              applicationsRef.current?.scrollIntoView({block:'start'})
              applicationsRef.current?.focus({preventScroll:true})
            }}>{en?`${journey.applications.length} ${journey.applications.length===1?'application':'applications'}`:`${journey.applications.length} 份申请`}</button> ·{' '}
          </>}
          {readNote??gapsPhrase}{' · '}
          <button data-alert={overdueDates.length>0} onClick={()=>{
            datesRef.current?.scrollIntoView({block:'center'})
            datesRef.current?.focus({preventScroll:true})
          }}>{dateSummary} <ArrowRight size={12} aria-hidden="true"/></button>
        </div>
      </div>
      <div className={styles.date}><span>{dateLine}</span>
        {staleCount>0?<button className={styles.refresh} onClick={refreshResults}>{en?`Refresh ${staleCount} ${staleCount===1?'result':'results'}`:`刷新 ${staleCount} 条结果`}</button>:null}
      </div>
    </header>

    {(journeyFailed||plans.error||savedFailed)&&<div role="alert" className={styles.card}><p>{journeyFailed?'Could not load your application progress.':'Part of your workspace could not be read.'} The next action or deadline list may be incomplete.</p><button className={styles.ghost} onClick={()=>{journey.refresh();void plans.load();void saved.load()}}>Try again</button></div>}
    <section className={styles.hero} aria-labelledby="home-hero-title">
      <div className={styles.heroCopy}>
        <p className={styles.eyebrow}>{picked?(en?'Milestone':'里程碑'):(en?'Your next step':'下一步')}{!picked&&recommended?null:` · 0${displayIndex+1} ${en?'of 06':'/ 06'}`}</p>
        <h2 id="home-hero-title">{!picked&&journeyFailed?'Your next step is unknown until progress can be read.':!picked&&journeyPending?'Reading your application progress…':!picked&&finishedOnly?(en?'Explore your next options':'探索下一步选择'):!picked&&recommendedAction?recommendedAction.text:headline[displayKey]}</h2>
        <p className={styles.heroBody}>{finishedOnly&&!picked?(en?'Your recorded results remain below. You can keep exploring and start another application.':'已记录的结果保留在下方。你可以继续探索并开始新的申请。'):showingAction?`${recommendedAction.reason}${recommendedDate?` · ${recommendedDate.kind==='follow_up'?(en?'Follow-up':'跟进'):(en?'Application deadline':'申请截止')} ${longDate(recommendedDate.date)}`:''}`:heroBody[displayKey]}</p>
        <div className={styles.heroActions}>
          <button className={styles.primary} onClick={()=>heroCta.run()}>{heroCta.label}<ArrowRight size={15} aria-hidden="true"/></button>
          <button className={styles.quiet} onClick={()=>{phaseRef.current?.scrollIntoView({block:'center'});phaseRef.current?.focus({preventScroll:true})}}>
            {recommended&&recommended.application_id!==activeApp?.application_id?(en?'Selected roadmap checklist':'所选路线图清单'):(en?`${stopArt[displayKey].caption[0]} checklist`:`${stopArt[displayKey].caption[1]}清单`)}
          </button>
        </div>
        <p className={styles.context}>
          <img src="/workspace/art/scout.webp" alt=""/>
          {showingAction?applicationLabel(recommended.target,recommended.application_kind,recommended.scholarship_name):stopStatus[displayKey]}
        </p>
      </div>
      <div className={styles.heroArt}>
        <div className={styles.plate}><img src="/illustrations/workspace-quadrangle.webp" alt={en?'Watercolour of a university quadrangle':'大学方庭的水彩画'}/></div>
        <img className={styles.student} src="/workspace/art/elena-study.webp" alt=""/>
        {intake&&<span className={styles.caption}>{intake}</span>}
      </div>
    </section>

    <div className={styles.grid}>
      <section className={styles.journey} aria-label={en?'Your route':'申请路线'}>
        <div className={styles.journeyHead}>
          <h2>{en?'Your route to a place':'申请路线图'}</h2>
          <div className={styles.journeyMeta}>
            {journey.applications.length>1?<label className={styles.activeApp}>
              <select aria-label={en?'Active application':'当前申请'} value={activeApp?.application_id??''} onChange={event=>onSelectApplication(event.target.value)}>
                {journey.applications.map(a=><option key={a.application_id} value={a.application_id}>{applicationLabel(a.target,a.application_kind,a.scholarship_name)}</option>)}
              </select>
            </label>:null}
            <p>{en?`6 milestones · ${savedRows.length} saved`:`6 个里程碑 · 已收藏 ${savedRows.length} 个`}</p>
          </div>
        </div>
        <div className={styles.legend} role="group" aria-label={en?'Milestone states':'里程碑状态'}>
          <span><i data-state="done"/>{en?'Complete':'已完成'}</span>
          <span><i data-state="active"/>{en?'In progress':'进行中'}</span>
          <span><i data-state="upcoming"/>{en?'Upcoming':'待开始'}</span>
          <span><i data-state="blocked"/>{en?'Blocked':'受阻'}</span>
          <span><i data-state="untracked"/>{en?'Not assessed here':'此处未评估'}</span>
        </div>

        <div className={styles.path} ref={trackRef}>
          <span className={styles.start} aria-hidden="true"><i/>{en?'START':'起点'}</span>
          <svg ref={pathRef} className={styles.pathLine} aria-hidden="true">
            <path d={path} fill="none" stroke="#B6BDA4" strokeWidth="1.8" strokeLinecap="round" strokeDasharray="1.5 7"/>
          </svg>
          <ol className={styles.pathList} role="list">
            {stopOrder.map((key,index)=>{
              const state=stateOf(index)
              const current=key===displayKey
              const title=en?stopTitle[key][0]:stopTitle[key][1]
              return <li key={key} className={styles.stop} data-side={index%2===0?'right':'left'} data-state={state} aria-current={current?'step':undefined}>
                <figure className={styles.art}>
                  <span className={styles.frame}>
                    <img src={stopArt[key].src} alt="" style={{objectPosition:stopArt[key].position}}/>
                  </span>
                  <figcaption>0{index+1} · {en?stopArt[key].caption[0]:stopArt[key].caption[1]}</figcaption>
                </figure>
                <div className={styles.copy}>
                  <button type="button" className={styles.stopSelect} aria-pressed={current} onClick={()=>setPicked(picked===key?null:key)}>
                    <span className={styles.kicker}><b>0{index+1}</b>{stateLabel(state)}</span>
                    <span className={styles.stopTitle}>{title}</span>
                    <span className={styles.desc}>{stopDescription[key]}</span>
                    <span className={styles.status}><span className={styles.pip} aria-hidden="true"/>{stopStatus[key]}</span>
                  </button>
                  {current&&<button className={styles.quiet} onClick={()=>phase.cta.run()}>
                    {en?'Continue this step':'继续这一步'}<ArrowRight size={13} aria-hidden="true"/>
                  </button>}
                </div>
                <span className={styles.node} aria-hidden="true" ref={node=>{nodesRef.current[index]=node}}>
                  {state==='done'?<Check size={14}/>:state==='blocked'?<Lock size={13}/>:state==='active'?<i/>:`0${index+1}`}
                </span>
              </li>
            })}
          </ol>
        </div>
      </section>

      <aside className={styles.rail} aria-label={en?'Milestone detail':'里程碑详情'}>
        <section className={styles.card} aria-labelledby="home-knowledge-title">
          <div className={styles.cardTop}>
            <div>
              <h2 id="home-knowledge-title" className={styles.cardTitle}>{en?'Knowledge library':'资料库'}</h2>
              <p className={styles.cardSub}>{en?'Profile facts and documents you can use across applications.':'助手对你的全部了解，用于更准确的回答。'}</p>
            </div>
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
          <div className={styles.kNumber}><b>{factsPct===null?'—':factsPct}</b><span>% {en?'complete':'完整'}</span></div>
          <div className={styles.kBar} role="img" aria-label={factsPct===null?(en?'Not read yet':'尚未读取'):`${factsPct}%`}><i style={{width:`${factsPct??0}%`}}/></div>
          <p className={styles.kFine}>
            {profileState!=='ready'?(en?'Profile not read yet':'资料尚未读取')
              :(en?`${factsDone} of ${factLabels.length} facts · ${evidence} ${evidence===1?'document':'documents'}`:`${factsDone}/${factLabels.length} 项资料 · 文档 ${evidence} 份`)}
          </p>
          <div className={styles.kActions}>
            <button className={styles.ghost} onClick={()=>onNavigate('我的资料')}>{en?'View profile':'查看资料'}</button>
            <button className={styles.ghost} onClick={()=>activeApp?onOpenDocuments(activeApp.application_id):onNavigate('文档')}>{en?'Documents':'文档'}</button>
          </div>
        </section>

        <section ref={phaseRef} tabIndex={-1} className={styles.phase} aria-live="polite" aria-label={en?'Current step checklist':'当前步骤清单'}>
          <div className={styles.phaseTop}>
            <div>
              <p className={styles.eyebrow}>{en?'Phase':'阶段'} 0{displayIndex+1}</p>
              <h2 className={styles.phaseTitle}>{en?stopTitle[displayKey][0]:stopTitle[displayKey][1]}</h2>
            </div>
            <span className={styles.count}>{phase.count}</span>
          </div>
          <div className={styles.track} role="img" aria-label={`${phase.bar}%`}><i style={{width:`${phase.bar}%`}}/></div>
          <ul className={styles.phaseList} role="list">
            {phase.items.map(item=><li key={item.label} data-state={item.state}>
              <span className={styles.bx} aria-hidden="true">
                {item.state==='done'?<Check size={10}/>:item.state==='now'?<i/>:item.state==='locked'?<Lock size={9}/>:null}
              </span>
              <span>{item.label}{item.hint?<><br/><span className={styles.hint}>{item.hint}</span></>:null}</span>
            </li>)}
          </ul>
          <p className={styles.note}>{phase.note}</p>
          <button className={styles.primaryWide} onClick={()=>phase.cta.run()}>{picked?phase.cta.label:(en?'Continue task':'继续任务')}</button>
        </section>

        <section className={styles.wren}>
          <div className={styles.wrenWho}><img src="/workspace/art/scout.webp" alt=""/><b>{en?'Wren noticed':'Wren 注意到'}</b></div>
          <blockquote>{insight}</blockquote>
          <button className={styles.ask} onClick={onAsk}>{en?'Ask about this step':'问问这一步'}<ArrowRight size={14} aria-hidden="true"/></button>
        </section>
      </aside>
    </div>

    {journey.status==='ready'&&journey.applications.length>0&&<section ref={applicationsRef} tabIndex={-1} className={styles.applications} aria-label={en?'Application overview':'申请概览'}>
      <div className={styles.applicationHeading}>
        <h2>{en?'Your applications':'你的申请'}</h2>
        <button className={styles.quiet} onClick={explore}>{en?'Keep exploring':'继续探索'}<ArrowRight size={13} aria-hidden="true"/></button>
      </div>
      <p className={styles.applicationCounts}>{en?`${counts.admissions} ongoing admissions · ${counts.funding} funding ${counts.funding===1?'application':'applications'}`:`${counts.admissions} 份进行中的入学申请 · ${counts.funding} 份资助申请`}{' · '}{overviewSavedPending?(en?'Saved options loading':'正在读取收藏'):overviewSavedFailed?(en?'Saved options unavailable':'收藏未能读取'):(en?`${savedOptionCount} saved options`:`${savedOptionCount} 个收藏选项`)}</p>
      <ul className={styles.applicationCards}>{journey.applications.map(app=>{
        const action=homeNextAction(app,(plans.data??[]).find(item=>item.application_id===app.application_id),day)
        return <li key={app.application_id} data-selected={app.application_id===activeApp?.application_id}>
          <p className={styles.applicationState}>{app.application_kind==='scholarship'?(en?'Funding':'资助'):(en?'Admission':'入学')}{' · '}{homeApplicationState(app,en)}</p>
          <button className={styles.applicationName} onClick={()=>onOpenAction(app.application_id,action.requirementId)}>{applicationLabel(app.target,app.application_kind,app.scholarship_name)}<ArrowRight size={14} aria-hidden="true"/></button>
          <p>{action.text}</p>
          {journey.applications.length>1&&<button className={styles.quiet} aria-pressed={app.application_id===activeApp?.application_id} onClick={()=>onSelectApplication(app.application_id)}>{en?'Show roadmap':'查看路线图'}</button>}
        </li>
      })}</ul>
    </section>}

    <section ref={datesRef} tabIndex={-1} className={styles.attention} aria-label="Application attention and dates">
      {journey.status==='ready'&&journey.applications.length>0&&<div>
        <h2><Files size={18} aria-hidden="true"/>{en?'Applications':'申请'}</h2>
        <ul className={styles.attentionList}>{journey.applications.map(app=>{
          const action=homeNextAction(app,(plans.data??[]).find(item=>item.application_id===app.application_id),day)
          const isFeatured=showingAction&&app.application_id===recommended.application_id
          return <li key={app.application_id}>
            <button onClick={()=>onOpenAction(app.application_id,action.requirementId)}>
              {applicationLabel(app.target,app.application_kind,app.scholarship_name)}
              <ArrowRight size={16} aria-hidden="true"/>
            </button>
            <p>{homeSubmission(app.submission).label}{!isFeatured&&` · ${action.text}`}</p>
          </li>
        })}</ul>
      </div>}
      <div>
        <h2><CalendarDays size={18} aria-hidden="true"/>{en?'Deadlines and follow-ups':'截止日期与跟进'}</h2>
        {noDates?<p>{en?'No personal deadlines or follow-ups recorded.':'暂无个人截止日期或跟进记录。'}</p>
          :<p>{journeyPending||planPending?'Application deadlines are still loading.':journeyFailed||plans.error?'Application deadlines could not be fully read.':`${weekDeadlineCount} confirmed application ${weekDeadlineCount===1?'deadline':'deadlines'} this week.`} {savedPending?'Catalogue dates are still loading.':savedFailed?'Saved catalogue dates could not be read.':`${catalogueWeekCount} sourced catalogue ${catalogueWeekCount===1?'date':'dates'} this week.`}</p>}
        {personalDates.length>0&&<ul className={styles.attentionList}>{personalDates.map(event=>{
          const overdue=event.passed||daysUntil(event.date)<0
          return <li key={`${event.applicationId}:${event.kind}`}>
            <button onClick={()=>onOpenAction(event.applicationId)}>{event.name}<ArrowRight size={16} aria-hidden="true"/></button>
            <p data-alert={overdue||!event.confirmed}>{event.kind==='follow_up'?'Personal follow-up':event.confirmed?'Confirmed application deadline':'Application date needs source review'} · {longDate(event.date)}{event.timezone?` (${event.timezone})`:''}{overdue?' · Overdue':''}{event.recordedAt?` · Recorded deadline: ${event.recordedAt}`:''}</p>
          </li>
        })}</ul>}
        {nextEvent&&<p>{en?'Catalogue dates are separate from your application deadlines.':'目录日期和个人申请截止日期分开显示。'}</p>}
      </div>
    </section>

    <p className={styles.fine}>
      {nextPersonal?`Next ${nextPersonal.kind==='follow_up'?'follow-up':'confirmed application deadline'}: ${nextPersonal.name} · ${longDate(nextPersonal.date)}${nextPersonal.timezone?` (${nextPersonal.timezone})`:''}. `:''}
      {overdueDates.length?`${overdueDates.length} overdue application dates or follow-ups. `:''}
      {savedPending?'Catalogue dates are still loading.':savedFailed?'Catalogue dates could not be read.':nextEvent
        ?(en?`Next sourced catalogue date: ${label(nextEvent.row.name)} · ${longDate(nextEvent.date)}.`:`最近已核对截止：${label(nextEvent.row.name)} · ${longDate(nextEvent.date)}。`)
        :(en?'No sourced catalogue date is ahead on your saved records.':'已收藏的记录里没有即将到来的已核对截止日期。')}
      {' '}
      {profileState!=='ready'
        ?(en?'Profile facts have not been read.':'资料尚未读取。')
        :factsDone===0
          ?(en?'No profile facts are recorded yet.':'尚未记录任何资料。')
          :(en?'Profile facts are unconfirmed until you review them.':'资料在你核对前都视为未确认。')}
      {en?' Saved awards do not confirm eligibility or funding. Open Writing to check your drafts.':' 收藏奖项不代表符合资格或已获得资助。请在写作页查看文稿。'}
      {staleCount?(en?` ${staleCount} saved ${staleCount===1?'record is':'records are'} stale.`:` ${staleCount} 条收藏已过期。`):''}
    </p>
  </div>
}
