'use client'

import * as responses from '@/lib/response-schemas'

import {t, type Language} from '../lib/language'
import {Activity,useCallback,useEffect,useRef,useState,type CSSProperties,type FocusEvent} from 'react'
import {Bell,Bookmark,CircleHelp,FolderOpen,ChevronRight,ClipboardCheck,BookOpen,GraduationCap,House,Menu,PanelLeftClose,PanelLeftOpen,PenLine,Settings2,SlidersHorizontal,UserRound,X} from 'lucide-react'
import {PreparationProvider} from './preparation-provider'
import {FundingDraftProvider, useFundingDraft} from './funding-draft'
import {ComparisonPreparation} from './comparison-preparation'
import {MatchComparisons, type RenderPreparation} from './workspace-funding'
import {ChineseDisplayProvider} from '@/lib/chinese-display'
import pen from './pen-workspace.module.css'
import PenHome from './pen-home'
import FirstVisit, {useWelcome} from './first-visit'
import PenReview from './pen-review'
import PenNotifications from './pen-notifications'
import PenHelp from './pen-help'
import AgentChatPanel from './agent-chat-panel'
import CompanionArt, {CompanionAvatar} from './companion-art'
import WorkspaceRecovery from './workspace-recovery'
import WorkspaceSearch, {type SearchDestination} from './workspace-search'
import {useWorkspace,type CatalogueReference} from '@/lib/use-workspace'
import {ASSISTANT_NAME,BRAND_NAME} from '@/lib/branding'
import {assistantCatalogueView,setExploreFundingPreparation,setSavedOpportunity,openSavedSection,startUniversityBrowse,useCatalogueViewState,type SavedKind} from '@/lib/catalogue-view-state'
import {useDeadlineNotifications,type DeadlineNotification} from '@/lib/use-deadline-notifications'
import {useAssistantAppearance} from '@/lib/use-assistant-appearance'
import {useHomeJourney} from '@/lib/home-journey'
import {useWorkspaceNavigation,type ApplicationFocus,type ApplicationTab,type WorkspaceDestination,type WorkspacePage} from '@/lib/use-workspace-navigation'
import {Applications, Plan} from './connected-workspace'
import {Discovery,Saved} from './discovery-workspace'
import {Documents, type DocumentAttachmentRequest} from './documents-workspace'
import GuidePage, {type ChapterId} from './guide-page'
import {Profile} from './profile-workspace'
import {api,type ExploreFilters} from '@/lib/workspace-api'
import {profileCompleteness,type ProfileData} from '@/lib/profile-editor'
import {useWorkspaceLayout} from './workspace-layout'
import WorkspaceNavigationResize from './workspace-navigation-resize'
import './ember-shell.css'
import WorkspaceSettings from './workspace-settings'
import WorkspaceLanguageMenu from './workspace-language-menu'
import WritingWorkspace from './writing-workspace'
import {DeadlineNotificationsButton,SavedDeadlineWatch} from './deadline-notifications'
import FundingTracker from './funding-tracker'

const settingsSections:{value:string;label:string;zh:string;icon:typeof House}[] = [
  {value:'',label:'General',zh:'常规',icon:Settings2},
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
  return <FundingDraftProvider><WorkspaceShell/></FundingDraftProvider>
}

function WorkspaceShell() {
  const fundingDraft = useFundingDraft()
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
  const [activeHomeId,setActiveHomeId]=useState<string|null>(null)
  const [chosenHomeApplication,setChosenHomeApplication]=useState<string|null>(null)
  const [rememberedHomeApplications,setRememberedHomeApplications]=useState<(string|null)[]>([])
  // Pen keeps a completeness ring at the foot of the rail; it reads the same figure as Home.
  const [completeness,setCompleteness]=useState<number|null>(null)
  const [profileExperienceCount,setProfileExperienceCount]=useState<number>()
  const receiveProfileFacts=useCallback((fields:ProfileData['fields'])=>{
    setCompleteness(profileCompleteness(fields))
    setProfileExperienceCount(fields.experiences?.length??0)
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
  const activeHomeApplication=journey.applications.find(app=>app.application_id===chosenHomeApplication)
    ?? rememberedHomeApplications.map(id=>journey.ongoing.find(app=>app.application_id===id)).find(Boolean)
  const homeApplication=activeHomeApplication ?? journey.ongoing.find(app=>app.application_id===activeHomeId) ?? journey.actionable[0] ?? journey.ongoing[0] ?? journey.applications[0]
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
  const [panelOpen,setAssistantOpenState]=useState(false)
  const [assistantWithContent,setAssistantWithContent]=useState(false)
  const [searchRevision,setSearchRevision]=useState(0)
  const [exploreView,updateExplore]=useCatalogueViewState('explore')
  const [startAtBudget,setStartAtBudget]=useState(false)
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
    const onHistory=()=>{
      restore()
      const scroll = window.history.state?.exploreScroll
      if (scroll?.hash === window.location.hash && Number.isFinite(scroll.y)) {
        requestAnimationFrame(() => window.scrollTo({top:scroll.y,behavior:'instant'}))
      }
    }
    restore();window.addEventListener('popstate',onHistory);window.addEventListener('hashchange',restore)
    return()=>{window.removeEventListener('popstate',onHistory);window.removeEventListener('hashchange',restore)}
  },[])
  const assistantLauncher=useRef<HTMLButtonElement>(null)
  const [stepTopic,setStepTopic]=useState<{text:string; chatId:string|null}|null>(null)
  const assistantOpener=useRef<HTMLElement|null>(null)
  const [assistantFocusRequest,setAssistantFocusRequest]=useState<{target:'panel'|'composer'}>()
  const layout=useWorkspaceLayout()
  const [writingFocus,setWritingFocus]=useState(false)
  const [focusAssistant,setFocusAssistant]=useState(false)
  const focusMode=page==='写作' && writingFocus
  const assistantOpen=focusMode ? focusAssistant : panelOpen
  const navigationHidden=focusMode || layout.compactNavigation
  function setFocusMode(active:boolean) {
    assistantOpener.current=null
    setFocusAssistant(false)
    setWritingFocus(active)
  }
  useEffect(()=>{
    setWritingFocus(false)
    setFocusAssistant(false)
  },[page,navigation.writingEntry])
  function setPanelOpen(open:boolean) {
    setAssistantOpenState(open)
    layout.setAssistantOpen(open)
  }
  function setAssistantOpen(open:boolean) {
    if(!open)setAssistantWithContent(false)
    if(focusMode)setFocusAssistant(open)
    else setPanelOpen(open)
  }
  function preserveAssistantForNavigation() {
    assistantOpener.current=null
    setAssistantWithContent(true)
    setAssistantFocusRequest(undefined)
    // A destination leaves the writing focus session, but keeps its open chat.
    setPanelOpen(true)
  }
  useEffect(()=>{
    if(layout.ready&&!layout.assistant.compact)setAssistantOpenState(layout.assistantOpen)
  },[layout.ready,layout.assistant.compact,layout.assistantOpen])
  function toggleNavigation() {
    const target=navigationHidden?'.ember-nav-collapse':'.ember-nav-reopen'
    if(focusMode)setFocusMode(false)
    if(!focusMode || layout.compactNavigation)layout.toggleNavigation()
    requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>(target)?.focus())
  }
  const [mobileOpen,setMobileOpen]=useState(false)
  const sidebarRef=useRef<HTMLElement>(null)
  const mainRef=useRef<HTMLElement>(null)
  const menuRef=useRef<HTMLButtonElement>(null)
  const returningToEditor=useRef(false)
  const [savedComparison,setSavedComparison]=useState<string|null>(null)
  useEffect(()=>{if(page!=='收藏')setSavedComparison(null)},[page])
  const [focusRequest,setFocusRequest]=useState<{target:'models'|'catalogue'}|null>(null)
  useEffect(()=>{
    if(!focusRequest)return
    const frame=requestAnimationFrame(()=>{
      const target=focusRequest.target==='models'?document.getElementById('settings-models'):mainRef.current?.querySelector<HTMLElement>('input[data-catalogue-search]')
      if(target){target.focus({preventScroll:true});target.scrollIntoView({block:'start'})}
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
  const modalOpen=assistantOpen&&layout.assistant.compact&&!assistantWithContent
  useEffect(()=>{
    if(assistantOpen||!assistantOpener.current)return
    const opener=assistantOpener.current
    assistantOpener.current=null
    if(opener.isConnected&&opener.getClientRects().length&&!opener.closest('[inert]'))opener.focus({preventScroll:true})
    if(document.activeElement!==opener){
      assistantLauncher.current?.focus({preventScroll:true})
    }
  },[assistantOpen])
  useEffect(()=>{if(!drawerEnabled)setMobileOpen(false)},[drawerEnabled])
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
      }else if(!modalOpen){
        restoreEditorFocus()
      }
      return false
    }
    setStarterChapter(null)
    setStartAtBudget(false)
    setFamilyState('')
    setMobileOpen(false)
    const changingTab=next==='申请'&&destination?.applicationTab&&destination.applicationTab!==applicationTab
    const changingRecord=next==='申请'&&destination?.applicationId&&destination.applicationId!==w.applicationId
    const previousFocus=document.activeElement
    if(focusMain&&(next!==page||changingTab||changingRecord))requestAnimationFrame(()=>{
      // Preserve the destination's own focus, such as a reopened funding comparison.
      if(document.activeElement!==previousFocus&&mainRef.current?.contains(document.activeElement))return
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
  function openFundingPlanner() {
    if (!openCatalogue('scholarships')) return false
    fundingDraft.setExpanded(true)
    return true
  }
  function openExploreSection(section: 'matches' | 'tracker') {
    if (page !== '探索') {
      if (!changePage('探索')) return false
      setFamilyView(section)
      return true
    }
    if (familyView === section) return true
    const {history, location} = window
    const hash = '#explore/' + section
    history.replaceState({...history.state, exploreScroll: {hash: location.hash, y: window.scrollY}}, '')
    history.pushState({...history.state, lumioIndex: (history.state?.lumioIndex ?? 0) + 1,
      exploreScroll: {hash, y: 0}, catalogueParent: null, cataloguePreparing: null}, '',
      location.pathname + location.search + hash)
    setMobileOpen(false)
    setFamilyState(section)
    requestAnimationFrame(() => {
      window.scrollTo({top: 0, behavior: 'instant'})
      mainRef.current?.focus({preventScroll:true})
    })
    return true
  }
  function openSaved(kind:SavedKind,id?:string) {
    if(!changePage('收藏'))return false
    openSavedSection(kind,id)
    return true
  }
  function openAssistantCatalogue(filters?:ExploreFilters) {
    if(!changePage('探索',undefined,false))return false
    if(filters){
      // A new search replaces local filters but keeps any unsaved comparison in the workspace.
      setSearchRevision(previous=>previous+1)
      fundingDraft.setTarget(null)
      fundingDraft.setExpanded(filters.tab==='universities' && Boolean(filters.degree) &&
        Boolean(filters.subject) && !filters.subject.includes('|') && !fundingDraft.draft?.leads.length)
      updateExplore(assistantCatalogueView(filters))
    }else openReferenceSearch()
    preserveAssistantForNavigation()
    setFocusRequest({target:'catalogue'})
    return true
  }
  function openReferenceSearch() {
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
    preserveAssistantForNavigation()
    setFocusRequest({target:'models'})
    return true
  }
  function openAssistantResearch(jobId:string) {
    if(!changePage('探索',undefined,false))return false
    preserveAssistantForNavigation()
    w.focusResearchJob(jobId)
    requestAnimationFrame(()=>mainRef.current?.focus({preventScroll:true}))
    return true
  }
  const openExplore=()=>openCatalogue('universities')
  const renderPreparation: RenderPreparation = item => <ComparisonPreparation item={item} workspace={w}
    onPrepare={openApplicationRecord} onOpenAssistant={openAssistant}/>
  function showAssistant(reference:CatalogueReference|null,opener:HTMLElement|null) {
    assistantOpener.current=opener??assistantLauncher.current
    w.declineAssistant()
    w.setAssistantReference(reference)
    setAssistantFocusRequest({target:page==='写作'||w.assistantDraft.trim()?'composer':'panel'})
    setAssistantOpen(true)
  }
  function askAboutStep(text: string) {
    const active = document.activeElement
    assistantOpener.current = active instanceof HTMLElement ? active : assistantLauncher.current
    if (!w.assistantDraft && !w.assistantFiles.length && !w.reviewOnly && !w.assistantReference &&
        !w.busy && !w.assistantApproval && !w.uncertain && !w.chatCreationPending) {
      w.setAssistantDraft(text)
      setStepTopic(null)
    } else {
      setStepTopic({text, chatId: w.chatId})
    }
    setAssistantOpen(true)
    setAssistantFocusRequest({target:'composer'})
  }
  useEffect(() => {
    if (!assistantOpen || page !== '首页' || stepTopic?.chatId !== w.chatId) setStepTopic(null)
  }, [assistantOpen, page, stepTopic, w.chatId])
  function askAboutReview(excerpt?: string) {
    if (excerpt) w.setAssistantDraft(w.assistantDraft ? `${w.assistantDraft}\n\n${excerpt}` : excerpt)
    openAssistant()
    setAssistantFocusRequest({target:'composer'})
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
      const bottom=window.innerHeight-8
      const rect=target.getBoundingClientRect()
      const delta=rect.height>bottom-top||rect.top<top?rect.top-top:rect.bottom>bottom?rect.bottom-bottom:0
      if(delta)window.scrollBy({top:delta,behavior:'instant'})
    })
  }
  const activeProfileTab=page==='文档'?'Documents':familyView==='experience'?'Experience':'Facts'
  const profileTabs=(counts?:{Experience:number;Documents?:number})=>{
    const tabCounts={Experience:counts?.Experience??profileExperienceCount,
      Documents:w.recordsLoaded&&!w.recordsReadError?w.documents.length:counts?.Documents}
    return <nav className={pen.tabs} aria-label={english?'Profile sections':'个人资料分区'}>
    {([['Facts','基本资料'],['Experience','经历'],['Documents','文档']] as const).map(([label,zh])=>
      <button key={label} aria-current={label===activeProfileTab?'page':undefined}
        onClick={()=>{
          if(changePage(label==='Documents'?'文档':'我的资料'))setFamilyView(label==='Experience'?'experience':'')
        }}>{english?label:zh}
          {label !== 'Facts' && Boolean(tabCounts[label]) && <span className={pen.tabCount} aria-hidden="true">{tabCounts[label]}</span>}
        </button>)}
  </nav>
  }
  const navigationPage = page === '文档' ? '我的资料' : page
  const pageTitle=navigationPage==='我的资料'?(english?'Profile':'个人资料'):
    page==='收藏'?(english?'Saved':'收藏'):page==='探索'?(english?'Explore':'探索'):t(page)
  function navigateSearch(next:SearchDestination){
    switch(next){
      case '探索':return openCatalogue('universities')
      case 'scholarships':return openCatalogue('scholarships')
      case '申请':return openApplication('records')
      case 'plan':return openApplication('plan')
      case 'matches':case 'tracker':return openExploreSection(next)
      case 'experience':case 'agent':case 'help':case 'notifications':
        if(!changePage(next==='experience'?'我的资料':'设置'))return false
        setFamilyView(next)
        return true
      default:return changePage(next)
    }
  }
  const compactRecovery=w.backgroundReadFailed&&(page==='探索'||page==='收藏')
  const [tourRequested,setTourRequested]=useState(false)
  const welcome=useWelcome()
  const introduction=welcome.visible && page==='首页' && journey.status==='ready' && !journey.applications.length &&
        w.recordsLoaded && !w.recordsReadError && !w.applications.length && !w.documents.length &&
        <FirstVisit dismiss={welcome.dismiss} onFunding={openFundingPlanner} english={english} onSearch={(country,query)=>{
          if(!changePage('探索'))return
          startUniversityBrowse()
          updateExplore({country,query})
        }} onAsk={prompt=>{
          if(!w.chatId && !w.assistantDraft && !w.busy && !w.chatCreationPending)w.setAssistantDraft(prompt)
          openAssistant()
          setAssistantFocusRequest({target:'composer'})
        }}/>
  const sidebarAction=navigationHidden
    ? (english?'Expand sidebar':'展开侧栏') : (english?'Collapse sidebar':'收起侧栏')
  return <CompanionAvatar.Provider value={appearance.avatar}><PreparationProvider timezone={deadlines.inbox?.settings.timezone}><ChineseDisplayProvider connection={w.connection}><div data-ember data-assistant-with-content={assistantOpen&&assistantWithContent||undefined} data-navigation-collapsed={navigationHidden||undefined} data-studio data-campus-scene={campusScenes[page]} className={`${pen.shell} workspace-shell ${assistantOpen&&!modalOpen?'assistant-docked':''} ${assistantOpen&&layout.assistant.width>=520?'assistant-wide':''} ${layout.motion?'companion-motion-enabled':''}`} style={{'--assistant-width':`${layout.assistant.width}px`,'--sidebar-width':`${focusMode?0:layout.sidebarWidth}px`} as CSSProperties}>
    <title>{[...new Set([pageTitle, section]), t(BRAND_NAME)].join(' · ')}</title>
    <meta name="description" content={t('探索已核对的留学项目，整理个人资料与申请材料。')}/>
    {!modalOpen && !mobileNavOpen && <a className="skip-to-workspace" href="#workspace-main"
      onClick={event=>{event.preventDefault();mainRef.current?.focus()}}>
      {english?'Skip to main content':'跳到主要内容'}
    </a>}
    {mobileNavOpen&&<button className="mobile-nav-backdrop" tabIndex={-1} aria-label={t("关闭导航")} onClick={()=>setMobileOpen(false)}/>}
    {layout.ready&&<aside ref={sidebarRef} id="workspace-navigation" role={mobileNavOpen?'dialog':undefined} aria-modal={mobileNavOpen?true:undefined} aria-label={t("工作台导航")} inert={modalOpen||(!drawerEnabled&&navigationHidden)} className={`sidebar ${mobileNavOpen?'mobile-open':''}`}>
      <button className="mobile-nav-close" onClick={()=>setMobileOpen(false)} aria-label={t("关闭导航")}><X size={20}/></button>
      <div className="ember-brand-row"><button className="brand" onClick={()=>changePage('首页')} aria-label={t("{0}首页", t(BRAND_NAME))}>
        <BookOpen size={25} aria-hidden="true"/><span>{t(BRAND_NAME)}</span>
      </button>
        {drawerEnabled && <WorkspaceLanguageMenu compact language={language} onChange={switchLanguage}/>}
        <button className="ember-nav-collapse" aria-label={sidebarAction} title={sidebarAction} aria-controls="workspace-navigation" aria-expanded="true" onClick={toggleNavigation}><PanelLeftClose size={16}/></button></div>
      <nav className="side-nav" aria-label={t("主导航")}>{destinations.map(({label,title,icon:Icon})=>{
        const active = label === navigationPage
        const visible=language==='en'?title:t(label)
        return <button key={title} className={`nav-item ${active?'active':''}`} onClick={()=>navigateSearch(label)} title={visible} aria-label={label==='申请'?(english?'My applications':'查看我的申请'):label==='收藏'?(english?'Open saved':'打开收藏'):undefined} aria-current={active?'page':undefined}><Icon aria-hidden="true" size={20}/><span>{visible}</span></button>
      })}</nav>
      {page!=='首页'&&<div className="ember-scenery" aria-hidden="true"/>}
      <div className="sidebar-bottom">
        <button className="ember-quick-tour" onClick={()=>{
          if(changePage('首页'))setTourRequested(true)
        }}><CircleHelp size={16}/>{english?'Quick tour':'快速导览'}</button>
        {completeness!==null&&completeness>0?<div className={pen.railFacts} role="img" aria-label={english?`Profile completeness ${completeness}%`:`资料完整度 ${completeness}%`}><span className="factsLine"><span>{language==='en'?'Profile progress':'资料完整度'}</span><b>{completeness}%</b></span><span className="factsBar"><i style={{width:`${completeness}%`}}/></span></div>:null}
        <button type="button" className="ember-settings" aria-current={page==='设置'?'page':undefined}
          onClick={()=>changePage('设置')}><Settings2 size={16}/>{english?'Settings':'设置'}</button>
      </div>
      {!drawerEnabled&&!navigationHidden&&<WorkspaceNavigationResize {...layout.navigation} english={english}/>}
    </aside>}
    <main id="workspace-main" data-page={page} ref={mainRef} tabIndex={-1} aria-label={t(page)} inert={modalOpen||mobileNavOpen} className="main-area" onFocusCapture={revealMainFocus} onBlurCapture={navigation.rememberEditorSelection} onSelectCapture={navigation.rememberEditorSelection}>
      <header className="topbar">
        {!layout.tablet&&navigationHidden&&<button className="ember-nav-reopen" aria-label={sidebarAction} title={sidebarAction}
          aria-controls="workspace-navigation" aria-expanded="false" onClick={toggleNavigation}>
          <PanelLeftOpen size={18}/>
        </button>}
        <span className={`${pen.intake} ember-crumb`}>
          <span>{page === '申请' ? <>
            <span className={pen.fullTitle}>{pageTitle}</span>
            <span className={pen.compactTitle}>{section}</span>
          </> : page==='首页'?<span aria-hidden="true">
            <span className={pen.fullTitle}>{english?'My roadmap':'我的路线图'}</span>
            <span className={pen.compactTitle}>{english?'Roadmap':'路线图'}</span>
          </span>:pageTitle}</span>
          {page==='指南'?<span className={pen.guideCrumb} ref={setGuideCrumb}/>:page!=='首页'&&page!=='收藏'&&<span className={pen.crumbDetail}>
            <span className={pen.crumbSep} aria-hidden="true">/</span>
            <span className={pen.crumbNow}>{section}</span>
          </span>}
        </span>
        <div className="topbar-actions">
          {compactRecovery&&<WorkspaceRecovery workspace={w} compact/>}
          <WorkspaceSearch onNavigate={navigateSearch} defaultTab={fundingView?'scholarships':'universities'}
            applications={journey.applications} onApplication={openApplicationRecord}
            onComparison={id=>{
              if(!openSaved('all'))return false
              if(modalOpen)preserveAssistantForNavigation()
              setSavedComparison(id)
              return true
            }}
            onSearch={(query,tab)=>{
              if(!changePage('探索'))return false
              fundingDraft.setExpanded(false)
              fundingDraft.setTarget(null)
              setFamilyView('')
              startUniversityBrowse()
              updateExplore(tab==='scholarships'?{tab,scholarshipQuery:query}:{tab,query})
              return true
            }}/>
          <div className={pen.bell}><DeadlineNotificationsButton notifications={deadlines} onOpenRecord={openReminderRecord} onOpenSaved={()=>changePage('收藏')} onOpenPlan={()=>openApplication('plan')}/></div>
          <button ref={assistantLauncher} hidden={assistantOpen} className={pen.agentToggle} aria-label={language==='en'?'Open Wren':'打开小渡'} aria-controls="agent-chat-panel" aria-expanded={assistantOpen} onClick={event=>showAssistant(null,event.currentTarget)}><CompanionArt avatar={appearance.avatar}/><span className={pen.agentName}>{section&&<span className={pen.askPrefix}>{english?'Ask ':'询问 '}</span>}{t(ASSISTANT_NAME)}</span><ChevronRight aria-hidden size={15}/></button>
          {!drawerEnabled&&<WorkspaceLanguageMenu compact language={language} onChange={switchLanguage}/>}
          <button ref={menuRef} className="mobile-menu" aria-controls="workspace-navigation"
            onClick={()=>setMobileOpen(!mobileOpen)} aria-label={t("切换侧栏")} aria-expanded={mobileOpen}><Menu size={21}/></button>
        </div>
      </header>
      {page==='探索'&&<nav className={pen.tabs} aria-label={english?'Explore sections':'探索分区'}>
        {([['universities','Universities','大学'],['scholarships','Scholarships','奖学金'],['matches','Matches','匹配']] as const).map(([key,label,zh]) =>
          <button key={key} aria-current={(familyView==='matches'?key==='matches':fundingView?key==='scholarships':key==='universities')?'page':undefined}
            onClick={()=>key==='matches'?navigateSearch('matches'):openCatalogue(key)}>{english?label:zh}</button>)}
      </nav>}
      {page==='申请'&&<nav className={pen.tabs} aria-label={english?'Application sections':'申请分区'}>
        <button aria-current={applicationTab==='records'?'page':undefined}
          onClick={()=>openApplication('records')}>{english?'Records':'申请记录'}</button>
        <button aria-current={applicationTab==='plan'?'page':undefined}
          onClick={()=>openApplication('plan')}>{english?'Plan':'申请计划'}</button>
      </nav>}
      {w.error&&!compactRecovery&&!(assistantOpen&&w.assistantUncertain)&&<WorkspaceRecovery workspace={w}/>}

      {page==='首页'?<PenHome
        awaitingRecords={!w.recordsLoaded&&!w.recordsReadError&&!w.error}
        onGuide={chapter=>{if(changePage('指南',undefined,false))setStarterChapter(chapter)}}
        onBudget={()=>{if(changePage('我的资料'))setStartAtBudget(true)}}
        onTracker={()=>openExploreSection('tracker')} tourRequested={tourRequested} onTourOpened={()=>setTourRequested(false)} introduction={introduction} workspace={w} journey={journey} onActiveApplicationChange={setActiveHomeId} selectedApplicationId={activeHomeApplication?.application_id??null} onPlan={id=>openApplication('plan',id)} onOpenDocuments={id=>openDocuments(id,'upload')} onOpenSaved={openSaved} onDeadline={id=>openApplication('records',id,{kind:'deadline'})} onNavigate={next=>next==='申请'?openApplication('plan',homeApplication?.application_id):changePage(next)} onSelectApplication={chooseHomeApplication} onOpenAction={(id,requirementId)=>requirementId?openApplication('records',id,{kind:'requirement',id:requirementId}):openApplicationRecord(id)} onAsk={askAboutStep} onOpenFunding={openFundingPlanner}/>:page==='审阅'?<PenReview onWriting={()=>changePage('写作')} onAsk={askAboutReview}/>:page==='探索'?<>
        <Activity mode={familyView==='tracker'||familyView==='matches'?'hidden':'visible'}>
          <Discovery key={searchRevision} workspace={w} onPrepare={openApplicationRecord} onAsk={showAssistant} onOpenAssistant={openAssistant}
            onTracker={()=>openExploreSection('tracker')} onBookmarkChange={refreshDeadlines}
            renderDeadlineWatch={id=><SavedDeadlineWatch key={id} id={id} notifications={deadlines}/>}/>
        </Activity>
        {familyView==='tracker'&&<FundingTracker journey={journey} onCompare={openExplore} workspace={w} onOpenSaved={id=>openSaved('scholarship',id)}
          onJourneySaved={()=>{journey.refresh();void w.refresh()}} openApplication={openApplicationRecord} onExplore={()=>openCatalogue('scholarships')}
          renderPreparation={renderPreparation} renderDeadlineWatch={id=><SavedDeadlineWatch key={id} id={id} notifications={deadlines}/>}/>}
        {familyView==='matches'&&<PenReview matches onWriting={openExplore} onAsk={askAboutReview}
          comparisons={<MatchComparisons onCompare={openExplore} renderPreparation={renderPreparation}/>}/>}
      </>:
       page==='收藏'?<Saved workspace={w}
         comparisonFocus={savedComparison?{id:savedComparison,done:()=>setSavedComparison(null)}:undefined} onPrepare={openApplicationRecord} onAsk={showAssistant} onOpenAssistant={openAssistant} onExplore={openExplore} onPlan={()=>openApplication('plan')} onBookmarkChange={refreshDeadlines} renderDeadlineWatch={id=><SavedDeadlineWatch key={id} id={id} notifications={deadlines}/>}/>:
       page==='我的资料'?<Profile startAtBudget={startAtBudget} workspace={w} tabs={profileTabs} onAsk={openAssistant} onDocuments={()=>changePage('文档')} onDirtyChange={navigation.onProfileDirtyChange} onFactsChange={receiveProfileFacts} section={familyView==='experience'?'experience':'facts'}/>:
       page==='文档'?<Documents tabs={profileTabs()} workspace={w} attachmentRequest={attachmentRequest} onAttachmentRequestHandled={()=>setAttachmentRequest(null)} onStartWriting={()=>changePage('写作',{draftId:null})} openDraft={draftId=>changePage('写作',{draftId})}/>:
       page==='写作'?<WritingWorkspace focusMode={focusMode} onFocusModeChange={setFocusMode} key={navigation.writingEntry} workspace={w} onAsk={openAssistant} onDraftChange={navigation.rememberWritingDraft} draftId={navigation.writingDraftId} onDirtyChange={navigation.onWritingDirtyChange} leaveIntent={navigation.writingLeaveIntent}/>:
       page==='申请' && applicationTab==='plan' ? <Plan workspace={w} journey={journey}
         onJourneySaved={() => {journey.refresh(); void w.refresh()}}
         onDeadlineConfirmed={refreshDeadlines} openApplication={id=>openApplication('records',id,{kind:'requirements'})} onExplore={openExplore}/> :
       page==='申请'?<Applications workspace={w} journey={journey} focus={navigation.applicationFocus} openDocuments={openDocuments} onSelectApplication={id=>changePage('申请',{applicationId:id,applicationTab:'records'})} openAssistant={openAssistant} openPlan={id=>openApplication('plan',id)} onExplore={openExplore}/>:
       page==='设置'?<div className={pen.settingsShell}>
         <nav className={pen.settingsNav} aria-label={language==='en'?'Settings sections':'设置分区'}>
           {settingsSections.map(({value,label,zh,icon:Icon})=><button type="button" key={label} aria-current={familyView===value?'page':undefined} onClick={()=>{if(changePage('设置'))setFamilyView(value)}}><Icon size={17} aria-hidden="true"/><span>{english?label:zh}</span></button>)}
         </nav>
         <div className={pen.settingsBody}>
           <div hidden={familyView==='notifications'||familyView==='help'}><WorkspaceSettings language={language} onLanguageChange={switchLanguage} timezone={deadlines.inbox?.settings.timezone} section={familyView==='agent'?'agent':'general'} onOpenAssistant={openAssistant} onDirtyChange={navigation.onSettingsDirtyChange} appearance={appearance} workspace={w} motion={layout.motion} onMotionChange={layout.setMotion} onResetLayout={layout.reset} layoutStorageUnavailable={layout.storageUnavailable}/></div>
           {familyView==='notifications'&&<PenNotifications notifications={deadlines} onOpen={openReminderRecord}/>}
           {familyView==='help'&&<PenHelp feedback={feedback} onFeedback={setFeedback} onGuide={chapter=>{if(changePage('指南',undefined,false))setStarterChapter(chapter)}} onSettings={()=>{if(changePage('设置'))setFamilyView('agent')}}/>}
         </div>
       </div>:<GuidePage breadcrumb={guideCrumb} allChapters={section} initialChapter={starterChapter} workspace={w} onAsk={openAssistant} onNavigate={changePage} onOpenApplication={openApplication}/>}
    </main>
    <div className="assistant-host" inert={mobileNavOpen}>
      <AgentChatPanel stepTopic={stepTopic?.chatId === w.chatId ? stepTopic.text : undefined}
        onDismissTopic={()=>setStepTopic(null)} page={page==='探索'&&familyView==='matches'?'审阅':page} funding={fundingView} avatar={appearance.avatar} workspace={w} open={assistantOpen} focusRequest={assistantFocusRequest} onOpenChange={open=>{
        if(!open&&!assistantOpener.current)assistantOpener.current=assistantLauncher.current
        setAssistantOpen(open)
      }}
        layout={{...layout.assistant,compact:layout.assistant.compact&&!assistantWithContent}} viewedApplicationId={viewedApplicationId} viewedApplicationKey={`${page}:${applicationTab}:${viewedApplicationId??''}`} journeyApplications={journey.applications} onOpenResearch={openAssistantResearch} onOpenSettings={openAssistantSettings} onOpenCatalogue={openAssistantCatalogue} onOpenRecovery={()=>{if(!changePage('文档'))return false;preserveAssistantForNavigation();return true}}
        onOpenForm={(id,kind)=>{
          if(w.chat?.selected_application_id===id && openApplication('records',id,{kind}))preserveAssistantForNavigation()
        }}
        onOpenApplication={(applicationId,portalReview)=>{
          if(portalReview&&portalReview.application_id!==applicationId)return
          const opened=portalReview?openApplication('records',applicationId,{kind:'portal_review',reference:{...portalReview}}):openApplicationRecord(applicationId)
          if(opened)preserveAssistantForNavigation()
        }}/>
    </div>
  </div></ChineseDisplayProvider></PreparationProvider></CompanionAvatar.Provider>
}
