'use client'

import {ChevronRight, FileText, Search} from 'lucide-react'
import {useLayoutEffect, useRef, useState, type ReactNode} from 'react'
import {currentLanguage, t} from '@/lib/language'
import type {ResponseOf, WritingListingSchema} from '@/lib/response-schemas'
import styles from './draft-catalogue.module.css'

type Drafts = ResponseOf<typeof WritingListingSchema>['entries']
const pageSize = 20

export type DraftPosition = {id: string; query: string}

export function DraftCatalogue({entries, blocked, open, create, position}: {
  position: DraftPosition | null
  entries: Drafts
  blocked: boolean
  open: (item: DraftPosition) => void
  create: ReactNode
}) {
  const [query, setQuery] = useState(position?.query ?? '')
  const heading = useRef<HTMLHeadingElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const english = currentLanguage() === 'en'
  const title = english ? 'Drafts' : '文稿'
  const placeholder = english ? 'Search drafts' : '搜索文稿'
  const needle = query.trim().normalize('NFKC').toLowerCase()
  const matches = entries.filter(item => item.title.normalize('NFKC').toLowerCase().includes(needle))
  const [offset, setOffset] = useState(() => {
    const index = matches.findIndex(item => item.draft_id === position?.id)
    return Math.floor(Math.max(0, index) / pageSize) * pageSize
  })
  useLayoutEffect(() => {
    if (!position) {
      if (!entries.length) heading.current?.focus({preventScroll:true})
      return
    }
    const target = list.current?.querySelector<HTMLButtonElement>('[data-last-open]') ?? heading.current
    target?.focus({preventScroll:true})
    target?.scrollIntoView({block:'nearest'})
  }, [position, entries.length])
  function changePage(next: number) {
    setOffset(next)
    heading.current?.focus({preventScroll:true})
    heading.current?.scrollIntoView({block:'start'})
  }
  const dates = new Intl.DateTimeFormat(english ? 'en' : 'zh-CN', {dateStyle: 'medium', timeStyle: 'short'})
  const end = Math.min(offset + pageSize, matches.length)

  return <section className={styles.catalogue} aria-labelledby="drafts-heading">
    <header>
      <h1 ref={heading} id="drafts-heading" tabIndex={-1}>{title}</h1>
      {create}
    </header>
    {!entries.length && <p role="status">{english ? 'No saved drafts yet.' : '还没有保存的文稿。'}</p>}
    {entries.length > 0 && <label className={styles.find}>
      <Search size={17} aria-hidden="true"/>
      <input type="search" data-paper-field aria-label={placeholder} placeholder={placeholder} value={query}
        onChange={event => {setQuery(event.target.value); setOffset(0)}}/>
      <span aria-live="polite">{english ? matches.length === 1 ? '1 draft' : `${matches.length} drafts` : `${matches.length} 篇`}</span>
    </label>}
    {entries.length > 0 && !matches.length && <p role="status">{english ? 'No titles match your search.' : '没有匹配的文稿标题。'}</p>}
    <ul ref={list}>
      {matches.slice(offset, end).map(item => <li key={item.draft_id}>
        <button type="button" disabled={blocked} data-last-open={item.draft_id === position?.id || undefined}
          onClick={() => open({id:item.draft_id,query})}
          aria-label={`${english ? 'Open draft' : '打开文稿'}: ${item.title}`} aria-describedby={`draft-meta-${item.draft_id}`}>
          <FileText size={19} aria-hidden="true"/>
          <span className={styles.title}>{item.title}</span>
          <span className={styles.meta} id={`draft-meta-${item.draft_id}`}>
            {item.updated_at && <time dateTime={item.updated_at}>{dates.format(new Date(item.updated_at))}</time>}
            <span>{english ? 'Version' : '版本'} {item.version}</span>
          </span>
          <ChevronRight size={16} aria-hidden="true"/>
        </button>
      </li>)}
    </ul>
    {matches.length > pageSize && <footer>
      <button className="outline-button" disabled={blocked || !offset} onClick={()=>changePage(offset-pageSize)}>{t('上一页')}</button>
      <span>{offset+1}–{end} / {matches.length}</span>
      <button className="outline-button" disabled={blocked || end === matches.length} onClick={()=>changePage(end)}>{t('下一页')}</button>
    </footer>}
  </section>
}
