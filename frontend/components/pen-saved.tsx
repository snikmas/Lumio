'use client'

import {useEffect, useRef, type ReactNode} from 'react'
import {ArrowRight,Check,Download,X} from 'lucide-react'
import {catalogueText} from '@/lib/catalogue-display'
import {PublicName} from '@/lib/academic-names'
import type {Opportunity,SavedItem} from '@/lib/catalogue'
import {readComparisons, type SavedComparison} from '@/lib/funding-comparisons'
import {useCatalogueRead} from '@/lib/use-catalogue'
import {lengthOf, opportunityDates, opportunityValue, originalBenefit, savedSourceWarning} from '@/lib/opportunity-facts'
import {downloadText, savedCsv, type SavedSchool} from '@/lib/saved-export'
import {leadNames, savedSearch} from '@/lib/saved-search'
import {publicName} from '@/lib/public-names'
import {ResearchLeads, useSavedSources} from './source-bookmarks'
import {NoteEditor} from './discovery-notes'
import {FamilyPreview} from './saved-family-preview'
import {copy} from './pen-explore-controls'
import {DeviceLeads, useLeads} from './funding-leads'
import {LibraryIntro} from './library-intro'
import {WorkspaceComparisons, type ComparisonBookmarks} from './workspace-funding'
import styles from './pen-saved.module.css'

export type SavedKind = 'all' | 'programme' | 'scholarship'
type Compare = {entries: Opportunity[]; selected: string[]; toggle: (id: string) => void; clear: () => void; full: boolean}
type SaveNote = (item: SavedItem, value: string, revision: number) => Promise<boolean>

export type ComparisonFocus = {id: string; done: () => void}

export function PenSaved({query,onQuery,comparisonFocus,bookmarks,kind,onKind,counts,courses,awards,schools,compare,savedItems,onOpen,onRemove,onNote,onOpenUniversity,onRemoveSchool,onExplore,onPlan,onPrepare,onExport,blocked=false,loading,readFailed=false,
  uncertain=false, today=new Date(), renderPreparation, hasApplications}:{
  query: string
  onQuery: (query: string) => void
  comparisonFocus?: ComparisonFocus
  bookmarks?: ComparisonBookmarks
  kind: SavedKind
  onKind: (kind: SavedKind) => void
  counts: {all: number; programme: number; scholarship: number; schools: number}
  courses: Opportunity[]
  awards: Opportunity[]
  schools: SavedSchool[]
  compare: Compare
  savedItems: SavedItem[]
  onOpen: (item: Opportunity, target: HTMLButtonElement) => void
  onRemove: (item: Opportunity) => void
  onNote: SaveNote
  uncertain?: boolean
  today?: Date
  renderPreparation?: (item: SavedComparison) => ReactNode
  hasApplications?: boolean
  onOpenUniversity: (id: string, target: HTMLButtonElement) => void
  onRemoveSchool: (id: string) => void
  onExplore: () => void
  onPlan: () => void
  onPrepare: (item: Opportunity, target: HTMLButtonElement) => void
  onExport?: () => void
  blocked?: boolean
  loading: boolean
  readFailed?: boolean
}) {
  const searchInput = useRef<HTMLInputElement>(null)
  const search = savedSearch(query)
  const filtering = Boolean(query.trim()) && !comparisonFocus
  const byId = new Map(savedItems.map(item => [item.opportunity_id, item]))
  const {saved: leads, loaded, writable, message} = useLeads()
  const comparisons = useCatalogueRead(readComparisons)
  const workspaceLeads = comparisons.data ?? []
  useEffect(() => {
    if (!comparisonFocus || comparisons.loading || comparisons.error) return
    if (query) onQuery('')
    const card = document.getElementById('saved-comparison-' + comparisonFocus.id)
    if (card) {
      card.focus({preventScroll: true})
      card.scrollIntoView({block: 'start'})
    }
    comparisonFocus.done()
  }, [comparisonFocus, comparisons.loading, comparisons.error, query, onQuery])
  const sources = useSavedSources()
  const links = sources.data ?? []
  const typedLinks = links.filter(({snapshot}) => kind === 'all' || snapshot.selection.kind === kind)
  const programmeLinks = links.filter(({snapshot}) => snapshot.selection.kind === 'programme').length
  const courseCount = counts.programme + programmeLinks
  const awardCount = counts.scholarship + links.length - programmeLinks
  const reading = loading || !loaded || (!sources.data && sources.loading) || (comparisons.data === null && comparisons.loading)
  const complete = !reading && !readFailed && !sources.error && sources.data !== null && writable && !comparisons.error && comparisons.data !== null
  const total = counts.all + counts.schools + leads.length + workspaceLeads.length + links.length
  const title = kind === 'scholarship' ? copy('Saved scholarships', '收藏的奖学金')
    : kind === 'programme' ? copy('Saved courses', '收藏的项目') : copy('Your shortlist', '收藏')
  const visibleLinks = filtering ? typedLinks.filter(search.source) : typedLinks
  const visibleCourses = filtering ? courses.filter(search.opportunity) : courses
  const visibleAwards = filtering ? awards.filter(search.opportunity) : awards
  const visibleSchools = filtering ? schools.filter(school => search.matches(school.name, school.place)) : schools
  const schoolNames = new Map(links.filter(({snapshot}) => snapshot.institution_zh)
    .map(({snapshot}) => [snapshot.selection.university_id, snapshot.institution_zh]))
  const visibleLeads = filtering ? leads.filter(lead =>
    search.matches(schoolNames.get(lead.route.universityId), ...leadNames(lead))) : leads
  const visibleVersions = filtering ? workspaceLeads.filter(item =>
    search.matches(item.comparison_id.slice(0, 10), schoolNames.get(item.snapshot.route.universityId), ...leadNames(item.snapshot))) : workspaceLeads
  const matchCount = visibleLinks.length + (kind === 'scholarship' ? 0 : visibleCourses.length)
    + (kind === 'programme' ? 0 : visibleAwards.length)
    + (kind === 'all' ? visibleSchools.length + visibleLeads.length + visibleVersions.length : 0)
  const picked = compare.entries.length

  const activeTab = useRef<HTMLButtonElement>(null)
  const comparison = useRef<HTMLElement>(null)
  const comparisonTable = useRef<HTMLTableElement>(null)
  function showColumn(index: number) {
    const heading = comparisonTable.current?.tHead?.rows[0]?.cells[index + 1]
    if (!heading) return
    heading.focus({preventScroll:true})
    heading.scrollIntoView({block:'nearest', inline:'end'})
  }
  function exportList() {
    if (!complete) return
    const csv = savedCsv([...courses, ...awards], schools, workspaceLeads, leads, today, byId, links)
    downloadText(csv, 'lumio-saved-list.csv', 'text/csv')
    onExport?.()
  }

  return <section className={styles.page} aria-label={copy('Saved list', '收藏列表')}>
    <header className={styles.head}>
      <div className={styles.headText}>
        <h1>{title}</h1>
        {picked > 0 && <p role="status">{copy(`${picked} selected for comparison`, `已选择 ${picked} 项进行对比`)}</p>}
      </div>
      {picked >= 2 && <div className={styles.headActions}>
        <button type="button" className={styles.ghost} onClick={() => {
          comparison.current?.focus()
          comparison.current?.scrollIntoView({block: 'start'})
        }}>{copy('View comparison', '查看对比')}</button>
      </div>}
    </header>

    <nav className={styles.kinds} aria-label={copy('Saved type', '收藏类型')}>
      {([['all', copy('All saved', '全部'), total],
        ['programme', copy('Courses', '项目'), courseCount],
        ['scholarship', copy('Scholarships', '奖学金'), awardCount]] as const).map(([value, label, count]) =>
        <button key={value} ref={kind === value ? activeTab : undefined} type="button" aria-pressed={kind === value} className={styles.kind} onClick={() => onKind(value)}>
          {label} {(complete || count > 0) && <span className={styles.kindCount}>{count}</span>}
        </button>)}
    </nav>

    {(total > 0 || query) && <div className={styles.search}>
      <input type="search" ref={searchInput} aria-label={copy('Search saved items', '搜索收藏')}
        placeholder={copy('Search saved items', '搜索收藏')} value={query} onChange={event => onQuery(event.target.value)}/>
      {query && <button type="button" className={styles.ghost} onClick={() => {
        onQuery('')
        searchInput.current?.focus()
      }}>{copy('Clear search', '清除搜索')}</button>}
    </div>}
    {complete && filtering && <p role="status" className={styles.status}>
      {matchCount === 0 ? copy('No saved items match.', '无匹配的收藏')
        : copy(matchCount === 1 ? '1 match' : `${matchCount} matches`, `找到 ${matchCount} 项`)}
    </p>}
    {reading && <p className={styles.status} role="status">{copy('Reading your saved list…', '正在读取收藏…')}</p>}

    {message && <p role="status">{message}</p>}
    {comparisons.error && <p role="alert">{copy('Could not read workspace comparisons.', '无法读取工作区比较。')}{' '}
      <button type="button" className={styles.ghost} onClick={() => void comparisons.load()}>{copy('Retry', '重试')}</button></p>}
    {kind === 'all' && <WorkspaceComparisons bookmarks={bookmarks} renderPreparation={renderPreparation} items={visibleVersions} onCompare={onExplore}/>}
    {kind === 'all' && <DeviceLeads saved={visibleLeads} onCompare={onExplore}/>}
    <ResearchLeads resource={sources} items={visibleLinks} blocked={uncertain || blocked}
      onRemoved={() => activeTab.current?.focus()}/>
    {complete && !filtering && (total > 0) && kind !== 'all' && !counts[kind] && !visibleLinks.length && <div className={styles.status}>
      <p>{kind === 'programme' ? copy('No courses saved yet.', '尚未收藏项目。') : copy('No scholarships saved yet.', '尚未收藏奖学金。')}</p>
      <button type="button" className={styles.ghost} onClick={() => onKind('all')}>{copy('View all saved options', '查看全部收藏')}</button>
    </div>}
    {complete && !filtering && total === 0 && <LibraryIntro library="saved"
      title={copy('Save your first option', '收藏第一个选项')}
      description={copy('Use the bookmark in Explore to keep universities, programmes and scholarships together here.', '在探索页点击收藏图标，即可在这里查看大学、项目和奖学金。')}>
      <button type="button" className={styles.primary} onClick={onExplore}>{copy('Explore universities', '去探索大学')} <ArrowRight size={14}/></button>
    </LibraryIntro>}

    {([['programme', visibleCourses], ['scholarship', visibleAwards]] as const).map(([type, items]) => {
      if (!items.length || (kind !== 'all' && kind !== type)) return null
      const scholarship = type === 'scholarship'
      return <div key={type} className={styles.block}>
        <div className={styles.blockHead}>
          <h2>{scholarship ? copy('Scholarships', '奖学金') : copy('Courses', '项目')}</h2><span>{items.length}</span>
        </div>
        <div className={styles.table}>
          <div className={styles.rowHead} aria-hidden="true">
            <span>{scholarship ? copy('Award', '奖学金') : copy('Programme', '项目')}</span>
            <span>{copy('Dates', '申请日期')}</span>
            <span>{scholarship ? copy('Benefit', '资助内容') : copy('Tuition', '学费')}</span>
            <span>{copy('Length', '学制')}</span>
            <span>{copy('Compare', '对比')}</span>
            <span/>
          </div>
          {items.map(item => <SavedRow key={item.opportunity_id} item={item} compare={compare}
            saved={byId.get(item.opportunity_id)} blocked={blocked} uncertain={uncertain} today={today}
            onNote={onNote} onOpen={onOpen} onRemove={onRemove} onPrepare={scholarship ? undefined : onPrepare}/>)}
        </div>
      </div>
    })}

    {(kind === 'all' && visibleSchools.length > 0) && <div className={styles.block}>
      <div className={styles.blockHead}><h2>{copy('Universities', '大学')}</h2><span>{visibleSchools.length}</span></div>
      <div className={styles.table}>
        {visibleSchools.map(school => <div key={school.id} className={styles.schoolRow}>
          <div>
            <button type="button" id={`university-${school.id}`} className={styles.name} onClick={event => onOpenUniversity(school.id, event.currentTarget)}>{school.name}</button>
            {school.place && <p>{school.place}</p>}
          </div>
          <button type="button" className={styles.remove} aria-label={copy(`Remove ${school.name} from saved`, `取消收藏：${school.name}`)} onClick={() => onRemoveSchool(school.id)}><X size={13}/></button>
        </div>)}
      </div>
    </div>}

    {picked > 0 && <section ref={comparison} tabIndex={-1} className={styles.compare} aria-label={copy('Side by side', '并排对比')}>
      <header className={styles.compareHead}>
        <div><h2>{copy('Side by side', '并排对比')}</h2><p>{picked} {copy('of 4 selected', '项已选中，最多 4 项')}</p></div>
        <button type="button" className={styles.clear} onClick={compare.clear}>{copy('Clear selection', '清空对比')}</button>
      </header>
      {picked === 1 && <p>{copy('Choose another option to compare.', '再选择一项进行对比。')}</p>}
      {picked > 1 && <div className={styles.columns} role="group" aria-label={copy('Show option', '查看选项')}>
        <span>{copy('Show option', '查看选项')}</span>
        {compare.entries.map((item, index) => <button type="button" className="outline-button" key={item.opportunity_id}
          aria-label={copy(`Show option ${index + 1} · ${publicName(item)}`, `查看第 ${index + 1} 项 · ${publicName(item)}`)}
          onClick={() => showColumn(index)}>{index + 1}</button>)}
      </div>}
      <div className={styles.scroll} role="region" aria-label={copy('Comparison table', '对比表格')} tabIndex={0}>
        <table ref={comparisonTable}>
          <thead><tr>
            <th scope="col">{copy('Option', '选项')}</th>
            {compare.entries.map(item => <th key={item.opportunity_id} scope="col" tabIndex={-1}>
              <div className={styles.compareCol}>
                <span><PublicName record={item}/></span>
                <button type="button" aria-label={copy(`Remove ${publicName(item)} from comparison`, `移出对比：${publicName(item)}`)}
                  onClick={() => {
                    compare.toggle(item.opportunity_id)
                    if (picked > 1) comparison.current?.focus()
                  }}><X size={16}/></button>
              </div>
            </th>)}
          </tr></thead>
          <tbody>
            {([
              [copy('Tuition or benefit', '学费或资助'), (item: Opportunity) => <><strong>{valueLabel(item)}</strong><br/>{opportunityValue(item)}</>],
              [copy('Dates', '申请日期'), (item: Opportunity) => <SavedDates item={item} today={today} saved={byId.get(item.opportunity_id)}/>],
              [copy('Length', '学制'), (item: Opportunity) => lengthOf(item) ?? copy('Not recorded', '未记录')],
              [copy('Requirements', '申请要求'), (item: Opportunity) => {
                const requirements = item.catalogue.requirements
                const conditions = item.scholarship?.conditions ?? []
                if (!requirements.length && !conditions.length) return copy('Not recorded', '未记录')
                return <>
                  {requirements.length > 0 && <p>{requirements.length} {copy('recorded', '项已记录')}</p>}
                  {conditions.map((condition,i) => <p key={i}>{catalogueText(condition)}</p>)}
                </>
              }],
            ] as const).map(([label, value]) => <tr key={label}>
              <th scope="row">{label}</th>
              {compare.entries.map(item => <td key={item.opportunity_id}>{value(item)}</td>)}
            </tr>)}
          </tbody>
        </table>
      </div>
    </section>}

    {(total > 0 || hasApplications !== false) && <footer className={styles.sharing}>
      {total > 0 && <section aria-label={copy('Sharing and export', '分享与导出')}>
        <h2>{copy('Sharing and export', '分享与导出')}</h2>
        <div className={styles.shareOptions}>
          {workspaceLeads.length > 0 && <div>
            <p>{copy('Choose saved versions for a family preview. Add estimates and personal dates only if you choose; notes stay private.',
              '选择保存版本生成家庭预览。可自选加入估算费用和个人日期，备注始终保密。')}</p>
            <FamilyPreview items={workspaceLeads} today={today}/>
          </div>}
          <div>
            <p>{copy('Export includes sources and excludes private notes and estimates.',
              '导出清单包含来源，不含个人备注和费用估算。')}</p>
            <button type="button" className={styles.ghost} disabled={!complete} onClick={exportList}><Download size={13}/>{filtering ? copy('Export full list', '导出全部收藏') : copy('Export list', '导出列表')}</button>
          </div>
        </div>
      </section>}
      {(hasApplications !== false || !workspaceLeads.length) && <button type="button" className={styles.ghost} onClick={onPlan}>{copy('View applications', '查看申请')} <ArrowRight size={13}/></button>}
    </footer>}
  </section>
}

function valueLabel(item: Opportunity) {
  return item.kind === 'scholarship' ? copy('Benefit', '资助内容') : copy('Tuition', '学费')
}

function SavedDates({item, today, saved}: {item: Opportunity; today: Date; saved?: SavedItem}) {
  const dates = opportunityDates(item, today, saved)
  const warning = savedSourceWarning(saved)
  return <>
    {warning && <strong className={styles.cell}>{warning}</strong>}
    {dates.length ? dates.map(({label, countdown}) =>
      <span key={label} className={styles.cell} data-soon={Boolean(countdown)}>
        {label}{countdown && <small>{countdown}</small>}
      </span>) : copy('Dates unverified', '日期待核实')}
  </>
}

function SavedRow({item, compare, saved, blocked, uncertain, today, onNote, onOpen, onRemove, onPrepare}: {
  item: Opportunity
  compare: Compare
  saved?: SavedItem
  blocked: boolean
  uncertain: boolean
  today: Date
  onNote: SaveNote
  onOpen: (item: Opportunity, target: HTMLButtonElement) => void
  onRemove: (item: Opportunity) => void
  onPrepare?: (item: Opportunity, target: HTMLButtonElement) => void
}) {
  const selected = compare.selected.includes(item.opportunity_id)
  const name = publicName(item)
  const original = originalBenefit(item)
  const place = [item.target.institution, item.target.country].filter(Boolean).join(' · ')
  return <div className={styles.row} data-saved-id={item.opportunity_id}>
    <div className={styles.nameBlock}>
      <button type="button" id={`title-${item.opportunity_id}`} className={styles.name} onClick={event => onOpen(item, event.currentTarget)}>{name}</button>
      {place && <p>{place}</p>}
      {onPrepare && <button type="button" id={`prepare-${item.opportunity_id}`} className={styles.noteAdd} disabled={blocked} onClick={event => onPrepare(item, event.currentTarget)}>
        {copy('Start preparation', '开始准备')}
      </button>}
      {saved && <NoteEditor item={saved} inlineFor={name} blocked={blocked} uncertain={uncertain}
        onSave={(value, revision) => onNote(saved, value, revision)}/>}
    </div>
    <div className={styles.cell}><SavedDates item={item} today={today} saved={saved}/></div>
    <div className={styles.cell}><strong className={styles.mobile}>{valueLabel(item)}</strong>{opportunityValue(item)}
      {original && <details><summary>{copy('Original benefit wording', '资助说明原文')}</summary>{original}</details>}
    </div>
    <div className={styles.length}>{lengthOf(item) ?? '—'}</div>
    <button type="button" className={styles.check} aria-pressed={selected} disabled={!selected && compare.full}
      aria-label={selected ? copy(`Remove ${name} from comparison`, `移出对比：${name}`) : copy(`Add ${name} to comparison`, `加入对比：${name}`)}
      onClick={() => compare.toggle(item.opportunity_id)}>
      <span className={styles.box} data-checked={selected} aria-hidden="true">{selected && <Check size={14}/>}</span>
      <span className={styles.mobile}>{selected ? copy('Selected', '已选') : copy('Compare', '对比')}</span>
    </button>
    <button type="button" className={styles.remove} aria-label={copy(`Remove ${name} from saved`, `取消收藏：${name}`)}
      onClick={() => onRemove(item)}><X size={16}/></button>
  </div>
}
