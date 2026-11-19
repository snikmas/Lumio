'use client'

import {useEffect,useRef,useState,type CSSProperties,type KeyboardEvent} from 'react'
import {Bookmark,BookOpen,ChevronDown,Compass,FileText,FolderCheck,GraduationCap,House,Menu,PanelLeftClose,PenLine,Settings2,UserRound,X} from 'lucide-react'
import {AcademicNames} from '@/lib/academic-names'
import AgentChatPanel from './agent-chat-panel'
import CompanionArt from './companion-art'
import {useWorkspace,type CatalogueReference} from '@/lib/use-workspace'
import {ASSISTANT_LAUNCHER_LABEL,BRAND_NAME} from '@/lib/branding'
import {setExploreCountry,setExploreFundingPreparation,setSavedOpportunity} from '@/lib/catalogue-view-state'
import {useDeadlineNotifications,type DeadlineNotification} from '@/lib/use-deadline-notifications'
import {useAssistantAppearance} from '@/lib/use-assistant-appearance'
import {useWorkspaceNavigation,type ApplicationTab,type WorkspaceDestination,type WorkspacePage} from '@/lib/use-workspace-navigation'
import {Applications,Plan} from './connected-workspace'
import {Discovery,Saved} from './discovery-workspace'
import {Documents, type DocumentAttachmentRequest} from './documents-workspace'
import GuidePage from './guide-page'
import {Profile} from './profile-workspace'
import {useWorkspaceLayout} from './workspace-layout'
import WorkspaceSettings from './workspace-settings'
import HomeWorkspace, {initialHomeDestinationSelection} from './home-workspace'
import WritingWorkspace from './writing-workspace'
import {DeadlineNotificationsButton,SavedDeadlineWatch} from './deadline-notifications'

const destinations:{label:WorkspacePage;icon:typeof House}[]=[{label:'首页',icon:House},{label:'探索',icon:Compass},{label:'收藏',icon:Bookmark},{label:'申请',icon:FolderCheck},{label:'我的资料',icon:UserRound},{label:'文档',icon:FileText},{label:'写作',icon:PenLine}]

const campusScenes: Record<WorkspacePage, 'quadrangle' | 'riverwalk' | 'reading-room'> = {
  '首页': 'riverwalk', '探索': 'quadrangle', '收藏': 'riverwalk', '申请': 'quadrangle',
  '我的资料': 'riverwalk', '文档': 'reading-room', '写作': 'reading-room',
  '指南': 'quadrangle', '设置': 'reading-room',
}

export default function ApplicationWorkspace() {
  const w=useWorkspace()
  const deadlines=useDeadlineNotifications()
  const refreshDeadlines=deadlines.refresh
  const applicationRevisions=w.applications.map(app=>`${app.application_id}:${app.version}`).join('|')
  useEffect(()=>{void refreshDeadlines()},[applicationRevisions,refreshDeadlines])
  const appearance=useAssistantAppearance()
  const [homeDestinationSelection,setHomeDestinationSelection]=useState(initialHomeDestinationSelection)
  const navigation=useWorkspaceNavigation(w.applicationId,w.selectApplication)
  const {page,applicationTab,restoreEditorFocus}=navigation
  const [attachmentRequest,setAttachmentRequest]=useState<DocumentAttachmentRequest|null>(null)
  const [assistantOpen,setAssistantOpen]=useState(false)
  const assistantLauncher=useRef<HTMLButtonElement>(null)
  const assistantOpener=useRef<HTMLElement|null>(null)
  const layout=useWorkspaceLayout(assistantOpen)
  const [mobileOpen,setMobileOpen]=useState(false)
  const [resizing,setResizing]=useState(false)
  const sidebarRef=useRef<HTMLElement>(null)
  const mainRef=useRef<HTMLElement>(null)
  const menuRef=useRef<HTMLButtonElement>(null)
  const accountRef=useRef<HTMLDetailsElement>(null)
  const returningToEditor=useRef(false)
  const mobileNavOpen=mobileOpen&&layout.mobile
  const modalOpen=assistantOpen&&layout.assistant.compact
  const collapsed=layout.collapsed&&!mobileNavOpen
  useEffect(()=>{
    if(assistantOpen||!assistantOpener.current)return
    const opener=assistantOpener.current
    assistantOpener.current=null
    if(opener.isConnected&&opener.getClientRects().length&&!opener.closest('[inert]'))opener.focus()
    if(document.activeElement!==opener)assistantLauncher.current?.focus()
  },[assistantOpen])
  useEffect(()=>{if(!layout.mobile)setMobileOpen(false)},[layout.mobile])
  useEffect(()=>{
    const dismiss=(event:PointerEvent)=>{if(accountRef.current&&!accountRef.current.contains(event.target as Node))accountRef.current.open=false}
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
  function openApplication(tab:ApplicationTab,applicationId?:string) {
    return changePage('申请',{applicationTab:tab,applicationId})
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
    if(!changePage('设置'))return false
    assistantOpener.current=null
    setAssistantOpen(false)
    return true
  }
  function openAssistantResearch(jobId:string) {
    if(!changePage('探索',undefined,false))return false
    assistantOpener.current=null
    setAssistantOpen(false)
    w.focusResearchJob(jobId)
    return true
  }
  function openCountry(country:string) {
    if(changePage('探索'))setExploreCountry(country)
  }
  function resumeFromHome(applicationId?:string) {
    if(typeof applicationId==='string'&&applicationId)openApplicationRecord(applicationId)
    else if(changePage('探索'))openAssistant()
  }
  function resizeSidebar(event:KeyboardEvent<HTMLDivElement>){
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return
    event.preventDefault();layout.setSidebarWidth(event.key==='Home'?192:event.key==='End'?layout.maxSidebar:layout.sidebarPreference+(event.key==='ArrowRight'?16:-16))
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
  return <AcademicNames.Provider value={w.connection?.academic_names}><div data-campus-scene={campusScenes[page]} className={`workspace-shell ${assistantOpen&&!layout.assistant.compact?'assistant-docked':''} ${assistantOpen&&layout.assistant.width>=520?'assistant-wide':''} ${resizing?'sidebar-resizing':''} ${layout.motion?'companion-motion-enabled':''}`} style={{'--assistant-width':`${layout.assistant.width}px`,'--sidebar-width':`${layout.sidebarWidth}px`} as CSSProperties}>
    {mobileNavOpen&&<button className="mobile-nav-backdrop" tabIndex={-1} aria-label="关闭导航" onClick={()=>setMobileOpen(false)}/>}
    <aside ref={sidebarRef} id="workspace-navigation" role={mobileNavOpen?'dialog':undefined} aria-modal={mobileNavOpen?true:undefined} aria-label="工作台导航" inert={modalOpen} className={`sidebar ${collapsed?'sidebar-collapsed':''} ${mobileNavOpen?'mobile-open':''}`}>
      <button className="mobile-nav-close" onClick={()=>setMobileOpen(false)} aria-label="关闭导航"><X size={20}/></button>
      <button className="brand" onClick={()=>changePage('首页')} aria-label={`${BRAND_NAME}首页`}><span className="brand-mark"><GraduationCap size={23}/></span>{!collapsed&&<span><strong>{BRAND_NAME}</strong><small>留学申请工作台</small></span>}</button>
      <nav className="side-nav" aria-label="主导航">{destinations.map(({label,icon:Icon})=><button key={label} className={`nav-item ${page===label?'active':''}`} onClick={()=>changePage(label)} title={label} aria-label={label} aria-current={page===label?'page':undefined}><Icon size={20}/>{!collapsed&&<span>{label}</span>}</button>)}</nav>
      <div className="sidebar-bottom"><button className="collapse-button" onClick={()=>{if(layout.automaticallyCollapsed)setAssistantOpen(false);layout.toggleSidebar()}} aria-label={layout.automaticallyCollapsed?'展开侧栏并收起助手':collapsed?'展开侧栏':'折叠侧栏'} title={layout.automaticallyCollapsed?'展开侧栏并收起助手，以保留主区域空间':collapsed?'展开侧栏':'折叠侧栏'} aria-expanded={!collapsed}><PanelLeftClose size={19} className={collapsed?'rotate-icon':''}/>{!collapsed&&'折叠侧栏'}</button>
        <details className="workspace-menu" ref={accountRef} onKeyDown={event=>{if(event.key==='Escape'&&event.currentTarget.open){event.preventDefault();event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus()}}}><summary aria-label="打开工作台菜单" title="工作台菜单"><span className="user-avatar">{BRAND_NAME.slice(0,1)}</span>{!collapsed&&<><span><strong>我的工作台</strong><small>资料与偏好</small></span><ChevronDown size={16}/></>}</summary><div className="workspace-menu-content"><button onClick={()=>changePage('我的资料')}><UserRound size={18}/>我的资料</button><button onClick={()=>changePage('设置')}><Settings2 size={18}/>设置</button><button onClick={()=>changePage('指南')}><BookOpen size={18}/>指南与帮助</button></div></details>
      </div>
      {!layout.mobile&&!collapsed&&<div className="sidebar-resize-handle" role="separator" aria-label="调整导航宽度；方向键调整，Home 最窄，End 最宽" aria-orientation="vertical" aria-controls="workspace-navigation" aria-valuemin={192} aria-valuemax={layout.maxSidebar} aria-valuenow={layout.sidebarWidth} tabIndex={0} onDoubleClick={()=>layout.setSidebarWidth(224)} onKeyDown={resizeSidebar} onPointerDown={event=>{if(event.button!==0)return;event.currentTarget.setPointerCapture(event.pointerId);event.preventDefault();setResizing(true)}} onPointerMove={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))layout.setSidebarWidth(event.clientX-16)}} onPointerUp={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);setResizing(false)}} onPointerCancel={()=>setResizing(false)} onLostPointerCapture={()=>setResizing(false)}/>}
    </aside>
    <main ref={mainRef} tabIndex={-1} aria-label={page} inert={modalOpen||mobileNavOpen} className="main-area" onFocusCapture={navigation.rememberEditorControl} onBlurCapture={navigation.rememberEditorSelection} onSelectCapture={navigation.rememberEditorSelection}>
      <header className={page==='首页'?'topbar home-topbar':'topbar'}>
        <div className="crumb"><span>工作台</span><span className="crumb-slash">/</span><strong>{page}</strong></div>
        <div className="topbar-actions">
          {w.connection?.mode==='fixture'&&<span className="sample-marker">离线样例</span>}
          <DeadlineNotificationsButton notifications={deadlines} onOpenRecord={openReminderRecord} onOpenSaved={()=>changePage('收藏')} onOpenPlan={()=>openApplication('plan')}/>
          <button className="guide-link" onClick={()=>changePage('指南')}>指南与帮助 <BookOpen size={16}/></button>
          <button ref={assistantLauncher} type="button" className="assistant-launcher" hidden={assistantOpen}
            onClick={event=>showAssistant(null,event.currentTarget)} aria-controls="agent-chat-panel" aria-expanded={assistantOpen}>
            <CompanionArt avatar={appearance.avatar} className="assistant-launcher-avatar"/><span>{ASSISTANT_LAUNCHER_LABEL}</span>
          </button>
          <button ref={menuRef} className="mobile-menu" aria-controls="workspace-navigation"
            onClick={()=>setMobileOpen(!mobileOpen)} aria-label="切换侧栏" aria-expanded={mobileOpen}><Menu size={21}/></button>
        </div>
      </header>
      {w.error&&<div className="connection-notice" role="alert"><p>{w.error}</p><button className="outline-button" onClick={()=>{w.clearError();void w.refresh()}}>重新读取记录</button>{w.uncertain&&<><button className="outline-button" disabled={w.busy} onClick={()=>void w.retry()}>重试同一请求</button><button className="outline-button" disabled={w.busy} onClick={w.acknowledge}>已检查记录，结束重试</button></>}<details><summary>恢复选项</summary><button className="outline-button" onClick={()=>{w.selectChat(null);w.selectApplication(null)}} disabled={w.busy||w.uncertain}>清除页面选择</button></details></div>}
      {w.busy&&<div className="connection-notice" role="status">正在处理请求，成功的工作会保存在本地。{w.canStopAssistant&&<button className="outline-button" disabled={w.chatControlBusy} onClick={()=>void w.stop()}>停止助手回复</button>}</div>}
      {page==='首页'?<HomeWorkspace workspace={w} avatar={appearance.avatar} destinationSelection={homeDestinationSelection} onDestinationSelectionChange={setHomeDestinationSelection} onNavigate={changePage} onCountry={openCountry} onContinue={resumeFromHome} onOpenResearch={openAssistantResearch} onOpenApplication={openApplication}/>:
       page==='探索'?<Discovery workspace={w} onPrepare={openApplicationRecord} onAsk={showAssistant} onBookmarkChange={refreshDeadlines} renderDeadlineWatch={id=><SavedDeadlineWatch key={id} id={id} notifications={deadlines}/>}/>:
       page==='收藏'?<Saved workspace={w} onPrepare={openApplicationRecord} onAsk={showAssistant} onExplore={openExplore} onBookmarkChange={refreshDeadlines} renderDeadlineWatch={id=><SavedDeadlineWatch key={id} id={id} notifications={deadlines}/>}/>:
       page==='我的资料'?<Profile workspace={w} onDirtyChange={navigation.onProfileDirtyChange}/>:
       page==='文档'?<Documents workspace={w} attachmentRequest={attachmentRequest} onAttachmentRequestHandled={()=>setAttachmentRequest(null)} onStartWriting={()=>changePage('写作')} openDraft={draftId=>changePage('写作',{draftId})}/>:
       page==='写作'?<WritingWorkspace key={navigation.writingEntry} workspace={w} onDraftChange={navigation.rememberWritingDraft} draftId={navigation.writingDraftId} onDirtyChange={navigation.onWritingDirtyChange}/>:
       page==='申请'?<><div className="application-tabs" role="group" aria-label="申请视图"><button aria-pressed={applicationTab==='records'} className={applicationTab==='records'?'selected':''} onClick={()=>openApplication('records')}>申请记录</button><button aria-pressed={applicationTab==='plan'} className={applicationTab==='plan'?'selected':''} onClick={()=>openApplication('plan')}>计划与下一步</button></div>{applicationTab==='records'?<Applications workspace={w} openDocuments={openDocuments} onSelectApplication={id=>changePage('申请',{applicationId:id,applicationTab:'records'})} openAssistant={openAssistant} openPlan={id=>openApplication('plan',id)} onExplore={openExplore}/>:<Plan workspace={w} openApplication={openApplicationRecord} onExplore={openExplore}/>}</>:
       page==='设置'?<WorkspaceSettings onOpenAssistant={openAssistant} onDirtyChange={navigation.onSettingsDirtyChange} appearance={appearance} workspace={w} motion={layout.motion} onMotionChange={layout.setMotion} onResetLayout={layout.reset} layoutStorageUnavailable={layout.storageUnavailable}/>:<GuidePage workspace={w} onNavigate={changePage} onOpenApplication={openApplication}/>}
    </main>
    <div className="assistant-host" inert={mobileNavOpen}>
      <AgentChatPanel avatar={appearance.avatar} workspace={w} open={assistantOpen} onOpenChange={setAssistantOpen}
        layout={layout.assistant} onOpenResearch={openAssistantResearch} onOpenSettings={openAssistantSettings}
        onOpenApplication={applicationId=>{
          if(openApplicationRecord(applicationId)&&modalOpen){assistantOpener.current=null;setAssistantOpen(false)}
        }}/>
    </div>
  </div></AcademicNames.Provider>
}
