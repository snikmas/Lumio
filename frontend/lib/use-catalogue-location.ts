'use client'

import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {useCatalogueViewState} from './catalogue-view-state'
import {filters} from './catalogue'
import type {ExploreScholarship} from './explore-catalogue'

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
  const [awardSelection, setAwardSelection] = useState<{award: ExploreScholarship; universityId: string | null} | null>(null)
  const awardContext = awardSelection?.award.opportunity_id === view.selected &&
    awardSelection?.universityId === view.selectedUniversityId ? awardSelection?.award : undefined
  useEffect(() => {
    if (awardSelection && !awardContext) setAwardSelection(null)
  }, [awardSelection, awardContext])

  function rememberPosition(eventTarget?: HTMLElement) {
    const position = location === 'list' ? list.current : location === 'university' ? university.current : null
    if (!position) return {}
    position.y = window.scrollY
    position.returnId = eventTarget?.id || ''
    shouldFocus.current = true
    return location === 'list' ? {scrollY: position.y} : {}
  }

  function openUniversity(id: string, target?: HTMLElement) {
    setAwardSelection(null)
    linkedAwardOrigin.current = null
    restoredProgramme.current = null
    update({...rememberPosition(target), selectedUniversityId: id, programmeOffset: 0, selected: null, preparing: null}, 'open')
  }

  function openOpportunity(id: string, target?: HTMLElement, prepare = false, award?: ExploreScholarship) {
    setAwardSelection(award?.opportunity_id === id ? {award, universityId: view.selectedUniversityId} : null)
    if (id === view.selected) return
    linkedAwardOrigin.current = null
    restoredProgramme.current = null
    shouldFocus.current = true
    update({...rememberPosition(target), selected: id, preparing: prepare ? id : null}, 'open')
  }

  function openLinkedAward(id: string, target: HTMLElement) {
    if (!view.selected || id === view.selected) return
    setAwardSelection(null)
    linkedAwardOrigin.current = {
      programme: view.selected,
      award: id,
      preparing: view.preparing,
      position: {y: window.scrollY, returnId: target.id},
    }
    restoredProgramme.current = null
    shouldFocus.current = true
    update({selected: id, preparing: null}, 'open')
  }

  function back() {
    setAwardSelection(null)
    shouldFocus.current = true
    const origin = linkedAwardOrigin.current
    linkedAwardOrigin.current = null
    restoredProgramme.current = null
    if (origin?.award === view.selected) {
      pendingReturn.current = origin.position
      restoredProgramme.current = origin.programme
      update({selected: origin.programme, preparing: origin.preparing}, 'back')
      return
    }
    if (location === 'opportunity') {
      const position = view.selectedUniversityId ? university.current : list.current
      if (!position.returnId && view.selected) position.returnId = `title-${view.selected}`
      update({selected: null, preparing: null}, 'back')
    } else {
      if (!list.current.returnId && view.selectedUniversityId) list.current.returnId = `university-${view.selectedUniversityId}`
      update({selectedUniversityId: null}, 'back')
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
    window.scrollTo({top: position?.y ?? 0, behavior: 'instant'})
    if (opener && !opener.closest('[hidden]')) {
      const bounds = opener.getBoundingClientRect()
      if (bounds.top < 0 || bounds.bottom > window.innerHeight) {
        opener.scrollIntoView({block: 'center', behavior: 'instant'})
      }
    }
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
    awardContext,
    restoredProgramme: restoredProgramme.current === view.selected,
    openUniversity,
    openOpportunity,
    openLinkedAward,
    clearFilters: () => update(filters),
  }
}
