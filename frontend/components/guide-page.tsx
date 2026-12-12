'use client'

import {useEffect, useRef, useState, type KeyboardEvent} from 'react'
import {createPortal} from 'react-dom'
import {ArrowLeft, ArrowRight} from 'lucide-react'
import type {Workspace} from '@/lib/use-workspace'
import type {OpenApplication, WorkspacePage} from '@/lib/use-workspace-navigation'
import {startUniversityBrowse, useCatalogueViewState} from '@/lib/catalogue-view-state'
import CompanionArt from './companion-art'
import {StudioHeading} from './studio-heading'
import styles from './guide-page.module.css'

import {currentLanguage} from '@/lib/language'
import {guideChapters, matchesChapter, type ChapterId} from './guide-chapters'
export type {ChapterId} from './guide-chapters'

const covers: Record<ChapterId, [string, string]> = {
  direction:['campus-walk','10% 56%'],
  programme:['workspace-quadrangle','64% 50%'],
  writing:['workspace-reading-room','44% 55%'],
  funding:['campus-autumn-background','52% 60%'],
  after:['workspace-riverwalk','62% 58%'],
}

const numberOf=(index:number)=>String(index+1).padStart(2,'0')

function ChapterCover({id}:{id:ChapterId}) {
  const [name,objectPosition]=covers[id]
  return <span className={styles.plate}>
    <img src={`/illustrations/${name}.webp`} alt="" style={{objectPosition}}/>
  </span>
}

function GuideRail({onAsk}:{onAsk:()=>void}) {
  const en = currentLanguage() === 'en'
  return <aside className={styles.rail}>
    <section className={styles.instructions}>
      <h2>{en?'How to use this guide':'如何使用指南'}</h2>
      <ol>
        <li>{en?'Choose your current stage.':'选择你当前的申请阶段。'}</li>
        <li>{en?'Check the university’s website.':'到大学官网核实信息。'}</li>
        <li>{en?'Try the action at the end.':'按章节末尾的提示继续。'}</li>
      </ol>
    </section>
    <section className={styles.wren}>
      <h2><CompanionArt/>{en?'Wren suggests':'小渡的建议'}</h2>
      <blockquote>{en?'“Already know your subject? Start with chapter two.”':'“已经确定专业方向？可以先读第二章。”'}</blockquote>
      <button onClick={onAsk}>{en?'Ask where to start':'询问从哪里开始'} <ArrowRight size={13} aria-hidden="true"/></button>
    </section>
  </aside>
}

function readChapter() {
  const chapters = guideChapters(currentLanguage())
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
  const en = currentLanguage() === 'en'
  const chapters = guideChapters(currentLanguage())
  const [query,setQuery] = useState('')
  const filtered = chapters.filter(item => matchesChapter(item, query))
  const sectionCount = filtered.reduce((sum, chapter) => sum + chapter.sections.length, 0)
  const [selected,setSelected]=useState<ChapterId|null>(initialChapter ?? null)
  const [storageBlocked,setStorageBlocked]=useState(false)
  const listRef=useRef<HTMLDivElement>(null)
  const headingRef=useRef<HTMLHeadingElement>(null)
  const headingAction=useRef<'focus'|'scroll'|null>(null)
  const [,updateExplore]=useCatalogueViewState('explore')
  useEffect(()=>{
    if(initialChapter)select(initialChapter)
    else setSelected(readChapter())
  },[initialChapter])
  useEffect(()=>{
    if(!headingAction.current)return
    if(headingAction.current==='focus')headingRef.current?.focus({preventScroll:true})
    headingAction.current=null
    headingRef.current?.scrollIntoView({behavior:'auto',block:'start'})
  },[selected])
  function select(id:ChapterId|null,action:'focus'|'scroll'='focus') {
    headingAction.current=action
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
    const count=filtered.length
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
  const actions: Record<ChapterId, string> = {
    direction: en ? 'Open profile' : '打开个人资料',
    programme: en ? 'Explore universities' : '探索大学',
    writing: en ? 'Open writing workspace' : '打开写作工作区',
    funding: en ? 'Explore scholarships' : '探索奖学金',
    after: en ? 'Open application plan' : '打开申请计划',
  }
  const indexLabel = en ? allChapters || 'All chapters' : '全部章节'
  return <div className={`page-content ${styles.guide}`}>
    {storageBlocked&&<p role="status">{en?'Your browser cannot remember this chapter between visits.':'浏览器无法保留你的阅读进度。'}</p>}
    {breadcrumb&&createPortal(<>
      <span aria-hidden="true" className={styles.sep}>/</span>
      <span className={styles.category}>{chapter?.category??indexLabel}</span>
      <select aria-label={en?'Chapter':'章节'} className={styles.chapterPicker} value={selected??''} onChange={event=>{
        const next=chapters.find(item=>item.id===event.target.value)
        select(next?.id??null,'scroll')
      }}>
        <option value="">{indexLabel}</option>
        {chapters.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}
      </select>
    </>,breadcrumb)}
    {!chapter?<><StudioHeading
      headingRef={headingRef}
      title={en ? <>The application guide<span aria-hidden="true">.</span></> : '留学申请指南'}
      deck={en ? 'Start with any chapter.' : '从你需要的章节开始。'}
      metric={sectionCount}
      detail={en ? 'sections' : '节'}
    />
      <div className={styles.layout}>
        <div className={styles.index}>
          <label className={styles.search}>
            <span className="sr-only">{en ? 'Search all chapters' : '搜索全部章节'}</span>
            <input type="search" value={query} placeholder={en ? 'Search topics and chapter text' : '搜索主题和章节正文'}
              onChange={event => setQuery(event.target.value)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'ArrowDown' || event.key === 'Enter') {
                  event.preventDefault()
                  listRef.current?.querySelector('button')?.focus()
                }
              }}/>
          </label>
        <div ref={listRef} className={styles.list}>{filtered.map((item,index)=>
          <button key={item.id} className={styles.row} onClick={()=>select(item.id)} onKeyDown={event=>moveFocus(event,index)}>
            <span className={styles.num}>{numberOf(chapters.indexOf(item))}</span>
            <ChapterCover id={item.id}/>
            <span>
              <span className={styles.title}>{item.title}</span>
              <span className={styles.description}>{item.description}</span>
            </span>
            <span className={styles.open}>{en?'Open':'打开'} <ArrowRight aria-hidden="true"/></span>
          </button>)}
        </div>
          {!filtered.length && <p role="status">{en ? 'No matching chapters. Try another word.' : '没有匹配的章节，请尝试其他关键词。'}</p>}
        </div>
        <GuideRail onAsk={onAsk}/>
      </div>
    </>:<>
      <button className={styles.back} onClick={()=>select(null)}><ArrowLeft aria-hidden="true"/>{en?'All chapters':'全部章节'}</button>
      <header className={styles.chapterHead}>
        <div>
          <p className={styles.cat}><b>{en ? `Chapter ${numberOf(chapterIndex)}` : `第 ${chapterIndex+1} 章`}</b> · {chapter.category}</p>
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
          <button className={`primary-button ${styles.go}`} onClick={()=>openAction(chapter.id)}>{actions[chapter.id]}<ArrowRight size={14} aria-hidden="true"/></button>
        </article>
        <aside className={styles.contents} aria-label={en?'On this page':'本章目录'}>
          <h2>{en?'On this page':'本章目录'}</h2>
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
      <nav className={styles.next} aria-label={en?'Chapter navigation':'章节导航'}>
        <span>{en ? `Chapter ${chapterIndex+1} of ${chapters.length}` : `第 ${chapterIndex+1} 章，共 ${chapters.length} 章`}</span>
        {chapterIndex>0&&<button onClick={()=>select(chapters[chapterIndex-1].id)}>{en?'Previous: ':'上一章 · '}{chapters[chapterIndex-1].title}</button>}
        {chapterIndex<chapters.length-1
          ?<button onClick={()=>select(chapters[chapterIndex+1].id)}>{en?'Next: ':'下一章 · '}{chapters[chapterIndex+1].title} <ArrowRight size={13}/></button>
          :<button onClick={()=>select(null)}>{en?'All chapters':'全部章节'}</button>}
      </nav>
    </>}
    <p className={styles.foot}>{en?'Confirm requirements, deadlines and fees on the university’s website.':'请在大学官网核实申请要求、截止日期和费用。'}</p>
  </div>
}
