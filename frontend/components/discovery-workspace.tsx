'use client'

import {useEffect, useRef, useState, type MouseEvent, type ReactNode} from 'react'
import {ArrowLeft, ArrowRight, Bookmark, ExternalLink, MapPin, Search} from 'lucide-react'
import {
  benefitLabels, benefitTerms, checkDate, countryLabel, degreeLabels, feeTerms, filterOpportunities, filters,
  fundingLabels, providerLabels, savedOpportunity, staleDate, unknown, type CatalogueFilters, type Opportunity,
  type SavedItem, type University,
} from '@/lib/catalogue'
import {useCatalogue} from '@/lib/use-catalogue'
import {useCatalogueComparison} from '@/lib/use-catalogue-comparison'
import {useCatalogueLocation} from '@/lib/use-catalogue-location'
import {universityMedia} from '@/lib/university-media'
import type {Workspace} from '@/lib/use-workspace'
import {Heading, PreparationPanel} from './connected-workspace'
import {FundingPreparationPanel} from './funding-preparation-panel'
import {ResearchJobsPanel} from './research-jobs'
import styles from './discovery-workspace.module.css'

type Props = {workspace: Workspace; onPrepare: (applicationId?: string) => void; onAsk?: () => void}
type BookmarkListener = {onBookmarkChange?: () => void}
type DiscoveryModel = ReturnType<typeof useDiscovery>
const noEntries: Opportunity[] = []
const noUniversities: University[] = []
const cdeAwardId = 'e6df2755-7d2e-5c39-b605-5890b6bf1f32'
const searchLabel = '搜索大学、项目、学科或资助'

function useDiscovery(name: 'explore' | 'saved', workspace: Workspace, onBookmarkChange?: () => void) {
  const data = useCatalogue(workspace)
  const navigation = useCatalogueLocation(name)
  const comparison = useCatalogueComparison(data.context.data?.catalogue.entries ?? null, data.saved.data)
  const [announcement, setAnnouncement] = useState('')
  const catalogue = data.context.data?.catalogue
  const entries = catalogue?.entries ?? noEntries
  const universities = data.context.data?.universities ?? noUniversities
  const selection = useRef<string | null>(null)

  useEffect(() => {
    selection.current = navigation.view.selected
    return () => {selection.current = null}
  }, [navigation.view.selected])

  function savedItem(id: string) {
    return data.saved.data?.find(item => item.opportunity_id === id)
  }

  async function bookmark(item: Opportunity) {
    const previous = savedItem(item.opportunity_id)
    if (!await data.bookmark(item)) return
    onBookmarkChange?.()
    if (previous && name === 'saved' && selection.current === item.opportunity_id) navigation.back()
    setAnnouncement(previous ? `已取消收藏 ${item.name}` : `已收藏 ${item.name}`)
  }

  return {
    ...data,
    navigation,
    comparison,
    announcement,
    catalogue,
    entries,
    universities,
    savedItem,
    bookmark,
    capability: (item: Opportunity) => catalogue?.preparation_by_id[item.opportunity_id],
  }
}

export function Discovery({workspace, onPrepare, onAsk, onBookmarkChange}: Props & BookmarkListener) {
  const model = useDiscovery('explore', workspace, onBookmarkChange)
  const {context, entries, universities, navigation} = model
  const {view, location, body, openUniversity, back, clearFilters} = navigation
  const currentUniversity = universities.find(item => item.university_id === view.selectedUniversityId)
  const selected = view.selected && (entries.find(item => item.opportunity_id === view.selected) ?? model.savedItem(view.selected)?.snapshot)
  const shown = filterOpportunities(entries, entries, universities, view)
  const knownUniversities = universities.filter(university => shown.some(item => item.university_id === university.university_id))
  const indexedUniversities = new Set(knownUniversities.map(university => university.university_id))
  const ungrouped = shown.filter(item => !indexedUniversities.has(item.university_id ?? ''))
  const grid = view.group && universities.length > 0
  const campusPage = currentUniversity && location === 'university'

  return <div className="page-content discovery-content">
    {!campusPage && !selected && <Heading title="大学与资助" description="按目的地、学位与资助查找项目，了解官方要求。"/>}
    <ReadStatus resource={context} label="大学目录"/>
    {model.saved.error && <ReadStatus resource={model.saved} label="收藏"/>}
    <MutationStatus model={model}/>
    <ResearchJobsPanel workspace={workspace} openApplication={onPrepare}/>
    {context.data && <div ref={body} tabIndex={-1} className="catalogue-results" aria-label="探索内容">
      {selected ? <>
        <BackButton onClick={back}>{currentUniversity ? '返回大学' : '返回列表'}</BackButton>
        <OpportunityView item={selected} model={model} workspace={workspace} onPrepare={onPrepare} onAsk={onAsk}/>
      </> : campusPage ? <div className={styles.campusPage}>
        <BackButton onClick={back}>返回大学列表</BackButton>
        <UniversityDetail university={currentUniversity} model={model}/>
      </div> : location === 'list' ? <>
        <CoverageNote model={model}/>
        <CatalogueFiltersPanel model={model} entries={entries}/>
        <div className="catalogue-view-switch" role="group" aria-label="目录视图">
          <button aria-pressed={view.group} onClick={() => navigation.update({group: true})}>大学卡片</button>
          <button aria-pressed={!view.group} onClick={() => navigation.update({group: false})}>项目与资助</button>
        </div>
        <Comparison model={model}/>
        <p className={styles.resultCount} aria-live="polite">{grid
          ? `${knownUniversities.length} 所匹配大学 · ${shown.filter(item => item.kind === 'programme').length} 个匹配项目 · ${shown.filter(item => item.kind === 'scholarship').length} 项匹配资助`
          : `${shown.length} 个匹配条目（项目和资助分别计数）`}</p>
        {shown.length === 0 ? entries.length > 0 ? <Empty title="已覆盖目录中没有匹配结果" action="清除筛选" onAction={clearFilters}>可以减少筛选条件，或查看大学官方目录了解更多项目。</Empty>
          : <p className="empty-state">目录中还没有可浏览的项目与资助。</p>
          : grid ? <>
            <div className="university-grid">{knownUniversities.map(university => <UniversityCard key={university.university_id} university={university} programmeCount={shown.filter(item => item.university_id === university.university_id && item.kind === 'programme').length} onOpen={openUniversity}/>)}</div>
            {ungrouped.length > 0 && <section className="independent-awards"><h2 className="section-title">联合项目与独立资助</h2><OpportunityList items={ungrouped} model={model}/></section>}
          </> : <OpportunityList items={shown} model={model}/>}
        <details className="manual-research"><summary>已有官方项目链接？手动准备</summary><PreparationPanel workspace={workspace} openApplication={onPrepare}/></details>
      </> : <><UnavailableSelection model={model}/>
        {view.selected === cdeAwardId && <FundingPreparationPanel
          opportunityId={view.selected} workspace={workspace} openDetails/>}
      </>}
    </div>}
  </div>
}

export function Saved({workspace, onPrepare, onAsk, onExplore, onBookmarkChange, renderDeadlineWatch}: Props & BookmarkListener & {
  onExplore: () => void
  renderDeadlineWatch?: (savedId: string) => ReactNode
}) {
  const model = useDiscovery('saved', workspace, onBookmarkChange)
  const {saved, entries, universities, navigation} = model
  const {view, location, body, back, clearFilters} = navigation
  const savedEntries = saved.data?.map(savedOpportunity) ?? []
  const shown = filterOpportunities(savedEntries, entries, universities, view)
  const selected = view.selected && (savedEntries.find(item => item.opportunity_id === view.selected) ?? entries.find(item => item.opportunity_id === view.selected))

  return <div className={`page-content discovery-content ${styles.savedPage}`}>
    {!selected && <Heading title="我的收藏" description="整理有意向的项目与资助，添加备注并对比。"/>}
    <ReadStatus resource={saved} label="收藏"/>
    {model.context.error && savedEntries.length > 0 && <ReadStatus resource={model.context} label="补充目录信息"/>}
    <MutationStatus model={model}/>
    {saved.data && <div className="catalogue-results" ref={body} tabIndex={-1} aria-label="收藏内容">
      {selected ? <>
        <BackButton onClick={back}>返回列表</BackButton>
        {model.savedItem(selected.opportunity_id) && renderDeadlineWatch?.(selected.opportunity_id)}
        <OpportunityView item={selected} model={model} workspace={workspace} onPrepare={onPrepare} onAsk={onAsk} shortlisted/>
      </> : location !== 'list' ? <UnavailableSelection model={model}/>
        : saved.data.length === 0 && !saved.error && !saved.loading ? <Empty title="还没有收藏" action="去探索大学" onAction={onExplore}>在探索中收藏感兴趣的学位项目或资助。</Empty>
        : saved.data.length > 0 && <>
          <CatalogueFiltersPanel model={model} entries={savedEntries} shortlist/>
          <Comparison model={model}/>
          <p className={styles.savedCount} aria-live="polite">已收藏 {saved.data.length} 项{shown.length !== saved.data.length && ` · ${shown.length} 个匹配收藏`}</p>
          {shown.length ? <OpportunityList items={shown} model={model} shortlist/>
            : <Empty title="没有符合筛选条件的收藏" action="清除筛选" onAction={clearFilters}/>}
        </>}
    </div>}
  </div>
}

function ReadStatus({resource, label}: {resource: DiscoveryModel['context'] | DiscoveryModel['saved']; label: string}) {
  if (resource.error) return <div className={`connection-notice ${styles.readStatus}`} role="alert">
    <p>暂时无法读取{label}。{resource.data && '正在显示上次读取的内容。'}</p>
    <button className="outline-button" onClick={() => void resource.load()}>重试</button>
  </div>
  const hasContent = resource.data !== null && (!Array.isArray(resource.data) || resource.data.length > 0)
  return resource.loading && !hasContent ? <p role="status" className={styles.readStatus}>正在读取{label}…</p> : null
}

function MutationStatus({model}: {model: DiscoveryModel}) {
  return <>
    <p className="sr-only" role="status">{model.announcement}</p>
    {model.comparison.storageWarning && <p className="section-description" role="status">对比选择将保留在当前页面。</p>}
  </>
}

function Empty({title, action, onAction, children}: {title: string; action: string; onAction: () => void; children?: ReactNode}) {
  return <div className={`empty-state ${styles.empty}`}><h2>{title}</h2>{children && <p>{children}</p>}<button className="primary-button" onClick={onAction}>{action}</button></div>
}

function BackButton({onClick, children}: {onClick: () => void; children: ReactNode}) {
  return <button className="outline-button back-to-results" onClick={onClick}><ArrowLeft aria-hidden size={16}/>{children}</button>
}

function UnavailableSelection({model}: {model: DiscoveryModel}) {
  return <>
    <BackButton onClick={model.navigation.back}>{model.navigation.location === 'opportunity' && model.navigation.view.selectedUniversityId ? '返回大学' : '返回列表'}</BackButton>
    <p role="status">{model.navigation.location === 'university' ? '目录中暂时找不到这所大学。' : '列表中暂时找不到这个条目。'}</p>
  </>
}

function CoverageNote({model}: {model: DiscoveryModel}) {
  return <details className={`coverage-note ${styles.coverage}`}>
    <summary>目录覆盖 · {model.universities.length} 所大学 · {model.entries.filter(item => item.kind === 'programme').length} 个项目 · {model.entries.filter(item => item.kind === 'scholarship').length} 项资助</summary>
    <p>{model.catalogue?.coverage}</p>
    <p>目前收录部分项目与资助。准备前请在官方目录核对最新信息。</p>
  </details>
}

function CatalogueFiltersPanel({model, entries, shortlist = false}: {model: DiscoveryModel; entries: Opportunity[]; shortlist?: boolean}) {
  const {view, update} = model.navigation
  const [showAdvanced, setShowAdvanced] = useState(Boolean(view.intake || view.funding || view.provider || view.benefit))
  const options = (key: 'country' | 'qualification' | 'intake') => entries.map(item => item.target[key])
  const select = (label: string, field: keyof CatalogueFilters, values: (string | null | undefined)[], display = (value: string) => value) => {
    const distinct = [...new Set([view[field], ...values].filter((value): value is string => Boolean(value)))]
    return <label>{label}<select value={view[field]} onChange={event => update({[field]: event.target.value})}>
      <option value="">全部</option>
      {distinct.map(value => <option key={value} value={value}>{display(value)}</option>)}
    </select></label>
  }

  const search = <label className="search-box"><Search aria-hidden size={18}/><input aria-label={searchLabel} value={view.query} onChange={event => update({query: event.target.value})} placeholder={shortlist ? '搜索已收藏的项目或资助' : searchLabel}/></label>
  const basicFilters = <>
    {select('国家或地区', 'country', options('country'), countryLabel)}
    {select('学位', 'degree', options('qualification'), value => degreeLabels[value] || value)}
    {select('学科', 'subject', entries.map(item => item.catalogue.subject))}
  </>
  const advancedFilters = <>
    {select('入学时间', 'intake', options('intake'))}
    {select('资助范围', 'funding', Object.keys(fundingLabels), value => fundingLabels[value] || value)}
    {select('资助提供方', 'provider', Object.keys(providerLabels), value => providerLabels[value] || value)}
    {select('资助类型', 'benefit', Object.keys(benefitLabels), value => benefitLabels[value] || value)}
  </>
  const activeFilters = (Object.keys(filters) as (keyof CatalogueFilters)[]).filter(key => view[key])
  const reset = activeFilters.length > 0 && <button className={styles.resetFilters} onClick={model.navigation.clearFilters}>重置当前筛选</button>

  if (shortlist) {
    const activeCount = activeFilters.filter(key => key !== 'query').length
    return <div className={`discovery-filters ${styles.filters} ${styles.savedFilters}`}>
      {search}
      <details className={styles.savedFilterDetails}>
        <summary>筛选{activeCount > 0 && `（${activeCount}）`}</summary>
        <div className="filter-grid">{basicFilters}{advancedFilters}</div>
        {reset}
      </details>
    </div>
  }

  return <div className={`discovery-filters ${styles.filters}`}>
    {search}
    <div className="filter-grid">{basicFilters}</div>
    <details className={styles.advanced} open={showAdvanced} onToggle={event => setShowAdvanced(event.currentTarget.open)}>
      <summary>更多筛选</summary>
      <div className="filter-grid">{advancedFilters}</div>
    </details>
    {reset}
  </div>
}

function UniversityCard({university, programmeCount, onOpen}: {university: University; programmeCount: number; onOpen: (id: string, target: HTMLElement) => void}) {
  return <article className={`university-card ${styles.photoCard}`}>
    <div className={`university-card-open ${styles.cardFrame}`}>
      <UniversityVisual university={university}/>
      <div className={`university-card-body ${styles.cardBody}`}>
        <span className="university-location"><MapPin aria-hidden size={14}/>{university.city && `${university.city} · `}{countryLabel(university.country)}</span>
        <h2>{university.name}</h2>
        {university.name_zh && <p>{university.name_zh}</p>}
        <div className="university-card-counts">
          <span>{programmeCount} 个匹配项目</span>
          <span>{university.award_count ? `${university.award_count} 项已收录资助` : '提供官方资助目录'}</span>
        </div>
        <button id={`university-${university.university_id}`} className={`university-card-footer ${styles.cardOpen}`} onClick={event => onOpen(university.university_id, event.currentTarget)} aria-label={`查看大学详情 · ${university.name_zh || university.name}`}>查看大学 <ArrowRight aria-hidden size={17}/></button>
      </div>
    </div>
    <UniversityImageCredit university={university}/>
  </article>
}

function UniversityDetail({university, model}: {university: University; model: DiscoveryModel}) {
  const items = model.entries.filter(item => item.university_id === university.university_id)
  const programmes = items.filter(item => item.kind === 'programme')
  const awards = items.filter(item => item.kind === 'scholarship')
  return <>
    <section className={`university-profile ${styles.universityProfile}`}>
      <div className={styles.campusHero}>
        <UniversityVisual key={university.university_id} university={university} eager/>
        <div className={styles.campusHeroBody}>
          <p className={styles.campusLocation}><MapPin aria-hidden size={16}/>{university.city && `${university.city} · `}{countryLabel(university.country)}</p>
          <h1 tabIndex={-1} data-catalogue-title>{university.name}</h1>
          {university.name_zh && <p className={styles.campusChineseName}>{university.name_zh}</p>}
        </div>
      </div>
      <UniversityImageCredit university={university}/>
      <div className={styles.campusSummary}>
        <div className={`action-row ${styles.campusLinks}`}>
          {university.programme_directory_url && <a href={university.programme_directory_url} target="_blank" rel="noreferrer">官方课程信息 <ExternalLink aria-hidden size={14}/></a>}
          {university.funding_directory_url && <a href={university.funding_directory_url} target="_blank" rel="noreferrer">官方资助信息 <ExternalLink aria-hidden size={14}/></a>}
        </div>
        <details><summary>收录范围 · 核对日期 {checkDate(university.checked_at)}</summary><p>{university.coverage_note}</p></details>
      </div>
    </section>
    <div className={styles.campusSections}>
      <section className={styles.itemSection}>
        <h2 className="section-title">学位项目（{programmes.length}）</h2>
        <OpportunityList items={programmes} model={model} campus/>
      </section>
      <section className={`${styles.itemSection} ${styles.campusAwards}`}>
        <h2 className="section-title">资助（{awards.length}）</h2>
        {awards.length > 0 ? <OpportunityList items={awards} model={model} campus/> : <p className={`section-description ${styles.awardGap}`}>具体资助待核实。请查阅上方的官方资助信息。</p>}
      </section>
    </div>
    <Comparison model={model}/>
  </>
}

function OpportunityList({items, model, shortlist = false, campus = false}: {items: Opportunity[]; model: DiscoveryModel; shortlist?: boolean; campus?: boolean}) {
  const HeadingTag = campus ? 'h3' : 'h2'
  const cardLayout = campus || shortlist
  return <div className={shortlist ? `${styles.itemList} ${styles.savedList}` : styles.itemList}>{items.map(item => {
    const saved = model.savedItem(item.opportunity_id)
    const capability = model.capability(item)
    const open = (event: MouseEvent<HTMLButtonElement>) => model.navigation.openOpportunity(item.opportunity_id, event.currentTarget)
    const actions = <div className="opportunity-actions">
      <BookmarkButton item={item} model={model}/>
      <CompareButton item={item} model={model}/>
      <button id={`details-${item.opportunity_id}`} className="outline-button" onClick={open}>查看详情</button>
      {item.kind === 'programme' && capability && <button id={`prepare-${item.opportunity_id}`} className="primary-button" disabled={model.actionsBlocked || !capability.available} aria-describedby={!capability.available ? `preparation-reason-${item.opportunity_id}` : undefined} onClick={event => model.navigation.openOpportunity(item.opportunity_id, event.currentTarget, true)}>开始准备</button>}
    </div>
    return <article className={`opportunity-row ${styles.row}${cardLayout ? ` ${styles.cardRow}` : ''}${shortlist ? ` ${styles.savedCard}` : ''}`} key={item.opportunity_id}>
      <div>
        <span className="opportunity-kind">{kindLabel(item)}{item.mode === 'fixture' && ' · 离线样例'}</span>
        <HeadingTag><button className={styles.titleButton} id={`title-${item.opportunity_id}`} onClick={open}>{item.name}</button></HeadingTag>
        {!campus && <p>{item.target.institution || unknown}</p>}
        <p className="section-description">{[item.target.country && countryLabel(item.target.country), degreeLabel(item), `入学 ${item.target.intake || unknown}`].filter(Boolean).join(' · ')}</p>
        {cardLayout && actions}
        {campus && <p>校区 {item.target.campus || unknown}</p>}
        {campus && item.kind === 'scholarship' ? <AwardTerms item={item}/> : <p>{fundingLabels[item.catalogue.funding_state] || unknown}</p>}
        <p className={styles.sourceLine}>{cardLayout && <SourceLink item={item}/>}<small>核对日期 {checkDate(item.catalogue.checked_at)}{staleDate(item.catalogue.checked_at) ? ' · 准备前需复核' : ''}</small></p>
        {saved?.stale && <p className="connection-notice">{saved.status === 'unavailable' ? '当前目录无此条目，已保留收藏时的记录。' : '收藏来源有变动或已过核对期，请查看详情。'}</p>}
        {item.kind === 'programme' && capability?.available === false && <p id={`preparation-reason-${item.opportunity_id}`} className="section-description">{capability.reason || '此项目暂不可自动准备。'}</p>}
      </div>
      {!cardLayout && actions}
      {shortlist && saved && <NoteEditor key={item.opportunity_id} item={saved} blocked={model.blocked} onSave={(value, revision) => model.note(saved, value, revision)}/>}
    </article>
  })}</div>
}

function BookmarkButton({item, model, detailed = false}: {item: Opportunity; model: DiscoveryModel; detailed?: boolean}) {
  const saved = Boolean(model.savedItem(item.opportunity_id))
  return <button className="outline-button" aria-pressed={saved} disabled={model.blocked} onClick={() => void model.bookmark(item)}>
    <Bookmark aria-hidden size={16} fill={saved ? 'currentColor' : 'none'}/>{saved ? '取消收藏' : detailed ? '收藏这个条目' : '收藏'}
  </button>
}

function CompareButton({item, model}: {item: Opportunity; model: DiscoveryModel}) {
  const selected = model.comparison.selected.includes(item.opportunity_id)
  return <button className={`outline-button ${styles.compareButton}`} aria-pressed={selected} disabled={!selected && model.comparison.full} title={!selected && model.comparison.full ? '最多对比四项' : undefined} onClick={() => model.comparison.toggle(item.opportunity_id)}>
    {selected ? '移出对比' : '加入对比'}
  </button>
}

function kindLabel(item: Opportunity) {
  return item.kind === 'programme' ? '学位项目' : '资助'
}

function degreeLabel(item: Opportunity) {
  const value = item.target.qualification
  return value ? degreeLabels[value] || value : unknown
}

function SourceLink({item}: {item: Opportunity}) {
  return <a href={item.target.candidate_url} target="_blank" rel="noreferrer">{item.mode === 'fixture' ? '查看样例项目链接' : '查看官方页面'} <ExternalLink aria-hidden size={14}/></a>
}

function AwardTerms({item}: {item: Opportunity}) {
  const award = item.scholarship
  if (!award) return <p>{fundingLabels[item.catalogue.funding_state] || unknown}</p>
  return <>
    <ul className={styles.awardList}>{award.benefits.map((benefit, index) => <li key={index}>{benefit.description} · {benefitTerms(benefit)}</li>)}</ul>
    <ul className={styles.awardList}>{award.conditions.map((condition, index) => <li key={index}>{condition}</li>)}</ul>
  </>
}

function OpportunityView({item, model, workspace, onPrepare, onAsk, shortlisted}: Props & {item: Opportunity; model: DiscoveryModel; shortlisted?: boolean}) {
  const saved = model.savedItem(item.opportunity_id)
  const capability = model.capability(item)
  const preparing = model.navigation.view.preparing === item.opportunity_id
  const awards = item.catalogue.funding_ids.flatMap(id => model.entries.find(candidate => candidate.opportunity_id === id) ?? [])
  const preparation = useRef<HTMLDivElement>(null)
  const isCdeFunding = item.opportunity_id === cdeAwardId
  const programmePreparation = item.kind === 'programme' && !isCdeFunding
  const canPrepare = programmePreparation && Boolean(capability?.available)
  useEffect(() => {
    if (preparing && canPrepare) {
      preparation.current?.focus({preventScroll: true})
      preparation.current?.scrollIntoView({block: 'start'})
    }
  }, [preparing, canPrepare])

  const prepare = () => {
    if (preparing) {
      preparation.current?.focus()
      return
    }
    model.navigation.update({preparing: item.opportunity_id})
  }

  const university = model.universities.find(entry => entry.university_id === item.university_id)
  const showCampus = item.kind === 'programme' && university && universityMedia[university.university_id]?.image

  return <>
    <article className="opportunity-detail">
      <header className={styles.recordHeader}>
        <div className={styles.recordIntro}>
          <p className="opportunity-kind">{kindLabel(item)}{item.mode === 'fixture' && ' · 离线样例'}</p>
          <h1 tabIndex={-1} data-catalogue-title>{item.name}</h1>
          {shortlisted && !saved && <p className="section-description">尚未收藏</p>}
          <p>{item.target.institution || item.catalogue.provider_name || unknown}</p>
          <p className={styles.recordMeta}>{degreeLabel(item)} · 入学 {item.target.intake || unknown} · 校区 {item.target.campus || unknown}</p>
        </div>
        {showCampus && <figure className={styles.recordPhoto}>
          <div className={styles.recordPhotoFrame}><UniversityVisual university={university} eager/></div>
          <figcaption><UniversityImageCredit university={university}/></figcaption>
        </figure>}
      </header>
      <div className={`action-row ${styles.detailActions}`}>
        <BookmarkButton item={item} model={model} detailed/>
        <CompareButton item={item} model={model}/>
        {canPrepare && <button className="primary-button" disabled={model.actionsBlocked} onClick={prepare}>开始准备这个项目</button>}
      </div>
      <p className={styles.sourceLine}><SourceLink item={item}/><span>核对日期 {checkDate(item.catalogue.checked_at)}{staleDate(item.catalogue.checked_at) ? ' · 请重新核对' : ''}</span></p>
      <p>{item.catalogue.coverage_note}</p>
      {saved?.stale && <div className="connection-notice">
        <p>{saved.status === 'unavailable' ? '当前目录无此条目，已保留收藏时的记录。' : '请复核当前来源与收藏时的记录。'}</p>
        <details><summary>查看收藏时的项目摘要</summary><p>{saved.snapshot.name} · {saved.snapshot.target.intake || unknown}</p><p>{saved.snapshot.catalogue.coverage_note}</p></details>
      </div>}
      {item.catalogue.costs.length > 0 && <section>
        <h2>费用与预算边界</h2>
        <dl className={`cost-list ${styles.feeList}`}>{item.catalogue.costs.map((fee, index) => <div key={index}><dt>{fee.description}</dt><dd>{feeTerms(fee)}</dd><dd>{fee.note}</dd></div>)}</dl>
        <p>生活、住宿、保险和旅行费用请另行核对。</p>
      </section>}
      {item.catalogue.requirements.length > 0 && <section>
        <h2>初步要求</h2>
        <ul>{item.catalogue.requirements.map((requirement, index) => <li key={index}>{requirement.text}</li>)}</ul>
      </section>}
      <section>
        <h2>{item.kind === 'scholarship' ? '资助金额与资格条件' : '资助与申请'}</h2>
        <p>{fundingLabels[item.catalogue.funding_state] || unknown}</p>
        {item.kind === 'scholarship' && <><AwardTerms item={item}/>{item.scholarship?.note && <p>{item.scholarship.note}</p>}</>}
        {awards.map(award => <button className="funding-link" key={award.opportunity_id} onClick={() => model.navigation.openOpportunity(award.opportunity_id)}>{award.name} · {fundingLabels[award.catalogue.funding_state] || unknown}</button>)}
        {item.catalogue.funding_note && <p>{item.catalogue.funding_note}</p>}
        <p>{item.catalogue.application_method}</p>
        <Deadlines item={item}/>
      </section>
      {isCdeFunding &&
        <FundingPreparationPanel key={`funding-${item.opportunity_id}`} opportunityId={item.opportunity_id} workspace={workspace} openDetails={preparing}/>}
      {(item.unknowns.length > 0 || item.evidence.length > 0) && <section>
        <h2>来源与待核实信息</h2>
        {item.unknowns.length > 0 && <ul>{item.unknowns.map((value, index) => <li key={index}>{value}</li>)}</ul>}
        {item.evidence.map(evidence => <details className="source-evidence" key={evidence.evidence_id}><summary>{evidence.mode === 'fixture' ? '样例来源' : '官方来源'} · {checkDate(evidence.checked_at)}</summary><p>{evidence.excerpt}</p><a href={evidence.url} target="_blank" rel="noreferrer">打开来源</a></details>)}
      </section>}
      {saved && <NoteEditor key={`note-${saved.opportunity_id}`} item={saved} blocked={model.blocked} onSave={(value, revision) => model.note(saved, value, revision)}/>}
    </article>
    <Comparison model={model}/>
    {programmePreparation && <>
      {!capability?.available && (model.context.error ? <ReadStatus resource={model.context} label="准备选项"/> : <p className="connection-notice">{model.context.loading ? '正在读取准备选项…' : capability?.reason || '此项目暂不可自动准备。'}</p>)}
      {preparing && capability?.available && <div ref={preparation} tabIndex={-1}>
        <PreparationPanel key={item.opportunity_id} workspace={workspace} openApplication={onPrepare} preset={{source_url: item.target.candidate_url, intake: capability.intake || '', intake_note: capability.intake_note, opportunity_id: item.opportunity_id}}/>
        {onAsk && <button className="outline-button" onClick={onAsk}>打开助手</button>}
      </div>}
    </>}
  </>
}

function Deadlines({item}: {item: Opportunity}) {
  if (!item.catalogue.deadlines?.length) return <p>截止日期 {item.catalogue.deadline || unknown}</p>
  return <div className="sourced-deadlines">
    <h3>日期与适用范围</h3>
    {item.catalogue.deadlines.map((deadline, index) => <article key={index}>
      <h4>{deadline.label}</h4>
      <p><strong>{deadline.date || '完整日期待核实'}</strong>{deadline.time ? ` · ${deadline.time}` : ' · 具体时间未提供'}{deadline.timezone ? ` · ${deadline.timezone}` : ' · 时区未提供'}</p>
      <p>{deadline.applicable_scope}</p>
      <details><summary>查看日期原文与来源</summary><p>{deadline.source_text}</p>
        {item.evidence.filter(evidence => deadline.evidence_ids.includes(evidence.evidence_id)).map(evidence => <a key={evidence.evidence_id} href={evidence.url} target="_blank" rel="noreferrer">官方日期来源</a>)}
      </details>
    </article>)}
  </div>
}

const comparisonRows: {label: string; value: (item: Opportunity) => ReactNode}[] = [
  {label: '条目类型', value: kindLabel},
  {label: '大学 / 机构', value: item => item.target.institution || unknown},
  {label: '学位 / 入学', value: item => `${degreeLabel(item)} · ${item.target.intake || unknown}`},
  {label: '校区', value: item => item.target.campus || unknown},
  {label: '费用', value: item => item.catalogue.costs.length ? item.catalogue.costs.map((fee, index) => <p key={index}>{fee.description} · {feeTerms(fee)}</p>) : unknown},
  {label: '资助', value: item => <>{fundingLabels[item.catalogue.funding_state] || unknown}{item.scholarship?.benefits.map((benefit, index) => <p key={index}>{benefitTerms(benefit)}</p>)}</>},
  {label: '截止日期', value: item => item.catalogue.deadlines?.length ? item.catalogue.deadlines.map((deadline, index) => <p key={index}>{deadline.label} · {deadline.date || unknown}</p>) : item.catalogue.deadline || unknown},
  {label: '来源核对', value: item => <>{checkDate(item.catalogue.checked_at)} <SourceLink item={item}/></>},
]

function Comparison({model}: {model: DiscoveryModel}) {
  const {entries, clear, full, toggle, unavailable} = model.comparison
  if (!entries.length && !unavailable) return null
  return <section className="catalogue-comparison" aria-label="项目对比">
    <div className={`action-row ${styles.comparisonHeading}`}><h2>对比（{entries.length}/4）</h2><button className="outline-button" onClick={clear}>清空对比</button></div>
    {unavailable > 0 && <p className="section-description">{unavailable} 个选择暂时无法读取。</p>}
    {entries.length === 1 && <p>再选择一个条目开始对比。</p>}
    {entries.length >= 2 && <>
      <p className="section-description">{full && '已选满四项。'}费用按来源中的币种及计费周期显示。</p>
      <div className={styles.tableScroll} tabIndex={0} role="region" aria-label="收藏对比表">
        <table><thead><tr><th scope="col">对比项</th>{entries.map(item => <th scope="col" key={item.opportunity_id}>
          <button id={`compared-${item.opportunity_id}`} className={styles.titleButton} onClick={event => model.navigation.openOpportunity(item.opportunity_id, event.currentTarget)}>{item.name}</button>
          {model.savedItem(item.opportunity_id)?.stale && <small> · 来源需复核</small>}
          <button className={styles.removeComparison} aria-label={`移出对比 ${item.name}`} onClick={() => toggle(item.opportunity_id)}>移出</button>
        </th>)}</tr></thead>
        <tbody>{comparisonRows.map(row => <tr key={row.label}><th scope="row">{row.label}</th>{entries.map(item => <td key={item.opportunity_id}>{row.value(item)}</td>)}</tr>)}</tbody></table>
      </div>
    </>}
  </section>
}

function NoteEditor({item, blocked, onSave}: {item: SavedItem; blocked: boolean; onSave: (value: string, revision: number) => Promise<boolean>}) {
  const [value, setValue] = useState(item.note)
  const [baseline, setBaseline] = useState({note: item.note, revision: item.revision})
  const [didSave, setDidSave] = useState(false)
  const saving = useRef(false)
  const changed = item.revision !== baseline.revision

  function loadLatest() {
    setValue(item.note)
    setBaseline({note: item.note, revision: item.revision})
  }

  useEffect(() => {
    if (changed && !saving.current && (value === baseline.note || value === item.note)) {
      setValue(item.note)
      setBaseline({note: item.note, revision: item.revision})
    }
  }, [changed, item.note, item.revision, baseline.note, value])

  return <details className={styles.noteDisclosure}>
    <summary>个人备注{item.note && <small> · 已有备注</small>}{value !== item.note && <small> · 有未保存的修改</small>}</summary>
    <form className="saved-note" onSubmit={event => {
      event.preventDefault()
      if (blocked || changed || value === item.note || saving.current) return
      saving.current = true
      void onSave(value, baseline.revision).then(ok => {
        saving.current = false
        setDidSave(ok)
        if (ok) setBaseline({note: value, revision: baseline.revision})
      })
    }}>
      <label>个人备注<textarea maxLength={5000} rows={3} value={value} disabled={blocked} onChange={event => {setValue(event.target.value); setDidSave(false)}}/></label>
      {changed && value !== baseline.note && value !== item.note && <div className="connection-notice" role="status">
        <p>备注已在其他页面更新。你的未保存文字仍保留在上方。</p>
        <p>最新已保存备注 · {item.note || '空白'}</p>
        <button type="button" className="outline-button" onClick={loadLatest}>采用最新备注</button>
        <button type="button" className="outline-button" onClick={() => setBaseline({note: item.note, revision: item.revision})}>保留我的文字，确认覆盖</button>
      </div>}
      <button className="outline-button" disabled={blocked || changed || value === item.note}>保存备注</button>
      {didSave && <span role="status">备注已保存</span>}
    </form>
  </details>
}

function UniversityVisual({university, eager = false}: {university: University; eager?: boolean}) {
  const [failed, setFailed] = useState<string | null>(null)
  const media = universityMedia[university.university_id]
  const photograph = media?.image && failed !== media.image ? media.image : undefined
  const initials = university.name.split(/\s+/).filter(word => !['of', 'the', 'and'].includes(word.toLowerCase())).slice(0, 3).map(word => word[0]).join('')
  return <div className={`university-visual ${styles.campusVisual} ${photograph ? 'has-photo' : 'university-visual-fallback'}`}>
    <img src={photograph || '/illustrations/world-land.svg'} alt={photograph ? media?.imageAlt || university.name : ''} onError={() => {if (photograph) setFailed(photograph)}} loading={eager ? 'eager' : 'lazy'}/>
    {!photograph && <><span className="university-cover-country">{countryLabel(university.country)}</span><span className="university-initials" aria-hidden>{initials}</span><small>暂无校园照片</small></>}
  </div>
}

function UniversityImageCredit({university}: {university: University}) {
  const media = universityMedia[university.university_id]
  if (!media?.image) return null
  return <details className={`university-image-credit ${styles.imageCredit}`}><summary>图片来源与许可</summary><p>
    <a href={media.creatorUrl || media.sourceUrl} target="_blank" rel="noreferrer">{media.credit || '图片作者'}</a> · <a href={media.sourceUrl} target="_blank" rel="noreferrer">原始图片</a>
    {media.licenseUrl && <> · <a href={media.licenseUrl} target="_blank" rel="noreferrer">{media.license}</a></>}
  </p></details>
}
