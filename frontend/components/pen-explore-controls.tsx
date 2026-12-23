'use client'

import {
type University
} from '@/lib/catalogue'
import { RESULT_PAGE_SIZES } from '@/lib/catalogue-view-state'
import { currentLanguage } from '@/lib/language'
import { universityMedia } from '@/lib/university-media'
import {
ChevronDown, Search,
ChevronLeft,ChevronRight
} from 'lucide-react'
import { useState,type ReactNode } from 'react'
import sheet from './explore-shelf.module.css'
import styles from './pen-explore.module.css'

export const en = () => currentLanguage() === 'en'
export const copy = (english: string, chinese: string) => en() ? english : chinese

/** Filters store several choices as one comma-separated value. */
export const listOf = (value: string) => value ? value.split(',').filter(Boolean) : []
export const withValue = (value: string, list: string[]) => list.includes(value)
  ? list.filter(item => item !== value)
  : [...list, value]

/** Initials for a record with no photograph: two letters, never a broken frame. */
export function crestOf(name: string) {
  const latin = name.replace(/[^A-Za-z\s]/g, ' ').trim().split(/\s+/).filter(Boolean)
  if (latin.length >= 2) return (latin[0][0] + latin[1][0]).toUpperCase()
  if (latin.length === 1) return latin[0].slice(0, 2).toUpperCase()
  return (name.match(/[\u4e00-\u9fff]/g) ?? []).slice(0, 2).join('') || '·'
}

/** The shelf plate: a framed photograph, or the university's monogram. */
export function ShelfPlate({university, name, children}:{university: University; name: string; children?: ReactNode}) {
  const media = universityMedia[university.university_id]
  const [failed, setFailed] = useState<string>()
  const photo = media?.image && media.image !== failed ? media.image : undefined
  return <span className={`${sheet.plate} ${photo ? '' : sheet.plateMono}`}>
    {photo ? <img src={photo} alt="" loading="lazy" onError={() => setFailed(photo)}/> : null}
    {photo ? null : <span className={sheet.mono} aria-hidden="true">{crestOf(name)}</span>}
    {children}
  </span>
}

export function rowDate(value?: string | null) {
  const date = value?.slice(0, 10)
  if (!date) return null
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return null
  return new Intl.DateTimeFormat(en() ? 'en-GB' : 'zh-CN', {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'}).format(parsed)
}

export function longDate(value?: string | null, time?: string | null) {
  const date = value?.slice(0, 10)
  if (!date) return null
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return null
  const formatted = new Intl.DateTimeFormat(en() ? 'en-GB' : 'zh-CN', {day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'}).format(parsed)
  return time ? `${formatted}, ${time}` : formatted
}

export type Chip = {key: string; label: string; remove: () => void}

export function FilterGroup({title, count, expanded = false, children}: {
  title: string
  count: number
  expanded?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(expanded)
  return <details className={sheet.group} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <span>{title}</span>
      {count > 0 && <span className={sheet.sel}>{count}</span>}
      <ChevronDown size={14} aria-hidden/>
    </summary>
    {open && <div className={sheet.options}>{children}</div>}
  </details>
}

export function FilterCheck({checked, onChange, children}: {
  checked: boolean
  onChange: () => void
  children: ReactNode
}) {
  return <label className={sheet.option}>
    <input type="checkbox" checked={checked} onChange={onChange}/>
    <span>{children}</span>
  </label>
}

type Choices = {
  legend: string
  values: string[]
  options: {value: string; label: string}[]
  onToggle: (value: string) => void
  expanded?: boolean
  placeholder?: string
  action?: ReactNode
  children?: ReactNode
}

function Options({legend, options, values, onToggle, placeholder, action, children}: Choices) {
  const [query, setQuery] = useState('')
  const term = query.trim().normalize('NFKC').toLowerCase()
  const visible = options.filter(({label, value}) => [label, value].some(text => text.normalize('NFKC').toLowerCase().includes(term)))
  return <>
    {action}
    {placeholder && options.length > 7 && <label className={sheet.filterFind}>
      <Search size={14} aria-hidden/>
      <input type="search" value={query} onChange={event => setQuery(event.target.value)}
        placeholder={placeholder} aria-label={copy(`Search ${legend.toLowerCase()} options`, `搜索${legend}选项`)}/>
    </label>}
    {visible.map(({value, label}) => <FilterCheck key={value} checked={values.includes(value)}
      onChange={() => onToggle(value)}>{label}</FilterCheck>)}
    {!visible.length && <span className={sheet.help} role="status">{copy('No matches', '没有匹配项')}</span>}
    {children}
  </>
}

export function ShelfChoice(props: Choices) {
  return <FilterGroup title={props.legend} count={props.values.length} expanded={props.expanded}>
    <Options {...props}/>
  </FilterGroup>
}

/** Page numbers to show: everything on short sets, a window plus ambos on long ones. */
export function pageSlots(current: number, pages: number): (number | 'gap')[] {
  if (pages <= 7) return Array.from({length: pages}, (_, index) => index + 1)
  const start = Math.max(2, Math.min(current - 1, pages - 4))
  const end = Math.min(pages - 1, Math.max(current + 1, 5))
  const slots: (number | 'gap')[] = [1]
  if (start > 2) slots.push('gap')
  for (let page = start; page <= end; page += 1) slots.push(page)
  if (end < pages - 1) slots.push('gap')
  slots.push(pages)
  return slots
}

/** How many results a page holds: a view control, so it sits with the result count. */
export function PageSize({limit, choose}:{limit: number; choose: (size: number) => void}) {
  return <label className={styles.perPage}>
    <span className={styles.perPageLabel}>{copy('Per page', '每页')}</span>
    <select aria-label={copy('Results per page', '每页显示')} value={limit} onChange={event => choose(Number(event.target.value))}>
      {RESULT_PAGE_SIZES.map(size => <option key={size} value={size}>{size}</option>)}
    </select>
  </label>
}

export function ResultsHeading({kind, className, offset, limit, total, busy, error, children}: {
  kind: 'universities' | 'scholarships'; className: string; offset: number; limit: number; total: number
  busy: boolean; error: boolean; children: ReactNode
}) {
  const schools = kind === 'universities'
  const title = schools ? copy('University results', '大学搜索结果') : copy('Scholarship results', '奖学金搜索结果')
  const noun = schools ? copy(total === 1 ? 'university' : 'universities', '所大学') : copy(total === 1 ? 'award' : 'awards', '项奖学金')
  const last = Math.min(offset + limit, total)
  const range = total > 0 && offset < total
    ? copy(`Showing ${offset + 1}–${last} of ${total} ${noun}`, `第 ${offset + 1}–${last} 条，共 ${total} ${noun}`)
    : copy('No results on this page', '本页无结果')
  return <>
    <h2 className={className} id={`explore-${kind}-results`} aria-label={title} tabIndex={-1}>{children}</h2>
    <span className="sr-only" role="status" aria-atomic="true">{!busy && !error && range}</span>
  </>
}

/** Numbered pages with a window around the current one, instead of bare prev/next. */
export function Pager({offset, limit, total, go, noun}:{
  offset: number
  limit: number
  total: number
  go: (offset: number) => void
  noun: string
}) {
  const pages = Math.max(1, Math.ceil(total / limit))
  const current = Math.min(pages, Math.floor(offset / limit) + 1)
  const firstRow = (current - 1) * limit + 1
  const lastRow = Math.min(total, current * limit)
  const slots = pageSlots(current, pages)
  const jump = (page: number) => go(Math.max(0, (page - 1) * limit))
  return <nav className={styles.pager} aria-label={copy('Pages', '分页')}>
    <span className={styles.pagerRange}>{copy(`${firstRow}–${lastRow} of ${total} ${noun}`, `第 ${firstRow}–${lastRow} 条，共 ${total} 条`)}</span>
    <div className={styles.pagerPages}>
      <button type="button" className={styles.pagerStep} disabled={current === 1}
        aria-label={copy('Previous page', '上一页')} onClick={() => jump(current - 1)}>
        <ChevronLeft size={14} aria-hidden="true"/>
      </button>
      {slots.map((page, index) => page === 'gap'
        ? <span className={styles.pagerGap} key={`gap-${index}`} aria-hidden="true">…</span>
        : <button type="button" key={page} className={styles.pagerPage} data-current={page === current}
            aria-current={page === current ? 'page' : undefined}
            aria-label={copy(`Page ${page}`, `第 ${page} 页`)} onClick={() => jump(page)}>{page}</button>)}
      <button type="button" className={styles.pagerStep} disabled={current >= pages}
        aria-label={copy('Next page', '下一页')} onClick={() => jump(current + 1)}>
        <ChevronRight size={14} aria-hidden="true"/>
      </button>
    </div>
  </nav>
}
