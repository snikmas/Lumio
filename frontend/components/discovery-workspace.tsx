'use client'

import {useNotice} from "../lib/use-notice"
import {localizedLabels, t, currentLanguage} from '../lib/language'
import {catalogueText, intakeLabel} from '../lib/catalogue-display'
import {AcademicName, OriginalAcademicNames, useAcademicLabel, PublicName, OriginalPublicName} from '@/lib/academic-names'
import {publicName} from '@/lib/public-names'
import {useCallback, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode} from 'react'
import {ArrowLeft, Bookmark, ExternalLink, MapPin, Search} from 'lucide-react'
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
import type {ProfileFields, ProfileData} from '@/lib/profile-editor'
import {api, type Evidence} from '@/lib/workspace-api'
import {profileIntent, type ProfileIntent} from '@/lib/profile-intent'
import {Heading, PreparationPanel} from './connected-workspace'
import {FundingPreparationPanel} from './funding-preparation-panel'
import {ResearchJobsPanel} from './research-jobs'
import {UniversityScholarshipDirectory} from './university-scholarship-directory'
import {UniversityProgrammeDirectory} from './university-programme-directory'
import {UniversityContent} from './university-content'
import {DirectoryAwardDetail, ScholarshipListingContent} from './directory-award-detail'
import {exploreText} from './explore-controls'
import {PenScholarships, PenUniversities} from './pen-explore'
import {PenSaved} from './pen-saved'
import PhotoCredits from './photo-credits'
import type {ExploreProgramme, ExploreResponse, ExploreUniversity} from '@/lib/explore-catalogue'
import {indexedScholarshipContext} from '@/lib/catalogue-content'
import styles from './discovery-workspace.module.css'

type Props = {
  workspace: Workspace
  onPrepare: (applicationId?: string) => void
  onAsk?: (reference: CatalogueReference, opener: HTMLButtonElement) => void
  onOpenAssistant?: () => void
  onTracker?: () => void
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
type LanguageRequirement = Opportunity['catalogue']['requirements'][number] & {evidence_state?: string}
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

/**
 * The catalogue records no teaching language, so the institution's country is
 * the only signal it actually carries: mainland Chinese institutions teach in
 * Chinese, the rest of the catalogue is English-taught. The rail says so.
 */
function institutionLanguage(group: ExploreUniversity) {
  return /^(china|中国)/i.test(group.university?.country ?? '') ? 'chinese' : 'english'
}

const unionCache = new Map<string, ExploreResponse>()

/** Cut a resolved union the way the endpoint cuts its own answers. */
function pageOf(full: ExploreResponse, offset: number, limit: number): ExploreResponse {
  return {...full, items: full.items.slice(offset, offset + limit), offset, limit}
}

/** Run independent lookups a few at a time: together, but not all at once. */
async function inBatches<T, R>(values: T[], size: number, run: (value: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  for (let index = 0; index < values.length; index += size) {
    out.push(...await Promise.all(values.slice(index, index + size).map(run)))
  }
  return out
}

/**
 * Resolve a filter set that has several values in a group. The endpoint answers
 * one degree and one subject at a time, so a union is one lookup per subject
 * value, merged by university; degrees and languages are then applied to the
 * programs that came back. Values in different groups still narrow each other.
 *
 * The result is paged here, exactly like the endpoint pages its own answers:
 * callers receive `limit` rows and the full `total`, so the pager, the page cut
 * and a change of page size all read one contract. Returning the whole union
 * instead left the caller holding every row while its page size said 100.
 */
async function resolveUniversityUnion({query, country, subject, degree, language, offset, limit}: {
  query: string
  country: string[]
  subject: string[]
  degree: string[]
  language: string[]
  offset: number
  limit: number
}): Promise<ExploreResponse> {
  const countryList = country ?? []
  const subjectList = subject ?? []
  const degreeList = degree ?? []
  const languageList = language ?? []
  const key = JSON.stringify({query, countryList, subjectList, degreeList, languageList})
  const cached = unionCache.get(key)
  if (cached) return pageOf(cached, offset, limit)

  const base = new URLSearchParams({tab: 'universities', limit: '100'})
  if (query.trim()) base.set('query', query.trim().slice(0, 200))
  if (countryList.length) base.set('country', countryList.join(',').slice(0, 100))
  const subjects = subjectList.length ? subjectList : ['']
  const groups = new Map<string, {item: ExploreUniversity; programmes: Map<string, ExploreProgramme>}>()
  let facets: ExploreResponse['facets'] | undefined

  // Each subject is an independent lookup, so they run together instead of one
  // after another; only the pages of a single subject depend on each other.
  const lookups = await inBatches(subjects, 4, async subject => {
    const collected: ExploreUniversity[] = []
    let subjectFacets: ExploreResponse['facets'] | undefined
    let offset = 0
    for (;;) {
      const pageParams = new URLSearchParams(base)
      if (subject) pageParams.set('subject', subject.slice(0, 100))
      pageParams.set('offset', String(offset))
      const chunk = await api<ExploreResponse>(`/catalogue/explore?${pageParams}`)
      subjectFacets = subjectFacets ?? chunk.facets
      for (const item of chunk.items) {
        if ('university' in item && item.university) collected.push(item)
      }
      offset += chunk.limit
      if (!chunk.items.length || offset >= chunk.total) break
    }
    return {collected, facets: subjectFacets}
  })

  for (const lookup of lookups) {
    facets = facets ?? lookup.facets
    for (const item of lookup.collected) {
      if (!item.university) continue
      const id = item.university.university_id
      const previous = groups.get(id)
      const programmes = new Map(previous?.programmes ?? [])
      for (const programme of item.matching_programmes) {
        programmes.set(`${programme.name}|${programme.url ?? ''}`, programme)
      }
      groups.set(id, {
        item: {...item, university: item.university,
          matching_programmes: [...programmes.values()],
          matching_programme_count: programmes.size,
          programme_contributed_match: true},
        programmes,
      })
    }
  }

  let items = [...groups.values()].map(entry => entry.item)
  const narrow = (test: (group: ExploreUniversity) => boolean) => {items = items.filter(group => test(group))}
  if (degreeList.length) narrow(group => group.matching_programmes.some(
    programme => programme.levels.some(level => degreeList.includes(level))))
  if (languageList.length) narrow(group => languageList.includes(institutionLanguage(group)))
  items.sort((a, b) => (a.university?.name ?? '').localeCompare(b.university?.name ?? ''))

  const full: ExploreResponse = {items, total: items.length, offset: 0, limit: Math.max(items.length, 1), facets: facets ?? {degrees: [], subjects: []}}
  if (unionCache.size > 8) unionCache.clear()
  unionCache.set(key, full)
  return pageOf(full, offset, limit)
}

export function Discovery({workspace, onPrepare, onAsk, onOpenAssistant, onTracker, onBookmarkChange, renderDeadlineWatch}: Props & BookmarkListener) {
  const model = useDiscovery('explore', workspace, onBookmarkChange)
  const {context, entries, universities, navigation} = model
  const {view, location, body, openOpportunity, back, update} = navigation
  const universityTab = view.tab === 'universities'
  const query = universityTab ? view.query : view.scholarshipQuery
  const degreeList = view.degree ? view.degree.split(',').filter(value => ['bachelor', 'master', 'phd', 'other'].includes(value)) : []
  const countryList = view.country ? view.country.split(',').filter(Boolean) : []
  const subjectList = view.subject ? view.subject.split(',').filter(Boolean) : []
  const languageList = view.language ? view.language.split(',').filter(Boolean) : []
  // One value per group is answered by the endpoint itself. Several values in a
  // group are resolved here: the endpoint takes one degree and one subject, so a
  // union arrives as one lookup per value, merged, then paged locally.
  const unionNeeded = universityTab && (degreeList.length > 1 || subjectList.length > 1 || languageList.length > 0)
  const pageLimit = view.limit
  const filters = new URLSearchParams({tab: view.tab, offset: String(view.offset), limit: String(pageLimit)})
  const [intent, setIntent] = useState<ProfileIntent | null>(null)
  useEffect(() => {
    let alive = true
    void api<ProfileData>('/profile').then(value => {if (alive) setIntent(profileIntent(value.fields))}).catch(() => {})
    return () => {alive = false}
  }, [workspace.connection?.mode])
  if (query.trim()) filters.set('query', query.trim().slice(0, 200))
  if (countryList.length) filters.set('country', countryList.join(',').slice(0, 100))
  if (universityTab && degreeList.length === 1) filters.set('degree', degreeList[0])
  if (universityTab && subjectList.length === 1) filters.set('subject', subjectList[0].slice(0, 100))
  const params = filters.toString()
  const unionKey = JSON.stringify({query: query.trim(), country: countryList, degree: degreeList, subject: subjectList, language: languageList})
  const readResults = useCallback(async () => ({
    params, tab: view.tab, result: await api<ExploreResponse>(`/catalogue/explore?${params}`),
  }), [params, view.tab])
  const readUnion = useCallback(async () => ({
    params: unionKey, tab: 'universities' as const,
    result: await resolveUniversityUnion({
      ...(JSON.parse(unionKey) as {query: string; country: string[]; degree: string[]; subject: string[]; language: string[]}),
      offset: view.offset, limit: view.limit,
    }),
  }), [unionKey, view.offset, view.limit])
  const results = useCatalogueRead(unionNeeded ? readUnion : readResults, {revisionKey: workspace.connection?.mode})
  // The previous page stays on screen while a narrower query resolves: replacing
  // it with placeholders made the grid collapse and jump on every filter change.
  // Both paths hand back one page of rows, so a stale page can never spill extra
  // rows into the grid while the next one is in flight.
  const page = results.data && results.data.tab === view.tab ? results.data.result : null
  const updating = Boolean(page) && (results.loading || results.data?.params !== (unionNeeded ? unionKey : params))
  const countries = Array.from(new Set([
    ...universities.map(university => university.country).filter(Boolean),
    ...(results.data?.result.facets.countries ?? []),
  ]))
  const pageItems = page ? page.items : []
  const universityMatches = pageItems.filter(item => 'university' in item)
  const scholarshipMatches = pageItems.filter(item => 'title' in item)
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
        <div role="tabpanel" tabIndex={-1} id="explore-tab-panel" aria-labelledby={`explore-tab-${view.tab}`}>
          {universityTab
            ? <PenUniversities
                matches={universityMatches}
                total={page?.total ?? 0}
                entries={entries}
                view={view}
                update={update}
                countries={countries}
                facets={page?.facets}
                onOpenUniversity={(id, opener) => model.navigation.openUniversity(id, opener ?? document.body)}
                onAsk={onOpenAssistant}
                onBookmarkChange={onBookmarkChange}
                renderBookmark={(university, name) => <UniversityBookmark university={university} name={name} model={model}/>}
                loading={results.loading && !page}
                updating={updating}
                error={Boolean(results.error)}
                onRetry={() => void results.load()}
                intent={intent}
                pagination={{offset: view.offset, limit: page?.limit ?? pageLimit, go: goToPage}}/>
            : <PenScholarships
                items={scholarshipMatches}
                entries={entries}
                total={page?.total ?? 0}
                view={view}
                update={update}
                countries={countries}
                onOpen={(id, opener, award) => openOpportunity(id, opener, false, award)}
                saved={id => model.savedItem(id)}
                savedItems={model.saved.data ?? []}
                onSaved={item => void model.bookmark(item)}
                onTracker={() => onTracker?.()}
                onAsk={onOpenAssistant}
                loading={results.loading && !page}
                updating={updating}
                error={Boolean(results.error)}
                onRetry={() => void results.load()}
                intent={intent}
                pagination={{offset: view.offset, limit: page?.limit ?? pageLimit, go: goToPage}}/>}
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
        <ScholarshipSheet active={selected.kind==='scholarship'} onClose={back}><OpportunityView item={selected} model={model} workspace={workspace} onPrepare={onPrepare} onAsk={onAsk} onOpenAssistant={onOpenAssistant} renderDeadlineWatch={renderDeadlineWatch} applicantScope={matchedProgramme?.applicant_scope}/></ScholarshipSheet>
      </> : directoryAward ? <>
        <BackButton onClick={back}>{t("返回列表")}</BackButton>
        <ScholarshipSheet active onClose={back}><DirectoryAwardDetail item={directoryAward}/></ScholarshipSheet>
      </> : campusPage ? null : !listVisible && (context.loading || (!page && !results.error && view.selected?.startsWith('directory-award-')))
        ? <p role="status">{exploreText('Loading details…', '正在读取详情…')}</p>
        : !listVisible && <><UnavailableSelection model={model}/>
          {view.selected === cdeAwardId && <FundingPreparationPanel opportunityId={view.selected} workspace={workspace} openDetails/>}
        </>}
    </div>
    {(!listVisible || (page?.total ?? 0) > 0) && <PhotoCredits/>}
  </div>
}

function ScholarshipSheet({active,onClose,children}:{active:boolean;onClose:()=>void;children:ReactNode}) {
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{if(active&&!dialog.current?.open)dialog.current?.showModal()},[active])
  if(!active)return <>{children}</>
  return <dialog ref={dialog} className={styles.scholarshipSheet} aria-label="Scholarship details" onCancel={event=>{event.preventDefault();onClose()}}><button className="outline-button" autoFocus onClick={onClose}>Close scholarship details</button>{children}</dialog>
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
  return <>{link}<OriginalPublicName record={programme}/>{scope && <p><strong>{scope}</strong></p>}
    {programme.admissions_note && <p>{programme.admissions_note}</p>}
    {programme.source_url && <details><summary>{copy('Programme source and coverage', '项目来源与范围')}</summary>
      <p><a href={programme.source_url} target="_blank" rel="noreferrer">{copy('Official source', '官方来源')}</a>{programme.checked_on && ` · ${copy('Checked', '核对日期')} ${programme.checked_on}`}</p>
      {programme.source_scope && <p>{programme.source_scope}</p>}
    </details>}
  </>
}

function programmeRestriction(scope?: string | null) {
  if (scope === 'domestic_only') return t('仅限本地申请者')
  if (scope === 'not_listed_for_international') return t('官网未列为国际生可申请项目')
  return null
}

export function Saved({workspace, onPrepare, onAsk, onOpenAssistant, onExplore, onPlan, onBookmarkChange, renderDeadlineWatch}: Props & BookmarkListener & {
  onExplore: () => void
  onPlan: () => void
}) {
  const model = useDiscovery('saved', workspace, onBookmarkChange)
  const label = useAcademicLabel()
  const en=currentLanguage()==='en'
  const {saved, schoolSaves, entries, universities, context, navigation} = model
  const {view, location, body, back, openUniversity} = navigation
  const savedKind=view.savedKind
  const savedEntries = saved.data?.map(savedOpportunity) ?? []
  const savedSchools = schoolSaves.resource.data ?? []
  const selected = view.selected && (savedEntries.find(item => item.opportunity_id === view.selected) ?? entries.find(item => item.opportunity_id === view.selected))
  const currentUniversity = universities.find(item => item.university_id === view.selectedUniversityId)
  const campusPage = currentUniversity && location === 'university'
  const total = savedEntries.length + savedSchools.length
  const courses = sortByCatalogueDeadline(savedEntries.filter(item => item.kind === 'programme'))
  const awards = sortByCatalogueDeadline(savedEntries.filter(item => item.kind === 'scholarship'))
  const schools = savedSchools.map(({university_id: id}) => {
    const university = universities.find(item => item.university_id === id)
    const name = university ? (en ? university.name : university.name_zh || label(university.name)) : t('目录中暂时找不到这所大学。')
    return {id, name, place: university ? universityLocation(university) : null}
  })
  const listLoading = (!saved.data && saved.loading) || (!schoolSaves.resource.data && schoolSaves.resource.loading)

  return <div className={`page-content discovery-content ${styles.savedPage}`}>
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
        <ScholarshipSheet active={selected.kind==='scholarship'} onClose={back}><OpportunityView item={selected} model={model} workspace={workspace} onPrepare={onPrepare} onAsk={onAsk} onOpenAssistant={onOpenAssistant}
          shortlisted={!view.selectedUniversityId} renderDeadlineWatch={renderDeadlineWatch}/></ScholarshipSheet>
      </> : campusPage ? null : location !== 'list' ? (context.data || context.error) && <UnavailableSelection model={model}/>
        : <PenSaved kind={savedKind}
            onKind={kind=>navigation.update({savedKind:kind,selected:null,selectedUniversityId:null,preparing:null,scrollY:0})}
            counts={{all:savedEntries.length,programme:courses.length,scholarship:awards.length,schools:savedSchools.length}}
            courses={courses} awards={awards} schools={schools}
            compare={model.comparison} savedItems={saved.data ?? []}
            onOpen={item=>navigation.openOpportunity(item.opportunity_id, body.current ?? document.body)}
            onRemove={item=>void model.bookmark(item)}
            onNote={(item,value,revision)=>model.note(item,value,revision)}
            onOpenUniversity={id=>openUniversity(id, body.current ?? document.body)}
            onRemoveSchool={id=>void schoolSaves.toggle(id)}
            onExplore={onExplore} onPlan={onPlan}
            onPrepare={item=>navigation.openOpportunity(item.opportunity_id,body.current??document.body,true)}
            blocked={model.blocked} loading={listLoading}/>}
    </div>
    {(location !== 'list' || total > 0) && <PhotoCredits/>}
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
    return <label>{label}<select value={view[field]} onChange={event => update({[field]: event.target.value})}>
      <option value="">{t("全部")}</option>
      {distinct.map(value => <option key={value} value={value}>{display(value)}</option>)}
    </select></label>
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
  return <article className={`university-card ${styles.photoCard}`}>
    <img className={styles.cardPhoto} src={photo || '/illustrations/world-land.svg'} alt="" loading="lazy"
      onError={() => {if (photo) setFailedImage(photo)}}/>
    <div className={styles.cardIdentity}>
      <p className="university-location"><MapPin size={14} aria-hidden="true"/>{universityLocation(university)}</p>
      <h2 className={styles.schoolHeading}>
        <button type="button" id={`university-${university.university_id}`} className={`university-card-open ${styles.schoolCardOpen}`}
          onClick={event => model.navigation.openUniversity(university.university_id, event.currentTarget)}>{name}</button>
      </h2>
      {university.designations?.length ? <p>{university.designations.map(value => `Project ${value}`).join(' · ')}</p> : null}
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
  const label = useAcademicLabel()
  const links = universityResourceLinks(university)
  return <>
    <UniversityContent universityId={university.university_id} fallbackHero={<UniversityVisual key={university.university_id} university={university} eager/>} directoryGaps={university.gaps}>{({hero, overview, directoryGaps}) =>
    <section className={`university-profile ${styles.universityProfile}`}>
      <div className={styles.campusHero}>
        {hero}
      </div>
      <div className={styles.campusIdentity}>
        <div className={styles.campusIdentityMain}>
          <p className={styles.campusLocation}><MapPin aria-hidden size={15}/>{universityLocation(university)}</p>
          <h1 tabIndex={-1} data-catalogue-title>{(currentLanguage() === 'en' ? university.name : university.name_zh || label(university.name))}</h1>
          {((currentLanguage() === 'en' ? university.name : university.name_zh || label(university.name))) !== university.name && <details className="academic-originals"><summary>{t("查看外文名称")}</summary><p>{university.name}</p></details>}
        </div>
        <UniversityBookmark university={university} name={copy(university.name, university.name_zh || label(university.name))} model={model}/>
      </div>
      <div className={styles.campusSummary}>
        <div className={styles.campusNote}>
          {university.coverage_status === 'institution_directory' && <>
            <p className={styles.campusDesignation}>{university.designations?.map(value => `Project ${value}`).join(' · ')} · {copy('Historical designation', '历史建设项目')}</p>
            <p>{university.coverage_note}</p>
            {directoryGaps}
          </>}
          <div className={styles.campusLinks}>
            {university.official_url && <a href={university.official_url} target="_blank" rel="noreferrer">{copy('University website', '大学官网')} <ExternalLink aria-hidden size={13}/></a>}
            {university.evidence?.length ? <details className={styles.campusSources}><summary>{copy('Institution sources', '院校来源')}</summary>
              {university.evidence.map(source => <p key={source.evidence_id}><a href={source.url} target="_blank" rel="noreferrer">{source.excerpt}</a></p>)}
            </details> : null}
            {/* Only a directory-only institution needs the paste-a-link route. */}
            {university.coverage_status === 'institution_directory' && <button ref={prepareButton} type="button" className={styles.prepareLink} aria-expanded={preparing} onClick={()=>setPreparing(true)}>{copy('Prepare from an official programme link','从官方项目链接开始准备')}</button>}
          </div>
          {links.length > 0 && <div className={styles.campusResourceLinks}>
            {links.map(({url, label}) => <a key={url} href={url} target="_blank" rel="noreferrer">{label} <ExternalLink aria-hidden size={13}/></a>)}
          </div>}
        </div>
        <div className={styles.campusSide}>
          <div className={styles.campusSwitch} role="group" aria-label={t("浏览本校目录")}>
            <button type="button" aria-pressed={section === 'programmes'} aria-controls="campus-programmes"
              onClick={() => setSection('programmes')}>{copy('Programmes', '项目')}</button>
            <button type="button" aria-pressed={section === 'scholarships'} aria-controls="campus-scholarships"
              onClick={() => setSection('scholarships')}>{copy('Scholarships', '奖学金')}</button>
          </div>
        </div>
      </div>
      {overview}
    </section>
    }</UniversityContent>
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
      <UniversityScholarshipDirectory key={'awards-' + university.university_id} universityId={university.university_id} opportunities={awards} onOpen={(id, opener, award) => model.navigation.openOpportunity(id, opener, false, {
        ...award, university_name: university.name, listing_country: university.country,
      })}/>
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

function OpportunityView({item, model, workspace, onPrepare, onAsk, onOpenAssistant, shortlisted, renderDeadlineWatch, applicantScope}: Props & {item: Opportunity; model: DiscoveryModel; shortlisted?: boolean; applicantScope?: string | null}) {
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
  const scholarshipContext = indexedScholarshipContext(item, model.navigation.awardContext)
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
      </header>
      <div className={`action-row ${styles.detailActions}`}>
        <BookmarkButton item={item} model={model} detailed/>
        <CompareButton item={item} model={model}/>
        {programmePreparation && onAsk && <button type="button" className="outline-button" onClick={askAboutProgramme}>{t("打开助手")}</button>}
        {canPrepare && <button className="primary-button" disabled={model.actionsBlocked} onClick={prepare}>{t("开始准备这个项目")}</button>}
      </div>
      <p className={styles.sourceLine}><SourceLink item={item}/><span>{t("核对日期")} {checkDate(item.catalogue.checked_at)}{staleDate(item.catalogue.checked_at) ? t(" · 请重新核对") : ''}</span></p>
      <p>{catalogueText(item.catalogue.coverage_note)}</p>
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
      {!!catalogue.requirements?.length && <section>
        <h2>{t("初步要求")}</h2>
        <ul>{catalogue.requirements.map((requirement, index) => <li key={index}>{catalogueText(requirement.text)}</li>)}</ul>
      </section>}
      <section>
        <h2>{item.kind === 'scholarship' ? t("资助金额与资格条件") : t("资助与申请")}</h2>
        <p>{fundingLabels[item.catalogue.funding_state] || t(unknown)}</p>
        {item.kind === 'scholarship' && <><AwardTerms item={item}/>{item.scholarship?.note && <p>{catalogueText(item.scholarship.note)}</p>}</>}
        {scholarshipContext && <ScholarshipListingContent item={scholarshipContext}/>}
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
        <PreparationPanel key={item.opportunity_id} workspace={workspace} openApplication={onPrepare} onOpenAssistant={onOpenAssistant} preset={{source_url: item.target.candidate_url, intake: capability.intake || '', intake_note: capability.intake_note, opportunity_id: item.opportunity_id}}/>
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
  const language = (item.catalogue.requirements ?? []).flatMap((requirement: LanguageRequirement) => {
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
    <img src={photograph || '/illustrations/world-land.svg'} alt={photograph ? media?.imageAlt || university.name : ''} onError={() => {if (photograph) setFailed(photograph)}} loading={eager ? 'eager' : 'lazy'}/>
    {!photograph && <><span className="university-cover-country">{countryLabel(university.country)}</span><span className="university-initials" aria-hidden>{initials}</span><small>{t("暂无校园照片")}</small></>}
  </div>
}
