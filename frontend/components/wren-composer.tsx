'use client'

import {useEffect, useLayoutEffect, useRef, useState, type RefObject} from 'react'
import {ArrowUp, Check, ChevronLeft, ChevronRight, FileText, FolderOpen, Plus, Upload, X} from 'lucide-react'
import {currentLanguage} from '@/lib/language'
import {api, ApiError, modelChoice} from '@/lib/workspace-api'
import {useWrenUpload} from '@/lib/use-wren-upload'
import {documentFormats, documentUploadError} from '@/lib/document-upload'
import * as responses from '@/lib/response-schemas'
import type {Workspace} from '@/lib/use-workspace'
import type {AssistantFile as FileChoice} from '@/lib/workspace-assistant-types'
import styles from './wren-composer.module.css'

type LibraryFile = responses.ResponseOf<typeof responses.LibraryFileSchema>
type Props = {
  open?: boolean
  workspace: Workspace
  blocked: boolean
  approvalOpen: boolean
  composer: RefObject<HTMLTextAreaElement | null>
  form: RefObject<HTMLFormElement | null>
  onSubmit: (text: string, fromDraft: boolean) => void
}
type Permission = {
  key: string
  files: readonly FileChoice[]
  text: string
  route: string
  provider: string
  model: string
  local: boolean
}

function reviewable(file: LibraryFile) {
  return /\.(pdf|docx)$/i.test(file.filename)
}

function fileName(file: LibraryFile) {
  return file.display_name || (file.entry_type === 'export' && file.sourceTitle) || file.filename
}

export default function WrenComposer({workspace: w, blocked, approvalOpen, composer, form, onSubmit, open = true}: Props) {
  const en = currentLanguage() === 'en'
  const copy = (english: string, chinese: string) => en ? english : chinese
  const [menu, setMenu] = useState<'main' | 'docs' | null>(null)
  const [library, setLibrary] = useState<LibraryFile[] | null>(null)
  const [libraryFailed, setLibraryFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const [notice, setNotice] = useState('')
  const [permission, setPermission] = useState<Permission | null>(null)
  const [keep, setKeep] = useState(false)
  const dock = useRef<HTMLDivElement>(null)
  const plus = useRef<HTMLButtonElement>(null)
  const uploadInput = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const permissionHeading = useRef<HTMLHeadingElement>(null)
  const picker = useRef<HTMLElement>(null)
  const permissionTrigger = useRef<HTMLElement | null>(null)
  const route = w.chat?.route ?? w.aiSettings?.route ?? w.connection?.route
  const model = modelChoice(w.aiSettings, route)
  const local = route === 'fixture'
  const files = w.assistantFiles
  const hasTemporary = files.some(file => file.temporary)
  const uploadRecovery = useWrenUpload(w, saved => {
    if (/\.(pdf|docx)$/i.test(saved.filename) && files.length < 3) {
      w.setAssistantFiles([...files.filter(file => file.document_id !== saved.document_id), {
        document_id: saved.document_id, version: saved.version, name: saved.display_name || saved.filename,
      }])
      setNotice(copy('Saved locally and selected for this message. Text PDFs and DOCX only. Scans cannot be read.',
        '已保存在本机并选入本条消息。仅支持文字 PDF 和 DOCX，无法读取扫描件。'))
    } else setNotice(copy('Saved in Documents. Choose up to 3 text PDFs or DOCX for review. Images and scans are unsupported.',
      '已保存到文档库。每条消息可选择最多 3 个文字 PDF 或 DOCX；暂不支持图片和扫描件。'))
  }, setNotice)
  const uploading = uploadRecovery.uploading
  const locked = !open || blocked || approvalOpen || uploading || Boolean(uploadRecovery.pending)
  const contextKey = JSON.stringify([w.chatId, w.chat?.context_revision, route, w.assistantDraft,
    files, w.assistantReference, model?.provider, model?.model])
  const permissionCurrent = permission?.key === contextKey
  const hasReference = Boolean(w.assistantReference)
  const canReview = Boolean(route && (local || model) && files.length > 0 && files.length <= 3 && !hasReference)

  function closeMenu() {
    setMenu(null)
    plus.current?.focus()
  }

  function cancelPermission() {
    setPermission(null)
    if (hasTemporary) w.setAssistantFiles(files.filter(file => !file.temporary))
  }

  useEffect(() => {
    if (open) return
    setMenu(null)
    cancelPermission()
  }, [open])

  useLayoutEffect(() => {
    if (!menu) return
    picker.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    function position() {
      const element = dock.current
      if (!element) return
      const panelTop = element.closest('aside')?.getBoundingClientRect().top ?? -52
      const available = element.getBoundingClientRect().top - Math.max(12, panelTop + 64) - 8
      element.style.setProperty('--file-menu-space', `${Math.max(100, available)}px`)
    }
    position()
    window.addEventListener('resize', position)
    return () => window.removeEventListener('resize', position)
  }, [menu, files.length, notice])

  useEffect(() => {
    if (!menu) return
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !dock.current?.contains(event.target)) setMenu(null)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [menu])

  useEffect(() => {
    if (menu !== 'docs') return
    const controller = new AbortController()
    setLibrary(null)
    setLibraryFailed(false)
    void api('/library', responses.LibrarySchema, {signal: controller.signal}).then(result => {
      if (!controller.signal.aborted) setLibrary(result.entries.filter(entry => entry.entry_type !== 'draft'))
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return
      if (error instanceof ApiError) setLibraryFailed(true)
      else throw error
    })
    return () => controller.abort()
  }, [menu, reload])

  useEffect(() => {
    setMenu(null)
    setNotice('')
  }, [w.chatId])

  useLayoutEffect(() => {
    if (!permission) return
    const element = dialog.current
    if (!element) return
    function position() {
      const anchor = dock.current?.getBoundingClientRect()
      if (!anchor || !element) return
      element.style.left = `${Math.max(12, anchor.left)}px`
      element.style.width = `${Math.min(anchor.width, window.innerWidth - 24)}px`
      const bottom = Math.max(12, Math.min(window.innerHeight - 112, window.innerHeight - anchor.bottom))
      element.style.bottom = `${bottom}px`
      element.style.maxHeight = `${window.innerHeight - bottom - 12}px`
    }
    position()
    element.showModal()
    permissionHeading.current?.focus({preventScroll: true})
    element.scrollTop = 0
    window.addEventListener('resize', position)
    return () => {
      window.removeEventListener('resize', position)
      element.close()
      permissionTrigger.current?.focus({preventScroll: true})
    }
  }, [permission])

  useEffect(() => {
    if (permission && !permissionCurrent) {
      setPermission(null)
      setNotice(copy('The message, files or chat changed. Review permission again before sending.',
        '消息、文件或对话已变更。发送前请重新核对授权。'))
    }
  }, [permission, permissionCurrent, en])

  function choose(file: LibraryFile) {
    if (locked || !reviewable(file)) return
    const selected = files.some(item => item.document_id === file.document_id && item.version === file.version)
    if (selected) {
      w.setAssistantFiles(files.filter(item => item.document_id !== file.document_id || item.version !== file.version))
      setMenu(null)
      composer.current?.focus()
      return
    }
    if (files.length >= 3) {
      setNotice(copy('Choose up to 3 files for one message.', '每条消息最多选择 3 个文件。'))
      return
    }
    w.setAssistantFiles([...files.filter(item => item.document_id !== file.document_id), {
      document_id: file.document_id, version: file.version, name: fileName(file),
    }])
    setNotice('')
    setMenu(null)
    composer.current?.focus()
  }

  function upload(file: File, save: boolean) {
    setKeep(false)
    const error = documentUploadError(file)
    if (error) {
      setNotice(error)
      return
    }
    if (!save) {
      if (locked) return
      if (files.length >= 3) {
        setNotice(copy('Choose up to 3 files for one message.', '每条消息最多选择 3 个文件。'))
        return
      }
      if (!/\.(pdf|docx)$/i.test(file.name)) {
        setNotice(copy('For review, choose a text PDF or DOCX.', '请选择文字 PDF 或 DOCX 进行审阅。'))
        return
      }
      w.setAssistantFiles([...files, {document_id: crypto.randomUUID(), version: 1, name: file.name, temporary: file}])
      setNotice('')
      setMenu(null)
      composer.current?.focus()
      return
    }
    setMenu(null)
    setNotice('')
    void uploadRecovery.upload(file)
  }

  function submit() {
    if (locked) return
    if (!files.length) {
      if (w.reviewOnly) return
      if (w.assistantDraft.trim()) onSubmit(w.assistantDraft, true)
      return
    }
    if (!canReview || !route) return
    setMenu(null)
    permissionTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : composer.current
    setPermission({key: contextKey, files: files.map(file => ({...file})),
      text: w.assistantDraft.trim() ? w.assistantDraft : local
        ? copy('Check whether text can be extracted.', '检查能否提取文字。')
        : copy('Review the selected files.', '审阅所选文件。'),
      route, provider: local ? copy('Local sample', '本地示例') : model?.provider ?? '',
      model: local ? 'fixture' : model?.model ?? '', local})
  }

  return <div className={styles.dock} ref={dock} onKeyDown={event => {
    if (event.key === 'Escape' && menu) {
      event.preventDefault()
      event.stopPropagation()
      closeMenu()
    }
  }}>
    {w.reviewOnly && !locked && <div className={styles.note}>
      <p role="status">{copy('This question is still for file review. Reattach a file or switch to regular chat.',
        '此问题仍用于文件审阅。请重新添加文件，或切换至普通对话。')}</p>
      <button type="button" className="outline-button" onClick={() => {setKeep(false); setMenu('main')}}>{copy('Reattach a file', '重新添加文件')}</button>
      <button type="button" className="outline-button" onClick={() => {w.switchToChat(); composer.current?.focus()}}>{copy('Switch to chat', '切换至普通对话')}</button>
    </div>}
    {menu && <section ref={picker} id="assistant-file-menu" className={styles.popover}
      aria-label={menu === 'docs' ? copy('My documents', '我的文档') : copy('Add a file', '添加文件')}>
      {menu === 'main' ? <>
        <button type="button" className={styles.row} disabled={locked || (!keep && files.length >= 3)} onClick={() => uploadInput.current?.click()}>
          <Upload size={18} aria-hidden/><span>{copy('Upload a file', '上传文件')}</span>
        </button>
        <button type="button" className={styles.row} disabled={locked} onClick={() => setMenu('docs')}>
          <FolderOpen size={18} aria-hidden/><span>{copy('Choose from my documents', '从我的文档选择')}</span><ChevronRight size={15} aria-hidden/>
        </button>
        <fieldset className={styles.retention}>
          <legend>{copy('For a new upload', '新上传的文件')}</legend>
          <label><input type="radio" name="wren-retention" checked={!keep} onChange={() => setKeep(false)}/>{copy('Use once', '仅使用一次')}</label>
          <label><input type="radio" name="wren-retention" checked={keep} onChange={() => setKeep(true)}/>{copy('Keep in Documents', '保留在文档库')}</label>
        </fieldset>
        <p className={styles.note}>{keep ? copy('Saves a local original immediately, even if you decline review. Backups may keep copies. Wren needs separate permission.',
          '立即保存原件到本机，即使拒绝审阅也会保留。备份可能包含副本。小渡读取文件需要单独授权。') : copy(
          'Text PDF or DOCX, up to 20 MiB each. Stays in this tab until you approve. No copy goes into Documents. Keep in Documents saves a local original immediately.',
          '仅限文字 PDF 或 DOCX，每个不超过 20 MiB。授权前文件仅留在当前标签页，不会存入文档库。选择“保留在文档库”会立即保存本机原件。')}</p>
      </> : <>
        <div className={styles.menuHeader}>
          <button type="button" className={styles.circle} onClick={() => setMenu('main')} aria-label={copy('Back', '返回')}><ChevronLeft size={17} aria-hidden/></button>
          <strong>{copy('My documents', '我的文档')}</strong>
          <button type="button" className={styles.circle} onClick={closeMenu} aria-label={copy('Close file picker', '关闭文件选择')}><X size={17} aria-hidden/></button>
        </div>
        <p className={styles.note}>{copy('Up to 3 text PDFs or DOCX, for this message only. Images and scanned PDFs are unsupported.',
          '仅用于本条消息，最多 3 个文字 PDF 或 DOCX。暂不支持图片和扫描 PDF。')}</p>
        {libraryFailed ? <div className={styles.note}>
          <p role="alert">{copy('Could not read your documents. Your selection is preserved.', '无法读取文档。已保留你的选择。')}</p>
          <button type="button" className={styles.textButton} onClick={() => setReload(value => value + 1)}>{copy('Read documents again', '重新读取文档')}</button>
        </div> : library === null ? <p className={styles.note} role="status">{copy('Reading documents…', '正在读取文档…')}</p>
          : library.length ? <div className={styles.fileList}>{library.map(file => {
            const selected = files.some(item => item.document_id === file.document_id && item.version === file.version)
            return <button type="button" key={`${file.document_id}:${file.version}`} className={styles.row}
              data-document-id={file.document_id} data-document-version={file.version} aria-pressed={selected}
              disabled={locked || !reviewable(file) || (!selected && files.length >= 3)} onClick={() => choose(file)}>
              <FileText size={18} aria-hidden/><span>{fileName(file)}<small>v{file.version} · {Math.ceil(file.size / 1024)} KB
                {!reviewable(file) && copy(' · Cannot review this format', ' · 暂不支持审阅此格式')}</small></span>
              {selected && <Check size={15} aria-hidden/>}
            </button>
          })}</div> : <p className={styles.note}>{copy('No saved files yet. Upload a file to begin.', '还没有保存的文件。请先上传文件。')}</p>}
      </>}
    </section>}
    <form className={`assistant-composer ${styles.composer}`} ref={form} onSubmit={event => {
      event.preventDefault()
      submit()
    }}>
      {files.length > 0 && <div className={styles.chips} aria-label={copy('Files for this message only', '仅用于本条消息的文件')}>
        {files.map(file => <span className={styles.chip} key={`${file.document_id}:${file.version}`}
          data-document-id={file.document_id} data-document-version={file.version}>
          <FileText size={18} aria-hidden/><span title={`${file.name} · v${file.version}`}>{file.name}</span>
          {file.temporary && <small>{copy('Use once', '仅使用一次')}</small>}
          <button type="button" disabled={locked || Boolean(permission)} onClick={() => w.setAssistantFiles(files.filter(item =>
            item.document_id !== file.document_id || item.version !== file.version))}
          aria-label={copy(`Remove ${file.name}`, `移除 ${file.name}`)}><X size={14} aria-hidden/></button>
        </span>)}
      </div>}
      <label className="sr-only" htmlFor="assistant-input">{copy('Send a message to Wren', '给小渡发送消息')}</label>
      <textarea data-paper-field id="assistant-input" ref={composer} value={w.assistantDraft}
        onChange={event => w.setAssistantDraft(event.target.value)} readOnly={approvalOpen || w.busy || w.uncertain || Boolean(permission)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault()
            form.current?.requestSubmit()
          }
        }} placeholder={copy('Ask Wren anything…', '有什么想问小渡的？')} rows={2} maxLength={20000}/>
      <div className={styles.actions}>
        <button type="button" className={`${styles.circle} ${styles.plus}`} ref={plus} disabled={locked || Boolean(permission)}
          aria-label={copy('Add a file', '添加文件')} aria-expanded={Boolean(menu)} aria-controls="assistant-file-menu"
          onClick={() => {setKeep(false); setNotice(''); setMenu(menu ? null : 'main')}}><Plus size={21} aria-hidden/></button>
        <input className={styles.fileInput} ref={uploadInput} type="file" accept={keep ? documentFormats : '.pdf,.docx'} disabled={locked}
          tabIndex={-1} aria-label={copy('Upload a file', '上传文件')} onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) upload(file, keep)
          }}/>
        <button type="submit" className={`assistant-send ${styles.circle} ${styles.send}`}
          disabled={locked || Boolean(permission) || (files.length ? !canReview : w.reviewOnly || !w.assistantDraft.trim())}
          aria-label={copy('Send message', '发送消息')}><ArrowUp size={20} aria-hidden/></button>
      </div>
    </form>
    {uploadRecovery.pending && <section className={styles.status} aria-label={copy('Upload recovery', '上传恢复')}>
      <p role="status">{copy('Local upload awaiting confirmation; no file review was requested.', '本地上传尚待确认；尚未请求文件审阅。')} {uploadRecovery.pending.name}</p>
      <p>{copy('Action ID', '操作编号')}: {uploadRecovery.pending.id}</p>
      {w.error && <p role="alert">{w.error}</p>}
      <button type="button" className={styles.textButton} disabled={w.busy || uploading} onClick={()=>void w.refresh()}>{copy('Check saved documents', '检查已保存文档')}</button>
      {uploadRecovery.retryAvailable ? <button type="button" className={styles.textButton} disabled={w.busy || uploading} onClick={()=>void uploadRecovery.retry()}>{copy('Recover this upload', '恢复本次上传')}</button>
        : <label>{copy('Reselect the same file to recover the same action', '重新选择同一文件以恢复同一操作')}<input type="file" accept={documentFormats} disabled={w.busy || uploading || w.uncertain} onChange={event=>{
          const file=event.target.files?.[0]
          event.target.value=''
          if(file)upload(file, true)
        }}/></label>}
      <button type="button" className={styles.textButton} disabled={w.busy || uploading || (w.uncertain && !uploadRecovery.retryAvailable)} onClick={uploadRecovery.leave}>{copy('Keep saved files and end this recovery', '保留已保存文件并结束此次恢复')}</button>
      <p>{copy('Recovery uses the same action ID and file bytes to avoid another document. Your original stays local, including after a declined review.', '恢复会使用相同操作编号和文件内容，避免新增文档。即使拒绝审阅，原件也仍保留在本机。')}</p>
    </section>}
    {uploading && <p className={styles.status} role="status">{copy('Saving in your local Documents library…', '正在保存到本机文档库…')}</p>}
    {notice && <p className={styles.status} role="status">{notice}</p>}
    {files.length > 0 && <p className={styles.status}>{hasTemporary ? copy(
      'Use once files are released after review, cancellation or interruption. Saved originals stay in Documents.',
      '一次性文件在审阅结束、取消或中断后释放。已保存的原件仍留在文档库中。') : copy('Removing a selection keeps the original in local Documents. Review delivery, if attempted, is shown in the conversation.', '移除选择不会删除本机文档库中的原件。如已尝试审阅，请查看对话中的发送状态。')}</p>}
    {files.length > 0 && hasReference && <p className={styles.status} role="status">{copy(
      'Remove the catalogue reference above before reviewing files. File review uses only your question and selected file text.',
      '审阅文件前请先移除上方的目录参考。文件审阅仅使用你的问题和已选文件的文字。')}</p>}
    {files.length > 0 && !local && !model && <p className={styles.status} role="status">{copy(
      'Read the exact provider and model before granting file permission. Your files remain selected.',
      '请先读取确切的服务商和模型，再授权文件处理。已保留所选文件。')}</p>}
    {permission && <dialog ref={dialog} className={styles.permission} aria-labelledby="assistant-file-permission-title"
      onCancel={event => {event.preventDefault(); cancelPermission()}} onKeyDown={event => event.stopPropagation()}>
      <h3 ref={permissionHeading} tabIndex={-1} id="assistant-file-permission-title">{permission.local
        ? copy('Test text extraction on this device?', '允许在本机测试文字提取吗？')
        : copy('Let Wren read these files?', '允许小渡读取这些文件？')}</h3>
      {permission.local && <p>{copy(
        'The offline demo only checks whether it can extract text. It cannot review the content or answer your question. Nothing goes to the cloud.',
        '离线体验只能检查能否提取文字，无法审阅内容或回答你的问题。不会向云端发送任何内容。')}</p>}
      <p>{copy('Only for this message. Your application documents stay unchanged.', '仅用于本条消息。申请中的文档保持不变。')}</p>
      <ul className={styles.receipt}>{permission.files.map(file => <li key={`${file.document_id}:${file.version}`}>
        <FileText size={16} aria-hidden/><span>{file.name} · v{file.version}{file.temporary && copy(' · Use once', ' · 仅使用一次')}</span>
      </li>)}</ul>
      <dl className={styles.details}>
        {!permission.local && <>
          <dt>{copy('Provider', '服务商')}</dt><dd>{permission.provider}</dd>
          <dt>{copy('Model', '模型')}</dt><dd>{permission.model}</dd>
        </>}
        <dt>{permission.local ? copy('Message', '消息') : copy('Purpose', '用途')}</dt>
        <dd>{permission.text.length <= 180 ? permission.text : <details className={styles.question}>
          <summary>{permission.local ? copy('Show full message', '查看完整消息') : copy('Review selected files · show full question', '审阅所选文件 · 查看完整问题')}</summary>
          <p tabIndex={0}>{permission.text.trim()}</p>
        </details>}</dd>
      </dl>
      {!permission.local && <>
          <p>{copy('Only extracted text and this question are sent. Filenames and original files are not sent. Conversation cloud permission is separate.',
            '仅发送提取的文字和本次问题，不发送文件名或原件。对话的云端授权单独处理。')}</p>
          <p>{copy('One review. Lumio won’t retry. The provider may retry the connection during that request.',
            '仅审阅一次。Lumio 不会重试，服务商可能在该次请求中重试连接。')}</p>
        </>}
      {hasTemporary && <p>{copy('Going back drops one-use files. After approval, temporary copies are released when the request ends. If interrupted, check the receipt before attaching again.',
        '返回会移除一次性文件。授权后，请求结束时会释放临时副本。若中断，请在重新添加文件前核对回执。')}</p>}
      {permission.local ? <p>{copy(
        'Your message and the result stay in this chat. Saved originals and your permission record stay on this device. Backups may retain copies.',
        '消息和检查结果保留在本对话中。已保存的原件和授权记录保留在本机，备份也可能保留副本。')}</p> : <>
      <p>{copy('Your question and reply stay in this chat. Saved originals and consent records stay local. Backups may retain copies. Closing or stopping cannot recall text already sent. This grants no access for later messages.',
        '问题和回复保存在本对话中。已保存的原件和授权记录保留在本机，备份也可能保留副本。关闭或停止无法收回已经发送的文字。此授权不适用于后续消息。')}</p>
      <p>{copy('This review uses only your current question and the selected file text. Earlier messages and the selected application are not included.',
        '此次审阅仅使用当前问题和所选文件的文字，不包含历史消息或已选申请的信息。')}</p>
      </>}
      <div className={styles.confirmActions}>
        <button type="button" className={styles.textButton} onClick={cancelPermission}>{copy('Go back', '返回')}</button>
        <button type="button" className={styles.allow} disabled={locked || !permissionCurrent} onClick={() => {
          if (locked || !permissionCurrent) return
          setPermission(null)
          w.sendFileReview(permission.text, permission.route)
        }}>{copy('Allow once', '允许一次')}</button>
      </div>
    </dialog>}
  </div>
}
