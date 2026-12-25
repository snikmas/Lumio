'use client'

import {useSyncExternalStore} from 'react'
import type {ExploreFilters} from './workspace-api'

type CatalogueView = 'explore' | 'saved'
export type ExploreTab = 'universities' | 'scholarships'
export type SavedKind = 'all' | 'programme' | 'scholarship'

export type CatalogueViewState = Readonly<{
  tab: ExploreTab
  savedKind: SavedKind
  scholarshipQuery: string
  awardSearch: {levels: string[]; international: boolean; knownLevel: boolean} | null
  offset: number
  programmeOffset: number
  limit: number
  query: string
  country: string
  degree: string
  subject: string
  assistantLanguage: string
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
  awardSearch: null,
  offset: 0,
  programmeOffset: 0,
  limit: DEFAULT_RESULT_PAGE_SIZE,
  query: '',
  country: '',
  degree: '',
  subject: '',
  assistantLanguage: '',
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

const filterKeys = ['query', 'scholarshipQuery', 'country', 'degree', 'subject', 'assistantLanguage', 'intake', 'funding', 'provider', 'benefit'] as const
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
  const search = stored.awardSearch
  if (search && typeof search === 'object' && 'levels' in search && Array.isArray(search.levels)
    && search.levels.length <= 2 && search.levels.every(level => level === 'bachelor' || level === 'postgraduate')
    && 'international' in search && typeof search.international === 'boolean'
    && 'knownLevel' in search && typeof search.knownLevel === 'boolean') {
    view.awardSearch = {levels: search.levels, international: search.international, knownLevel: search.knownLevel}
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

// Catalogue selections remain in the fragment, never in HTTP requests.
function catalogueHash(name: CatalogueView, view: CatalogueViewState): string {
  const parts: string[] = [name, view.tab]
  if (view.selectedUniversityId) parts.push('university', encodeURIComponent(view.selectedUniversityId))
  if (view.selected) parts.push('opportunity', encodeURIComponent(view.selected))
  return '#' + parts.join('/')
}
function viewFromHash(name: CatalogueView, base: CatalogueViewState): CatalogueViewState {
  if (typeof window === 'undefined' || !window.location) return base
  const parts = window.location.hash.slice(1).split('/')
  if (parts[0] !== name || !['universities', 'scholarships'].includes(parts[1])) return base
  const next = {...base, tab: parts[1] as ExploreTab, selectedUniversityId: null as string|null, selected: null as string|null, preparing: null}
  try {
    for (let i = 2; i < parts.length - 1; i += 2) {
      if (parts[i] === 'university') next.selectedUniversityId = decodeURIComponent(parts[i+1])
      if (parts[i] === 'opportunity') next.selected = decodeURIComponent(parts[i+1])
    }
  } catch { return base }
  return {...next, preparing: window.history?.state?.cataloguePreparing === next.selected ? next.selected : null}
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
      snapshot = viewFromHash(name, snapshot)
    }
    return snapshot
  }

  function restoreLocation() {
    const current = getSnapshot()
    const next = viewFromHash(name, current)
    if (next.tab === current.tab && next.selected === current.selected
      && next.selectedUniversityId === current.selectedUniversityId) return
    snapshot = next
    listeners.forEach(listener => listener())
  }

  function subscribe(listener: () => void) {
    if (listeners.size === 0 && typeof window !== 'undefined' && window.addEventListener) {
      restoreLocation()
      window.addEventListener('popstate', restoreLocation)
      window.addEventListener('hashchange', restoreLocation)
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0 && typeof window !== 'undefined' && window.removeEventListener) {
        window.removeEventListener('popstate', restoreLocation)
        window.removeEventListener('hashchange', restoreLocation)
      }
    }
  }

  function update(patch: Partial<CatalogueViewState>, navigation: 'replace' | 'open' | 'back' = 'replace') {
    const current = getSnapshot()
    const next = {...current, ...patch}
    if (patch.degree !== undefined && patch.degree !== current.degree && patch.awardSearch === undefined) {
      next.awardSearch = null
    }
    if (typeof window !== 'undefined' && window.location?.hash.slice(1).split('/')[0] === name
      && ['tab', ...selectionKeys].some(key => key in patch)) {
      const {history, location} = window
      const path = location.pathname + location.search
      const hash = catalogueHash(name, next)
      const parent = catalogueHash(name, current)
      if (navigation === 'back' && history.state?.catalogueParent === hash) {
        history.back()
        return
      }
      if (navigation === 'open' && hash !== parent) {
        // A bare #saved or #explore entry must restore the list, not the last cached detail.
        if (location.hash !== parent) history.replaceState(history.state, '', path + parent)
        const lumioIndex = (history.state?.lumioIndex ?? 0) + 1
        history.pushState({...history.state, lumioIndex, catalogueParent: parent, cataloguePreparing: next.preparing}, '', path + hash)
      } else if (location.hash !== hash || next.preparing !== current.preparing) {
        const catalogueParent = location.hash === hash ? history.state?.catalogueParent : null
        history.replaceState({...history.state, catalogueParent, cataloguePreparing: next.preparing}, '', path + hash)
      }
    }
    snapshot = next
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

export function assistantCatalogueView(filters: ExploreFilters): CatalogueViewState {
  return {
    ...exploreDefaults,
    tab: filters.tab,
    country: filters.country,
    degree: filters.degree,
    assistantLanguage: filters.language,
    subject: filters.subject,
    query: filters.tab === 'universities' ? filters.query : '',
    scholarshipQuery: filters.tab === 'scholarships' ? filters.query : '',
    awardSearch: filters.tab === 'scholarships'
      ? {levels: filters.award_levels, international: filters.award_international, knownLevel: false}
      : null,
  }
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
