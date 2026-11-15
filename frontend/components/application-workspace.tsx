'use client'

import CompanionArt from '@/components/companion-art'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { ArrowRight, Award, BookOpen, CalendarDays, Check, ChevronDown, FileText, FolderCheck, GraduationCap, House, Library, List, Menu, Mic, PanelLeftClose, PenLine, Settings2, Sparkles, Trophy, UserRound, X } from 'lucide-react'
import {UnconnectedSection} from './unconnected-sections'
import AgentChatPanel, {useAssistantLayout} from './agent-chat-panel'
import {useWorkspace} from '@/lib/use-workspace'
import {Applications, Documents, Plan, Scholarships, Universities} from './connected-workspace'

type Page = '首页' | '我的资料' | '大学' | '奖学金' | '申请' | '文档' | '写作' | '面试' | '我的计划' | '指南'

const mainNav: { label: Page; icon: typeof House; badge?: string }[] = [
  { label: '首页', icon: House }, { label: '我的资料', icon: UserRound }, { label: '大学', icon: GraduationCap }, { label: '奖学金', icon: Award }, { label: '申请', icon: FolderCheck, badge: '3' }, { label: '文档', icon: FileText },
]
const workNav: { label: Page; icon: typeof House }[] = [
  { label: '写作', icon: PenLine }, { label: '面试', icon: Mic }, { label: '我的计划', icon: CalendarDays }, { label: '指南', icon: BookOpen },
]
const steps: {title: string; desc: string; state: string; art: string; target: Page}[] = [
  { target: '大学', title: '选定项目', desc: '研究并保存目标项目', state: 'todo', art: 'student' },
  { target: '申请', title: '要求整理', desc: '核对官方要求与来源', state: 'todo', art: 'kid' },
  { target: '文档', title: '文档准备', desc: '保存并关联申请材料', state: 'todo', art: 'writer' },
  { target: '写作', title: '写作文书', desc: '写作服务尚未接入', state: 'todo', art: 'writer' },
  { target: '申请', title: '提交申请', desc: '提交需另行审阅和批准', state: 'todo', art: 'campus' },
]

export default function ApplicationWorkspace() {
  const w = useWorkspace()
  const [page, setPage] = useState<Page>('首页')
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [smallScreen, setSmallScreen] = useState(false)
  const sidebarRef = useRef<HTMLElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const menuRef = useRef<HTMLButtonElement>(null)
  const mobileNavOpen = mobileOpen && smallScreen
  useEffect(() => {
    const media = window.matchMedia('(max-width: 560px)')
    const update = () => {setSmallScreen(media.matches); if (!media.matches) setMobileOpen(false)}
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    if (!mobileNavOpen) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const sidebar = sidebarRef.current
    sidebar?.querySelector<HTMLButtonElement>('.mobile-nav-close')?.focus()
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {event.preventDefault(); setMobileOpen(false)}
      if (event.key !== 'Tab' || !sidebar) return
      const controls = [...sidebar.querySelectorAll<HTMLButtonElement>('button:not([disabled])')].filter(el => el.getClientRects().length > 0)
      const first = controls[0], last = controls[controls.length - 1]
      if (event.shiftKey && document.activeElement === first) {event.preventDefault(); last?.focus()}
      else if (!event.shiftKey && document.activeElement === last) {event.preventDefault(); first?.focus()}
    }
    document.addEventListener('keydown', handleKey)
    return () => {
      document.body.style.overflow = previousOverflow
      document.removeEventListener('keydown', handleKey)
      menuRef.current?.focus()
    }
  }, [mobileNavOpen])
  const [view, setView] = useState<'journey' | 'list'>('journey')
  const [assistantOpen, setAssistantOpen] = useState(false)
  const assistantLayout = useAssistantLayout()
  const modalOpen = assistantOpen && assistantLayout.compact
  const changePage = (next: Page) => {
    setPage(next); setMobileOpen(false)
    requestAnimationFrame(() => {window.scrollTo(0, 0); mainRef.current?.focus({preventScroll:true})})
  }
  const openAssistant = () => setAssistantOpen(true)
  return <div className={`workspace-shell ${assistantOpen ? 'assistant-docked' : ''} ${assistantOpen && assistantLayout.width >= 520 ? 'assistant-wide' : ''}`} style={{'--assistant-width': `${assistantLayout.width}px`} as CSSProperties}>
    {mobileNavOpen && <button className="mobile-nav-backdrop" tabIndex={-1} aria-label="关闭导航" onClick={() => setMobileOpen(false)}/>}
    <aside ref={sidebarRef} id="workspace-navigation" role={mobileNavOpen?'dialog':undefined} aria-modal={mobileNavOpen?true:undefined} aria-label={mobileNavOpen?'工作台导航':undefined} inert={modalOpen} className={`sidebar ${collapsed ? 'sidebar-collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`}>
      <button className="mobile-nav-close" onClick={() => setMobileOpen(false)} aria-label="关闭导航"><X size={19}/></button>
      <button className="brand" onClick={() => changePage('首页')} aria-label="启程首页"><span className="brand-mark"><GraduationCap size={22}/></span>{!collapsed && <span><strong>启程</strong><small>APPLICATION WORKSPACE</small></span>}</button>
      <nav className="side-nav" aria-label="主导航"><p className="nav-label">{!collapsed && '主要'}</p>
        {mainNav.map(({label,icon:Icon}) => <button key={label} className={`nav-item ${page===label?'active':''}`} onClick={() => changePage(label)} title={label} aria-label={label} aria-current={page===label?'page':undefined}><Icon size={17}/><span>{!collapsed && label}</span>{!collapsed && label==='申请' && <b className="nav-badge">{w.applications.length}</b>}</button>)}
        <p className="nav-label work-label">{!collapsed && '工作'}</p>{workNav.map(({label,icon:Icon}) => <button key={label} className={`nav-item ${page===label?'active':''}`} onClick={() => changePage(label)} title={label} aria-label={label} aria-current={page===label?'page':undefined}><Icon size={17}/><span>{!collapsed && label}</span></button>)}
      </nav><div className="sidebar-bottom">{!collapsed && <div className="mini-progress"><div className="mini-progress-title"><span>已保存的申请</span><span>{w.applications.length}</span></div></div>}
        <button className="collapse-button" onClick={() => setCollapsed(!collapsed)} aria-label="折叠或展开侧栏" aria-expanded={!collapsed}><PanelLeftClose size={17} className={collapsed?'rotate-icon':''}/>{!collapsed && '折叠侧栏'}</button>
        {!collapsed && <div className="user-mini"><span className="user-avatar">启</span><span><strong>启程者</strong><small>本地申请工作台</small></span><ChevronDown size={14}/></div>}
      </div>
    </aside>
    <main ref={mainRef} tabIndex={-1} aria-label={page} inert={modalOpen || mobileNavOpen} className="main-area"><div className="preview-notice">{w.connection ? w.connection.mode==='fixture'?'离线样例模式 · 已连接本地存储和工具流程':'已连接本地申请工作台 · 云端调用需对话授权' : '连接本地服务中…'}</div>
      <header className="topbar"><div className="crumb"><span>工作台</span><span className="crumb-slash">/</span><strong>{page}</strong></div><button className="guide-link" onClick={() => changePage('指南')}>申请指南 <ArrowRight size={15}/></button><button ref={menuRef} className="mobile-menu" aria-controls="workspace-navigation" onClick={() => {setCollapsed(false);setMobileOpen(!mobileOpen)}} aria-label="切换侧栏" aria-expanded={mobileOpen}><Menu size={19}/></button></header>
      {w.error && <div className="connection-notice" role="alert"><p>{w.error}</p><button className="outline-button" onClick={() => {w.clearError();void w.refresh()}}>重新读取记录</button>{w.uncertain && <button className="outline-button" disabled={w.busy} onClick={() => void w.retry()}>重试同一请求</button>}{w.uncertain && <button className="outline-button" disabled={w.busy} onClick={w.acknowledge}>已检查记录，结束重试</button>}<button className="outline-button" onClick={() => {w.selectChat(null);w.selectApplication(null)}} disabled={w.busy || w.uncertain}>清除页面选择</button></div>}
      {w.busy && <p className="connection-notice" role="status">正在处理请求。请勿重复发送；成功的工作会保存在本地。<button className="outline-button" onClick={() => void w.stop()}>请求停止</button></p>}
      {page==='首页' ? <Dashboard setPage={changePage} view={view} setView={setView} count={w.applications.length} documentCount={w.documents.length} hasSelectedApplication={Boolean(w.detail)} nextAction={w.detail?.status.next_action.description || '选择一份已保存的申请查看当前下一步，或开始准备新项目。'}/> :
       page==='大学' ? <Universities workspace={w} openApplication={() => changePage('申请')}/> :
       page==='申请' ? <Applications workspace={w} openAssistant={openAssistant}/> :
       page==='文档' ? <Documents workspace={w}/> :
       page==='奖学金' ? <Scholarships workspace={w}/> :
       page==='我的计划' ? <Plan workspace={w} openApplication={() => changePage('申请')}/> :
       page==='指南' ? <GuidePage setPage={changePage}/> : <UnconnectedSection page={page}/>}
    </main>
    <div className="assistant-host" inert={mobileNavOpen}><AgentChatPanel workspace={w} open={assistantOpen} onOpenChange={setAssistantOpen} layout={assistantLayout} page={page}/></div>
  </div>
}

function Dashboard({ setPage, view, setView, count, documentCount, nextAction, hasSelectedApplication }: { setPage: (page: Page) => void; view: 'journey' | 'list'; setView: (view: 'journey' | 'list') => void; count: number; documentCount: number; nextAction: string; hasSelectedApplication: boolean }) {
  return <div className="dashboard content-wrap"><div className="stats-row"><Stat value={String(count)} label="已保存的申请" /><Stat value={String(documentCount)} label="本地文档原件" /><Stat value="待核对" label="截止日期" /><Stat value="待接入" label="写作服务" /></div>
    <section className="hero-banner"><div className="hero-shade" /><div className="hero-copy"><span>启程 · 申请季</span><h1>建立一份均衡的<br />大学申请名单</h1><p>探索、选择，走向属于你的下一站。</p><button className="light-button" onClick={() => setPage('大学')}>探索大学与项目 <ArrowRight size={15} /></button></div></section>
    <div className="welcome-row"><div><span className="eyebrow">YOUR NEXT CHAPTER</span><h2>欢迎回来，启程者</h2></div><div className="segmented"><button aria-pressed={view === 'journey'} className={view === 'journey' ? 'selected' : ''} onClick={() => setView('journey')}><Settings2 size={15} />旅程地图</button><button aria-pressed={view === 'list'} className={view === 'list' ? 'selected' : ''} onClick={() => setView('list')}><List size={15} />数据清单</button></div></div>
    <div className="dashboard-grid"><section className="journey-area"><div className="journey-heading"><span className="eyebrow">START YOUR JOURNEY</span></div>{view === 'journey' ? <Journey setPage={setPage} /> : <div className="journey-list">{steps.map((step, i) => <button key={step.title} className="journey-list-row" onClick={() => setPage(step.target)}><span className="step-number">0{i + 1}</span><span><strong>{step.title}</strong><small>{step.desc}</small></span><ArrowRight size={16} /></button>)}</div>}</section>
      <aside className="focus-panel"><span className="eyebrow">FOCUS / 01</span><h2>你的下一步</h2><div className="focus-progress"><span>大学与项目</span><span>{count} 个已保存</span></div><h3>{hasSelectedApplication?'查看申请下一步':'建立均衡的申请名单'}</h3><p>{nextAction}</p><button className="outline-button" onClick={() => setPage(hasSelectedApplication?'申请':'大学')}>{hasSelectedApplication?'查看当前申请':'查看项目'} <ArrowRight size={14} /></button><div className="quick-links"><span className="eyebrow">QUICK ACCESS</span><button onClick={() => setPage('文档')}><FileText size={16} />整理申请材料</button><button onClick={() => setPage('写作')}><PenLine size={16} />写作预览 · 尚未接入</button><button onClick={() => setPage('申请')}><GraduationCap size={16} />查看申请进度</button></div><div className="knowledge-card"><div className="knowledge-top"><div><h3>申请参考</h3><p>查看申请指南与本地材料。</p></div><Library size={23} /></div><strong>{count}</strong><p>已保存的申请</p><div className="knowledge-actions"><button onClick={() => setPage('指南')}>查看申请指南</button><button onClick={() => setPage('文档')}>整理资料</button></div></div></aside>
    </div>
  </div>
}
function Stat({ value, label }: { value: string; label: string }) { return <div className="stat"><strong>{value}</strong><span>{label}</span></div> }
function Journey({ setPage }: { setPage: (page: Page) => void }) { return <div className="journey-map"><div className="journey-line" />{steps.map((step, i) => <div className={`journey-step step-${i + 1}`} key={step.title}><div className={`journey-art art-${step.art}`}>{i === 0 || i === 2 || i === 4 ? <CompanionArt variant={i === 0 ? 'working' : i === 2 ? 'welcome' : 'portrait'} className="journey-character"/> : <><div className="art-orb">{i === 1 ? <Trophy size={34} /> : <BookOpen size={34} />}</div><Sparkles className="art-spark" size={17} /></>}</div><span className={`step-dot ${step.state}`}>{step.state === 'done' ? <Check size={12} /> : i + 1}</span><div className="step-caption"><small>0{i + 1}</small><h3>{step.title}</h3><p>{step.desc}</p><button onClick={() => setPage(step.target)}>{step.state === 'done' ? '查看进度' : '继续准备'} <ArrowRight size={13} /></button></div></div>)}</div> }

function PageHeading({ kicker = '2027 · APPLICATION SEASON', title, desc, action }: { kicker?: string; title: string; desc: string; action?: React.ReactNode }) { return <div className="page-heading"><div><span className="eyebrow">{kicker}</span><h1>{title}</h1><p>{desc}</p></div>{action}</div> }
function GuidePage({ setPage }: { setPage: (page: Page) => void }) { const guide = [['01', '选定项目', '结合课程、研究方向与个人背景，建立包含不同录取难度的名单。', '大学'], ['02', '核对要求', '从大学官方页面核对资格、文档与截止时间；未核实的信息标记为待确认。', '申请'], ['03', '准备材料', '整理成绩单、学历证明、英语成绩和推荐信。保留原件及来源。', '文档'], ['04', '写作与修改', '用真实经历呈现你的动机、贡献与目标，避免编造经历。', '写作'], ['05', '提交前检查', '提前核对材料、付款方式与申请系统状态。', '我的计划']]; return <div className="page-content guide-content"><PageHeading title="申请指南" desc="一份清晰的路线，从探索到提交。" />{guide.map(([number, title, desc, target]) => <article className="guide-row" key={number}><span>{number}</span><div><h2>{title}</h2><p>{desc}</p><button onClick={() => setPage(target as Page)}>进入工作区 <ArrowRight size={14} /></button></div></article>)}</div> }
