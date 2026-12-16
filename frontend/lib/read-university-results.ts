import * as responses from './response-schemas'
import type {ExploreResponse} from './explore-catalogue'
import {api} from './workspace-api'

export async function readUniversityResults(params: string): Promise<ExploreResponse> {
  const filters = new URLSearchParams(params)
  filters.set('offset', '0')
  filters.set('limit', '100')
  const first = await api(`/catalogue/explore?${filters}`, responses.ExploreResponseSchema)
  const remaining: Promise<ExploreResponse>[] = []
  for (let offset = first.limit; offset < first.total; offset += first.limit) {
    const page = new URLSearchParams(filters)
    page.set('offset', String(offset))
    remaining.push(api(`/catalogue/explore?${page}`, responses.ExploreResponseSchema))
  }
  const pages = await Promise.all(remaining)
  const sources = new Map([first, ...pages].flatMap(page => page.coverage?.unavailable_sources ?? [])
    .map(source => [`${source.university_id}-${source.directory}`, source]))
  const coverage = {complete: [first, ...pages].every(page => page.coverage?.complete !== false),
    unavailable_sources: [...sources.values()]}
  return {...first, coverage, items: [...first.items, ...pages.flatMap(page => page.items)], offset: 0}
}
