'use client'

import {useEffect,useRef,useState,type CSSProperties,type KeyboardEvent} from 'react'
import {ArrowRight,Bookmark,BookOpen,ChevronDown,Compass,FileText,FolderCheck,GraduationCap,House,Menu,PanelLeftClose,Settings2,UserRound,X} from 'lucide-react'
import AgentChatPanel from './agent-chat-panel'
import {useWorkspace} from '@/lib/use-workspace'
import {BRAND_NAME} from '@/lib/branding'
import {useAssistantAppearance} from '@/lib/use-assistant-appearance'
import {Applications,Documents,Plan} from './connected-workspace'
import {Discovery,Saved} from './discovery-workspace'
import {Profile} from './profile-workspace'
import {useWorkspaceLayout} from './workspace-layout'
import WorkspaceSettings from './workspace-settings'
import type {Workspace} from '@/lib/use-workspace'

type Page='首页'|'探索'|'收藏'|'申请'|'我的资料'|'文档'|'指南'|'设置'
const destinations:{label:Page;icon:typeof House}[]=[{label:'首页',icon:House},{label:'探索',icon:Compass},{label:'收藏',icon:Bookmark},{label:'申请',icon:FolderCheck},{label:'我的资料',icon:UserRound},{label:'文档',icon:FileText}]

export default function ApplicationWorkspace() {
  const w=useWorkspace()
  const appearance=useAssistantAppearance()
  const [page,setPage]=useState<Page>('首页')
  const [applicationTab,setApplicationTab]=useState<'records'|'plan'>('records')
  const [assistantOpen,setAssistantOpen]=useState(false)
  const layout=useWorkspaceLayout(assistantOpen)
  const [mobileOpen,setMobileOpen]=useState(false)
  const [resizing,setResizing]=useState(false)
  const sidebarRef=useRef<HTMLElement>(null)
  const mainRef=useRef<HTMLElement>(null)
  const menuRef=useRef<HTMLButtonElement>(null)
  const accountRef=useRef<HTMLDetailsElement>(null)
  const mobileNavOpen=mobileOpen&&layout.mobile
  const modalOpen=assistantOpen&&layout.assistant.compact
  const collapsed=layout.collapsed&&!mobileNavOpen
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
      if(event.key==='Escape'){event.preventDefault();setMobileOpen(false)}
      if(event.key!=='Tab'||!sidebar)return
      const controls=[...sidebar.querySelectorAll<HTMLElement>('button:not([disabled]),summary')].filter(el=>el.getClientRects().length>0)
      const first=controls[0],last=controls[controls.length-1]
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus()}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus()}
    }
    document.addEventListener('keydown',handleKey)
    return()=>{document.body.style.overflow=previousOverflow;document.removeEventListener('keydown',handleKey);menuRef.current?.focus()}
  },[mobileNavOpen])
  function changePage(next:Page){setPage(next);setMobileOpen(false);if(accountRef.current)accountRef.current.open=false;requestAnimationFrame(()=>{window.scrollTo(0,0);mainRef.current?.focus({preventScroll:true})})}
  function resizeSidebar(event:KeyboardEvent<HTMLDivElement>){
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return
    event.preventDefault();layout.setSidebarWidth(event.key==='Home'?192:event.key==='End'?layout.maxSidebar:layout.sidebarPreference+(event.key==='ArrowRight'?16:-16))
  }
  const openAssistant=()=>setAssistantOpen(true)
  return <div className={`workspace-shell ${assistantOpen&&!layout.assistant.compact?'assistant-docked':''} ${assistantOpen&&layout.assistant.width>=520?'assistant-wide':''} ${resizing?'sidebar-resizing':''} ${layout.motion?'companion-motion-enabled':''}`} style={{'--assistant-width':`${layout.assistant.width}px`,'--sidebar-width':`${layout.sidebarWidth}px`} as CSSProperties}>
    {mobileNavOpen&&<button className="mobile-nav-backdrop" tabIndex={-1} aria-label="关闭导航" onClick={()=>setMobileOpen(false)}/>}
    <aside ref={sidebarRef} id="workspace-navigation" role={mobileNavOpen?'dialog':undefined} aria-modal={mobileNavOpen?true:undefined} aria-label="工作台导航" inert={modalOpen} className={`sidebar ${collapsed?'sidebar-collapsed':''} ${mobileNavOpen?'mobile-open':''}`}>
      <button className="mobile-nav-close" onClick={()=>setMobileOpen(false)} aria-label="关闭导航"><X size={20}/></button>
      <button className="brand" onClick={()=>changePage('首页')} aria-label={`${BRAND_NAME}首页`}><span className="brand-mark"><GraduationCap size={23}/></span>{!collapsed&&<span><strong>{BRAND_NAME}</strong><small>留学申请工作台</small></span>}</button>
      <nav className="side-nav" aria-label="主导航">{destinations.map(({label,icon:Icon})=><button key={label} className={`nav-item ${page===label?'active':''}`} onClick={()=>changePage(label)} title={label} aria-label={label} aria-current={page===label?'page':undefined}><Icon size={20}/>{!collapsed&&<span>{label}</span>}</button>)}</nav>
      <div className="sidebar-bottom"><button className="collapse-button" onClick={()=>{if(layout.automaticallyCollapsed)setAssistantOpen(false);layout.toggleSidebar()}} aria-label={layout.automaticallyCollapsed?'展开侧栏并收起助手':collapsed?'展开侧栏':'折叠侧栏'} title={layout.automaticallyCollapsed?'展开侧栏并收起助手，以保留主区域空间':collapsed?'展开侧栏':'折叠侧栏'} aria-expanded={!collapsed}><PanelLeftClose size={19} className={collapsed?'rotate-icon':''}/>{!collapsed&&'折叠侧栏'}</button>
        <details className="workspace-menu" ref={accountRef} onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus()}}}><summary aria-label="打开工作台菜单" title="工作台菜单"><span className="user-avatar">{BRAND_NAME.slice(0,1)}</span>{!collapsed&&<><span><strong>我的工作台</strong><small>资料与偏好</small></span><ChevronDown size={16}/></>}</summary><div className="workspace-menu-content"><button onClick={()=>changePage('我的资料')}><UserRound size={18}/>我的资料</button><button onClick={()=>changePage('设置')}><Settings2 size={18}/>设置</button><button onClick={()=>changePage('指南')}><BookOpen size={18}/>指南与帮助</button></div></details>
      </div>
      {!layout.mobile&&!collapsed&&<div className="sidebar-resize-handle" role="separator" aria-label="调整导航宽度；方向键调整，Home 最窄，End 最宽" aria-orientation="vertical" aria-controls="workspace-navigation" aria-valuemin={192} aria-valuemax={layout.maxSidebar} aria-valuenow={layout.sidebarWidth} tabIndex={0} onDoubleClick={()=>layout.setSidebarWidth(224)} onKeyDown={resizeSidebar} onPointerDown={event=>{if(event.button!==0)return;event.currentTarget.setPointerCapture(event.pointerId);event.preventDefault();setResizing(true)}} onPointerMove={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))layout.setSidebarWidth(event.clientX-16)}} onPointerUp={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);setResizing(false)}} onPointerCancel={()=>setResizing(false)} onLostPointerCapture={()=>setResizing(false)}/>}
    </aside>
    <main ref={mainRef} tabIndex={-1} aria-label={page} inert={modalOpen||mobileNavOpen} className="main-area">
      <header className="topbar"><div className="crumb"><span>工作台</span><span className="crumb-slash">/</span><strong>{page}</strong></div><div className="topbar-actions">{w.connection?.mode==='fixture'&&<span className="sample-marker">离线样例</span>}<button className="guide-link" onClick={()=>changePage('指南')}>指南与帮助 <BookOpen size={16}/></button><button ref={menuRef} className="mobile-menu" aria-controls="workspace-navigation" onClick={()=>setMobileOpen(!mobileOpen)} aria-label="切换侧栏" aria-expanded={mobileOpen}><Menu size={21}/></button></div></header>
      {w.error&&<div className="connection-notice" role="alert"><p>{w.error}</p><button className="outline-button" onClick={()=>{w.clearError();void w.refresh()}}>重新读取记录</button>{w.uncertain&&<><button className="outline-button" disabled={w.busy} onClick={()=>void w.retry()}>重试同一请求</button><button className="outline-button" disabled={w.busy} onClick={w.acknowledge}>已检查记录，结束重试</button></>}<details><summary>恢复选项</summary><button className="outline-button" onClick={()=>{w.selectChat(null);w.selectApplication(null)}} disabled={w.busy||w.uncertain}>清除页面选择</button></details></div>}
      {w.busy&&<div className="connection-notice" role="status">正在处理请求，成功的工作会保存在本地。<button className="outline-button" onClick={()=>void w.stop()}>请求停止</button></div>}
      {page==='首页'?<Dashboard workspace={w} setPage={changePage} onContinue={()=>{if(w.detail){setApplicationTab('records');changePage('申请')}else{changePage('探索');openAssistant()}}}/>:
       page==='探索'?<Discovery workspace={w} onPrepare={()=>{setApplicationTab('records');changePage('申请')}} onAsk={openAssistant}/>:
       page==='收藏'?<Saved workspace={w} onPrepare={()=>{setApplicationTab('records');changePage('申请')}} onAsk={openAssistant}/>:
       page==='我的资料'?<Profile workspace={w}/>:
       page==='文档'?<Documents workspace={w}/>:
       page==='申请'?<><div className="application-tabs" role="group" aria-label="申请视图"><button aria-pressed={applicationTab==='records'} className={applicationTab==='records'?'selected':''} onClick={()=>setApplicationTab('records')}>申请记录</button><button aria-pressed={applicationTab==='plan'} className={applicationTab==='plan'?'selected':''} onClick={()=>setApplicationTab('plan')}>计划与下一步</button></div>{applicationTab==='records'?<Applications workspace={w} openAssistant={openAssistant}/>:<Plan workspace={w} openApplication={()=>setApplicationTab('records')}/>}</>:
       page==='设置'?<WorkspaceSettings appearance={appearance} workspace={w} motion={layout.motion} onMotionChange={layout.setMotion} onResetLayout={layout.reset}/>:<GuidePage setPage={changePage}/>}
    </main>
    <div className="assistant-host" inert={mobileNavOpen}><AgentChatPanel avatar={appearance.avatar} workspace={w} open={assistantOpen} onOpenChange={setAssistantOpen} layout={layout.assistant} page={page} onOpenApplication={()=>{setApplicationTab('records');changePage('申请')}}/></div>
  </div>
}

function Dashboard({workspace:w,setPage,onContinue}:{workspace:Workspace;setPage:(page:Page)=>void;onContinue:()=>void}){
  const current=w.detail?.application.draft.target
  const task=w.chat?.workflow_summary
  const continuing=current||task
  return <div className="dashboard content-wrap"><section className="home-hero"><img src="/illustrations/campus-autumn.png" alt="" className="home-campus-art"/><div className="home-hero-copy"><h1>从这里，找到<br/>你的下一站。</h1><p>探索大学与项目，留下心动的选择。<br/>准备申请时，我们一起理清下一步。</p><button className="primary-button" onClick={()=>setPage('探索')}>探索项目 <ArrowRight size={18}/></button></div></section>
    {continuing&&<section className="home-continue"><div><span className="section-description">继续准备</span><h2>{current?current.institution:task?.label}</h2>{current&&<p>{current.programme}{current.intake?` · ${current.intake}`:''}</p>}<p className="section-description">{w.detail?.status.next_action.description||'查看保留的项目研究与当前下一步。'}</p></div><button className="outline-button" onClick={onContinue}>继续准备 <ArrowRight size={17}/></button></section>}
    <section className="home-start"><h2>{continuing?'把准备工作，放在一起':'先看看有哪些可能'}</h2><div className="home-start-links"><button onClick={()=>setPage('探索')}><Compass size={23}/><span><strong>寻找合适的项目</strong><small>浏览已有来源的项目与资助信息</small></span><ArrowRight size={18}/></button><button onClick={()=>setPage('我的资料')}><UserRound size={23}/><span><strong>整理个人资料</strong><small>保存背景与偏好，按需用于申请</small></span><ArrowRight size={18}/></button><button onClick={()=>setPage('文档')}><FileText size={23}/><span><strong>备好申请材料</strong><small>保留文档原件，按申请明确关联</small></span><ArrowRight size={18}/></button></div></section>
  </div>
}

function GuidePage({setPage}:{setPage:(page:Page)=>void}){
  const steps:{title:string;description:string;target:Page;action:string}[]=[{title:'探索与收藏',description:'按学习目标浏览已覆盖的项目和资助。查看官方来源与核对时间，未知信息仍需确认。收藏只是感兴趣，不会创建申请。',target:'探索',action:'探索项目'},{title:'研究并保存申请',description:'选定项目与入学时间，研究要求。检查预览后明确保存；来源缺失或资格未知时，先保留待确认事项。',target:'申请',action:'查看申请'},{title:'准备资料与材料',description:'资料可以手动维护，文档原件保存在本地。关联文档不代表已经满足要求，云端处理需要另行授权。',target:'文档',action:'整理文档'},{title:'检查下一步',description:'查看申请中保留的要求、证据和未完成工作。实际提交、付款和最终确认仍需人工审阅与批准。',target:'申请',action:'查看下一步'}]
  return <div className="page-content guide-content"><div className="page-heading"><div><h1>指南与帮助</h1><p>从探索项目开始，一步步把申请准备清楚。</p></div></div>{steps.map((step,i)=><article className="guide-row" key={step.title}><span>{i+1}</span><div><h2>{step.title}</h2><p>{step.description}</p><button onClick={()=>setPage(step.target)}>{step.action}<ArrowRight size={16}/></button></div></article>)}<section className="settings-section"><h2>使用助手</h2><p>助手的工作目标不会随浏览页面自动改变。发送消息前查看「正在处理」目标；遇到中断时先检查保留记录，再使用明确继续或同一请求重试。</p><button className="outline-button" onClick={()=>setPage('设置')}>查看隐私与连接设置</button></section></div>
}
