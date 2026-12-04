'use client'

import {useNotice} from "../lib/use-notice"
import {localizedLabels, t, currentLanguage} from '../lib/language'
import {catalogueText, intakeLabel} from '../lib/catalogue-display'
import {AcademicName, OriginalAcademicNames, useAcademicLabel, PublicName, OriginalPublicName} from '@/lib/academic-names'
import {publicName} from '@/lib/public-names'
import {useCallback, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode} from 'react'
import {ArrowLeft, ArrowUpRight, Award, Bookmark, ExternalLink, MapPin, Search} from 'lucide-react'
import {
  benefitLabels, benefitTerms, checkDate, countryLabel, degreeLabels, feeTerms, filterOpportunities, filters,
  fundingLabels, nextCatalogueDeadline, providerLabels, savedOpportunity, sortByCatalogueDeadline, staleDate, subjectLabel, unknown, type CatalogueFilters, type Opportunity,
  type SavedItem, type University,
} from '@/lib/catalogue'
import {universityResourceLinks, type UniversityResources} from '@/lib/catalogue-resource-links'
import {useCatalogue, useCatalogueRead} from '@/lib/use-catalogue'
import {useCatalogueComparison} from '@/lib/use-catalogue-comparison'
import {useCatalogueLocation} from '@/lib/use-catalogue-location'
import {universityMedia} from '@/lib/university-media'
import type {CatalogueReference, Workspace} from '@/lib/use-workspace'
import type {ProfileFields} from '@/lib/profile-editor'
import {api, type Evidence} from '@/lib/workspace-api'
import {Heading, PreparationPanel} from './connected-workspace'
import {FundingPreparationPanel} from './funding-preparation-panel'
import {ResearchJobsPanel} from './research-jobs'
import {UniversityScholarshipDirectory} from './university-scholarship-directory'
import {UniversityProgrammeDirectory} from './university-programme-directory'
import {ExploreControls, exploreText} from './explore-controls'
import {CatalogueSelect} from './catalogue-select'
import {scholarshipBenefit, universityCardFacts} from '@/lib/catalogue-card-facts'
import type {ExploreProgramme, ExploreResponse, ExploreScholarship, ExploreUniversity} from '@/lib/explore-catalogue'
import styles from './discovery-workspace.module.css'

type Props = {
  workspace: Workspace
  onPrepare: (applicationId?: string) => void
  onAsk?: (reference: CatalogueReference, opener: HTMLButtonElement) => void
  onOpenAssistant?: () => void
  renderDeadlineWatch?: (savedId: string) => ReactNode
}
type BookmarkListener = {onBookmarkChange?: () => void}
type DiscoveryModel = ReturnType<typeof useDiscovery>
const noEntries: Opportunity[] = []
const noUniversities: University[] = []
const cdeAwardId = 'e6df2755-7d2e-5c39-b605-5890b6bf1f32'
const searchLabel = '搜索大学、项目、学科或资助'
const filterKeys = Object.keys(filters) as (keyof CatalogueFilters)[]

type Budget = NonNullable<ProfileFields['budget']>
type SourcedCatalogue = Opportunity['catalogue'] & {funding_evidence_ids?: string[]; application_evidence_ids?: string[]}
type CatalogueFee = Opportunity['catalogue']['costs'][number] & {fee_category?: string | null; student_category?: string}
type SourcedRequirement = Opportunity['catalogue']['requirements'][number] & {evidence_state?: string}
const budgetPeriods: Record<string, string> = localizedLabels({year: '每年', month: '每月', total: '整个课程'})
const amountFormat = new Intl.NumberFormat('en', {maximumFractionDigits: 2})

function useDiscovery(name: 'explore' | 'saved', workspace: Workspace, onBookmarkChange?: () => void) {
  const data = useCatalogue(workspace)
  const navigation = useCatalogueLocation(name)
  const comparison = useCatalogueComparison(data.context.data?.catalogue.entries ?? null, data.saved.data)
  const [announcement, setAnnouncement] = useNotice()
  const [removal, setRemoval] = useState<{item: Opportunity; saved: SavedItem; draft?: NoteDraft; opener: HTMLElement | null} | null>(null)
  const catalogue = data.context.data?.catalogue
  const entries = catalogue?.entries ?? noEntries
  const universities = data.context.data?.universities ?? noUniversities
  const selection = useRef<string | null>(null)
  const selected = entries.find(item => item.opportunity_id === navigation.view.selected) ??
    data.saved.data?.find(item => item.opportunity_id === navigation.view.selected)?.snapshot
  const showBudget = selected?.kind === 'programme' || comparison.entries.length >= 2
  const readBudget = useCallback(async () => {
    if (!showBudget) return null
    const profile = await api<{fields?: Pick<ProfileFields, 'budget'>}>('/profile')
    return profile.fields?.budget ?? null
  }, [showBudget])
  const budget = useCatalogueRead(readBudget)

  useEffect(() => {
    selection.current = navigation.view.selected
    return () => {selection.current = null}
  }, [navigation.view.selected])

  function savedItem(id: string) {
    return data.saved.data?.find(item => item.opportunity_id === id)
  }

  async function bookmark(item: Opportunity) {
    const previous = savedItem(item.opportunity_id)
    if (previous && noteDrafts.has(item.opportunity_id)) {
      setRemoval({item, saved: previous, draft: noteDrafts.get(item.opportunity_id), opener: document.activeElement instanceof HTMLElement ? document.activeElement : null})
      return
    }
    if (previous) {await removeBookmark(item, previous); return}
    if (!await data.bookmark(item)) return
    onBookmarkChange?.()
    setAnnouncement({key: "已收藏 {0}", values: [publicName(item)]})
  }

  async function removeBookmark(item: Opportunity, previous: SavedItem) {
    if (!await data.bookmark(item, previous.revision)) {
      setAnnouncement("未能取消收藏。请核对最新记录后重试。")
      return false
    }
    onBookmarkChange?.()
    if (name === 'saved' && selection.current === item.opportunity_id) navigation.back()
    setAnnouncement({key: "已取消收藏 {0}，可在五分钟内撤销。", values: [publicName(item)]})
    return true
  }

  async function confirmRemoval() {
    if (!removal || data.blocked) return false
    const ok = await removeBookmark(removal.item, removal.saved)
    if (ok) setRemoval(null)
    return ok
  }

  async function undoBookmark(id: string) {
    const restored = await data.undoBookmark(id)
    if (!restored) {
      setAnnouncement("未能撤销。请核对最新收藏，不能覆盖其他页面重新保存的记录。")
      return
    }
    const draft = noteDrafts.get(restored.opportunity_id)
    if (draft && draft.baseline === restored.note) updateNoteDraft(restored.opportunity_id, {...draft, revision: restored.revision})
    onBookmarkChange?.()
    setAnnouncement({key: "已恢复收藏 {0}、备注与原日期提醒设置。", values: [publicName(restored.snapshot)]})
  }

  return {
    ...data,
    navigation,
    comparison,
    announcement,
    removal,
    cancelRemoval: () => setRemoval(null),
    confirmRemoval,
    undoBookmark,
    catalogue,
    entries,
    universities,
    savedItem,
    bookmark,
    budget,
    capability: (item: Opportunity) => catalogue?.preparation_by_id?.[item.opportunity_id],
  }
}

export function Discovery({workspace, onPrepare, onAsk, onOpenAssistant, onBookmarkChange, renderDeadlineWatch}: Props & BookmarkListener) {
  const model = useDiscovery('explore', workspace, onBookmarkChange)
  const {context, entries, universities, navigation} = model
  const {view, location, body, openOpportunity, back, update} = navigation
  const universityTab = view.tab === 'universities'
  const query = universityTab ? view.query : view.scholarshipQuery
  const filters = new URLSearchParams({tab: view.tab, offset: String(view.offset), limit: '25'})
  if (query.trim()) filters.set('query', query.trim().slice(0, 200))
  if (view.country) filters.set('country', view.country.slice(0, 100))
  if (universityTab && ['bachelor', 'master', 'phd', 'other'].includes(view.degree)) filters.set('degree', view.degree)
  if (universityTab && view.subject) filters.set('subject', view.subject.slice(0, 100))
  const params = filters.toString()
  const readResults = useCallback(async () => ({
    params, result: await api<ExploreResponse>(`/catalogue/explore?${params}`),
  }), [params])
  const results = useCatalogueRead(readResults, {revisionKey: workspace.connection?.mode})
  const page = results.data?.params === params ? results.data.result : null
  const countries = Array.from(new Set([
    ...universities.map(university => university.country).filter(Boolean),
    ...(results.data?.result.facets.countries ?? []),
  ]))
  const universityMatches = page?.items.filter(item => 'university' in item) ?? []
  const scholarshipMatches = page?.items.filter(item => 'title' in item) ?? []
  const campusMatch = universityMatches.find(item => item.university?.university_id === view.selectedUniversityId)
  const matchingPageParams = new URLSearchParams(params)
  matchingPageParams.set('offset', '0')
  matchingPageParams.set('limit', '1')
  if (view.selectedUniversityId) matchingPageParams.set('university_id', view.selectedUniversityId)
  matchingPageParams.set('programme_offset', String(view.programmeOffset))
  const matchingPageKey = view.selectedUniversityId && view.programmeOffset ? matchingPageParams.toString() : ''
  const readMatchingPage = useCallback(async () => matchingPageKey ? {
    key: matchingPageKey, result: await api<ExploreResponse>(`/catalogue/explore?${matchingPageKey}`),
  } : null, [matchingPageKey])
  const matchingResource = useCatalogueRead(readMatchingPage)
  const matchingPage = matchingResource.data?.key === matchingPageKey
    ? matchingResource.data.result.items.find(item => 'university' in item) : null
  const currentUniversity = universities.find(item => item.university_id === view.selectedUniversityId) ?? campusMatch?.university
  const selected = view.selected && (entries.find(item => item.opportunity_id === view.selected) ?? model.savedItem(view.selected)?.snapshot)
  const matchedProgramme = (view.programmeOffset ? matchingPage : campusMatch)?.matching_programmes.find(
    programme => programme.opportunity_id === view.selected,
  )
  const directoryAward = scholarshipMatches.find(item => `directory-award-${item.id}` === view.selected)
  const campusPage = currentUniversity && location === 'university'
  const listVisible = location === 'list'
  const resultLabel = exploreText(page?.total === 1 ? 'result' : 'results', '条结果')

  function goToPage(offset: number) {
    update({offset, scrollY: 0})
    document.getElementById('explore-tab-panel')?.focus()
  }

  function hasOpportunity(id?: string | null) {
    return Boolean(id && entries.some(item => item.opportunity_id === id))
  }

  return <div className={`page-content discovery-content ${styles.explorePage}`}>
    <ReadStatus resource={context} label={t("大学目录")}/>
    {model.saved.error && <ReadStatus resource={model.saved} label={t("收藏")}/>}
    <MutationStatus model={model}/>
    <RetainedResearch workspace={workspace} onPrepare={onPrepare}/>
    <div ref={body} tabIndex={-1} className="catalogue-results" aria-label={t("探索内容")}>
      <div hidden={!listVisible} className={styles.catalogueLayout}>
        <h1 data-catalogue-title tabIndex={-1}>{universityTab?'Universities':'Scholarships'}</h1><p className={styles.catalogueIntro}>Find your next chapter. Explore courses, requirements and funding.</p>
        <ExploreControls view={view} update={update} countries={countries}
          facets={page?.facets ?? (universityTab && results.data?.params.startsWith('tab=universities&') ? results.data.result.facets : undefined)}/>
        <div role="tabpanel" tabIndex={-1} id="explore-tab-panel" aria-labelledby={`explore-tab-${view.tab}`}>
          {listVisible && <Comparison model={model}/>}
          {results.error && <div role="alert" className="connection-notice">
            <p>{exploreText('Could not load the search results.', '无法加载搜索结果。')}</p>
            <button type="button" className="outline-button" onClick={() => void results.load()}>{t("重试")}</button>
          </div>}
          {!page && !results.error && <p role="status">{exploreText('Searching the catalogue…', '正在搜索目录…')}</p>}
          {page && <>
            <div className={styles.resultsSummary}>
              <p className={styles.resultCount} role="status">{page.total} {resultLabel}</p>
            </div>
            {page.total === 0 && <p className="empty-state">{exploreText('No results match your search.', '没有符合搜索条件的结果。')}</p>}
            {universityTab ? <div className="university-grid">
              {universityMatches.map(match => match.university ?
                <UniversityCard key={match.university.university_id} university={match.university} match={match.programme_contributed_match ? match.matching_programmes[0] : undefined} model={model}/>
                : match.matching_programmes.map(programme => <article className={styles.exploreListing}
                  key={programme.opportunity_id ?? programme.url ?? programme.name}>
                  <p className="opportunity-kind">{exploreText('Joint programme', '联合项目')}</p>
                  <ExploreProgrammeLink programme={programme} hasOpportunity={hasOpportunity} openOpportunity={openOpportunity}/>
                </article>))}
            </div> : <div className={styles.exploreAwards}>
              {scholarshipMatches.map(item => {
                const id = hasOpportunity(item.opportunity_id) ? item.opportunity_id! : `directory-award-${item.id}`
                return <ScholarshipCard key={item.id} item={item} opportunity={entries.find(entry => entry.opportunity_id === item.opportunity_id)}
                  open={event => openOpportunity(id, event.currentTarget)}/>
              })}
            </div>}
            {page.total > page.limit && <nav className={styles.cataloguePagination} aria-label={exploreText('Catalogue pages', '目录分页')}>
              <button type="button" className="outline-button" disabled={!view.offset}
                onClick={() => goToPage(Math.max(0, view.offset - page.limit))}>{exploreText('Previous', '上一页')}</button>
              <span>{view.offset + 1}–{Math.min(view.offset + page.limit, page.total)} {exploreText('of', '/')} {page.total}</span>
              <button type="button" className="outline-button" disabled={view.offset + page.limit >= page.total}
                onClick={() => goToPage(view.offset + page.limit)}>{exploreText('Next', '下一页')}</button>
            </nav>}
          </>}
        </div>
      </div>
      {currentUniversity && <div className={styles.campusPage} hidden={!campusPage}>
        <BackButton onClick={back}>{t("返回大学列表")}</BackButton>
        <UniversityDetail key={currentUniversity.university_id} university={currentUniversity} workspace={workspace} onPrepare={onPrepare} onOpenAssistant={onOpenAssistant} active={Boolean(campusPage)} model={model} matching={campusMatch?.programme_contributed_match ? {
          listing: view.programmeOffset ? matchingPage ?? null : campusMatch,
          count: campusMatch.matching_programme_count,
          pageSize: campusMatch.matching_programmes.length,
          offset: view.programmeOffset,
          error: Boolean(view.programmeOffset && matchingResource.error),
          paginate: programmeOffset => {
            update({programmeOffset})
            document.getElementById('explore-matching-programmes')?.focus()
          },
          retry: matchingResource.load,
        } : undefined}/>
      </div>}
      {selected ? <>
        <BackButton onClick={back}>{navigation.fromProgramme ? t("返回项目") : currentUniversity ? t("返回大学") : t("返回列表")}</BackButton>
        <ScholarshipSheet active={selected.kind==='scholarship'} onClose={back}><OpportunityView item={selected} model={model} workspace={workspace} onPrepare={onPrepare} onAsk={onAsk} renderDeadlineWatch={renderDeadlineWatch} applicantScope={matchedProgramme?.applicant_scope}/></ScholarshipSheet>
      </> : directoryAward ? <>
        <BackButton onClick={back}>{t("返回列表")}</BackButton>
        <ScholarshipSheet active onClose={back}><DirectoryAwardDetail item={directoryAward}/></ScholarshipSheet>
      </> : campusPage ? null : !listVisible && (context.loading || (!page && !results.error && view.selected?.startsWith('directory-award-')))
        ? <p role="status">{exploreText('Loading details…', '正在读取详情…')}</p>
        : !listVisible && <><UnavailableSelection model={model}/>
          {view.selected === cdeAwardId && <FundingPreparationPanel opportunityId={view.selected} workspace={workspace} openDetails/>}
        </>}
    </div>
  </div>
}

function ScholarshipSheet({active,onClose,children}:{active:boolean;onClose:()=>void;children:ReactNode}) {
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{if(active&&!dialog.current?.open)dialog.current?.showModal()},[active])
  if(!active)return <>{children}</>
  return <dialog ref={dialog} className={styles.scholarshipSheet} aria-label="Scholarship details" onCancel={event=>{event.preventDefault();onClose()}}><button className="outline-button" autoFocus onClick={onClose}>Close scholarship details</button>{children}</dialog>
}

function ScholarshipCard({item, opportunity, open}: {item: ExploreScholarship; opportunity?: Opportunity; open: (event: MouseEvent<HTMLButtonElement>) => void}) {
  const benefit = scholarshipBenefit(opportunity)
  const funding = opportunity?.catalogue.funding_state
  const level = opportunity?.target.qualification
  const restriction = programmeRestriction(item.applicant_scope)
  const deadline = item.closes_on || (opportunity && nextCatalogueDeadline(opportunity)?.date)
  return <article className={`${styles.exploreListing} ${styles.awardCard}`}>
    <div className={styles.awardEyebrow}><span>{exploreText('Scholarship', '奖学金')}</span><Award size={22} strokeWidth={1.25} aria-hidden/></div>
    <AwardDestination item={item}/>
    <h2><button type="button" id={`explore-award-${item.id}`} className={styles.titleButton} onClick={open}><PublicName record={item}/></button></h2>
    {benefit ? <p className={styles.awardBenefit}>{benefitTerms(benefit)}</p>
      : funding && funding !== 'unknown' && fundingLabels[funding] ? <p className={styles.awardBenefit}>{fundingLabels[funding]}</p> : null}
    <div className={styles.awardFooter}>
      <div className={styles.awardFacts}>
        {level && <span>{degreeLabels[level] || level}</span>}
        {restriction && <span>{restriction}</span>}
        {deadline && <span>{exploreText('Recorded deadline', '记录的截止日期')} · <time dateTime={deadline}>{deadline}</time></span>}
        {!level && !deadline && !restriction && <span>{exploreText('Details in official listing', '详情见官方目录')}</span>}
      </div>
      <ArrowUpRight size={18} aria-hidden/>
    </div>
  </article>
}

function AwardDestination({item}: {item: ExploreScholarship}) {
  if (!item.university_name && !item.country) return null
  return <p>{item.university_name && <AcademicName value={item.university_name}/>}
    {item.university_name && item.country && ' · '}{item.country && countryLabel(item.country)}</p>
}

function DirectoryAwardDetail({item}: {item: ExploreScholarship}) {
  const source = item.url || item.source_url
  return <article className="opportunity-detail">
    <h1 data-catalogue-title tabIndex={-1}><PublicName record={item}/></h1>
    <OriginalPublicName record={item}/>
    <AwardDestination item={item}/>
    {item.applicant_scope === 'domestic_only' && <p>{t('仅限本地申请者')}</p>}
    {item.applicant_scope === 'uk_home_fee_status' && <p>{t('仅限符合英国本地学费标准的申请者')}</p>}
    {item.closes_on && <p>{exploreText('Recorded closing date', '记录的截止日期')} · {item.closes_on}</p>}
    {item.not_expected_for_new_entrants_in && <p>{exploreText('Not expected for new entrants in', '预计不面向该批次新生')} {item.not_expected_for_new_entrants_in}</p>}
    {item.checked_on && <p>{t("核对日期")} {checkDate(item.checked_on)}</p>}
    <p>{exploreText('Check the official listing for eligibility and current availability.', '请查看官方目录，确认资格与当前开放情况。')}</p>
    {source && <a href={source} target="_blank" rel="noreferrer">{exploreText('Official scholarship source', '官方奖学金来源')} <ExternalLink aria-hidden size={15}/></a>}
  </article>
}

function ExploreProgrammeLink({programme, hasOpportunity, openOpportunity}: {
  programme: ExploreProgramme
  hasOpportunity: (id?: string | null) => boolean
  openOpportunity: (id: string, target: HTMLElement) => void
}) {
  const {opportunity_id: id} = programme
  const source = programme.url || programme.source_url
  const scope = programmeRestriction(programme.applicant_scope)
  const link = id && hasOpportunity(id) ? <button type="button" className={styles.titleButton} id={`explore-programme-${id}`}
    onClick={event => openOpportunity(id, event.currentTarget)}><PublicName record={programme}/></button>
    : source ? <a href={source} target="_blank" rel="noreferrer"><PublicName record={programme}/> <ExternalLink aria-hidden size={15}/></a>
      : <PublicName record={programme}/>
  return <>{link}<OriginalPublicName record={programme}/>{scope && <p><strong>{scope}</strong></p>}</>
}

function programmeRestriction(scope?: string | null) {
  if (scope === 'domestic_only') return t('仅限本地申请者')
  if (scope === 'not_listed_for_international') return t('官网未列为国际生可申请项目')
  return null
}

export function Saved({workspace, onPrepare, onAsk, onOpenAssistant, onExplore, onBookmarkChange, renderDeadlineWatch}: Props & BookmarkListener & {
  onExplore: () => void
}) {
  const model = useDiscovery('saved', workspace, onBookmarkChange)
  const label = useAcademicLabel()
  const en=currentLanguage()==='en'
  const {saved, schoolSaves, entries, universities, context, navigation} = model
  const {view, location, body, back, clearFilters, openUniversity} = navigation
  const savedKind=view.savedKind
  const savedEntries = saved.data?.map(savedOpportunity) ?? []
  const savedSchools = schoolSaves.resource.data ?? []
  const [deadlineSort, setDeadlineSort] = useState(false)
  const matching = filterOpportunities(savedEntries.filter(item=>savedKind==='all'||item.kind===savedKind), entries, universities, view, workspace.connection?.academic_names)
  const shown = deadlineSort ? sortByCatalogueDeadline(matching) : matching
  const selected = view.selected && (savedEntries.find(item => item.opportunity_id === view.selected) ?? entries.find(item => item.opportunity_id === view.selected))
  const currentUniversity = universities.find(item => item.university_id === view.selectedUniversityId)
  const campusPage = currentUniversity && location === 'university'
  const total = savedEntries.length + savedSchools.length

  return <div className={`page-content discovery-content ${styles.savedPage}`}>
    <nav className={styles.savedTabs} aria-label={en?'Saved sections':'收藏栏目'}>{([['all',en?'All saved':'全部收藏'],['programme',en?'Courses':'项目'],['scholarship',en?'Scholarships':'奖学金']] as const).map(([value,label])=><button key={value} aria-current={savedKind===value?'page':undefined} onClick={()=>navigation.update({savedKind:value,selected:null,selectedUniversityId:null,preparing:null,scrollY:0})}>{label}</button>)}</nav>
    {!selected && !campusPage && <Heading title={en?'Your plan':'收藏计划'} description={t("查看收藏的大学，为项目与资助添加备注并对比。")}/>}
    <ReadStatus resource={saved} label={t("收藏")}/>
    <ReadStatus resource={schoolSaves.resource} label={t("收藏的大学")}/>
    {context.error && (total > 0 || location !== 'list') && <ReadStatus resource={context} label={t("补充目录信息")}/>}
    <MutationStatus model={model}/>
    <RetainedResearch workspace={workspace} onPrepare={onPrepare}/>
    <div className="catalogue-results" ref={body} tabIndex={-1} aria-label={t("收藏内容")}>
      {currentUniversity && <div className={styles.campusPage} hidden={!campusPage}>
        <BackButton onClick={back}>{t("返回列表")}</BackButton>
        <UniversityDetail key={currentUniversity.university_id} university={currentUniversity} workspace={workspace} onPrepare={onPrepare} onOpenAssistant={onOpenAssistant} model={model} active={Boolean(campusPage)}/>
      </div>}
      {selected ? <>
        <BackButton onClick={back}>{navigation.fromProgramme ? t("返回项目") : view.selectedUniversityId ? t("返回大学") : t("返回列表")}</BackButton>
        <ScholarshipSheet active={selected.kind==='scholarship'} onClose={back}><OpportunityView item={selected} model={model} workspace={workspace} onPrepare={onPrepare} onAsk={onAsk}
          shortlisted={!view.selectedUniversityId} renderDeadlineWatch={renderDeadlineWatch}/></ScholarshipSheet>
      </> : campusPage ? null : location !== 'list' ? (context.data || context.error) && <UnavailableSelection model={model}/>
        : total === 0 && saved.data && schoolSaves.resource.data && !saved.loading && !schoolSaves.resource.loading && !saved.error && !schoolSaves.resource.error
          ? <Empty title={t("还没有收藏")} action={t("去探索大学")} onAction={onExplore}>{t("在探索中收藏感兴趣的大学、项目或资助。")}</Empty>
          : <>
            {total > 0 && <p className={styles.savedCount} aria-live="polite">{saved.error||schoolSaves.resource.error||saved.data===null||schoolSaves.resource.data===null?(en?'Known saved items':'已读取的收藏'):t("已收藏")} {total} {t("项")}</p>}
            {savedEntries.length > 0 && <>
              <CatalogueFiltersPanel model={model} entries={savedEntries} shortlist/>
              <Comparison model={model}/>
              <div className={styles.sortControl}><CatalogueSelect label={t("收藏排序")} value={deadlineSort ? 'deadline' : 'name'} onChange={value => setDeadlineSort(value === 'deadline')} options={[{value: 'name', label: t("项目名称")}, {value: 'deadline', label: t("记录的日期（最近在前）")}]}/></div>
              {shown.length !== savedEntries.length && <p className={styles.savedCount} aria-live="polite">{t("{0} 个匹配收藏", shown.length)}</p>}
            </>}
            <div className={styles.savedPiles}>
              {(['programme','scholarship'] as const).filter(kind=>savedKind==='all'||savedKind===kind).map(kind=><section key={kind} aria-label={kind==='programme'?(en?'Saved courses':'收藏的项目'):(en?'Saved funding':'收藏的资助')}>
                <h2>{kind==='programme'?(en?'Courses':'项目'):(en?'Funding':'资助')} {saved.data!==null&&!saved.error&&<span>{shown.filter(item=>item.kind===kind).length}</span>}</h2>
                {shown.some(item=>item.kind===kind)?<OpportunityList items={shown.filter(item=>item.kind===kind)} model={model} shortlist renderDeadlineWatch={renderDeadlineWatch}/>:saved.data!==null&&!saved.loading&&!saved.error?<p>{savedEntries.some(item=>item.kind===kind)?(en?'No saved items match these filters.':'没有符合当前筛选的收藏。'):(en?'Nothing in this pile yet.':'这里还没有收藏。')}</p>:null}
              </section>)}
            {savedKind==='all' && <section aria-label={t("收藏的大学")}>
              <h2>{t("收藏的大学")} {schoolSaves.resource.data!==null&&!schoolSaves.resource.error&&<span>{savedSchools.length}</span>}</h2>
              {!savedSchools.length&&schoolSaves.resource.data!==null&&!schoolSaves.resource.loading&&!schoolSaves.resource.error&&<p>{en?'Save a university from Explore to keep it here.':'在探索中收藏大学后会显示在这里。'}</p>}
              {context.loading && !context.data && <ReadStatus resource={context} label={t("大学目录")}/>}
              {(context.data || context.error) && <ul className={styles.itemList}>{savedSchools.map(({university_id: id}) => {
                const university = universities.find(item => item.university_id === id)
                const name = university && (currentLanguage() === 'en' ? university.name : university.name_zh || label(university.name))
                return <li key={id} className={`opportunity-row ${styles.row} ${styles.cardRow}`}>
                  <div>
                    {university && name ? <>
                      <h3><button id={`university-${id}`} className="text-action" onClick={event => openUniversity(id, event.currentTarget)}>{name}</button></h3>
                      <p>{universityLocation(university)}</p>
                    </> : <p>{t("目录中暂时找不到这所大学。")}</p>}
                  </div>
                  {(university || context.data) && <button className="outline-button" aria-label={name ? t("取消收藏大学：{0}", name) : undefined}
                    disabled={schoolSaves.busy(id)} onClick={() => void schoolSaves.toggle(id)}>{t("取消收藏")}</button>}
                </li>
              })}</ul>}
            </section>}
            </div>
            {savedEntries.length>0&&!shown.length&&<Empty title={t("没有符合筛选条件的收藏")} action={t("清除筛选")} onAction={clearFilters}/>}
          </>}
    </div>
  </div>
}

function ReadStatus({resource, label}: {resource: DiscoveryModel['context'] | DiscoveryModel['saved'] | DiscoveryModel['schoolSaves']['resource']; label: string}) {
  if (resource.error) return <div className={`connection-notice ${styles.readStatus}`} role="alert">
    <p>{t("暂时无法读取{0}。", label)}{resource.data && t("正在显示上次读取的内容。")}</p>
    <button className="outline-button" onClick={() => void resource.load()}>{t("重试")}</button>
  </div>
  const hasContent = resource.data !== null && (!Array.isArray(resource.data) || resource.data.length > 0)
  return resource.loading && !hasContent ? <p role="status" className={styles.readStatus}>{t("正在读取{0}…", label)}</p> : null
}

function MutationStatus({model}: {model: DiscoveryModel}) {
  return <>
    <p className="sr-only" role="status">{model.announcement}</p>
    {model.schoolSaves.resource.error && <ReadStatus resource={model.schoolSaves.resource} label={t("收藏的大学")}/>}
    {model.schoolSaves.error && <div className={`connection-notice ${styles.readStatus}`} role="alert">
      <p>{t("未能更新大学收藏，请重试。")}</p>
      <button className="outline-button" onClick={() => void model.schoolSaves.retry()}>{t("重试")}</button>
    </div>}
    {model.removal && <RemoveBookmarkDialog model={model}/>}
    {model.pendingUndos.map(removal => <div key={removal.undo_id} className={styles.undoNotice} role="status"><span>{t("已取消收藏")} <PublicName record={{name: removal.label, name_en: removal.name_en, name_zh: removal.name_zh}}/>{t("。备注和提醒设置可在 5 分钟内恢复。")}</span><button className="outline-button" disabled={model.blocked || Boolean(model.savedItem(removal.opportunity_id))} onClick={() => void model.undoBookmark(removal.opportunity_id)}>{t("撤销取消收藏")}</button>{model.savedItem(removal.opportunity_id) && <span>{t("此条目已重新收藏，保留最新记录。")}</span>}</div>)}
    {model.comparison.storageWarning && <p className="section-description" role="status">{t("对比选择将保留在当前页面。")}</p>}
  </>
}

function RemoveBookmarkDialog({model}: {model: DiscoveryModel}) {
  const removal = model.removal!
  const dialog = useRef<HTMLDialogElement>(null)
  const [failed, setFailed] = useState(false)
  const changed = model.savedItem(removal.item.opportunity_id)?.revision !== removal.saved.revision
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => {
      element?.close()
      if (removal.opener?.isConnected) removal.opener.focus({preventScroll: true})
    }
  }, [removal])
  return <dialog ref={dialog} className={styles.removalDialog} aria-labelledby="remove-bookmark-title" onCancel={model.cancelRemoval}>
    <h2 id="remove-bookmark-title">{t("取消收藏？")}</h2>
    <p><PublicName record={removal.item}/></p>
    <p>{t("取消收藏会移出这条收藏并关闭它的日期提醒。五分钟内可撤销，恢复备注和原提醒设置；未保存的文字会保留在本页。已保存的申请不受影响。")}</p>
    {removal.saved.note && <div><h3>{t("已保存备注（撤销后恢复）")}</h3><p className={styles.notePreview}>{removal.saved.note}</p></div>}
    {removal.draft && <div><h3>{t("本页保留的未保存文字")}</h3><p className={styles.notePreview}>{removal.draft.value || t("（空白修改）")}</p></div>}
    {changed && <p role="alert">{t("收藏已在其他页面更新。请保留收藏，核对最新备注后重新操作。")}</p>}
    {failed && !changed && <p role="alert">{t("未能确认取消收藏，请保留收藏并重新读取后重试。")}</p>}
    <div className="action-row"><button className="outline-button" autoFocus onClick={model.cancelRemoval}>{t("保留收藏")}</button><button className="primary-button" disabled={model.blocked || changed || failed} onClick={() => void model.confirmRemoval().then(ok => setFailed(!ok))}>{t("确认取消收藏")}</button></div>
  </dialog>
}

function RetainedResearch({workspace, onPrepare}: Pick<Props, 'workspace' | 'onPrepare'>) {
  const [expanded, setExpanded] = useState(false)
  const focus = workspace.researchFocus
  useEffect(() => {
    if (focus && focus.chatId === workspace.chatId) setExpanded(true)
  }, [focus, workspace.chatId])
  const jobs = workspace.research.jobs.filter(job => job.chat_id === workspace.chatId)
  if (!jobs.length && !workspace.researchSelection) return null
  const running = jobs.filter(job => ['queued', 'running'].includes(job.state)).length
  return <details className={styles.retainedResearch} open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>{t("保留的项目研究")}{running ? t(" · {0} 项进行中", running) : t(" · {0} 项记录", jobs.length)} · {expanded ? t("收起") : t("查看进度或继续")}</summary>
    <ResearchJobsPanel workspace={workspace} openApplication={onPrepare}/>
  </details>
}

function Empty({title, action, onAction, children}: {title: string; action: string; onAction: () => void; children?: ReactNode}) {
  return <div className={`empty-state ${styles.empty}`}><h2>{title}</h2>{children && <p>{children}</p>}<button className="primary-button" onClick={onAction}>{action}</button></div>
}

function BackButton({onClick, children}: {onClick: () => void; children: ReactNode}) {
  return <button className="outline-button back-to-results" onClick={onClick}><ArrowLeft aria-hidden size={16}/>{children}</button>
}

function UnavailableSelection({model}: {model: DiscoveryModel}) {
  return <>
    <BackButton onClick={model.navigation.back}>{model.navigation.fromProgramme ? t("返回项目") : model.navigation.location === 'opportunity' && model.navigation.view.selectedUniversityId ? t("返回大学") : t("返回列表")}</BackButton>
    <p role="status">{model.navigation.location === 'university' ? t("目录中暂时找不到这所大学。") : t("列表中暂时找不到这个条目。")}</p>
  </>
}

const narrowFilters = '(max-width: 640px)'
function subscribeFilterWidth(listener: () => void) {
  const media = window.matchMedia(narrowFilters)
  media.addEventListener('change', listener)
  return () => media.removeEventListener('change', listener)
}

function CatalogueFiltersPanel({model, entries, shortlist = false}: {model: DiscoveryModel; entries: Opportunity[]; shortlist?: boolean}) {
  const {view, update} = model.navigation
  const narrow = useSyncExternalStore(subscribeFilterWidth, () => window.matchMedia(narrowFilters).matches, () => false)
  const [showAdvanced, setShowAdvanced] = useState(Boolean(view.intake || view.funding || view.provider || view.benefit))
  const options = (key: 'country' | 'qualification' | 'intake') => entries.map(item => item.target[key])
  const select = (label: string, field: keyof CatalogueFilters, values: (string | null | undefined)[], display = (value: string) => value) => {
    const distinct = [...new Set([view[field], ...values].filter((value): value is string => Boolean(value)))]
    return <CatalogueSelect label={label} value={view[field]} onChange={value => update({[field]: value})}
      options={[{value: '', label: t("全部")}, ...distinct.map(value => ({value, label: display(value)}))]}/>
  }

  const search = <label className="search-box"><Search aria-hidden size={18}/><input aria-label={t(searchLabel)} value={view.query} onChange={event => update({query: event.target.value})} placeholder={shortlist ? t("搜索已收藏的项目或资助") : t(searchLabel)}/></label>
  const basicFilters = <>
    {select(t("国家或地区"), 'country', options('country'), countryLabel)}
    {select(t("学位"), 'degree', options('qualification'), value => degreeLabels[value] || value)}
    {select(t("学科"), 'subject', entries.map(item => item.catalogue.subject), subjectLabel)}
  </>
  const advancedFilters = <>
    {select(t("入学时间"), 'intake', options('intake'), intakeLabel)}
    {select(t("资助范围"), 'funding', Object.keys(fundingLabels), value => fundingLabels[value] || value)}
    {select(t("资助提供方"), 'provider', Object.keys(providerLabels), value => providerLabels[value] || value)}
    {select(t("资助类型"), 'benefit', Object.keys(benefitLabels), value => benefitLabels[value] || value)}
  </>
  const activeFilters = filterKeys.filter(key => view[key])
  const reset = activeFilters.length > 0 && <button className={styles.resetFilters} onClick={model.navigation.clearFilters}>{t("重置当前筛选")}</button>

  if (shortlist || narrow) {
    const activeCount = activeFilters.filter(key => key !== 'query').length
    return <div className={`discovery-filters ${styles.filters} ${styles.savedFilters}`}>
      {search}
      <details className={styles.savedFilterDetails}>
        <summary>{t("筛选")}{activeCount > 0 && `（${activeCount}）`}</summary>
        <div className="filter-grid">{basicFilters}{advancedFilters}</div>
      </details>
      {reset}
    </div>
  }

  return <div className={`discovery-filters ${styles.filters}`}>
    {search}
    <div className="filter-grid">{basicFilters}</div>
    <details className={styles.advanced} open={showAdvanced} onToggle={event => setShowAdvanced(event.currentTarget.open)}>
      <summary>{t("更多筛选")}</summary>
      <div className="filter-grid">{advancedFilters}</div>
    </details>
    {reset}
  </div>
}

function copy(en: string, zh: string) {
  return currentLanguage() === 'en' ? en : zh
}

function universityLocation(university: University) {
  const city = university.city && catalogueText(university.city)
  const country = countryLabel(university.country)
  return [city && city.trim().toLowerCase() !== country.trim().toLowerCase() ? city : '', country].filter(Boolean).join(' · ')
}

function UniversityBookmark({university, name, model}: {university: University; name: string; model: DiscoveryModel}) {
  const id = university.university_id
  const saved = model.schoolSaves.isSaved(id)
  return <button type="button" className={styles.schoolBookmark} aria-label={copy(`Save ${name}`, `收藏 ${name}`)}
    aria-pressed={saved} aria-disabled={model.schoolSaves.busy(id)}
    onClick={() => {if (!model.schoolSaves.busy(id)) void model.schoolSaves.toggle(id)}}>
    <Bookmark aria-hidden size={19} fill={saved ? 'currentColor' : 'none'}/>
  </button>
}

function UniversityCard({university, match, model}: {university: University; match?: ExploreProgramme; model: DiscoveryModel}) {
  const label = useAcademicLabel()
  const name = copy(university.name, university.name_zh || label(university.name))
  const media = universityMedia[university.university_id]
  const [failedImage, setFailedImage] = useState<string>()
  const photo = media?.image !== failedImage ? media?.image : undefined
  const restriction = programmeRestriction(match?.applicant_scope)
  const facts = universityCardFacts(university, model.entries)
  return <article className={`university-card ${styles.photoCard}`}>
    <img referrerPolicy="no-referrer" className={styles.cardPhoto} src={photo || '/illustrations/world-land.svg'} alt="" loading="lazy"
      onError={() => {if (photo) setFailedImage(photo)}}/>
    <div className={styles.cardIdentity}>
      <p className="university-location"><MapPin size={14} aria-hidden="true"/>{universityLocation(university)}</p>
      <h2 className={styles.schoolHeading}>
        <button type="button" id={`university-${university.university_id}`} className={`university-card-open ${styles.schoolCardOpen}`}
          onClick={event => model.navigation.openUniversity(university.university_id, event.currentTarget)}>{name}</button>
      </h2>
      <div className={styles.schoolTags}>
        {university.designations?.map(value => <span key={value} title={copy('Historical designation', '历史建设项目')}>Project {value}</span>)}
        {facts.levels.map(value => <span key={value}>{degreeLabels[value] || value}</span>)}
        {facts.subjects.slice(0, 1).map(value => <span key={value}>{subjectLabel(value)}</span>)}
        {facts.directoryOnly && <span>{copy('Official directory', '官方目录')}</span>}
      </div>
      <div className={styles.schoolFacts}>
        {facts.programmeCount && <span><strong>{facts.programmeCount}</strong> {copy('listed programmes', '个已收录项目')}</span>}
        {facts.awardCount && <span><strong>{facts.awardCount}</strong> {copy('listed scholarships', '项已收录奖学金')}</span>}
        {!facts.programmeCount && !facts.awardCount && <span>{copy('Explore the university’s official listings', '浏览大学官方目录')}</span>}
      </div>
      {match && <p className={styles.schoolMatch}><PublicName record={match}/>{restriction && <span>{restriction}</span>}</p>}
    </div>
    <UniversityBookmark university={university} name={name} model={model}/>
  </article>
}

type MatchingProgrammes = {
  listing: ExploreUniversity | null
  count: number
  pageSize: number
  offset: number
  error: boolean
  paginate: (offset: number) => void
  retry: () => Promise<void>
}

function UniversityDetail({university, model, matching, active = true, workspace, onPrepare, onOpenAssistant}: {university: UniversityResources; model: DiscoveryModel; matching?: MatchingProgrammes; active?: boolean} & Pick<Props,'workspace'|'onPrepare'|'onOpenAssistant'>) {
  const [section, setSection] = useState<'programmes' | 'scholarships'>('programmes')
  const [browseAll, setBrowseAll] = useState(false)
  const [preparing,setPreparing]=useState(false)
  const prepareButton=useRef<HTMLButtonElement>(null)
  const allProgrammes = browseAll || !matching?.count
  const focusProgrammeList = useRef(false)
  useEffect(() => {
    if (!focusProgrammeList.current) return
    focusProgrammeList.current = false
    document.getElementById(allProgrammes ? 'university-programme-directory' : 'explore-matching-programmes')?.focus()
  }, [allProgrammes])
  const items = model.entries.filter(item => item.university_id === university.university_id)
  const programmes = items.filter(item => item.kind === 'programme')
  const awards = items.filter(item => item.kind === 'scholarship')
  const facts = universityCardFacts(university, items)
  const label = useAcademicLabel()
  const links = universityResourceLinks(university)
  return <>
    <section className={`university-profile ${styles.universityProfile}`}>
      <div className={styles.campusHero}>
        <UniversityVisual key={university.university_id} university={university} eager/>
        <div className={styles.campusHeroBody}>
          <p className={styles.campusLocation}><MapPin aria-hidden size={16}/>{universityLocation(university)}</p>
          <h1 tabIndex={-1} data-catalogue-title>{(currentLanguage() === 'en' ? university.name : university.name_zh || label(university.name))}</h1>
          <UniversityBookmark university={university} name={copy(university.name, university.name_zh || label(university.name))} model={model}/>
          {((currentLanguage() === 'en' ? university.name : university.name_zh || label(university.name))) !== university.name && <details className="academic-originals"><summary>{t("查看外文名称")}</summary><p>{university.name}</p></details>}
        </div>
      </div>
      <div className={styles.campusSummary}>
        <section className={styles.campusContext} aria-labelledby="campus-overview">
          <h2 id="campus-overview">{copy('A closer look', '进一步了解')}</h2>
          <p>{catalogueText(university.coverage_note) || copy('Programme coverage has not yet been verified. Start with the official university sources.', '项目收录范围尚待核实，请先查看大学官方来源。')}</p>
          <dl className={styles.factStrip}>
            <div><dt>{university.programme_directory_count ? copy('Programme directory listings', '项目目录条目') : copy('Selected programme records', '已精选收录的项目记录')}</dt>
              <dd>{facts.programmeCount ?? t(unknown)}</dd></div>
            <div><dt>{university.scholarship_directory_count ? copy('Scholarship directory listings', '奖学金目录条目') : copy('Recorded scholarships', '已收录奖学金')}</dt>
              <dd>{facts.awardCount ?? t(unknown)}</dd></div>
          </dl>
          <p className={styles.coverageGuidance}>{copy('Counts describe this catalogue’s retained listings, not every programme or award offered by the university. Selected programme records have additional application detail; directory listings may only link to official sources.', '数量仅指本目录已收录的条目，并非大学开设的全部项目或奖项。精选项目记录提供更多申请详情；目录条目可能仅提供官方链接。')}</p>
          {university.funding_coverage && <p>{catalogueText(university.funding_coverage)}</p>}
          {!!university.gaps?.length && <ul>{university.gaps.map(gap => <li key={gap}>{catalogueText(gap)}</li>)}</ul>}
          {university.checked_at && <p className={styles.coverageGuidance}>{t("核对日期")} {checkDate(university.checked_at)}{staleDate(university.checked_at) ? t(" · 请重新核对") : ''}</p>}
          {university.official_url && <a href={university.official_url} target="_blank" rel="noreferrer">{copy('University website', '大学官网')} <ExternalLink aria-hidden size={14}/></a>}
        </section>
        <section className={styles.campusContext} aria-labelledby="campus-before-applying">
          <h2 id="campus-before-applying">{copy('Before you apply', '申请前')}</h2>
          <p>{copy('Choose a programme, then check its academic and language requirements, application documents, fees and dates. Requirements vary by programme and applicant route; one record does not establish university-wide entry requirements or eligibility.', '先选择项目，再核对其学术与语言要求、申请材料、费用和日期。要求因项目及申请路径而异，单个记录不能代表全校要求或确认申请资格。')}</p>
          {programmes.length > 0 ? <details>
            <summary>{copy('Requirements in selected programme records', '精选项目记录中的要求')}</summary>
            <ul className={styles.programmeRequirements}>{programmes.map(programme => <li key={programme.opportunity_id}>
              <h3><button type="button" className={styles.titleButton} onClick={event => model.navigation.openOpportunity(programme.opportunity_id, event.currentTarget)}><PublicName record={programme}/></button></h3>
              <p className={styles.coverageGuidance}>{intakeLabel(programme.target.intake, t(unknown))}{programme.catalogue.applicable_scope && ` · ${catalogueText(programme.catalogue.applicable_scope)}`}</p>
              {programme.catalogue.requirements?.length ? <RequirementList item={programme} requirements={programme.catalogue.requirements}/> : <p>{copy('Entry requirements and application documents are not yet verified. Check the official programme page.', '入学要求及申请材料尚待核实，请查看项目官方页面。')}</p>}
            </li>)}</ul>
          </details> : <p>{copy('No detailed programme requirements are recorded here yet. Use the official programme sources before checking eligibility.', '此处尚未收录详细项目要求。请先查看项目官方来源，再核对申请资格。')}</p>}
        </section>
        {university.coverage_status === 'institution_directory' && <div>
          <p>{university.designations?.map(value => `Project ${value}`).join(' · ')} · {copy('Historical designation', '历史建设项目')}</p>
          <details><summary>{copy('Institution sources', '院校来源')}</summary>
            {university.evidence?.map(source => <p key={source.evidence_id}><a href={source.url} target="_blank" rel="noreferrer">{source.excerpt}</a></p>)}
          </details>
          <button ref={prepareButton} type="button" className="outline-button" aria-expanded={preparing} onClick={()=>setPreparing(true)}>{copy('Prepare from an official programme link','从官方项目链接开始准备')}</button>
        </div>}
        <div className="action-row" aria-label={t("浏览本校目录")}>
          <button type="button" className="outline-button" aria-pressed={section === 'programmes'} aria-controls="campus-programmes"
            onClick={() => setSection('programmes')}>{copy('Programmes', '项目')}</button>
          <button type="button" className="outline-button" aria-pressed={section === 'scholarships'} aria-controls="campus-scholarships"
            onClick={() => setSection('scholarships')}>{copy('Scholarships', '奖学金')}</button>
        </div>
        {links.length > 0 && <div className={`action-row ${styles.campusLinks}`}>
          {links.map(({url, label}) => <div key={url}>
            <a href={url} target="_blank" rel="noreferrer">{label} <ExternalLink aria-hidden size={14}/></a>
          </div>)}
        </div>}
      </div>
    </section>
    {active&&preparing&&<div>
      <PreparationPanel key={university.university_id} workspace={workspace} openApplication={onPrepare} onOpenAssistant={onOpenAssistant} institutionContext={{id:university.university_id,name:copy(university.name,university.name_zh||label(university.name))}}/>
      <button type="button" className="outline-button" disabled={workspace.busy||workspace.uncertain} onClick={()=>{setPreparing(false);prepareButton.current?.focus()}}>{copy('Cancel programme-link entry','取消输入项目链接')}</button>
    </div>}
    <div id="campus-programmes" hidden={section !== 'programmes'}>
      {matching && !browseAll && matching.count > 0 && <section className={styles.exploreMatches} aria-labelledby="explore-matching-programmes">
        <h2 id="explore-matching-programmes" tabIndex={-1}>{exploreText('Matching programmes', '匹配项目')}</h2>
        {matching.error ? <div className="connection-notice" role="alert">
          <p>{exploreText('Could not load matching programmes.', '无法加载匹配项目。')}</p>
          <button type="button" className="outline-button" onClick={() => void matching.retry()}>{t("重试")}</button>
        </div> : matching.listing ? <ul>{matching.listing.matching_programmes.map(programme =>
          <li key={programme.opportunity_id ?? JSON.stringify([programme.source_key, programme.url, programme.name, programme.levels])}>
            <ExploreProgrammeLink programme={programme} hasOpportunity={id => model.entries.some(item => item.opportunity_id === id)}
              openOpportunity={model.navigation.openOpportunity}/>
          </li>)}</ul> : <p role="status">{exploreText('Loading matching programmes…', '正在读取匹配项目…')}</p>}
        {matching.pageSize < matching.count && <div className={styles.exploreToolbarRow}>
          <button type="button" className="outline-button" disabled={!matching.offset}
            onClick={() => matching.paginate(Math.max(0, matching.offset - matching.pageSize))}>{exploreText('Previous programmes', '上一页项目')}</button>
          <button type="button" className="outline-button" disabled={matching.offset + matching.pageSize >= matching.count}
            onClick={() => matching.paginate(matching.offset + matching.pageSize)}>{exploreText('Next programmes', '下一页项目')}</button>
        </div>}
        <button type="button" className="outline-button" onClick={() => {focusProgrammeList.current = true; setBrowseAll(true)}}>{copy('Browse all programmes', '浏览所有项目')}</button>
      </section>}
      <div className={styles.itemSection} hidden={!allProgrammes}>
        {allProgrammes && <UniversityProgrammeDirectory key={university.university_id} universityId={university.university_id} opportunities={programmes} onOpen={model.navigation.openOpportunity}/>}
      </div>
      {allProgrammes && Boolean(matching?.count) && <button type="button" className="outline-button" onClick={() => {focusProgrammeList.current = true; setBrowseAll(false)}}>{copy('Show matching programmes', '显示匹配项目')}</button>}
    </div>
    <div id="campus-scholarships" className={styles.itemSection} hidden={section !== 'scholarships'}>
      <UniversityScholarshipDirectory key={'awards-' + university.university_id} universityId={university.university_id} opportunities={awards} onOpen={model.navigation.openOpportunity}/>
      <OpportunityList items={awards} model={model} campus/>
    </div>
    {active && <Comparison model={model}/>}
  </>
}

function OpportunityList({items, model, shortlist = false, campus = false, renderDeadlineWatch}: {items: Opportunity[]; model: DiscoveryModel; shortlist?: boolean; campus?: boolean; renderDeadlineWatch?: Props['renderDeadlineWatch']}) {
  const label = useAcademicLabel()
  const HeadingTag = campus ? 'h3' : 'h2'
  const cardLayout = campus || shortlist
  return <div className={shortlist ? `${styles.itemList} ${styles.savedList}` : styles.itemList}>{items.map(item => {
    const saved = model.savedItem(item.opportunity_id)
    const capability = model.capability(item)
    const open = (event: MouseEvent<HTMLButtonElement>) => model.navigation.openOpportunity(item.opportunity_id, event.currentTarget)
    const actions = <div className="opportunity-actions">
      <BookmarkButton item={item} model={model}/>
      <CompareButton item={item} model={model}/>
      {shortlist && <button id={`details-${item.opportunity_id}`} className="outline-button" onClick={open}>{t("查看详情")}</button>}
      {item.kind === 'programme' && capability && <button id={`prepare-${item.opportunity_id}`} className="primary-button" disabled={model.actionsBlocked || !capability.available} aria-describedby={!capability.available ? `preparation-reason-${item.opportunity_id}` : undefined} onClick={event => model.navigation.openOpportunity(item.opportunity_id, event.currentTarget, true)}>{t("开始准备")}</button>}
    </div>
    const campusPhoto = shortlist && item.kind === 'programme' && item.university_id && universityMedia[item.university_id]?.image
      ? model.universities.find(university => university.university_id === item.university_id) : undefined
    return <article className={`opportunity-row ${styles.row}${cardLayout ? ` ${styles.cardRow}` : ''}${shortlist ? ` ${styles.savedCard}` : ''}`} key={item.opportunity_id}>
      <div className={shortlist ? styles.savedIdentity : undefined}>
        <div>
          <span className="opportunity-kind">{kindLabel(item)}{item.mode === 'fixture' && t(" · 离线样例")}</span>
          <HeadingTag><button className={styles.titleButton} id={`title-${item.opportunity_id}`} onClick={open}><PublicName record={item}/></button></HeadingTag>
          {!campus && <p>{label(item.target.institution || t(unknown))}</p>}
          <p className="section-description">{[item.target.country && countryLabel(item.target.country), degreeLabel(item), t("入学 {0}", intakeLabel(item.target.intake, t(unknown)))].filter(Boolean).join(' · ')}</p>
          {shortlist && <><OriginalPublicName record={item}/><OriginalAcademicNames values={[item.target.institution]}/></>}
        </div>
        {campusPhoto && <figure className={styles.savedPhoto}>
          <div><UniversityVisual university={campusPhoto}/></div>
        </figure>}
        {shortlist && actions}
        {campus && <p>{t("校区")} {catalogueText(item.target.campus) || t(unknown)}</p>}
        {campus && item.kind === 'scholarship' ? <AwardTerms item={item}/> : <p>{fundingLabels[item.catalogue.funding_state] || t(unknown)}</p>}
        {!campus && <p className={styles.sourceLine}><SourceLink item={item}/><small>{t("核对日期")} {checkDate(item.catalogue.checked_at)}{staleDate(item.catalogue.checked_at) ? t(" · 准备前需复核") : ''}</small></p>}
        {saved?.stale && <p className="connection-notice">{saved.status === 'unavailable' ? t("当前目录无此条目，已保留收藏时的记录。") : t("收藏来源有变动或已过核对期，请查看详情。")}</p>}
        {!campus && item.kind === 'programme' && capability?.available === false && <p id={`preparation-reason-${item.opportunity_id}`} className="section-description">{t(catalogueText(capability.reason)) || t("此项目暂不可自动准备。")}</p>}
      </div>
      {shortlist && <ShortlistSummary item={item} saved={saved} renderDeadlineWatch={renderDeadlineWatch}/>}
      {!cardLayout && !campus && actions}
      {shortlist && saved && <NoteEditor key={item.opportunity_id} item={saved} blocked={model.blocked} onSave={(value, revision) => model.note(saved, value, revision)}/>}
    </article>
  })}</div>
}

function ShortlistSummary({item, saved, renderDeadlineWatch}: {item: Opportunity; saved?: SavedItem; renderDeadlineWatch?: Props['renderDeadlineWatch']}) {
  const deadline = nextCatalogueDeadline(item)
  const tuition = (item.catalogue.costs ?? []).find((fee: CatalogueFee) => fee.fee_category === 'tuition' || /tuition|学费/i.test(fee.description))
  return <div className={styles.shortlistSummary}>
    <p><strong>{item.kind === 'scholarship' ? t("费用") : t("学费")}</strong> · {tuition ? feeTerms(tuition) : t(unknown)}</p>
    <p><strong>{deadline && deadline.date! < new Date().toISOString().slice(0, 10) ? t("上次记录的日期") : t("下一个记录日期")}</strong> · {deadline ? `${deadline.date} · ${catalogueText(deadline.label)}` : t("日期待核实")}</p>
    {deadline && <CollapsibleText text={catalogueText(deadline.applicable_scope)}/>}
    {saved && renderDeadlineWatch?.(item.opportunity_id)}
    {saved?.note && <p className={styles.shortNote}>{t("备注 ·")} {saved.note}</p>}
  </div>
}

function CollapsibleText({text}: {text: string}) {
  return text.length > 160 ? <details className={styles.conditions}><summary>{text.slice(0, 130)}{t("… · 展开全文")}</summary><p>{text}</p></details> : <p>{text}</p>
}

function BookmarkButton({item, model, detailed = false}: {item: Opportunity; model: DiscoveryModel; detailed?: boolean}) {
  const saved = Boolean(model.savedItem(item.opportunity_id))
  return <button className="outline-button" aria-pressed={saved} disabled={model.blocked} onClick={() => void model.bookmark(item)}>
    <Bookmark aria-hidden size={16} fill={saved ? 'currentColor' : 'none'}/>{saved ? t("取消收藏") : detailed ? t("收藏这个条目") : currentLanguage() === 'en' ? 'Save' : '收藏'}
  </button>
}

function CompareButton({item, model}: {item: Opportunity; model: DiscoveryModel}) {
  const selected = model.comparison.selected.includes(item.opportunity_id)
  return <button className={`outline-button ${styles.compareButton}`} aria-pressed={selected} disabled={!selected && model.comparison.full} title={!selected && model.comparison.full ? t("最多对比四项") : undefined} onClick={() => model.comparison.toggle(item.opportunity_id)}>
    {selected ? t("移出对比") : t("加入对比")}
  </button>
}

function kindLabel(item: Opportunity) {
  return item.kind === 'programme' ? t("学位项目") : t("资助")
}

function degreeLabel(item: Opportunity) {
  const value = item.target.qualification
  return value ? degreeLabels[value] || value : t(unknown)
}

function SourceLink({item}: {item: Opportunity}) {
  return <a href={item.target.candidate_url} target="_blank" rel="noreferrer">{item.mode === 'fixture' ? t("查看样例项目链接") : t("查看官方页面")} <ExternalLink aria-hidden size={14}/></a>
}

function AwardTerms({item, compact = false}: {item: Opportunity; compact?: boolean}) {
  const award = item.scholarship
  if (!award) return <p>{fundingLabels[item.catalogue.funding_state] || t(unknown)}</p>
  return <>
    {!!award.benefits?.length && <ul className={styles.awardList}>{award.benefits.map((benefit, index) => <li key={index}>{catalogueText(benefit.description)} · {benefitTerms(benefit)}</li>)}</ul>}
    {!!award.conditions?.length && <ul className={styles.awardList}>{award.conditions.map((condition, index) => <li key={index}>{compact ? <CollapsibleText text={catalogueText(condition)}/> : catalogueText(condition)}</li>)}</ul>}
  </>
}

function linkedAwards(item: Opportunity, entries: Opportunity[]) {
  return (item.catalogue.funding_ids ?? []).flatMap(id => entries.find(candidate => candidate.opportunity_id === id) ?? [])
}

function selectedEvidence(item: Opportunity, ids?: string[]) {
  return (item.evidence ?? []).filter(source => ids?.includes(source.evidence_id))
}

function evidenceTopic(source: Evidence) {
  try {
    const url = new URL(source.url)
    const page = url.pathname.split('/').filter(Boolean).pop()
    return page && /\p{L}/u.test(page) ? page.replaceAll('-', ' ') : url.hostname
  } catch {
    return source.applicable_scope || t("核对记录")
  }
}

function EvidenceDisclosure({source, label, prominent = false}: {source: Evidence; label?: string; prominent?: boolean}) {
  const origin = source.mode === 'fixture' ? t("样例来源") : t("官方来源")
  const topic = evidenceTopic(source)
  const title = label ? `${label} · ${topic}` : `${origin} · ${topic}`
  return <div className={styles.evidence}>
    {prominent && <a href={source.url} target="_blank" rel="noreferrer">{title} <ExternalLink aria-hidden size={14}/></a>}
    <details className="source-evidence">
      <summary>{prominent ? t("查看核对依据 · {0}", topic) : title} {t("· 核对日期")} {checkDate(source.checked_at)}</summary>
      {source.applicable_scope && <p>{catalogueText(source.applicable_scope)}</p>}
      <p>{source.excerpt}</p>
      {!prominent && <a href={source.url} target="_blank" rel="noreferrer">{t("打开")}{origin} · {topic}</a>}
    </details>
  </div>
}

function RequirementList({item, requirements}: {item: Opportunity; requirements: SourcedRequirement[]}) {
  return <ul className={styles.requirementList}>{requirements.map(requirement => {
    const sources = selectedEvidence(item, requirement.evidence_ids)
    const unverified = requirement.evidence_state ? requirement.evidence_state !== 'supported' : !sources.length
    return <li key={requirement.requirement_id}>
      <p>{catalogueText(requirement.text)}</p>
      {requirement.applicable_scope && <p className={styles.coverageGuidance}>{catalogueText(requirement.applicable_scope)}</p>}
      {unverified && <p className={styles.coverageGuidance}>{copy('Not yet verified · confirm with the official source.', '尚待核实 · 请与官方来源确认。')}</p>}
      {sources.map(source => <EvidenceDisclosure key={source.evidence_id} source={source}/>)}
    </li>
  })}</ul>
}

function ProgrammeRequirements({item}: {item: Opportunity}) {
  const requirements = item.catalogue.requirements ?? []
  const entry = requirements.filter(requirement => !requirement.document_kind)
  const documents = requirements.filter(requirement => requirement.document_kind)
  return <>
    <section>
      <h2>{copy('Entry requirements', '入学要求')}</h2>
      {entry.length ? <RequirementList item={item} requirements={entry}/> : <p>{copy('Entry requirements are not yet recorded here. Verify them on the official programme page; this does not mean there are no requirements.', '此处尚未收录入学要求，请查看项目官方页面核实；这不代表没有要求。')}</p>}
    </section>
    <section>
      <h2>{copy('Application documents', '申请材料')}</h2>
      {documents.length ? <RequirementList item={item} requirements={documents}/> : <p>{copy('Application documents are not yet verified. Check the official application instructions before preparing your files.', '申请材料尚待核实，请先核对官方申请说明，再准备文件。')}</p>}
    </section>
  </>
}

function ProgrammeFacts({item}: {item: Opportunity}) {
  const tuition = (item.catalogue.costs ?? []).filter((fee: CatalogueFee) => fee.fee_category === 'tuition' && fee.evidence_state === 'supported')
  return <dl className={styles.factStrip}>
    <div><dt>{copy('Tuition · this programme', '学费 · 仅限本项目')}</dt>
      <dd>{tuition.length ? tuition.map((fee: CatalogueFee, index) => <div key={index}>
        <strong>{feeTerms(fee)}</strong>
        <small>{catalogueText(fee.description)}{fee.student_category && ` · ${catalogueText(fee.student_category)}`}</small>
      </div>) : t(unknown)}</dd></div>
    <div><dt>{copy('Intake', '入学时间')}</dt><dd>{intakeLabel(item.target.intake, t(unknown))}</dd></div>
    <div><dt>{copy('Study mode', '学习方式')}</dt><dd>{catalogueText(item.target.study_mode) || t(unknown)}</dd></div>
  </dl>
}

function BudgetComparison({item, resource}: {item: Opportunity; resource: DiscoveryModel['budget']}) {
  if (item.kind !== 'programme') return '—'
  if (resource.error) return <p>{t("暂时无法读取已确认预算。")}</p>
  if (resource.loading && !resource.data) return <p>{t("正在读取已确认预算…")}</p>
  const budget: Budget | null = resource.data
  if (!budget) return <p>{t("资料中尚未填写预算。")}</p>
  const tuition = (item.catalogue.costs ?? []).filter((fee: CatalogueFee) =>
    fee.fee_category === 'tuition' && fee.evidence_state === 'supported' && fee.money?.amount != null)
  return <>
    <p>{t("已确认预算")} {budget.currency} {amountFormat.format(Number(budget.amount))} · {budgetPeriods[budget.period] || budget.period}</p>
    {tuition.length ? tuition.map((fee: CatalogueFee, index) => <div key={index} className={styles.budgetLine}>
      <p>{catalogueText(fee.description)} · {feeTerms(fee)}{tuition.length > 1 && fee.student_category && ` · ${catalogueText(fee.student_category)}`}</p>
      <p>{tuitionGap(fee, budget)}</p>
    </div>) : <p>{t("学费金额待核实，暂无法计算差额。")}</p>}
  </>
}

function tuitionGap(fee: CatalogueFee, budget: Budget) {
  if (fee.money.currency !== budget.currency) return t("学费与预算币种不同，无法直接比较。")
  if (fee.period !== 'academic_year' || budget.period !== 'year') return t("学费与预算周期无法直接比较。")
  const difference = (Math.round(Number(fee.money.amount) * 100) - Math.round(Number(budget.amount) * 100)) / 100
  if (!Number.isFinite(difference)) return t("金额待核实，暂无法计算差额。")
  if (difference === 0) return t("学费等于预算（资助前，未计其他费用）。")
  const amount = `${budget.currency} ${amountFormat.format(Math.abs(difference))}`
  return difference > 0
    ? t("超出预算 {0}（资助前，未计其他费用）。", amount)
    : t("预算高于学费 {0}（资助前，未计其他费用）。", amount)
}

function OpportunityView({item, model, workspace, onPrepare, onAsk, shortlisted, renderDeadlineWatch, applicantScope}: Props & {item: Opportunity; model: DiscoveryModel; shortlisted?: boolean; applicantScope?: string | null}) {
  const saved = model.savedItem(item.opportunity_id)
  const capability = model.capability(item)
  const preparing = model.navigation.view.preparing === item.opportunity_id
  const awards = linkedAwards(item, model.entries)
  const catalogue: SourcedCatalogue = item.catalogue
  const fundingSources = selectedEvidence(item, catalogue.funding_evidence_ids)
  const applicationSources = selectedEvidence(item, catalogue.application_evidence_ids)
  const otherSources = (item.evidence ?? []).filter(source =>
    !catalogue.funding_evidence_ids?.includes(source.evidence_id) && !catalogue.application_evidence_ids?.includes(source.evidence_id))
  const preparation = useRef<HTMLDivElement>(null)
  const isCdeFunding = item.opportunity_id === cdeAwardId
  const programmePreparation = item.kind === 'programme' && !isCdeFunding
  const canPrepare = programmePreparation && Boolean(capability?.available)
  const focusPreparation = preparing && canPrepare && !model.navigation.restoredProgramme
  useEffect(() => {
    if (focusPreparation) {
      preparation.current?.focus({preventScroll: true})
      preparation.current?.scrollIntoView({block: 'start'})
    }
  }, [focusPreparation])

  const prepare = () => {
    if (preparing) {
      preparation.current?.focus()
      return
    }
    model.navigation.update({preparing: item.opportunity_id})
  }

  function askAboutProgramme(event: MouseEvent<HTMLButtonElement>) {
    const view = model.navigation.view
    const relevant = filterKeys.filter(key => view[key].trim() &&
      filterOpportunities([item], model.entries, model.universities, {...filters, [key]: view[key]}, workspace.connection?.academic_names).length)
    const relevantFilters = Object.fromEntries(relevant.map(key =>
      [key, Array.from(view[key].trim()).slice(0, key === 'query' ? 200 : 100).join('')]))
    onAsk?.({opportunity_id: item.opportunity_id, label: item.name, filters: relevantFilters}, event.currentTarget)
  }

  const university = model.universities.find(entry => entry.university_id === item.university_id)
  const showCampus = item.kind === 'programme' && university && universityMedia[university.university_id]?.image

  return <>
    <article className={`opportunity-detail ${styles.courseDetail}`}>
      <header className={styles.recordHeader}>
        <div className={styles.recordIntro}>
          <p className="opportunity-kind">{kindLabel(item)}{item.mode === 'fixture' && t(" · 离线样例")}</p>
          <h1 tabIndex={-1} data-catalogue-title><PublicName record={item}/></h1>
          {applicantScope && <p><strong>{programmeRestriction(applicantScope)}</strong></p>}
          {shortlisted && !saved && <p className="section-description">{t("尚未收藏")}</p>}
          <p><AcademicName value={item.target.institution || item.catalogue.provider_name || t(unknown)}/></p>
          <OriginalPublicName record={item}/>
          <OriginalAcademicNames values={[item.target.institution]}/>
          <p className={styles.recordMeta}>{degreeLabel(item)} {t("· 入学")} {intakeLabel(item.target.intake, t(unknown))} {t("· 校区")} {catalogueText(item.target.campus) || t(unknown)}</p>
        </div>
        {showCampus && <figure className={styles.recordPhoto}>
          <div className={styles.recordPhotoFrame}><UniversityVisual university={university} eager/></div>
        </figure>}
        {item.kind === 'programme' && <ProgrammeFacts item={item}/>}
      </header>
      <div className={`action-row ${styles.detailActions}`}>
        <BookmarkButton item={item} model={model} detailed/>
        <CompareButton item={item} model={model}/>
        {programmePreparation && onAsk && <button type="button" className="outline-button" onClick={askAboutProgramme}>{t("打开助手")}</button>}
        {canPrepare && <button className="primary-button" disabled={model.actionsBlocked} onClick={prepare}>{t("开始准备这个项目")}</button>}
      </div>
      <p className={styles.sourceLine}><SourceLink item={item}/><span>{t("核对日期")} {checkDate(item.catalogue.checked_at)}{staleDate(item.catalogue.checked_at) ? t(" · 请重新核对") : ''}</span></p>
      <section>
        <h2>{copy('Catalogue coverage', '目录收录范围')}</h2>
        <p>{catalogueText(item.catalogue.coverage_note) || copy('Coverage has not yet been verified.', '收录范围尚待核实。')}</p>
        {catalogue.applicable_scope && <p>{catalogueText(catalogue.applicable_scope)}</p>}
      </section>
      {saved?.stale && <div className="connection-notice">
        <p>{saved.status === 'unavailable' ? t("当前目录无此条目，已保留收藏时的记录。") : t("请复核当前来源与收藏时的记录。")}</p>
        <details><summary>{t("查看收藏时的项目摘要")}</summary><p><PublicName record={saved.snapshot}/> · {intakeLabel(saved.snapshot.target.intake, t(unknown))}</p><p>{catalogueText(saved.snapshot.catalogue.coverage_note)}</p></details>
      </div>}
      {(item.kind === 'programme' || !!catalogue.costs?.length) && <section>
        <h2>{t("费用与预算边界")}</h2>
        {!!catalogue.costs?.length && <dl className={`cost-list ${styles.feeList}`}>{catalogue.costs.map((fee, index) => <div key={index}><dt>{catalogueText(fee.description)}</dt><dd>{feeTerms(fee)}</dd><dd>{catalogueText(fee.note)}</dd></div>)}</dl>}
        {item.kind === 'programme' && <BudgetComparison item={item} resource={model.budget}/>}
        <p>{t("生活、住宿、保险和旅行费用请另行核对。")}</p>
      </section>}
      {item.kind === 'programme' ? <ProgrammeRequirements item={item}/> : !!catalogue.requirements?.length && <section>
        <h2>{t("初步要求")}</h2>
        <RequirementList item={item} requirements={catalogue.requirements}/>
      </section>}
      <section>
        <h2>{item.kind === 'scholarship' ? t("资助金额与资格条件") : t("资助与申请")}</h2>
        <p>{fundingLabels[item.catalogue.funding_state] || t(unknown)}</p>
        {item.kind === 'scholarship' && <><AwardTerms item={item}/>{item.scholarship?.note && <p>{catalogueText(item.scholarship.note)}</p>}</>}
        {awards.map(award => <button className="funding-link" key={award.opportunity_id} id={`funding-${item.opportunity_id}-${award.opportunity_id}`} onClick={event => model.navigation.openLinkedAward(award.opportunity_id, event.currentTarget)}><PublicName record={award}/> · {fundingLabels[award.catalogue.funding_state] || t(unknown)}</button>)}
        {catalogue.funding_note && <p>{catalogueText(catalogue.funding_note)}</p>}
        {fundingSources.map(source => <EvidenceDisclosure key={source.evidence_id} source={source} label={source.mode === 'fixture' ? t("资助样例来源") : t("官方资助参考")} prominent/>)}
        {catalogue.application_method && <>
          <h3>{t("申请方式")}</h3>
          <p>{catalogueText(catalogue.application_method)}</p>
          {applicationSources.map(source => <EvidenceDisclosure key={source.evidence_id} source={source} label={source.mode === 'fixture' ? t("申请样例来源") : t("官方申请参考")} prominent/>)}
        </>}
        <Deadlines item={item}/>
        {saved && renderDeadlineWatch?.(item.opportunity_id)}
      </section>
      {isCdeFunding &&
        <FundingPreparationPanel key={`funding-${item.opportunity_id}`} opportunityId={item.opportunity_id} workspace={workspace} openDetails={preparing}/>}
      {(!!item.unknowns?.length || otherSources.length > 0) && <section>
        <h2>{t("来源与待核实信息")}</h2>
        {!!item.unknowns?.length && <ul>{item.unknowns.map((value, index) => <li key={index}>{catalogueText(value)}</li>)}</ul>}
        {otherSources.map(source => <EvidenceDisclosure key={source.evidence_id} source={source}/>)}
      </section>}
      {saved && <NoteEditor key={`note-${saved.opportunity_id}`} item={saved} blocked={model.blocked} onSave={(value, revision) => model.note(saved, value, revision)}/>}
    </article>
    <Comparison model={model}/>
    {programmePreparation && <>
      {!capability?.available && (model.context.error ? <ReadStatus resource={model.context} label={t("准备选项")}/> : <p className="connection-notice">{model.context.loading ? t("正在读取准备选项…") : t(catalogueText(capability?.reason)) || t("此项目暂不可自动准备。")}</p>)}
      {preparing && capability?.available && <div ref={preparation} tabIndex={-1}>
        <PreparationPanel key={item.opportunity_id} workspace={workspace} openApplication={onPrepare} preset={{source_url: item.target.candidate_url, intake: capability.intake || '', intake_note: capability.intake_note, opportunity_id: item.opportunity_id}}/>
      </div>}
    </>}
  </>
}

function Deadlines({item}: {item: Opportunity}) {
  const next = nextCatalogueDeadline(item)
  if (!item.catalogue.deadlines?.length) return <p>{t("截止日期")} {catalogueText(item.catalogue.deadline) || t(unknown)}</p>
  return <div className="sourced-deadlines">
    <h3>{t("日期与适用范围")}</h3>
    {next && <p className={styles.nextDate}>{t("下一记录日期 ·")} {next.date} · {catalogueText(next.label)}{next.date! < new Date().toISOString().slice(0, 10) && t(" · 已过记录日期，需复核")}</p>}
    {item.catalogue.deadlines.map((deadline, index) => <article key={index}>
      <h4>{catalogueText(deadline.label)}</h4>
      <p><strong>{deadline.date || t("完整日期待核实")}</strong>{deadline.time ? ` · ${deadline.time}` : t(" · 具体时间未提供")}{deadline.timezone ? ` · ${deadline.timezone}` : t(" · 时区未提供")}</p>
      <p>{catalogueText(deadline.applicable_scope)}</p>
      <details><summary>{t("查看日期原文与来源")}</summary><p>{deadline.source_text}</p>
        {selectedEvidence(item, deadline.evidence_ids).map(evidence => <a key={evidence.evidence_id} href={evidence.url} target="_blank" rel="noreferrer">{evidence.mode === 'fixture' ? t("样例日期来源") : t("官方日期来源")}</a>)}
      </details>
    </article>)}
  </div>
}

function LanguageComparison({item}: {item: Opportunity}) {
  const language = (item.catalogue.requirements ?? []).flatMap((requirement: SourcedRequirement) => {
    if (requirement.document_kind !== 'language_test' || (requirement.evidence_state && requirement.evidence_state !== 'supported')) return []
    const evidence = selectedEvidence(item, requirement.evidence_ids)
    return evidence.length ? [{requirement, evidence}] : []
  })
  return language.length ? language.map(({requirement, evidence}) => <div key={requirement.requirement_id}>
    <CollapsibleText text={catalogueText(requirement.text)}/>
    {evidence.map(source => <EvidenceDisclosure key={source.evidence_id} source={source} label={t("语言要求依据")}/>)}
  </div>) : t(unknown)
}

function AwardComparison({item, model}: {item: Opportunity; model: DiscoveryModel}) {
  const awards = item.kind === 'scholarship' ? [item] : linkedAwards(item, model.entries)
  return <>
    <p>{fundingLabels[item.catalogue.funding_state] || t(unknown)}</p>
    {awards.map(award => <div key={award.opportunity_id}>
      {award !== item && <p><PublicName record={award}/></p>}
      {award.scholarship && <AwardTerms item={award} compact/>}
      <SourceLink item={award}/>
    </div>)}
  </>
}

const comparisonRows: {label: string; value: (item: Opportunity, model: DiscoveryModel) => ReactNode}[] = [
  {label: '条目类型', value: kindLabel},
  {label: '大学 / 机构', value: item => <AcademicName value={item.target.institution || t(unknown)}/>},
  {label: '学位 / 入学', value: item => `${degreeLabel(item)} · ${intakeLabel(item.target.intake, t(unknown))}`},
  {label: '校区', value: item => catalogueText(item.target.campus) || t(unknown)},
  {label: '语言要求', value: item => <LanguageComparison item={item}/>},
  {label: '费用', value: item => item.catalogue.costs?.length ? item.catalogue.costs.map((fee, index) => <p key={index}>{catalogueText(fee.description)} · {feeTerms(fee)}</p>) : t(unknown)},
  {label: '学费与预算', value: (item, model) => <BudgetComparison item={item} resource={model.budget}/>},
  {label: '资助', value: (item, model) => <AwardComparison item={item} model={model}/>},
  {label: '截止日期', value: item => item.catalogue.deadlines?.length ? item.catalogue.deadlines.map((deadline, index) => <div key={index} className={styles.comparedDeadline}>
    <p>{catalogueText(deadline.label)} · {deadline.date || t(unknown)}{deadline.time && ` · ${deadline.time}`}{deadline.timezone && ` · ${deadline.timezone}`}</p>
    <CollapsibleText text={catalogueText(deadline.applicable_scope)}/>
  </div>) : catalogueText(item.catalogue.deadline) || t(unknown)},
  {label: '来源核对', value: item => <>{checkDate(item.catalogue.checked_at)} <SourceLink item={item}/></>},
]

function Comparison({model}: {model: DiscoveryModel}) {
  const {entries, clear, full, toggle, unavailable} = model.comparison
  if (!entries.length && !unavailable) return null
  return <section className="catalogue-comparison" aria-label={t("项目对比")}>
    <div className={`action-row ${styles.comparisonHeading}`}><h2>{t("对比（")}{entries.length}/4）</h2><button className="outline-button" onClick={clear}>{t("清空对比")}</button></div>
    {unavailable > 0 && <p className="section-description">{unavailable} {t("个选择暂时无法读取。")}</p>}
    <ul className={styles.comparisonSelections}>{entries.map(item => <li key={item.opportunity_id}><span><PublicName record={item}/></span><button className={styles.removeComparison} aria-label={t("移出对比 {0}", publicName(item))} onClick={() => toggle(item.opportunity_id)}>{t("移出")}</button></li>)}</ul>
    {entries.length === 1 && <p>{t("再选择一个条目开始对比。")}</p>}
    {entries.length >= 2 && <details className={styles.comparisonDetails}><summary>{t("展开详细对比（")}{entries.length} {t("项）")}</summary>
      <p className="section-description">{full && t("已选满四项。")}{t("费用按来源中的币种及计费周期显示。")}</p>
      <div className={styles.tableScroll} tabIndex={0} role="region" aria-label={t("收藏对比表")}>
        <table><thead><tr><th scope="col">{t("对比项")}</th>{entries.map(item => <th scope="col" key={item.opportunity_id}>
          <button id={`compared-${item.opportunity_id}`} className={styles.titleButton} onClick={event => model.navigation.openOpportunity(item.opportunity_id, event.currentTarget)}><PublicName record={item}/></button>
          {model.savedItem(item.opportunity_id)?.stale && <small> {t("· 来源需复核")}</small>}
          <button className={styles.removeComparison} aria-label={t("移出对比 {0}", publicName(item))} onClick={() => toggle(item.opportunity_id)}>{t("移出")}</button>
        </th>)}</tr></thead>
        <tbody>{comparisonRows.map(row => <tr key={t(row.label)}><th scope="row">{t(row.label)}</th>{entries.map(item => <td key={item.opportunity_id}>{row.value(item, model)}</td>)}</tr>)}</tbody></table>
      </div>
    </details>}
  </section>
}

// Notes survive page and record navigation for this tab, including when browser storage is disabled.
type NoteDraft = {value: string; baseline: string; revision: number}
const noteDrafts = new Map<string, NoteDraft>()
const noteListeners = new Set<() => void>()

function subscribeNoteDrafts(listener: () => void) {
  noteListeners.add(listener)
  return () => {noteListeners.delete(listener)}
}

function updateNoteDraft(id: string, draft?: NoteDraft) {
  if (draft) noteDrafts.set(id, draft)
  else noteDrafts.delete(id)
  noteListeners.forEach(listener => listener())
}

function NoteEditor({item, blocked, onSave}: {item: SavedItem; blocked: boolean; onSave: (value: string, revision: number) => Promise<boolean>}) {
  const id = item.opportunity_id
  const draft = useSyncExternalStore(subscribeNoteDrafts, () => noteDrafts.get(id), () => undefined)
  const [open, setOpen] = useState(Boolean(draft))
  const [didSave, setDidSave] = useState(false)
  const saving = useRef(false)
  const savedNote = item.note ?? ''
  const value = draft?.value ?? savedNote
  const conflict = draft && (draft.revision !== item.revision || draft.baseline !== savedNote) && draft.value !== savedNote

  useEffect(() => {
    if (draft?.value === savedNote && noteDrafts.get(id) === draft) updateNoteDraft(id)
  }, [draft, id, savedNote])

  function edit(next: string) {
    setDidSave(false)
    updateNoteDraft(id, next === savedNote ? undefined : {
      value: next,
      baseline: draft?.baseline ?? savedNote,
      revision: draft?.revision ?? item.revision,
    })
  }

  return <details className={styles.noteDisclosure} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t("个人备注")}{savedNote && <small> {t("· 已有备注")}</small>}{draft && value !== savedNote && <small> {t("· 有未保存的修改")}</small>}</summary>
    <form className="saved-note" onSubmit={event => {
      event.preventDefault()
      if (blocked || conflict || !draft || value === savedNote || saving.current) return
      saving.current = true
      void onSave(value, draft.revision).then(ok => {
        saving.current = false
        setDidSave(ok)
        if (ok && noteDrafts.get(id) === draft) updateNoteDraft(id)
      })
    }}>
      <label>{t("个人备注")}<textarea maxLength={5000} rows={3} value={value} disabled={blocked} onChange={event => edit(event.target.value)}/></label>
      {conflict && <div className="connection-notice" role="status">
        <p>{t("备注已在其他页面更新。你的未保存文字仍保留在上方。")}</p>
        <p>{t("最新已保存备注 ·")} {savedNote || t("空白")}</p>
        <button type="button" className="outline-button" onClick={() => updateNoteDraft(id)}>{t("采用最新备注")}</button>
        <button type="button" className="outline-button" onClick={() => updateNoteDraft(id, {value, baseline: savedNote, revision: item.revision})}>{t("保留我的文字，确认覆盖")}</button>
      </div>}
      <button className="outline-button" disabled={blocked || Boolean(conflict) || !draft || value === savedNote}>{t("保存备注")}</button>
      {didSave && <span role="status">{t("备注已保存")}</span>}
    </form>
  </details>
}

function UniversityVisual({university, eager = false}: {university: University; eager?: boolean}) {
  const [failed, setFailed] = useState<string | null>(null)
  const media = universityMedia[university.university_id]
  const photograph = media?.image && failed !== media.image ? media.image : undefined
  const initials = university.name.split(/\s+/).filter(word => !['of', 'the', 'and'].includes(word.toLowerCase())).slice(0, 3).map(word => word[0]).join('')
  return <div className={`university-visual ${styles.campusVisual} ${photograph ? 'has-photo' : 'university-visual-fallback'}`}>
    <img referrerPolicy="no-referrer" src={photograph || '/illustrations/world-land.svg'} alt={photograph ? media?.imageAlt || university.name : ''} onError={() => {if (photograph) setFailed(photograph)}} loading={eager ? 'eager' : 'lazy'}/>
    {!photograph && <><span className="university-cover-country">{countryLabel(university.country)}</span><span className="university-initials" aria-hidden>{initials}</span><small>{t("暂无校园照片")}</small></>}
  </div>
}
