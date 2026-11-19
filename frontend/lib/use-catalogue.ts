'use client'

import {useCallback, useEffect, useRef, useState} from 'react'
import type {Workspace} from './use-workspace'
import {api, json} from './workspace-api'
import {normalizeOpportunity, normalizeSaved, type Catalogue, type Opportunity, type SavedItem, type University} from './catalogue'

export const SOURCE_STATUS_REFRESH_MS = 30_000

async function readCatalogue() {
  const catalogue = await api<Catalogue>('/catalogue?limit=100')
  let offset = catalogue.next_offset
  while (offset != null) {
    const page = await api<Catalogue>(`/catalogue?limit=100&offset=${offset}`)
    if (page.next_offset != null && page.next_offset <= offset) throw new Error('目录分页异常。')
    catalogue.entries.push(...page.entries)
    Object.assign(catalogue.preparation_by_id, page.preparation_by_id)
    offset = page.next_offset
  }
  return {...catalogue, entries: catalogue.entries.map(normalizeOpportunity)}
}

async function readContext() {
  const [catalogue, universities] = await Promise.all([readCatalogue(), api<University[]>('/catalogue/universities')])
  return {catalogue, universities}
}

async function readSaved() {
  return (await api<SavedItem[]>('/saved')).map(normalizeSaved)
}

export function useCatalogueRead<T>(read: () => Promise<T>, {refreshInterval, revisionKey}: {
  refreshInterval?: number
  revisionKey?: string
} = {}) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(true)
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

  function replace(update: (current: T | null) => T) {
    if (!active.current) return
    ++sequence.current
    setData(update)
    setError(false)
    setLoading(false)
  }

  return {data, loading, error, load, replace}
}

export function useCatalogue(workspace: Workspace) {
  const context = useCatalogueRead(readContext)
  const saved = useCatalogueRead(readSaved)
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

  async function bookmark(opportunity: Opportunity) {
    if (blocked) return false
    const existing = saved.data?.find(item => item.opportunity_id === opportunity.opportunity_id)
    const path = `/saved/${opportunity.opportunity_id}`
    const action = crypto.randomUUID()
    const ok = await workspace.execute(async () => {
      if (existing) {
        await api(`${path}?expected_revision=${existing.revision}&action_id=${action}`, {method: 'DELETE'})
        updateSaved(null, opportunity.opportunity_id)
      } else {
        const item = await api<SavedItem>(path, json({action_id: action, expected_revision: 0}, 'PUT'))
        updateSaved(item, opportunity.opportunity_id)
      }
      void loadSaved()
    })
    if (!ok) void loadSaved()
    return ok
  }

  async function note(item: SavedItem, value: string, revision: number) {
    if (blocked) return false
    const action = crypto.randomUUID()
    const ok = await workspace.execute(async () => {
      const result = await api<SavedItem>(`/saved/${item.opportunity_id}/note`, json({action_id: action, expected_revision: revision, note: value}, 'PUT'))
      updateSaved(result, item.opportunity_id)
      void loadSaved()
    })
    if (!ok) void loadSaved()
    return ok
  }

  return {context, saved, blocked, actionsBlocked, bookmark, note}
}
