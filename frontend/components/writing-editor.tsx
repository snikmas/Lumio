'use client'

import {currentLanguage, t} from '../lib/language'
import {useEffect, useId, useLayoutEffect, useRef, useState, type ClipboardEvent} from 'react'
import {Bold, Heading1, Heading2, Italic, List, ListOrdered, Pilcrow, Redo2, Undo2} from 'lucide-react'
import {
  pastedWritingHtml, readWritingEditor, renderWriting, writingContent,
  type SavedWritingContent, type WritingContent, type WritingSnapshot,
} from '@/lib/writing-content'
import styles from './writing-workspace.module.css'

const commands = [
  {id: 'paragraph', command: 'formatBlock', value: 'p', title: '正文', icon: Pilcrow},
  {id: 'heading1', command: 'formatBlock', value: 'h1', title: '一级标题', icon: Heading1},
  {id: 'heading2', command: 'formatBlock', value: 'h2', title: '二级标题', icon: Heading2},
  {id: 'bold', command: 'bold', title: '加粗', icon: Bold, shortcut: 'Control+B Meta+B'},
  {id: 'italic', command: 'italic', title: '斜体', icon: Italic, shortcut: 'Control+I Meta+I'},
  {id: 'bullet', command: 'insertUnorderedList', title: '项目列表', icon: List},
  {id: 'ordered', command: 'insertOrderedList', title: '编号列表', icon: ListOrdered},
  {id: 'undo', command: 'undo', title: '撤销', icon: Undo2, shortcut: 'Control+Z Meta+Z'},
  {id: 'redo', command: 'redo', title: '重做', icon: Redo2, shortcut: 'Control+Shift+Z Meta+Shift+Z'},
] as const
type Command = typeof commands[number]
type Toolbar = {active: string[]; canUndo: boolean; canRedo: boolean}

function FormatButton({item, pressed, disabled, onFormat, hoverUntil}: {
  item: Command; pressed: boolean | undefined; disabled: boolean
  onFormat: (item: Command) => void; hoverUntil: {current: number}
}) {
  const id = useId()
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [visible, setVisible] = useState(false)
  const [mac, setMac] = useState(false)
  useEffect(() => {
    setMac(/Mac|iPhone|iPad/.test(navigator.platform))
    return () => {if (timer.current) clearTimeout(timer.current)}
  }, [])
  function hide() {
    if(timer.current)clearTimeout(timer.current)
    if(visible)hoverUntil.current=Date.now()+800
    setVisible(false)
  }
  const key = 'shortcut' in item ? `${mac ? '⌘' : 'Ctrl+'}${item.id === 'redo' ? 'Shift+' : ''}${item.id === 'bold' ? 'B' : item.id === 'italic' ? 'I' : 'Z'}` : ''
  return <span className={styles.formatControl}
    onPointerEnter={event => {if(!disabled && event.pointerType==='mouse')timer.current=setTimeout(()=>setVisible(true),Date.now()<hoverUntil.current?0:450)}}
    onPointerLeave={hide}>
    <button type="button" aria-label={t(item.title)} aria-describedby={visible ? id : undefined}
      aria-keyshortcuts={'shortcut' in item ? item.shortcut : undefined} aria-pressed={pressed} disabled={disabled}
      onFocus={()=>setVisible(true)} onBlur={hide}
      onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();hide()}}}
      onMouseDown={event=>event.preventDefault()} onClick={()=>{hide();onFormat(item)}}>
      <item.icon size={18} aria-hidden="true"/>
    </button>
    {visible && <span className={styles.formatHint} role="tooltip" id={id}>{t(item.title)}{key && <kbd>{key}</kbd>}</span>}
  </span>
}

export function WritingEditor({initial, readOnly, onChange, onComposingChange}: {
  initial: WritingContent
  readOnly: boolean
  onChange: (value: WritingSnapshot) => void
  onComposingChange: (composing: boolean) => void
}) {
  const editor = useRef<HTMLDivElement>(null)
  const hoverUntil = useRef(0)
  const selection = useRef<Range | null>(null)
  const composing = useRef(false)
  const [toolbar, setToolbar] = useState<Toolbar>({active: [], canUndo: false, canRedo: false})
  const [emptyBody, setEmptyBody] = useState(true)

  useLayoutEffect(() => {
    if (editor.current) {
      renderWriting(editor.current, initial, true)
      setEmptyBody(!readWritingEditor(editor.current).text.trim())
    }
    selection.current = null
  }, [initial])

  function readSelection() {
    const target = editor.current
    const cursor = document.getSelection()
    if (!target || document.activeElement !== target || !cursor?.rangeCount || !target.contains(cursor.anchorNode) || !target.contains(cursor.focusNode)) return
    selection.current = cursor.getRangeAt(0).cloneRange()
    const parent = cursor.anchorNode instanceof Element ? cursor.anchorNode : cursor.anchorNode?.parentElement
    const block = parent?.closest('h1,h2,p,li')
    const active = [
      block?.localName === 'h1' ? 'heading1' : block?.localName === 'h2' ? 'heading2' : block?.localName === 'li' ? '' : 'paragraph',
      ...(document.queryCommandState('bold') ? ['bold'] : []),
      ...(document.queryCommandState('italic') ? ['italic'] : []),
      ...(document.queryCommandState('insertUnorderedList') ? ['bullet'] : []),
      ...(document.queryCommandState('insertOrderedList') ? ['ordered'] : []),
    ]
    const canUndo = document.queryCommandEnabled('undo')
    const canRedo = document.queryCommandEnabled('redo')
    setToolbar(previous => previous.canUndo === canUndo && previous.canRedo === canRedo && previous.active.join() === active.join()
      ? previous : {active, canUndo, canRedo})
  }

  useLayoutEffect(() => {
    document.addEventListener('selectionchange', readSelection)
    return () => document.removeEventListener('selectionchange', readSelection)
  }, [])

  function publish() {
    if (!editor.current || composing.current) return
    const snapshot = readWritingEditor(editor.current)
    setEmptyBody(!snapshot.text.trim())
    onChange(snapshot)
    readSelection()
  }

  function format(item: Command) {
    if (readOnly || composing.current || !editor.current) return
    const target = editor.current
    target.focus()
    const active = document.getSelection()
    const saved = selection.current
    if (active) {
      const range = saved && target.contains(saved.commonAncestorContainer) ? saved : document.createRange()
      if (range !== saved) {
        range.selectNodeContents(target)
        range.collapse(false)
      }
      active.removeAllRanges()
      active.addRange(range)
    }
    // Native editing commands keep the same undo stack as typing and input method edits.
    document.execCommand(item.command, false, 'value' in item ? item.value : undefined)
    publish()
  }

  function paste(event: ClipboardEvent<HTMLDivElement>) {
    event.preventDefault()
    if (readOnly || composing.current) return
    const html = pastedWritingHtml(event.clipboardData)
    if (html) document.execCommand('insertHTML', false, html)
    publish()
  }

  return <>
    <div className={styles.toolbar} role="group" aria-label={t("文稿格式")}>
      <label className={styles.paragraphStyle}>
        <span className={styles.titleLabel}>{currentLanguage()==='en' ? 'Paragraph style' : '段落样式'}</span>
        <select aria-label={currentLanguage()==='en' ? 'Paragraph style' : '段落样式'} disabled={readOnly}
          value={toolbar.active.includes('heading1') ? 'heading1' : toolbar.active.includes('heading2') ? 'heading2' : 'paragraph'}
          onChange={event => {const command=commands.find(item=>item.id===event.target.value);if(command)format(command)}}>
          {commands.slice(0,3).map(item=><option key={item.id} value={item.id}>{t(item.title)}</option>)}
        </select>
      </label>
      {[commands.slice(3,5), commands.slice(5,7), commands.slice(7)].map((group,index)=><span key={index} className={styles.formatGroup}
        role="group" aria-label={currentLanguage()==='en' ? ['Text emphasis','Lists','Edit history'][index] : ['文字强调','列表','编辑历史'][index]}>
        {group.map(item => <FormatButton key={item.id} item={item} hoverUntil={hoverUntil} onFormat={format}
          pressed={item.id==='undo'||item.id==='redo' ? undefined : toolbar.active.includes(item.id)}
          disabled={readOnly || (item.id==='undo'&&!toolbar.canUndo) || (item.id==='redo'&&!toolbar.canRedo)}/>)}
      </span>)}
    </div>
    <div className={styles.bodyLabel} id="writing-body-label">{t("正文")}</div>
    <div className={styles.editorBody}>
    {emptyBody && <span className={styles.bodyPlaceholder} aria-hidden="true">{currentLanguage()==='en' ? 'Write your first sentence, or paste a draft…' : '写下第一句话，或粘贴已有文稿…'}</span>}
    <div className={styles.paperBody} ref={editor}
      role="textbox" aria-label={t("文稿内容")} aria-describedby="writing-body-label" aria-multiline="true" aria-readonly={readOnly}
      contentEditable={!readOnly} suppressContentEditableWarning tabIndex={0} spellCheck={false}
      onFocus={() => {document.execCommand('defaultParagraphSeparator', false, 'p'); readSelection()}}
      onInput={publish} onPaste={paste} onDrop={event => event.preventDefault()}
      onCompositionStart={() => {composing.current = true; setEmptyBody(false); onComposingChange(true)}}
      onCompositionEnd={() => {composing.current = false; publish(); onComposingChange(false)}} />
    </div>
  </>
}

export function WritingPreview({saved}: {saved: SavedWritingContent}) {
  const preview = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (preview.current) renderWriting(preview.current, writingContent(saved))
  }, [saved])
  return <div ref={preview} className={styles.previewBody} />
}
