'use client'

import {useNotice} from "../lib/use-notice"
import {localizedLabels, t} from '../lib/language'
import {useEffect, useRef, useState} from 'react'
import {ChevronDown, Download, FileText, History, Plus, X} from 'lucide-react'
import {api, ApiError, json} from '@/lib/workspace-api'
import type {Workspace} from '@/lib/use-workspace'
import {sameWriting, writingContent, type SavedWritingContent, type WritingSnapshot} from '@/lib/writing-content'
import {downloadWriting, printWriting, type WritingFormat} from '@/lib/writing-export'
import {WritingEditor, WritingPreview} from './writing-editor'
import {WritingBriefEditor} from './writing-brief-editor'
import {briefForm, briefError, sameBrief, savedBrief, englishWordCount, type WritingBrief} from '@/lib/writing-brief'
import styles from './writing-workspace.module.css'
import {ASSISTANT_NAME} from '@/lib/branding'
import {AssessmentPanel} from './assessment-panel'
import {applyAssessmentRevision, type AssessmentRecord} from '@/lib/assessments'

type Revision = SavedWritingContent & {version: number; kind: string; created_at: string; proposal_id: string | null}
type Proposal = {
  proposal_id: string; base_version: number; before: string; text: string; status: string; changed: boolean; stale: boolean
  feedback: {counts: {paragraphs: number; english_words: number; han_characters: number}; checks: string[]; review_prompts: string[]; limitations: string}
}
type Draft = SavedWritingContent & {brief?: WritingBrief | null; brief_version?: number; draft_id: string; title: string; version: number; versions: Omit<Revision, keyof SavedWritingContent>[]; proposal: Proposal | null}
type Listing = {entries: {draft_id: string; title: string; version: number; brief?: WritingBrief | null; updated_at?: string}[]; total_count: number; next_offset: number | null}
type Drawer = 'drafts' | 'history'
const pageSize = 20
const empty: WritingSnapshot = {text: '', rich_text: writingContent({text: ''})}
const drawerTitles: Record<Drawer, string> = localizedLabels({drafts: '本地文稿', history: '历史版本'})
const versionName = (kind: string) => kind === 'original' ? t("原稿") : kind === 'accepted' ? t("接受的格式建议") : t("手动修订")

export default function WritingWorkspace({workspace: w, onDirtyChange, draftId, onDraftChange, onAsk}: {
  workspace: Workspace; onDirtyChange?: (dirty: boolean) => void; draftId?: string | null; onDraftChange?: (id: string | null, replace?: boolean) => void; onAsk: () => void
}) {
  const [listing, setListing] = useState<Listing>({entries: [], total_count: 0, next_offset: null})
  const [offset, setOffset] = useState(0)
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useNotice()
  const [draft, setDraft] = useState<Draft | null>(null)
  const [title, setTitle] = useState('')
  const [brief, setBrief] = useState(() => briefForm())
  const [briefEditing, setBriefEditing] = useState(false)
  const latestBrief = useRef(brief)
  latestBrief.current = brief
  const [editorSeed, setEditorSeed] = useState({key: 0, content: empty.rich_text})
  const [editor, setEditor] = useState<WritingSnapshot>(empty)
  const latestEditor = useRef(editor)
  const [composing, setComposing] = useState(false)
  const [history, setHistory] = useState<Revision | null>(null)
  const [historyVersion, setHistoryVersion] = useState(0)
  const [historyError, setHistoryError] = useNotice()
  const [drawer, setDrawer] = useState<Drawer | null>(null)
  const [library,setLibrary]=useState(!draftId)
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
  const [recoveringMutation, setRecoveringMutation] = useState(false)
  const generation = useRef(0)
  const historyGeneration = useRef(0)
  const listingGeneration = useRef(0)
  const listingPage = useRef(offset)
  listingPage.current = offset
  const mounted = useRef(true)
  const editorLocked = loading || mutating
  const titleLocked = editorLocked || (recoveringMutation && w.uncertain)
  const blocked = w.busy || w.uncertain || editorLocked || composing
  const textDirty = draft ? !sameWriting(editor, draft) : Boolean(editor.text || title)
  const briefDirty = !sameBrief(brief, draft?.brief)
  const dirty = composing || textDirty || briefDirty
  const promptError = briefError(brief)
  const words = englishWordCount(editor.text)
  const wordLimit = draft?.brief?.word_limit ?? (!promptError ? savedBrief(brief).word_limit : null)
  const characters = [...editor.text].length
  const dirtyCallback = useRef(onDirtyChange)
  dirtyCallback.current = onDirtyChange
  useEffect(() => {dirtyCallback.current?.(dirty)}, [dirty])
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
      const result = await api<Listing>(`/writing?limit=${pageSize}&offset=${page}`)
      if (current()) setListing(result)
    } catch (error) {
      if (current()) setListError((error as Error).message)
    } finally {
      if (current()) setListLoading(false)
    }
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      generation.current++
      listingGeneration.current++
      historyGeneration.current++
    }
  }, [])
  useEffect(() => {void loadList(offset)}, [offset])
  useEffect(() => {if (draftId) void open(draftId)}, [draftId])
  useEffect(() => {
    const panel = dialog.current
    if (!panel) return
    if (drawer && !panel.open) panel.showModal()
    if (!drawer && panel.open) panel.close()
  }, [drawer])
  useEffect(() => {
    function outsideExportMenu(event: PointerEvent) {
      const menu = exportMenu.current
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false
    }
    document.addEventListener('pointerdown', outsideExportMenu)
    return () => document.removeEventListener('pointerdown', outsideExportMenu)
  }, [])

  function clearHistory() {
    historyGeneration.current++
    setHistory(null)
    setHistoryVersion(0)
    setHistoryError('')
  }

  async function open(id: string, keepEditor = false) {
    const request = ++generation.current
    setLoading(true)
    setReadError('')
    setExportError('')
    setNotice('')
    try {
      const result = await api<Draft>(`/writing/${id}`)
      if (!mounted.current || request !== generation.current) return
      setLibrary(false)
      setDraft(result)
      onDraftChange?.(result.draft_id)
      setTitle(result.title)
      setExportVersion(result.version)
      clearHistory()
      setConflict(keepEditor ? 'reviewed' : null)
      if (!keepEditor) {
        setBrief(briefForm(result.brief))
        setBriefEditing(false)
        resetEditor(result)
        setDrawer(null)
      }
    } catch (error) {
      if (mounted.current && request === generation.current) setReadError((error as Error).message)
    } finally {
      if (mounted.current && request === generation.current) setLoading(false)
    }
  }

  function canSwitch() {
    return !dirty || window.confirm(t("这份文稿有未保存的编辑。放弃本次编辑并切换文稿？"))
  }

  function fresh() {
    setLoading(false)
    setLibrary(false)
    generation.current++
    setDraft(null)
    onDraftChange?.(null)
    setTitle('')
    setBrief(briefForm())
    setBriefEditing(false)
    setMode('Prompt')
    resetEditor(empty)
    clearHistory()
    setExportVersion(0)
    setConflict(null)
    setNotice('')
    setReadError('')
    setExportError('')
    setDrawer(null)
  }

  async function mutation(path: string, body: object, operation: 'save' | 'brief' | 'propose' | 'accept' | 'reject', method = 'POST') {
    const request = ++generation.current
    const options = json({action_id: crypto.randomUUID(), ...body}, method)
    const before = latestEditor.current
    const current = () => mounted.current && request === generation.current
    return w.execute(async () => {
      if (current()) {setMutating(true); setReadError(''); setNotice('')}
      try {
        const result = await api<Draft>(path, options)
        if (!current()) return
        setRecoveringMutation(false)
        // Text and prompt have independent versions. Adopt an untouched channel;
        // retain local edits behind comparison when another tab changed its baseline.
        let crossChannelConflict = false
        if (draft && operation !== 'save' && operation !== 'accept' && result.version !== draft.version) {
          if (sameWriting(latestEditor.current, draft)) resetEditor(result)
          else crossChannelConflict = true
        }
        if (draft && operation !== 'brief' && (result.brief_version ?? 0) !== (draft.brief_version ?? 0)) {
          if (sameBrief(latestBrief.current, draft.brief)) setBrief(briefForm(result.brief))
          else crossChannelConflict = true
        }
        setDraft(result)
        onDraftChange?.(result.draft_id, true)
        setTitle(result.title)
        if (operation === 'brief' || (operation === 'save' && !draft)) {
          setBrief(briefForm(result.brief))
          setBriefEditing(false)
        }
        if (operation === 'save' || operation === 'accept' || operation === 'brief') {
          setExportVersion(result.version)
          clearHistory()
          setNotice("已保存在本地。")
        }
        if (operation === 'accept' && sameWriting(latestEditor.current, before)) resetEditor(result)
        setConflict(crossChannelConflict ? 'reviewed' : null)
        if (crossChannelConflict) setNotice('Saved. Another tab changed the other part of this draft. Compare the latest saved version before continuing.')
        if (operation === 'save' || operation === 'accept' || operation === 'brief') void loadList()
      } catch (error) {
        if (current()) {
          if (error instanceof ApiError && error.code === 'writing_conflict') setConflict('stale')
          setRecoveringMutation(!(error instanceof ApiError) || ['outcome_unknown', 'connection_failed'].includes(error.code))
        }
        throw error
      } finally {
        if (current()) setMutating(false)
      }
    })
  }

  async function save() {
    const body = {text: editor.text, rich_text: editor.rich_text}
    if (draft) await mutation(`/writing/${draft.draft_id}`, {...body, expected_version: draft.version}, 'save', 'PUT')
    else await mutation('/writing', {...body, title, ...(briefDirty ? {brief: savedBrief(brief)} : {})}, 'save')
  }

  async function savePrompt() {
    if (draft && !promptError) await mutation(`/writing/${draft.draft_id}/brief`,
      {brief: savedBrief(brief), expected_brief_version: draft.brief_version ?? 0}, 'brief', 'PUT')
  }

  function discardEdits() {
    if (draft) {resetEditor(draft); setBrief(briefForm(draft.brief)); setBriefEditing(false)}
    else fresh()
  }

  async function propose() {
    if (draft) await mutation(`/writing/${draft.draft_id}/proposals`, {expected_version: draft.version}, 'propose')
  }

  async function decide(decision: 'accept' | 'reject') {
    if (!draft?.proposal) return
    await mutation(`/writing/${draft.draft_id}/proposals/${draft.proposal.proposal_id}/decision`,
      {expected_version: draft.version, decision}, decision)
  }

  function assessmentApplies(record: AssessmentRecord) {
    if (blocked || dirty || conflict || !draft || record.stale || record.inputs.draft_id !== draft.draft_id || record.inputs.draft_version !== draft.version || record.inputs.brief_version !== draft.brief_version) {
      setNotice('Save or resolve your edits, then review the current draft and prompt before applying a suggestion.')
      return false
    }
    return true
  }

  function useOutline(text: string, record: AssessmentRecord) {
    if (!assessmentApplies(record) || [...text].length > 20000) return
    if (editor.text.trim() && !window.confirm('Replace the editor text with this outline? Your saved draft stays in version history. You will need to save the new text.')) return
    resetEditor({text})
    setNotice('Outline added to the editor. Edit it in your own words, then save a new revision.')
  }

  function useSuggestion(before: string, after: string, record: AssessmentRecord) {
    if (!assessmentApplies(record)) return
    const value = applyAssessmentRevision(latestEditor.current, before, after)
    if (!value) {setNotice('This passage is missing or appears more than once. Edit it manually or request a new review.');return}
    resetEditor(value)
    setNotice('Suggested revision added to the editor. Review it, then save a new revision.')
  }

  async function loadVersion(version: number) {
    if (!draft) return
    const request = ++historyGeneration.current
    const current = () => mounted.current && request === historyGeneration.current
    setHistoryVersion(version)
    setHistory(null)
    setHistoryError('')
    try {
      const result = await api<Revision>(`/writing/${draft.draft_id}/versions/${version}`)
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
        const version = await api<Revision>(`/writing/${draft.draft_id}/versions/${exportVersion}`)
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
      await api(`/writing/${id}/library`, options)
      if (mounted.current) setNotice({key: "v{0} 的 {1} 已存入文档库。", values: [version, format.toUpperCase()]})
    })
  }

  const proposal = draft?.proposal
  const saveDisabled = blocked || !textDirty && Boolean(draft) || !dirty || (!editor.text.trim() && (Boolean(draft) || !briefDirty || Boolean(promptError))) || (!draft && briefDirty && Boolean(promptError)) || characters > 20000 || !title.trim() || Boolean(conflict)
  const status = loading ? t("正在读取文稿…") : mutating ? t("正在保存…") : dirty ? t("有未保存的编辑") : draft ? t("已保存在本地") : t("尚未保存")
  const saveHint = loading ? t("文稿读取完成后可继续编辑。")
    : mutating ? t("正在保存当前版本，请稍候。")
    : composing ? t("完成当前文字输入后即可保存。")
    : w.uncertain ? t("请先在页面上方检查记录并处理待确认的请求。")
    : w.busy ? t("当前请求处理完成后即可保存。")
    : conflict ? t("请先对照并处理下方保存冲突。")
    : characters > 20000 ? t("正文超出 20000 字符，请至少减少 {0} 个字符。", characters - 20000)
    : !draft && briefDirty && promptError ? promptError
    : !draft && !promptError && !editor.text.trim() ? 'Save the title and prompt now; start writing whenever you are ready.'
    : !title.trim() && !editor.text.trim() ? t("填写文稿标题并输入正文后，即可保存原稿。")
    : !title.trim() ? t("请填写文稿标题后保存。")
    : !editor.text.trim() ? t("请在下方输入正文后保存。")
    : !dirty ? t("当前版本已保存；修改正文后可保存新修订。")
    : draft ? t("保存后会新增一个修订版本，保留先前版本。") : t("可以保存原稿，随后继续修订或导出。")

  return <div className={`page-content ${styles.workspace}`} data-view={library?'library':draft?'editor':'new'}>
    <nav className={styles.writingTabs} aria-label="Writing sections"><button disabled={blocked} aria-current={library?'page':undefined} onClick={()=>{if(canSwitch()){fresh();setLibrary(true)}}}>Drafts</button><button disabled={blocked} aria-current={!library&&!draft?'page':undefined} onClick={()=>{if(canSwitch())fresh()}}>New draft</button>{draft&&<button disabled={loading} aria-current={!library?'page':undefined} onClick={()=>setLibrary(false)}>Statement editor</button>}</nav>
    {(library||!draft)&&<header className={styles.pageHeader}>
      <div><h1>{library?'Your writing':'Start a new statement'}</h1><p>{library?`${listing.total_count} saved drafts · Your local writing library`:'Start with your own words. Your draft and saved revisions stay together.'}</p></div>
      {library&&<button type="button" className="primary-button" disabled={blocked} onClick={() => {if (canSwitch()) fresh()}}><Plus size={16} aria-hidden="true" />{t("新文稿")}</button>}
    </header>}
    {listError && <div className={styles.libraryError} role="alert">
      <p>{t("暂时无法读取我的文稿。当前编辑内容已保留，请检查本地服务后重试。")}</p>
      <button type="button" className="outline-button" disabled={listLoading} onClick={() => void loadList()}>{t("重新读取我的文稿")}</button>
    </div>}
    {readError && <p className="connection-notice" role="alert">{readError}</p>}
    {notice && <p className={styles.notice} role="status">{notice}</p>}
    {library&&<section className={styles.library}>
      <label className={styles.librarySearch}>Search this page of drafts<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search by title"/></label>
      <div className={styles.libraryList} aria-label="Draft library">
        {listLoading&&<p role="status">Loading your drafts…</p>}
        {!listLoading&&!listError&&!listing.entries.length&&<div className={styles.libraryEmpty}><h2>No drafts yet</h2><p>Start with the official question and a first paragraph.</p><button className="outline-button" disabled={blocked} onClick={()=>{if(canSwitch())fresh()}}>Create a draft</button></div>}
        {!listLoading&&listing.entries.length>0&&!listing.entries.some(item=>item.title.toLowerCase().includes(search.toLowerCase()))&&<p>No matching drafts on this page.</p>}
        {listing.entries.filter(item=>item.title.toLowerCase().includes(search.toLowerCase())).map(item=><div className={styles.libraryRow} key={item.draft_id}><div><h2>{item.title}</h2><p>{item.brief?.target_label && <>{item.brief.target_label} · </>}Saved locally · Version {item.version}{item.updated_at && <> · Updated {new Date(item.updated_at).toLocaleDateString()}</>}</p></div><span className={styles.savedBadge}>Saved</span><button className="outline-button" disabled={blocked} onClick={()=>{if(canSwitch())void open(item.draft_id)}} aria-label={`Open draft: ${item.title}`}>Open draft</button></div>)}
        {(offset>0||listing.next_offset!==null)&&<div className={styles.actions}><button className="outline-button" disabled={!offset||listLoading} onClick={()=>setOffset(Math.max(0,offset-pageSize))}>Previous</button><button className="outline-button" disabled={listing.next_offset===null||listLoading} onClick={()=>setOffset(listing.next_offset!)}>Next</button></div>}
      </div>
      <div className={styles.prompt}><h2>Start with the actual question</h2><p>Check the official prompt and word limit. Use confirmed evidence, then save and revise your own text.</p><button className="outline-button" disabled={blocked} onClick={()=>{if(canSwitch())fresh()}}>Start a new statement</button></div>
    </section>}
    <section hidden={library} className={styles.document} data-new={!draft} aria-label={t("文稿编辑")} aria-busy={loading || mutating}>
      <div className={styles.documentHeader}>
        <div className={styles.documentIdentity}>
          {draft?<h1>{draft.title} · v{draft.version}</h1>:<h2>Your statement</h2>}
          <p className={styles.state} role="status">{status}</p>
        </div>
        <div className={styles.actions}>
          <button type="button" className="outline-button" disabled={loading} onClick={()=>setDrawer('drafts')}><FileText size={14} aria-hidden="true"/>{t("我的文稿")}</button>
          {draft && <details className={styles.exports} ref={exportMenu} onKeyDown={event => {
            if (event.key !== 'Escape' || !event.currentTarget.open) return
            event.stopPropagation()
            event.currentTarget.open = false
            event.currentTarget.querySelector('summary')?.focus()
          }}>
            <summary className="outline-button"><Download size={16} aria-hidden="true" />{t("导出")}<ChevronDown size={15} aria-hidden="true" /></summary>
            <div className={styles.exportMenu}>
              <label className={styles.field}>{t("导出保存版本")}<select value={exportVersion} disabled={exporting} onChange={event => setExportVersion(Number(event.target.value))}>
                {draft.versions.map(item => <option key={item.version} value={item.version}>v{item.version} · {versionName(item.kind)}</option>)}
              </select></label>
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
            </div>
          </details>}
          {draft&&<button type="button" className="primary-button" aria-describedby="writing-save-hint" disabled={saveDisabled} onClick={() => void save()}>{t("保存新修订")}</button>}
        </div>
      </div>
      {exportError && <p className="connection-notice" role="alert">{exportError}</p>}
      {conflict && draft && <div className={styles.conflict}>
        <p>{t("保存稿发生冲突，编辑文字已保留。")}</p>
        {conflict === 'stale' ? <button type="button" className="outline-button" disabled={blocked} onClick={() => void open(draft.draft_id, true)}>{t("读取最新保存稿，保留编辑文字")}</button> : <>
          <details><summary>{t("当前已读取的保存稿 · v")}{draft.version}</summary><WritingPreview saved={draft} /><h3>Latest saved prompt</h3><p className={styles.savedPrompt}>{draft.brief?.prompt ?? 'No saved prompt'}</p><p>{draft.brief?.target_label} · {draft.brief?.word_limit ? `${draft.brief.word_limit} words` : 'No word limit recorded'}</p></details>
          <div className={styles.actions}>
            <button type="button" className="outline-button" disabled={blocked} onClick={() => {discardEdits(); setConflict(null)}}>{t("使用已读取的保存稿")}</button>
            <button type="button" className="outline-button" disabled={blocked} onClick={() => setConflict(null)}>{t("已对照，继续编辑我的文字")}</button>
          </div>
        </>}
      </div>}
      <div className={styles.editorLayout}>
        <div className={styles.canvas}>
          {!draft&&<div className={styles.newFields}>
            <label className={styles.field}>{t("文稿标题")}<input value={title} maxLength={120} disabled={titleLocked} onChange={event=>setTitle(event.target.value)} placeholder={t("例如：硕士申请个人陈述")}/></label>
            <WritingBriefEditor value={brief} onChange={setBrief} disabled={blocked || titleLocked}/>
            <p>Save the prompt with an empty document, or start writing below. Nothing is automatically shared with a model.</p>
          </div>}
          <WritingEditor key={editorSeed.key} initial={editorSeed.content} readOnly={editorLocked} onChange={editorChanged} onComposingChange={setComposing} />
          <div className={styles.documentFooter}>
            <span className={wordLimit && words > wordLimit ? styles.limitExceeded : undefined}>{words} English words{wordLimit ? ` / ${wordLimit} word limit` : ' · No word limit recorded'}</span>
            <span className={characters > 20000 ? styles.limitExceeded : undefined}>{characters} {t("/ 20000 字符")}</span>
            <div className={styles.actions}>
              {!draft&&<><button type="button" className="primary-button" aria-describedby="writing-save-hint" disabled={saveDisabled} onClick={()=>void save()}>{t("保存原稿")}</button><button className="outline-button" disabled={blocked} onClick={()=>{if(canSwitch()){fresh();setLibrary(true)}}}>Cancel</button></>}
              {dirty && !conflict && <button type="button" className={styles.textButton} disabled={blocked} onClick={discardEdits}>{t("放弃未保存编辑")}</button>}
              {draft&&<button type="button" className={styles.textButton} onClick={() => setDrawer('history')}><History size={16} aria-hidden="true" />{t("历史版本")}</button>}
            </div>
        <p id="writing-save-hint" className={styles.saveHint} role="status">{saveHint}</p>
          </div>
        </div>
        <aside className={styles.tools} aria-label="Writing tools">
          {!draft?<div className={styles.newSupport}><h2>Keep your voice</h2><p>Use your own experience and confirmed facts. You can edit every sentence.</p><p>Your title, document, target and official prompt are saved locally. Record a word limit only when the application specifies one.</p><p>Your text is not automatically shared. Open a conversation and review its consent step before sharing anything.</p><button className="outline-button" onClick={onAsk}>{t('问{0}',t(ASSISTANT_NAME))}</button></div>:<>
            <div className={styles.modes} role="tablist" aria-label="Writing tools">{(['Prompt','Outline','Review','Ask'] as const).map((value,index)=><button key={value} id={`writing-mode-${value}`} role="tab" aria-selected={mode===value} aria-controls="writing-tools-panel" tabIndex={mode===value?0:-1} onClick={()=>setMode(value)} onKeyDown={event=>{
              const values=['Prompt','Outline','Review','Ask'] as const
              const next=event.key==='Home'?0:event.key==='End'?3:event.key==='ArrowRight'?(index+1)%4:event.key==='ArrowLeft'?(index+3)%4:-1
              if(next<0)return
              event.preventDefault();setMode(values[next]);event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus()
            }}>{value}</button>)}</div>
            <section id="writing-tools-panel" role="tabpanel" aria-labelledby={`writing-mode-${mode}`}>
              <div className={styles.toolHeading}><h2>{mode==='Review'?'Reviewer':mode}</h2><span>{mode==='Review'?'Writing checks':'Writing workspace'}</span></div>
              {mode==='Prompt'&&<div className={styles.toolBody}>
                {briefEditing ? <><WritingBriefEditor value={brief} onChange={setBrief} disabled={blocked}/>
                  <p>Changing the prompt keeps your document and its revisions unchanged.</p>
                  {promptError && <p role="status">{promptError}</p>}
                  <div className={styles.actions}><button className="primary-button" disabled={blocked || !briefDirty || Boolean(promptError) || Boolean(conflict)} onClick={() => void savePrompt()}>Save prompt</button><button className="outline-button" disabled={blocked} onClick={() => {setBrief(briefForm(draft.brief)); setBriefEditing(false)}}>Cancel</button></div>
                </> : <><h3>Official prompt</h3><p className={styles.savedPrompt}>{draft.brief?.prompt ?? 'No prompt is saved with this draft yet.'}</p>
                  <dl className={styles.briefFields}><div><dt>Course or award</dt><dd>{draft.brief?.target_label ?? 'Not linked'}{draft.brief && <small> · {draft.brief.kind}</small>}</dd></div><div><dt>Word limit</dt><dd>{draft.brief?.word_limit ? `${draft.brief.word_limit} words` : 'Not recorded'}</dd></div>{draft.brief?.source_url && <div><dt>Prompt source</dt><dd><a href={draft.brief.source_url} target="_blank" rel="noreferrer">Official source</a></dd></div>}</dl>
                  <button className="outline-button" disabled={blocked} onClick={() => setBriefEditing(true)}>{draft.brief ? 'Edit prompt' : 'Add prompt'}</button>
                </>}
              </div>}
              {mode==='Outline'&&<div className={styles.toolBody}><h3>Build around your prompt</h3><p>Preview the saved prompt, draft and confirmed profile below. Choose whether to share them for an AI outline.</p><p>Using an outline changes the editor only. Your saved versions remain available.</p></div>}
              {mode==='Ask'&&<div className={styles.toolBody}><h3>Discuss your draft with {t(ASSISTANT_NAME)}</h3><p>Your document is not shared automatically. Open the conversation, review consent, then choose the text you want to discuss.</p><button className="outline-button" onClick={onAsk}>{t('问{0}',t(ASSISTANT_NAME))}</button></div>}
              {mode==='Review'&&<div className={styles.toolBody}>
                <button type="button" className="outline-button" disabled={blocked || dirty || Boolean(conflict)} onClick={() => void propose()}>{t("获取本地结构反馈与格式建议")}</button>
                {!proposal&&!dirty&&<p className={styles.muted}>{t("检查段落结构、字数和可清理的空白。")}</p>}
                {dirty&&<p className={styles.muted}>{t("先保存当前编辑，再获取这个版本的反馈。")}</p>}
                {conflict&&<p className={styles.muted}>{t("先回到文稿处理保存冲突。")}</p>}
                <p className={styles.localLimit}>These local checks do not send your writing to a model. Optional AI review is below the editor.</p>
                {proposal&&<section className={styles.review} aria-label={t("本地反馈与建议预览")}>
                  <h3>{t("基于 v")}{proposal.base_version} {t("的检查")}</h3>
                  <div className={styles.counts}><span><strong>{proposal.feedback.counts.paragraphs}</strong>{t("段落")}</span><span><strong>{proposal.feedback.counts.english_words}</strong>{t("英文词（近似）")}</span><span><strong>{proposal.feedback.counts.han_characters}</strong>{t("汉字")}</span></div>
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
        </aside>
      </div>
      {draft && !library && (mode==='Review'||mode==='Outline') && <section className={styles.aiReview} aria-label="Writing AI review">
        {!draft.brief?.prompt && <p>Add and save the official prompt in the Prompt tab before requesting an AI review.</p>}
        <AssessmentPanel key={`${draft.draft_id}:${mode}`} kind={mode==='Outline'?'writing_outline':'writing_review'} draftId={draft.draft_id} disabled={blocked||dirty||Boolean(conflict)||!draft.brief?.prompt} onApplyOutline={useOutline} onApplySuggestion={useSuggestion}/>
      </section>}
    </section>

    <dialog ref={dialog} className={styles.drawer} aria-labelledby="writing-drawer-title" onClose={() => setDrawer(null)}>
      {drawer && <>
        <header className={styles.drawerHeader}><h2 id="writing-drawer-title">{drawerTitles[drawer]}</h2>
          <button className={styles.close} type="button" aria-label={t("关闭写作面板")} onClick={() => setDrawer(null)} autoFocus><X size={22} aria-hidden="true" /></button>
        </header>
        {drawer === 'drafts' && <section aria-label={t("本地文稿")} aria-busy={listLoading || loading}>
          {listError && <p role="alert">{t("暂时无法读取我的文稿。当前编辑内容已保留。")} <button type="button" className={styles.textButton} onClick={() => void loadList()}>{t("重新读取")}</button></p>}
          {listLoading && <p role="status">{t("正在读取文稿…")}</p>}
          {!listLoading && !listError && !listing.total_count && <p>{t("保存文稿后，可以在这里继续写作。")}</p>}
          <ul className={styles.draftList}>{listing.entries.map(item => <li key={item.draft_id}><button type="button"
            className="outline-button" aria-current={draft?.draft_id === item.draft_id ? 'true' : undefined} disabled={blocked}
            onClick={() => {if (draft?.draft_id === item.draft_id) setDrawer(null); else if (canSwitch()) void open(item.draft_id)}}>{item.title} · v{item.version}</button></li>)}</ul>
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
