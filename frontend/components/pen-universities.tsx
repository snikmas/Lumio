'use client'

import {useCatalogueDay} from '@/lib/use-catalogue-day'

import { useAcademicLabel } from '@/lib/academic-names'
import {
countryLabel,degreeLabels,subjectLabel,type Opportunity,type University,
} from '@/lib/catalogue'
import { RESULT_PAGE_SIZES,type CatalogueViewState } from '@/lib/catalogue-view-state'
import type { ExploreUniversity } from '@/lib/explore-catalogue'
import { money } from '@/lib/opportunity-facts'
import {teachingLanguageLabel} from '@/lib/teaching-languages'
import { listedTuition,filterUniversityCards,type UniversityFilters,subjectChoices,universityCards,universityDeadline } from '@/lib/explore-university-filters'
import { type ProfileIntent } from '@/lib/profile-intent'
import {
Check,ChevronDown,MapPin,
Search,SlidersHorizontal
} from 'lucide-react'
import { lazy,Suspense,useEffect,useMemo,useRef,useState,type ReactNode } from 'react'
import {useFundingDraft} from './funding-draft'
import {FundingPlanner} from './funding-planner'
import sheet from './explore-shelf.module.css'

import { Pager,ResultsHeading,ShelfChoice,ShelfLongChoice,ShelfPlate,copy,listOf,rowDate,withValue } from './pen-explore-controls'

const DestinationMap = lazy(() => import('./explore-destination-map'))

export function PenUniversities({matches,searchParams,entries,view,update,countries,facets,onOpenUniversity,onAsk,renderBookmark,onBookmarkChange,loading,updating,error,onRetry,pagination,intent}:{
  matches: ExploreUniversity[]
  searchParams: string
  total: number
  entries: Opportunity[]
  view: CatalogueViewState
  update: (patch: Partial<CatalogueViewState>) => void
  countries: string[]
  facets?: {degrees: string[]; subjects: string[]; languages?: string[]}
  onOpenUniversity: (id: string, opener: HTMLElement | null, filters: UniversityFilters) => void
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
  const funding = useFundingDraft()
  const searchTerm = view.query.trim().normalize('NFKC').toLowerCase()
  const computing = ['cs', 'computer science', '计算机科学'].includes(searchTerm)
  function search(query: string) {
    funding.setExpanded(false)
    update({query, offset: 0, scrollY: 0})
  }
  void onBookmarkChange
  void onAsk
  const label = useAcademicLabel()
  /** Days ahead the next deadline may fall; 0 means any date. */
  const [closing, setClosing] = useState(0)
  const [preferredCurrency, setCurrency] = useState('GBP')
  const [maxTuition, setMaxTuition] = useState<number | null>(null)
  const [order, setSort] = useState<UniversityFilters['sort']>('match')
  const sort = order === 'match' && !searchTerm ? 'az' : order
  const [tuitionFilter, setTuitionFilter] = useState(false)
  // Keep the catalogue in view until filters are requested.
  const [mapOpen, setMapOpen] = useState(false)
  const mapButton = useRef<HTMLButtonElement>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const dismissed = useRef(false)
  const today = useCatalogueDay()
  const budget = intent?.budget ?? null

  const cards = useMemo(() => universityCards(matches, entries), [matches, entries])
  const annualFees = cards.flatMap(card => listedTuition(card, today))
  const currencies = Array.from(new Set(annualFees.map(fee => fee.currency))).sort()
  const currency = maxTuition === null && currencies.length === 1 ? currencies[0] : preferredCurrency
  const comparableBudget = budget?.period === 'year' && currencies.includes(budget.currency)
  const withinBudget = tuitionFilter && comparableBudget
  const tuitionValues = annualFees.filter(fee => fee.currency === currency).map(fee => Number(fee.amount))
  const tuitionCeiling = tuitionValues.length ? Math.max(...tuitionValues) : null
  const tuitionFloor = tuitionValues.length ? Math.min(...tuitionValues) : null

  const intakeOptions = useMemo(() => Array.from(new Set(
    [...entries.map(item => item.target.intake), ...cards.flatMap(card => card.programmes.map(row => row.intake))]
      .map(intake => intake?.match(/\b(20\d{2})\b/)?.[1]).filter((value): value is string => Boolean(value)),
  )).sort(), [entries,cards])

  const degreeValues = listOf(view.degree)
  const countryValues = listOf(view.country)
  const subjectValues = subjectChoices(view.subject, facets?.subjects ?? [])
  const languageValues = listOf(view.language)
  const intakeValues = listOf(view.intake)
  const setDegree = (next: string[]) => update({degree: next.join(','), offset: 0, scrollY: 0})
  function closeMap() {
    setMapOpen(false)
    requestAnimationFrame(() => mapButton.current?.focus({preventScroll:true}))
  }
  const setCountry = (next: string[]) => update({country: next.join(','), offset: 0, scrollY: 0})
  const setSubject = (next: string[]) => update({subject: next.join('|'), offset: 0, scrollY: 0})
  const setLanguage = (next: string[]) => update({language: next.join(','), offset: 0, scrollY: 0})
  const setIntake = (next: string[]) => update({intake: next.join(','), offset: 0, scrollY: 0})
  const setPageSize = (limit: number) => update({limit, offset: 0, scrollY: 0})

  const filters: UniversityFilters = {
    intake: intakeValues, maxTuition, currency, closing, withinBudget, budget, sort, today, query:view.query,
  }
  const filtered = filterUniversityCards(cards, filters, label)
  const shownTotal = filtered.length
  const offset = Math.min(pagination.offset, Math.max(0, Math.ceil(shownTotal / pagination.limit) - 1) * pagination.limit)
  const visible = filtered.slice(offset, offset + pagination.limit)
  const changeLocalFilter = (change: () => void) => {
    change()
    update({offset: 0, scrollY: 0})
  }

  const subjectOptions = (facets?.subjects ?? [])
    .map(subject => ({value: subject, label: subjectLabel(subject)}))
  const countryOptions = countries.slice().sort((a, b) => countryLabel(a).localeCompare(countryLabel(b)))
    .map(country => ({value: country, label: countryLabel(country)}))
  const degreeOptions = [
    {value: 'bachelor', label: degreeLabels.bachelor},
    {value: 'master', label: degreeLabels.master},
    {value: 'phd', label: degreeLabels.phd},
    ...(facets?.degrees?.includes('other') ? [{value: 'other', label: copy('Other', '其他')}] : []),
  ]
  const languageOptions = Array.from(new Set([...(facets?.languages ?? []), ...languageValues]))
    .map(value => ({value, label: teachingLanguageLabel(value)}))

  const advancedCount = intakeValues.length + (maxTuition !== null ? 1 : 0) + (closing ? 1 : 0) + (withinBudget ? 1 : 0)
  const filterCount = degreeValues.length + countryValues.length + subjectValues.length
    + languageValues.length + advancedCount
  const cleared = filterCount === 0 && !view.query
  const activeFilters = [
    ...degreeValues.map(value => ({label: degreeLabels[value] || value, remove: () => setDegree(withValue(value,degreeValues))})),
    ...countryValues.map(value => ({label: countryLabel(value), remove: () => setCountry(withValue(value,countryValues))})),
    ...subjectValues.map(value => ({label: subjectLabel(value), remove: () => setSubject(withValue(value,subjectValues))})),
    ...languageValues.map(value => ({label: teachingLanguageLabel(value), remove: () => setLanguage(withValue(value,languageValues))})),
    ...intakeValues.map(value => ({label: value, remove: () => setIntake(withValue(value,intakeValues))})),
  ]
  if (maxTuition !== null) activeFilters.push({label: `${currency} ≤ ${maxTuition}`, remove: () => changeLocalFilter(() => setMaxTuition(null))})
  if (closing) activeFilters.push({label: copy(`Within ${closing} days`, `${closing} 天内`), remove: () => changeLocalFilter(() => setClosing(0))})
  if (withinBudget) activeFilters.push({label: copy('Within budget', '预算内'), remove: () => changeLocalFilter(() => setTuitionFilter(false))})

  // Apply the confirmed profile once per session while the applicant has no
  // filters of their own. "Show all" is remembered as a deliberate choice.
  useEffect(() => {
    if (!intent) return
    try { if (sessionStorage.getItem('wren-explore-defaults-dismissed') === '1') dismissed.current = true } catch {}
  }, [intent])
  useEffect(() => {
    if (!intent || dismissed.current || loading) return
    if (view.degree || view.country || view.subject || view.language || view.query || view.intake || maxTuition !== null || closing) return
    if (intent.degree || intent.country) {
      update({...(intent.degree ? {degree: intent.degree} : {}),
        ...(intent.country ? {country: intent.countries?.join(',') || intent.country} : {}),
        ...(intent.chineseTaught ? {language: 'chinese'} : {}), offset: 0, scrollY: 0})
    }
  }, [intent, loading, view.degree, view.country, view.subject, view.language, view.query, view.intake, maxTuition, closing, update])

  function clear() {
    dismissed.current = true
    try { sessionStorage.setItem('wren-explore-defaults-dismissed', '1') } catch {}
    setMaxTuition(null)
    setClosing(0)
    setTuitionFilter(false)
    update({subject: '', degree: '', country: '', language: '', query: '', intake: '', offset: 0, scrollY: 0})
  }

  const totalLabel = shownTotal.toLocaleString()
  // Keep the count paired with the visible results while the next page loads.
  const settledLabel = (() => {
    if (loading && !shownTotal) return copy('Searching…', '搜索中…')
    if (error && !shownTotal) return copy('Results unavailable', '结果暂不可用')
    const count = `${totalLabel} ${shownTotal === 1 ? 'university' : 'universities'}`
    return !cleared ? copy(`${count} found`, `找到 ${totalLabel} 所大学`) : copy(count, `${totalLabel} 所大学`)
  })()
  const [heldLabel, setHeldLabel] = useState(settledLabel)
  useEffect(() => {
    if (!updating) setHeldLabel(settledLabel)
  }, [updating, settledLabel])
  const countLabel = updating ? heldLabel : settledLabel
  return <div className={sheet.shelfPage}>
    <h1 id="explore-universities-heading" className="sr-only">{copy('Universities', '大学')}</h1>
    <div className={sheet.searchTools}>
      <label className={sheet.search}>
        <Search size={14} aria-hidden="true"/>
        <input data-catalogue-search data-paper-field maxLength={200} value={view.query} onChange={event => search(event.target.value)}
          placeholder={copy('Find a university', '查找大学')} aria-describedby="university-search-help"
          aria-label={copy('Search universities, programmes or cities', '搜索大学、项目或城市')}/>
      </label>
      <button type="button" className={sheet.drawer} aria-expanded={panelOpen} aria-controls="university-filters"
        onClick={() => setPanelOpen(open => !open)}>
        <SlidersHorizontal size={14} aria-hidden="true"/>
        <span>{copy('Filters', '筛选')}</span>
        {filterCount ? <span className={sheet.drawerCount}>{filterCount}</span> : null}
      </button>
    </div>
    <span id="university-search-help" className="sr-only">{copy('Search university names, programme titles and cities.', '可搜索大学名称、项目名称和城市。')}</span>
    {searchTerm === 'cs' && <div className={sheet.chips}>
      <button type="button" className={sheet.chip} onClick={() => search(copy('Computer Science', '计算机科学'))}>
        {copy('Search for Computer Science', '搜索计算机科学')}
      </button>
      <span className={sheet.help}>{copy('Showing CS as a word', '当前仅匹配独立词 CS')}</span>
    </div>}
    {!loading && !error && !visible.length && <div className={sheet.state}>
      <p>{copy('No university matches these filters yet.', '还没有符合这些筛选条件的大学。')}</p>
      {subjectValues.length===1&&!view.query&&<div>
        <p>{copy('Some programmes have a title but no subject tag. Search names and titles instead, keeping your other filters.', '部分项目只有名称，未标注学科。可保留其他筛选条件，改用名称搜索。')}</p>
        <button type="button" onClick={()=>update({subject:'',query:subjectValues[0],offset:0,scrollY:0})}>
          {copy('Search by name instead','改用名称搜索')} · {subjectLabel(subjectValues[0])}
        </button>
      </div>}
      {intakeValues.length>0&&cards.length>0&&<>
        <p>{copy('Programmes without a recorded intake are excluded. A missing year does not mean applications are closed.', '未记录入学年份的项目不会显示。缺少年份不代表已截止申请。')}</p>
        <button type="button" onClick={()=>setIntake([])}>{copy('Remove intake filter', '仅移除入学年份')}</button>
      </>}
      <button onClick={clear}>{copy('Show all universities', '显示全部大学')}</button>
    </div>}
    <div className={sheet.layout}>
      <aside id="university-filters" className={sheet.filters} hidden={!panelOpen}
        aria-label={copy('Filters', '筛选')}>
        <div className={sheet.filterBody} id="university-filter-body">
          <div className={sheet.filterHead}>
            <span>{copy('Filters', '筛选')}</span>
            <button className={sheet.clearAll} onClick={clear} disabled={cleared}>{copy('Clear all', '清除全部')}</button>
          </div>

          <ShelfLongChoice legend={copy('Destination', '国家或地区')} values={countryValues} options={countryOptions} folded={6}
            action={countries.length > 0 ? <button ref={mapButton} type="button" className={sheet.mapButton} aria-haspopup="dialog"
              onClick={() => setMapOpen(true)}>{copy('Open map', '打开地图')}</button> : null}
            onToggle={value => setCountry(withValue(value, countryValues))}/>

          {mapOpen&&<Suspense fallback={<p role="status">{copy('Loading map…','加载地图中…')}</p>}>
            <DestinationMap countries={countries} country={countryValues.length===1?countryValues[0]:''}
              onClose={closeMap} onSelect={value=>{setCountry(Array.from(new Set([...countryValues,value])));closeMap()}}/>
          </Suspense>}

          <ShelfLongChoice legend={copy('Subject', '专业方向')} values={subjectValues} options={subjectOptions}
            onToggle={value => setSubject(withValue(value, subjectValues))}/>

          <ShelfChoice legend={copy('Degree level', '学位层次')} values={degreeValues} options={degreeOptions}
            onToggle={value => setDegree(withValue(value, degreeValues))}/>

          <details className={sheet.adv} open={advancedOpen} onToggle={event => setAdvancedOpen(event.currentTarget.open)}>
            <summary>
              <b>{copy('Advanced filters', '更多筛选')}</b>
              {advancedCount ? <span className={sheet.advBadge}>{advancedCount}</span> : null}
              <ChevronDown size={12} aria-hidden="true"/>
            </summary>
            <div className={sheet.advBody}>
              <div className={sheet.field}>
                <span className={sheet.fieldLbl}>{copy('Language of instruction', '授课语言')}</span>
                <div className={sheet.chips}>
                  {languageOptions.map(option => <button key={option.value} type="button" className={sheet.chip}
                    aria-pressed={languageValues.includes(option.value)}
                    onClick={() => setLanguage(withValue(option.value, languageValues))}>{option.label}</button>)}
                </div>
                <p className={sheet.help}>{copy('This filter excludes programmes with no listed language.',
                  '筛选后不显示未注明授课语言的项目。')}</p>
              </div>

              {intakeOptions.length ? <div className={sheet.field}>
                <span className={sheet.fieldLbl}>{copy('Intake', '入学时间')}</span>
                <div className={sheet.chips}>
                  {intakeOptions.map(intake => <button key={intake} type="button" className={sheet.chip}
                    aria-pressed={intakeValues.includes(intake)} onClick={() => setIntake(withValue(intake, intakeValues))}>{intake}</button>)}
                </div>
              </div> : null}

              {currencies.length > 0 && <div className={sheet.field}>
                <label className={sheet.fieldLbl}>{copy('Tuition currency', '学费货币')}
                  <select aria-label={copy('Tuition currency', '学费货币')} value={currency}
                    onChange={event => changeLocalFilter(() => {setCurrency(event.target.value); setMaxTuition(null)})}>
                    {Array.from(new Set([currency, ...currencies])).map(value => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
              </div>}
              {tuitionCeiling !== null && <div className={sheet.field}>
                <span className={sheet.fieldLbl}>{copy('Tuition, per year', '每年学费')}</span>
                <p className={sheet.rangeValue}>
                  <span>{maxTuition === null ? copy('Any tuition', '学费不限') : copy('Up to', '不超过')}</span>
                  <b>{maxTuition === null ? '' : money({amount: String(maxTuition), currency})}</b>
                </p>
                <input type="range" className={sheet.range} min={tuitionFloor ?? 0} max={tuitionCeiling} step={500}
                  value={maxTuition ?? tuitionCeiling} aria-label={copy('Maximum tuition', '最高学费')}
                  onChange={event => changeLocalFilter(() => {setCurrency(currency); setMaxTuition(Number(event.target.value) >= tuitionCeiling ? null : Number(event.target.value))})}/>
              </div>}
              <p className={sheet.help}>{copy('Only listed annual fees in this currency count. No conversion.', '仅筛选以此币种标明年学费的项目，不换算汇率。')}</p>

              <div className={sheet.field}>
                <span className={sheet.fieldLbl}>{copy('Deadline within', '截止时间')}</span>
                <div className={sheet.chips}>
                  {[30, 90].map(days => <button key={days} type="button" className={sheet.chip}
                    aria-pressed={closing === days} onClick={() => changeLocalFilter(() => setClosing(value => value === days ? 0 : days))}>
                    {copy(`${days} days`, `${days} 天内`)}</button>)}
                  <button type="button" className={sheet.chip} aria-pressed={closing === 0}
                    onClick={() => changeLocalFilter(() => setClosing(0))}>{copy('Any', '不限')}</button>
                </div>
              </div>

              {comparableBudget ? <label className={sheet.option} data-checked={withinBudget}>
                <input type="checkbox" checked={withinBudget} onChange={() => changeLocalFilter(() => setTuitionFilter(value => !value))}/>
                <span className={sheet.box} aria-hidden="true">{withinBudget ? <Check size={7}/> : null}</span>
                <span className={sheet.optLabel}>{copy('Tuition within my budget', '学费在我的预算内')}</span>
              </label> : budget && <p className={sheet.help}>{copy('No comparable annual tuition.', '没有可对比的年学费。')}</p>}
            </div>
          </details>

          <p className={sheet.note}>{copy('Choose China and Finland to see both. Add Bachelor’s to narrow the results.',
            '同时选择中国和芬兰，可查看两国的项目。再选“本科”，就只显示两国的本科项目。')}</p>
        </div>
        <div className={sheet.filterAction}><button type="button" className="outline-button" onClick={() => {setPanelOpen(false); document.getElementById('university-results')?.focus()}}>{copy(`Show ${totalLabel} ${shownTotal === 1 ? 'result' : 'results'}`, `显示 ${shownTotal} 个结果`)}</button></div>
      </aside>

      <div className={sheet.main} id="university-results" tabIndex={-1}>
        {activeFilters.length>0&&<div className={sheet.chips} role="group" aria-label={copy('Active filters', '当前筛选')}>
          {activeFilters.map(({label,remove},index)=><button key={index} type="button" className={sheet.chip}
            aria-label={copy(`Remove filter ${label}`, `移除筛选 ${label}`)} onClick={remove}>{label} ×</button>)}
        </div>}
        <div className={shownTotal || loading || error ? sheet.tools : undefined}>
          <ResultsHeading kind="universities" className={!shownTotal && !loading && !error ? 'sr-only' : sheet.count} offset={offset} limit={pagination.limit}
            total={shownTotal} busy={Boolean(loading || updating)} error={error}>{countLabel}</ResultsHeading>
          {shownTotal > 0 && <><label className={sheet.order}>
            <span>{copy('Order', '排序')}</span>
            <select aria-label={copy('Sort results', '排序')} value={sort} onChange={event => {
              const value = event.target.value
              if (value === 'match' || value === 'az' || value === 'close' || value === 'country') changeLocalFilter(() => setSort(value))
            }}>
              {searchTerm&&<option value="match">{copy('Best match', '按相关性')}</option>}
              <option value="close">{copy('Closing soon', '最近截止')}</option>
              <option value="az">{copy('A – Z', '按名称')}</option>
              <option value="country">{copy('Country', '按国家')}</option>
            </select>
          </label>
          <label className={`${sheet.order} ${sheet.pageSize}`}>
            <span>{copy('Per page', '每页')}</span>
            <select aria-label={copy('Results per page', '每页数量')} value={pagination.limit}
              onChange={event => setPageSize(Number(event.target.value))}>
              {RESULT_PAGE_SIZES.map(size => <option key={size} value={size}>{size}</option>)}
            </select>
          </label></>}
        </div>

        {shownTotal > 0 && (funding.expanded || funding.target || Boolean(funding.draft?.leads.length)) && <FundingPlanner listVisible={!view.selected && !view.selectedUniversityId} initialSubject={computing ? view.query : undefined} subjectFiltered={subjectValues.length===1} searchParams={advancedCount ? '' : searchParams} cards={filtered} entries={entries} countries={countryValues} degrees={degreeValues}
          today={today} budget={budget} busy={Boolean(loading || updating || error)}/>}

        {error && <div className={sheet.state} role="alert">
          <p>{copy(visible.length ? 'Could not refresh university results. The previous results remain visible and may not match your latest search.' : 'Could not load university results.', visible.length ? '无法刷新大学搜索结果。当前仍显示此前结果，可能不符合最新搜索条件。' : '无法读取大学搜索结果。')}</p>
          <button onClick={onRetry}>{copy('Retry', '重试')}</button>
        </div>}

        {loading && !visible.length && <div className={sheet.skeletonGrid} role="status"
          aria-label={copy('Searching the catalogue…', '正在搜索目录…')}>
          {Array.from({length: 6}, (_, index) => <div className={sheet.skCard} key={index}>
            <span className={sheet.skPlate}/><span className={sheet.skLine}/>
          </div>)}
        </div>}


        {!loading && visible.some(card => listedTuition(card, today).length || universityDeadline(card,today)) && <p className={sheet.dateNote}>{copy('Deadlines and annual tuition vary by programme. Only recorded amounts and dates are shown.', '各项目截止日期与年学费不同，仅显示已有记录的金额和日期。')}</p>}
        <div className={sheet.shelf} data-updating={Boolean(updating)} aria-busy={updating ? true : undefined}>
          {visible.map(({match, university, entries: owned, programmes}) => {
            const name = copy(university.name, university.name_zh || label(university.name))
            const first = match.programme_contributed_match && (view.query || subjectValues.length || intakeValues.length || languageValues.length)
              ? programmes[0] : null
            const campusMatch = searchTerm && first?.campus &&
              [first.campus, ...first.campus_aliases ?? []].some(value =>
                value.normalize('NFKC').toLowerCase().includes(searchTerm) ||
                (searchTerm.includes('香港') && /hong kong/i.test(value)))
            const shown = first ? {match, university, programmes: [first],
              entries: owned.filter(entry => entry.opportunity_id === first.opportunity_id)}
              : {match, university, entries: owned, programmes}
            const prices = listedTuition(shown, today)
            const tuition = prices.find(price => price.currency === currency) ?? prices[0] ?? null
            const deadline = universityDeadline(shown, today)
            const due = deadline ? rowDate(deadline) : null
            const placeLabel = [university.city, countryLabel(university.country)].filter(Boolean).join(', ')
            const programmeCount = match.programme_contributed_match ? match.matching_programme_count
              : Math.max(match.matching_programme_count, university.programme_directory_count ?? 0, university.programme_count ?? 0, programmes.length)
            return <article className={sheet.card} key={university.university_id}
              data-clickable
              onClick={event => {
                const target = event.target as HTMLElement
                if (target.closest('button,a,[data-bookmark]')) return
                onOpenUniversity(university.university_id, event.currentTarget.querySelector<HTMLButtonElement>('button[data-university-title]'), filters)
              }}>
              <ShelfPlate university={university} name={name}/>
              <div className={sheet.body}>
                <button type="button" data-university-title id={`university-${university.university_id}`} className={sheet.name}
                  onClick={event => {event.stopPropagation(); onOpenUniversity(university.university_id, event.currentTarget, filters)}}>{name}</button>
                {first && <p className={sheet.matchTitle}>
                  {copy(first.name_en || first.name, first.name_zh || label(first.name))}
                  {first.levels.map(level => ' · ' + (degreeLabels[level] || level))}{first.intake && ' · ' + first.intake}
                  {Boolean(first.languages?.length) && ' · ' + first.languages?.map(teachingLanguageLabel).join(' / ')}
                </p>}
                {first && campusMatch && <p className={sheet.matchTitle}>
                  {copy('Programme campus', '项目校区')} · {first.campus}
                </p>}
                <p className={sheet.subLine} data-count-in-column={(!due && !tuition) || undefined}>
                  <MapPin size={12} aria-hidden="true"/>
                  <span className={sheet.place}>{placeLabel || copy('Location not recorded', '地点未记录')}</span>
                  {programmeCount > 0 ? <>
                    <span className={sheet.sep} aria-hidden="true">·</span>
                    <span className={sheet.prog}>{programmeCount.toLocaleString()} {copy(programmeCount === 1 ? 'programme' : 'programmes', '个项目')}</span>
                  </> : null}
                </p>
              </div>
              <div className={sheet.foot}>
                {!due && !tuition && programmeCount > 0 && <span className={sheet.programmeTotal}>
                  <b className={sheet.footB}>{programmeCount.toLocaleString()}</b>{' '}
                  {copy(programmeCount === 1 ? 'programme' : 'programmes', '个项目')}
                </span>}
                {due && <span>
                  <i className={sheet.footK}>{copy('Next programme deadline', '最近项目截止')}</i>
                  <b className={sheet.footB}>{due}</b>
                </span>}
                {tuition && <span>
                  <i className={sheet.footK}>{copy('Recorded annual tuition', '已记录年费')}</i>
                  <b className={sheet.footB}>{money(tuition)}</b>
                </span>}
              </div>
              <span className={sheet.plateSave} data-bookmark>{renderBookmark(university, name)}</span>
            </article>
          })}
        </div>

        {shownTotal > pagination.limit && <Pager offset={offset} limit={pagination.limit} total={shownTotal}
          go={pagination.go} noun={copy('universities', '所大学')}/>}
      </div>
    </div>
  </div>
}
