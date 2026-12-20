'use client'

import * as responses from '@/lib/response-schemas'
import {useNotice} from "../lib/use-notice"
import {currentLanguage, localizedLabels, t} from '../lib/language'
import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {Check, ChevronDown, Download, History, Plus, Search, X} from 'lucide-react'
import {api, ApiError, json} from '@/lib/workspace-api'
import type {Workspace} from '@/lib/use-workspace'
import type {WritingLeaveIntent} from '@/lib/use-workspace-navigation'
import {sameWriting, writingContent, type SavedWritingContent, type WritingSnapshot} from '@/lib/writing-content'
import {writingCounts} from '@/lib/writing-counts'
import {downloadWriting, printWriting, type WritingFormat} from '@/lib/writing-export'
import {WritingEditor, WritingPreview} from './writing-editor'
import styles from './writing-workspace.module.css'
import {ASSISTANT_NAME} from '@/lib/branding'
import {AssessmentPanel} from './assessment-panel'
import {WritingBriefEditor, type BriefEdit} from './writing-brief-editor'
import {StudioHeading} from './studio-heading'

type Revision = responses.ResponseOf<typeof responses.WritingRevisionSchema>

type Draft = responses.ResponseOf<typeof responses.WritingDraftSchema>
type Listing = responses.ResponseOf<typeof responses.WritingListingSchema>
type Drawer = 'drafts' | 'history' | 'prompt'
const copy = (english: string, chinese: string) => currentLanguage() === 'en' ? english : chinese
const pageSize = 20
const empty: WritingSnapshot = {text: '', rich_text: writingContent({text: ''})}
const drawerTitles: Record<Exclude<Drawer, 'prompt'>, string> = localizedLabels({drafts: '本地文稿', history: '历史版本'})
const versionName = (kind: string) => kind === 'original' ? t("原稿") : kind === 'accepted' ? t("接受的格式建议") : copy('Revision', '修订稿')

export default function WritingWorkspace({workspace: w, onDirtyChange, draftId, onDraftChange, onAsk, focusMode, onFocusModeChange, leaveIntent}: {
  leaveIntent?: WritingLeaveIntent
  focusMode: boolean
  onFocusModeChange: (active: boolean) => void
  workspace: Workspace; onDirtyChange?: (dirty: boolean) => void; draftId?: string | null; onDraftChange?: (id: string | null, replace?: boolean) => void; onAsk: () => void
}) {
  const [listing, setListing] = useState<Listing>({entries: [], total_count: 0, next_offset: null})
  const [offset, setOffset] = useState(0)
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useNotice()
  const [draft, setDraft] = useState<Draft | null>(null)
  const [title, setTitle] = useState('')
  const [editorSeed, setEditorSeed] = useState({key: 0, content: empty.rich_text})
  const [editor, setEditor] = useState<WritingSnapshot>(empty)
  const latestEditor = useRef(editor)
  const [composing, setComposing] = useState(false)
  const [history, setHistory] = useState<Revision | null>(null)
  const [historyVersion, setHistoryVersion] = useState(0)
  const [historyError, setHistoryError] = useNotice()
  const [drawer, setDrawer] = useState<Drawer | null>(null)
  const canvas = useRef<HTMLDivElement>(null)
  const focusAfterCreate = useRef(false)
  const promptAlert = useRef<HTMLParagraphElement>(null)
  const [briefEdit, setBriefEdit] = useState<BriefEdit | null>(null)
  const [promptEdited, setPromptEdited] = useState(false)
  const [promptTitle, setPromptTitle] = useState('')
  const toolsPanel = useRef<HTMLDetailsElement>(null)
  const moreMenu = useRef<HTMLDetailsElement>(null)
  const [library,setLibrary]=useState(!draftId)
  const initialDraftRail = useRef(Boolean(draftId))
  const firstListing = useRef(true)
  const titleField = useRef<HTMLInputElement>(null)
  const focusNewTitle = useRef(false)
  const [search,setSearch]=useState('')
  const [mode,setMode]=useState<'Prompt'|'Outline'|'Review'|'Ask'>('Review')
  const dialog = useRef<HTMLDialogElement>(null)
  const [readError, setReadError] = useNotice()
  const [notice, setNotice] = useNotice()
  const [conflict, setConflict] = useState<'stale' | 'reviewed' | null>(null)
  const [loading, setLoading] = useState(Boolean(draftId))
  const [mutating, setMutating] = useState(false)
  const [exportVersion, setExportVersion] = useState(0)
  const [libraryFormat, setLibraryFormat] = useState<'docx' | 'pdf'>('docx')
  const exportMenu = useRef<HTMLDetailsElement>(null)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useNotice()
  const [failedSave, setFailedSave] = useState<'prompt' | 'editor' | null>(null)
  const [savedAt, setSavedAt] = useState<string | null>(null)
  const [saveFailed, setSaveFailed] = useState(false)
  const autosaveTimer = useRef<number | null>(null)
  const pendingSave = useRef<Promise<boolean> | null>(null)
  const confirmedDraft = useRef<Draft | null>(null)
  const autosaveLatest = useRef<() => Promise<boolean>>(async () => false)
  const generation = useRef(0)
  const historyGeneration = useRef(0)
  const listingGeneration = useRef(0)
  const listingPage = useRef(offset)
  listingPage.current = offset
  const mounted = useRef(true)
  const pendingPrompt = w.uncertain && failedSave === 'prompt'
  const promptError = failedSave === 'prompt' && !w.busy
    ? w.error || copy('Could not confirm this save.', '无法确认是否保存成功。') : ''
  const editorLocked = loading || mutating || pendingPrompt
  const titleLocked = loading || pendingPrompt || (failedSave !== null && w.uncertain)
  const blocked = w.busy || w.uncertain || editorLocked || composing
  const dirty = composing || (draft ? !sameWriting(editor, draft) || title.trim() !== draft.title : Boolean(editor.text || title))
  const leaveSnapshot = useRef({dirty, editor, draft, title})
  leaveSnapshot.current = {dirty, editor, draft, title}
  const characters = [...editor.text].length
  const dirtyCallback = useRef(onDirtyChange)
  dirtyCallback.current = onDirtyChange
  useEffect(() => {dirtyCallback.current?.(dirty || promptEdited || Boolean(briefEdit))}, [dirty, promptEdited, briefEdit])
  useEffect(() => () => dirtyCallback.current?.(false), [])

  function editorChanged(value: WritingSnapshot) {
    latestEditor.current = value
    setEditor(value)
  }

  function resetEditor(saved: SavedWritingContent) {
    const content = writingContent(saved)
    editorChanged({text: saved.text, rich_text: content})
    setEditorSeed(previous => ({key: previous.key + 1, content}))
  }

  // List, editor and history each have their own request identity.
  async function loadList(page = listingPage.current) {
    const request = ++listingGeneration.current
    const current = () => mounted.current && request === listingGeneration.current && page === listingPage.current
    setListLoading(true)
    setListError('')
    try {
      const result = await api(`/writing?limit=${pageSize}&offset=${page}`, responses.WritingListingSchema)
      if (current()) {
        if (firstListing.current) {initialDraftRail.current = result.total_count > 0; firstListing.current = false}
        setListing(result)
      }
    } catch (error) {
      if (current()) setListError((error as Error).message)
    } finally {
      if (current()) setListLoading(false)
    }
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      // Preserve unexpected exits, while an explicit discard leaves unsent edits behind.
      // Already dispatched saves retain their original completion and recovery path.
      const latest = leaveSnapshot.current
      mounted.current = false
      generation.current++
      listingGeneration.current++
      historyGeneration.current++
      if (!latest.dirty || leaveIntent?.discardUnsent) return
      // Join an existing save before flushing newer text. A new draft must never
      // be created twice while its first creation response is still pending.
      const pending = pendingSave.current
      if (pending) void pending.then(ok => {
        if (ok && (!confirmedDraft.current || !sameWriting(latest.editor, confirmedDraft.current) || latest.title.trim() !== confirmedDraft.current.title)) return autosaveLatest.current()
      })
      else void autosaveLatest.current()
    }
  }, [])
  useLayoutEffect(() => {
    if (!focusNewTitle.current) return
    focusNewTitle.current = false
    titleField.current?.focus()
  }, [editorSeed.key])
  useEffect(() => {void loadList(offset)}, [offset])
  useEffect(() => {if (draftId && draftId !== confirmedDraft.current?.draft_id) void open(draftId)}, [draftId])
  useEffect(() => {
    const panel = dialog.current
    if (!panel) return
    if (drawer && !panel.open) panel.showModal()
    if (!drawer && panel.open) panel.close()
  }, [drawer, pendingPrompt])
  useEffect(() => {
    if (drawer === 'prompt' && promptError) promptAlert.current?.focus()
    if (drawer !== 'prompt' && !w.busy && !w.uncertain && failedSave) setFailedSave(null)
    if (focusAfterCreate.current && !drawer && !editorLocked) {
      focusAfterCreate.current = false
      canvas.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus()
    }
  }, [drawer, promptError, w.busy, w.uncertain, failedSave, editorLocked])
  useEffect(() => {
    function closeOutsideMenus(event: PointerEvent | FocusEvent) {
      for (const menu of [exportMenu.current, moreMenu.current]) {
        if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false
      }
    }
    document.addEventListener('pointerdown', closeOutsideMenus)
    document.addEventListener('focusin', closeOutsideMenus)
    return () => {
      document.removeEventListener('pointerdown', closeOutsideMenus)
      document.removeEventListener('focusin', closeOutsideMenus)
    }
  }, [])

  function clearHistory() {
    historyGeneration.current++
    setHistory(null)
    setHistoryVersion(0)
    setHistoryError('')
  }

  async function open(id: string, keepEditor = false) {
    const request = ++generation.current
    if (exportMenu.current) exportMenu.current.open = false
    setLoading(true)
    setReadError('')
    setExportError('')
    setSaveFailed(false)
    setNotice('')
    try {
      const result = await api(`/writing/${id}`, responses.WritingDraftSchema)
      if (!mounted.current || request !== generation.current) return
      setLibrary(false)
      setDraft(result)
      confirmedDraft.current = result
      onDraftChange?.(result.draft_id)
      if (!keepEditor) setTitle(result.title)
      setExportVersion(result.version)
      clearHistory()
      setConflict(keepEditor ? 'reviewed' : null)
      if (!keepEditor) {
        setBriefEdit(null)
        resetEditor(result)
        setDrawer(null)
      }
    } catch (error) {
      if (mounted.current && request === generation.current) setReadError((error as Error).message)
    } finally {
      if (mounted.current && request === generation.current) setLoading(false)
    }
  }

  async function canSwitch() {
    if (composing || conflict || w.uncertain) return false
    if (briefEdit && !window.confirm(copy('Discard your changes to the prompt?', '放弃对写作要求的修改？'))) return false
    if (!dirty && !pendingSave.current) return true
    if (!draft && !editor.text.trim() && !pendingSave.current) {
      return window.confirm(copy('Discard the unsaved draft title?', '放弃尚未保存的文稿标题？'))
    }
    const saved = await autosave()
    return saved && Boolean(confirmedDraft.current && sameWriting(latestEditor.current, confirmedDraft.current)
      && leaveSnapshot.current.title.trim() === confirmedDraft.current.title)
  }

  function closeDrawer() {
    if (drawer === 'prompt') {
      if (mutating) return
      if (pendingPrompt) {
        // Keep the fields mounted so a rejected retry can reopen the same form.
        dialog.current?.close()
        return
      }
      if (promptEdited && !window.confirm(copy('Discard the unsaved prompt?', '放弃尚未保存的写作要求？'))) return
    }
    setPromptEdited(false)
    setDrawer(null)
  }

  function fresh() {
    if (exportMenu.current) exportMenu.current.open = false
    setBriefEdit(null)
    setLoading(false)
    setLibrary(false)
    generation.current++
    setDraft(null)
    confirmedDraft.current = null
    onDraftChange?.(null)
    setTitle('')
    resetEditor(empty)
    clearHistory()
    setExportVersion(0)
    setConflict(null)
    setNotice('')
    setReadError('')
    setExportError('')
    setSaveFailed(false)
    setDrawer(null)
  }

  async function mutation(path: string, body: object, operation: 'save' | 'propose' | 'accept' | 'reject' | 'autosave' | 'brief', method = 'POST') {
    const request = ++generation.current
    const creatingFromPrompt = operation === 'save' && drawer === 'prompt'
    const options = json({action_id: crypto.randomUUID(), ...body}, method)
    const before = latestEditor.current
    const titleBefore = leaveSnapshot.current.title
    const current = () => mounted.current && request === generation.current
    return w.execute(async () => {
      if (current()) {setMutating(true); setReadError(''); setNotice('')}
      try {
        const result = await api(path, responses.WritingDraftSchema, options)
        confirmedDraft.current = result
        if (!current()) return
        setFailedSave(null)
        setSaveFailed(false)
        setDraft(result)
        if (operation === 'brief') setBriefEdit(null)
        setLibrary(false)
        onDraftChange?.(result.draft_id, true)
        if (leaveSnapshot.current.title === titleBefore) setTitle(result.title)
        if (creatingFromPrompt) {
          focusAfterCreate.current = true
          setPromptEdited(false)
          setDrawer(null)
          setMode('Prompt')
        }
        if (operation === 'save' || operation === 'accept') {
          if (!exportMenu.current?.open) setExportVersion(result.version)
          clearHistory()
          setNotice("已保存在本地。")
        }
        if (operation === 'autosave') {
          if (!exportMenu.current?.open) setExportVersion(result.version)
          clearHistory()
          setNotice('')
          setSavedAt(new Date().toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}))
        }
        if (operation === 'accept' && sameWriting(latestEditor.current, before)) resetEditor(result)
        setConflict(null)
        if (operation === 'save' || operation === 'accept' || operation === 'autosave') void loadList()
      } catch (error) {
        if (current()) {
          setFailedSave(creatingFromPrompt ? 'prompt' : 'editor')
          if (!creatingFromPrompt && (operation === 'save' || operation === 'autosave')) setSaveFailed(true)
          if (!creatingFromPrompt && error instanceof ApiError && error.code === 'writing_conflict') setConflict('stale')
        }
        throw error
      } finally {
        if (current()) setMutating(false)
      }
    })
  }

  function persistEditor(operation: 'save' | 'autosave'): Promise<boolean> {
    if (pendingSave.current) return pendingSave.current
    if (conflict || w.uncertain) return Promise.resolve(false)
    const saved = confirmedDraft.current
    const snapshot = latestEditor.current
    const currentTitle = leaveSnapshot.current.title
    if (!saved && !snapshot.text.trim()) return Promise.resolve(!currentTitle.trim())
    if (saved && sameWriting(snapshot, saved) && currentTitle.trim() === saved.title) return Promise.resolve(true)
    if (saved && !currentTitle.trim()) return Promise.resolve(false)
    const body = {text: snapshot.text, rich_text: snapshot.rich_text}
    const firstLine = snapshot.text.trim().split('\n').map(line => line.trim()).find(Boolean) ?? ''
    const request = saved
      ? mutation(`/writing/${saved.draft_id}`, {...body, title: currentTitle.trim(), expected_version: saved.version}, operation, 'PUT')
      : mutation('/writing', {...body, title: currentTitle.trim() || Array.from(firstLine).slice(0, 60).join('') || copy('Untitled draft', '未命名文稿')}, operation)
    const tracked = request.finally(() => {if (pendingSave.current === tracked) pendingSave.current = null})
    pendingSave.current = tracked
    return tracked
  }

  function save() {
    canvas.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus({preventScroll:true})
    void persistEditor('save')
  }
  const autosave = () => persistEditor('autosave')
  autosaveLatest.current = autosave

  // Drafts save themselves: no dialog, no save button press.
  useEffect(() => {
    if ((!draft && !editor.text.trim()) || !dirty || conflict || mutating || composing || loading || saveFailed || w.busy || w.uncertain || !mounted.current) return
    if (autosaveTimer.current) window.clearTimeout(autosaveTimer.current)
    autosaveTimer.current = window.setTimeout(() => { void autosave() }, 1100)
    return () => {
      if (autosaveTimer.current) window.clearTimeout(autosaveTimer.current)
    }
  }, [editor, title, dirty, conflict, mutating, composing, loading, draft, saveFailed, w.busy, w.uncertain])

  async function propose() {
    if (draft) await mutation(`/writing/${draft.draft_id}/proposals`, {expected_version: draft.version}, 'propose')
  }

  async function decide(decision: 'accept' | 'reject') {
    if (!draft?.proposal) return
    await mutation(`/writing/${draft.draft_id}/proposals/${draft.proposal.proposal_id}/decision`,
      {expected_version: draft.version, decision}, decision)
  }

  async function loadVersion(version: number) {
    if (!draft) return
    const request = ++historyGeneration.current
    const current = () => mounted.current && request === historyGeneration.current
    setHistoryVersion(version)
    setHistory(null)
    setHistoryError('')
    try {
      const result = await api(`/writing/${draft.draft_id}/versions/${version}`, responses.WritingRevisionSchema)
      if (current()) setHistory(result)
    } catch (error) {
      if (current()) setHistoryError((error as Error).message)
    }
  }

  async function exportSaved(format: WritingFormat | 'print') {
    if (!draft || !exportVersion) return
    const request = generation.current
    setExporting(true)
    setExportError('')
    try {
      if (format === 'print') {
        const version = await api(`/writing/${draft.draft_id}/versions/${exportVersion}`, responses.WritingRevisionSchema)
        if (mounted.current && request === generation.current) await printWriting(draft.title, exportVersion, version)
      } else await downloadWriting(draft.draft_id, exportVersion, format)
    } catch (error) {
      if (mounted.current && request === generation.current) setExportError((error as Error).message)
    } finally {
      if (mounted.current) setExporting(false)
    }
  }

  async function storeExport() {
    if (!draft || !exportVersion) return
    const id = draft.draft_id
    const version = exportVersion
    const format = libraryFormat
    const options = json({action_id: crypto.randomUUID(), version, format})
    setExportError('')
    await w.execute(async () => {
      await api(`/writing/${id}/library`, responses.LibraryFileSchema, options)
      if (mounted.current) setNotice({key: "v{0} 的 {1} 已存入文档库。", values: [version, format.toUpperCase()]})
    })
  }

  function editPrompt() {
    if (focusMode) onFocusModeChange(false)
    if (toolsPanel.current) toolsPanel.current.open = true
    setMode('Prompt')
    requestAnimationFrame(() => document.getElementById('writing-mode-Prompt')?.focus())
  }

  const labels = {
    Prompt: copy('Prompt', '写作要求'), Outline: copy('Outline', '提纲'),
    Review: copy('Review', '反馈'), Ask: copy('Ask', '提问'),
  }
  const proposal = draft?.proposal
  const needsBody = !editor.text.trim() && !draft?.brief
  const needsTitle = Boolean(draft && !title.trim())
  const saveDisabled = blocked || !dirty || needsBody || characters > 20000 || needsTitle || Boolean(conflict)
  const status = loading ? t("正在读取文稿…") : mutating ? t("正在自动保存…")
    : saveFailed && w.busy ? copy('Checking save…', '正在核对保存结果…')
    : saveFailed && w.uncertain ? copy('Save unconfirmed', '保存结果待确认')
    : saveFailed ? copy('Not saved', '未保存')
    : !draft && !editor.text.trim() ? t("尚未保存") : dirty ? t("编辑将自动保存")
    : draft ? (savedAt ? t("已自动保存 {0}", savedAt) : t("已保存在本地")) : t("尚未保存")
  const saveHint = loading ? t("文稿读取完成后可继续编辑。")
    : mutating ? t("正在保存当前版本，请稍候。")
    : composing ? t("完成当前文字输入后即可保存。")
    : w.uncertain ? t("请先在页面上方检查记录并处理待确认的请求。")
    : w.busy ? t("当前请求处理完成后即可保存。")
    : conflict ? t("请先对照并处理下方保存冲突。")
    : characters > 20000 ? t("正文超出 20000 字符，请至少减少 {0} 个字符。", characters - 20000)
    : needsTitle ? t("请填写文稿标题后保存。")
    : needsBody ? copy('Add body text before saving.', '请先输入正文再保存。')
    : !dirty ? t("当前版本已保存；修改正文后可保存新修订。")
    : !draft && !title.trim() ? copy('The first line will become your title when you save.', '保存时会用首行文字作为标题。')
    : saveFailed ? copy('Choose Save to retry.', '点击保存以重试。')
    : draft ? t("保存后会新增一个修订版本，保留先前版本。") : t("可以保存原稿，随后继续修订或导出。")

  const emptyLibrary = !listLoading && !listError && listing.total_count === 0
  const showLibraryTools = listing.total_count > 0
  const counts = proposal?.feedback.counts
  const {words} = writingCounts(editor.text, currentLanguage())
  const paragraphs = editor.rich_text.blocks.filter(block =>
    block.type==='paragraph' && block.runs.some(run=>run.text.trim())
  ).length
  const wordLimit=draft?.brief?.word_limit
  const limitUnit = draft?.brief?.limit_unit
  const limitCount = limitUnit === 'characters' ? characters : words
  const excess = wordLimit != null && limitUnit ? limitCount - wordLimit : 0
  const overLimit = excess > 0
  const excessUnit = limitUnit === 'characters' ? (excess === 1 ? 'character' : 'characters') : (excess === 1 ? 'word' : 'words')
  const lowerText=editor.text.toLowerCase()
  const phrases=['passionate about','ever-evolving','since i was a child','dream of','make a difference','unique perspective']
    .filter(phrase=>lowerText.includes(phrase))
  const showChecks = words > 0 || paragraphs > 0 || wordLimit != null
  const addPrompt = copy('Add a prompt', '添加写作要求')
  const newDraftButton = <button type="button" className="primary-button" disabled={blocked} onClick={async()=>{
    if(!await canSwitch())return
    if (moreMenu.current) moreMenu.current.open = false
    focusNewTitle.current = true
    fresh()
  }}><Plus size={16} aria-hidden="true" />{t("新文稿")}</button>

  return <div className={`page-content ${styles.workspace}`} data-view={draft?'editor':library&&!dirty?'library':'new'}>
    <StudioHeading
      title={copy('Statements', '申请文稿')}
      metric={null}
      detail={null}
    />
    {listError && <div className={styles.libraryError} role="alert">
      <p>{t("暂时无法读取我的文稿。当前编辑内容已保留，请检查本地服务后重试。")}</p>
      <button type="button" className="outline-button" disabled={listLoading} onClick={() => void loadList()}>{t("重新读取我的文稿")}</button>
    </div>}
    {readError && <p className="connection-notice" role="alert">{readError}</p>}
    {saveFailed && !w.busy && <p className="connection-notice" role="alert">{w.uncertain
      ? copy('Your save was not confirmed. Your edits are still here. Check the pending request before retrying.',
        '未确认保存成功。已保留编辑内容，请先核对待确认的请求。')
      : copy('This change was not saved. Your edits are still here.', '本次修改未保存，已保留编辑内容。')}</p>}
    {notice && <p className={styles.notice} role="status">{notice}</p>}
    <div className={styles.writingBody} data-focus={focusMode}>
    {!emptyLibrary && (library || initialDraftRail.current) && <section className={styles.library} aria-label={copy("Drafts", "文稿")}>
      <nav className={styles.libraryHeading} aria-label={copy('Writing sections', '写作栏目')}><button disabled={blocked} onClick={async()=>{if(await canSwitch()){fresh();setLibrary(true)}}}>{copy("Drafts", "文稿")}</button></nav>
      {showLibraryTools&&<label className={styles.librarySearch}><Search size={13} aria-hidden="true"/><span className={styles.titleLabel}>{copy("Search drafts", "搜索文稿")}</span><input data-paper-field type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder={copy("Search drafts", "搜索文稿")}/></label>}
      <div className={styles.libraryList} aria-label={copy('Draft library', '文稿库')}>
        {listLoading&&<p role="status">{copy("Loading your drafts…", "正在读取文稿…")}</p>}
        {!listLoading&&listing.entries.length>0&&!listing.entries.some(item=>item.title.toLowerCase().includes(search.toLowerCase()))&&<p>{copy("No matching drafts on this page.", "本页没有匹配的文稿。")}</p>}
        {listing.entries.filter(item=>item.title.toLowerCase().includes(search.toLowerCase())).map(item=><button className={styles.libraryRow} key={item.draft_id} disabled={blocked} aria-current={draft?.draft_id===item.draft_id?'true':undefined} onClick={async()=>{if(draft?.draft_id!==item.draft_id && await canSwitch())void open(item.draft_id)}} aria-label={`${copy('Open draft', '打开文稿')}: ${item.title}`}><h2>{item.title}</h2><span className={styles.draftMeta}>{copy('Version', '版本')} {item.version}</span></button>)}
        {(offset>0||listing.next_offset!==null)&&<div className={styles.actions}><button className="outline-button" disabled={!offset||listLoading} onClick={()=>setOffset(Math.max(0,offset-pageSize))}>{t('上一页')}</button><button className="outline-button" disabled={listing.next_offset===null||listLoading} onClick={()=>listing.next_offset !== null && setOffset(listing.next_offset)}>{t('下一页')}</button></div>}
      </div>
      {newDraftButton}
      <p className={styles.libraryNote}>{copy('Drafts autosave locally. Save prompt edits separately.', '文稿自动保存在本地。写作要求需单独保存。')}</p>
    </section>}
    <section className={styles.document} data-new={!draft} aria-label={t("文稿编辑")} aria-busy={loading || mutating}>
      {exportError && <p className="connection-notice" role="alert">{exportError}</p>}
      {conflict && draft && <div className={styles.conflict}>
        <p>{t("保存稿发生冲突，编辑文字已保留。")}</p>
        {conflict === 'stale' ? <button type="button" className="outline-button" disabled={blocked} onClick={() => void open(draft.draft_id, true)}>{t("读取最新保存稿，保留编辑文字")}</button> : <>
          <details><summary>{t("当前已读取的保存稿 · v")}{draft.version}</summary><WritingPreview saved={draft} /></details>
          <div className={styles.actions}>
            <button type="button" className="outline-button" disabled={blocked} onClick={() => {resetEditor(draft); setTitle(draft.title); setConflict(null)}}>{t("使用已读取的保存稿")}</button>
            <button type="button" className="outline-button" disabled={blocked} onClick={() => setConflict(null)}>{t("已对照，继续编辑我的文字")}</button>
          </div>
        </>}
      </div>}
      <div className={styles.editorLayout}>
        <div className={styles.canvas} ref={canvas}>
      <div className={styles.documentHeader}>
        <div className={styles.documentIdentity}>
          <p className={styles.state} role="status">{briefEdit ? copy('Unsaved prompt changes','写作要求未保存') : status}
            {draft && !briefEdit && !dirty && !saveFailed && <span className="sr-only">{copy(` · Version ${draft.version}`, ` · 版本 ${draft.version}`)}</span>}
          </p>
        </div>
        <div className={styles.actions}>
          <details className={styles.exports} ref={exportMenu} onKeyDown={event => {
            if (event.key !== 'Escape' || !event.currentTarget.open) return
            event.stopPropagation()
            event.currentTarget.open = false
            event.currentTarget.querySelector('summary')?.focus()
          }}>
            <summary className="outline-button" aria-disabled={!draft} onClick={event => {if (!draft) event.preventDefault()}}><Download size={16} aria-hidden="true" />{t("导出")}<ChevronDown size={15} aria-hidden="true" /></summary>
            {draft && <div className={styles.exportMenu}>
              <label className={styles.field}>{t("导出保存版本")}<select value={exportVersion} disabled={exporting} onChange={event => setExportVersion(Number(event.target.value))}>
                {draft.versions.map(item => <option key={item.version} value={item.version}>v{item.version} · {versionName(item.kind)}</option>)}
              </select></label>
              {dirty && <p role="status">{copy('Unsaved edits are excluded.', '导出文件不包含未保存的修改。')}</p>}
              <div className={styles.exportOptions}>
                <button type="button" disabled={exporting} onClick={() => void exportSaved('docx')}>{t("下载 DOCX")}</button>
                <button type="button" disabled={exporting} onClick={() => void exportSaved('pdf')}>{t("下载 PDF")}</button>
                <button type="button" disabled={exporting} onClick={() => void exportSaved('print')}>{t("打印 / 另存为 PDF")}</button>
                <button type="button" disabled={exporting} onClick={() => void exportSaved('txt')}>{t("下载 TXT")}</button>
              </div>
              <div className={styles.libraryExport}>
                <label className={styles.field}>{t("存入格式")}<select value={libraryFormat} onChange={event => setLibraryFormat(event.target.value as 'docx' | 'pdf')}>
                  <option value="docx">DOCX</option><option value="pdf">PDF</option>
                </select></label>
                <button className="outline-button" type="button" disabled={blocked || exporting} onClick={() => void storeExport()}>{t("存入文档库")}</button>
              </div>
            </div>}
          </details>
          <button type="button" className={styles.textButton} aria-pressed={focusMode} onClick={() => onFocusModeChange(!focusMode)}>
            {focusMode ? copy('Show tools','显示工具') : copy('Focus mode','专注写作')}
          </button>
          <button type="button" className={styles.textButton} onClick={onAsk}>{copy('Ask Wren about writing', '向小渡咨询写作')}</button>
        </div>
      </div>

          <div className={styles.newFields}>
            <label className={styles.field}><span className={styles.titleLabel}>{t("文稿标题")}</span><input data-paper-field ref={titleField} value={title} maxLength={120} disabled={titleLocked} onCompositionStart={()=>setComposing(true)} onCompositionEnd={()=>setComposing(false)} onChange={event=>setTitle(event.target.value)} placeholder={copy('Untitled statement','未命名文稿')}/></label>
            <p className={styles.draftMeta}>{draft && <span data-testid="writing-draft-meta">{copy('Version', '版本')} {draft.version}</span>}</p>
            {pendingPrompt ? <p className={styles.promptNote}>{copy('Retry the pending prompt before editing.', '请先重试保存写作要求，再编辑正文。')}</p>
              : draft?.brief?.prompt ? <details className={styles.promptNote}>
                <summary>{labels.Prompt}<ChevronDown size={14} aria-hidden="true"/></summary>
                <blockquote>{draft.brief.prompt}</blockquote>
                {draft.brief.word_limit!==null&&<p>{copy('Limit', '字数上限')}: {draft.brief.word_limit} · {limitUnit === 'characters' ? copy('characters including spaces', '字符（含空格）') : limitUnit === 'words' ? copy('words', '词') : copy('counting unit unconfirmed', '计量单位待确认')}</p>}
              </details> : <div className={styles.promptNote}>
                <button className={styles.startPrompt} disabled={blocked || Boolean(conflict)} onClick={async () => {
                  if (!draft && !editor.text.trim()) {setPromptTitle(title); setDrawer('prompt'); return}
                  if (dirty && !await persistEditor('save')) return
                  editPrompt()
                }}><Plus size={15} aria-hidden="true"/>{addPrompt}</button>
              </div>}

          </div>
          <WritingEditor key={editorSeed.key} initial={editorSeed.content} readOnly={editorLocked} onChange={editorChanged} onComposingChange={setComposing} />
          <div className={styles.documentFooter}>
            <span><b>{words}</b> {copy(words === 1 ? 'estimated word' : 'estimated words', '词（估算）')} · {characters} {copy(characters === 1 ? 'character' : 'characters', '字符')}</span>
            {wordLimit && limitUnit && <span className={styles.wordMeter} aria-hidden="true"><i style={{width:`${Math.min(100,limitCount/wordLimit*100)}%`}}/></span>}
            <span className={styles.footerSpacer}/>
            <button type="button" className={styles.textButton} title={saveHint} aria-describedby="writing-save-hint" disabled={saveDisabled} onClick={save}><Check size={11} aria-hidden="true"/>{draft?t('保存新修订'):t('保存原稿')}</button>
            <details className={styles.moreActions} ref={moreMenu} onKeyDown={event => {
              if (event.key !== 'Escape' || !event.currentTarget.open) return
              event.stopPropagation()
              event.currentTarget.open = false
              event.currentTarget.querySelector('summary')?.focus()
            }}><summary>{copy('More', '更多')}</summary><div>
              {newDraftButton}
              <span className={characters>20000?styles.limitExceeded:undefined}>{characters} {t('/ 20000 字符')}</span>
              <button type="button" className={styles.textButton} disabled={loading || pendingPrompt} onClick={()=>{if(moreMenu.current)moreMenu.current.open=false;setDrawer('drafts')}}>{copy('My drafts','我的文稿')}</button>
              <button type="button" className={styles.textButton} disabled={blocked || !dirty || Boolean(conflict)} onClick={()=>{if(moreMenu.current)moreMenu.current.open=false;if(draft){resetEditor(draft);setTitle(draft.title)}else fresh()}}>{t('放弃未保存编辑')}</button>
              <button type="button" className={styles.textButton} disabled={!draft} onClick={()=>{if(moreMenu.current)moreMenu.current.open=false;setDrawer('history')}}><History size={12} aria-hidden="true"/>{t('历史版本')}</button>
            </div></details>
            <p id="writing-save-hint" className={styles.titleLabel} role="status">{saveHint}</p>
          </div>
        </div>
        <section className={styles.margin} aria-label={copy('Checks and versions', '检查与版本')}>
          {showChecks && <section className={styles.railCard}><div className={styles.railHeading}><h2>{copy('Local checks', '本地检查')}</h2></div>
            {wordLimit != null && <div className={styles.check} data-state={overLimit?"warn":"empty"}><span className={styles.checkMark}>{overLimit?'!':'–'}</span><div>
              <small className={overLimit?styles.limitExceeded:undefined}>{!editor.text.trim() ? copy('Write a first paragraph to check the limit.', '写下第一段后即可检查字数。') :
                !limitUnit ? copy('Counting unit unconfirmed. Check the official rule.', '计量单位待确认，请核实官方规则。') :
                overLimit ? copy(`${excess} ${excessUnit} over the limit`, `超出上限 ${excess} ${limitUnit === 'characters' ? '字符' : '词（估算）'}`) :
                copy('Within the estimated limit.', '按估算未超出上限。')}</small></div></div>}
            {paragraphs > 0 && <div className={styles.check} data-state="ok"><span className={styles.checkMark}>✓</span><div><b>{paragraphs} {copy(paragraphs===1?'paragraph':'paragraphs', '段落')}</b></div></div>}
            {words>0&&<div className={styles.check} data-state={phrases.length?"warn":"ok"}>
              <span className={styles.checkMark}>{phrases.length?'!':'✓'}</span>
              <div><b>{phrases.length?copy('Phrases to revisit','可再斟酌的表达'):copy('No stock phrases found','未发现常见套话')}</b>
                <small>{phrases.length?phrases.join(' · '):copy('Limited English list','仅检查少量英文表达')}</small>
              </div>
            </div>}
            {words>0&&<p className={styles.railNote}>{copy('Check the count in the application portal.', '请在申请系统中核对字数。')}</p>}
          </section>}
          {draft && draft.versions.length > 0 && <section className={styles.railCard}><div className={styles.railHeading}><h2>{copy('Versions', '版本')}</h2><span>{draft.versions.length}</span></div>
            {draft.versions.map(version=><button key={version.version} data-current={version.version===draft.version||undefined} className={styles.versionRow} onClick={()=>{setDrawer('history');void loadVersion(version.version)}}><span>v{version.version}</span><div><b>{versionName(version.kind)}</b>{version.version===draft.version&&<small>{copy('Current', '当前版本')}</small>}</div></button>)}
            <p className={styles.railNote}>{copy('Exports include only the saved version you choose.', '仅导出选中的已保存版本。')}</p>
          </section>}
          <details className={styles.tools} ref={toolsPanel} open={Boolean(draft)}><summary>{copy('Prompt & feedback', '写作要求与反馈')}</summary>
          {!draft?<div className={styles.newSupport}>
            <p>{copy('Save a draft and prompt to request an outline or feedback.', '保存文稿和写作要求后，即可请求提纲或反馈。')}</p>
            <p>{copy('You preview and approve the exact text before AI review.', 'AI 审阅前，请先预览并授权分享具体内容。')}</p>
            <button className="outline-button" onClick={onAsk}>{t('问{0}',t(ASSISTANT_NAME))}</button>
          </div>:<>
            <div className={styles.modes} role="tablist" aria-label={copy('Writing tools', '写作工具')}>{(['Prompt','Outline','Review','Ask'] as const).map((value,index)=><button key={value} id={`writing-mode-${value}`} role="tab" aria-selected={mode===value} aria-controls="writing-tools-panel" tabIndex={mode===value?0:-1} onClick={()=>setMode(value)} onKeyDown={event=>{
              const values=['Prompt','Outline','Review','Ask'] as const
              const next=event.key==='Home'?0:event.key==='End'?3:event.key==='ArrowRight'?(index+1)%4:event.key==='ArrowLeft'?(index+3)%4:-1
              if(next<0)return
              event.preventDefault();setMode(values[next]);event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus()
            }}>{labels[value]}</button>)}</div>
            <section id="writing-tools-panel" role="tabpanel" aria-labelledby={`writing-mode-${mode}`}>
              {mode !== 'Prompt' && <div className={styles.toolHeading}><h2>{mode==='Review'?copy('Reviewer','写作反馈'):labels[mode]}</h2></div>}
              {briefEdit && <p className={styles.briefNotice} role="status">
                {copy('Your prompt edits are unsaved. Save or discard them before requesting feedback.', '写作要求尚未保存。请保存或放弃修改后再请求反馈。')}
                {mode !== 'Prompt' && <button type="button" className={styles.textButton} onClick={() => {
                  setMode('Prompt')
                  document.getElementById('writing-mode-Prompt')?.focus()
                }}>{copy('Return to prompt','返回写作要求')}</button>}
              </p>}
              {mode==='Prompt'&&<WritingBriefEditor edit={briefEdit} onEdit={setBriefEdit} key={`${draft.draft_id}:${draft.brief_version ?? 0}`} brief={draft.brief ?? null} version={draft.brief_version ?? 0} disabled={blocked || dirty || Boolean(conflict)}
                onSave={brief => mutation(`/writing/${draft.draft_id}/brief`, {expected_brief_version: draft.brief_version ?? 0, brief}, 'brief', 'PUT')}/>}
              {(mode==='Outline'||mode==='Review')&&<p className={styles.muted}>{copy('Preview the text before you approve sharing it with AI.', '授权 AI 使用文稿前，请先预览将分享的内容。')}</p>}
              {mode==='Outline'&&<AssessmentPanel key={`outline:${draft.draft_id}`} kind="writing_outline" draftId={draft.draft_id} draftVersion={draft.version} briefVersion={draft.brief_version ?? 0} disabled={blocked || dirty || Boolean(conflict) || Boolean(briefEdit) || !draft.brief?.prompt.trim()}/>}
              {mode==='Ask'&&<div className={styles.toolBody}><h3>{copy('Discuss your draft with Wren','与小渡讨论文稿')}</h3><p>{copy('Your draft stays private until you choose what to share. Open the conversation and paste the passage you want to discuss.', '文稿不会自动分享。打开对话后，请自行粘贴想讨论的段落。')}</p><button className="outline-button" onClick={onAsk}>{t('问{0}',t(ASSISTANT_NAME))}</button></div>}
              {mode==='Review'&&<div className={styles.toolBody}>
                <AssessmentPanel key={`review:${draft.draft_id}`} kind="writing_review" draftId={draft.draft_id} draftVersion={draft.version} briefVersion={draft.brief_version ?? 0} disabled={blocked || dirty || Boolean(conflict) || Boolean(briefEdit) || !draft.brief?.prompt.trim()}/>
                <h3>{copy('Local structure and formatting','本地结构和格式检查')}</h3>
                <button type="button" className="outline-button" disabled={blocked || dirty || Boolean(conflict)} onClick={() => void propose()}>{t("获取本地结构反馈与格式建议")}</button>
                {!proposal&&!dirty&&<p className={styles.muted}>{t("检查段落结构、字数和可清理的空白。")}</p>}
                {dirty&&<p className={styles.muted}>{t("先保存当前编辑，再获取这个版本的反馈。")}</p>}
                {conflict&&<p className={styles.muted}>{t("先回到文稿处理保存冲突。")}</p>}
                <p className={styles.localLimit}>{copy('This separate local check does not share text with an AI provider.', '本地检查不会向 AI 服务提供方发送任何文字。')}</p>
                {proposal&&<section className={styles.review} aria-label={t("本地反馈与建议预览")}>
                  <h3>{t("基于 v")}{proposal.base_version} {t("的检查")}</h3>
                  {counts && <div className={styles.counts}>
                    <span><strong>{counts.paragraphs}</strong> {copy(counts.paragraphs === 1 ? 'paragraph' : 'paragraphs', '段落')}</span>
                    <span><strong>{counts.english_words}</strong> {copy(counts.english_words === 1 ? 'English word (approx.)' : 'English words (approx.)', '英文词（近似）')}</span>
                    <span><strong>{counts.han_characters}</strong> {copy(counts.han_characters === 1 ? 'Chinese character' : 'Chinese characters', '汉字')}</span>
                  </div>}
                  {proposal.feedback.checks.length>0&&<ul>{proposal.feedback.checks.map(item=><li key={item}>{t(item)}</li>)}</ul>}
                  <h3>{t("结构自查问题")}</h3><ul>{proposal.feedback.review_prompts.map(item=><li key={item}>{t(item)}</li>)}</ul><p className={styles.muted}>{t(proposal.feedback.limitations)}</p>
                  <h3>{t("格式整理预览")}</h3><p>{t("整理行尾空格、首尾空白和多余空行，保留正文与样式。")}</p>
                  <div className={styles.comparison} data-testid="writing-comparison"><div><h4>{t("整理前")}</h4><pre>{proposal.before}</pre></div><div><h4>{t("建议版本")}</h4><pre>{proposal.text}</pre></div></div>
                  {proposal.status==='proposed'?<>
                    {proposal.stale?<p>{t("文稿已更新。请为最新保存版本重新获取反馈。")}</p>:!proposal.changed&&<p>{t("没有可自动整理的格式变化。可依据自查问题手动修订。")}</p>}
                    <div className={styles.actions}><button type="button" className="outline-button" disabled={blocked||dirty||Boolean(conflict)||proposal.stale||!proposal.changed} onClick={()=>void decide('accept')}>{t("接受格式建议并保存新版本")}</button><button type="button" className="outline-button" disabled={blocked||dirty||Boolean(conflict)} onClick={()=>void decide('reject')}>{t("拒绝这份建议")}</button></div>
                  </>:<p>{proposal.status==='accepted'?t("这份格式建议已接受，版本记录已保留。"):t("这份建议已拒绝，文稿保持原样。")}</p>}
                </section>}
              </div>}
            </section>
          </>}
        </details></section>
      </div>
    </section>
    </div>
    <p className={styles.footNote}>{copy("Nothing is submitted or shared automatically. AI feedback requires your consent.", "不会自动提交或分享文稿。请求 AI 反馈前，请先查看并确认授权。")}</p>

    <dialog ref={dialog} className={styles.drawer} aria-labelledby="writing-drawer-title"
      onCancel={event => {event.preventDefault(); closeDrawer()}}>
      {drawer && <>
        <header className={styles.drawerHeader}><h2 id="writing-drawer-title">{drawer === 'prompt' ? addPrompt : drawerTitles[drawer]}</h2>
          <button className={styles.close} type="button" aria-label={t("关闭写作面板")} disabled={drawer === 'prompt' && mutating} onClick={closeDrawer} autoFocus><X size={22} aria-hidden="true" /></button>
        </header>
        {drawer === 'prompt' && !draft && <div onChange={() => setPromptEdited(true)}>
          <WritingBriefEditor disabled={blocked}
            newDraft={{title:promptTitle, setTitle:setPromptTitle}}
            onSave={brief => mutation('/writing', {title:promptTitle.trim(), text:editor.text, brief}, 'save')}/>
          {promptError && <p className="connection-notice" role="alert" tabIndex={-1} ref={promptAlert}>{promptError}</p>}
          {pendingPrompt && <button type="button" disabled={w.busy} className="outline-button"
            onClick={() => void w.retry()}>{t('重试同一请求')}</button>}
        </div>}
        {drawer === 'drafts' && <section aria-label={t("本地文稿")} aria-busy={listLoading || loading}>
          {listError && <p role="alert">{t("暂时无法读取我的文稿。当前编辑内容已保留。")} <button type="button" className={styles.textButton} onClick={() => void loadList()}>{t("重新读取")}</button></p>}
          {listLoading && <p role="status">{t("正在读取文稿…")}</p>}
          {!listLoading && !listError && !listing.total_count && <p>{t("保存文稿后，可以在这里继续写作。")}</p>}
          <ul className={styles.draftList}>{listing.entries.map(item => <li key={item.draft_id}><button type="button"
            className="outline-button" aria-current={draft?.draft_id === item.draft_id ? 'true' : undefined} disabled={blocked}
            onClick={async() => {if (draft?.draft_id === item.draft_id) setDrawer(null); else if (await canSwitch()) void open(item.draft_id)}}>{item.title} · v{item.version}</button></li>)}</ul>
          {(offset > 0 || listing.next_offset !== null) && <div className={styles.actions}>
            <button className="outline-button" type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - pageSize))}>{t("上一页")}</button>
            <button className="outline-button" type="button" disabled={listLoading || listing.next_offset === null} onClick={() => {if (listing.next_offset !== null) setOffset(listing.next_offset)}}>{t("下一页")}</button>
          </div>}
          {readError && <p role="alert">{readError}</p>}
        </section>}
        {drawer === 'history' && draft && <section aria-label={t("历史版本")}>
          <label className={styles.field}>{t("查看历史版本")}<select value={historyVersion || ''} onChange={event => void loadVersion(Number(event.target.value))}>
            <option value="" disabled>{t("选择一个已保存版本")}</option>
            {draft.versions.map(item => <option key={item.version} value={item.version}>v{item.version} · {versionName(item.kind)}</option>)}
          </select></label>
          {historyError && <p role="alert">{historyError}</p>}
          {historyVersion > 0 && !history && !historyError && <p role="status">{t("正在读取 v")}{historyVersion}…</p>}
          {history && <div className={styles.history} data-testid="writing-history">
            <h3>{t("历史版本 v")}{history.version} {t("· 只读")}</h3><WritingPreview saved={history} />
          </div>}
        </section>}
      </>}
    </dialog>
  </div>
}
