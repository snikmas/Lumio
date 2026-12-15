'use client'

import * as responses from '@/lib/response-schemas'

import {t, type Language} from '../lib/language'
import {useCallback,useEffect,useRef,useState,type CSSProperties,type FocusEvent} from 'react'
import {Bell,Bookmark,FolderOpen,ChevronRight,ClipboardCheck,BookOpen,GraduationCap,House,Menu,PanelLeftClose,PanelLeftOpen,PenLine,Settings2,SlidersHorizontal,UserRound,X} from 'lucide-react'
import {PreparationProvider} from './preparation-provider'
import {FundingDraftProvider} from './funding-draft'
import {ChineseDisplayProvider} from '@/lib/chinese-display'
import pen from './pen-workspace.module.css'
import PenHome from './pen-home'
import FirstVisit, {useWelcome} from './first-visit'
import PenReview from './pen-review'
import PenNotifications from './pen-notifications'
import PenHelp from './pen-help'
import AgentChatPanel from './agent-chat-panel'
import CompanionArt, {CompanionAvatar} from './companion-art'
import WorkspaceSearch, {type SearchDestination} from './workspace-search'
import {useWorkspace,type CatalogueReference} from '@/lib/use-workspace'
import {ASSISTANT_NAME,BRAND_NAME} from '@/lib/branding'
import {setExploreFundingPreparation,setSavedOpportunity,openSavedSection,startUniversityBrowse,useCatalogueViewState,type SavedKind} from '@/lib/catalogue-view-state'
import {useDeadlineNotifications,type DeadlineNotification} from '@/lib/use-deadline-notifications'
import {useAssistantAppearance} from '@/lib/use-assistant-appearance'
import {useHomeJourney} from '@/lib/home-journey'
import {useWorkspaceNavigation,type ApplicationFocus,type ApplicationTab,type WorkspaceDestination,type WorkspacePage} from '@/lib/use-workspace-navigation'
import {Applications, Plan} from './connected-workspace'
import {Discovery,Saved} from './discovery-workspace'
import {Documents, type DocumentAttachmentRequest} from './documents-workspace'
import GuidePage, {type ChapterId} from './guide-page'
import {Profile} from './profile-workspace'
import {api} from '@/lib/workspace-api'
import {profileCompleteness,type ProfileFields} from '@/lib/profile-editor'
import {useWorkspaceLayout} from './workspace-layout'
import WorkspaceSettings from './workspace-settings'
import WorkspaceLanguageMenu from './workspace-language-menu'
import WritingWorkspace from './writing-workspace'
import {DeadlineNotificationsButton,SavedDeadlineWatch} from './deadline-notifications'
import FundingTracker from './funding-tracker'

const settingsSections:{value:string;label:string;zh:string;icon:typeof House}[] = [
  {value:'',label:'Settings',zh:'设置',icon:Settings2},
  {value:'agent',label:'Agent preferences',zh:'助手偏好',icon:SlidersHorizontal},
  {value:'notifications',label:'Notifications',zh:'通知',icon:Bell},
  {value:'help',label:'Help & feedback',zh:'帮助与反馈',icon:BookOpen},
]

const destinations:{label:WorkspacePage;title:string;icon:typeof House}[]=[
  {label:'首页',title:'Home',icon:House},
  {label:'探索',title:'Explore',icon:GraduationCap},
  {label:'我的资料',title:'Profile',icon:UserRound},
  {label:'写作',title:'Writing',icon:PenLine},
  {label:'收藏',title:'Saved',icon:Bookmark},
  {label:'申请',title:'Applications',icon:FolderOpen},
  {label:'审阅',title:'Review',icon:ClipboardCheck},
  {label:'指南',title:'Guide',icon:BookOpen},
]

const campusScenes: Record<WorkspacePage, 'quadrangle' | 'riverwalk' | 'reading-room'> = {
  '首页': 'riverwalk', '探索': 'quadrangle', '收藏': 'riverwalk', '申请': 'quadrangle',
  '我的资料': 'riverwalk', '文档': 'reading-room', '写作': 'reading-room',
  '审阅': 'reading-room', '指南': 'quadrangle', '设置': 'reading-room',
}

export default function ApplicationWorkspace() {
  const [language, setLanguage] = useState<Language>('en')
  function applyLanguage(next: Language) {
    document.documentElement.lang = next
    setLanguage(next)
  }
  useEffect(() => {
    try { applyLanguage(localStorage.getItem('lumio-language') === 'zh-CN' ? 'zh-CN' : 'en') } catch {}
  }, [])
  function switchLanguage(next: Language) {
    applyLanguage(next)
    try { localStorage.setItem('lumio-language', next) } catch {}
  }
  const w=useWorkspace()
  const deadlines=useDeadlineNotifications()
  const refreshDeadlines=deadlines.refresh
  const applicationRevisions=w.applications.map(app=>`${app.application_id}:${app.version}`).join('|')
  const journey=useHomeJourney(applicationRevisions)
  const [chosenHomeApplication,setChosenHomeApplication]=useState<string|null>(null)
  const [rememberedHomeApplications,setRememberedHomeApplications]=useState<(string|null)[]>([])
  // Pen keeps a completeness ring at the foot of the rail; it reads the same figure as Home.
  const [completeness,setCompleteness]=useState<number|null>(null)
  const receiveProfileFacts=useCallback((fields:ProfileFields)=>{
    setCompleteness(profileCompleteness(fields))
  },[])
  useEffect(()=>{
    let alive=true
    void api('/profile', responses.ProfileDataSchema).then(value=>{if(alive)receiveProfileFacts(value.fields)}).catch(()=>{})
    return()=>{alive=false}
  },[w.connection?.mode,receiveProfileFacts])
  useEffect(()=>{
    try {
      setRememberedHomeApplications([
        sessionStorage.getItem('lumio-home-application'),
        localStorage.getItem('lumio-home-application'),
        sessionStorage.getItem('jingdong-application-id'),
      ])
    } catch {}
  },[])
  const homeApplication=journey.applications.find(app=>app.application_id===chosenHomeApplication)
    ?? rememberedHomeApplications.map(id=>journey.ongoing.find(app=>app.application_id===id)).find(Boolean)
    ?? journey.actionable[0] ?? journey.ongoing[0] ?? journey.applications[0]
  function chooseHomeApplication(id:string) {
    setChosenHomeApplication(id)
    setRememberedHomeApplications([id])
    try {sessionStorage.setItem('lumio-home-application',id)} catch {}
    try {localStorage.setItem('lumio-home-application',id)} catch {}
  }
  useEffect(()=>{void refreshDeadlines()},[applicationRevisions,refreshDeadlines])
  const appearance=useAssistantAppearance()
  const navigation=useWorkspaceNavigation(w.applicationId,w.selectApplication)
  const {page,applicationTab,restoreEditorFocus}=navigation
  const viewedApplicationId = page === '首页' ? homeApplication?.application_id : page === '申请' ? w.applicationId : null
  const [attachmentRequest,setAttachmentRequest]=useState<DocumentAttachmentRequest|null>(null)
  const [assistantOpen,setAssistantOpen]=useState(false)
  useEffect(()=>{if(page==='设置')setAssistantOpen(false)},[page])
  const [exploreView,updateExplore]=useCatalogueViewState('explore')
  const [starterChapter,setStarterChapter]=useState<ChapterId|null>(null)
  const [feedback,setFeedback]=useState({message:'',category:0})
  const [familyView,setFamilyState]=useState('')
  function setFamilyView(value:string){
    setFamilyState(value)
    const path=window.location.hash.slice(1).split('/')[0]
    if(['explore','profile','settings'].includes(path))window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search+'#'+path+(value?'/'+value:''))
  }
  useEffect(()=>{
    const restore=()=>{const [path,value]=window.location.hash.slice(1).split('/');setFamilyState(['explore','profile','settings'].includes(path)&&['matches','tracker','experience','agent','notifications','help'].includes(value)?value:'')}
    restore();window.addEventListener('popstate',restore);window.addEventListener('hashchange',restore)
    return()=>{window.removeEventListener('popstate',restore);window.removeEventListener('hashchange',restore)}
  },[])
  const assistantLauncher=useRef<HTMLButtonElement>(null)
  const mobileAssistantLauncher=useRef<HTMLButtonElement>(null)
  const assistantOpener=useRef<HTMLElement|null>(null)
  const layout=useWorkspaceLayout()
  const [mobileOpen,setMobileOpen]=useState(false)
  const sidebarRef=useRef<HTMLElement>(null)
  const mainRef=useRef<HTMLElement>(null)
  const menuRef=useRef<HTMLButtonElement>(null)
  const accountRef=useRef<HTMLDetailsElement>(null)
  const mobileMoreRef=useRef<HTMLDetailsElement>(null)
  const returningToEditor=useRef(false)
  const [focusRequest,setFocusRequest]=useState<{target:'models'|'catalogue'}|null>(null)
  useEffect(()=>{
    if(!focusRequest)return
    const frame=requestAnimationFrame(()=>{
      const target=focusRequest.target==='models'?document.getElementById('settings-models'):mainRef.current?.querySelector<HTMLElement>('input[type="search"]')
      if(target){target.focus({preventScroll:true});target.scrollIntoView({block:'nearest'})}
    })
    return()=>cancelAnimationFrame(frame)
  },[focusRequest])
  const [guideCrumb,setGuideCrumb]=useState<HTMLSpanElement|null>(null)
  const english=language==='en'
  const fundingView=page==='探索'&&(familyView==='tracker'||(!familyView&&exploreView.tab==='scholarships'))
  const settingsSection=settingsSections.find(item=>item.value===familyView)
  const sections: Record<WorkspacePage,string> = {
    '探索': familyView==='matches'?(english?'Matches':'匹配'):familyView==='tracker'?(english?'Funding tracker':'资助跟踪'):
      fundingView?(english?'Scholarships':'奖学金'):(english?'Universities':'大学'),
    '收藏': english?'Saved':'收藏',
    '申请': applicationTab==='plan'?(english?'Plan':'申请计划'):(english?'Records':'申请记录'),
    '文档': english?'Documents':'文档',
    '设置': familyView&&settingsSection?(english?settingsSection.label:settingsSection.zh):(english?'General':'常规'),
    '首页': english?'Today':'今天',
    '我的资料': familyView==='experience'?(english?'Experience':'经历'):(english?'Facts':'基本资料'),
    '写作': english?'Drafts':'文稿',
    '审阅': english?'Profile':'个人资料',
    '指南': english?'All chapters':'章节',
  }
  const section=sections[page]
  const drawerEnabled=layout.tablet
  const mobileNavOpen=mobileOpen&&drawerEnabled
  const modalOpen=assistantOpen&&layout.assistant.compact
  useEffect(()=>{
    if(assistantOpen||!assistantOpener.current)return
    const opener=assistantOpener.current
    assistantOpener.current=null
    if(opener.isConnected&&opener.getClientRects().length&&!opener.closest('[inert]'))opener.focus()
    if(document.activeElement!==opener){
      const launcher=mobileAssistantLauncher.current?.getClientRects().length?mobileAssistantLauncher.current:assistantLauncher.current
      launcher?.focus()
    }
  },[assistantOpen])
  useEffect(()=>{if(!drawerEnabled)setMobileOpen(false)},[drawerEnabled])
  useEffect(()=>{
    const dismiss=(event:PointerEvent)=>{if(accountRef.current&&!accountRef.current.contains(event.target as Node))accountRef.current.open=false;if(mobileMoreRef.current&&!mobileMoreRef.current.contains(event.target as Node))mobileMoreRef.current.open=false}
    document.addEventListener('pointerdown',dismiss)
    return()=>document.removeEventListener('pointerdown',dismiss)
  },[])
  useEffect(()=>{
    if(!mobileNavOpen)return
    const previousOverflow=document.body.style.overflow
    document.body.style.overflow='hidden'
    const sidebar=sidebarRef.current
    sidebar?.querySelector<HTMLButtonElement>('.mobile-nav-close')?.focus()
    const handleKey=(event:globalThis.KeyboardEvent)=>{
      if(event.defaultPrevented)return
      if(event.key==='Escape'){event.preventDefault();setMobileOpen(false)}
      if(event.key!=='Tab'||!sidebar)return
      const controls=[...sidebar.querySelectorAll<HTMLElement>('button:not([disabled]),summary')].filter(el=>el.getClientRects().length>0)
      const first=controls[0],last=controls[controls.length-1]
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus()}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus()}
    }
    document.addEventListener('keydown',handleKey)
    return()=>{
      document.body.style.overflow=previousOverflow
      document.removeEventListener('keydown',handleKey)
      const restoreEditor=returningToEditor.current
      returningToEditor.current=false
      if(!restoreEditor||!restoreEditorFocus())menuRef.current?.focus()
    }
  },[mobileNavOpen,restoreEditorFocus])
  function changePage(next:WorkspacePage,destination?:WorkspaceDestination,focusMain=true) {
    if(!navigation.navigate(next,destination)){
      if(mobileNavOpen){
        returningToEditor.current=true
        setMobileOpen(false)
        if(accountRef.current)accountRef.current.open=false
      }else if(!modalOpen){
        restoreEditorFocus()
      }
      return false
    }
    setStarterChapter(null)
    setFamilyState('')
    if(mobileMoreRef.current)mobileMoreRef.current.open=false
    if(next==='设置')setAssistantOpen(false)
    setMobileOpen(false)
    if(accountRef.current)accountRef.current.open=false
    const changingTab=next==='申请'&&destination?.applicationTab&&destination.applicationTab!==applicationTab
    const changingRecord=next==='申请'&&destination?.applicationId&&destination.applicationId!==w.applicationId
    if(focusMain&&(next!==page||changingTab||changingRecord))requestAnimationFrame(()=>{
      if(next!=='探索'&&next!=='收藏')window.scrollTo(0,0)
      mainRef.current?.focus({preventScroll:true})
    })
    return true
  }
  function openCatalogue(tab:typeof exploreView.tab) {
    if(!changePage('探索'))return false
    setFamilyView('')
    updateExplore({tab,selected:null,selectedUniversityId:null,preparing:null,offset:0,programmeOffset:0,scrollY:0})
    return true
  }
  function openSaved(kind:SavedKind,id?:string) {
    if(!changePage('收藏'))return false
    openSavedSection(kind,id)
    return true
  }
  function openAssistantCatalogue() {
    if(!changePage('探索',undefined,false))return false
    const reference=w.assistantReference?.filters
    updateExplore({selected:null,selectedUniversityId:null,preparing:null,offset:0,programmeOffset:0,scrollY:0,
      ...(reference?.query!==undefined?{query:reference.query,...(exploreView.tab==='scholarships'?{scholarshipQuery:reference.query}:{})}:{}),
      ...(reference?.country!==undefined?{country:reference.country}:{}),
      ...(reference?.degree!==undefined?{degree:reference.degree}:{}),
      ...(reference?.subject!==undefined?{subject:reference.subject}:{}),
      ...(reference?.intake!==undefined?{intake:reference.intake}:{}),
      ...(reference?.funding!==undefined?{funding:reference.funding}:{}),
      ...(reference?.provider!==undefined?{provider:reference.provider}:{}),
      ...(reference?.benefit!==undefined?{benefit:reference.benefit}:{})})
    assistantOpener.current=null
    setAssistantOpen(false)
    setFocusRequest({target:'catalogue'})
    return true
  }
  function openApplication(applicationTab: ApplicationTab, applicationId?: string | null, applicationFocus?: ApplicationFocus) {
    return changePage('申请',{applicationTab,applicationId,applicationFocus},!applicationFocus)
  }
  function openApplicationRecord(applicationId?:string) {
    return openApplication('records',applicationId)
  }
  function openDocuments(applicationId:string, action:DocumentAttachmentRequest['action']) {
    if(changePage('文档'))setAttachmentRequest({applicationId,action})
  }
  function openReminderRecord(notice:DeadlineNotification) {
    if (notice.application_id !== null) return openApplication('plan',notice.application_id)
    if (notice.funding_opportunity_id) {
      if (!changePage('探索')) return false
      setExploreFundingPreparation(notice.funding_opportunity_id)
      return true
    }
    if (!notice.saved_id) return false
    if (!changePage('收藏')) return false
    setSavedOpportunity(notice.saved_id)
    requestAnimationFrame(()=>{
      window.scrollTo(0,0)
      mainRef.current?.focus({preventScroll:true})
    })
    return true
  }
  function openAssistantSettings() {
    if(!changePage('设置',undefined,false))return false
    setFamilyView('agent')
    assistantOpener.current=null
    setAssistantOpen(false)
    setFocusRequest({target:'models'})
    return true
  }
  function openAssistantResearch(jobId:string) {
    if(!changePage('探索',undefined,false))return false
    assistantOpener.current=null
    setAssistantOpen(false)
    w.focusResearchJob(jobId)
    return true
  }
  const openExplore=()=>openCatalogue('universities')
  function showAssistant(reference:CatalogueReference|null,opener:HTMLElement|null) {
    assistantOpener.current=opener??assistantLauncher.current
    w.declineAssistant()
    w.setAssistantReference(reference)
    if(assistantOpen)document.getElementById('agent-chat-panel')?.focus()
    setAssistantOpen(true)
  }
  function openAssistant() {
    const active=document.activeElement
    showAssistant(null,active instanceof HTMLElement&&active!==document.body ? active : null)
  }
  function revealMainFocus(event:FocusEvent<HTMLElement>) {
    navigation.rememberEditorControl(event)
    const target=event.target
    const main=event.currentTarget
    if(!(target instanceof HTMLElement)||target===main||target.closest('dialog[open],[aria-modal="true"]')||!window.matchMedia('(max-width:700px)').matches)return
    const topbar=main.querySelector<HTMLElement>('.topbar')
    if(topbar?.contains(target))return
    requestAnimationFrame(()=>{
      if(document.activeElement!==target||!target.isConnected||!main.contains(target))return
      const top=(topbar?.getBoundingClientRect().bottom??0)+8
      let bottom=window.innerHeight-8
      for(const chrome of [sidebarRef.current,mobileAssistantLauncher.current]){
        if(chrome?.getClientRects().length&&getComputedStyle(chrome).visibility!=='hidden')bottom=Math.min(bottom,chrome.getBoundingClientRect().top-8)
      }
      const rect=target.getBoundingClientRect()
      const delta=rect.height>bottom-top||rect.top<top?rect.top-top:rect.bottom>bottom?rect.bottom-bottom:0
      if(delta)window.scrollBy({top:delta,behavior:'instant'})
    })
  }
  const activeProfileTab=page==='文档'?'Documents':familyView==='experience'?'Experience':'Facts'
  const profileTabs=(counts?:{Experience:number;Documents:number})=><nav className={pen.tabs} aria-label={english?'Profile sections':'个人资料分区'}>
    {([['Facts','基本资料'],['Experience','经历'],['Documents','文档']] as const).map(([label,zh])=>
      <button key={label} aria-current={label===activeProfileTab?'page':undefined}
        onClick={()=>{
          if(changePage(label==='Documents'?'文档':'我的资料'))setFamilyView(label==='Experience'?'experience':'')
        }}>{english?label:zh}
          {counts&&label!=='Facts'&&<span className={pen.tabCount} aria-hidden="true">{counts[label]}</span>}
        </button>)}
  </nav>
  const navigationPage = page === '文档' ? '我的资料' : page
  const moreActive = ['收藏', '申请', '审阅', '指南', '设置'].includes(navigationPage)
  const pageTitle=navigationPage==='我的资料'?(english?'Profile':'个人资料'):
    page==='收藏'||page==='探索'?(english?'Explore':'探索'):page==='申请'?(english?'Applications':'我的申请'):t(page)
  function navigateSearch(next:SearchDestination){
    switch(next){
      case '探索':return openCatalogue('universities')
      case 'scholarships':return openCatalogue('scholarships')
      case '申请':return openApplication('records')
      case 'plan':return openApplication('plan')
      case 'matches':case 'tracker':case 'experience':case 'agent':case 'help':case 'notifications':
        if(!changePage(next==='matches'||next==='tracker'?'探索':next==='experience'?'我的资料':'设置'))return false
        setFamilyView(next)
        return true
      default:return changePage(next)
    }
  }
  const welcome=useWelcome()
  const introduction=welcome.visible && page==='首页' && journey.status==='ready' && !journey.applications.length &&
        w.recordsLoaded && !w.recordsReadError && !w.applications.length && !w.documents.length &&
        <FirstVisit dismiss={welcome.dismiss} onFunding={()=>openCatalogue('scholarships')} english={english} onSearch={(country,query)=>{
          if(!changePage('探索'))return
          startUniversityBrowse()
          updateExplore({country,query})
        }} onAsk={prompt=>{
          if(!w.chatId && !w.assistantDraft && !w.busy && !w.chatCreationPending)w.setAssistantDraft(prompt)
          openAssistant()
        }} onGuide={chapter=>{
          if(changePage('指南',undefined,false))setStarterChapter(chapter)
        }}/>
  const sidebarAction=layout.compactNavigation
    ? (english?'Expand sidebar':'展开侧栏') : (english?'Collapse sidebar':'收起侧栏')
  return <CompanionAvatar.Provider value={appearance.avatar}><PreparationProvider timezone={deadlines.inbox?.settings.timezone}><FundingDraftProvider><ChineseDisplayProvider connection={w.connection}><div data-compact-nav={layout.compactNavigation||undefined} data-studio data-campus-scene={campusScenes[page]} className={`${pen.shell} workspace-shell ${assistantOpen&&!layout.assistant.compact?'assistant-docked':''} ${assistantOpen&&layout.assistant.width>=520?'assistant-wide':''} ${layout.motion?'companion-motion-enabled':''}`} style={{'--assistant-width':`${layout.assistant.width}px`,'--sidebar-width':`${layout.sidebarWidth}px`} as CSSProperties}>
    <title>{t('{0} · 留学申请工作台', t(BRAND_NAME))}</title>
    <meta name="description" content={t('探索已核对的留学项目，整理个人资料与申请材料。')}/>
    {mobileNavOpen&&<button className="mobile-nav-backdrop" tabIndex={-1} aria-label={t("关闭导航")} onClick={()=>setMobileOpen(false)}/>}
    <aside ref={sidebarRef} id="workspace-navigation" role={mobileNavOpen?'dialog':undefined} aria-modal={mobileNavOpen?true:undefined} aria-label={t("工作台导航")} inert={modalOpen} className={`sidebar ${mobileNavOpen?'mobile-open':''}`}>
      <button className="mobile-nav-close" onClick={()=>setMobileOpen(false)} aria-label={t("关闭导航")}><X size={20}/></button>
      <button className="brand" onClick={()=>changePage('首页')} aria-label={t("{0}首页", t(BRAND_NAME))}>
        {layout.compactNavigation?<span className={pen.brandMark}>L</span>
          :<span className={pen.brandWord}>{t(BRAND_NAME)}<span className={pen.brandDot} aria-hidden="true"/></span>}
      </button>
      <nav className="side-nav" aria-label={t("主导航")}>{destinations.map(({label,title,icon:Icon})=>{
        const active = label === navigationPage
        const visible=language==='en'?title:t(label)
        return <button key={title} className={`nav-item ${active?'active':''}`} onClick={()=>navigateSearch(label)} title={visible} aria-label={label==='申请'?(english?'My applications':'查看我的申请'):label==='收藏'?(english?'Open saved':'打开收藏'):undefined} aria-current={active?'page':undefined}><Icon aria-hidden="true" size={20}/><span>{label==='申请'&&english&&layout.compactNavigation?'Apply':visible}</span></button>
      })}<details ref={mobileMoreRef} className={pen.mobileMore} onKeyDown={event=>{if(event.key==='Escape'&&event.currentTarget.open){event.preventDefault();event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus()}}}><summary aria-current={moreActive?'page':undefined}><Menu size={19}/><span>{language==='en'?'More':'更多'}</span></summary><div>
        <button onClick={()=>changePage('收藏')}>{english?'Saved':'收藏'}</button>
        <button onClick={()=>openApplication('records')}>{english?'Applications':'我的申请'}</button>
        <button onClick={()=>openApplication('plan')}>{english?'Plan':'申请计划'}</button>
        <button onClick={()=>openCatalogue('scholarships')}>{english?'Scholarships':'奖学金'}</button>
        <button onClick={()=>changePage('文档')}>{english?'Documents':'文档'}</button>
        <button onClick={()=>changePage('审阅')}>{english?'Review':'审阅'}</button>
        <button onClick={()=>changePage('指南')}>{english?'Guide':'指南'}</button>
        <button onClick={()=>changePage('设置')}>{english?'Settings':'设置'}</button>
        <WorkspaceLanguageMenu language={language} onChange={switchLanguage}/></div></details></nav>
      <div className="sidebar-bottom">
        {completeness!==null?<div className={pen.railFacts} role="img" aria-label={t("资料完整度 {0}%", completeness)}><span className="factsLine"><span>{language==='en'?'Profile knowledge':'资料完整度'}</span><b>{completeness}%</b></span><span className="factsBar"><i style={{width:`${completeness}%`}}/></span></div>:null}
        <details className="workspace-menu" ref={accountRef} data-anchor="rail" onKeyDown={event=>{if(event.key==='Escape'&&event.currentTarget.open){event.preventDefault();event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus()}}}><summary aria-label={t("打开工作台菜单")} title={t("工作台菜单")} aria-haspopup="menu"><span className="user-avatar"><CompanionArt avatar={appearance.avatar}/></span><span className={pen.accountText}><b>{t(ASSISTANT_NAME)}</b><small>{english?'Companion':'申请伙伴'}</small></span><ChevronRight className={pen.accountChevron} size={14} aria-hidden="true"/></summary><div className="workspace-menu-content"><div className="workspace-menu-head"><b>{language==='en'?'Your workspace':'你的工作台'}</b><span>{language==='en'?'Make it work your way':'按你的方式使用'}</span></div><button onClick={()=>changePage('设置')}><Settings2 size={17}/>{english?'Settings':'设置'}</button><button onClick={()=>{if(changePage('设置'))setFamilyView('agent')}}><SlidersHorizontal size={17}/>{english?'Agent preferences':'助手偏好'}</button><button onClick={()=>changePage('指南')}><BookOpen size={17}/>{t("指南与帮助")}</button></div></details>
      </div>
    </aside>
    <main data-page={page} ref={mainRef} tabIndex={-1} aria-label={t(page)} inert={modalOpen||mobileNavOpen} className="main-area" onFocusCapture={revealMainFocus} onBlurCapture={navigation.rememberEditorSelection} onSelectCapture={navigation.rememberEditorSelection}>
      <header className="topbar">
        {!layout.tablet&&layout.sidebarWidth>0&&<button className={pen.sidebarToggle} aria-label={sidebarAction} title={sidebarAction}
          aria-controls="workspace-navigation" onClick={layout.toggleNavigation}>
          {layout.compactNavigation?<PanelLeftOpen size={18}/>:<PanelLeftClose size={18}/>}
        </button>}
        <span className={pen.intake}>
          <span>{pageTitle}</span>
          {page==='指南'?<span className={pen.guideCrumb} ref={setGuideCrumb}/>:<span className={pen.crumbDetail}>
            <span className={pen.crumbSep} aria-hidden="true">/</span>
            <span className={pen.crumbNow}>{section}</span>
          </span>}
        </span>
        <div className="topbar-actions">
          <WorkspaceSearch onNavigate={navigateSearch} defaultTab={fundingView?'scholarships':'universities'}
            applications={journey.applications} onApplication={openApplicationRecord}
            onSearch={(query,tab)=>{
              if(!changePage('探索'))return false
              startUniversityBrowse()
              updateExplore(tab==='scholarships'?{tab,scholarshipQuery:query}:{tab,query})
              return true
            }}/>
          <div className={pen.bell}><DeadlineNotificationsButton notifications={deadlines} onOpenRecord={openReminderRecord} onOpenSaved={()=>changePage('收藏')} onOpenPlan={()=>openApplication('plan')}/></div>
          <button ref={assistantLauncher} className={pen.agentToggle} aria-label={language==='en'?'Open Wren':'打开小渡'} aria-controls="agent-chat-panel" aria-expanded={assistantOpen} onClick={event=>showAssistant(null,event.currentTarget)}><CompanionArt avatar={appearance.avatar}/><span className={pen.agentName}>{section&&<span className={pen.askPrefix}>{english?'Ask ':'询问 '}</span>}{t(ASSISTANT_NAME)}</span><ChevronRight aria-hidden size={15}/></button>
          {section&&<WorkspaceLanguageMenu compact language={language} onChange={switchLanguage}/>}
          <button ref={menuRef} className="mobile-menu" aria-controls="workspace-navigation"
            onClick={()=>setMobileOpen(!mobileOpen)} aria-label={t("切换侧栏")} aria-expanded={mobileOpen}><Menu size={21}/></button>
        </div>
      </header>
      {['探索','收藏','申请'].includes(page) && <nav className={pen.tabs} aria-label={english?'Explore sections':'探索分区'}>
        {([['Universities','大学'],['Scholarships','奖学金'],['Matches','匹配'],['Saved','收藏']] as const).map(([label,zh]) => <button key={label}
          aria-current={(label==='Saved' && page==='收藏') || (page==='探索' && (familyView==='matches' ? label==='Matches' : !familyView && label===(exploreView.tab==='scholarships'?'Scholarships':'Universities'))) ? 'page' : undefined}
          onClick={() => {
            if (label==='Saved') changePage('收藏')
            else if (changePage('探索')) {
              setFamilyView(label==='Matches'?'matches':'')
              if (label!=='Matches') updateExplore({tab:label==='Scholarships'?'scholarships':'universities',selected:null,selectedUniversityId:null,offset:0})
            }
          }}>{english?label:zh}</button>)}
        <button aria-current={page==='申请' && applicationTab==='records' ? 'page' : undefined}
          onClick={() => openApplication('records')}>{language==='en'?'Applications':'我的申请'}</button>
        <button aria-current={page==='申请' && applicationTab==='plan' ? 'page' : undefined}
          onClick={() => openApplication('plan')}>{language==='en'?'Plan':'申请计划'}</button>
      </nav>}
      {w.error&&<div className="connection-notice" role="alert"><p>{w.error}</p><button className="outline-button" onClick={()=>{w.clearError();void w.refresh()}}>{t("重新读取记录")}</button>{w.uncertain&&<><button className="outline-button" disabled={w.busy} onClick={()=>void w.retry()}>{t("重试同一请求")}</button><button className="outline-button" disabled={w.busy} onClick={w.acknowledge}>{t("已检查记录，结束重试")}</button></>}<details><summary>{t("恢复选项")}</summary><button className="outline-button" onClick={()=>{w.selectChat(null);w.selectApplication(null)}} disabled={w.busy||w.uncertain}>{t("清除页面选择")}</button></details></div>}

      {page==='首页'?<PenHome introduction={introduction} workspace={w} journey={journey} selectedApplicationId={homeApplication?.application_id??null} onOpenDocuments={id=>openDocuments(id,'upload')} onOpenSaved={openSaved} onNavigate={next=>next==='申请'?openApplication('plan',homeApplication?.application_id):changePage(next)} onSelectApplication={chooseHomeApplication} onOpenAction={(id,requirementId)=>requirementId?openApplication('records',id,{kind:'requirement',id:requirementId}):openApplicationRecord(id)} onAsk={openAssistant} onOpenFunding={()=>openCatalogue('scholarships')}/>:page==='审阅'?<PenReview onWriting={()=>changePage('写作')} onAsk={openAssistant}/>:page==='探索'&&familyView==='tracker'?<FundingTracker onCompare={()=>openCatalogue('universities')} workspace={w} onOpenSaved={id=>openSaved('scholarship',id)} onJourneySaved={()=>{journey.refresh();void w.refresh()}} openApplication={openApplicationRecord} onExplore={()=>openCatalogue('scholarships')} renderDeadlineWatch={id=><SavedDeadlineWatch key={id} id={id} notifications={deadlines}/>}/>:page==='探索'&&familyView==='matches'?<PenReview matches onWriting={()=>{setFamilyView('');updateExplore({tab:'universities',selected:null,selectedUniversityId:null,offset:0});changePage('探索')}} onAsk={openAssistant}/>:page==='探索'?<Discovery workspace={w} onPrepare={openApplicationRecord} onAsk={showAssistant} onOpenAssistant={openAssistant} onTracker={()=>setFamilyView('tracker')} onBookmarkChange={refreshDeadlines} renderDeadlineWatch={id=><SavedDeadlineWatch key={id} id={id} notifications={deadlines}/>}/>:
       page==='收藏'?<Saved workspace={w} onPrepare={openApplicationRecord} onAsk={showAssistant} onOpenAssistant={openAssistant} onExplore={openExplore} onPlan={()=>openApplication('plan')} onBookmarkChange={refreshDeadlines} renderDeadlineWatch={id=><SavedDeadlineWatch key={id} id={id} notifications={deadlines}/>}/>:
       page==='我的资料'?<Profile workspace={w} tabs={profileTabs} onAsk={openAssistant} onDocuments={()=>changePage('文档')} onDirtyChange={navigation.onProfileDirtyChange} onFactsChange={receiveProfileFacts} section={familyView==='experience'?'experience':'facts'}/>:
       page==='文档'?<Documents tabs={profileTabs()} workspace={w} attachmentRequest={attachmentRequest} onAttachmentRequestHandled={()=>setAttachmentRequest(null)} onStartWriting={()=>changePage('写作')} openDraft={draftId=>changePage('写作',{draftId})}/>:
       page==='写作'?<WritingWorkspace key={navigation.writingEntry} workspace={w} onAsk={openAssistant} onDraftChange={navigation.rememberWritingDraft} draftId={navigation.writingDraftId} onDirtyChange={navigation.onWritingDirtyChange}/>:
       page==='申请' && applicationTab==='plan' ? <Plan workspace={w}
         onJourneySaved={() => {journey.refresh(); void w.refresh()}}
         onDeadlineConfirmed={refreshDeadlines} openApplication={openApplicationRecord} onExplore={openExplore}/> :
       page==='申请'?<Applications workspace={w} journey={journey} focus={navigation.applicationFocus} openDocuments={openDocuments} onSelectApplication={id=>changePage('申请',{applicationId:id,applicationTab:'records'})} openAssistant={openAssistant} openPlan={id=>openApplication('plan',id)} onExplore={openExplore}/>:
       page==='设置'?<div className={pen.settingsShell}>
         <nav className={pen.settingsNav} aria-label={language==='en'?'Settings sections':'设置分区'}>
           <p className={pen.settingsNavLabel}>{language==='en'?'Settings':'设置'}</p>
           {settingsSections.map(({value,label,zh,icon:Icon})=><button type="button" key={label} aria-current={familyView===value?'page':undefined} onClick={()=>{if(changePage('设置'))setFamilyView(value)}}><Icon size={17} aria-hidden="true"/><span>{english?label:zh}</span></button>)}
           <div className={pen.settingsNavFoot}><button type="button" className={pen.settingsAgent} onClick={openAssistant} aria-label={language==='en'?'Open Wren from settings':'在设置中打开小渡'}><CompanionArt avatar={appearance.avatar}/><span>{language==='en'?'Continue with Wren':'与小渡继续'}</span></button></div>
         </nav>
         <div className={pen.settingsBody}>
           <div hidden={familyView==='notifications'||familyView==='help'}><WorkspaceSettings language={language} onLanguageChange={switchLanguage} timezone={deadlines.inbox?.settings.timezone} section={familyView==='agent'?'agent':'general'} onOpenAssistant={openAssistant} onDirtyChange={navigation.onSettingsDirtyChange} appearance={appearance} workspace={w} motion={layout.motion} onMotionChange={layout.setMotion} onResetLayout={layout.reset} layoutStorageUnavailable={layout.storageUnavailable}/></div>
           {familyView==='notifications'&&<PenNotifications notifications={deadlines} onOpen={openReminderRecord}/>}
           {familyView==='help'&&<PenHelp feedback={feedback} onFeedback={setFeedback} onGuide={chapter=>{if(changePage('指南',undefined,false))setStarterChapter(chapter)}} onSettings={()=>{if(changePage('设置'))setFamilyView('agent')}}/>}
         </div>
       </div>:<GuidePage breadcrumb={guideCrumb} allChapters={section} initialChapter={starterChapter} workspace={w} onAsk={openAssistant} onNavigate={changePage} onOpenApplication={openApplication}/>}
    </main>
    <button ref={mobileAssistantLauncher} hidden={assistantOpen} className={pen.mobileLauncher} aria-label={t('问{0}',t(ASSISTANT_NAME))} aria-controls="agent-chat-panel" aria-expanded={assistantOpen} onClick={event=>showAssistant(null,event.currentTarget)}><CompanionArt avatar={appearance.avatar}/><span>{t(ASSISTANT_NAME)}</span><span aria-hidden="true">›</span></button>
    <div className="assistant-host" inert={mobileNavOpen}>
      <AgentChatPanel page={page==='探索'&&familyView==='matches'?'审阅':page} funding={fundingView} avatar={appearance.avatar} workspace={w} open={assistantOpen} onOpenChange={setAssistantOpen}
        layout={layout.assistant} viewedApplicationId={viewedApplicationId} viewedApplicationKey={`${page}:${applicationTab}:${viewedApplicationId??''}`} journeyApplications={journey.applications} onOpenResearch={openAssistantResearch} onOpenSettings={openAssistantSettings} onOpenCatalogue={openAssistantCatalogue} onAttach={()=>{if(changePage('文档')&&modalOpen)setAssistantOpen(false)}}
        onOpenApplication={(applicationId,portalReview)=>{
          if(portalReview&&portalReview.application_id!==applicationId)return
          const opened=portalReview?openApplication('records',applicationId,{kind:'portal_review',reference:{...portalReview}}):openApplicationRecord(applicationId)
          if(opened&&(portalReview||modalOpen)){assistantOpener.current=null;setAssistantOpen(false)}
        }}/>
    </div>
  </div></ChineseDisplayProvider></FundingDraftProvider></PreparationProvider></CompanionAvatar.Provider>
}
