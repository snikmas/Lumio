'use client'

import {useEffect, useRef, useState, type KeyboardEvent} from 'react'
import {ArrowRight, FileText} from 'lucide-react'
import type {Workspace} from '@/lib/use-workspace'
import type {OpenApplication, WorkspacePage} from '@/lib/use-workspace-navigation'
import {startUniversityBrowse, useCatalogueViewState} from '@/lib/catalogue-view-state'
import {chapters, continueGuideChapter, emptyGuideReading, guideReadingMinutes, loadGuideReading, saveGuideReading, searchGuideChapters, toggleGuideChapter, type ChapterId, type GuideReading} from '@/lib/guide-reading'
import styles from './guide-page.module.css'


export default function GuidePage({workspace, onNavigate, onOpenApplication}: {
  workspace: Workspace
  onNavigate: (page: WorkspacePage) => void
  onOpenApplication: OpenApplication
}) {
  const [selected,setSelected]=useState<ChapterId|null>(null)
  const [reading,setReading]=useState(emptyGuideReading)
  const [readingLoaded,setReadingLoaded]=useState(false)
  const [storageUnavailable,setStorageUnavailable]=useState(false)
  const [query,setQuery]=useState('')
  const [filter,setFilter]=useState('all')
  const headingRef=useRef<HTMLHeadingElement>(null)
  const focusHeadingOnChange=useRef(false)
  const [,updateExplore]=useCatalogueViewState('explore')
  useEffect(()=>{
    const restored=loadGuideReading()
    setReading(restored.reading)
    setStorageUnavailable(!restored.available)
    setReadingLoaded(true)
    try {
      const saved=sessionStorage.getItem('lumio-guide-stage')
      const id=chapters.find(chapter=>chapter.id===saved)?.id??null
      setSelected(id)
    } catch {}
  },[])
  useEffect(()=>{
    if(!focusHeadingOnChange.current)return
    focusHeadingOnChange.current=false
    headingRef.current?.focus({preventScroll:true})
    headingRef.current?.scrollIntoView({behavior:'auto',block:'start'})
  },[selected])
  function updateReading(next:GuideReading) {
    setReading(next)
    setStorageUnavailable(!saveGuideReading(next))
  }
  function select(id:ChapterId|null,moveToHeading=false) {
    focusHeadingOnChange.current=moveToHeading
    setSelected(id)
    if(id) {
      if(readingLoaded)updateReading({...reading,lastChapter:id})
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
  const visibleChapters=searchGuideChapters(query).filter(item=>filter==='bookmarks'?reading.bookmarks.includes(item.id):filter==='unread'?!reading.read.includes(item.id):true)
  const continueId=continueGuideChapter(reading)
  const continuing=chapters.find(item=>item.id===continueId)
  const totalMinutes=chapters.reduce((sum,item)=>sum+guideReadingMinutes(item.id),0)
  function readingControls(id:ChapterId) {
    return <div className={styles.readingControls}>
      <button className="outline-button" disabled={!readingLoaded} aria-pressed={reading.read.includes(id)} aria-label={`${reading.read.includes(id)?'Mark unread':'Mark read'}: ${chapters.find(item=>item.id===id)!.title}`} onClick={()=>updateReading(toggleGuideChapter(reading,'read',id))}>{reading.read.includes(id)?'Mark unread':'Mark read'}</button>
      <button className="outline-button" disabled={!readingLoaded} aria-pressed={reading.bookmarks.includes(id)} aria-label={`${reading.bookmarks.includes(id)?'Remove bookmark':'Bookmark'}: ${chapters.find(item=>item.id===id)!.title}`} onClick={()=>updateReading(toggleGuideChapter(reading,'bookmarks',id))}>{reading.bookmarks.includes(id)?'Remove bookmark':'Bookmark'}</button>
    </div>
  }
  const actionLabel=selected==='direction'?'Open profile':selected==='writing'?'Open writing workspace':selected==='after'?'Open application plan':selected==='funding'?'Explore scholarships':'Explore universities'
  return <div className={`page-content ${styles.guide}`}>
    <nav className={styles.guideNav} role="tablist" aria-label="Guide chapters">
      <button id="guide-tab-all" role="tab" aria-selected={!selected} aria-controls="guide-content" tabIndex={!selected?0:-1} onClick={()=>select(null)} onKeyDown={event=>tabKey(event,0)}>All chapters</button>
      {chapters.map((item,index)=><button key={item.id} id={`guide-tab-${item.id}`} role="tab" aria-selected={selected===item.id} aria-controls="guide-content" tabIndex={selected===item.id?0:-1} onClick={()=>select(item.id)} onKeyDown={event=>tabKey(event,index+1)}><FileText size={13} aria-hidden="true"/>{item.title}</button>)}
    </nav>
    {storageUnavailable&&<p role="status">Browser storage is unavailable. Reading changes will last only while this guide is open.</p>}
    <div id="guide-content" role="tabpanel" aria-labelledby={`guide-tab-${selected??'all'}`}>
      {!chapter?<><header className={styles.indexHeading}><span className={styles.indexKicker}>The Lumio handbook</span><h1 ref={headingRef} tabIndex={-1}>The application guide</h1><p>{chapters.length} chapters · About {totalMinutes} minutes total, estimated at 200 words/minute</p>
          {readingLoaded&&<><p role="status">{reading.read.length} of {chapters.length} chapters read · {reading.bookmarks.length} bookmarked</p><progress aria-label="Chapters marked read" max={chapters.length} value={reading.read.length}/></>}
        </header>
        {readingLoaded&&continuing&&<div className={styles.continueReading}><div><strong>{reading.lastChapter?'Continue reading':'Start reading'}</strong><p>{continuing.title} · About {guideReadingMinutes(continuing.id)} min</p></div><button className="outline-button" onClick={()=>select(continuing.id,true)}>Open chapter <ArrowRight size={14} aria-hidden="true"/></button></div>}
        <div className={styles.searchTools}><label>Search chapters<input type="search" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Search titles and article text"/></label><label>Reading list<select value={filter} onChange={event=>setFilter(event.target.value)}><option value="all">All chapters</option><option value="unread">Unread</option><option value="bookmarks">Bookmarked</option></select></label></div>
        <p role="status">{visibleChapters.length} of {chapters.length} chapters shown</p>
        {!visibleChapters.length&&<p>No chapters match. <button className="outline-button" onClick={()=>{setQuery('');setFilter('all')}}>Show all chapters</button></p>}
        <div className={styles.chapters}>{visibleChapters.map(item=><div className={styles.chapterCard} key={item.id}><button className={styles.chapterOpen} onClick={()=>select(item.id,true)}>
          <span className={styles.chapterNumber}>{chapters.indexOf(item)+1}</span>
          <div><div className={styles.metadata}><span>{item.category} · About {guideReadingMinutes(item.id)} min read{reading.read.includes(item.id)?' · Read':''}{reading.bookmarks.includes(item.id)?' · Bookmarked':''}</span></div><h2>{item.title}</h2><p>{item.description}</p><small>{reading.lastChapter===item.id?'Open chapter again':'Start chapter'}</small></div>
        </button>{readingControls(item.id)}</div>)}</div>
        <p>Read and bookmark controls are separate. Opening a chapter does not mark it read. Progress stays in this browser.</p>
      </>:<>
        <p className={styles.breadcrumb}><button onClick={()=>select(null,true)}>Guide</button><span>›</span>Chapter {chapterIndex+1}<span>›</span>{chapter.title}</p>
        <div className={styles.articleLayout}>
          <article className={styles.article}><header><h1 ref={headingRef} tabIndex={-1}>{chapter.article}</h1><p>{chapter.description}</p><p>About {guideReadingMinutes(chapter.id)} min read · {reading.read.includes(chapter.id)?'Marked read':'Not marked read'}</p>{readingControls(chapter.id)}</header>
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
