'use client'

import {useEffect, useRef, useState} from 'react'
import {ArrowRight, Search, X} from 'lucide-react'
import {currentLanguage} from '@/lib/language'
import type {WorkspacePage} from '@/lib/use-workspace-navigation'
import styles from './pen-workspace.module.css'

const places: {page:WorkspacePage; en:string; zh:string}[] = [
  {page:'首页',en:'Today',zh:'今天'}, {page:'申请',en:'Your route',zh:'申请路线'},
  {page:'探索',en:'Explore programmes and funding',zh:'探索项目与资助'},
  {page:'收藏',en:'Saved plan',zh:'收藏计划'}, {page:'我的资料',en:'About you',zh:'个人资料'},
  {page:'文档',en:'Documents',zh:'文档'}, {page:'写作',en:'Writing',zh:'写作'},
  {page:'审阅',en:'Review',zh:'审阅'}, {page:'指南',en:'Guide',zh:'指南'}, {page:'设置',en:'Settings',zh:'设置'},
]

/** Navigation goes through the workspace's unsaved-change guard. */
export default function WorkspaceSearch({onNavigate,onSearch}:{onNavigate:(page:WorkspacePage)=>boolean;onSearch:(query:string)=>boolean}) {
  const dialog=useRef<HTMLDialogElement>(null)
  const input=useRef<HTMLInputElement>(null)
  const [query,setQuery]=useState('')
  const en=currentLanguage()==='en'
  function open(){if(!dialog.current?.open){dialog.current?.showModal();input.current?.focus()}}
  function close(){dialog.current?.close()}
  useEffect(()=>{
    const shortcut=(event:KeyboardEvent)=>{if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='k'){event.preventDefault();open()}}
    document.addEventListener('keydown',shortcut)
    return()=>document.removeEventListener('keydown',shortcut)
  },[])
  return <>
    <button className={styles.searchButton} onClick={open} aria-label={en?'Search workspace':'搜索工作台'}><Search size={15}/><span>{en?'Find something':'搜索'}</span><kbd>⌘ K</kbd></button>
    <dialog ref={dialog} className={styles.searchDialog} aria-label={en?'Search workspace':'搜索工作台'} onClick={event=>{if(event.target===event.currentTarget)close()}}>
      <form onSubmit={event=>{
        event.preventDefault()
        const term=query.trim()
        if(!term)return
        const exact=places.find(place=>(en?place.en:place.zh).toLowerCase()===term.toLowerCase())
        if(exact?onNavigate(exact.page):onSearch(term))close()
      }}>
        <label><Search size={18}/><input ref={input} value={query} onChange={event=>setQuery(event.target.value)} placeholder={en?'A page, a university, a programme…':'页面、大学、项目…'} aria-label={en?'Search':'搜索'} maxLength={200}/></label>
        <button type="button" onClick={close} aria-label={en?'Close search':'关闭搜索'}><X size={18}/></button>
      </form>
      <nav aria-label={en?'Workspace destinations':'工作台页面'}>{places.filter(place=>(en?place.en:place.zh).toLowerCase().includes(query.trim().toLowerCase())).map(place=><button type="button" key={place.page} onClick={()=>{if(onNavigate(place.page))close()}}>{en?place.en:place.zh}<ArrowRight size={15}/></button>)}</nav>
      {query.trim()&&<button className={styles.catalogueSearch} onClick={()=>{if(onSearch(query.trim()))close()}}><Search size={16}/>{en?'Search the catalogue for':'搜索目录：'} “{query.trim()}”</button>}
    </dialog>
  </>
}
