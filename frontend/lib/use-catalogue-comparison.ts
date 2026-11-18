'use client'

import {useEffect, useState} from 'react'
import {savedOpportunity, type Opportunity, type SavedItem} from './catalogue'

const key = 'lumio-catalogue-comparison'
const limit = 4
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

export function useCatalogueComparison(catalogue: Opportunity[] | null, saved: SavedItem[] | null) {
  const [ids, setIds] = useState<string[]>([])
  const [storageWarning, setStorageWarning] = useState(false)

  useEffect(() => {
    function restore() {
      try {
        const stored: unknown = JSON.parse(localStorage.getItem(key) ?? sessionStorage.getItem(key) ?? '[]')
        if (Array.isArray(stored)) {
          setIds([...new Set(stored.filter((id): id is string => typeof id === 'string' && uuid.test(id)))].slice(0, limit))
        }
      } catch {
        // The shortlist can still be compared in this view.
      }
    }
    function sync(event: StorageEvent) {
      if (event.key === key) restore()
    }
    restore()
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  function lookup(id: string) {
    const item = saved?.find(bookmark => bookmark.opportunity_id === id)
    return item ? savedOpportunity(item) : catalogue?.find(opportunity => opportunity.opportunity_id === id)
  }

  const entries = ids.flatMap(id => lookup(id) ?? [])
  const selected = entries.map(entry => entry.opportunity_id)
  const retained = catalogue && saved ? selected : ids

  function update(ids: string[]) {
    setIds(ids)
    try {
      localStorage.setItem(key, JSON.stringify(ids))
    } catch {
      setStorageWarning(true)
    }
  }

  function toggle(id: string) {
    if (retained.includes(id)) update(retained.filter(current => current !== id))
    else if (retained.length < limit && lookup(id)) update([...retained, id])
  }

  return {entries, selected, full: retained.length >= limit, unavailable: retained.length - entries.length, toggle, clear: () => update([]), storageWarning}
}
