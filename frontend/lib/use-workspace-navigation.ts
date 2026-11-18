'use client'

import {useCallback, useEffect, useRef, useState, type FocusEvent} from 'react'

export type WorkspacePage = '首页' | '探索' | '收藏' | '申请' | '我的资料' | '文档' | '写作' | '指南' | '设置'
export type ApplicationTab = 'records' | 'plan'
export type OpenApplication = (tab: ApplicationTab, applicationId?: string) => void

type EditablePage = '我的资料' | '写作'
export type WorkspaceDestination = {applicationTab?: ApplicationTab; applicationId?: string; draftId?: string}
type EditorSelection =
  | {kind: 'text'; start: number; end: number; direction: 'forward' | 'backward' | 'none'}
  | {kind: 'rich'; anchorNode: Node; anchorOffset: number; focusNode: Node; focusOffset: number}

const emptyDrafts: Record<EditablePage, boolean> = {'我的资料': false, '写作': false}
const discardPrompt: Record<EditablePage, string> = {
  '我的资料': '资料还有未保存的编辑。放弃本次编辑并离开？',
  '写作': '这份文稿还有未保存的编辑。放弃本次编辑并离开？',
}

function editablePage(page: WorkspacePage): page is EditablePage {
  return page === '我的资料' || page === '写作'
}

function textEditor(control: HTMLElement): control is HTMLInputElement | HTMLTextAreaElement {
  return control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement
}

export function useWorkspaceNavigation(applicationId: string | null, selectApplication: (id: string) => void) {
  const [page, setPage] = useState<WorkspacePage>('首页')
  const [applicationTab, setApplicationTab] = useState<ApplicationTab>('records')
  const [writingDraftId, setWritingDraftId] = useState<string | null>(null)
  const [drafts, setDrafts] = useState(emptyDrafts)
  const editorControl = useRef<HTMLElement>(null)
  const editorSelection = useRef<EditorSelection>(null)
  const dirty = editablePage(page) && drafts[page]

  const onProfileDirtyChange = useCallback((dirty: boolean) => {
    setDrafts(current => current['我的资料'] === dirty ? current : {...current, '我的资料': dirty})
  }, [])
  const onWritingDirtyChange = useCallback((dirty: boolean) => {
    setDrafts(current => current['写作'] === dirty ? current : {...current, '写作': dirty})
  }, [])

  useEffect(() => {
    if (!dirty) return
    function preventLoss(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', preventLoss)
    return () => window.removeEventListener('beforeunload', preventLoss)
  }, [dirty])

  function rememberEditorControl(event: FocusEvent<HTMLElement>) {
    if (!editablePage(page) || !(event.target instanceof HTMLElement)) return
    const control = event.target.closest<HTMLElement>('input, textarea, select, [contenteditable="true"]')
    if (!control || control === editorControl.current) return
    editorControl.current = control
    editorSelection.current = null
  }

  function rememberEditorSelection() {
    const control = editorControl.current
    if (!control) return
    if (textEditor(control)) {
      const {selectionStart: start, selectionEnd: end, selectionDirection} = control
      if (start !== null && end !== null) {
        editorSelection.current = {kind: 'text', start, end, direction: selectionDirection ?? 'none'}
      }
      return
    }
    if (!control.isContentEditable) return
    const selection = document.getSelection()
    if (!selection?.anchorNode || !selection.focusNode) return
    const {anchorNode, anchorOffset, focusNode, focusOffset} = selection
    if (control.contains(anchorNode) && control.contains(focusNode)) {
      editorSelection.current = {kind: 'rich', anchorNode, anchorOffset, focusNode, focusOffset}
    }
  }

  const restoreEditorFocus = useCallback(() => {
    const control = editorControl.current
    if (!control?.isConnected || control.closest('[inert]')) return false
    control.focus({preventScroll: true})
    const selection = editorSelection.current
    if (selection?.kind === 'text' && textEditor(control) && control.selectionStart !== null) {
      control.setSelectionRange(selection.start, selection.end, selection.direction)
    } else if (selection?.kind === 'rich' && control.contains(selection.anchorNode) && control.contains(selection.focusNode)) {
      const {anchorNode, anchorOffset, focusNode, focusOffset} = selection
      const maxOffset = (node: Node) => node.nodeValue?.length ?? node.childNodes.length
      document.getSelection()?.setBaseAndExtent(anchorNode, Math.min(anchorOffset, maxOffset(anchorNode)), focusNode, Math.min(focusOffset, maxOffset(focusNode)))
    }
    return document.activeElement === control
  }, [])

  function navigate(next: WorkspacePage, destination?: WorkspaceDestination) {
    if (next !== page && editablePage(page) && dirty && !window.confirm(discardPrompt[page])) return false

    if (next !== page) {
      editorControl.current = null
      editorSelection.current = null
      if (editablePage(page)) setDrafts(current => ({...current, [page]: false}))
      if (next === '写作') setWritingDraftId(destination?.draftId ?? null)
      setPage(next)
    }
    if (next === '申请') {
      if (destination?.applicationTab) setApplicationTab(destination.applicationTab)
      const id = destination?.applicationId
      if (id && id !== applicationId) selectApplication(id)
    }
    return true
  }

  return {page, applicationTab, setApplicationTab, writingDraftId, navigate, rememberEditorControl, rememberEditorSelection, restoreEditorFocus, onProfileDirtyChange, onWritingDirtyChange}
}
