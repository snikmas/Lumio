'use client'

import {localizedLabels} from './language'
import {useCallback, useEffect, useRef, useState, type FocusEvent} from 'react'
import type {PortalReviewReference} from './workspace-api'

export type WorkspacePage = '首页' | '探索' | '收藏' | '申请' | '我的资料' | '文档' | '写作' | '指南' | '设置' | '审阅'
export type ApplicationTab = 'records' | 'plan'
export type WritingLeaveIntent = {discardUnsent: boolean}
export type OpenApplication = (tab: ApplicationTab, applicationId?: string) => void

export type ApplicationForm = 'deadline' | 'inquiry'
export type ApplicationFocus = {kind: ApplicationForm} | {kind: 'requirements'} | {kind: 'ongoing'} | {kind: 'acknowledgement'} | {kind: 'requirement'; id: string} | {kind:'portal_review'; reference:PortalReviewReference}
type EditablePage = '我的资料' | '写作' | '设置'
export type WorkspaceDestination = {applicationTab?: ApplicationTab; applicationId?: string | null; draftId?: string | null; applicationFocus?: ApplicationFocus}
type EditorSelection =
  | {kind: 'text'; start: number; end: number; direction: 'forward' | 'backward' | 'none'}
  | {kind: 'rich'; anchorNode: Node; anchorOffset: number; focusNode: Node; focusOffset: number}

const emptyDrafts: Record<EditablePage, boolean> = {'我的资料': false, '写作': false, '设置': false}
const discardPrompt: Record<EditablePage, string> = localizedLabels({
  '我的资料': '资料还有未保存的编辑。放弃本次编辑并离开？',
  '设置': '默认模型还有未保存的更改。放弃更改并离开？',
  '写作': '这份文稿还有未保存的编辑。放弃本次编辑并离开？',
})

function editablePage(page: WorkspacePage): page is EditablePage {
  return page === '我的资料' || page === '写作' || page === '设置'
}

function textEditor(control: HTMLElement): control is HTMLInputElement | HTMLTextAreaElement {
  return control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement
}

const pagePaths: Record<WorkspacePage, string> = {
  '首页': '', '探索': 'explore', '收藏': 'saved', '申请': 'applications', '我的资料': 'profile',
  '文档': 'documents', '写作': 'writing', '审阅':'review', '指南': 'guide', '设置': 'settings',
}
type Location = {page: WorkspacePage; tab: ApplicationTab; record: string | null; focus?: ApplicationFocus}
const home: Location = {page: '首页', tab: 'records', record: null}
const recordId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i

function readLocation(): Location {
  const [path, section, id, focus, requirement, version, revision] = window.location.hash.slice(1).split('/')
  const page = (Object.keys(pagePaths) as WorkspacePage[]).find(key => pagePaths[key] === path) ?? '首页'
  if (page === '申请') {
    const tab = section === 'plan' ? 'plan' : 'records'
    const record = recordId.test(id || '') ? id.toLowerCase() : null
    if (tab === 'records' && !record && id === 'ongoing') return {page, tab, record, focus: {kind: 'ongoing'}}
    if (tab === 'records' && record && (focus === 'acknowledgement' || focus === 'requirements' || focus === 'deadline' || focus === 'inquiry')) return {page, tab, record, focus: {kind: focus}}
    if (tab === 'records' && record && focus === 'requirement' && requirement) {
      try { return {page, tab, record, focus: {kind: focus, id: decodeURIComponent(requirement)}} } catch {}
    }
    if (tab === 'records' && record && focus === 'portal_review'
      && (requirement === 'none' || recordId.test(requirement || ''))
      && /^[1-9]\d*$/.test(version || '') && /^[1-9]\d*$/.test(revision || '')
      && Number.isSafeInteger(Number(version)) && Number.isSafeInteger(Number(revision))) {
      return {page, tab, record, focus:{kind:'portal_review', reference:{
        application_id:record, package_id:requirement==='none'?null:requirement,
        application_version:Number(version), preparation_revision:Number(revision),
      }}}
    }
    return {page, tab, record}
  }
  return {page, tab: 'records', record: page === '写作' && recordId.test(section || '') ? section.toLowerCase() : null}
}

function locationUrl(location: Location) {
  const parts = [pagePaths[location.page]]
  if (location.page === '申请') parts.push(location.tab)
  if (location.record) parts.push(location.record)
  if (location.focus) {
    parts.push(location.focus.kind)
    if (location.focus.kind === 'requirement') parts.push(encodeURIComponent(location.focus.id))
    if (location.focus.kind === 'portal_review') {
      const reference=location.focus.reference
      parts.push(reference.package_id??'none',String(reference.application_version),String(reference.preparation_revision))
    }
  }
  // Local fragments keep applicant record identifiers out of HTTP requests.
  return window.location.pathname + window.location.search + (parts[0] ? '#' + parts.join('/') : '')
}

export function useWorkspaceNavigation(applicationId: string | null, selectApplication: (id: string | null) => void) {
  const [page, setPage] = useState<WorkspacePage>('首页')
  const [applicationTab, setApplicationTab] = useState<ApplicationTab>('records')
  const [applicationFocus, setApplicationFocus] = useState<ApplicationFocus>()
  const [writingDraftId, setWritingDraftId] = useState<string | null>(null)
  const lastWritingDraft = useRef<string | null>(null)
  const [writingEntry, setWritingEntry] = useState(0)
  const writingLeaveIntent = useRef<WritingLeaveIntent>({discardUnsent: false})
  const location = useRef<Location>(home)
  const index = useRef(0)
  const [drafts, setDrafts] = useState(emptyDrafts)
  const editorControl = useRef<HTMLElement>(null)
  const editorSelection = useRef<EditorSelection>(null)
  const dirty = editablePage(page) && drafts[page]

  const onProfileDirtyChange = useCallback((dirty: boolean) => {
    setDrafts(current => current['我的资料'] === dirty ? current : {...current, '我的资料': dirty})
  }, [])
  const onSettingsDirtyChange = useCallback((dirty: boolean) => {
    setDrafts(current => current['设置'] === dirty ? current : {...current, '设置': dirty})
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

  function applyLocation(next: Location, initial = false) {
    const previous = location.current
    location.current = next
    if (previous.page !== next.page || previous.record !== next.record) {
      editorControl.current = null
      editorSelection.current = null
      if (editablePage(previous.page)) setDrafts(current => ({...current, [previous.page]: false}))
    }
    if (next.page === '申请') {
      setApplicationTab(next.tab)
      setApplicationFocus(next.focus)
      if (initial || next.record !== applicationId) selectApplication(next.record)
    }
    if (next.page === '写作') {
      lastWritingDraft.current = next.record
      if (previous.page !== '写作' || previous.record !== next.record) writingLeaveIntent.current = {discardUnsent: false}
      setWritingDraftId(next.record)
      if (previous.page === '写作' && previous.record !== next.record) setWritingEntry(value => value + 1)
    }
    setPage(next.page)
  }

  function canNavigate(next: Location) {
    const current = location.current
    const leavingEditor = current.page !== next.page || (current.page === '写作' && current.record !== next.record)
    if (!leavingEditor || !dirty || !editablePage(current.page)) return true
    const accepted = window.confirm(discardPrompt[current.page])
    if (accepted && current.page === '写作') writingLeaveIntent.current.discardUnsent = true
    return accepted
  }

  const handlers = useRef({applyLocation, canNavigate})
  handlers.current = {applyLocation, canNavigate}
  useEffect(() => {
    const draft: unknown = window.history.state?.lumioDraft
    if (typeof draft === 'string' && recordId.test(draft)) lastWritingDraft.current = draft
    index.current = window.history.state?.lumioIndex ?? 0
    window.history.replaceState({...window.history.state, lumioIndex: index.current}, '')
    handlers.current.applyLocation(readLocation(), true)
    function restore() {
      const next = readLocation()
      const targetIndex = window.history.state?.lumioIndex
      if (!handlers.current.canNavigate(next)) {
        if (typeof targetIndex === 'number' && targetIndex !== index.current) {
          window.history.go(index.current - targetIndex)
        } else {
          window.history.replaceState({...window.history.state, lumioIndex: index.current}, '', locationUrl(location.current))
        }
        restoreEditorFocus()
        return
      }
      index.current = typeof targetIndex === 'number' ? targetIndex : index.current
      const focused = document.activeElement
      handlers.current.applyLocation(next)
      requestAnimationFrame(() => {
        // History can unmount the focused editor. Keep keyboard traversal in
        // the destination instead of restarting at the sidebar's first item.
        if (focused && !focused.isConnected && document.activeElement === document.body) {
          document.querySelector<HTMLElement>('main')?.focus({preventScroll: true})
        }
      })
    }
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [restoreEditorFocus])

  function writeHistory(next: Location, replace: boolean) {
    const url = locationUrl(next)
    if (window.location.pathname + window.location.search + window.location.hash === url) return
    // Opening catalogue details also advances the shared browser history.
    index.current = (window.history.state?.lumioIndex ?? index.current) + (replace ? 0 : 1)
    const state = {...window.history.state, lumioIndex: index.current,
      lumioDraft: next.page === '写作' ? next.record : lastWritingDraft.current, catalogueParent: null, cataloguePreparing: null}
    if (replace) window.history.replaceState(state, '', url)
    else window.history.pushState(state, '', url)
  }

  const previousApplication = useRef(applicationId)
  useEffect(() => {
    if (previousApplication.current === applicationId) return
    previousApplication.current = applicationId
    // The server can clear a missing record, or the assistant can select a
    // saved result. Keep the open application URL in sync in both cases.
    if (location.current.page !== '申请' || location.current.record === applicationId) return
    if (location.current.focus?.kind === 'ongoing') return
    const next = {...location.current, record: applicationId, focus: undefined}
    setApplicationFocus(undefined)
    writeHistory(next, true)
    location.current = next
  }, [applicationId])

  function navigate(next: WorkspacePage, destination?: WorkspaceDestination) {
    const record = next === '申请'
      ? destination?.applicationId === undefined ? applicationId : destination.applicationId
      : next === '写作' ? destination?.draftId === undefined ? lastWritingDraft.current : destination.draftId : null
    const target: Location = {page: next, tab: next === '申请' ? destination?.applicationTab ?? applicationTab : 'records', record, focus: next === '申请' ? destination?.applicationFocus : undefined}
    if (!canNavigate(target)) return false
    writeHistory(target, false)
    applyLocation(target)
    return true
  }

  // The editor has already loaded or saved this record. Updating its URL must
  // not reopen the editor and overwrite text typed during a pending save.
  function rememberWritingDraft(record: string | null, replace = false) {
    if (location.current.page !== '写作' || location.current.record === record) return
    lastWritingDraft.current = record
    const next = {...location.current, record}
    writeHistory(next, replace)
    location.current = next
  }

  return {page, applicationTab, applicationFocus, writingDraftId, writingEntry, writingLeaveIntent: writingLeaveIntent.current, rememberWritingDraft, navigate, rememberEditorControl, rememberEditorSelection, restoreEditorFocus, onProfileDirtyChange, onWritingDirtyChange, onSettingsDirtyChange}
}
