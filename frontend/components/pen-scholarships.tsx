'use client'

import {engineeringProjectSource, requiresPhdProject} from '@/lib/programme-references'
import { PublicName,useAcademicLabel } from '@/lib/academic-names'
import {publicName} from '@/lib/public-names'
import {useCatalogueDay} from '@/lib/use-catalogue-day'
import {catalogueText} from '@/lib/catalogue-display'
import {calendarDay} from '@/lib/calendar-day'
import type { SavedItem } from '@/lib/catalogue'
import {
catalogueClosings,countryLabel,degreeLabels,formatMoney,staleDate,type Opportunity
} from '@/lib/catalogue'
import { scholarshipCallState } from '@/lib/catalogue-content'
import { type CatalogueViewState } from '@/lib/catalogue-view-state'
import type { ExploreScholarship } from '@/lib/explore-catalogue'
import type { ProfileIntent } from '@/lib/profile-intent'
import {
AlertCircle,ArrowUpRight,Check,ChevronDown,
ExternalLink,Plus,Search,SlidersHorizontal,Sparkles,X
} from 'lucide-react'
import { useEffect,useMemo,useRef,useState } from 'react'
import styles from './pen-explore.module.css'
import {awardSource} from '@/lib/source-bookmarks'
import {SaveSource, useSavedAwardLinkCount} from './source-bookmarks'
import { AwardDestination, exchangeOnlyNotice, savingAwardNotice } from './scholarship-content'
import {ScholarshipFundingDiscovery} from './scholarship-funding-discovery'

import { Chip,ChoiceGroup,ShelfLongChoice,PageSize,Pager,ResultsHeading,copy,crestOf,listOf,longDate,rowDate,withValue } from './pen-explore-controls'

type ScholarshipRow = {
  item: ExploreScholarship
  opportunity?: Opportunity
  amountLabel: string | null
  deadline: string | null
  awardLevel: 'bachelor' | 'postgraduate' | null
}

type VerifyRow = {kind: 'yes' | 'no'; text: string}

const CONDITION_RULES: {chip: [string, string]; test: RegExp}[] = [
  {chip: ['Academic merit', '学术成绩'], test: /academic merit|merit[- ]based|academic excellence|academic record|outstanding academic/i},
  {chip: ['Home fee status', '本国学费身份'], test: /home fee|home-fee|uk fee status|fee status/i},
  {chip: ['First generation', '第一代大学生'], test: /first[- ]generation/i},
  {chip: ['Financial need', '经济需求'], test: /financial need|means[- ]tested|low[- ]income|household income/i},
]

const profileDismissalKey = 'wren-scholarship-defaults-dismissed'

const processes = {
  automatic: ['Automatic consideration', '自动考虑'],
  application: ['Separate application', '需单独申请'],
  included: ['Included in admission', '随入学申请'],
  unknown: ['Method unconfirmed', '申请方式未确认'],
} as const

export function PenScholarships({onFilters,items,entries,total,amountCount,view,update,countries,onOpen,saved,savedItems,savedReady=true,onSaved,onTracker,onAsk,loading,updating,error,onRetry,pagination,intent}:{
  onFilters: (params: string) => void
  items: ExploreScholarship[]
  entries: Opportunity[]
  total: number
  amountCount?: number
  view: CatalogueViewState
  update: (patch: Partial<CatalogueViewState>) => void
  countries: string[]
  onOpen: (id: string, opener?: HTMLElement, award?: ExploreScholarship) => void
  saved: (id: string) => SavedItem | undefined
  savedItems: SavedItem[]
  savedReady?: boolean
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
  const degrees = listOf(view.degree)
  const {awardSearch} = view
  const inheritedLevels = awardSearch?.levels ?? [...new Set(degrees.flatMap(degree => degree === 'bachelor' ? ['bachelor']
    : degree === 'master' || degree === 'phd' ? ['postgraduate'] : []))]
  const [chosenLevels, chooseLevels] = useState<string[] | null>(null)
  const levelValues = chosenLevels ?? inheritedLevels
  function setLevelValues(values: string[]) {
    if (awardSearch) update({awardSearch: {...awardSearch, levels: values, knownLevel: true}})
    chooseLevels(values)
    if (inheritedLevels.length) setIncludeProfileDegree(false)
  }
  const [onlySaved, setOnlySaved] = useState(false)
  const destinations = intent?.countries?.length ? intent.countries : intent?.country ? [intent.country] : []
  const profileCountries = destinations.join(',')
  const hasProfileIntent = Boolean(intent?.degree || profileCountries)
  const [profileEnabled, setProfileEnabled] = useState(false)
  const [storageUnavailable, setStorageUnavailable] = useState(false)
  const relevant = profileEnabled && hasProfileIntent
  const [includeProfileDegree, setIncludeProfileDegree] = useState(true)
  const [includeInternationalFilter, setIncludeInternationalFilter] = useState(true)
  const profileLevel = relevant && includeProfileDegree && !levelValues.length && intent?.degree
    ? intent.degree === 'bachelor' ? 'bachelor' : 'postgraduate' : null
  const international = (awardSearch?.international || relevant) && includeInternationalFilter
  const usingProfile = Boolean(profileLevel || (relevant && international) || (relevant && profileCountries && view.country === profileCountries))
  const [sortMode, setSortMode] = useState<'match' | 'deadline' | 'amount' | 'name'>(awardSearch ? 'match' : 'deadline')
  const [activeId, setActiveId] = useState<string | null>(null)
  // Filters stay folded until the applicant requests them.
  const [panelOpen, setPanelOpen] = useState(false)
  const selectedPanel = useRef<HTMLElement>(null)
  const [comparison, setComparison] = useState<ExploreScholarship | null>(null)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const customDestination = useRef(Boolean(awardSearch))
  const now = useCatalogueDay()
  const today = calendarDay(now)
  function callFor({item, opportunity, deadline}: ScholarshipRow) {
    const clock = opportunity && catalogueClosings(opportunity).find(date => date.date === deadline)
    return scholarshipCallState(item.call_status ?? undefined, deadline, now, clock ?? undefined)
  }
  const byId = useMemo(() => new Map(entries.map(entry => [entry.opportunity_id, entry])), [entries])
  const countryValues = listOf(view.country)
  const setCountry = (next: string[]) => {
    customDestination.current = true
    update({country: next.join(','), offset: 0, scrollY: 0})
  }
  const windowDays = windows.length ? Math.max(...windows) : 0

  useEffect(() => {
    if (awardSearch) return
    try {
      setProfileEnabled(sessionStorage.getItem(profileDismissalKey) !== '1')
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error
      setStorageUnavailable(true)
      setProfileEnabled(true)
    }
  }, [])

  function chooseProfile(enabled: boolean) {
    if (awardSearch) update({awardSearch: null})
    setProfileEnabled(enabled)
    if (enabled) {
      chooseLevels([])
      setIncludeProfileDegree(true)
      setIncludeInternationalFilter(true)
      customDestination.current = false
    }
    else if (!customDestination.current && profileCountries && view.country === profileCountries) setCountry([])
    try {
      if (enabled) sessionStorage.removeItem(profileDismissalKey)
      else sessionStorage.setItem(profileDismissalKey, '1')
      setStorageUnavailable(false)
    } catch (error) {
      if (!(error instanceof DOMException && ['SecurityError', 'QuotaExceededError'].includes(error.name))) throw error
      setStorageUnavailable(true)
    }
  }

  useEffect(() => {
    if (!relevant || !profileCountries || customDestination.current || view.country) return
    update({country: profileCountries, offset: 0, scrollY: 0})
  }, [profileCountries, view.country, update, relevant])

  const savedAwards = savedItems.filter(entry => entry.snapshot.kind === 'scholarship')
  const savedLinks = useSavedAwardLinkCount()
  const savedCount = savedReady && savedLinks !== null ? savedAwards.length + savedLinks : null
  const hasAmounts = amountCount !== undefined && amountCount > 0
  const sort = !hasAmounts && sortMode === 'amount' ? 'deadline' : sortMode
  const params = new URLSearchParams()
  if (sort !== 'match') params.set('award_sort', sort)
  if (amount === 'stated') params.set('award_amount', 'true')
  if (considerations.length) params.set('award_method', considerations.join(','))
  if (onlySaved) {
    params.set('award_ids', savedAwards.map(entry => entry.snapshot.opportunity_id).join(',') || 'none')
    params.set('award_source_ids', 'all')
  }
  if (levelValues.length) {
    params.set('award_level', levelValues.join(','))
    if (chosenLevels || awardSearch?.knownLevel) params.set('award_known_level', 'true')
  } else if (profileLevel) params.set('award_level', profileLevel)
  if (international) params.set('award_international', 'true')
  if (windowDays) params.set('award_days', String(windowDays))
  const request = params.toString()
  const lastRequest = useRef(request)
  const previousLinks = useRef(savedLinks)
  useEffect(() => {
    if (onlySaved && savedLinks !== null && previousLinks.current !== savedLinks) onRetry()
    previousLinks.current = savedLinks
  }, [onlySaved, savedLinks, onRetry])
  useEffect(() => {
    onFilters(request)
    if (lastRequest.current !== request) {
      lastRequest.current = request
      if (view.offset) update({offset: 0, scrollY: 0})
    }
  }, [request, update, onFilters, view.offset])

  const rows: ScholarshipRow[] = items.map(item => {
    const opportunity = item.opportunity_id ? byId.get(item.opportunity_id) : undefined
    const benefit = item.indexed_amount ? opportunity?.scholarship?.benefits[0] : undefined
    return {item, opportunity, amountLabel: benefit?.money ? formatMoney(benefit.money) : null,
      deadline: item.closes_on, awardLevel: item.award_level ?? null}
  })
  const totalLabel = total.toLocaleString()

  function clear() {
    customDestination.current = true
    chooseProfile(false)
    setAmount('any'); setConsiderations([]); setWindows([]); setOnlySaved(false); setLevelValues([])
    update({scholarshipQuery: '', awardSearch: null, country: '', offset: 0, scrollY: 0})
  }
  const countryOptions = countries.slice().sort((a, b) => countryLabel(a).localeCompare(countryLabel(b)))
  const levelOptions = [
    {value: 'bachelor', label: degreeLabels.bachelor},
    {value: 'postgraduate', label: copy('Postgraduate', '研究生')},
  ]
  const levelLabel = (value: string) => levelOptions.find(option => option.value === value)?.label ?? value
  const amountFilter = copy('Indexed amount with currency', '已收录金额和币种')
  const applied: Chip[] = [
    profileLevel ? {key: 'profile-level', label: copy(`Profile · ${levelLabel(profileLevel)}`, `个人资料 · ${levelLabel(profileLevel)}`),
      remove: () => setIncludeProfileDegree(false)} : null,
    international ? {key: 'international', label: copy('International applicants', '国际申请人'),
      remove: () => {
        if (awardSearch) update({awardSearch: {...awardSearch, international: false}})
        setIncludeInternationalFilter(false)
      }} : null,
    ...levelValues.map(value => ({key: `level-${value}`, label: levelLabel(value),
      remove: () => setLevelValues(withValue(value, levelValues))})),
    ...countryValues.map(value => ({key: `country-${value}`, label: countryLabel(value),
      remove: () => setCountry(withValue(value, countryValues))})),
    ...considerations.map(value => ({key: `consideration-${value}`, label: copy(processes[value as keyof typeof processes][0], processes[value as keyof typeof processes][1]),
      remove: () => setConsiderations(withValue(value, considerations))})),
    ...windows.map(days => ({key: `window-${days}`, label: copy(`Closing in ${days} days`, `${days} 天内截止`),
      remove: () => setWindows(windows.filter(value => value !== days))})),
    amount === 'stated' ? {key: 'amount', label: amountFilter, remove: () => setAmount('any')} : null,
    onlySaved ? {key: 'saved', label: copy('Saved only', '仅看已收藏'), remove: () => setOnlySaved(false)} : null,
    view.scholarshipQuery ? {key: 'query', label: `“${view.scholarshipQuery}”`,
      remove: () => update({scholarshipQuery: '', offset: 0, scrollY: 0})} : null,
  ].filter((chip): chip is Chip => Boolean(chip))
  const advancedCount = considerations.length + windows.length + (amount === 'stated' ? 1 : 0) + (onlySaved ? 1 : 0)
  const filterCount = applied.filter(chip => chip.key !== 'query').length
  const cleared = !applied.length
  const shownChips = applied.slice(0, 6)
  const hiddenChips = applied.length - shownChips.length
  const hasMissingDetails = rows.some(({item}) =>
    !item.scope_levels?.length || !item.application_process || item.application_process === 'unknown')

  function conditionChips(row: ScholarshipRow) {
    const scholarship = row.opportunity?.scholarship
    const text = `${scholarship?.conditions?.join(' ') ?? ''} ${row.opportunity?.catalogue?.application_method ?? ''} ${row.opportunity?.catalogue?.coverage_note ?? ''}`
    const found: [string, string][] = []
    for (const rule of CONDITION_RULES) {
      if (!rule.test.test(text)) continue
      if (!found.some(chip => chip[0] === rule.chip[0])) found.push(rule.chip)
    }
    return found.slice(0, 2)
  }

  function verifyRows(row: ScholarshipRow): VerifyRow[] {
    const scholarship = row.opportunity?.scholarship
    const result: VerifyRow[] = []
    if (row.item.applicant_scope === 'exchange_only') result.push({kind: 'no', text: exchangeOnlyNotice()})
    if (row.item.applicant_scope === 'domestic_only' || row.item.applicant_scope === 'not_listed_for_international') {
      result.push({kind: 'no', text: row.item.applicant_scope === 'domestic_only' ? copy('Domestic applicants only', '仅限本地申请人') : copy('International eligibility not listed', '未列明国际生资格')})
    }
    const programme = row.opportunity?.target?.programme
    if (programme) result.push({kind: 'yes', text: copy(`Linked to ${label(programme)}`, `关联项目：${label(programme)}`)})
    if (row.item.country && destinations.length && !requiresPhdProject(row.item.url)) {
      const destination = countryLabel(row.item.country)
      result.push(destinations.some(country => countryLabel(country) === destination)
        ? {kind: 'yes', text: copy(`${destination} matches your destination`, `${destination}与你的目的国家一致`)}
        : {kind: 'no', text: copy(`Award is in ${destination}, not your destination`, `奖项位于${destination}，并非你的目的国家`)})
    }
    const qualification = requiresPhdProject(row.item.url) ? 'phd' : row.opportunity?.target?.qualification
    if (intent?.degree && (qualification === 'bachelor' || qualification === 'master' || qualification === 'phd')) {
      result.push(qualification === intent.degree
        ? {kind: 'yes', text: copy(`${degreeLabels[intent.degree]} level matches your goal`, `${degreeLabels[intent.degree]}层次与你的目标一致`)}
        : {kind: 'no', text: copy(`Award is for ${degreeLabels[qualification]} study`, `奖项面向${degreeLabels[qualification]}学习`)})
    }
    const conditions = conditionChips(row)
    for (const chip of conditions) result.push({kind: 'no', text: copy(`${chip[0]}, unconfirmed`, `${chip[1]}，未确认`)})
    if (!conditions.length && (scholarship?.conditions?.length ?? 0) > 0) {
      result.push({kind: 'no', text: copy('Eligibility conditions, unconfirmed', '资格条件，未确认')})
    }
    return result.slice(0, 4)
  }

  const activeRow = rows.find(row => {
    const id = row.opportunity ? row.opportunity.opportunity_id : `directory-award-${row.item.id}`
    return id === activeId
  }) ?? rows[0] ?? null

  const rowFor = (row: ScholarshipRow) => {
    const {item, opportunity, amountLabel, deadline, awardLevel} = row
    const id = opportunity ? opportunity.opportunity_id : `directory-award-${item.id}`
    const due = deadline ? Math.round((Date.parse(`${deadline}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000) : null
    const urgent = due !== null && due >= 0 && due <= 21
    const active = activeRow === row
    const source = item.source_url ?? item.url
    const process = item.application_process
    const callState = callFor(row)
    const closed = callState === 'closed' ? copy('Closed call', '申请已截止')
      : callState === 'historical' ? copy('Historical listing', '往期资料') : null
    const tags = [
      requiresPhdProject(item.url) && copy('Eligible PhD projects only', '仅限符合条件的博士项目'),
      item.applicant_scope === 'exchange_only' && copy('Exchange or visiting students only', '仅限交流或访学学生'),
      closed,
      process && process !== 'unknown' && copy(processes[process][0], processes[process][1]),
      ...conditionChips(row).map(([english, chinese]) => copy(english, chinese)),
      item.scope_levels?.length ? item.scope_levels.map(levelLabel).join(' · ')
        : awardLevel && copy(`Title suggests ${levelLabel(awardLevel)}`, `根据名称推测适用于${levelLabel(awardLevel)}`),
    ].filter((tag): tag is string => Boolean(tag))
    const providerCountry = item.listing_country || (!item.destination_is_external ? item.country : null)
    return <article key={item.id} id={`explore-award-${item.id}`} className={styles.awardRow} data-active={active}>
      <span className={styles.seal} aria-hidden="true">{crestOf(item.university_name ?? '')}</span>
      <div className={styles.awardMain}>
        <button id={`pick-award-${item.id}`} className={styles.awardPick} aria-current={active ? 'true' : undefined}
          onClick={event => {
            setActiveId(id)
            if (!selectedPanel.current?.getClientRects().length) onOpen(id, event.currentTarget, item)
          }}><PublicName record={item}/></button>
        <p className={styles.provider}>{item.university_name || (!providerCountry && copy('Provider not recorded', '未记录提供方'))}{item.university_name && providerCountry && ' · '}{providerCountry && <span className={styles.countryName}>{countryLabel(providerCountry)}</span>}</p>
        {item.destination_is_external && <p className={styles.provider}>{copy('External study destination', '校外就读目的地')}: {item.country ? countryLabel(item.country) : copy('Not verified', '尚未核实')}</p>}
        {item.reviewed_programme && <div className={styles.provider}>
          {copy(item.reviewed_programme.name, item.reviewed_programme.name_zh || item.reviewed_programme.name)} · {item.reviewed_programme.intake}
          {!closed && !item.applicant_scope && !item.destination_is_external && item.closes_on && <>
            {' · '}<button type="button" className={styles.saveText}
              aria-label={copy(`Compare costs for ${publicName(item)}`, `比较费用 · ${publicName(item)}`)}
              onClick={() => setComparison(item)}>{copy('Compare costs', '比较费用')}</button>
          </>}
        </div>}
        {tags.length > 0 && <ul className={styles.tags}>
          {tags.map(tag => <li key={tag} className={styles.tag} data-kind={tag === closed ? 'closed' : undefined}>{tag}</li>)}
        </ul>}
      </div>
      <div className={styles.awardSide}>
        {amountLabel !== null
          ? <span className={styles.amount}>{amountLabel}</span>
          : null}
        {deadline && <span className={styles.due} data-urgent={urgent}>{rowDate(deadline)}{callState === 'closed' ? ` · ${copy('closed', '已截止')}` : ''}</span>}
        {source && <a className={styles.sourceLink} href={source} target="_blank" rel="noreferrer">{copy('Check source', '核对来源')}<ExternalLink size={11} aria-hidden="true"/></a>}
        {!deadline && <span className={styles.due}>{copy('Date unconfirmed', '截止日期待核实')}</span>}
        <div className={styles.awardActions}>
          {opportunity ? <button className={styles.saveText} data-saved={Boolean(saved(opportunity.opportunity_id))}
            onClick={() => onSaved(opportunity)}>{saved(opportunity.opportunity_id) ? copy('Saved', '已收藏') : copy('Save', '收藏')}</button>
            : !item.opportunity_id && <SaveSource title={publicName(item)} className={styles.saveText} source={awardSource(item)}/>}
          <button id={`open-award-${item.id}`} className={styles.openAward}
            aria-label={copy(`Details for ${publicName(item)}`, `${publicName(item)}详情`)} onClick={event => {
            setActiveId(id)
            onOpen(id, event.currentTarget, item)
          }}>{copy('Details', '详情')}</button>
        </div>
      </div>
    </article>
  }

  const detail = activeRow ? (() => {
    const {item, opportunity, amountLabel} = activeRow
    const id = opportunity ? opportunity.opportunity_id : `directory-award-${item.id}`
    const scholarship = opportunity?.scholarship
    const benefit = scholarship?.benefits?.length === 1 ? scholarship.benefits[0] : undefined
    const deadlines = opportunity?.catalogue?.deadlines ?? []
    const decision = deadlines.find(entry => /decision/i.test(entry.label))
    const method = processes[item.application_process ?? 'unknown']
    const application = opportunity?.catalogue?.application_method || copy(method[0],method[1])
    const periodLabel = benefit?.period === 'once' ? copy('one-off', '一次性')
      : benefit?.period === 'programme' ? copy('across the programme', '覆盖整个项目')
      : benefit?.period === 'academic_year' ? copy('per academic year', '每学年') : null
    // The same sentence twice (description and coverage note often match) is one line.
    const periodNote = Array.from(new Set([
      periodLabel,
      benefit?.tuition_percent ? copy(`${benefit.tuition_percent}% of tuition`, `学费的 ${benefit.tuition_percent}%`) : null,
      catalogueText(benefit?.description || opportunity?.catalogue?.coverage_note),
    ].filter(Boolean))).join(' · ') || null
    const verify = verifyRows(activeRow)
    const callState = callFor(activeRow)
    const statusText = callState === 'closed' ? copy('Closed call', '申请已截止')
      : callState === 'historical' ? copy('Historical listing', '往期资料')
      : copy('Round not verified', '轮次待核实')
    return <aside ref={selectedPanel} className={styles.detail} aria-label={copy('Selected award', '已选奖学金')}>
      <div className={styles.detailHead}>
        <span className={styles.seal} aria-hidden="true">{crestOf(item.university_name ?? '')}</span>
        <span className={styles.detailLabel}>{copy('Selected award', '已选奖学金')}</span>
      </div>
      <div className={styles.detailIdentity}>
        {amountLabel !== null
          ? <span className={styles.detailAmount}>{amountLabel}</span>
          : null}
        {periodNote ? <span className={styles.detailNote} title={periodNote}>{periodNote}</span> : null}
        <h2 className={styles.detailName}><PublicName record={item}/></h2>
        <div className={styles.detailProvider}><AwardDestination item={item} countryClassName={styles.countryName}/></div>
        <span className={styles.detailStatus} data-state={callState}>{statusText}</span>
      </div>
      <div className={styles.detailFacts}>
        <div className={styles.rule} aria-hidden="true"/>
        <dl className={styles.detailDates}>
          <div><dt>{copy('Deadline', '截止')}</dt><dd>{longDate(item.closes_on, null) || copy('Not recorded', '未记录')}</dd></div>
          <div><dt>{copy('Decision', '结果')}</dt><dd>{decision ? longDate(decision.date, decision.time) || copy('Not recorded', '未记录') : copy('Not recorded', '未记录')}</dd></div>
          <div><dt>{copy('Application', '申请方式')}</dt><dd className={styles.detailLong} title={application ?? undefined}>{application || copy('Not recorded', '未记录')}</dd></div>
        </dl>
        <div className={styles.detailActions}>
          <button id={`award-details-${item.id}`} className={styles.openApplication} onClick={event => onOpen(id, event.currentTarget, item)}>{copy('View award details', '查看奖学金详情')}<ArrowUpRight size={14} aria-hidden="true"/></button>
          {opportunity ? <button className={styles.trackAward} data-saved={Boolean(saved(opportunity.opportunity_id))}
            onClick={() => onSaved(opportunity)}>{saved(opportunity.opportunity_id) ? copy('Tracking', '已跟踪') : copy('Track this award', '跟踪此奖学金')}{saved(opportunity.opportunity_id) ? <Check size={14} aria-hidden="true"/> : <Plus size={14} aria-hidden="true"/>}</button>
            : !item.opportunity_id && <SaveSource key={item.id} title={publicName(item)} className={styles.trackAward} source={awardSource(item)}/>}
        </div>
        {opportunity && <p className={styles.detailFoot}>{savingAwardNotice()}</p>}
      </div>
      <div className={styles.detailVerify}>
        <h3 className={styles.verifyHead}>{copy('Eligibility checks', '资格核实')}</h3>
        <ul className={styles.verify}>
          <li data-kind="no"><AlertCircle size={14} aria-hidden="true"/>
            <span>{copy('Check the official terms for your degree, programme, campus and intake.', '请核实官方条款是否适用于你的学位、项目、校区和入学批次。')}</span>
          </li>
          {verify.map((row, index) => <li key={index} data-kind={row.kind}>
            {row.kind === 'yes' ? <Check size={14} aria-hidden="true"/> : <AlertCircle size={14} aria-hidden="true"/>}
            <span>{row.text}</span>
          </li>)}
        </ul>
        {requiresPhdProject(item.url) && <p className={styles.detailFoot}>
          <a href={engineeringProjectSource} target="_blank" rel="noreferrer">
            {copy('For eligible PhD projects only', '仅限符合条件的博士研究项目')} ↗
          </a> · {copy('Requirement checked', '资格要求核对日期')} 2026-12-20
        </p>}
        {item.checked_on && staleDate(item.checked_on) && <p className={styles.detailFoot}>
          {copy('Source older than 30 days. Recheck the round and dates.', '来源已超过 30 天，请重新核对轮次与日期。')}
        </p>}
        {item.checked_on ? <p className={styles.detailFoot}>{copy(`Source checked ${rowDate(item.checked_on) ?? ''}`, `来源核对于 ${rowDate(item.checked_on) ?? ''}`)}</p> : null}
      </div>
    </aside>
  })() : <aside ref={selectedPanel} className={styles.detail}>
    <span className={styles.detailLabel}>{copy('Selected award', '已选奖学金')}</span>
    <p className={styles.detailEmpty}>{copy('Select an award to see the dates and the conditions we can verify.', '选择一项奖学金，查看日期与可核实的条件。')}</p>
  </aside>

  return <div className={styles.page}>
    <h1 id="explore-scholarships-heading" className="sr-only">{copy('Scholarships', '奖学金')}</h1>

    <ScholarshipFundingDiscovery countries={countryValues} entries={entries} intent={intent}
      comparison={comparison ? {item: comparison, dismiss: () => setComparison(null)} : undefined}
      initialDegree={degrees.length === 1 && inheritedLevels.length ? degrees[0] : undefined}
      initialSubject={/^(?:cs|computer science|计算机科学)$/i.test(view.query.trim()) ? view.query : undefined}/>

    <div className={styles.searchTools}>
      <label className={styles.searchField}>
        <Search size={14} aria-hidden="true"/>
        <input data-catalogue-search data-paper-field maxLength={200} value={view.scholarshipQuery} onChange={event => update({scholarshipQuery: event.target.value, offset: 0, scrollY: 0})}
          type="search" placeholder={copy('Award, university or city', '奖学金、学校或城市')} aria-label={copy('Search scholarships', '搜索奖学金')}/>
      </label>
      <button className={`${styles.filterToggle} ${styles.filterToggleMobile}`} aria-expanded={panelOpen}
        aria-controls="award-filters"
        aria-label={filterCount ? `${copy('Filters', '筛选')} (${filterCount})` : copy('Filters', '筛选')}
        onClick={() => setPanelOpen(open => !open)}>
        <SlidersHorizontal size={14} aria-hidden="true"/>{copy('Filters', '筛选')}
      </button>
    </div>

    <div className={styles.body}>
      <aside id="award-filters" className={styles.filters} hidden={!panelOpen} aria-label={copy('Filters', '筛选')} data-open={panelOpen}>
        <div className={styles.filterBody}>
          <div className={styles.filterHead}>
            <h2>{copy('Filters', '筛选')}</h2>
            <button className={styles.clearAll} onClick={clear} disabled={cleared}>
              {copy('Clear all', '全部清除')}
            </button>
          </div>

          <fieldset className={styles.group}>
            <legend className={styles.key}>{copy('Award view', '奖学金视图')}</legend>
            {!hasProfileIntent&&<p className={styles.help}>{copy('Add a degree or destination in Profile to personalize this list.', '在个人资料中添加学位或目的地后可筛选适合你的奖学金。')}</p>}
            <div className={styles.segmented}>
              <button disabled={!hasProfileIntent} aria-pressed={usingProfile} onClick={() => chooseProfile(true)}>{copy('For you', '适合你')}</button>
              <button aria-pressed={!usingProfile} onClick={() => chooseProfile(false)}>{copy('All awards', '全部奖项')}</button>
            </div>
            {storageUnavailable && <p className={styles.help} role="status">{copy('Your award view applies only on this page.', '奖学金视图设置仅在本页生效。')}</p>}
          </fieldset>

          <ChoiceGroup legend={copy('Level', '层次')} values={levelValues} options={levelOptions}
            selected={levelValues.length} onToggle={value => setLevelValues(withValue(value, levelValues))}/>
          <p className={styles.help}>{levelValues.length
            ? !chosenLevels ? copy('From your university search. Awards with unknown degree requirements are included.',
              '沿用大学搜索的学位筛选，包含学位要求尚未核实的奖项。')
            : levelValues.includes('postgraduate')
              ? copy('Postgraduate includes master’s and PhD awards. Check the degree in each call.', '研究生奖项包括硕士和博士，请确认各项申请要求。')
              : copy('Matches use recorded degree scope or title clues. Check individual eligibility.', '按已记录的适用学位或名称提示筛选，请另行核实个人资格。')
            : copy('Unclear levels stay visible until you select a level.', '未选择层次时，层次待核实的奖学金也会显示。')}</p>

          <ShelfLongChoice legend={copy('Destination', '目的国家')} values={countryValues} folded={6}
            options={countryOptions.map(country => ({value: country, label: countryLabel(country)}))}
            onToggle={value => setCountry(withValue(value, countryValues))}/>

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
                  {Object.entries(processes).map(([value, labels]) => <button key={value} type="button" className={styles.advChip}
                    aria-pressed={considerations.includes(value)} onClick={() => setConsiderations(withValue(value, considerations))}>
                    {copy(labels[0], labels[1])}</button>)}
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

              {hasAmounts && <label className={styles.choice} data-checked={amount === 'stated'}>
                <input type="checkbox" checked={amount === 'stated'}
                  onChange={() => setAmount(value => value === 'stated' ? 'any' : 'stated')}/>
                <span className={styles.box} aria-hidden="true">{amount === 'stated' ? <Check size={10}/> : null}</span>
                <span className={styles.choiceLabel}>{amountFilter} ({amountCount})</span>
              </label>}
              {amountCount !== undefined && <p className={styles.help}>{hasAmounts
                ? copy('Only awards with a verified amount, currency and payment period are included.', '仅包括已核实金额、币种和发放周期的奖项。')
                : copy('0 awards with comparable amounts. Check the descriptions for stipends and fee waivers.', '0 项奖学金可按金额比较。津贴和学费减免请查看奖项说明。')}</p>}

              <label className={styles.choice} data-checked={onlySaved}>
                <input type="checkbox" disabled={savedCount === null && !onlySaved} checked={onlySaved} onChange={() => setOnlySaved(value => !value)}/>
                <span className={styles.box} aria-hidden="true">{onlySaved ? <Check size={10}/> : null}</span>
                <span className={styles.choiceLabel}>{copy('Saved awards and links only', '仅看已收藏的奖项和链接')}{savedCount !== null && copy(` (${savedCount})`, `（${savedCount}）`)}</span>
              </label>
            </div>
          </details>

          <div className={styles.rule} aria-hidden="true"/>
          {international ? <div className={styles.originBlock}>
            <img className={styles.originArt} src="/workspace/art/reader-fit.webp" alt="" aria-hidden="true"/>
            <p className={styles.originNote}>{awardSearch
              ? copy('Remove the international applicant filter to include awards with domestic restrictions.', '移除国际申请人筛选条件，即可查看有本地身份限制的奖学金。')
              : copy('Profile defaults hide domestic-only awards and those marked as unlisted for international students. Switch to All awards to widen the search.', '默认隐藏仅限本地学生或标为未列明国际生资格的奖学金。选择“全部奖项”可扩大范围。')}</p>
          </div> : null}
          {onAsk ? <button className={styles.railAsk} onClick={onAsk}>
            <Sparkles size={14} aria-hidden="true"/>{copy('Ask Wren about funding', '让 Wren 帮你找资助')}
          </button> : null}
        </div>
        <div className={styles.filterAction}><button type="button" className="outline-button" onClick={() => {setPanelOpen(false); document.getElementById('scholarship-results')?.focus()}}>{copy(`Show ${totalLabel} ${total === 1 ? 'result' : 'results'}`, `显示 ${total.toLocaleString()} 个结果`)}</button></div>
      </aside>

      <div className={styles.results} id="scholarship-results" tabIndex={-1}>
        <div className={styles.resultsHead}>
          <ResultsHeading kind="scholarships" className={styles.count} offset={pagination.offset} limit={pagination.limit}
            total={total} busy={Boolean(loading || updating)} error={error}>{loading && !items.length ? copy('Reading awards…', '读取中…')
            : error ? copy(rows.length ? 'Previous award results' : 'Awards unavailable', rows.length ? '此前奖学金结果' : '奖学金暂不可用')
            : !cleared
              ? copy(`${totalLabel} ${total === 1 ? 'award' : 'awards'} found`, `找到 ${totalLabel} 项奖学金`)
              : copy(`${totalLabel} ${total === 1 ? 'award' : 'awards'}`, `${totalLabel} 项奖学金`)}</ResultsHeading>
          {filterCount ? <span className={styles.onCount}>{filterCount === 1
            ? copy('1 filter on', '已启用 1 项')
            : copy(`${filterCount} filters on`, `已启用 ${filterCount} 项`)}</span> : null}
          {hasMissingDetails && <p className={styles.help}>{copy(
            'Degree level and application method are unverified unless listed.',
            '未注明的学位层次和申请方式仍待核实。'
          )}</p>}
          <div className={styles.headTools}>
            <button className={styles.tracker} onClick={onTracker}>{copy('Open tracker', '打开跟踪')}<ArrowUpRight size={15} aria-hidden="true"/></button>
            {total > 0 && <><PageSize limit={pagination.limit} choose={size => update({limit: size, offset: 0, scrollY: 0})}/>
            <label className={styles.sort}>
              <select aria-label={copy('Sort awards', '奖学金排序')} value={sort} onChange={event => setSortMode(event.target.value as typeof sortMode)}>
                <option value="match">{copy('Best match', '最佳匹配')}</option>
                <option value="deadline">{copy('Deadline first', '按截止日期')}</option>
                {hasAmounts && <option value="amount">{copy('Amount by currency and period', '按币种、周期和金额')}</option>}
                <option value="name">{copy('A – Z', '按名称')}</option>
              </select>
              <ChevronDown size={13} aria-hidden="true"/>
            </label></>}
          </div>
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
          <p>{copy(rows.length ? 'Could not refresh awards. The previous results remain visible and may not match your latest search.' : 'Could not load awards.', rows.length ? '无法刷新奖学金。当前仍显示此前结果，可能不符合最新搜索条件。' : '无法加载奖学金。')}</p>
          <button onClick={onRetry}>{copy('Retry', '重试')}</button>
        </div>}

        {loading && !rows.length && <div className={styles.skeletonList} aria-hidden="true">
          {Array.from({length: 4}, (_, index) => <div className={styles.skeleton} key={index}>
            <span className={styles.skLines}><i/><i/><i/></span>
          </div>)}
        </div>}

        {!loading && !error && !rows.length && <div className={styles.state}>
          <p>{onlySaved && savedCount === 0
            ? copy('Save an award or link to find it here.', '收藏奖项或链接后即可在这里查看。')
            : onlySaved && savedCount
            ? copy('No saved awards match these filters. You can still open the original links in Saved.', '已收藏的奖项中没有匹配项。可在收藏页查看原始链接。')
            : cleared
            ? copy('No awards are indexed yet. Check the source of an award you already know.', '暂时还没有收录奖学金。可以先核对已知奖项的官方来源。')
            : copy('No award matches these filters yet.', '还没有符合这些筛选条件的奖学金。')}</p>
          {levelValues.length > 0 && <button onClick={() => setLevelValues([])}>{copy('Clear level filter', '清除学位筛选')}</button>}
          {!levelValues.length && view.scholarshipQuery && <p>{copy('For a campus in another city, search programmes first, then try the university name here.', '如需查找异地校区，请先搜索项目，再用学校名称查找奖学金。')}</p>}
          {amount === 'stated' && <button onClick={() => setAmount('any')}>{copy('Include awards without an indexed amount', '包括尚未收录金额的奖项')}</button>}
          {cleared ? null : <button onClick={clear}>{copy('Clear filters', '清除筛选条件')}</button>}
        </div>}

        {rows.length > 0 && <div className={styles.awardList} data-updating={Boolean(updating)} aria-busy={updating || undefined}>{rows.map(rowFor)}</div>}

        {total > pagination.limit && <Pager offset={pagination.offset} limit={pagination.limit} total={total}
          go={pagination.go} noun={copy('awards', '项奖学金')}/>}

        <p className={styles.footNote}>{copy('These are leads. A university’s city may differ from the teaching campus. Confirm the current award terms, dates and eligibility at the source.', '以上是待核实的线索。学校所在城市可能与授课校区不同。请到官网确认当期条款、日期和资格。')}</p>
      </div>

      {detail}
    </div>
  </div>
}
