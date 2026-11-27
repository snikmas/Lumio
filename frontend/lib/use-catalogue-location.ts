'use client'

import {useEffect, useLayoutEffect, useRef} from 'react'
import {useCatalogueViewState} from './catalogue-view-state'
import {filters} from './catalogue'

type Location = 'list' | 'university' | 'opportunity'
type Position = {y: number; returnId: string}
type ProgrammeReturn = {programme: string; award: string; preparing: string | null; position: Position}

export function useCatalogueLocation(name: 'explore' | 'saved') {
  const [view, update] = useCatalogueViewState(name)
  const location: Location = view.selected ? 'opportunity' : view.selectedUniversityId ? 'university' : 'list'
  const body = useRef<HTMLDivElement>(null)
  const list = useRef({y: view.scrollY, returnId: ''})
  const university = useRef({y: 0, returnId: ''})
  const linkedAwardOrigin = useRef<ProgrammeReturn | null>(null)
  const restoredProgramme = useRef<string | null>(null)
  const pendingReturn = useRef<Position | null>(null)
  const activeLocation = useRef<string | null>(null)
  const shouldFocus = useRef(false)
  const fromProgramme = linkedAwardOrigin.current?.award === view.selected

  function rememberPosition(eventTarget?: HTMLElement) {
    const position = location === 'list' ? list.current : location === 'university' ? university.current : null
    if (!position) return {}
    position.y = window.scrollY
    position.returnId = eventTarget?.id || ''
    shouldFocus.current = true
    return location === 'list' ? {scrollY: position.y} : {}
  }

  function openUniversity(id: string, target: HTMLElement) {
    linkedAwardOrigin.current = null
    restoredProgramme.current = null
    update({...rememberPosition(target), selectedUniversityId: id, programmeOffset: 0, selected: null, preparing: null})
  }

  function openOpportunity(id: string, target?: HTMLElement, prepare = false) {
    if (id === view.selected) return
    linkedAwardOrigin.current = null
    restoredProgramme.current = null
    shouldFocus.current = true
    update({...rememberPosition(target), selected: id, preparing: prepare ? id : null})
  }

  function openLinkedAward(id: string, target: HTMLElement) {
    if (!view.selected || id === view.selected) return
    linkedAwardOrigin.current = {
      programme: view.selected,
      award: id,
      preparing: view.preparing,
      position: {y: window.scrollY, returnId: target.id},
    }
    restoredProgramme.current = null
    shouldFocus.current = true
    update({selected: id, preparing: null})
  }

  function back() {
    shouldFocus.current = true
    const origin = linkedAwardOrigin.current
    linkedAwardOrigin.current = null
    restoredProgramme.current = null
    if (origin?.award === view.selected) {
      pendingReturn.current = origin.position
      restoredProgramme.current = origin.programme
      update({selected: origin.programme, preparing: origin.preparing})
      return
    }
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
    const position = pendingReturn.current ??
      (location === 'list' ? list.current : location === 'university' ? university.current : null)
    pendingReturn.current = null
    if (location === 'list') list.current.y = view.scrollY
    const opener = position?.returnId ? document.getElementById(position.returnId) : null

    if (shouldFocus.current) {
      const title = Array.from(body.current.querySelectorAll<HTMLElement>('[data-catalogue-title]'))
        .find(element => !element.closest('[hidden]'))
      const target = opener && !opener.closest('[hidden]') ? opener : title || body.current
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
    fromProgramme,
    restoredProgramme: restoredProgramme.current === view.selected,
    openUniversity,
    openOpportunity,
    openLinkedAward,
    clearFilters: () => update(filters),
  }
}
