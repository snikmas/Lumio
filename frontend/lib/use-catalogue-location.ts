'use client'

import {useEffect, useLayoutEffect, useRef} from 'react'
import {useCatalogueViewState} from './catalogue-view-state'
import {filters} from './catalogue'

type Location = 'list' | 'university' | 'opportunity'

export function useCatalogueLocation(name: 'explore' | 'saved') {
  const [view, update] = useCatalogueViewState(name)
  const location: Location = view.selected ? 'opportunity' : view.selectedUniversityId ? 'university' : 'list'
  const body = useRef<HTMLDivElement>(null)
  const list = useRef({y: view.scrollY, returnId: ''})
  const university = useRef({y: 0, returnId: ''})
  const activeLocation = useRef<string | null>(null)
  const shouldFocus = useRef(false)

  function rememberPosition(eventTarget?: HTMLElement) {
    const position = location === 'list' ? list.current : location === 'university' ? university.current : null
    if (!position) return {}
    position.y = window.scrollY
    position.returnId = eventTarget?.id || ''
    shouldFocus.current = true
    return location === 'list' ? {scrollY: position.y} : {}
  }

  function openUniversity(id: string, target: HTMLElement) {
    update({...rememberPosition(target), selectedUniversityId: id, selected: null, preparing: null})
  }

  function openOpportunity(id: string, target?: HTMLElement, prepare = false) {
    if (id === view.selected) return
    shouldFocus.current = true
    update({...rememberPosition(target), selected: id, preparing: prepare ? id : null})
  }

  function back() {
    shouldFocus.current = true
    if (location === 'opportunity') {
      const position = view.selectedUniversityId ? university.current : list.current
      if (!position.returnId && view.selected) position.returnId = `title-${view.selected}`
      update({selected: null, preparing: null})
    } else {
      if (!list.current.returnId && view.selectedUniversityId) list.current.returnId = `university-${view.selectedUniversityId}`
      update({selectedUniversityId: null})
    }
  }

  useLayoutEffect(() => {
    const current = view.selected ?? view.selectedUniversityId ?? 'list'
    if (!body.current || activeLocation.current === current) return
    activeLocation.current = current
    const position = location === 'list' ? list.current : location === 'university' ? university.current : null
    if (location === 'list') list.current.y = view.scrollY
    const opener = position?.returnId && document.getElementById(position.returnId)

    if (shouldFocus.current) {
      const target = opener || body.current.querySelector<HTMLElement>('[data-catalogue-title]') || body.current
      target.focus({preventScroll: true})
      shouldFocus.current = false
    }
    window.scrollTo(0, position?.y ?? 0)
    if (position) position.y = window.scrollY
  })

  useEffect(() => {
    return () => {
      if (activeLocation.current === 'list') update({scrollY: list.current.y})
    }
  }, [update])

  useEffect(() => {
    if (location !== 'list') return
    function trackScroll() {
      if (activeLocation.current === 'list') list.current.y = window.scrollY
    }

    window.addEventListener('scroll', trackScroll, {passive: true})
    return () => window.removeEventListener('scroll', trackScroll)
  }, [location])

  return {
    view,
    update,
    location,
    body,
    back,
    openUniversity,
    openOpportunity,
    clearFilters: () => update(filters),
  }
}
