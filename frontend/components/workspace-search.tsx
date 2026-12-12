'use client'

import {useEffect, useRef, useState} from 'react'
import {ArrowRight, Search, X} from 'lucide-react'
import {currentLanguage} from '@/lib/language'
import {useApplicationLabel} from '@/lib/academic-names'
import type {HomeJourneyApplication} from '@/lib/home-journey'
import type {WorkspacePage} from '@/lib/use-workspace-navigation'
import type {ExploreTab} from '@/lib/catalogue-view-state'
import styles from './pen-workspace.module.css'

export type SearchDestination = WorkspacePage | 'plan' | 'scholarships' | 'matches' | 'tracker'
  | 'experience' | 'agent' | 'notifications' | 'help'

const places: [SearchDestination,string,string,...string[]][] = [
  ['首页','Home','首页','Today','今天'],
  ['探索','Universities','大学','Explore','探索','Programmes','Programs','Explore programmes and funding'],
  ['scholarships','Scholarships','奖学金','Funding','资助','Scholarship'],
  ['matches','Matches','匹配','匹配结果'],
  ['收藏','Saved','收藏','Saved plan','收藏计划','Shortlist'],
  ['申请','Applications','我的申请','Application','申请','Records','申请记录'],
  ['plan','Plan','申请计划','Your route','申请路线','Application plan','计划'],
  ['tracker','Funding tracker','资助跟踪','Tracker','奖学金跟踪'],
  ['我的资料','Profile','个人资料','About you','我的资料','Facts','基本资料'],
  ['experience','Experience','经历'],
  ['文档','Documents','文档','Files','材料'],
  ['写作','Writing','写作','Drafts','草稿'],
  ['审阅','Review','审阅'],
  ['指南','Guide','指南'],
  ['设置','Settings','设置'],
  ['agent','Agent preferences','助手偏好','Wren','助手设置'],
  ['notifications','Notifications','通知','Reminders','提醒'],
  ['help','Help & feedback','帮助与反馈','Help','Feedback','帮助','反馈'],
]

type Props = {
  onNavigate: (destination:SearchDestination)=>boolean
  onSearch: (query:string, tab:ExploreTab)=>boolean
  defaultTab: ExploreTab
  applications: readonly HomeJourneyApplication[]
  onApplication: (id:string)=>boolean
}

export default function WorkspaceSearch({onNavigate,onSearch,defaultTab,applications,onApplication}:Props) {
  const dialog=useRef<HTMLDialogElement>(null)
  const input=useRef<HTMLInputElement>(null)
  const [query,setQuery]=useState('')
  const [mac,setMac]=useState(false)
  const en=currentLanguage()==='en'
  const applicationLabel=useApplicationLabel()
  function open(){
    if(dialog.current?.open || document.querySelector('dialog[open], [aria-modal=true]'))return
    setQuery('')
    dialog.current?.showModal()
    dialog.current?.scrollTo(0,0)
    input.current?.focus()
  }
  function close(){dialog.current?.close()}
  useEffect(()=>{
    setMac(/Mac|iPhone|iPad/.test(navigator.platform))
    const shortcut=(event:KeyboardEvent)=>{
      if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='k'&&!event.defaultPrevented){
        event.preventDefault()
        open()
      }
    }
    document.addEventListener('keydown',shortcut)
    return()=>document.removeEventListener('keydown',shortcut)
  },[])

  const term=query.trim()
  const needle=term.toLowerCase()
  const pages=places.flatMap(([page,...names])=>{
    const terms=names.map(name=>name.toLowerCase())
    if(!terms.some(name=>name.includes(needle)))return []
    return [{key:page,label:en?names[0]:names[1],exact:terms.includes(needle),go:()=>onNavigate(page)}]
  })
  const titles=term?applications.map(app=>[
    applicationLabel(app.target,app.application_kind,app.scholarship_name),
    app.target.campus,app.target.study_mode,
  ].filter(Boolean).join(' · ')):[]
  const counts=new Map<string,number>()
  for(const title of titles)counts.set(title,(counts.get(title)??0)+1)
  const records=titles.flatMap((title,index)=>{
    const id=applications[index].application_id
    const label=counts.get(title)===1?title:title+' · #'+id.slice(-8)
    if(!label.toLowerCase().includes(needle))return []
    return [{key:id,label:(en?'Application · ':'申请 · ')+label,
      exact:label.toLowerCase()===needle,go:()=>onApplication(id)}]
  })
  const tabs:ExploreTab[]=defaultTab==='scholarships'?['scholarships','universities']:['universities','scholarships']
  const searches=term?tabs.map(tab=>({
    key:'search-'+tab,
    label:(tab==='universities'?(en?'Search the catalogue for':'搜索大学和项目'):(en?'Search scholarships for':'搜索奖学金'))+' “'+term+'”',
    go:()=>onSearch(term,tab),
  })):[]
  const links=[...pages,...records]
  const results=[...links.filter(link=>link.exact),...searches,...links.filter(link=>!link.exact)]
  const title=en?'Search workspace':'搜索工作台'
  return <>
    <button className={styles.searchButton} onClick={open} aria-label={title} aria-haspopup="dialog">
      <Search size={15}/><span>{en?'Search':'搜索'}</span><kbd>{mac?'⌘ K':'Ctrl K'}</kbd>
    </button>
    <dialog ref={dialog} className={styles.searchDialog} aria-label={title}
      onClick={event=>{if(event.target===event.currentTarget)close()}}
      onKeyDown={event=>{
        if(event.nativeEvent.isComposing||!['ArrowUp','ArrowDown'].includes(event.key))return
        const buttons=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('nav button'))
        const index=buttons.findIndex(button=>button===event.target)
        if(index<0&&event.target!==input.current)return
        event.preventDefault()
        const next=event.key==='ArrowDown'?index+1:index<0?buttons.length-1:index-1
        const target=buttons[next]??input.current
        target?.focus()
      }}>
      <form onSubmit={event=>{
        event.preventDefault()
        if(term&&results[0]?.go())close()
      }}>
        <label><Search size={18}/><input data-paper-field ref={input} value={query} onChange={event=>setQuery(event.target.value)}
          placeholder={en?'Page, application, university or scholarship':'页面、申请、大学或奖学金'}
          aria-label={en?'Search':'搜索'} maxLength={200}/></label>
        <button type="button" onClick={close} aria-label={en?'Close search':'关闭搜索'}><X size={18}/></button>
      </form>
      <nav aria-label={en?'Workspace destinations':'工作台页面'}>
        {results.map(({key,label,go})=><button type="button" key={key} onClick={()=>{if(go())close()}}>
          <span>{label}</span><ArrowRight size={15} aria-hidden/>
        </button>)}
      </nav>
    </dialog>
  </>
}
