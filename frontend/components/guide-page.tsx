'use client'

import {useEffect, useRef, useState, type KeyboardEvent} from 'react'
import {createPortal} from 'react-dom'
import {ArrowLeft, ArrowRight} from 'lucide-react'
import type {Workspace} from '@/lib/use-workspace'
import type {OpenApplication, WorkspacePage} from '@/lib/use-workspace-navigation'
import {startUniversityBrowse, useCatalogueViewState} from '@/lib/catalogue-view-state'
import {StudioHeading} from './studio-heading'
import styles from './guide-page.module.css'

const chapters = [
  {
    id:'direction', title:'Before you start', category:'Foundations',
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
    id:'programme', title:'Choosing programmes', category:'Shortlisting',
    description:'Compare official entry requirements, course structure and deadlines before you build a shortlist.',
    article:'Read requirements without filling the gaps yourself',
    sections:[
      {title:'Compare like with like', text:'Use Explore to narrow the university directory by destination and degree. Compare the qualification, intake and subject—not just programme names. For a taught degree, inspect modules, project work and placement arrangements. For research, check supervision and funding conditions.'},
      {title:'Read the exact requirements', text:'Open the official source and check academic, subject, language and document requirements individually. A grade requirement does not replace a prerequisite module. Requirements may differ by intake and applicant category; unresolved differences should remain marked for checking.'},
      {title:'Separate the deadlines', text:'Confirm the programme and intake first, then check whether international applicants have a separate deadline. Admission, scholarships and document submission can close on different dates. Check the institution’s timezone as well as the date.'},
      {title:'Turn a shortlist into preparation', text:'Saving a programme keeps it as a candidate. Open the saved programme, start preparation, inspect the sourced preview and confirm the application. That application then has its own checklist, documents and next action.'},
    ],
  },
  {
    id:'writing', title:'Writing statements', category:'Writing',
    description:'Answer the official question with specific evidence, keep your voice, and revise a saved draft.',
    article:'Write to the actual question',
    sections:[
      {title:'Keep the brief beside you', text:'Read the exact statement prompt and official word limit in the application portal. Save the draft first, then add the official prompt and word limit in Writing. Check them against the portal before you export.'},
      {title:'Use evidence, not a template', text:'Choose experiences that explain why this subject is a sensible next step. Describe your own contribution and result, then connect them to what you want to learn. A possible outline is motivation, relevant evidence, programme connection and next steps; adapt it to the question rather than treating it as a rule.'},
      {title:'Save before checking', text:'Writing saves drafts locally and retains revisions. Save the current text before running local structure and formatting checks. Those checks report counts and self-review questions; they do not provide an admissions score or an independent reader verdict. Preview a formatting proposal before accepting it.'},
      {title:'Export the right version', text:'Choose a saved version when exporting. Download DOCX, PDF or TXT, use print, or store a supported export in Documents. Unsaved text is not part of that saved-version export. Check the final file against the application portal’s instructions.'},
    ],
  },
  {
    id:'funding', title:'Funding', category:'Funding',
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
    id:'after', title:'After you apply', category:'Late stage',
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

const covers: Record<ChapterId, [string, string]> = {
  direction:['campus-walk','10% 56%'],
  programme:['workspace-quadrangle','64% 50%'],
  writing:['workspace-reading-room','44% 55%'],
  funding:['campus-autumn-background','52% 60%'],
  after:['workspace-riverwalk','62% 58%'],
}

const sectionCount=chapters.reduce((total,chapter)=>total+chapter.sections.length,0)
const numberOf=(index:number)=>String(index+1).padStart(2,'0')

function ChapterCover({id}:{id:ChapterId}) {
  const [name,objectPosition]=covers[id]
  return <span className={styles.plate}>
    <img src={`/illustrations/${name}.webp`} alt="" style={{objectPosition}}/>
  </span>
}

function GuideRail({onAsk}:{onAsk:()=>void}) {
  return <aside className={styles.rail}>
    <section className={styles.instructions}>
      <h2>How to use this</h2>
      <ol>
        <li><div><b>Read one chapter before the step</b>Each one matches a stage on your route.</div></li>
        <li><div><b>Keep the official page open</b>Check the institution’s wording as you go.</div></li>
        <li><div><b>Try the action at the end</b>Each chapter takes you to the relevant part of your workspace.</div></li>
      </ol>
      <p>Use the guide alongside your own application records.</p>
    </section>
    <section className={styles.wren}>
      <h2><img src="/workspace/art/scout.webp" alt=""/>Wren suggests</h2>
      <blockquote>“Start with chapter one if your record is thin. Start with chapter two if you already know your subject.”</blockquote>
      <button onClick={onAsk}>Ask where to start <ArrowRight size={13} aria-hidden="true"/></button>
    </section>
  </aside>
}

function readChapter() {
  try {
    const saved=sessionStorage.getItem('lumio-guide-stage')
    return chapters.find(chapter=>chapter.id===saved)?.id??null
  } catch(error) {
    if(!(error instanceof DOMException&&error.name==='SecurityError'))throw error
    return null
  }
}

export default function GuidePage({breadcrumb,allChapters,initialChapter,workspace, onNavigate, onOpenApplication, onAsk}: {
  breadcrumb: HTMLSpanElement|null
  allChapters?: string
  initialChapter?: ChapterId|null
  onAsk: () => void
  workspace: Workspace
  onNavigate: (page: WorkspacePage) => void
  onOpenApplication: OpenApplication
}) {
  const [selected,setSelected]=useState<ChapterId|null>(null)
  const [storageBlocked,setStorageBlocked]=useState(false)
  const headingRef=useRef<HTMLHeadingElement>(null)
  const focusHeadingOnChange=useRef(false)
  const [,updateExplore]=useCatalogueViewState('explore')
  useEffect(()=>{
    if(initialChapter)select(initialChapter,true)
    else setSelected(readChapter())
  },[initialChapter])
  useEffect(()=>{
    if(!focusHeadingOnChange.current)return
    focusHeadingOnChange.current=false
    headingRef.current?.focus({preventScroll:true})
    headingRef.current?.scrollIntoView({behavior:'auto',block:'start'})
  },[selected])
  function select(id:ChapterId|null,moveToHeading=false) {
    focusHeadingOnChange.current=moveToHeading
    setSelected(id)
    try {
      if(id)sessionStorage.setItem('lumio-guide-stage',id)
      else sessionStorage.removeItem('lumio-guide-stage')
      setStorageBlocked(false)
    } catch(error) {
      if(!(error instanceof DOMException&&['SecurityError','QuotaExceededError'].includes(error.name)))throw error
      setStorageBlocked(true)
    }
  }
  function moveFocus(event:KeyboardEvent<HTMLButtonElement>,index:number) {
    const count=chapters.length
    const targets:Record<string,number>={
      Home:0,End:count-1,ArrowRight:(index+1)%count,ArrowDown:(index+1)%count,
      ArrowLeft:(index+count-1)%count,ArrowUp:(index+count-1)%count,
    }
    const next=targets[event.key]
    if(next===undefined)return
    event.preventDefault()
    event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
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
    {storageBlocked&&<p role="status">Your browser cannot remember this chapter between visits.</p>}
    {breadcrumb&&createPortal(<>
      <span aria-hidden="true" className={styles.sep}>/</span>
      <span className={styles.category}>{chapter?.category??allChapters}</span>
      <select aria-label="Chapter" className={styles.chapterPicker} value={selected??''} onChange={event=>{
        const next=chapters.find(item=>item.id===event.target.value)
        select(next?.id??null)
      }}>
        <option value="">{allChapters}</option>
        {chapters.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}
      </select>
    </>,breadcrumb)}
    {!chapter?<><StudioHeading
      eyebrow="Guide · Five chapters"
      headingRef={headingRef}
      title={<>The application guide<span aria-hidden="true">.</span></>}
      deck="Practical guidance for each stage of the journey. It describes what this workspace can and cannot do — and where you still have to check the institution's own page."
      metric={sectionCount}
      detail={<>sections<br/>read in any order</>}
    />
      <div className={styles.layout}>
        <div className={styles.list}>{chapters.map((item,index)=>
          <button key={item.id} className={styles.row} onClick={()=>select(item.id,true)} onKeyDown={event=>moveFocus(event,index)}>
            <span className={styles.num}>{numberOf(index)}</span>
            <ChapterCover id={item.id}/>
            <span>
              <span className={styles.cat}>{item.category}</span>
              <span className={styles.title}>{item.title}</span>
              <span className={styles.description}>{item.description}</span>
            </span>
            <span className={styles.open}>Open <ArrowRight aria-hidden="true"/></span>
          </button>)}
        </div>
        <GuideRail onAsk={onAsk}/>
      </div>
    </>:<>
      <button className={styles.back} onClick={()=>select(null,true)}><ArrowLeft aria-hidden="true"/>All chapters</button>
      <header className={styles.chapterHead}>
        <div>
          <p className={styles.cat}><b>Chapter {numberOf(chapterIndex)}</b> · {chapter.category}</p>
          <h1 ref={headingRef} tabIndex={-1}>{chapter.article}</h1>
          <p className={styles.deck}>{chapter.description}</p>
        </div>
        <ChapterCover id={chapter.id}/>
      </header>
      <div className={styles.body}>
        <article className={styles.article}>
          {chapter.sections.map((section,index)=>
            <section key={section.title} id={`guide-${chapter.id}-${index}`} tabIndex={-1}>
              <h2><i aria-hidden="true">{numberOf(index)}</i>{section.title}</h2>
              <p>{section.text}</p>
            </section>)}
          <button className={`primary-button ${styles.go}`} onClick={()=>openAction(chapter.id)}>{actionLabel}<ArrowRight size={14} aria-hidden="true"/></button>
        </article>
        <aside className={styles.contents} aria-label="On this page">
          <h2>On this page</h2>
          <ol>{chapter.sections.map((section,index)=><li key={section.title}>
            <a href={`#guide-${chapter.id}-${index}`} onClick={event=>{
              event.preventDefault()
              const target=document.getElementById(`guide-${chapter.id}-${index}`)
              target?.scrollIntoView({block:'start'})
              target?.focus({preventScroll:true})
            }}><span aria-hidden="true">{numberOf(index)}</span>{section.title}</a>
          </li>)}</ol>
        </aside>
      </div>
      <nav className={styles.next} aria-label="Chapter navigation">
        <span>Chapter {chapterIndex+1} of {chapters.length}</span>
        {chapterIndex>0&&<button onClick={()=>select(chapters[chapterIndex-1].id,true)}>Previous: {chapters[chapterIndex-1].title}</button>}
        {chapterIndex<chapters.length-1
          ?<button onClick={()=>select(chapters[chapterIndex+1].id,true)}>Next: {chapters[chapterIndex+1].title} <ArrowRight size={13}/></button>
          :<button onClick={()=>select(null,true)}>All chapters</button>}
      </nav>
    </>}
    <p className={styles.foot}>Guidance only. Always confirm requirements, deadlines and fees on the institution’s own page.</p>
  </div>
}
