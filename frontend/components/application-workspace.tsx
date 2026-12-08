'use client'

import {t, type Language} from '../lib/language'
import {useEffect,useRef,useState,type CSSProperties,type FocusEvent} from 'react'
import {Bookmark,ClipboardCheck,BookOpen,Compass,FileText,FolderCheck,GraduationCap,House,Menu,PenLine,Settings2,UserRound,X} from 'lucide-react'
import {ChineseDisplayProvider} from '@/lib/chinese-display'
import pen from './pen-workspace.module.css'
import PenHome from './pen-home'
import PenReview from './pen-review'
import PenNotifications from './pen-notifications'
import PenHelp from './pen-help'
import AgentChatPanel from './agent-chat-panel'
import CompanionArt from './companion-art'
import WorkspaceSearch from './workspace-search'
import WorkspaceRoute from './workspace-route'
import {useWorkspace,type CatalogueReference} from '@/lib/use-workspace'
import {ASSISTANT_NAME,BRAND_NAME} from '@/lib/branding'
import {setExploreFundingPreparation,setSavedOpportunity,openSavedSection,startUniversityBrowse,useCatalogueViewState,type SavedKind} from '@/lib/catalogue-view-state'
import {useDeadlineNotifications,type DeadlineNotification} from '@/lib/use-deadline-notifications'
import {useAssistantAppearance} from '@/lib/use-assistant-appearance'
import {useHomeJourney} from '@/lib/home-journey'
import {useWorkspaceNavigation,type ApplicationFocus,type ApplicationTab,type WorkspaceDestination,type WorkspacePage} from '@/lib/use-workspace-navigation'
import {Applications,Plan} from './connected-workspace'
import {Discovery,Saved} from './discovery-workspace'
import {Documents, type DocumentAttachmentRequest} from './documents-workspace'
import GuidePage from './guide-page'
import {Profile} from './profile-workspace'
import {useWorkspaceLayout} from './workspace-layout'
import WorkspaceSettings from './workspace-settings'
import HomeWorkspace from './home-workspace'
import WorkspaceLanguageMenu from './workspace-language-menu'
import WritingWorkspace from './writing-workspace'
import {DeadlineNotificationsButton,SavedDeadlineWatch} from './deadline-notifications'
import FundingTracker from './funding-tracker'

const destinations:{label:WorkspacePage;title:string;icon:typeof House}[]=[
  {label:'首页',title:'Today',icon:House},{label:'申请',title:'Route',icon:Compass},
  {label:'探索',title:'Explore',icon:GraduationCap},{label:'收藏',title:'Plan',icon:Bookmark},
  {label:'写作',title:'Write',icon:PenLine},{label:'审阅',title:'Review',icon:ClipboardCheck},
  {label:'探索',title:'Money',icon:FolderCheck},{label:'指南',title:'Guide',icon:BookOpen},
  {label:'我的资料',title:'About you',icon:UserRound},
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
  const mobileNavOpen=mobileOpen&&layout.mobile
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
  useEffect(()=>{if(!layout.mobile)setMobileOpen(false)},[layout.mobile])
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
  function openApplication(tab:ApplicationTab,applicationId?:string|null,applicationFocus?:ApplicationFocus) {
    return changePage('申请',{applicationTab:tab,applicationId,applicationFocus},!applicationFocus)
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
  function resumeFromHome(applicationId?:string) {
    if(typeof applicationId==='string'&&applicationId)openApplicationRecord(applicationId)
    else if(changePage('探索'))openAssistant()
  }
  function navigateFromHome(next: WorkspacePage) {
    if (changePage(next) && next === '探索') startUniversityBrowse()
  }
  const openExplore=()=>changePage('探索')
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
  return <ChineseDisplayProvider connection={w.connection}><div data-campus-scene={campusScenes[page]} className={`${pen.shell} workspace-shell ${assistantOpen&&!layout.assistant.compact?'assistant-docked':''} ${assistantOpen&&layout.assistant.width>=520?'assistant-wide':''} ${layout.motion?'companion-motion-enabled':''}`} style={{'--assistant-width':`${layout.assistant.width}px`,'--sidebar-width':`${layout.sidebarWidth}px`} as CSSProperties}>
    <title>{t('{0} · 留学申请工作台', t(BRAND_NAME))}</title>
    <meta name="description" content={t('探索已核对的留学项目，整理个人资料与申请材料。')}/>
    {mobileNavOpen&&<button className="mobile-nav-backdrop" tabIndex={-1} aria-label={t("关闭导航")} onClick={()=>setMobileOpen(false)}/>}
    <aside ref={sidebarRef} id="workspace-navigation" role={mobileNavOpen?'dialog':undefined} aria-modal={mobileNavOpen?true:undefined} aria-label={t("工作台导航")} inert={modalOpen} className={`sidebar ${mobileNavOpen?'mobile-open':''}`}>
      <button className="mobile-nav-close" onClick={()=>setMobileOpen(false)} aria-label={t("关闭导航")}><X size={20}/></button>
      <button className="brand" onClick={()=>changePage('首页')} aria-label={t("{0}首页", t(BRAND_NAME))}><span className={pen.brandMark} aria-hidden="true">l</span></button>
      <nav className="side-nav" aria-label={t("主导航")}>{destinations.map(({label,title,icon:Icon})=>{
        const active=title==='Money'?page==='探索'&&exploreView.tab==='scholarships':label==='探索'?page==='探索'&&exploreView.tab!=='scholarships':page===label||(label==='我的资料'&&page==='文档')
        const visible=language==='en'?title:title==='Money'?'资助':t(label)
        return <button key={title} className={`nav-item ${active?'active':''}`} onClick={()=>{if(title==='Route')openApplication('plan');else if(label==='探索')openCatalogue(title==='Money'?'scholarships':'universities');else changePage(label)}} title={visible} aria-current={active?'page':undefined}><Icon aria-hidden="true" size={23}/><span>{visible}</span></button>
      })}<details ref={mobileMoreRef} className={pen.mobileMore} onKeyDown={event=>{if(event.key==='Escape'&&event.currentTarget.open){event.preventDefault();event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus()}}}><summary><Menu size={19}/><span>{language==='en'?'More':'更多'}</span></summary><div><button onClick={()=>changePage('写作')}>{language==='en'?'Writing':'写作'}</button><button onClick={()=>changePage('审阅')}>{language==='en'?'Review':'审阅'}</button><button onClick={()=>openCatalogue('scholarships')}>{language==='en'?'Funding':'资助'}</button><button onClick={()=>changePage('指南')}>{language==='en'?'Guide':'指南'}</button><button onClick={()=>changePage('我的资料')}>{language==='en'?'About you':'个人资料'}</button><button onClick={()=>changePage('文档')}>{language==='en'?'Documents':'文档'}</button><button onClick={()=>changePage('设置')}>{language==='en'?'Settings':'设置'}</button><WorkspaceLanguageMenu language={language} onChange={switchLanguage}/></div></details></nav>
      <div className="sidebar-bottom">
        <details className="workspace-menu" ref={accountRef} onKeyDown={event=>{if(event.key==='Escape'&&event.currentTarget.open){event.preventDefault();event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus()}}}><summary aria-label={t("打开工作台菜单")} title={t("工作台菜单")}><span className="user-avatar">{t(BRAND_NAME).slice(0,1)}</span></summary><div className="workspace-menu-content"><WorkspaceLanguageMenu language={language} onChange={switchLanguage}/><DeadlineNotificationsButton notifications={deadlines} onOpenRecord={openReminderRecord} onOpenSaved={()=>changePage('收藏')} onOpenPlan={()=>openApplication('plan')}/><button onClick={()=>changePage('我的资料')}><UserRound size={18}/>{t("我的资料")}</button><button onClick={()=>changePage('设置')}><Settings2 size={18}/>Settings</button><button onClick={()=>{if(changePage('设置'))setFamilyView('agent')}}>Agent preferences</button><button onClick={()=>{if(changePage('设置'))setFamilyView('notifications')}}>Notifications</button><button onClick={()=>changePage('指南')}><BookOpen size={18}/>{t("指南与帮助")}</button></div></details>
      </div>
    </aside>
    <main data-page={page} ref={mainRef} tabIndex={-1} aria-label={t(page)} inert={modalOpen||mobileNavOpen} className="main-area" onFocusCapture={revealMainFocus} onBlurCapture={navigation.rememberEditorSelection} onSelectCapture={navigation.rememberEditorSelection}>
      <header className={page==='首页'?'topbar home-topbar':'topbar'}>
        <div className="crumb"><span>{t("工作台")}</span><span className="crumb-slash">/</span><strong>{t(page)}</strong></div>
        <div className="topbar-actions">
          <WorkspaceSearch onNavigate={next=>next==='申请'?openApplication('plan'):changePage(next)} onSearch={query=>{if(!changePage('探索'))return false;startUniversityBrowse();updateExplore({query,offset:0});return true}}/>
          {w.connection?.mode==='fixture'&&<span className="sample-marker">{t("离线样例")}</span>}
          <DeadlineNotificationsButton notifications={deadlines} onOpenRecord={openReminderRecord} onOpenSaved={()=>changePage('收藏')} onOpenPlan={()=>openApplication('plan')}/>
          <WorkspaceLanguageMenu language={language} onChange={switchLanguage}/>
          <button ref={assistantLauncher} type="button" className="assistant-launcher" hidden={assistantOpen}
            onClick={event=>showAssistant(null,event.currentTarget)} aria-controls="agent-chat-panel" aria-expanded={assistantOpen}>
            <CompanionArt avatar={appearance.avatar} className="assistant-launcher-avatar"/><span>{t('问{0}', t(ASSISTANT_NAME))}</span>
          </button>
          <button ref={menuRef} className="mobile-menu" aria-controls="workspace-navigation"
            onClick={()=>setMobileOpen(!mobileOpen)} aria-label={t("切换侧栏")} aria-expanded={mobileOpen}><Menu size={21}/></button>
        </div>
      </header>
      {['探索','收藏','申请'].includes(page)&&<nav className={pen.tabs} aria-label="Explore sections">{['Universities','Scholarships','Matches','Saved','Application plan'].map(label=><button key={label} aria-current={(label==='Saved'&&page==='收藏')||(label==='Application plan'&&page==='申请')||(page==='探索'&&(familyView==='matches'?label==='Matches':label===(exploreView.tab==='scholarships'?'Scholarships':'Universities')))?'page':undefined} onClick={()=>{if(label==='Saved')changePage('收藏');else if(label==='Application plan')openApplication('plan');else if(changePage('探索')){setFamilyView(label==='Matches'?'matches':'');if(label!=='Matches')updateExplore({tab:label==='Scholarships'?'scholarships':'universities',selected:null,selectedUniversityId:null,offset:0})}}}>{label}</button>)}</nav>}
      {['我的资料','文档'].includes(page)&&<nav className={pen.tabs} aria-label="Profile sections">{['Facts','Experience','Documents'].map(label=><button key={label} aria-current={page==='文档'?label==='Documents'?'page':undefined:label===(familyView==='experience'?'Experience':'Facts')?'page':undefined} onClick={()=>{if(changePage(label==='Documents'?'文档':'我的资料')){setFamilyView(label==='Experience'?'experience':'');}}}>{label}</button>)}</nav>}
      {page==='设置'&&<nav className={pen.tabs} aria-label="Settings sections">{[['','Settings'],['agent','Agent preferences'],['notifications','Notifications'],['help','Help & feedback']].map(([value,label])=><button key={label} aria-current={familyView===value?'page':undefined} onClick={()=>{if(changePage('设置'))setFamilyView(value)}}>{label}</button>)}</nav>}
      {page==='探索'&&exploreView.tab==='scholarships'&&familyView!=='matches'&&<nav className={pen.tabs} aria-label="Scholarships sections"><button aria-current={familyView!=='tracker'?'page':undefined} onClick={()=>setFamilyView('')}>Find scholarships</button><button aria-current={familyView==='tracker'?'page':undefined} onClick={()=>setFamilyView('tracker')}>My tracker</button></nav>}
      {w.error&&<div className="connection-notice" role="alert"><p>{w.error}</p><button className="outline-button" onClick={()=>{w.clearError();void w.refresh()}}>{t("重新读取记录")}</button>{w.uncertain&&<><button className="outline-button" disabled={w.busy} onClick={()=>void w.retry()}>{t("重试同一请求")}</button><button className="outline-button" disabled={w.busy} onClick={w.acknowledge}>{t("已检查记录，结束重试")}</button></>}<details><summary>{t("恢复选项")}</summary><button className="outline-button" onClick={()=>{w.selectChat(null);w.selectApplication(null)}} disabled={w.busy||w.uncertain}>{t("清除页面选择")}</button></details></div>}
      {w.busy&&<div className="connection-notice" role="status">{t("正在处理请求，成功的工作会保存在本地。")}{w.canStopAssistant&&<button className="outline-button" disabled={w.chatControlBusy} onClick={()=>void w.stop()}>{t("停止助手回复")}</button>}</div>}
      {page==='首页'?<PenHome workspace={w} journey={journey} selectedApplicationId={homeApplication?.application_id??null} onOpenDocuments={id=>openDocuments(id,'upload')} onOpenSaved={openSaved} onNavigate={next=>next==='申请'?openApplication('plan',homeApplication?.application_id):changePage(next)} onOpenApplication={openApplicationRecord} onSelectApplication={chooseHomeApplication} onOpenAction={(id,requirementId)=>requirementId?openApplication('records',id,{kind:'requirement',id:requirementId}):openApplicationRecord(id)}/>:page==='审阅'?<PenReview onWriting={()=>changePage('写作')}/>:page==='探索'&&familyView==='matches'?<PenReview matches onWriting={()=>{setFamilyView('');startUniversityBrowse()}}/>:page==='探索'&&familyView==='tracker'?<FundingTracker workspace={w} onOpenSaved={id=>openSaved('scholarship',id)} onJourneySaved={()=>{journey.refresh();void w.refresh()}} openApplication={openApplicationRecord} onExplore={()=>openCatalogue('scholarships')} renderDeadlineWatch={id=><SavedDeadlineWatch key={id} id={id} notifications={deadlines}/>}/>:page==='探索'?<Discovery workspace={w} onPrepare={openApplicationRecord} onAsk={showAssistant} onOpenAssistant={openAssistant} onBookmarkChange={refreshDeadlines} renderDeadlineWatch={id=><SavedDeadlineWatch key={id} id={id} notifications={deadlines}/>}/>:
       page==='收藏'?<Saved workspace={w} onPrepare={openApplicationRecord} onAsk={showAssistant} onOpenAssistant={openAssistant} onExplore={openExplore} onBookmarkChange={refreshDeadlines} renderDeadlineWatch={id=><SavedDeadlineWatch key={id} id={id} notifications={deadlines}/>}/>:
       page==='我的资料'?<Profile workspace={w} onDocuments={()=>changePage('文档')} onDirtyChange={navigation.onProfileDirtyChange} section={familyView==='experience'?'experience':'facts'}/>:
       page==='文档'?<Documents workspace={w} attachmentRequest={attachmentRequest} onAttachmentRequestHandled={()=>setAttachmentRequest(null)} onStartWriting={()=>changePage('写作')} openDraft={draftId=>changePage('写作',{draftId})}/>:
       page==='写作'?<WritingWorkspace key={navigation.writingEntry} workspace={w} onAsk={openAssistant} onDraftChange={navigation.rememberWritingDraft} draftId={navigation.writingDraftId} onDirtyChange={navigation.onWritingDirtyChange}/>:
       page==='申请'?<><div className="application-tabs" role="group" aria-label={t("申请视图")}><button aria-pressed={applicationTab==='records'} className={applicationTab==='records'?'selected':''} onClick={()=>openApplication('records')}>{t("申请记录")}</button><button aria-pressed={applicationTab==='plan'} className={applicationTab==='plan'?'selected':''} onClick={()=>openApplication('plan')}>{t("计划与下一步")}</button></div>{applicationTab==='records'?<Applications workspace={w} journey={journey} focus={navigation.applicationFocus} openDocuments={openDocuments} onSelectApplication={id=>changePage('申请',{applicationId:id,applicationTab:'records'})} openAssistant={openAssistant} openPlan={id=>openApplication('plan',id)} onExplore={openExplore}/>:<>
         {w.recordsLoaded&&!w.recordsReadError&&!w.applications.length&&<WorkspaceRoute onNavigate={changePage} onOpenApplication={openApplicationRecord}/>}
         <Plan workspace={w} onJourneySaved={()=>{journey.refresh();void w.refresh()}} openApplication={openApplicationRecord} onExplore={openExplore}/>
         {(!w.recordsLoaded||w.recordsReadError||w.applications.length>0)&&<WorkspaceRoute application={journey.applications.find(app=>app.application_id===w.applicationId)} onNavigate={changePage} onOpenApplication={openApplicationRecord}/>}
       </>}</>:
       page==='设置'?<><div hidden={familyView==='notifications'||familyView==='help'}><WorkspaceSettings language={language} onLanguageChange={switchLanguage} timezone={deadlines.inbox?.settings.timezone} section={familyView==='agent'?'agent':'general'} onOpenAssistant={openAssistant} onDirtyChange={navigation.onSettingsDirtyChange} appearance={appearance} workspace={w} motion={layout.motion} onMotionChange={layout.setMotion} onResetLayout={layout.reset} layoutStorageUnavailable={layout.storageUnavailable}/></div>{familyView==='notifications'&&<PenNotifications notifications={deadlines} onOpen={openReminderRecord}/>} {familyView==='help'&&<PenHelp onGuide={()=>changePage('指南')} onSettings={()=>{if(changePage('设置'))setFamilyView('agent')}}/>}</>:<GuidePage workspace={w} onNavigate={changePage} onOpenApplication={openApplication}/>}
    </main>
    <button hidden={assistantOpen} className={pen.scoutRail} aria-label={language==='en'?'Open Wren':`打开${t(ASSISTANT_NAME)}`} aria-controls="agent-chat-panel" aria-expanded={assistantOpen} onClick={event=>showAssistant(null,event.currentTarget)}><img src="/workspace/art/scout.webp" alt=""/><span>Wren</span></button>
    <button ref={mobileAssistantLauncher} hidden={assistantOpen} className={pen.mobileLauncher} aria-label={t('问{0}',t(ASSISTANT_NAME))} aria-controls="agent-chat-panel" aria-expanded={assistantOpen} onClick={event=>showAssistant(null,event.currentTarget)}><CompanionArt avatar={appearance.avatar}/><span>{t('问{0}',t(ASSISTANT_NAME))}</span><span aria-hidden="true">›</span></button>
    <div className="assistant-host" inert={mobileNavOpen}>
      <AgentChatPanel avatar={appearance.avatar} workspace={w} open={assistantOpen} onOpenChange={setAssistantOpen}
        layout={layout.assistant} viewedApplicationId={viewedApplicationId} viewedApplicationKey={`${page}:${applicationTab}:${viewedApplicationId??''}`} journeyApplications={journey.applications} onOpenResearch={openAssistantResearch} onOpenSettings={openAssistantSettings} onOpenCatalogue={openAssistantCatalogue}
        onOpenApplication={(applicationId,portalReview)=>{
          if(portalReview&&portalReview.application_id!==applicationId)return
          const opened=portalReview?openApplication('records',applicationId,{kind:'portal_review',reference:{...portalReview}}):openApplicationRecord(applicationId)
          if(opened&&(portalReview||modalOpen)){assistantOpener.current=null;setAssistantOpen(false)}
        }}/>
    </div>
  </div></ChineseDisplayProvider>
}
