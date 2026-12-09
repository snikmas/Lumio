'use client'

import {useEffect,useMemo,useRef,useState,type ReactNode} from 'react'
import {
  AlertCircle,ArrowUpRight,Check,ChevronDown,ChevronLeft,ChevronRight,ExternalLink,LayoutGrid,List as ListIcon,Plus,Search,SlidersHorizontal,Sparkles,X,
} from 'lucide-react'
import {PublicName,useAcademicLabel} from '@/lib/academic-names'
import {
  countryLabel,degreeLabels,nextCatalogueDeadline,type Opportunity,type University,
} from '@/lib/catalogue'
import {RESULT_PAGE_SIZES, type CatalogueViewState} from '@/lib/catalogue-view-state'
import type {ExploreScholarship,ExploreUniversity} from '@/lib/explore-catalogue'
import {currentLanguage} from '@/lib/language'
import type {SavedItem} from '@/lib/catalogue'
import {awardLevel as awardLevelOf, type ProfileIntent} from '@/lib/profile-intent'
import {money,shortDate,tuitionOf} from '@/lib/opportunity-facts'
import {universityMedia} from '@/lib/university-media'
import {scholarshipCallState} from '@/lib/catalogue-content'
import {AwardDestination} from './scholarship-content'
import styles from './pen-explore.module.css'

const en = () => currentLanguage() === 'en'
const copy = (english: string, chinese: string) => en() ? english : chinese

/** Filters store several choices as one comma-separated value. */
const listOf = (value: string) => value ? value.split(',').filter(Boolean) : []
const withValue = (value: string, list: string[]) => list.includes(value)
  ? list.filter(item => item !== value)
  : [...list, value]

/** A consistent 56px tile: the real campus photograph when the media catalogue has one. */
function crestOf(name: string) {
  const latin = name.replace(/[^A-Za-z\s]/g, ' ').trim().split(/\s+/).filter(Boolean)
  if (latin.length >= 2) return (latin[0][0] + latin[1][0]).toUpperCase()
  if (latin.length === 1) return latin[0].slice(0, 2).toUpperCase()
  return (name.match(/[\u4e00-\u9fff]/g) ?? []).slice(0, 2).join('') || '·'
}

function Thumb({university, name}:{university: University; name: string}) {
  const media = universityMedia[university.university_id]
  const [failed, setFailed] = useState<string>()
  const photo = media?.image && media.image !== failed ? media.image : undefined
  const tint = [...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4
  return <span className={styles.thumb} data-photo={Boolean(photo)} data-tint={photo ? undefined : tint} aria-hidden="true">
    {photo
      ? <img src={photo} alt="" loading="lazy" onError={() => setFailed(photo)}/>
      : <span className={styles.crest}>{crestOf(name)}</span>}
  </span>
}

/** The card face: the campus photograph, or the monogram when no photograph is held. */
function Shot({university, name}:{university: University; name: string}) {
  const media = universityMedia[university.university_id]
  const [failed, setFailed] = useState<string>()
  const photo = media?.image && media.image !== failed ? media.image : undefined
  return <div className={styles.shot}>
    {photo ? <img src={photo} alt="" loading="lazy" onError={() => setFailed(photo)}/> : null}
    {photo ? null : <span className={styles.shotCrest} aria-hidden="true">{crestOf(name)}</span>}
  </div>
}

function durationOf(item?: Opportunity | null) {
  const mode = item?.target.study_mode || ''
  const months = mode.match(/(\d+)\s*month/i)
  if (months) return copy(`${months[1]} months`, `${months[1]} 个月`)
  const years = mode.match(/(\d+)\s*year/i)
  if (years) return copy(`${years[1]} years`, `${years[1]} 年`)
  return null
}

function rowDate(value?: string | null) {
  const date = value?.slice(0, 10)
  if (!date) return null
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return null
  return new Intl.DateTimeFormat(en() ? 'en-GB' : 'zh-CN', {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'}).format(parsed)
}

function longDate(value?: string | null, time?: string | null) {
  const date = value?.slice(0, 10)
  if (!date) return null
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return null
  const formatted = new Intl.DateTimeFormat(en() ? 'en-GB' : 'zh-CN', {day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'}).format(parsed)
  return time ? `${formatted}, ${time}` : formatted
}

type Chip = {key: string; label: string; remove: () => void}

/** Values inside one group are a set: ticking a second one never replaces the first. */
function ChoiceGroup({legend, values, options, onToggle, scroll, selected}:{
  legend: string
  values: string[]
  options: {value: string; label: string; count?: number}[]
  onToggle: (value: string) => void
  scroll?: boolean
  selected?: number
}) {
  return <fieldset className={styles.group}>
    <legend className={styles.key}>{legend}{selected ? <i className={styles.sel}>{selected}</i> : null}</legend>
    <div className={scroll ? styles.choiceScroll : styles.choiceList}>
      {options.map(option => {
        const on = values.includes(option.value)
        return <label key={option.value} className={styles.choice} data-checked={on}>
          <input type="checkbox" checked={on} onChange={() => onToggle(option.value)}/>
          <span className={styles.box} aria-hidden="true">{on ? <Check size={10}/> : null}</span>
          <span className={styles.choiceLabel}>{option.label}</span>
          {typeof option.count === 'number' ? <span className={styles.optCount}>{option.count}</span> : null}
        </label>
      })}
    </div>
  </fieldset>
}

/** A long group: the folded remainder opens on request, choices stay visible either way. */
function LongChoiceGroup({legend, values, options, onToggle, folded}:{
  legend: string
  values: string[]
  options: {value: string; label: string; count?: number}[]
  onToggle: (value: string) => void
  folded?: number
}) {
  // Controlled, so a filter that re-renders the rail never folds the list shut.
  const [expanded, setExpanded] = useState(false)
  const row = (option: {value: string; label: string; count?: number}) => {
    const on = values.includes(option.value)
    return <label key={option.value} className={styles.choice} data-checked={on}>
      <input type="checkbox" checked={on} onChange={() => onToggle(option.value)}/>
      <span className={styles.box} aria-hidden="true">{on ? <Check size={10}/> : null}</span>
      <span className={styles.choiceLabel}>{option.label}</span>
      {typeof option.count === 'number' ? <span className={styles.optCount}>{option.count}</span> : null}
    </label>
  }
  const primary = options.slice(0, folded ?? 6)
  // A chosen option stays visible even when it sits past the fold of the short list.
  const pinned = options.filter(option => values.includes(option.value) &&
    !primary.some(shown => shown.value === option.value))
  const first = [...primary.slice(0, Math.max((folded ?? 6) - pinned.length, 3)), ...pinned]
  const rest = options.filter(option => !first.some(shown => shown.value === option.value))
  return <fieldset className={styles.group}>
    <legend className={styles.key}>{legend}{values.length ? <i className={styles.sel}>{values.length}</i> : null}</legend>
    <div className={`${styles.choiceList} ${styles.wrap}`}>{first.map(row)}</div>
    {rest.length ? <details className={styles.more} open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>{copy(`Show ${rest.length} more`, `展开其余 ${rest.length} 项`)}</summary>
      <div className={`${styles.choiceList} ${styles.wrap}`}>{rest.map(row)}</div>
    </details> : null}
  </fieldset>
}

/** Page numbers to show: everything on short sets, a window plus ambos on long ones. */
function pageSlots(current: number, pages: number): (number | 'gap')[] {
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

/** Numbered pages with a window around the current one, instead of bare prev/next. */
function Pager({offset, limit, total, go, noun}:{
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


export function PenUniversities({matches,total,entries,view,update,countries,facets,onOpenUniversity,onAsk,renderBookmark,onBookmarkChange,loading,updating,error,onRetry,pagination,intent}:{
  matches: ExploreUniversity[]
  total: number
  entries: Opportunity[]
  view: CatalogueViewState
  update: (patch: Partial<CatalogueViewState>) => void
  countries: string[]
  facets?: {degrees: string[]; subjects: string[]; languages?: string[]}
  onOpenUniversity: (id: string, opener?: HTMLElement | null) => void
  onAsk?: () => void
  renderBookmark: (university: University, name: string) => ReactNode
  onBookmarkChange?: (id: string) => void
  loading: boolean
  updating?: boolean
  error: boolean
  onRetry: () => void
  pagination: {offset: number; limit: number; go: (offset: number) => void}
  intent: ProfileIntent | null
}) {
  void onBookmarkChange
  void onAsk
  const label = useAcademicLabel()
  /** Days ahead the next deadline may fall; 0 means any date. */
  const [closing, setClosing] = useState(0)
  const [maxTuition, setMaxTuition] = useState<number | null>(null)
  const [sort, setSort] = useState<'default' | 'az' | 'country'>('default')
  const [withinBudget, setWithinBudget] = useState(false)
  const [layout, setLayout] = useState<'list' | 'cards'>('cards')
  // Narrow screens collapse the filter column so results are not pushed off the first screen.
  const [panelOpen, setPanelOpen] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const dismissed = useRef(false)
  const today = new Date().toISOString().slice(0, 10)
  const budget = intent?.budget ?? null
  // Without a degree or destination the page is just a catalogue, not a match set.
  const fromProfile = Boolean(intent?.degree || intent?.country)

  // Remember the applicant's preferred result shape between visits.
  useEffect(() => {
    try { if (localStorage.getItem('lumio-explore-layout') === 'list') setLayout('list') } catch {}
  }, [])
  function chooseLayout(next: 'list' | 'cards') {
    setLayout(next)
    try { localStorage.setItem('lumio-explore-layout', next) } catch {}
  }

  const byUniversity = useMemo(() => {
    const map = new Map<string, Opportunity[]>()
    for (const entry of entries) if (entry.university_id) {
      const list = map.get(entry.university_id) ?? []
      list.push(entry)
      map.set(entry.university_id, list)
    }
    return map
  }, [entries])

  const cards = matches.flatMap(match => match.university ? [{
    match,
    university: match.university,
    entries: byUniversity.get(match.university.university_id) ?? [],
    programmes: match.matching_programmes,
  }] : [])

  const tuitionValues = cards.flatMap(card => {
    for (const entry of card.entries) {const price = tuitionOf(entry); if (price) return [Number(price.amount)]}
    return []
  })
  const tuitionCeiling = tuitionValues.length ? Math.max(...tuitionValues) : null
  const tuitionFloor = tuitionValues.length ? Math.min(...tuitionValues) : null

  const intakeOptions = useMemo(() => Array.from(new Set(
    entries.map(entry => entry.target.intake?.match(/\b(20\d{2})\b/)?.[1]).filter((value): value is string => Boolean(value)),
  )).sort(), [entries])

  const degreeValues = listOf(view.degree)
  const countryValues = listOf(view.country)
  const subjectValues = listOf(view.subject)
  const languageValues = listOf(view.language)
  const intakeValues = listOf(view.intake)
  const setDegree = (next: string[]) => update({degree: next.join(','), offset: 0, scrollY: 0})
  const setCountry = (next: string[]) => update({country: next.join(','), offset: 0, scrollY: 0})
  const setSubject = (next: string[]) => update({subject: next.join(','), offset: 0, scrollY: 0})
  const setLanguage = (next: string[]) => update({language: next.join(','), offset: 0, scrollY: 0})
  const setIntake = (next: string[]) => update({intake: next.join(','), offset: 0, scrollY: 0})
  const setPageSize = (limit: number) => update({limit, offset: 0, scrollY: 0})

  /** Budget only compares like with like: a different currency is not a verdict. */
  const inBudget = (cost: {amount: string | null; currency: string} | null) => {
    const fee = Number(cost?.amount)
    return Boolean(budget && cost?.currency && budget.period === 'year' && Number.isFinite(fee) && fee > 0 && cost.currency === budget.currency && fee <= budget.amount)
  }
  const daysUntil = (date: string) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000)

  // Groups are applied by the API: union inside a group, narrowing across groups.
  const visible = cards.filter(card => {
    if (view.intake && !card.entries.some(entry => intakeValues.some(year => (entry.target.intake ?? '').includes(year)))) return false
    if (maxTuition !== null) {
      const first = card.entries.map(tuitionOf).find(Boolean)
      if (!first) return false
      if (Number(first.amount) > maxTuition) return false
    }
    const deadline = card.entries.map(entry => nextCatalogueDeadline(entry, today)).find(entry => entry?.date)
    if (withinBudget && !inBudget(card.entries.map(tuitionOf).find(Boolean) ?? null)) return false
    if (closing) {
      if (!deadline?.date) return false
      const days = daysUntil(deadline.date)
      if (days < 0 || days > closing) return false
    }
    return true
  }).sort((a, b) => sort === 'az' ? label(a.university.name).localeCompare(label(b.university.name))
    : sort === 'country' ? (a.university.country || '').localeCompare(b.university.country || '') || label(a.university.name).localeCompare(label(b.university.name))
    : 0)

  const subjectOptions = (facets?.subjects ?? []).slice(0, 60)
    .map(subject => ({value: subject, label: label(subject)}))
  const countryOptions = countries.slice().sort((a, b) => countryLabel(a).localeCompare(countryLabel(b)))
    .map(country => ({value: country, label: countryLabel(country)}))
  const degreeOptions = [
    {value: 'bachelor', label: degreeLabels.bachelor},
    {value: 'master', label: degreeLabels.master},
    {value: 'phd', label: degreeLabels.phd},
    ...(facets?.degrees?.includes('other') ? [{value: 'other', label: copy('Other', '其他')}] : []),
  ]
  // The record itself decides: a programme titled in Chinese is Chinese-taught.
  const languageOptions = [
    {value: 'english', label: copy('English', '英语')},
    {value: 'chinese', label: copy('Chinese', '中文')},
  ].filter(option => (facets?.languages ?? ['chinese', 'english']).includes(option.value))

  const advancedCount = intakeValues.length + (maxTuition !== null ? 1 : 0) + (closing ? 1 : 0) + (withinBudget ? 1 : 0)
  const filterCount = degreeValues.length + countryValues.length + subjectValues.length
    + languageValues.length + advancedCount + (view.query ? 1 : 0)
  const cleared = filterCount === 0

  // Apply the confirmed profile once per session while the applicant has no
  // filters of their own. "Show all" is remembered as a deliberate choice.
  useEffect(() => {
    if (!intent) return
    try { if (sessionStorage.getItem('wren-explore-defaults-dismissed') === '1') dismissed.current = true } catch {}
  }, [intent])
  useEffect(() => {
    if (!intent || dismissed.current || loading) return
    if (view.degree || view.country || view.subject || view.language || view.query || view.intake || maxTuition !== null || closing) return
    if (intent.degree === 'bachelor' && intent.country === 'China') {
      update({degree: 'bachelor', country: 'China', language: 'chinese', offset: 0, scrollY: 0})
    } else if (intent.degree) {
      update({degree: intent.degree, ...(intent.country ? {country: intent.country} : {}), offset: 0, scrollY: 0})
    }
  }, [intent, loading, view.degree, view.country, view.subject, view.language, view.query, view.intake, maxTuition, closing, update])

  function clear() {
    dismissed.current = true
    try { sessionStorage.setItem('wren-explore-defaults-dismissed', '1') } catch {}
    setMaxTuition(null)
    setClosing(0)
    setWithinBudget(false)
    update({subject: '', degree: '', country: '', language: '', query: '', intake: '', offset: 0, scrollY: 0})
  }

  const applied: Chip[] = [
    ...degreeValues.map(value => ({key: `degree-${value}`, label: degreeLabels[value] || value, remove: () => setDegree(withValue(value, degreeValues))})),
    ...countryValues.map(value => ({key: `country-${value}`, label: countryLabel(value), remove: () => setCountry(withValue(value, countryValues))})),
    ...subjectValues.map(value => ({key: `subject-${value}`, label: label(value), remove: () => setSubject(withValue(value, subjectValues))})),
    ...languageValues.map(value => ({key: `language-${value}`, label: value === 'chinese' ? copy('Chinese-taught', '中文授课') : copy('English-taught', '英语授课'),
      remove: () => setLanguage(withValue(value, languageValues))})),
    ...intakeValues.map(value => ({key: `intake-${value}`, label: value, remove: () => setIntake(withValue(value, intakeValues))})),
    maxTuition !== null ? {key: 'tuition', label: `${copy('Up to', '不超过')} ${money({amount: String(maxTuition), currency: 'GBP'})}`, remove: () => setMaxTuition(null)} : null,
    closing ? {key: 'closing', label: copy(`Closing in ${closing} days`, `${closing} 天内截止`), remove: () => setClosing(0)} : null,
    withinBudget ? {key: 'budget', label: copy('Within your budget', '在你的预算内'), remove: () => setWithinBudget(false)} : null,
    view.query ? {key: 'query', label: `“${view.query}”`, remove: () => update({query: '', offset: 0, scrollY: 0})} : null,
  ].filter((chip): chip is Chip => Boolean(chip))

  const shownTotal = total
  const totalLabel = shownTotal.toLocaleString()
  // Held results keep their wording until the new page lands, so the label never
  // reads "165 match these filters" above a list fetched without them.
  const settledLabel = (() => {
    if (loading && !shownTotal) return copy('Searching…', '搜索中…')
    if (error) return copy('Results unavailable', '结果暂不可用')
    if (shownTotal === 1) {
      if (fromProfile && !filterCount) return copy('1 university matches your profile', '1 所大学符合你的资料')
      return filterCount
        ? copy('1 university matches these filters', '1 所大学符合这些筛选')
        : copy('1 university in the catalogue', '目录中 1 所大学')
    }
    if (fromProfile && !filterCount) return copy(`${totalLabel} universities match your profile`, `${totalLabel} 所大学符合你的资料`)
    return filterCount
      ? copy(`${totalLabel} universities match these filters`, `${totalLabel} 所大学符合这些筛选`)
      : copy(`${totalLabel} universities in the catalogue`, `目录中 ${totalLabel} 所大学`)
  })()
  const [heldLabel, setHeldLabel] = useState(settledLabel)
  useEffect(() => {
    if (!updating) setHeldLabel(settledLabel)
  }, [updating, settledLabel])
  const countLabel = updating ? heldLabel : settledLabel
  const shownChips = applied.slice(0, 6)
  const hiddenChips = applied.length - shownChips.length
  const showAllUniversities = copy('Show all', '显示全部')

  const summary = (() => {
    const degreeLabelsOf = degreeValues.map(value => degreeLabels[value] || value)
    const degree = degreeLabelsOf.length
      ? degreeLabelsOf.length === 1 ? degreeLabelsOf[0]
        : `${degreeLabelsOf.slice(0, -1).join(en() ? ', ' : '、')}${en() ? ' or ' : '或'}${degreeLabelsOf.at(-1)}`
      : intent?.degree ? degreeLabels[intent.degree] : null
    const country = countryValues.length ? countryValues.map(value => countryLabel(value)).join(' · ') : intent?.country ? countryLabel(intent.country) : null
    const intake = view.intake || (intent?.intakeYear ? String(intent.intakeYear) : null)
    const parts = [
      degree ? copy(`${degree} study`, `${degree}学习`) : null,
      country ? copy(`in ${country}`, `在${country}`) : null,
      intake ? copy(`starting ${intake}`, `${intake} 入学`) : null,
      budget ? copy(`within your ${money({amount: String(budget.amount), currency: budget.currency})} budget`, `预算不超过 ${money({amount: String(budget.amount), currency: budget.currency})}`) : null,
    ].filter(Boolean) as string[]
    const base = parts.length
      ? parts.join(en() ? ', ' : '，') + (en() ? '.' : '。')
      : filterCount
        ? copy('Across the whole catalogue.', '覆盖整个目录。')
        : ''
    if (!base) return view.query ? copy(`Matching “${view.query}”.`, `匹配“${view.query}”。`) : ''
    return view.query ? `${copy(`Matching “${view.query}”. `, `匹配“${view.query}”。`)}${base}` : base
  })()

  return <div className={styles.page}>
    <section className={styles.pageHead}>
      <div className={styles.headText}>
        <h1 className={styles.title}>{copy('Universities', '大学')}</h1>
        {summary ? <p className={styles.sub}>{summary}</p> : null}
      </div>
      <div className={styles.seg} role="group" aria-label={copy('Result layout', '结果布局')}>
        <button type="button" aria-pressed={layout === 'cards'} onClick={() => chooseLayout('cards')}>
          <LayoutGrid size={14} aria-hidden="true"/>{copy('Cards', '卡片')}
        </button>
        <button type="button" aria-pressed={layout === 'list'} onClick={() => chooseLayout('list')}>
          <ListIcon size={14} aria-hidden="true"/>{copy('List', '列表')}
        </button>
      </div>
    </section>

    <div className={styles.body}>
      <aside id="university-filters" className={styles.filters} aria-label={copy('Filters', '筛选')} data-open={panelOpen}>
        <div className={styles.filterHead}>
          <h2>{copy('Filters', '筛选')}</h2>
          <button className={styles.clearAll} onClick={clear} disabled={cleared}>
            {cleared ? copy('Clear all', '清除') : `${copy('Clear', '清除')} ${filterCount}`}
          </button>
        </div>

        <label className={styles.searchField}>
          <Search size={14} aria-hidden="true"/>
          <input value={view.query} onChange={event => update({query: event.target.value, offset: 0, scrollY: 0})}
            placeholder={copy('Search', '搜索')} aria-label={copy('Search universities, programmes or cities', '搜索大学、项目或城市')}/>
        </label>

        <ChoiceGroup legend={copy('Degree level', '学位层次')} values={degreeValues} options={degreeOptions}
          selected={degreeValues.length} onToggle={value => setDegree(withValue(value, degreeValues))}/>

        <LongChoiceGroup legend={copy('Subject', '专业方向')} values={subjectValues} options={subjectOptions}
          onToggle={value => setSubject(withValue(value, subjectValues))}/>

        <ChoiceGroup legend={copy('Destination', '国家或地区')} values={countryValues} options={countryOptions} scroll
          selected={countryValues.length} onToggle={value => setCountry(withValue(value, countryValues))}/>

        <ChoiceGroup legend={copy('Taught in', '授课语言')} values={languageValues} options={languageOptions}
          selected={languageValues.length} onToggle={value => setLanguage(withValue(value, languageValues))}/>
        {languageValues.length?<p className={styles.help}>{copy('Inferred from the institution’s country, not a recorded field. Confirm on the programme page.','依据院校所在国家推断，并非目录字段。请到项目页面确认。')}</p>:null}

        <div className={styles.railFoot}>
          <fieldset className={styles.group}>
            <legend className={styles.key}>{copy('Results per page', '每页显示')}</legend>
            <div className={styles.segmented} role="group" aria-label={copy('Results per page', '每页显示')}>
              {RESULT_PAGE_SIZES.map(size => <button key={size} type="button" aria-pressed={pagination.limit === size}
                onClick={() => setPageSize(size)}>{size}</button>)}
            </div>
          </fieldset>
        </div>

        <details className={styles.advanced} open={advancedOpen} onToggle={event => setAdvancedOpen(event.currentTarget.open)}>
          <summary>
            <b>{copy('Advanced filters', '更多筛选')}</b>
            {advancedCount ? <span className={styles.advCount}>{advancedCount}</span> : null}
            <ChevronDown size={13} aria-hidden="true"/>
          </summary>
          <div>
            {intakeOptions.length ? <div className={styles.field}>
              <span className={styles.fieldLabel}>{copy('Intake', '入学时间')}</span>
              <div className={styles.chipset}>
                {intakeOptions.map(intake => <button key={intake} type="button" className={styles.advChip}
                  aria-pressed={intakeValues.includes(intake)} onClick={() => setIntake(withValue(intake, intakeValues))}>{intake}</button>)}
              </div>
            </div> : null}

            {tuitionCeiling !== null && <div className={styles.field}>
              <span className={styles.fieldLabel}>{copy('Tuition, per year', '每年学费')}</span>
              <p className={styles.rangeValue}>{maxTuition === null
                ? copy('Any tuition', '学费不限')
                : `${copy('Up to', '不超过')} ${money({amount: String(maxTuition), currency: 'GBP'})}`}</p>
              <input type="range" className={styles.range} min={tuitionFloor ?? 0} max={tuitionCeiling} step={500}
                value={maxTuition ?? tuitionCeiling} aria-label={copy('Maximum tuition', '最高学费')}
                onChange={event => setMaxTuition(Number(event.target.value) >= tuitionCeiling ? null : Number(event.target.value))}/>
            </div>}

            <div className={styles.field}>
              <span className={styles.fieldLabel}>{copy('Deadline within', '截止时间')}</span>
              <div className={styles.chipset}>
                {[30, 90].map(days => <button key={days} type="button" className={styles.advChip}
                  aria-pressed={closing === days} onClick={() => setClosing(value => value === days ? 0 : days)}>
                  {copy(`${days} days`, `${days} 天内`)}
                </button>)}
                <button type="button" className={styles.advChip} aria-pressed={closing === 0}
                  onClick={() => setClosing(0)}>{copy('Any', '不限')}</button>
              </div>
            </div>

            {budget ? <label className={styles.choice} data-checked={withinBudget}>
              <input type="checkbox" checked={withinBudget} onChange={() => setWithinBudget(value => !value)}/>
              <span className={styles.box} aria-hidden="true">{withinBudget ? <Check size={10}/> : null}</span>
              <span className={styles.choiceLabel}>{copy('Within my budget', '在我的预算内')}</span>
            </label> : null}
          </div>
        </details>

        <div className={styles.rule} aria-hidden="true"/>
        {fromProfile?<div className={styles.originBlock}>
          <img className={styles.originArt} src="/workspace/art/reader-fit.webp" alt="" aria-hidden="true"/>
          <p className={styles.originNote}>{copy('These filters start from your profile. Remove one to widen the results.', '这些筛选来自你的资料。移除一项即可扩大范围。')}</p>
        </div>:null}
      </aside>

      <div className={styles.results}>
        <div className={styles.resultsHead}>
          <b className={styles.count}>{countLabel}</b>
          {applied.length ? <span className={styles.onCount}>{applied.length === 1
            ? copy('1 filter on', '已启用 1 项')
            : copy(`${applied.length} filters on`, `已启用 ${applied.length} 项`)}</span> : null}
          <button className={`${styles.filterToggle} ${styles.filterToggleMobile}`} aria-expanded={panelOpen}
            aria-controls="university-filters"
            aria-label={applied.length ? `${copy('Filters', '筛选')} (${applied.length})` : copy('Filters', '筛选')}
            onClick={() => setPanelOpen(open => !open)}>
            <SlidersHorizontal size={14} aria-hidden="true"/>{copy('Filters', '筛选')}
          </button>
          <label className={styles.sort}>
            <select aria-label={copy('Sort results', '排序')} value={sort} onChange={event => setSort(event.target.value as typeof sort)}>
              <option value="default">{copy('Catalogue order', '目录顺序')}</option>
              <option value="az">{copy('A – Z', '按名称')}</option>
              <option value="country">{copy('Country', '按国家')}</option>
            </select>
            <ChevronDown size={13} aria-hidden="true"/>
          </label>
        </div>

        {/* The row keeps its height whether or not a filter is on, so nothing jumps. */}
        <div className={styles.activeRow} role="group" aria-label={copy('Filters in force', '当前筛选')} data-empty={!applied.length}>
          {applied.length ? <>
            {shownChips.map(chip => <button key={chip.key} className={styles.aChip}
              aria-label={`${copy('Remove filter', '移除筛选')}: ${chip.label}`} onClick={chip.remove}>
              {chip.label}<X size={11} aria-hidden="true"/>
            </button>)}
            {hiddenChips > 0 ? <span className={styles.aMore}>+{hiddenChips} {copy('more', '项')}</span> : null}
            <button className={styles.aClear} onClick={clear}>{copy('Clear all', '全部清除')}</button>
          </> : null}
        </div>

        {error && <div className={styles.state} role="alert">
          <p>{copy('Could not load the search results.', '无法加载搜索结果。')}</p>
          <button onClick={onRetry}>{copy('Retry', '重试')}</button>
        </div>}

        {loading && !visible.length && <div className={styles.skeletonList} role="status" aria-label={copy('Searching the catalogue…', '正在搜索目录…')}>
          {Array.from({length: 4}, (_, index) => <div className={styles.skeleton} key={index}>
            <span className={styles.skThumb}/>
            <span className={styles.skLines}><i/><i/><i/></span>
          </div>)}
        </div>}

        {!loading && !error && !visible.length && <div className={styles.state}>
          <p>{copy('No university matches these filters yet.', '还没有符合这些筛选条件的大学。')}</p>
          <button onClick={clear}>{showAllUniversities}</button>
        </div>}

        <div className={styles.rows} data-layout={layout} data-updating={Boolean(updating)} aria-busy={updating ? true : undefined}>
          {visible.map(({match, university, entries: owned, programmes}) => {
            const name = copy(university.name, university.name_zh || label(university.name))
            // The card names the place, not the whole programme list; tags carry the rest.
            const tuition = owned.map(tuitionOf).find(Boolean) ?? null
            const deadline = owned.map(entry => nextCatalogueDeadline(entry, today))
              .filter(entry => entry?.date).sort((a, b) => (a?.date ?? '').localeCompare(b?.date ?? ''))[0] ?? null
            const duration = owned.map(durationOf).find(Boolean) ?? null
            const dueDate = deadline && deadline.date ? shortDate(deadline.date) : null
            const placeLabel = [university.city, countryLabel(university.country)].filter(Boolean).join(', ')
            const facts = [
              tuition ? `${money(tuition)} ${copy('tuition', '学费')}` : null,
              dueDate ? `${dueDate} ${copy('deadline', '截止')}` : null,
              duration || null,
            ].filter((fact): fact is string => Boolean(fact))
            const programmeCount = Math.max(match.matching_programme_count ?? 0, university.programme_directory_count ?? 0, university.programme_count ?? 0, programmes.length)
            const hasRequirements = owned.some(entry => (entry.catalogue?.requirements?.length ?? 0) > 0) ||
              programmes.some(programme => /prerequisite|entry requirement|先修|入学要求/i.test(programme.admissions_note ?? ''))
            const budgetFit = inBudget(tuition)
            return <article className={styles.row} key={university.university_id}
              data-clickable
              onClick={event => {
                const target = event.target as HTMLElement
                if (target.closest('button,a,[data-bookmark]')) return
                onOpenUniversity(university.university_id, event.currentTarget)
              }}>
              {layout === 'cards' ? <Shot university={university} name={name}/> : <Thumb university={university} name={name}/>}
              <div className={layout === 'cards' ? styles.postMain : styles.rowMain}>
                <button className={styles.rowName} onClick={event => onOpenUniversity(university.university_id, event.currentTarget)}>{name}</button>
                <p className={styles.rowLine}>{placeLabel || copy('Location not recorded', '地点未记录')}</p>
                {facts.length ? <p className={styles.facts}>{facts.map((fact, index) => <span key={index}>{fact}</span>)}</p> : null}
                <ul className={styles.tags}>
                  {layout === 'list' && programmeCount > 0 ? <li className={styles.tag} data-kind="count">{programmeCount.toLocaleString()} {copy(programmeCount === 1 ? 'programme' : 'programmes', '个项目')}</li> : null}
                  {budgetFit ? <li className={styles.tag} data-kind="budget"><Check size={10} aria-hidden="true"/>{copy('Within budget', '在预算内')}</li> : null}
                  {hasRequirements ? <li className={styles.tag} data-kind="prereq">{copy('Check prerequisites', '需核对先修要求')}</li> : null}
                </ul>
                {layout === 'cards' ? <div className={styles.postMeta}>
                  <span className={styles.progs}><b>{programmeCount.toLocaleString()}</b> {copy(programmeCount === 1 ? 'programme' : 'programmes', '个项目')}</span>
                </div> : null}
              </div>
              <div className={styles.rowActions}>
                <span className={styles.bookmark} data-bookmark>{renderBookmark(university, name)}</span>
              </div>
            </article>
          })}
        </div>

        {total > pagination.limit && <Pager offset={pagination.offset} limit={pagination.limit} total={total}
          go={pagination.go} noun={copy('universities', '所大学')}/>}
      </div>
    </div>
  </div>
}

type ScholarshipRow = {
  item: ExploreScholarship
  opportunity?: Opportunity
  amountValue: number | null
  currency: string | null
  deadline: string | null
  automatic: boolean
  awardLevel: 'bachelor' | 'postgraduate' | null
}

type VerifyRow = {kind: 'yes' | 'no'; text: string}

const CONDITION_RULES: {chip: [string, string]; test: RegExp}[] = [
  {chip: ['Separate application', '需单独申请'], test: /separate application|submit an application|apply (?:through|via|to)|application form|application system/i},
  {chip: ['Automatic consideration', '自动考虑'], test: /automatic|no separate|considered automatically|declare .*form/i},
  {chip: ['Academic merit', '学术成绩'], test: /academic merit|merit[- ]based|academic excellence|academic record|outstanding academic/i},
  {chip: ['Home fee status', '本国学费身份'], test: /home fee|home-fee|uk fee status|fee status/i},
  {chip: ['First generation', '第一代大学生'], test: /first[- ]generation/i},
  {chip: ['Financial need', '经济需求'], test: /financial need|means[- ]tested|low[- ]income|household income/i},
]

export function PenScholarships({items,entries,total,view,update,countries,onOpen,saved,savedItems,onSaved,onTracker,onAsk,loading,updating,error,onRetry,pagination,intent}:{
  items: ExploreScholarship[]
  entries: Opportunity[]
  total: number
  view: CatalogueViewState
  update: (patch: Partial<CatalogueViewState>) => void
  countries: string[]
  onOpen: (id: string, opener?: HTMLElement, award?: ExploreScholarship) => void
  saved: (id: string) => SavedItem | undefined
  savedItems: SavedItem[]
  onSaved: (item: Opportunity) => void
  onTracker: () => void
  onAsk?: () => void
  loading: boolean
  updating?: boolean
  error: boolean
  onRetry: () => void
  pagination: {offset: number; limit: number; go: (offset: number) => void}
  intent: ProfileIntent | null
}) {
  const label = useAcademicLabel()
  const [amount, setAmount] = useState<'any' | 'stated'>('any')
  // Every group below is a set: two conditions widen the list, they never replace each other.
  const [considerations, setConsiderations] = useState<string[]>([])
  const [windows, setWindows] = useState<number[]>([])
  const [levelValues, setLevelValues] = useState<string[]>(intent?.degree === 'master' || intent?.degree === 'phd' ? ['postgraduate'] : [])
  const [onlySaved, setOnlySaved] = useState(false)
  const [relevant, setRelevant] = useState(true)
  const [sortMode, setSortMode] = useState<'deadline' | 'amount' | 'name'>('deadline')
  const [activeId, setActiveId] = useState<string | null>(null)
  // Narrow screens fold the rail away so the awards stay on the first screen.
  const [panelOpen, setPanelOpen] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const dismissed = useRef(false)
  const today = new Date().toISOString().slice(0, 10)
  const byId = useMemo(() => new Map(entries.map(entry => [entry.opportunity_id, entry])), [entries])
  const countryValues = listOf(view.country)
  const setCountry = (next: string[]) => update({country: next.join(','), offset: 0, scrollY: 0})
  const windowDays = windows.length ? Math.max(...windows) : 0

  // Destination comes from the profile until the applicant chooses otherwise.
  useEffect(() => {
    if (!intent?.country) return
    try { if (sessionStorage.getItem('wren-scholarship-defaults-dismissed') === '1') dismissed.current = true } catch {}
  }, [intent?.country])
  useEffect(() => {
    if (!intent?.country || dismissed.current || view.country) return
    update({country: intent.country, offset: 0, scrollY: 0})
  }, [intent?.country, view.country, update])

  const rows: ScholarshipRow[] = items.map(item => {
    const opportunity = item.opportunity_id ? byId.get(item.opportunity_id) : undefined
    const benefit = opportunity?.scholarship?.benefits?.find(entry => entry.money?.amount)
    const amountValue = benefit?.money ? Number(benefit.money.amount) : null
    const deadline = item.closes_on || (opportunity ? nextCatalogueDeadline(opportunity, today)?.date ?? null : null)
    const automatic = Boolean(opportunity?.catalogue?.application_method === 'automatic')
    const awardLevel = awardLevelOf(`${item.title} ${item.title_en ?? ''}`)
    return {item, opportunity, amountValue, currency: benefit?.money?.currency ?? null, deadline, automatic, awardLevel}
  }).filter(row => {
    if (amount === 'stated' && row.amountValue === null) return false
    if (considerations.length && !considerations.some(value => value === 'automatic' ? row.automatic : !row.automatic)) return false
    if (onlySaved && !(row.item.opportunity_id && saved(row.item.opportunity_id))) return false
    // An award with no stated level is never hidden by a level preference.
    if (levelValues.length && row.awardLevel && !levelValues.includes(row.awardLevel)) return false
    if (relevant && !levelValues.length && intent?.degree === 'bachelor' && row.awardLevel === 'postgraduate') return false
    if (relevant && (row.item.applicant_scope === 'domestic_only' || row.item.applicant_scope === 'not_listed_for_international')) return false
    if (windowDays) {
      if (!row.deadline) return false
      const days = Math.round((Date.parse(`${row.deadline}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000)
      if (days < 0 || days > windowDays) return false
    }
    return true
  }).sort((a, b) => {
    // A closed call is history: it sinks under everything still open, whatever the sort.
    const past = (row: ScholarshipRow) => (row.deadline && row.deadline < today ? 1 : 0)
    return past(a) - past(b) || (sortMode === 'amount'
      ? (b.amountValue ?? -1) - (a.amountValue ?? -1) || a.item.title.localeCompare(b.item.title)
      : sortMode === 'name'
        ? a.item.title.localeCompare(b.item.title)
        : (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999') || a.item.title.localeCompare(b.item.title))
  })

  const withDetails = rows.filter(row => row.amountValue !== null || row.deadline)
  const withoutDetails = rows.filter(row => row.amountValue === null && !row.deadline)
  const totalLabel = total.toLocaleString()

  function clear() {
    dismissed.current = true
    try { sessionStorage.setItem('wren-scholarship-defaults-dismissed', '1') } catch {}
    setAmount('any'); setConsiderations([]); setWindows([]); setOnlySaved(false); setLevelValues([]); setRelevant(false)
    update({scholarshipQuery: '', country: '', offset: 0, scrollY: 0})
  }
  const cleared = amount === 'any' && !considerations.length && !windows.length && !onlySaved && !view.scholarshipQuery && !view.country && !levelValues.length
  const countryOptions = countries.slice().sort((a, b) => countryLabel(a).localeCompare(countryLabel(b)))
  const levelOptions = [
    {value: 'bachelor', label: degreeLabels.bachelor},
    {value: 'postgraduate', label: copy('Postgraduate', '研究生')},
  ]
  const applied: Chip[] = [
    ...levelValues.map(value => ({key: `level-${value}`, label: degreeLabels[value] || value,
      remove: () => setLevelValues(withValue(value, levelValues))})),
    ...countryValues.map(value => ({key: `country-${value}`, label: countryLabel(value),
      remove: () => setCountry(withValue(value, countryValues))})),
    ...considerations.map(value => ({key: `consideration-${value}`, label: value === 'automatic'
      ? copy('Automatic consideration', '自动考虑') : copy('Separate application', '需单独申请'),
      remove: () => setConsiderations(withValue(value, considerations))})),
    ...windows.map(days => ({key: `window-${days}`, label: copy(`Closing in ${days} days`, `${days} 天内截止`),
      remove: () => setWindows(windows.filter(value => value !== days))})),
    amount === 'stated' ? {key: 'amount', label: copy('Amount stated', '已公布金额'), remove: () => setAmount('any')} : null,
    onlySaved ? {key: 'saved', label: copy(`Saved (${savedItems.length})`, `已收藏（${savedItems.length}）`), remove: () => setOnlySaved(false)} : null,
    view.scholarshipQuery ? {key: 'query', label: `“${view.scholarshipQuery}”`,
      remove: () => update({scholarshipQuery: '', offset: 0, scrollY: 0})} : null,
  ].filter((chip): chip is Chip => Boolean(chip))
  const advancedCount = considerations.length + windows.length + (amount === 'stated' ? 1 : 0) + (onlySaved ? 1 : 0)
  const filterCount = levelValues.length + countryValues.length + (view.scholarshipQuery ? 1 : 0) + advancedCount
  const shownChips = applied.slice(0, 6)
  const hiddenChips = applied.length - shownChips.length
  const fromProfile = Boolean(intent?.degree || intent?.country)

  const summary = (() => {
    const chosen = levelValues.map(value => degreeLabels[value] || value)
    const degree = chosen.length
      ? chosen.length === 1 ? chosen[0] : `${chosen.slice(0, -1).join(en() ? ', ' : '、')}${en() ? ' or ' : '或'}${chosen.at(-1)}`
      : intent?.degree ? degreeLabels[intent.degree] : null
    const country = countryValues.length
      ? countryValues.map(value => countryLabel(value)).join(' · ')
      : intent?.country ? countryLabel(intent.country) : null
    if (degree && country) return copy(`Awards for ${degree} study in ${country}. We check what your profile proves, and label everything else.`, `面向在${country}攻读${degree}的奖助项目。我们会标明资料能证明什么，其余则如实标注。`)
    if (country) return copy(`Awards for study in ${country}. We check what your profile proves, and label everything else.`, `面向在${country}学习的奖助项目。我们会标明资料能证明什么，其余则如实标注。`)
    return copy('Awards for your study plans. We check what your profile proves, and label everything else.', '面向你的学习计划的奖助项目。我们会标明资料能证明什么，其余则如实标注。')
  })()

  function conditionChips(row: ScholarshipRow) {
    const scholarship = row.opportunity?.scholarship
    const text = `${scholarship?.conditions?.join(' ') ?? ''} ${row.opportunity?.catalogue?.application_method ?? ''} ${row.opportunity?.catalogue?.coverage_note ?? ''}`
    const found: [string, string][] = []
    for (const rule of CONDITION_RULES) {
      if (!rule.test.test(text)) continue
      if (rule.chip[0] === 'Automatic consideration' && found.some(chip => chip[0] === 'Separate application')) continue
      if (rule.chip[0] === 'Separate application' && /automatic|no separate|declare .*form/i.test(text)) continue
      if (!found.some(chip => chip[0] === rule.chip[0])) found.push(rule.chip)
    }
    return found.slice(0, 3)
  }

  function verifyRows(row: ScholarshipRow): VerifyRow[] {
    const scholarship = row.opportunity?.scholarship
    const result: VerifyRow[] = []
    const programme = row.opportunity?.target?.programme
    if (programme) result.push({kind: 'yes', text: copy(`Linked to ${label(programme)}`, `关联项目：${label(programme)}`)})
    if (row.item.country && intent?.country) {
      result.push(row.item.country === intent.country
        ? {kind: 'yes', text: copy(`${countryLabel(row.item.country)} matches your destination`, `${countryLabel(row.item.country)}与你的目的国家一致`)}
        : {kind: 'no', text: copy(`Award is in ${countryLabel(row.item.country)}, not your destination`, `奖项位于${countryLabel(row.item.country)}，并非你的目的国家`)})
    }
    const qualification = (row.opportunity?.target?.qualification ?? null) as 'bachelor' | 'master' | 'phd' | null
    if (qualification && intent?.degree) {
      result.push(qualification === intent.degree
        ? {kind: 'yes', text: copy(`${degreeLabels[intent.degree]} level matches your goal`, `${degreeLabels[intent.degree]}层次与你的目标一致`)}
        : {kind: 'no', text: copy(`Award is for ${degreeLabels[qualification]} study`, `奖项面向${degreeLabels[qualification]}学习`)})
    }
    for (const chip of conditionChips(row)) result.push({kind: 'no', text: copy(`${chip[0]}, unconfirmed`, `${chip[1]}，未确认`)})
    if (!conditionChips(row).length && (scholarship?.conditions?.length ?? 0) > 0) {
      result.push({kind: 'no', text: copy('Eligibility conditions, unconfirmed', '资格条件，未确认')})
    }
    if (row.item.applicant_scope === 'domestic_only' || row.item.applicant_scope === 'not_listed_for_international') {
      result.push({kind: 'no', text: copy('Not open to international applicants', '未对国际生开放')})
    }
    return result.slice(0, 4)
  }

  const activeRow = rows.find(row => {
    const id = row.opportunity ? row.opportunity.opportunity_id : `directory-award-${row.item.id}`
    return id === activeId
  }) ?? withDetails[0] ?? rows[0] ?? null

  const rowFor = (row: ScholarshipRow) => {
    const {item, opportunity, amountValue, currency, deadline, awardLevel} = row
    const id = opportunity ? opportunity.opportunity_id : `directory-award-${item.id}`
    const due = deadline ? Math.round((Date.parse(`${deadline}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000) : null
    const urgent = due !== null && due >= 0 && due <= 21
    const active = activeRow === row
    const source = item.source_url ?? item.url
    const chips = conditionChips(row)
    const callState = scholarshipCallState(item.call_status ?? undefined, deadline)
    const provider = [item.university_name, item.listing_country ? countryLabel(item.listing_country) : !item.destination_is_external && item.country ? countryLabel(item.country) : null].filter(Boolean).join(' · ')
      || copy('Provider not recorded', '未记录提供方')
    return <article key={item.id} id={`explore-award-${item.id}`} className={styles.awardRow} data-active={active}>
      <span className={styles.seal} aria-hidden="true">{crestOf(item.university_name ?? '')}</span>
      <div className={styles.awardMain}>
        <button className={styles.awardPick} aria-current={active ? 'true' : undefined}
          onClick={() => setActiveId(id)}><PublicName record={item}/></button>
        <p className={styles.provider}>{provider}</p>
        {item.destination_is_external && <p className={styles.provider}>{copy('External study destination', '校外就读目的地')}: {item.country ? countryLabel(item.country) : copy('Not verified', '尚未核实')}</p>}
        <ul className={styles.tags}>
          {callState === 'closed' ? <li className={styles.tag} data-kind="closed">{copy('Closed call', '申请已截止')}</li> : null}
          {callState === 'historical' ? <li className={styles.tag} data-kind="closed">{copy('Historical listing', '往期资料')}</li> : null}
          {chips.map(chip => <li key={chip[0]} className={styles.tag}>{copy(chip[0], chip[1])}</li>)}
          {!chips.length && awardLevel ? <li className={styles.tag}>{awardLevel === 'bachelor' ? copy('Bachelor’s', '本科') : copy('Postgraduate', '研究生')}</li> : null}
        </ul>
      </div>
      <div className={styles.awardSide}>
        {amountValue !== null
          ? <span className={styles.amount}>{money({amount: String(amountValue), currency: currency ?? ''})}</span>
          : null}
        {deadline
          ? <span className={styles.due} data-urgent={urgent}>{rowDate(deadline)}{due !== null && due < 0 ? ` · ${copy('closed', '已截止')}` : ''}</span>
          : source ? <a className={styles.sourceLink} href={source} target="_blank" rel="noreferrer">{copy('Check source', '核对来源')}<ExternalLink size={11} aria-hidden="true"/></a>
          : <span className={styles.due}>{copy('No closing date', '未公布截止日期')}</span>}
        <div className={styles.awardActions}>
          {opportunity ? <button className={styles.saveText} data-saved={Boolean(saved(opportunity.opportunity_id))}
            onClick={() => onSaved(opportunity)}>{saved(opportunity.opportunity_id) ? copy('Saved', '已收藏') : copy('Save', '收藏')}</button> : null}
          <button className={styles.openAward} onClick={event => onOpen(id, event.currentTarget, item)}>{copy('Open', '查看')}</button>
        </div>
      </div>
    </article>
  }

  const detail = activeRow ? (() => {
    const {item, opportunity, amountValue, currency, deadline} = activeRow
    const id = opportunity ? opportunity.opportunity_id : `directory-award-${item.id}`
    const scholarship = opportunity?.scholarship
    const benefit = scholarship?.benefits?.find(entry => entry.money?.amount) ?? scholarship?.benefits?.[0]
    const deadlines = opportunity?.catalogue?.deadlines ?? []
    const decision = deadlines.find(entry => /decision/i.test(entry.label))
    const nextDeadline = item.closes_on ? {date: item.closes_on, time: null as string | null} : opportunity ? nextCatalogueDeadline(opportunity, today) : null
    const application = opportunity?.catalogue?.application_method || null
    const periodLabel = benefit?.period === 'once' ? copy('one-off', '一次性')
      : benefit?.period === 'programme' ? copy('across the programme', '覆盖整个项目')
      : benefit?.period === 'academic_year' ? copy('per academic year', '每学年') : null
    // The same sentence twice (description and coverage note often match) is one line.
    const periodNote = Array.from(new Set([
      periodLabel,
      benefit?.tuition_percent ? copy(`${benefit.tuition_percent} of tuition`, `学费的 ${benefit.tuition_percent}`) : null,
      benefit?.description || opportunity?.catalogue?.coverage_note || null,
    ].filter(Boolean))).join(' · ') || null
    const verify = verifyRows(activeRow)
    const callState = scholarshipCallState(item.call_status ?? undefined, deadline)
    const statusText = callState === 'closed' ? copy('Closed call', '申请已截止')
      : callState === 'historical' ? copy('Historical listing', '往期资料')
      : copy('Round not verified', '轮次待核实')
    return <aside className={styles.detail} aria-label={copy('Selected award', '已选奖学金')}>
      <div className={styles.detailHead}>
        <span className={styles.seal} aria-hidden="true">{crestOf(item.university_name ?? '')}</span>
        <span className={styles.detailLabel}>{copy('Selected award', '已选奖学金')}</span>
      </div>
      <div className={styles.detailIdentity}>
        {amountValue !== null
          ? <span className={styles.detailAmount}>{money({amount: String(amountValue), currency: currency ?? ''})}</span>
          : null}
        {periodNote ? <span className={styles.detailNote} title={periodNote}>{periodNote}</span> : null}
        <h2 className={styles.detailName}><PublicName record={item}/></h2>
        <div className={styles.detailProvider}><AwardDestination item={item}/></div>
        <span className={styles.detailStatus} data-state={callState}>{statusText}</span>
      </div>
      <div className={styles.detailFacts}>
        <div className={styles.rule} aria-hidden="true"/>
        <dl className={styles.detailDates}>
          <div><dt>{copy('Deadline', '截止')}</dt><dd>{longDate(nextDeadline?.date, nextDeadline?.time) || copy('Not recorded', '未记录')}</dd></div>
          <div><dt>{copy('Decision', '结果')}</dt><dd>{decision ? longDate(decision.date, decision.time) || copy('Not recorded', '未记录') : copy('Not recorded', '未记录')}</dd></div>
          <div><dt>{copy('Application', '申请方式')}</dt><dd className={styles.detailLong} title={application ?? undefined}>{application || copy('Not recorded', '未记录')}</dd></div>
        </dl>
        <div className={styles.detailActions}>
          <button className={styles.openApplication} onClick={event => onOpen(id, event.currentTarget, item)}>{copy('Open application', '打开申请')}<ArrowUpRight size={14} aria-hidden="true"/></button>
          {opportunity ? <button className={styles.trackAward} data-saved={Boolean(saved(opportunity.opportunity_id))}
            onClick={() => onSaved(opportunity)}>{saved(opportunity.opportunity_id) ? copy('Tracking', '已跟踪') : copy('Track this award', '跟踪此奖学金')}{saved(opportunity.opportunity_id) ? <Check size={14} aria-hidden="true"/> : <Plus size={14} aria-hidden="true"/>}</button> : null}
        </div>
      </div>
      <div className={styles.detailVerify}>
        <h3 className={styles.verifyHead}>{copy('What we can verify', '我们可以核实的内容')}</h3>
        <ul className={styles.verify}>
          {verify.map((row, index) => <li key={index} data-kind={row.kind}>
            {row.kind === 'yes' ? <Check size={14} aria-hidden="true"/> : <AlertCircle size={14} aria-hidden="true"/>}
            <span>{row.text}</span>
          </li>)}
        </ul>
        <p className={styles.detailFoot}>{copy('Saving an award does not claim eligibility or start an application.', '收藏奖学金不代表符合资格，也不会开始申请。')}</p>
        {item.checked_on ? <p className={styles.detailFoot}>{copy(`Source checked ${rowDate(item.checked_on) ?? ''}`, `来源核对于 ${rowDate(item.checked_on) ?? ''}`)}</p> : null}
      </div>
    </aside>
  })() : <aside className={styles.detail}>
    <span className={styles.detailLabel}>{copy('Selected award', '已选奖学金')}</span>
    <p className={styles.detailEmpty}>{copy('Select an award to see the dates and the conditions we can verify.', '选择一项奖学金，查看日期与可核实的条件。')}</p>
  </aside>

  return <div className={styles.page}>
    <section className={styles.pageHead}>
      <div className={styles.headText}>
        <h1 className={styles.title}>{copy('Scholarships', '奖学金')}</h1>
        <p className={styles.sub}>{summary}</p>
      </div>
      <button className={styles.tracker} onClick={onTracker}>{copy('Open tracker', '打开跟踪')}<ArrowUpRight size={15} aria-hidden="true"/></button>
    </section>

    <div className={styles.body}>
      <aside id="award-filters" className={styles.filters} aria-label={copy('Filters', '筛选')} data-open={panelOpen}>
        <div className={styles.filterHead}>
          <h2>{copy('Filters', '筛选')}</h2>
          <button className={styles.clearAll} onClick={clear} disabled={cleared}>
            {cleared ? copy('Clear all', '清除') : `${copy('Clear', '清除')} ${filterCount}`}
          </button>
        </div>

        <label className={styles.searchField}>
          <Search size={14} aria-hidden="true"/>
          <input value={view.scholarshipQuery} onChange={event => update({scholarshipQuery: event.target.value, offset: 0, scrollY: 0})}
            placeholder={copy('Search awards…', '搜索奖学金…')} aria-label={copy('Search scholarships', '搜索奖学金')}/>
        </label>

        <fieldset className={styles.group}>
          <legend className={styles.key}>{copy('Award view', '奖学金视图')}</legend>
          <div className={styles.segmented}>
            <button aria-pressed={relevant} onClick={() => setRelevant(true)}>{copy('For you', '适合你')}</button>
            <button aria-pressed={!relevant} onClick={() => setRelevant(false)}>{copy('All awards', '全部奖项')}</button>
          </div>
        </fieldset>

        <ChoiceGroup legend={copy('Level', '层次')} values={levelValues} options={levelOptions}
          selected={levelValues.length} onToggle={value => setLevelValues(withValue(value, levelValues))}/>
        <p className={styles.help}>{copy('Awards with no stated level stay listed.', '未标注层次的奖学金仍会列出。')}</p>

        <ChoiceGroup legend={copy('Destination', '目的国家')} values={countryValues} scroll selected={countryValues.length}
          options={countryOptions.map(country => ({value: country, label: countryLabel(country)}))}
          onToggle={value => setCountry(withValue(value, countryValues))}/>

        <div className={styles.railFoot}>
          <fieldset className={styles.group}>
            <legend className={styles.key}>{copy('Results per page', '每页显示')}</legend>
            <div className={styles.segmented} role="group" aria-label={copy('Results per page', '每页显示')}>
              {RESULT_PAGE_SIZES.map(size => <button key={size} type="button" aria-pressed={pagination.limit === size}
                onClick={() => update({limit: size, offset: 0, scrollY: 0})}>{size}</button>)}
            </div>
          </fieldset>
        </div>

        <details className={styles.advanced} open={advancedOpen} onToggle={event => setAdvancedOpen(event.currentTarget.open)}>
          <summary>
            <b>{copy('Advanced filters', '更多筛选')}</b>
            {advancedCount ? <span className={styles.advCount}>{advancedCount}</span> : null}
            <ChevronDown size={13} aria-hidden="true"/>
          </summary>
          <div>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>{copy('Application', '申请方式')}</span>
              <div className={styles.chipset}>
                <button type="button" className={styles.advChip} aria-pressed={considerations.includes('automatic')}
                  onClick={() => setConsiderations(withValue('automatic', considerations))}>{copy('Automatic consideration', '自动考虑')}</button>
                <button type="button" className={styles.advChip} aria-pressed={considerations.includes('application')}
                  onClick={() => setConsiderations(withValue('application', considerations))}>{copy('Separate application', '需单独申请')}</button>
              </div>
            </div>

            <div className={styles.field}>
              <span className={styles.fieldLabel}>{copy('Closing within', '截止时间')}</span>
              <div className={styles.chipset}>
                {[30, 90].map(days => <button key={days} type="button" className={styles.advChip}
                  aria-pressed={windows.includes(days)}
                  onClick={() => setWindows(windows.includes(days) ? windows.filter(value => value !== days) : [...windows, days])}>
                  {copy(`${days} days`, `${days} 天内`)}
                </button>)}
              </div>
            </div>

            <label className={styles.choice} data-checked={amount === 'stated'}>
              <input type="checkbox" checked={amount === 'stated'}
                onChange={() => setAmount(value => value === 'stated' ? 'any' : 'stated')}/>
              <span className={styles.box} aria-hidden="true">{amount === 'stated' ? <Check size={10}/> : null}</span>
              <span className={styles.choiceLabel}>{copy('Amount stated', '已公布金额')}</span>
            </label>

            <label className={styles.choice} data-checked={onlySaved}>
              <input type="checkbox" checked={onlySaved} onChange={() => setOnlySaved(value => !value)}/>
              <span className={styles.box} aria-hidden="true">{onlySaved ? <Check size={10}/> : null}</span>
              <span className={styles.choiceLabel}>{copy(`Saved only (${savedItems.length})`, `仅看已收藏（${savedItems.length}）`)}</span>
            </label>
          </div>
        </details>

        <div className={styles.rule} aria-hidden="true"/>
        {relevant && fromProfile ? <div className={styles.originBlock}>
          <img className={styles.originArt} src="/workspace/art/reader-fit.webp" alt="" aria-hidden="true"/>
          <p className={styles.originNote}>{copy('This view starts from your profile. Switch to All awards to widen it.', '此视图来自你的资料。切换到“全部奖项”可扩大范围。')}</p>
        </div> : null}
        {onAsk ? <button className={styles.railAsk} onClick={onAsk}>
          <Sparkles size={14} aria-hidden="true"/>{copy('Ask Wren about funding', '让 Wren 帮你找资助')}
        </button> : null}
      </aside>

      <div className={styles.results}>
        <div className={styles.resultsHead}>
          <b className={styles.count}>{loading && !items.length ? copy('Reading awards…', '读取中…')
            : error ? copy('Awards unavailable', '奖学金暂不可用')
            : filterCount
              ? rows.length === 1 ? copy('1 award matches these filters', '1 项奖学金符合这些筛选')
                : copy(`${rows.length} awards match these filters`, `${rows.length} 项奖学金符合这些筛选`)
              : total === 1 ? copy('1 award in the catalogue', '目录中 1 项奖学金')
                : copy(`${totalLabel} awards in the catalogue`, `目录中 ${totalLabel} 项奖学金`)}</b>
          {filterCount ? <span className={styles.onCount}>{filterCount === 1
            ? copy('1 filter on', '已启用 1 项')
            : copy(`${filterCount} filters on`, `已启用 ${filterCount} 项`)}</span> : null}
          <button className={`${styles.filterToggle} ${styles.filterToggleMobile}`} aria-expanded={panelOpen}
            aria-controls="award-filters"
            aria-label={filterCount ? `${copy('Filters', '筛选')} (${filterCount})` : copy('Filters', '筛选')}
            onClick={() => setPanelOpen(open => !open)}>
            <SlidersHorizontal size={14} aria-hidden="true"/>{copy('Filters', '筛选')}
          </button>
          <label className={styles.sort}>
            <select aria-label={copy('Sort awards', '奖学金排序')} value={sortMode} onChange={event => setSortMode(event.target.value as typeof sortMode)}>
              <option value="deadline">{copy('Deadline first', '按截止日期')}</option>
              <option value="amount">{copy('Amount', '按金额')}</option>
              <option value="name">{copy('A – Z', '按名称')}</option>
            </select>
            <ChevronDown size={13} aria-hidden="true"/>
          </label>
        </div>

        <div className={styles.activeRow} role="group" aria-label={copy('Filters in force', '当前筛选')} data-empty={!applied.length}>
          {applied.length ? <>
            {shownChips.map(chip => <button key={chip.key} className={styles.aChip}
              aria-label={`${copy('Remove filter', '移除筛选')}: ${chip.label}`} onClick={chip.remove}>
              {chip.label}<X size={11} aria-hidden="true"/>
            </button>)}
            {hiddenChips > 0 ? <span className={styles.aMore}>+{hiddenChips} {copy('more', '项')}</span> : null}
            <button className={styles.aClear} onClick={clear}>{copy('Clear all', '全部清除')}</button>
          </> : null}
        </div>

        {error && <div className={styles.state} role="alert">
          <p>{copy('Could not load awards.', '无法加载奖学金。')}</p>
          <button onClick={onRetry}>{copy('Retry', '重试')}</button>
        </div>}

        {loading && !rows.length && <div className={styles.skeletonList} role="status" aria-label={copy('Reading awards…', '正在读取奖学金…')}>
          {Array.from({length: 4}, (_, index) => <div className={styles.skeleton} key={index}>
            <span className={styles.skLines}><i/><i/><i/></span>
          </div>)}
        </div>}

        {!loading && !error && !rows.length && <div className={styles.state}>
          <p>{cleared && !relevant
            ? copy('No awards are indexed yet. Check the source of an award you already know.', '暂时还没有收录奖学金。可以先核对已知奖项的官方来源。')
            : copy('No award matches these filters yet.', '还没有符合这些筛选条件的奖学金。')}</p>
          {cleared && !relevant ? null : <button onClick={clear}>{copy('Clear filters', '清除筛选条件')}</button>}
        </div>}

        {withDetails.length > 0 && <div className={styles.awardList} data-updating={Boolean(updating)} aria-busy={updating ? true : undefined}>{withDetails.map(rowFor)}</div>}

        {withoutDetails.length > 0 && <details className={styles.unverified} open={!withDetails.length && !loading}>
          <summary>
            <svg className={styles.unverifiedIcon} viewBox="0 0 32 32" aria-hidden="true">
              <rect x="7" y="4" width="18" height="22" rx="3" fill="#FBF3E6" stroke="#8C6A4E" strokeWidth="1.4"/>
              <path d="M11 11h10M11 16h10M11 21h6" stroke="#C08A5E" strokeWidth="1.6" strokeLinecap="round"/>
              <circle cx="24" cy="24" r="6" fill="#E8DCCF" stroke="#B0532E" strokeWidth="1.2"/>
              <path d="M22.2 22.6a1.9 1.9 0 013.6.7c0 1.3-1.8 1.4-1.8 2.6" fill="none" stroke="#B0532E" strokeWidth="1.3" strokeLinecap="round"/>
              <circle cx="24" cy="27.2" r=".7" fill="#B0532E"/>
            </svg>
            <span className={styles.unverifiedSummary}>{copy(`${withoutDetails.length} shown awards without an amount or closing date`, `本页 ${withoutDetails.length} 项未公布金额或截止日期`)}</span>
            <span className={styles.unverifiedAction}>{copy('Review', '查看')}<ChevronDown size={14} aria-hidden="true"/></span>
          </summary>
          <div className={styles.unverifiedList}>{withoutDetails.map(rowFor)}</div>
        </details>}

        {total > pagination.limit && <Pager offset={pagination.offset} limit={pagination.limit} total={total}
          go={pagination.go} noun={copy('awards', '项奖学金')}/>}

        <p className={styles.footNote}>{copy('Amounts and dates are copied from provider pages. Always confirm eligibility and the closing time on the official site.', '金额与日期来自提供方页面。请务必在官网确认资格与截止时间。')}</p>
      </div>

      {detail}
    </div>
  </div>
}
