'use client'

import {useSyncExternalStore} from 'react'

type CatalogueView = 'explore' | 'saved'
export type ExploreTab = 'universities' | 'scholarships'
export type SavedKind = 'all' | 'programme' | 'scholarship'

export type CatalogueViewState = Readonly<{
  tab: ExploreTab
  savedKind: SavedKind
  scholarshipQuery: string
  offset: number
  programmeOffset: number
  limit: number
  query: string
  country: string
  degree: string
  subject: string
  language: string
  intake: string
  funding: string
  provider: string
  benefit: string
  group: boolean
  selectedUniversityId: string | null
  selected: string | null
  preparing: string | null
  scrollY: number
}>

/** Page sizes the Results per page control offers; the API accepts up to 100. */
export const RESULT_PAGE_SIZES = [24, 48, 96] as const
export const DEFAULT_RESULT_PAGE_SIZE = 24

const exploreDefaults: CatalogueViewState = {
  tab: 'universities',
  savedKind: 'all',
  scholarshipQuery: '',
  offset: 0,
  programmeOffset: 0,
  limit: DEFAULT_RESULT_PAGE_SIZE,
  query: '',
  country: '',
  degree: '',
  subject: '',
  language: '',
  intake: '',
  funding: '',
  provider: '',
  benefit: '',
  group: true,
  selectedUniversityId: null,
  selected: null,
  preparing: null,
  scrollY: 0,
}
const savedDefaults = {...exploreDefaults, group: false}

const filterKeys = ['query', 'scholarshipQuery', 'country', 'degree', 'subject', 'language', 'intake', 'funding', 'provider', 'benefit'] as const
const selectionKeys = ['selectedUniversityId', 'selected', 'preparing'] as const
const legacyExploreKey = 'jingdong-discovery-filters'

function restoreView(defaults: CatalogueViewState, raw: string | null): CatalogueViewState {
  if (raw === null) return defaults
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults

  const stored = parsed as Record<string, unknown>
  const view = {...defaults}
  for (const key of filterKeys) {
    const value = stored[key]
    if (typeof value === 'string') view[key] = value
  }
  for (const key of selectionKeys) {
    const value = stored[key]
    if (typeof value === 'string') view[key] = value
  }
  if (stored.tab === 'scholarships') view.tab = stored.tab
  if (stored.savedKind === 'programme' || stored.savedKind === 'scholarship') view.savedKind = stored.savedKind
  if (typeof stored.offset === 'number' && Number.isSafeInteger(stored.offset) && stored.offset >= 0) view.offset = stored.offset
  if (typeof stored.programmeOffset === 'number' && Number.isSafeInteger(stored.programmeOffset) && stored.programmeOffset >= 0) view.programmeOffset = stored.programmeOffset
  if (typeof stored.limit === 'number' && (RESULT_PAGE_SIZES as readonly number[]).includes(stored.limit)) view.limit = stored.limit
  if (typeof stored.group === 'boolean') view.group = stored.group
  if (typeof stored.scrollY === 'number' && Number.isFinite(stored.scrollY) && stored.scrollY >= 0) {
    view.scrollY = stored.scrollY
  }
  return view
}

type ViewStorage = Pick<Storage, 'getItem' | 'setItem'>

export function createCatalogueViewStore(
  name: CatalogueView,
  getStorage: () => ViewStorage = () => window.sessionStorage,
) {
  const key = `lumio-catalogue-view:${name}`
  const defaults = name === 'explore' ? exploreDefaults : savedDefaults
  const listeners = new Set<() => void>()
  let snapshot: CatalogueViewState | undefined

  function getSnapshot() {
    if (snapshot === undefined) {
      try {
        const storage = getStorage()
        const raw = storage.getItem(key) ?? (name === 'explore' ? storage.getItem(legacyExploreKey) : null)
        snapshot = restoreView(defaults, raw)
      } catch {
        snapshot = defaults
      }
    }
    return snapshot
  }

  function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  function update(patch: Partial<CatalogueViewState>) {
    snapshot = {...getSnapshot(), ...patch}
    try {
      getStorage().setItem(key, JSON.stringify(snapshot))
    } catch {
      // Keep the view usable when session storage is unavailable.
    }
    listeners.forEach(listener => listener())
  }

  return {subscribe, getSnapshot, getServerSnapshot: () => defaults, update}
}

const stores = {
  explore: createCatalogueViewStore('explore'),
  saved: createCatalogueViewStore('saved'),
}

export function useCatalogueViewState(name: CatalogueView) {
  const store = stores[name]
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot)
  return [view, store.update] as const
}

export function startUniversityBrowse() {
  const {scholarshipQuery} = stores.explore.getSnapshot()
  stores.explore.update({...exploreDefaults, scholarshipQuery})
}

export function setSavedOpportunity(id: string) {
  stores.saved.update({savedKind: 'all', selected: id, selectedUniversityId: null, preparing: null})
}

export function openSavedSection(kind: SavedKind, id?: string) {
  stores.saved.update({...savedDefaults, savedKind: kind, selected: id ?? null})
}

export function setExploreFundingPreparation(id: string) {
  stores.explore.update({selected: id, selectedUniversityId: null, preparing: id})
}
