'use client'

import * as responses from './response-schemas'
import {currentLanguage, t} from './language'
import {useCallback, useEffect, useRef, useState, useSyncExternalStore} from 'react'
import type {Workspace} from './use-workspace'
import {api, json} from './workspace-api'
import {normalizeOpportunity, normalizeSaved, type Opportunity, type SavedItem} from './catalogue'

type UndoReceipt = responses.ResponseOf<typeof responses.BookmarkUndoSchema>
type RemovedBookmark = UndoReceipt & Pick<Opportunity, 'name_en' | 'name_zh'> & {opportunity_id: string; label: string}
const noRemovedBookmarks: RemovedBookmark[] = []
let pendingUndo: RemovedBookmark[] = noRemovedBookmarks
const undoStorageKey = 'lumio-bookmark-undo'
const undoIdentity = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
let undoRestored = false
function undoSnapshot() {
  if (!undoRestored && typeof window !== 'undefined') {
    undoRestored = true
    try {
      const stored: unknown = JSON.parse(window.sessionStorage.getItem(undoStorageKey) ?? '[]')
      if (Array.isArray(stored)) pendingUndo = stored.flatMap((value: unknown) => {
        if (!value || typeof value !== 'object') return []
        const item = value as Record<string, unknown>
        if (typeof item.opportunity_id !== 'string' || !undoIdentity.test(item.opportunity_id)
          || typeof item.undo_id !== 'string' || !undoIdentity.test(item.undo_id)
          || typeof item.label !== 'string' || !item.label.trim() || item.label.length > 500
          || typeof item.undo_expires_at !== 'string' || !Number.isFinite(Date.parse(item.undo_expires_at))
          || Date.parse(item.undo_expires_at) <= Date.now()) return []
        return [{opportunity_id: item.opportunity_id, label: item.label, undo_id: item.undo_id, undo_expires_at: item.undo_expires_at,
          name_en: typeof item.name_en === 'string' ? item.name_en : null,
          name_zh: typeof item.name_zh === 'string' ? item.name_zh : null}]
      })
    } catch { /* Keep the current tab usable when browser storage is unavailable. */ }
  }
  return pendingUndo
}
const undoListeners = new Set<() => void>()
const subscribeUndo = (listener: () => void) => {undoListeners.add(listener); return () => {undoListeners.delete(listener)}}
function replaceUndo(value: RemovedBookmark | null, id?: string) {
  pendingUndo = value ? [...pendingUndo.filter(item => item.opportunity_id !== value.opportunity_id), value]
    : pendingUndo.filter(item => item.opportunity_id !== id && Date.parse(item.undo_expires_at) > Date.now())
  try {window.sessionStorage.setItem(undoStorageKey, JSON.stringify(pendingUndo))} catch { /* In-memory Undo remains available. */ }
  undoListeners.forEach(listener => listener())
}

export const SOURCE_STATUS_REFRESH_MS = 30_000

async function readCatalogue() {
  const catalogue = await api('/catalogue?limit=100', responses.CatalogueSchema)
  let offset = catalogue.next_offset
  while (offset != null) {
    const page = await api(`/catalogue?limit=100&offset=${offset}`, responses.CatalogueSchema)
    if (page.next_offset != null && page.next_offset <= offset) throw new Error(t("目录分页异常。"))
    catalogue.entries.push(...page.entries)
    Object.assign(catalogue.preparation_by_id, page.preparation_by_id)
    offset = page.next_offset
  }
  return {...catalogue, entries: catalogue.entries.map(normalizeOpportunity)}
}

async function readContext() {
  const [catalogue, universities] = await Promise.all([readCatalogue(), api('/catalogue/universities', responses.UniversityListSchema)])
  return {catalogue, universities}
}

const readSavedOpportunities = async () => (await api('/saved', responses.SavedItemListSchema)).map(normalizeSaved)

export function useCatalogueRead<T>(read: () => Promise<T>, {refreshInterval, revisionKey}: {
  refreshInterval?: number
  revisionKey?: string
} = {}) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(true)
  const [readRevision, setReadRevision] = useState(revisionKey)
  const sequence = useRef(0)
  const active = useRef(false)

  const load = useCallback(async () => {
    if (!active.current) return
    const request = ++sequence.current
    setLoading(true)
    setError(false)
    try {
      const result = await read()
      if (request === sequence.current) setData(result)
    } catch {
      if (request === sequence.current) setError(true)
    } finally {
      if (request === sequence.current) setLoading(false)
    }
  }, [read])

  useEffect(() => {
    active.current = true
    setReadRevision(revisionKey)
    void load()
    window.addEventListener('focus', load)
    const loadVisible = () => {if (document.visibilityState === 'visible') void load()}
    const timer = refreshInterval ? window.setInterval(loadVisible, refreshInterval) : undefined
    if (refreshInterval) {
      document.addEventListener('visibilitychange', loadVisible)
      window.addEventListener('pageshow', loadVisible)
    }
    return () => {
      active.current = false
      ++sequence.current
      window.removeEventListener('focus', load)
      document.removeEventListener('visibilitychange', loadVisible)
      window.removeEventListener('pageshow', loadVisible)
      window.clearInterval(timer)
    }
  }, [load, refreshInterval, revisionKey])

  const replace = useCallback((update: (current: T | null) => T) => {
    if (!active.current) return
    ++sequence.current
    setData(update)
    setError(false)
    setLoading(false)
  }, [])

  const current = readRevision === revisionKey
  return {data, loading: !current || loading, error: current && error, load, replace}
}

type SavedUniversity = responses.ResponseOf<typeof responses.SavedUniversitySchema>
type SchoolSaveAction = {id: string; save: boolean}
const schoolSaveChanges = new Set<(id: string, item: SavedUniversity | null) => void>()
const readSavedUniversities = () => api('/saved/universities', responses.SavedUniversityListSchema)

/** Bookmark reads only; no catalogue enrichment, onboarding writes or application inference. */
export function useSavedOpportunities(workspace: Workspace) {
  const saved = useCatalogueRead(readSavedOpportunities)
  const receipt = workspace.chat?.messages.filter(message => message.role === 'tool' && message.name === 'catalogue_bookmark').at(-1)?.id
  const previousReceipt = useRef(receipt)
  const {load} = saved
  useEffect(() => {
    if (receipt && receipt !== previousReceipt.current) void load()
    previousReceipt.current = receipt
  }, [receipt, load])
  return saved
}

export function useSavedReads(workspace: Workspace) {
  const saved=useSavedOpportunities(workspace)
  const universities=useCatalogueRead(readSavedUniversities)
  return {saved,universities}
}

function useSchoolSaves() {
  const resource = useCatalogueRead(readSavedUniversities)
  const {load, replace} = resource
  const hasData = resource.data !== null
  const inFlight = useRef(new Set<string>())
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<SchoolSaveAction | null>(null)

  useEffect(() => {
    const onChange = (id: string, item: SavedUniversity | null) => {
      if (!hasData) {
        void load()
        return
      }
      replace(current => {
        const remaining = (current ?? []).filter(bookmark => bookmark.university_id !== id)
        return item ? [...remaining, item] : remaining
      })
    }
    schoolSaveChanges.add(onChange)
    return () => {schoolSaveChanges.delete(onChange)}
  }, [hasData, load, replace])

  function isSaved(id: string) {
    return Boolean(resource.data?.some(item => item.university_id === id))
  }

  async function update(action: SchoolSaveAction) {
    const {id, save} = action
    if (inFlight.current.has(id)) return false
    inFlight.current.add(id)
    setPending(new Set(inFlight.current))
    setError(current => current?.id === id ? null : current)
    try {
      const path = `/saved/universities/${encodeURIComponent(id)}`
      let item: SavedUniversity | null = null
      if (save) item = await api(path, responses.SavedUniversitySchema, {method: 'PUT'})
      else await api(path, responses.UniversityRemovedSchema, {method: 'DELETE'})
      schoolSaveChanges.forEach(listener => listener(id, item))
      return true
    } catch {
      setError(action)
      return false
    } finally {
      inFlight.current.delete(id)
      setPending(new Set(inFlight.current))
    }
  }

  function toggle(id: string) {
    if (!hasData || resource.error) return Promise.resolve(false)
    return update({id, save: !isSaved(id)})
  }

  return {
    resource, isSaved, toggle, error,
    retry: () => error ? update(error) : Promise.resolve(false),
    busy: (id: string) => pending.has(id) || !hasData || resource.error,
  }
}

export function useCatalogue(workspace: Workspace) {
  const removals = useSyncExternalStore(subscribeUndo, undoSnapshot, () => noRemovedBookmarks)
  useEffect(() => {
    if (!removals.length) return
    const nextExpiry = Math.min(...removals.map(removal => Date.parse(removal.undo_expires_at)))
    const timer = window.setTimeout(() => replaceUndo(null), Math.max(0, nextExpiry - Date.now()))
    return () => window.clearTimeout(timer)
  }, [removals])
  const context = useCatalogueRead(readContext)
  const saved = useCatalogueRead(readSavedOpportunities)
  const schoolSaves = useSchoolSaves()
  const {load: loadSaved} = saved
  const receipt = workspace.chat?.messages.filter(message => message.role === 'tool' && message.name === 'catalogue_bookmark').at(-1)?.id
  const previousReceipt = useRef(receipt)

  useEffect(() => {
    if (receipt && receipt !== previousReceipt.current) void loadSaved()
    previousReceipt.current = receipt
  }, [receipt, loadSaved])

  const actionsBlocked = workspace.busy || workspace.uncertain
  const blocked = actionsBlocked || saved.data === null || saved.error
  function updateSaved(item: SavedItem | null, id: string) {
    saved.replace(current => {
      const remaining = (current ?? []).filter(bookmark => bookmark.opportunity_id !== id)
      return item ? [...remaining, normalizeSaved(item)].sort((a, b) => a.snapshot.name < b.snapshot.name ? -1 : a.snapshot.name > b.snapshot.name ? 1 : 0) : remaining
    })
  }

  async function bookmark(opportunity: Opportunity, confirmedRevision?: number) {
    if (blocked) return false
    const existing = saved.data?.find(item => item.opportunity_id === opportunity.opportunity_id)
    // Never delete a newer note/watch revision than the one the applicant reviewed.
    if ((existing && confirmedRevision === undefined) || (confirmedRevision !== undefined && existing?.revision !== confirmedRevision)) {
      void loadSaved()
      return false
    }
    const path = `/saved/${opportunity.opportunity_id}`
    const action = crypto.randomUUID()
    const ok = await workspace.execute(async () => {
      if (existing) {
        const receipt = await api(`${path}?expected_revision=${existing.revision}&action_id=${action}`, responses.BookmarkUndoSchema, {method: 'DELETE'})
        if (receipt.undo_id) replaceUndo({...receipt, opportunity_id: existing.opportunity_id,
          label: existing.snapshot.name, name_en: existing.snapshot.name_en, name_zh: existing.snapshot.name_zh})
        updateSaved(null, opportunity.opportunity_id)
      } else {
        const item = await api(path, responses.SavedItemSchema, json({action_id: action, expected_revision: 0}, 'PUT'))
        updateSaved(item, opportunity.opportunity_id)
      }
      void loadSaved()
    })
    if (!ok) void loadSaved()
    return ok
  }

  async function undoBookmark(id: string): Promise<SavedItem | null> {
    const removal = removals.find(item => item.opportunity_id === id)
    if (blocked || !removal || saved.data?.some(item => item.opportunity_id === removal.opportunity_id)) {
      void loadSaved()
      return null
    }
    let restored: SavedItem | null = null
    const ok = await workspace.execute(async () => {
      restored = normalizeSaved(await api(`/saved/${removal.opportunity_id}/undo`, responses.SavedItemSchema, json({action_id: crypto.randomUUID(), undo_id: removal.undo_id})))
      updateSaved(restored, removal.opportunity_id)
      replaceUndo(null, removal.opportunity_id)
      void loadSaved()
    })
    if (!ok) void loadSaved()
    return ok ? restored : null
  }

  async function note(item: SavedItem, value: string, revision: number) {
    if (blocked) return false
    const action = crypto.randomUUID()
    const ok = await workspace.execute(async () => {
      const result = await api(`/saved/${item.opportunity_id}/note`, responses.SavedItemSchema, json({action_id: action, expected_revision: revision, note: value}, 'PUT'))
      updateSaved(result, item.opportunity_id)
      void loadSaved()
    }, 'workspace', action, currentLanguage() === 'en' ? 'Save note' : '保存备注')
    if (!ok) void loadSaved()
    return ok
  }

  return {context, saved, schoolSaves, blocked, actionsBlocked, uncertain: workspace.uncertain, bookmark, note, pendingUndos: removals, undoBookmark}
}
