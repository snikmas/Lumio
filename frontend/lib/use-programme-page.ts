'use client'

import {useCallback} from 'react'
import {ExploreResponseSchema} from './response-schemas'
import {useCatalogueRead} from './use-catalogue'
import {api} from './workspace-api'

export function useProgrammePage(searchParams: string, universityId?: string | null, offset = 0) {
  const params = new URLSearchParams(searchParams)
  params.set('offset', '0')
  params.set('limit', '1')
  if (universityId) params.set('university_id', universityId)
  params.set('programme_offset', String(offset))
  const key = searchParams && universityId && offset ? params.toString() : ''
  const read = useCallback(async () => key ? {
    key, result: await api(`/catalogue/explore?${key}`, ExploreResponseSchema),
  } : null, [key])
  const {data, loading, error, load} = useCatalogueRead(read)
  const pending = Boolean(key && !error && (loading || data?.key !== key))
  const item = !pending && !error && data?.key === key
    ? data.result.items.find(row => 'university' in row) : null
  return {
    listing: item?.university?.university_id === universityId ? item : null,
    loading: pending, error: Boolean(key && error), load,
  }
}
