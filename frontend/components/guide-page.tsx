'use client'

import {useEffect, useRef, useState, type KeyboardEvent} from 'react'
import {ArrowRight, FileText} from 'lucide-react'
import type {Workspace} from '@/lib/use-workspace'
import type {OpenApplication, WorkspacePage} from '@/lib/use-workspace-navigation'
import {startUniversityBrowse, useCatalogueViewState} from '@/lib/catalogue-view-state'
import styles from './guide-page.module.css'

const chapters = [
  {
    id:'direction', title:'Before you start', category:'Foundations', art:'before',
    description:'Gather the facts you know, separate your goals from your background, and keep evidence close.',
    article:'Build your application on confirmed facts',
    sections:[
      {title:'Start with what you know', text:'In Profile, record your current or previous school, prior subject and education. Keep the subject you have studied separate from the subject you want to study next. You can leave undecided goals open rather than guess.'},
      {title:'Make experience specific', text:'Write down your role, what you contributed, what changed and what evidence supports the result. Include dates and the grading scale for any scores. Lumio currently stores these as your own background notes, not independently verified claims.'},
      {title:'Keep documents reusable', text:'Upload an original once in Documents, then confirm which applications it belongs to. Check each institution’s language, certification and file-format requirements. Upload separate versions when those requirements differ.'},
      {title:'Confirm before using', text:'Saving your profile confirms that record. It does not rewrite an existing application. Review the sourced requirements and the information being used before confirming an application.'},
    ],
  },
  {
    id:'programme', title:'Choosing programmes', category:'Shortlisting', art:'programmes',
    description:'Compare official entry requirements, course structure and deadlines before building your shortlist.',
    article:'Read requirements without filling the gaps yourself',
    sections:[
      {title:'Compare like with like', text:'Use Explore to narrow the university directory by destination and degree. Compare the qualification, intake and subject—not just programme names. For a taught degree, inspect modules, project work and placement arrangements. For research, check supervision and funding conditions.'},
      {title:'Read the exact requirements', text:'Open the official source and check academic, subject, language and document requirements individually. A grade requirement does not replace a prerequisite module. Requirements may differ by intake and applicant category; unresolved differences should remain marked for checking.'},
      {title:'Separate the deadlines', text:'Confirm the programme and intake first, then check whether international applicants have a separate deadline. Admission, scholarships and document submission can close on different dates. Check the institution’s timezone as well as the date.'},
      {title:'Turn a shortlist into preparation', text:'Saving a programme keeps it as a candidate. Open the saved programme, start preparation, inspect the sourced preview and confirm the application. That application then has its own checklist, documents and next action.'},
    ],
  },
  {
    id:'writing', title:'Writing statements', category:'Writing', art:'writing',
    description:'Answer the official question with specific evidence, keep your voice, and revise a saved draft.',
    article:'Write to the actual question',
    sections:[
      {title:'Keep the brief beside you', text:'Read the exact statement prompt and official word limit in the application portal. The current Writing workspace saves your title and document, but does not persist a course-specific prompt or word limit. Keep the official brief available while drafting.'},
      {title:'Use evidence, not a template', text:'Choose experiences that explain why this subject is a sensible next step. Describe your own contribution and result, then connect them to what you want to learn. A possible outline is motivation, relevant evidence, programme connection and next steps; adapt it to the question rather than treating it as a rule.'},
      {title:'Save before checking', text:'Writing saves drafts locally and retains revisions. Save the current text before running local structure and formatting checks. Those checks report counts and self-review questions; they do not provide an admissions score or an independent reader verdict. Preview a formatting proposal before accepting it.'},
      {title:'Export the right version', text:'Choose a saved version when exporting. Download DOCX, PDF or TXT, use print, or store a supported export in Documents. Unsaved text is not part of that saved-version export. Check the final file against the application portal’s instructions.'},
    ],
  },
  {
    id:'funding', title:'Funding', category:'Funding', art:'funding',
    description:'Check eligibility, coverage and separate award deadlines alongside your admission plan.',
    article:'Plan funding as its own decision',
    sections:[
      {title:'Check what the award covers', text:'In Explore, open Scholarships and read the official award source. Separate tuition support from living costs, travel and other expenses. Check the award period, renewal conditions and currency; a headline amount does not establish total affordability.'},
      {title:'Confirm eligibility', text:'Check degree level, subject, applicant category and any destination or residency restrictions. Some awards are automatic with admission; others require a separate form, nomination or supporting documents. Do not assume that admission makes you eligible.'},
      {title:'Keep award dates separate', text:'An award may close before admission or require an offer first. Record and check the actual award deadline and its dependency on the programme. Keep several possible funding routes rather than treating an unconfirmed award as secured.'},
      {title:'Use your own budget', text:'The optional Profile budget records an amount, currency and period. Use a consistent period when comparing it with official costs. Confirm exchange rates, living-cost assumptions and uncovered expenses separately; the profile does not guarantee a funding outcome.'},
    ],
  },
  {
    id:'after', title:'After you apply', category:'Late stage', art:'after',
    description:'Keep acknowledgements, requests, decisions and your own next action with each application.',
    article:'Keep every application’s next step visible',
    sections:[
      {title:'Record what actually happened', text:'Track each application separately. An applicant-reported submission is different from an institution-confirmed acknowledgement or decision. Keep the portal receipt, message or official record that supports the update.'},
      {title:'Follow up on requests', text:'Check the official portal and institutional messages for missing documents, interview invitations or other requests. Record the next action and deadline for that application. Uploading a file into Lumio does not submit it to the institution.'},
      {title:'Compare conditions before deciding', text:'Read offer conditions, deposit dates, funding terms and any deferral rules from the institution. Payments, declarations, signatures and offer acceptance remain your responsibility; the workspace does not take those actions for you.'},
      {title:'Keep the record current', text:'Open Plan to review the recorded requirement that needs attention. Keep waiting, decisions and outcomes attached to the relevant application rather than treating your whole shortlist as one shared status.'},
    ],
  },
] as const
type ChapterId = typeof chapters[number]['id']

/* One plate per chapter, drawn from the workspace's own illustrations. */
const chapterCovers:Record<ChapterId,string> = {
  direction:'/illustrations/campus-walk.webp',
  programme:'/illustrations/workspace-quadrangle.webp',
  writing:'/illustrations/workspace-reading-room.webp',
  funding:'/illustrations/workspace-riverwalk.webp',
  after:'/illustrations/campus-autumn-background.webp',
}

export default function GuidePage({workspace, onNavigate, onOpenApplication}: {
  workspace: Workspace
  onNavigate: (page: WorkspacePage) => void
  onOpenApplication: OpenApplication
}) {
  const [selected,setSelected]=useState<ChapterId|null>(null)
  const [remembered,setRemembered]=useState<ChapterId|null>(null)
  const headingRef=useRef<HTMLHeadingElement>(null)
  const focusHeadingOnChange=useRef(false)
  const [,updateExplore]=useCatalogueViewState('explore')
  useEffect(()=>{
    try {
      const saved=sessionStorage.getItem('lumio-guide-stage')
      const id=chapters.find(chapter=>chapter.id===saved)?.id??null
      setRemembered(id)
      setSelected(id)
    } catch {}
  },[])
  useEffect(()=>{
    if(!focusHeadingOnChange.current)return
    focusHeadingOnChange.current=false
    headingRef.current?.focus({preventScroll:true})
    headingRef.current?.scrollIntoView({behavior:'auto',block:'start'})
  },[selected])
  function select(id:ChapterId|null,moveToHeading=false) {
    focusHeadingOnChange.current=moveToHeading
    setSelected(id)
    if(id) {
      setRemembered(id)
      try {sessionStorage.setItem('lumio-guide-stage',id)} catch {}
    } else {
      try {sessionStorage.removeItem('lumio-guide-stage')} catch {}
    }
  }
  function tabKey(event:KeyboardEvent<HTMLButtonElement>,index:number) {
    const count=chapters.length+1
    const next=event.key==='Home'?0:event.key==='End'?count-1:event.key==='ArrowRight'?(index+1)%count:event.key==='ArrowLeft'?(index+count-1)%count:-1
    if(next<0)return
    event.preventDefault()
    select(next===0?null:chapters[next-1].id)
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus()
  }
  function openAction(id:ChapterId) {
    if(id==='direction')onNavigate('我的资料')
    else if(id==='writing')onNavigate('写作')
    else if(id==='after')onOpenApplication('plan',workspace.applicationId??undefined)
    else {
      onNavigate('探索')
      if(id==='funding')updateExplore({tab:'scholarships',selected:null,selectedUniversityId:null,offset:0})
      else startUniversityBrowse()
    }
  }
  const chapter=chapters.find(item=>item.id===selected)
  const chapterIndex=chapters.findIndex(item=>item.id===selected)
  const actionLabel=selected==='direction'?'Open profile':selected==='writing'?'Open writing workspace':selected==='after'?'Open application plan':selected==='funding'?'Explore scholarships':'Explore universities'
  return <div className={`page-content ${styles.guide}`}>
    <label className={styles.chapterPicker}>Chapter
      <select value={selected ?? ''} onChange={event=>select((event.target.value || null) as ChapterId|null)}>
        <option value="">All chapters</option>
        {chapters.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}
      </select>
    </label>
    <nav className={styles.guideNav} role="tablist" aria-label="Guide chapters">
      <button id="guide-tab-all" role="tab" aria-selected={!selected} aria-controls="guide-content" tabIndex={!selected?0:-1} onClick={()=>select(null)} onKeyDown={event=>tabKey(event,0)}>All chapters</button>
      {chapters.map((item,index)=><button key={item.id} id={`guide-tab-${item.id}`} role="tab" aria-selected={selected===item.id} aria-controls="guide-content" tabIndex={selected===item.id?0:-1} onClick={()=>select(item.id)} onKeyDown={event=>tabKey(event,index+1)}><FileText size={13} aria-hidden="true"/>{item.title}</button>)}
    </nav>
    <div id="guide-content" role="tabpanel" aria-labelledby={`guide-tab-${selected??'all'}`}>
      {!chapter?<><header className={styles.indexHeading}><h1 ref={headingRef} tabIndex={-1}>The application guide</h1><p>Five chapters · Practical guidance for your application workspace</p></header>
        <div className={styles.chapters}>{chapters.map((item,index)=><button key={item.id} onClick={()=>select(item.id,true)}>
          <span className={styles.chapterNumber}>{index+1}</span>
          <span className={styles.chapterPlate} aria-hidden="true"><img src={chapterCovers[item.id]} alt=""/></span>
          <div><div className={styles.metadata}><span>{item.category}</span></div><h2>{item.title}</h2><p>{item.description}</p><small>{remembered===item.id?'Open chapter again':'Start chapter'}</small></div>
        </button>)}</div>
      </>:<>
        <p className={styles.breadcrumb}><button onClick={()=>select(null,true)}>Guide</button><span>›</span>Chapter {chapterIndex+1}<span>›</span>{chapter.title}</p>
        <div className={styles.articleLayout}>
          <article className={styles.article}><header><h1 ref={headingRef} tabIndex={-1}>{chapter.article}</h1><p>{chapter.description}</p></header>
            {chapter.sections.map((section,index)=><section key={section.title} id={`guide-${chapter.id}-${index}`} tabIndex={-1}><h2>{section.title}</h2><p>{section.text}</p></section>)}
            <button className="outline-button" onClick={()=>openAction(chapter.id)}>{actionLabel}<ArrowRight size={14} aria-hidden="true"/></button>
          </article>
          <aside className={styles.contents} aria-label="On this page"><h2>On this page</h2>{chapter.sections.map((section,index)=><a key={section.title} href={`#guide-${chapter.id}-${index}`} onClick={event=>{event.preventDefault();const target=document.getElementById(`guide-${chapter.id}-${index}`);target?.scrollIntoView({behavior:'auto',block:'start'});target?.focus({preventScroll:true})}}>{section.title}</a>)}</aside>
        </div>
        <nav className={styles.nextChapter} aria-label="Chapter navigation"><span>Chapter {chapterIndex+1} of {chapters.length}</span>{chapterIndex>0&&<button onClick={()=>select(chapters[chapterIndex-1].id,true)}>Previous: {chapters[chapterIndex-1].title}</button>}{chapterIndex<chapters.length-1?<button onClick={()=>select(chapters[chapterIndex+1].id,true)}>Next: {chapters[chapterIndex+1].title} <ArrowRight size={13}/></button>:<button onClick={()=>select(null,true)}>All chapters</button>}</nav>
      </>}
    </div>
  </div>
}
