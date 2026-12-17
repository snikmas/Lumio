'use client'

import {useEffect, useRef, useState} from 'react'
import {Search} from 'lucide-react'
import {countryLabel, degreeLabels, subjectLabel} from '@/lib/catalogue'
import type {CatalogueViewState} from '@/lib/catalogue-view-state'
import {currentLanguage} from '@/lib/language'
import ExploreDestinationMap from './explore-destination-map'
import styles from './discovery-styles'

export function exploreText(english: string, chinese: string) {
  return currentLanguage() === 'en' ? english : chinese
}

export type ExploreFacets = {degrees: string[]; subjects: string[]}
type Props = {
  view: CatalogueViewState
  update: (patch: Partial<CatalogueViewState>) => void
  countries: string[]
  facets?: ExploreFacets
}

export function ExploreControls({view, update, countries, facets}: Props) {
  const {tab, country, degree, subject} = view
  const isUniversity = tab === 'universities'
  const queryKey = isUniversity ? 'query' : 'scholarshipQuery'
  const [mapOpen, setMapOpen] = useState(false)
  const [draft, setDraft] = useState<{degree: string; subject: string} | null>(null)
  const mapButton = useRef<HTMLButtonElement>(null)
  const filtersButton = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const searchBox = useRef<HTMLInputElement>(null)
  const searchLabel = isUniversity ? exploreText('Search universities or programmes', '搜索大学或项目') : exploreText('Search scholarships', '搜索奖学金')
  const filterLabel = exploreText('Filters', '筛选')
  const closeLabel = exploreText('Close', '关闭')

  function change(patch: Partial<CatalogueViewState>) {
    update({...patch, offset: 0, scrollY: 0})
  }

  function closeMap() {
    setMapOpen(false)
    requestAnimationFrame(() => mapButton.current?.focus({preventScroll: true}))
  }

  function closeFilters() {
    dialog.current?.close()
    setDraft(null)
    filtersButton.current?.focus({preventScroll: true})
  }

  const filtersOpen = Boolean(draft)
  useEffect(() => {
    if (filtersOpen && !dialog.current?.open) dialog.current?.showModal()
  }, [filtersOpen])

  const count = Number(Boolean(degree)) + Number(Boolean(subject))
  const options = (values: string[], current: string) => [...new Set(current ? [...values, current] : values)]
  const countryOptions = options(countries, country).sort((a, b) => countryLabel(a).localeCompare(countryLabel(b)))
  const selectOptions = (values: string[], display: (value: string) => string) =>
    values.map(value => <option key={value} value={value}>{display(value)}</option>)

  return <div className={styles.exploreControls}>
    <div className="search-box"><Search aria-hidden size={18}/><input type="search" maxLength={200} ref={searchBox}
      aria-label={searchLabel} value={view[queryKey]} onChange={event => change({[queryKey]: event.target.value})} placeholder={searchLabel}/>
      {view[queryKey] && <button type="button" className={styles.resetFilters} onClick={() => {
        change({[queryKey]: ''})
        searchBox.current?.focus()
      }}>{exploreText('Clear search', '清除搜索')}</button>}
    </div>
    <div className={styles.exploreToolbarRow}>
      <label className={styles.countryControl}>{exploreText('Country', '国家或地区')}<select value={country} onChange={event => change({country: event.target.value})}>
        <option value="">{exploreText('All destinations', '所有目的地')}</option>
        {selectOptions(countryOptions, countryLabel)}
      </select></label>
      <button type="button" ref={mapButton} className="outline-button" aria-haspopup="dialog"
        onClick={() => setMapOpen(true)}>{exploreText('Map', '地图')}</button>
      {isUniversity && <button type="button" ref={filtersButton} className="outline-button" aria-haspopup="dialog"
        onClick={() => setDraft({degree, subject})}>{filterLabel}{count > 0 ? ` · ${count}` : ''}</button>}
    </div>
    <div className={styles.desktopFilters}>
      <h2>{filterLabel}</h2>
      <label>{exploreText('Destination','目的地')}<select value={country} onChange={event=>change({country:event.target.value})}><option value="">{exploreText('All destinations','所有目的地')}</option>{selectOptions(countryOptions,countryLabel)}</select></label>
      {isUniversity&&<><label>{exploreText('Degree level','学位层次')}<select value={degree} onChange={event=>change({degree:event.target.value})}><option value="">{exploreText('All degrees','所有学位')}</option>{selectOptions(options(facets?.degrees??[],degree),value=>degreeLabels[value]||value)}</select></label>
        <label>{exploreText('Subject','学科')}<select value={subject} onChange={event=>change({subject:event.target.value})}><option value="">{exploreText('All subjects','所有学科')}</option>{selectOptions(options(facets?.subjects??[],subject),subjectLabel)}</select></label></>}
      <button type="button" className={styles.resetFilters} onClick={()=>change({country:'',degree:'',subject:''})}>{exploreText('Clear filters','清除筛选')}</button>
    </div>
    {(country || (isUniversity && count > 0)) && <div className={styles.exploreChips}>
      {isUniversity && (['degree', 'subject'] as const).map(key => view[key] &&
        <button type="button" className="outline-button" key={key} onClick={() => {
          change({[key]: ''})
          filtersButton.current?.focus()
        }}>{key === 'degree' ? degreeLabels[degree] || degree : subjectLabel(subject)} <span aria-hidden>×</span>
          <span className="sr-only">{exploreText(' (remove filter)', '（移除筛选）')}</span>
        </button>)}
      <button type="button" className={styles.resetFilters} onClick={() => {
        change(isUniversity ? {country: '', degree: '', subject: ''} : {country: ''})
        searchBox.current?.focus()
      }}>{exploreText('Clear all', '清除全部筛选')}</button>
    </div>}
    {mapOpen && <ExploreDestinationMap countries={countryOptions} country={country} onClose={closeMap}
      onSelect={value => {change({country: value}); closeMap()}}/>}
    {draft && <dialog ref={dialog} aria-labelledby="explore-filter-title" className={styles.exploreFilterDialog}
      onCancel={event => {event.preventDefault(); closeFilters()}}>
      <form onSubmit={event => {
        event.preventDefault()
        change(draft)
        closeFilters()
      }}>
        <div className={styles.exploreToolbarRow}>
          <h2 id="explore-filter-title">{filterLabel}</h2>
          <button type="button" className="outline-button" onClick={closeFilters}>{closeLabel}</button>
        </div>
        <label>{exploreText('Degree', '学位')}<select autoFocus value={draft.degree} onChange={event => setDraft({...draft, degree: event.target.value})}>
          <option value="">{exploreText('All degrees', '所有学位')}</option>
          {selectOptions(options(facets?.degrees ?? [], draft.degree), value => degreeLabels[value] || value)}
        </select></label>
        {(facets?.subjects.length || draft.subject) ? <label>{exploreText('Subject', '学科')}
          <select value={draft.subject} onChange={event => setDraft({...draft, subject: event.target.value})}>
            <option value="">{exploreText('All subjects', '所有学科')}</option>
            {selectOptions(options(facets?.subjects ?? [], draft.subject), subjectLabel)}
          </select></label> : null}
        <div className={styles.exploreToolbarRow}>
          <button type="button" className="outline-button" onClick={() => setDraft({degree: '', subject: ''})}>{exploreText('Reset', '重置')}</button>
          <button type="submit" className="primary-button">{exploreText('Show universities', '显示大学')}</button>
        </div>
      </form>
    </dialog>}
  </div>
}
