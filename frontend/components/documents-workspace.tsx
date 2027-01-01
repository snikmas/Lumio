'use client'

import type {z} from 'zod/v4'
import * as responses from '@/lib/response-schemas'
import {fileDetails} from '@/lib/file-reference'
import {documentFormats, documentUploadError, uploadOriginal} from '@/lib/document-upload'
import {currentLanguage, localizedLabels, t} from '../lib/language'
import {useApplicationLabel} from '@/lib/academic-names'
import {useCallback, useEffect, useRef, useState, type ReactNode, type RefObject} from 'react'
import {FileText, Search, Upload} from 'lucide-react'
import {selectedAwardName} from '@/lib/application-label'
import {api, ApiError, json, type Application} from '@/lib/workspace-api'
import type {Workspace} from '@/lib/use-workspace'
import {LibraryIntro} from './library-intro'
import {StudioHeading} from './studio-heading'
import styles from './documents-workspace.module.css'
import {DocumentDownload} from './document-download'



type LibraryFile = responses.ResponseOf<typeof responses.LibraryFileSchema> & {duplicateName?: boolean}
type LibraryEntry = responses.ResponseOf<typeof responses.LibraryEntrySchema>
type FileAction = 'preview' | 'rename' | 'attach' | 'links'
type Selection = {action: FileAction; file: LibraryFile; applicationId?: string}
export type DocumentAttachmentRequest = {applicationId: string; action: 'associate' | 'upload'}
type UpdateFile = (file: LibraryFile) => LibraryFile

const PAGE_SIZE = 20
const MAX_PREVIEW_BYTES = 20 * 1024 * 1024
const CATEGORIES: Record<string, string> = localizedLabels({
  other: '其他',
  transcript: '成绩单',
  language_test: '语言成绩',
  identity: '身份证明',
  statement: '个人陈述',
  cv: '简历',
})
const ACTION_TITLES: Record<FileAction, string> = localizedLabels({
  preview: '文档预览',
  rename: '重命名',
  attach: '关联到申请',
  links: '查看关联',
})

function fileName(file: LibraryFile) {
  if (file.display_name && file.display_name !== file.filename) return file.display_name
  return (file.entry_type === 'export' && file.sourceTitle) || file.filename
}

function fileLabel(file: LibraryFile) {
  const name = fileName(file)
  if (file.duplicateName) return `${name} · ${fileDetails(file)}`
  return file.entry_type === 'export' ? `${name} · v${file.draft_version} · ${file.format.toUpperCase()}` : name
}

function documentPath(id: string, action: string) {
  return `/documents/${encodeURIComponent(id)}/${action}`
}

function downloadName(file: LibraryFile) {
  return file.entry_type === 'export' ? t("下载此版本") : t("下载原件")
}

export function Documents({workspace: w, tabs, openDraft, onStartWriting, attachmentRequest, onAttachmentRequestHandled}: {
  tabs?: ReactNode
  workspace: Workspace; openDraft: (draftId: string) => void; onStartWriting?: () => void
  attachmentRequest?: DocumentAttachmentRequest | null; onAttachmentRequestHandled?: () => void
}) {
  const applicationLabel = useApplicationLabel()
  const [entries, setEntries] = useState<LibraryEntry[] | null>(null)
  const [readError, setReadError] = useState(false)
  const [reload, setReload] = useState(0)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [uploadOpen, setUploadOpen] = useState(false)
  const uploadInput = useRef<HTMLInputElement>(null)
  const uploadHeadingTrigger = useRef<HTMLButtonElement>(null)
  const uploadOpener = useRef<HTMLButtonElement | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [attachmentTargetId, setAttachmentTargetId] = useState<string | null>(null)
  const handledRequest = useRef<DocumentAttachmentRequest | null>(null)
  const attachmentTarget = w.applications.find(app => app.application_id === attachmentTargetId)
  useEffect(() => {
    if (!attachmentRequest || handledRequest.current === attachmentRequest) return
    handledRequest.current = attachmentRequest
    uploadOpener.current = null
    setAttachmentTargetId(attachmentRequest.applicationId)
    setUploadOpen(attachmentRequest.action === 'upload')
    setSelection(null)
    setQuery('')
    setPage(0)
    onAttachmentRequestHandled?.()
  }, [attachmentRequest, onAttachmentRequestHandled])
  const docRevisions = w.documents.map(doc =>
    [doc.document_id, doc.version, doc.metadata_version, doc.display_name, doc.application_ids, doc.profile_associated],
  )
  const appRevisions = w.applications.map(app => [app.application_id, app.version])
  const revision = JSON.stringify([docRevisions, appRevisions])
  const blocked = w.busy || w.uncertain

  useEffect(() => {
    if (!uploadOpen) return
    const frame = requestAnimationFrame(() => {
      const input = uploadInput.current
      const active = document.activeElement
      if (input && (active === document.body || active === input.closest('main') || active === uploadOpener.current)) {
        input.focus()
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [uploadOpen])

  function openUpload(opener: HTMLButtonElement) {
    if (uploadOpen) return
    uploadOpener.current = opener
    setUploadOpen(true)
  }

  function cancelUpload() {
    if (blocked) return
    setUploadOpen(false)
    const opener = uploadOpener.current?.isConnected ? uploadOpener.current : uploadHeadingTrigger.current
    opener?.focus()
  }

  const refreshLibrary = useCallback(() => {
    setReload(value => value + 1)
  }, [])

  useEffect(() => {
    window.addEventListener('focus', refreshLibrary)
    return () => window.removeEventListener('focus', refreshLibrary)
  }, [refreshLibrary])

  function updateFile(id: string, update: UpdateFile) {
    setEntries(current => current && current.map(entry =>
      entry.entry_type !== 'draft' && entry.document_id === id ? update(entry) : entry,
    ))
    refreshLibrary()
  }

  useEffect(() => {
    const controller = new AbortController()
    void api('/library', responses.LibrarySchema, {signal: controller.signal})
      .then(result => {
        if (controller.signal.aborted) return
        const titles = new Map(result.entries.flatMap(entry => entry.entry_type === 'draft' ? [[entry.draft_id, entry.title]] : []))
        setEntries(result.entries.map(entry => entry.entry_type === 'export'
          ? {...entry, sourceTitle: titles.get(entry.draft_id)} : entry))
        setReadError(false)
      })
      .catch(() => {
        if (!controller.signal.aborted) setReadError(true)
      })
    return () => controller.abort()
  }, [revision, reload])

  const search = query.trim().toLocaleLowerCase()
  const nameCounts = new Map<string, number>()
  for (const entry of entries || []) {
    if (entry.entry_type === 'draft') continue
    const name = fileLabel(entry)
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1)
  }
  function distinct(file: LibraryFile) {
    return (nameCounts.get(fileLabel(file)) ?? 0) > 1 ? {...file, duplicateName:true} : file
  }
  const matches = (entries || []).filter(entry => {
    const labels = entry.entry_type === 'draft' ? [entry.title]
      : [fileName(entry), entry.filename, CATEGORIES[entry.kind] || CATEGORIES.other]
    return labels.some(label => label.toLocaleLowerCase().includes(search))
  })
  const pageCount = Math.ceil(matches.length / PAGE_SIZE)
  const currentPage = Math.min(page, Math.max(pageCount - 1, 0))
  const shown = matches.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)
  const selectedFile = selection && entries?.find((entry): entry is LibraryFile =>
    entry.entry_type !== 'draft' && entry.document_id === selection.file.document_id,
  )

  const emptyLibrary = entries?.length === 0 && !search && !readError
  const en = currentLanguage() === 'en'
  const storageNote = en ? 'Files stay on this device. You choose which applications use them.' : '文件保存在本机。由你选择哪些申请可以使用这些文件。'
  const linkingNote = en ? 'Linking a file won’t verify it or change your profile. AI review needs separate permission.' : '关联文件不会验证内容，也不会修改你的个人资料。AI 审阅需要单独授权。'
  const uploadButton = <button ref={uploadHeadingTrigger} className="primary-button" aria-expanded={uploadOpen}
    aria-controls={uploadOpen ? 'document-upload' : undefined} aria-describedby="document-handling"
    disabled={uploadOpen && blocked} onClick={event => openUpload(event.currentTarget)}>
    <Upload size={16} aria-hidden="true"/>{t("上传文档")}
  </button>
  return <div className={`page-content ${styles.workspace}`}>
    <StudioHeading title={t("文档库")} metric={entries?.length ?? null}
      detail={en ? (entries?.length === 1 ? 'saved item' : 'saved items') : '项已保存'}/>

    {tabs}
    {attachmentTargetId && <section className={styles.attachmentTarget} aria-label={t("材料关联目标")}>
      <div><strong>{attachmentTarget ? applicationLabel(attachmentTarget.draft.target, attachmentTarget.draft.application_kind,
        selectedAwardName(attachmentTarget.draft)) : t("原申请暂时无法读取")}</strong>
        <p>{t("选择已有文件，或上传新原件后确认关联。保存文件不会自动关联申请。")}</p></div>
      <button type="button" className="outline-button" disabled={blocked} onClick={() => {setAttachmentTargetId(null); setSelection(null)}}>{t("取消关联目标")}</button>
    </section>}
    {!emptyLibrary && <div className={styles.uploadActions}>
      {uploadButton}
      <div id="document-handling"><p>{storageNote}</p><p>{linkingNote}</p></div>
    </div>}
    <div className={styles.columns}>
    {uploadOpen && <aside className={styles.sourceSidebar}>
      <UploadForm workspace={w} input={uploadInput} onCancel={cancelUpload} onStored={file => {
        refreshLibrary()
        if (attachmentTargetId) setSelection({file, action: 'attach', applicationId: attachmentTargetId})
      }}/>
    </aside>}
    <div className={styles.libraryColumn}>
    {(entries?.length || query) ? <div className="document-toolbar">
      <label className="search-box">
        <Search size={17} aria-hidden="true"/>
        <input type="search" aria-label={t("搜索文档")} value={query}
          onChange={event => {setQuery(event.target.value); setPage(0)}} placeholder={currentLanguage() === 'en' ? 'Search by name or document type…' : '搜索文档名称或类型…'}/>
      </label>
      {entries && <span>{matches.length} {currentLanguage() === 'en' && matches.length === 1 ? 'item' : t("项")}</span>}
    </div> : null}
    {readError && <div className={`connection-notice ${styles.notice}`}>
      <p role="alert">{t("无法读取文档库。")}</p>
      <button className="outline-button" onClick={refreshLibrary}>{t("重新读取文档库")}</button>
    </div>}
    {!entries && !readError && <p role="status">{t("正在读取文档库…")}</p>}
    <ul className={styles.list} aria-label={t("文档列表")}>
      {shown.map(entry => entry.entry_type === 'draft'
        ? <li className="document-row" key={`draft:${entry.draft_id}`}>
          <FileIcon/>
          <span className="document-title"><strong>{entry.title}</strong><small>{t("可编辑文稿 · v")}{entry.version}</small></span>
          <button className="outline-button" onClick={() => openDraft(entry.draft_id)}>{t("继续写作")}</button>
        </li>
        : <FileRow key={entry.document_id} file={distinct(entry)} attachmentTargetId={attachmentTargetId}
          show={action => setSelection({file: distinct(entry), action, applicationId: action === 'attach' ? attachmentTargetId || undefined : undefined})}/>)}
    </ul>
    {entries && !shown.length && search && <div className="empty-state">
      <h2>{currentLanguage() === 'en' ? 'No matching documents' : '没有匹配的文档'}</h2>
      <p>{currentLanguage() === 'en' ? 'Try a different name, or clear the search to see everything saved here.' : '换一个名称，或清除搜索以查看这里保存的全部内容。'}</p>
    </div>}
    {emptyLibrary && <LibraryIntro library="documents"
      title={currentLanguage() === 'en' ? 'Your library is empty' : '文档库为空'}
      description={storageNote}>
      <div id="document-handling" className={styles.handlingNote}><p>{linkingNote}</p></div>
      <div className={styles.uploadChoices}>
        {uploadButton}
        {onStartWriting && <button type="button" className="outline-button" onClick={onStartWriting}>{t("开始写作")}</button>}
      </div>
    </LibraryIntro>}
    {pageCount > 1 && <nav className={`action-row ${styles.pagination}`} aria-label={t("文档库分页")}>
      <button className="outline-button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{t("上一页")}</button>
      <span>{t("第")} {currentPage + 1} {t("页 / 共")} {pageCount} {t("页")}</span>
      <button className="outline-button" disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>{t("下一页")}</button>
    </nav>}
    </div>
    </div>
    {selection && <FileDialog selection={selection} latestFile={selectedFile ? distinct(selectedFile) : selection.file}
      workspace={w} blocked={blocked} readError={readError} refresh={refreshLibrary}
      close={() => setSelection(current => current === selection ? null : current)} onUpdated={updateFile}/>}
  </div>
}

function FileIcon() {
  return <span className="document-icon" aria-hidden="true"><FileText size={18}/></span>
}

function UploadForm({workspace: w, input, onStored, onCancel}: {
  workspace: Workspace; input: RefObject<HTMLInputElement | null>
  onStored: (file: LibraryFile) => void; onCancel: () => void
}) {
  const [file, setFile] = useState<File | null>(null)
  const [kind, setKind] = useState('other')
  const [stored, setStored] = useState(false)
  const [checked, setChecked] = useState(false)
  const validationError = file && checked ? documentUploadError(file) : ''
  const blocked = w.busy || w.uncertain

  function submit() {
    if (!file || blocked) return
    if (documentUploadError(file)) {
      setChecked(true)
      return
    }
    const actionId = crypto.randomUUID()
    void w.execute(async () => {
      const document = await uploadOriginal(file, kind, actionId)
      setFile(null)
      setStored(true)
      if (input.current) input.current.value = ''
      onStored({...document, entry_type: 'original', display_name: document.display_name || null,
        metadata_version: document.metadata_version || 1})
    }, 'workspace', actionId, currentLanguage() === 'en' ? `Local document upload: ${file.name}` : `本地文档上传：${file.name}`)
  }

  return <form id="document-upload" className={`preparation-form ${styles.upload}`}
    onSubmit={event => {event.preventDefault(); submit()}}>
    <p className={`section-description ${styles.uploadNote}`}>{currentLanguage() === 'en'
      ? 'AI review needs separate permission. Declining or stopping a review, or removing a chat selection, leaves the original in local Documents. Backups may retain copies.'
      : 'AI 审阅需要单独授权。拒绝或停止审阅、取消对话中的文件选择后，原件仍保存在本机文档库。备份也可能保留副本。'}</p>
    <label><small id="document-formats">{t("PDF / DOCX / JPEG / PNG，最多 20 MiB")}</small>
      <span className={styles.fileChooser}>
        <span>{t("选择文件")}</span><span className={styles.chosenName}>{file?.name || t("尚未选择文件")}</span>
        <input ref={input} type="file" required accept={documentFormats} disabled={blocked}
          aria-label={t("选择文件")} aria-invalid={Boolean(validationError)}
          aria-describedby={validationError ? 'document-formats document-error' : 'document-formats'}
          onChange={event => {setFile(event.target.files?.[0] || null); setStored(false); setChecked(false)}}/>
      </span>
    </label>
    <label>{t("文档类型")}<select value={kind} disabled={blocked} onChange={event => setKind(event.target.value)}>
      {Object.entries(CATEGORIES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
    <button className="primary-button" disabled={!file || blocked}>{t("保存本地原件")}</button>
    <button type="button" className="outline-button" disabled={blocked} onClick={onCancel}>
      {currentLanguage() === 'en' ? 'Cancel upload' : '取消上传'}
    </button>
    {validationError && <p id="document-error" className={styles.uploadNote} role="alert">{validationError}</p>}
    {stored && <p className={`section-description ${styles.uploadNote}`} role="status">{t("原件已保存。")}</p>}
    <p className={`section-description ${styles.uploadNote}`}>{currentLanguage() === 'en' ? 'Saving won’t submit this file to a university. Check each programme’s requirements.' : '保存文件不会提交给学校。请核对各项目的材料要求。'}</p>
  </form>
}

function FileRow({file, show, attachmentTargetId}: {file: LibraryFile; show: (action: FileAction) => void; attachmentTargetId: string | null}) {
  const menu = useRef<HTMLDetailsElement>(null)
  function closeMenu() {
    if (menu.current) {
      menu.current.querySelector('summary')?.focus()
      menu.current.open = false
    }
  }
  function select(action: FileAction) {
    closeMenu()
    show(action)
  }
  return <li className="document-row">
    <FileIcon/>
    <span className="document-title">
      <button type="button" className={styles.fileTitle} onClick={() => show('preview')}
        aria-haspopup="dialog" aria-label={fileLabel(file)}>{fileName(file)}</button>
      <small>
        {file.entry_type === 'export' ? t("导出文件 · v{0} · {1}", file.draft_version, file.format.toUpperCase()) : t("上传原件 · {0}", CATEGORIES[file.kind] || CATEGORIES.other)}
        {' · '}{file.duplicateName ? fileDetails(file) : `${Math.ceil(file.size / 1024)} KB`} · {file.application_ids?.length || 0} {currentLanguage() === 'en' && file.application_ids?.length === 1 ? 'linked application' : t("个关联申请（项目）")}
        {file.profile_associated && t(" · 已关联我的资料")}
      </small>
    </span>
    {attachmentTargetId && <button type="button" className="outline-button"
      disabled={file.application_ids?.includes(attachmentTargetId)} onClick={() => show('attach')}>
      {file.application_ids?.includes(attachmentTargetId) ? t("已关联此申请") : t("关联到此申请")}
    </button>}
    <details ref={menu} className={styles.actions} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
    }} onKeyDown={event => {
      if (event.key === 'Escape' && menu.current?.open) closeMenu()
    }}>
      <summary className="outline-button" aria-label={t("{0}的更多操作", fileLabel(file))}>{t("更多操作")}</summary>
      <ul className={styles.menu}>
        <li><button type="button" aria-haspopup="dialog" onClick={() => select('rename')}>{t("重命名")}</button></li>
        <li><button type="button" aria-haspopup="dialog" onClick={() => select('attach')}>{t("关联到申请")}</button></li>
        <li><button type="button" aria-haspopup="dialog" onClick={() => select('links')}>{t("查看关联")}</button></li>
        <li><DocumentDownload documentId={file.document_id} filename={file.filename}
          onDownloaded={closeMenu}>{downloadName(file)}</DocumentDownload></li>
      </ul>
    </details>
  </li>
}

function DocumentDialog({title, file, wide, close, children}: {
  title: string; file: LibraryFile; wide: boolean; close: () => void; children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) element.showModal()
  }, [])
  return <dialog ref={dialog} className={`${styles.dialog} ${wide ? styles.previewDialog : ''}`}
    aria-labelledby="document-action-heading" onClose={close}>
    <div className={styles.dialogHeader}>
      <div><h2 id="document-action-heading">{title}</h2><p>{fileLabel(file)}</p></div>
      <button type="button" className="outline-button" onClick={() => dialog.current?.close()}>{t("关闭")}</button>
    </div>
    {children}
  </dialog>
}

function FileDialog({selection, latestFile, workspace: w, blocked, readError, refresh, close, onUpdated}: {
  selection: Selection; latestFile: LibraryFile; workspace: Workspace; blocked: boolean
  readError: boolean; refresh: () => void; close: () => void
  onUpdated: (id: string, update: UpdateFile) => void
}) {
  const applicationLabel = useApplicationLabel()
  const {action, file} = selection
  const [name, setName] = useState(fileName(file))
  const [applicationId, setApplicationId] = useState(selection.applicationId || '')
  const [submitted, setSubmitted] = useState(false)
  const [staleMetadataVersion, setStaleMetadataVersion] = useState<number | null>(null)
  const target = w.applications.find(app => app.application_id === applicationId)
  const available = w.applications.filter(app => !latestFile.application_ids?.includes(app.application_id))
  const aliasChanged = latestFile.metadata_version > file.metadata_version
  const checkingAlias = staleMetadataVersion !== null && latestFile.metadata_version <= staleMetadataVersion
  const canRename = !blocked && !checkingAlias && Boolean(name.trim()) && name.trim() !== fileName(latestFile)

  function submit<S extends z.ZodType>(path: string, schema: S, values: object, method: string, update: (previous: LibraryFile, result: z.output<S>) => LibraryFile) {
    if (blocked) return
    setSubmitted(true)
    setStaleMetadataVersion(null)
    const request = json({action_id: crypto.randomUUID(), ...values}, method)
    void w.execute(async () => {
      try {
        const result = await api(path, schema, request)
        onUpdated(file.document_id, previous => update(previous, result))
        closeDialog()
      } catch (error) {
        if (action === 'rename' && error instanceof ApiError && error.code === 'document_metadata_conflict') {
          setStaleMetadataVersion(latestFile.metadata_version)
          refresh()
        }
        throw error
      }
    })
  }

  // Use the native close path so the browser restores focus to the row control.
  const submitDialog = useRef<HTMLFormElement>(null)
  function closeDialog() {
    submitDialog.current?.closest('dialog')?.close()
  }

  return <DocumentDialog title={ACTION_TITLES[action]} file={latestFile} wide={action === 'preview'} close={close}>
    {action === 'preview' && <DocumentPreview file={file}/>}
    {action === 'links' && <DocumentLinks file={latestFile} applications={w.applications}/>}
    {action === 'rename' && <form ref={submitDialog} className={styles.form} onSubmit={event => {
      event.preventDefault()
      if (!canRename) return
      submit(documentPath(file.document_id, 'display-name'), responses.LibraryFileEntrySchema,
        {display_name: name.trim(), expected_metadata_version: latestFile.metadata_version}, 'PUT',
        (previous, result) => previous.metadata_version > result.metadata_version ? previous
          : {...previous, display_name: result.display_name, metadata_version: result.metadata_version})
    }}>
      {checkingAlias && (readError ? <div className="connection-notice">
        <p role="alert">{t("无法读取当前名称。你输入的名称已保留。")}</p>
        <button type="button" className="outline-button" onClick={refresh}>{t("重新读取名称")}</button>
      </div> : <p className="connection-notice" role="status">{t("名称已被修改。正在读取当前名称，保留你输入的名称。")}</p>)}
      {!checkingAlias && aliasChanged && <p className="connection-notice" role="status">
        {t("当前名称为「")}{fileName(latestFile)}{t("」。你输入的名称已保留。")}
      </p>}
      <label>{t("显示名称")}<input value={name} required maxLength={200} disabled={blocked} autoFocus
        onChange={event => setName(event.target.value)}/></label>
      <button className="primary-button" disabled={!canRename}>{aliasChanged ? t("确认保存名称") : t("保存名称")}</button>
    </form>}
    {action === 'attach' && selection.applicationId && <p>{t("请核对下方申请后确认。本次关联目标已固定；如需更换，请关闭并取消关联目标。")}</p>}
    {action === 'attach' && selection.applicationId && !target && <p role="alert">{t("原申请暂时无法读取。请关闭后重新读取记录，不会改为关联其他申请。")}</p>}
    {action === 'attach' && (available.length ? <form ref={submitDialog} className={styles.form} onSubmit={event => {
      event.preventDefault()
      if (!target || !available.includes(target)) return
      submit(`/applications/${encodeURIComponent(target.application_id)}/documents`, responses.ApplicationDocumentReceiptSchema, {
        document_id: file.document_id,
        expected_document_version: file.version,
        expected_application_version: target.version,
      }, 'POST', (previous, result) => ({
        ...previous, application_ids: [...new Set([...(previous.application_ids || []), result.application_id])],
      }))
    }}>
      <label>{t("文档关联目标")}<select value={applicationId} required disabled={blocked || Boolean(selection.applicationId)}
        aria-describedby={target?'document-link-target':undefined}
        onChange={event => setApplicationId(event.target.value)}>
        <option value="">{t("选择已保存的申请")}</option>
        {available.map(app => <option key={app.application_id} value={app.application_id}>
          {applicationLabel(app.draft.target, app.draft.application_kind, selectedAwardName(app.draft))}
        </option>)}
      </select></label>
      {target&&<p id="document-link-target" className={styles.linkTarget} aria-live="polite">
        {applicationLabel(target.draft.target, target.draft.application_kind, selectedAwardName(target.draft))}
      </p>}
      {target && <p>{currentLanguage() === 'en'
        ? `Check that version ${file.version} meets this application's requirements. Linking keeps the file local.`
        : `请核对第 ${file.version} 版是否符合此申请的要求。文件仅在本机关联。`}</p>}
      <button className="primary-button" disabled={blocked || !target || !available.includes(target)}>{t("确认关联")}</button>
    </form> : <p>{w.applications.length ? t("此文件已关联到所有已保存的申请。") : t("请先保存要关联的申请。")}</p>)}
    {submitted && w.error && staleMetadataVersion === null && <div className="connection-notice">
      <p role="alert">{w.error}</p>
      {w.uncertain && <button className="outline-button" disabled={w.busy} onClick={() => void w.retry()}>{t("重试同一请求")}</button>}
    </div>}
  </DocumentDialog>
}

function DocumentLinks({file, applications}: {file: LibraryFile; applications: Application[]}) {
  const applicationLabel = useApplicationLabel()
  const applicationIds = file.application_ids || []
  if (!applicationIds.length && !file.profile_associated) return <p>{t("此文件尚未关联我的资料或已保存的项目申请。独立资助材料的关联请在对应的资助清单中查看。")}</p>
  return <ul className={styles.links}>
    {file.profile_associated && <li>{t("我的资料")}</li>}
    {applicationIds.map(id => {
      const app = applications.find(item => item.application_id === id)
      return <li key={id}>{app ? applicationLabel(app.draft.target, app.draft.application_kind, selectedAwardName(app.draft)) : t("已保存的申请")}</li>
    })}
  </ul>
}

async function readPreview(id: string, page: number, signal: AbortSignal) {
  const response = await fetch(`/api${documentPath(id, 'preview')}?page=${page}`, {
    cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal,
  })
  const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  if (!response.ok || (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'text/plain') || !response.body) {
    await response.body?.cancel()
    throw new Error('Preview unavailable')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const {done, value} = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_PREVIEW_BYTES) {
      await reader.cancel()
      throw new Error('Preview exceeds size limit')
    }
    chunks.push(value)
  }
  const count = Number(response.headers.get('x-preview-pages'))
  const total = Number.isSafeInteger(count) && count >= page && count <= 100 ? count : page
  return {content: new Blob(chunks, {type: mime}), total}
}

function PreviewContent({file, page, onPageCount}: {file: LibraryFile; page: number; onPageCount: (total: number) => void}) {
  const [preview, setPreview] = useState<{url: string} | {text: string} | 'failed' | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    let url: string | null = null
    void readPreview(file.document_id, page, controller.signal)
      .then(async ({content, total}) => {
        if (controller.signal.aborted) return
        if (content.type === 'text/plain') {
          const text = await content.text()
          if (controller.signal.aborted) return
          setPreview({text})
        } else {
          url = URL.createObjectURL(content)
          setPreview({url})
        }
        onPageCount(total)
      })
      .catch(() => {if (!controller.signal.aborted) setPreview('failed')})
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [file.document_id, page, onPageCount])

  if (preview === 'failed') return <p role="status">{t("此文件暂时无法预览。可下载后用本机应用打开。")}</p>
  if (!preview) return <p role="status">{t("正在生成本地预览…")}</p>
  if ('text' in preview) return <>
    <p className="section-description">{t("仅预览文字。下载文件查看原始排版。")}</p>
    <pre className={styles.previewText}>{preview.text}</pre>
  </>
  return <img src={preview.url} alt={t("{0}，第 {1} 页", fileName(file), page)} onError={() => setPreview('failed')}/>
}

function DocumentPreview({file}: {file: LibraryFile}) {
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(1)
  return <div className={styles.preview}>
    <PreviewContent key={page} file={file} page={page} onPageCount={setTotal}/>
    <div className={`action-row ${styles.previewControls}`}>
      {total > 1 && <nav className="action-row" aria-label={t("预览分页")}>
        <button className="outline-button" disabled={page === 1} onClick={() => setPage(page - 1)}>{t("上一页")}</button>
        <span>{t("第")} {page} {t("页 / 共")} {total} {t("页")}</span>
        <button className="outline-button" disabled={page >= total} onClick={() => setPage(page + 1)}>{t("下一页")}</button>
      </nav>}
      <DocumentDownload className="outline-button" documentId={file.document_id} filename={file.filename}>{downloadName(file)}</DocumentDownload>
    </div>
  </div>
}
