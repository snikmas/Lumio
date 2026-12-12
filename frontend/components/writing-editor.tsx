'use client'

import {t} from '../lib/language'
import {useLayoutEffect, useRef, useState, type ClipboardEvent} from 'react'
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

export function WritingEditor({initial, readOnly, onChange, onComposingChange}: {
  initial: WritingContent
  readOnly: boolean
  onChange: (value: WritingSnapshot) => void
  onComposingChange: (composing: boolean) => void
}) {
  const editor = useRef<HTMLDivElement>(null)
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
      {commands.map(item => {
        const isHistory = item.id === 'undo' || item.id === 'redo'
        return <button type="button" key={item.id} aria-label={t(item.title)} title={t(item.title)}
          aria-keyshortcuts={'shortcut' in item ? item.shortcut : undefined}
          aria-pressed={isHistory ? undefined : toolbar.active.includes(item.id)}
          disabled={readOnly || (item.id === 'undo' && !toolbar.canUndo) || (item.id === 'redo' && !toolbar.canRedo)}
          onMouseDown={event => event.preventDefault()} onClick={() => format(item)}>
          <item.icon size={18} aria-hidden="true" />
        </button>
      })}
    </div>
    <div className={styles.bodyLabel} id="writing-body-label">{t("正文")}</div>
    <div className={styles.editorBody}>
    {emptyBody && <span className={styles.bodyPlaceholder} aria-hidden="true">{t("点击这里开始写作，或粘贴已有正文…")}</span>}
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
