'use client'

import {LayoutGrid, List, Search, SlidersHorizontal, X} from 'lucide-react'
import {useEffect, useRef, useState, type ReactNode} from 'react'
import {copy} from './pen-explore-controls'
import sheet from './explore-shelf.module.css'

type FrameProps = {
  kind: 'university' | 'award'
  tabs?: ReactNode
  filters: ReactNode
  filterCount: number
  clear: () => void
  cleared: boolean
  query: string
  search: (query: string) => void
  sort: ReactNode
  total: number
  busy: boolean
  error: boolean
  children: ReactNode
}

export function ExploreFrame({
  kind, tabs, filters, filterCount, clear, cleared, query, search, sort, total, busy, error, children,
}: FrameProps) {
  const container = useRef<HTMLDivElement>(null)
  const searchBox = useRef<HTMLInputElement>(null)
  const drawer = useRef<HTMLDialogElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const [grid, setGrid] = useState(true)
  const [wide, setWide] = useState(false)
  const [pinned, setPinned] = useState(true)
  const [overlay, setOverlay] = useState(false)
  const schools = kind === 'university'
  const panelId = kind + '-filters'
  const title = copy('Filters', '筛选')
  const searchLabel = schools ? copy('Search universities, programmes or cities', '搜索大学、项目或城市')
    : copy('Search scholarships', '搜索奖学金')
  const hint = schools ? copy('University, programme or city', '大学、项目或城市')
    : copy('Award, university or city', '奖学金、学校或城市')
  const count = total.toLocaleString()
  const action = busy ? copy('Searching…', '搜索中…') : error ? copy('Back to results', '返回结果')
    : copy(`Show ${count} ${total === 1 ? 'result' : 'results'}`, `显示 ${count} 个结果`)

  useEffect(() => {
    const root = container.current
    if (!root) return
    // Wren and the navigation rail can resize this pane without resizing the window.
    const observer = new ResizeObserver(([entry]) => {
      if (!entry.contentRect.width) return
      const fits = entry.contentRect.width >= 780
      setWide(fits)
      if (fits) setOverlay(false)
    })
    observer.observe(root)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const modal = drawer.current
    if (!modal || !overlay) return
    modal.showModal()
    return () => modal.close()
  }, [overlay])

  function open() {
    if (wide) {
      setPinned(true)
      requestAnimationFrame(() => closeButton.current?.focus({preventScroll: true}))
    } else setOverlay(true)
  }

  function close(showResults = false) {
    if (wide) {
      setPinned(false)
      requestAnimationFrame(() => opener.current?.focus({preventScroll: true}))
      return
    }
    drawer.current?.close()
    setOverlay(false)
    if (showResults) {
      document.getElementById(schools ? 'university-results' : 'scholarship-results')?.focus()
    }
  }

  const panel = <>
    <div className={sheet.filterHead}>
      <SlidersHorizontal aria-hidden size={16}/>
      <h2>{title}</h2>
      <button type="button" className={sheet.clearAll} disabled={cleared} onClick={clear}>{copy('Reset', '重置')}</button>
      <button ref={closeButton} type="button" aria-label={copy('Close filters', '关闭筛选')} onClick={() => close()}>
        <X size={16} aria-hidden/>
      </button>
    </div>
    <div className={sheet.filterBody} id={kind + '-filter-body'}>{filters}</div>
    {!wide && <div className={sheet.filterAction}>
      <button type="button" onClick={() => close(true)}>{action}</button>
    </div>}
  </>

  return <div ref={container} className={sheet.shelfPage} data-view={grid ? 'grid' : 'list'}>
    {wide ? <aside id={panelId} className={sheet.filters} hidden={!pinned} aria-label={title}>{panel}</aside>
      : <dialog ref={drawer} id={panelId} className={sheet.filters} aria-label={title}
          onCancel={event => {
            if (event.target !== event.currentTarget) return
            event.preventDefault()
            close()
          }}
          onClick={event => {
            if (event.target !== event.currentTarget) return
            const rect = event.currentTarget.getBoundingClientRect()
            if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close()
          }}>{panel}</dialog>}
    <div className={sheet.catalogue}>
      <h1 className="sr-only" id={schools ? 'explore-universities-heading' : 'explore-scholarships-heading'}>
        {schools ? copy('Universities', '大学') : copy('Scholarships', '奖学金')}
      </h1>
      <div className={sheet.topRow}>
        {tabs}
        <div className={sheet.views} role="group" aria-label={copy('Results layout', '结果布局')}>
          <button type="button" aria-pressed={grid} aria-label={copy('Card view', '卡片视图')} onClick={() => setGrid(true)}>
            <LayoutGrid size={17} aria-hidden/>
          </button>
          <button type="button" aria-pressed={!grid} aria-label={copy('List view', '列表视图')} onClick={() => setGrid(false)}>
            <List size={17} aria-hidden/>
          </button>
        </div>
      </div>
      <div className={sheet.searchTools}>
        {(!wide || !pinned) && <button ref={opener} type="button" className={sheet.drawer}
          aria-label={!schools && filterCount ? `${title} (${filterCount})` : undefined}
          aria-expanded={overlay} aria-controls={panelId} onClick={open}>
          <SlidersHorizontal size={16} aria-hidden/>
          <span>{title}</span>
          {filterCount > 0 && <span className={sheet.drawerCount}>{filterCount}</span>}
        </button>}
        <div className={sheet.search}>
          <Search size={17} aria-hidden/>
          <input ref={searchBox} data-catalogue-search data-paper-field maxLength={200} value={query}
            type={schools ? 'text' : 'search'} placeholder={hint} aria-label={searchLabel}
            aria-describedby={schools ? 'university-search-help' : undefined}
            onChange={event => search(event.target.value)}/>
          {query && <button type="button" aria-label={copy('Clear search', '清空搜索')}
            onClick={() => {search(''); searchBox.current?.focus()}}><X size={15} aria-hidden/></button>}
        </div>
        {sort}
      </div>
      {children}
    </div>
  </div>
}
