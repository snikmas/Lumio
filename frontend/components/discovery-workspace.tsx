'use client'

import {programmeReference} from '@/lib/programme-references'
import {CourseFacts} from './programme-reference'
import {teachingLanguageLabel} from '@/lib/teaching-languages'
import {useCatalogueDay} from '@/lib/use-catalogue-day'

import * as responses from '@/lib/response-schemas'


import { currentLanguage,t } from '../lib/language'

import { catalogueText } from '../lib/catalogue-display'

import { OriginalPublicName,PublicName,useAcademicLabel } from '@/lib/academic-names'


import { useCallback,useEffect,useRef,useState,type ReactNode } from 'react'

import { Bookmark,ExternalLink } from 'lucide-react'

import {
countryLabel,
savedOpportunity,sortByCatalogueDeadline,
type University
} from '@/lib/catalogue'

import { universityResourceLinks,type UniversityResources } from '@/lib/catalogue-resource-links'

import {useProgrammePage} from '@/lib/use-programme-page'
import { useCatalogueRead } from '@/lib/use-catalogue'






import { api, ApiError } from '@/lib/workspace-api'
import {ComparisonPreparation} from './comparison-preparation'
import { readUniversityResults } from '@/lib/read-university-results'

import { profileIntent,type ProfileIntent } from '@/lib/profile-intent'

import { directoryDegree,directoryDraftKey,PreparationPanel,type DirectoryPreparationSource } from './connected-workspace'

import { PortalPreparationLauncher } from './portal-preparation'
import { FundingPreparationPanel } from './funding-preparation-panel'

import { ResearchJobsPanel } from './research-jobs'

import { UniversityScholarshipDirectory } from './university-scholarship-directory'

import {ProgrammeDirectoryView, useProgrammeDirectory} from './university-programme-directory'
import {
  CampusAdmissions, CampusCosts, CampusHero, CampusOverview, CampusTabs, CoverCredit, featuredProgramme,
  type CampusTab,
} from './campus-profile'
import campus from './campus-profile.module.css'

import { UniversityContent } from './university-content'

import { DirectoryAwardDetail } from './directory-award-detail'

import { exploreText } from './explore-controls'

import { PenScholarships,PenUniversities } from './pen-explore'

import { PenSaved, type ComparisonFocus } from './pen-saved'
import { useFundingDraft } from './funding-draft'
import { filterUniversityCards, universityCards, type UniversityFilters } from '@/lib/explore-university-filters'
import { routeChoices } from '@/lib/funding-routes'

import PhotoCredits from './photo-credits'

import type { ExploreProgramme,ExploreUniversity } from '@/lib/explore-catalogue'


import styles from './discovery-styles'

import { useDiscovery,type BookmarkListener,type DiscoveryModel,type Props } from './use-discovery'

import { BackButton,cdeAwardId,programmeRestriction,ReadStatus } from './discovery-common'

import { Comparison,OpportunityList,OpportunityView } from './discovery-opportunities'

import { UniversityVisual } from './discovery-visual'
import {publicName} from '@/lib/public-names'
import {programmeSource} from '@/lib/source-bookmarks'
import {SaveSource, SourceBookmarks} from './source-bookmarks'
import {CatalogueCoverageNotice} from './catalogue-coverage-notice'

export function Discovery({tabs, workspace, onPrepare, onAsk, onOpenAssistant, onTracker, onBookmarkChange, renderDeadlineWatch}: Props & BookmarkListener & {tabs?: ReactNode}) {
  const model = useDiscovery('explore', workspace, onBookmarkChange)
  const {context, entries, universities, navigation} = model
  const {view, location, body, openOpportunity, back, update} = navigation
  const universityTab = view.tab === 'universities'
  const query = universityTab ? view.query : view.scholarshipQuery
  const degreeList = view.degree ? view.degree.split(',').filter(value => ['bachelor', 'master', 'phd', 'other'].includes(value)) : []
  const countryList = view.country ? view.country.split(',').filter(Boolean) : []
  const languageList = view.language ? view.language.toLowerCase().split(',').filter(Boolean) : []
  const pageLimit = view.limit
  const filters = new URLSearchParams({tab: view.tab,
    offset: String(universityTab ? 0 : view.offset), limit: String(universityTab ? 100 : pageLimit)})
  const [awardParams, setAwardParams] = useState('')
  const mode = workspace.connection?.mode
  const [profile, setProfile] = useState<{mode: typeof mode; intent: ProfileIntent | null} | null>(null)
  const intent = profile?.mode === mode ? profile?.intent ?? null : null
  const [profileFailed, setProfileFailed] = useState(false)
  const [profileRetry, retryProfile] = useState(0)
  useEffect(() => {
    let alive = true
    setProfileFailed(false)
    void api('/profile', responses.ProfileDataSchema).then(value => {
      if (alive) setProfile({mode, intent: profileIntent(value.fields)})
    }).catch(error => {
      if (!(error instanceof ApiError)) throw error
      if (alive) {
        setProfile(null)
        setProfileFailed(true)
      }
    })
    return () => {alive = false}
  }, [mode, profileRetry])
  if (query.trim()) filters.set('query', query.trim().slice(0, 200))
  if (countryList.length) filters.set('country', countryList.join(','))
  if (universityTab && degreeList.length) filters.set('degree', degreeList.join(','))
  if (universityTab && view.subject) filters.set('subject', view.subject)
  if (universityTab && languageList.length) filters.set('language', languageList.join(','))
  if (!universityTab) new URLSearchParams(awardParams).forEach((value, key) => filters.set(key, value))
  const params = filters.toString()
  const readResults = useCallback(async () => ({
    params, tab: view.tab, result: view.tab === 'universities'
      ? await readUniversityResults(params)
      : await api(`/catalogue/explore?${params}`, responses.ExploreResponseSchema),
  }), [params, view.tab])
  const results = useCatalogueRead(readResults, {revisionKey: workspace.connection?.mode})
  // The previous page stays on screen while a narrower query resolves: replacing
  // it with placeholders made the grid collapse and jump on every filter change.
  // The university shelf paginates its full filtered set; scholarships arrive paged.
  const page = results.data && results.data.tab === view.tab ? results.data.result : null
  const updating = Boolean(page) && (results.loading || results.data?.params !== params)
  const countries = Array.from(new Set([
    ...universities.map(university => university.country).filter(Boolean),
    ...(results.data?.result.facets.countries ?? []),
  ]))
  const pageItems = page ? page.items : []
  const universityMatches = pageItems.filter(item => 'university' in item)
  const scholarshipMatches = pageItems.filter(item => 'title' in item)
  const today = useCatalogueDay()
  const [opened, setOpened] = useState<{id: string; params: string; filters: UniversityFilters} | null>(null)
  const school = universityMatches.find(item => item.university?.university_id === view.selectedUniversityId)
  const local = opened?.id === view.selectedUniversityId && opened.params === params ? opened.filters : null
  const campusMatch = school && filterUniversityCards(universityCards([school], entries), {
    intake: view.intake.split(',').filter(Boolean), today,
    maxTuition: local?.maxTuition ?? null, currency: local?.currency ?? '', closing: local?.closing ?? 0,
    withinBudget: local?.withinBudget ?? false, budget: intent?.budget ?? null, sort: 'az',
  })[0]?.match
  const programmeOffset = campusMatch === school ? view.programmeOffset : 0
  const matchingResource = useProgrammePage(params, view.selectedUniversityId, programmeOffset)
  const matchingPage = matchingResource.listing
  const currentUniversity = universities.find(item => item.university_id === view.selectedUniversityId) ?? campusMatch?.university
  const selected = view.selected && (entries.find(item => item.opportunity_id === view.selected) ?? model.savedItem(view.selected)?.snapshot)
  const matchedProgramme = (programmeOffset ? matchingPage : campusMatch)?.matching_programmes.find(
    programme => programme.opportunity_id === view.selected,
  )
  const directoryAward = scholarshipMatches.find(item => `directory-award-${item.id}` === view.selected)
  const campusPage = currentUniversity && location === 'university'
  const listVisible = location === 'list'

  function goToPage(offset: number) {
    update({offset, scrollY: 0})
    const heading = document.getElementById(`explore-${view.tab}-results`)
    heading?.focus({preventScroll: true})
    heading?.scrollIntoView({block: 'center', behavior: 'instant'})
  }

  return <div className={`page-content discovery-content ${styles.explorePage}`}>
    {profileFailed && <p role="alert">{copy('Your profile preferences and budget could not be loaded.', '无法读取个人偏好和预算。')}{' '}
      <button type="button" className="outline-button" onClick={() => retryProfile(value => value + 1)}>{copy('Retry profile', '重新读取个人资料')}</button></p>}
    {context.error ? <div className="connection-notice" role="alert">
      <p>{copy(context.data ? 'Could not refresh university details and indexed opportunities. Previously loaded details remain available.' : 'Could not load university details and indexed opportunities.', context.data ? '无法刷新大学详情和已索引机会，仍可使用此前读取的详情。' : '无法读取大学详情和已索引机会。')}{' '}
        {page && page.items.length > 0 ? copy('The search results below loaded separately and remain available.', '下方搜索结果单独加载，仍可使用。') : copy('Retry these details separately from your search.', '可单独重新读取详情，无需重试搜索。')}</p>
      <button type="button" className="outline-button" onClick={() => void context.load()}>{copy('Retry university details', '重新读取大学详情')}</button>
    </div> : <ReadStatus resource={context} label={t("大学目录")}/>}
    {model.saved.error && <ReadStatus resource={model.saved} label={t("收藏")}/>}
    <MutationStatus model={model}/>
    <CatalogueCoverageNotice coverage={page?.coverage} loading={results.loading} retry={() => void results.load()}/>
    <RetainedResearch workspace={workspace} onPrepare={onPrepare}/>
    <SourceBookmarks blocked={workspace.busy || workspace.uncertain}>
    <div ref={body} tabIndex={-1} className="catalogue-results" aria-label={t("探索内容")}>
      <div hidden={!listVisible} className={styles.catalogueLayout}>
        <div role="region" id="explore-tab-panel" aria-labelledby={`explore-${view.tab}-heading`}>
          {universityTab
            ? <PenUniversities
                tabs={tabs}
                onOpenProgramme={(id, opener) => openOpportunity(id, opener, false)}
                matches={universityMatches}
                searchParams={params}
                total={page?.total ?? 0}
                entries={entries}
                view={view}
                update={update}
                countries={countries}
                facets={page?.facets}
                onOpenUniversity={(id, opener, filters) => {
                  setOpened({id, params, filters})
                  model.navigation.openUniversity(id, opener ?? document.body)
                }}
                onAsk={onOpenAssistant}
                onBookmarkChange={onBookmarkChange}
                renderBookmark={(university, name) => <UniversityBookmark university={university} name={name} model={model}/>}
                loading={results.loading && !page}
                updating={updating}
                error={Boolean(results.error)}
                onRetry={() => void results.load()}
                intent={intent}
                pagination={{offset: view.offset, limit: pageLimit, go: goToPage}}/>
            : <PenScholarships
                tabs={tabs}
                onFilters={setAwardParams}
                items={scholarshipMatches}
                amountCount={page?.facets.indexed_amount_count}
                entries={entries}
                total={page?.total ?? 0}
                view={view}
                update={update}
                countries={countries}
                onOpen={(id, opener, award) => openOpportunity(id, opener, false, award)}
                saved={id => model.savedItem(id)}
                savedItems={model.saved.data ?? []}
                savedReady={Boolean(model.saved.data && !model.saved.error)}
                onSaved={item => void model.bookmark(item)}
                onTracker={() => onTracker?.()}
                onAsk={onOpenAssistant}
                loading={results.loading && !page}
                updating={updating}
                error={Boolean(results.error)}
                onRetry={() => void results.load()}
                intent={intent}
                pagination={{offset: view.offset, limit: pageLimit, go: goToPage}}/>}
        </div>
      </div>
      {currentUniversity && <div className={styles.campusPage} data-campus-page hidden={!campusPage}>
        <UniversityDetail key={currentUniversity.university_id} university={currentUniversity} workspace={workspace} onPrepare={onPrepare} onOpenAssistant={onOpenAssistant} active={Boolean(campusPage)} model={model} matching={campusMatch?.programme_contributed_match ? {
          listing: programmeOffset ? matchingPage ?? null : campusMatch,
          count: campusMatch.matching_programme_count,
          degrees: degreeList,
          pageSize: campusMatch.matching_programmes.length,
          offset: programmeOffset,
          error: Boolean(programmeOffset && matchingResource.error),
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
    </SourceBookmarks>
    {!campusPage && (!listVisible || (page?.total ?? 0) > 0) && <PhotoCredits/>}
  </div>
}

export function ScholarshipSheet({active,onClose,children}:{active:boolean;onClose:()=>void;children:ReactNode}) {
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{if(active&&!dialog.current?.open)dialog.current?.showModal()},[active])
  if(!active)return <>{children}</>
  return <dialog ref={dialog} className={styles.scholarshipSheet} aria-label={copy('Scholarship details','奖学金详情')} onCancel={event=>{event.preventDefault();onClose()}}><button className="outline-button" autoFocus onClick={onClose}>{copy('Close scholarship details','关闭奖学金详情')}</button>{children}</dialog>
}

export function ExploreProgrammeLink({programme, hasOpportunity, openOpportunity, onPrepareSource}: {
  programme: ExploreProgramme
  hasOpportunity: (id?: string | null) => boolean
  openOpportunity: (id: string, target: HTMLElement) => void
  onPrepareSource?: (source: DirectoryPreparationSource, opener: HTMLElement) => void
}) {
  const {opportunity_id: id} = programme
  const source = programme.url || programme.source_url
  const scope = programmeRestriction(programme.applicant_scope)
  const waiver = programme.tuition_waiver
  const note = programme.admissions_note?.trim()
  const repeatsCheck = waiver && (note === waiver.next_check.trim() || note === waiver.next_check_zh.trim())
  const indexed = Boolean(id && hasOpportunity(id))
  const link = id && indexed ? <button type="button" className={styles.titleButton} id={`explore-programme-${id}`}
    onClick={event => openOpportunity(id, event.currentTarget)}><PublicName record={programme}/></button>
    : source ? <a href={source} target="_blank" rel="noreferrer"><PublicName record={programme}/> <ExternalLink aria-hidden size={15}/></a>
      : <PublicName record={programme}/>
  return <>{link}<OriginalPublicName record={programme}/>
    <span>{directoryDegree(programme.levels)}{programme.campus && ` · ${programme.campus}`}</span>
    {Boolean(programme.languages?.length) && <span>{copy('Teaching languages', '授课语言')} · {programme.languages?.map(teachingLanguageLabel).join(' / ')}</span>}
    <CourseFacts url={programme.url} levels={programme.levels}/>
    {scope && <p><strong>{scope}</strong></p>}
    <span>{indexed ? copy('Programme record', '项目档案') : copy('Directory listing', '目录条目')}
      {' · '}{programme.intake || (programmeReference(programme.url, programme.levels)
        ? copy('Confirm availability for your intake', '请确认你计划入学的批次是否开放') : copy('Intake unconfirmed', '入学批次待核实'))}</span>
    {waiver && <p>
      {copy(waiver.next_check, waiver.next_check_zh)}
      {' '}{copy('Check admission and funding separately.', '请分别核实录取和资助条件。')}
    </p>}
    {!indexed && !programme.preparation_route && source && onPrepareSource && <button type="button" className="outline-button"
      aria-label={copy(`Prepare from source: ${programme.name}`, `从来源开始准备：${programme.name}`)}
      onClick={event => onPrepareSource({title: programme.name, url: source,
        levels: programme.levels, campus: programme.campus, source_key: programme.source_key, opportunity_id: id,
        listing_url: programme.source_url, source_scope: programme.source_scope,
        checked_on: programme.checked_on, applicant_scope: programme.applicant_scope,
        admissions_note: programme.admissions_note}, event.currentTarget)}>
      {copy('Prepare from source', '从来源开始准备')}
    </button>}
    {note && !repeatsCheck && <p>{note}</p>}
    {programme.source_url && <details><summary>{copy('Programme source and coverage', '项目来源与范围')}</summary>
      <p><a href={programme.source_url} target="_blank" rel="noreferrer">{copy('Official source', '官方来源')}</a>{programme.checked_on && ` · ${copy('Checked', '核对日期')} ${programme.checked_on}`}</p>
      {programme.source_scope && <p>{programme.source_scope}</p>}
    </details>}
  </>
}

export function Saved({comparisonFocus, workspace, onPrepare, onAsk, onOpenAssistant, onExplore, onPlan, onBookmarkChange, renderDeadlineWatch}: Props & BookmarkListener & {
  comparisonFocus?: ComparisonFocus
  onExplore: () => void
  onPlan: () => void
}) {
  const model = useDiscovery('saved', workspace, onBookmarkChange)
  const [query, setQuery] = useState('')
  const today = useCatalogueDay()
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
  const courses = sortByCatalogueDeadline(savedEntries.filter(item => item.kind === 'programme'), today)
  const awards = sortByCatalogueDeadline(savedEntries.filter(item => item.kind === 'scholarship'), today)
  const schools = savedSchools.map(({university_id: id}) => {
    const university = universities.find(item => item.university_id === id)
    const name = university ? (en ? university.name : university.name_zh || label(university.name)) : t('目录中暂时找不到这所大学。')
    return {id, name, place: university ? universityLocation(university) : null}
  })
  const needsContext = savedSchools.length > 0
  const listLoading = (!saved.data && saved.loading) || (!schoolSaves.resource.data && schoolSaves.resource.loading)
    || (needsContext && !context.data && context.loading)
  const listFailed = saved.error || schoolSaves.resource.error || (needsContext && context.error)

  return <div className={`page-content discovery-content ${styles.savedPage}`}>
    <ReadStatus resource={saved} label={t("收藏")}/>
    <ReadStatus resource={schoolSaves.resource} label={t("收藏的大学")}/>
    {context.error && (total > 0 || location !== 'list') && <ReadStatus resource={context} label={t("补充目录信息")}/>}
    <MutationStatus model={model}/>
    <RetainedResearch workspace={workspace} onPrepare={onPrepare}/>
    <div className="catalogue-results" ref={body} tabIndex={-1} aria-label={t("收藏内容")}>
      {currentUniversity && <div className={styles.campusPage} data-campus-page hidden={!campusPage}>
        <SourceBookmarks blocked={workspace.busy || workspace.uncertain}>
          <UniversityDetail fromSaved key={currentUniversity.university_id} university={currentUniversity} workspace={workspace} onPrepare={onPrepare} onOpenAssistant={onOpenAssistant} model={model} active={Boolean(campusPage)}/>
        </SourceBookmarks>
      </div>}
      {selected ? <>
        <BackButton onClick={back}>{navigation.fromProgramme ? t("返回项目") : view.selectedUniversityId ? t("返回大学") : t("返回列表")}</BackButton>
        <ScholarshipSheet active={selected.kind==='scholarship'} onClose={back}><OpportunityView item={selected} model={model} workspace={workspace} onPrepare={onPrepare} onAsk={onAsk} onOpenAssistant={onOpenAssistant}
          shortlisted={!view.selectedUniversityId} renderDeadlineWatch={renderDeadlineWatch}/></ScholarshipSheet>
      </> : campusPage ? null : location !== 'list' ? (context.data || context.error) && <UnavailableSelection model={model}/>
        : <PenSaved query={query} onQuery={setQuery} comparisonFocus={comparisonFocus} bookmarks={model} kind={savedKind} today={today} uncertain={workspace.uncertain}
            hasApplications={!workspace.recordsLoaded || workspace.recordsReadError || Boolean(workspace.applications.length)}
            renderPreparation={item => <ComparisonPreparation item={item} workspace={workspace} onPrepare={onPrepare} onOpenAssistant={onOpenAssistant}/>}
            onKind={kind=>navigation.update({savedKind:kind,selected:null,selectedUniversityId:null,preparing:null,scrollY:0})}
            counts={{all:savedEntries.length,programme:courses.length,scholarship:awards.length,schools:savedSchools.length}}
            courses={courses} awards={awards} schools={schools}
            compare={model.comparison} savedItems={saved.data ?? []}
            onOpen={(item, target) => navigation.openOpportunity(item.opportunity_id, target)}
            onRemove={item=>void model.bookmark(item)}
            onNote={(item,value,revision)=>model.note(item,value,revision)}
            onOpenUniversity={openUniversity}
            onRemoveSchool={id=>void schoolSaves.toggle(id)}
            onExplore={onExplore} onPlan={onPlan}
            onPrepare={(item, target) => navigation.openOpportunity(item.opportunity_id, target, true)}
            blocked={model.blocked} loading={listLoading} readFailed={listFailed}/>}
    </div>
    {(location !== 'list' || total > 0) && <PhotoCredits/>}
  </div>
}

export function MutationStatus({model}: {model: DiscoveryModel}) {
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

export function RemoveBookmarkDialog({model}: {model: DiscoveryModel}) {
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

export function RetainedResearch({workspace, onPrepare}: Pick<Props, 'workspace' | 'onPrepare'>) {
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

export function UnavailableSelection({model}: {model: DiscoveryModel}) {
  return <>
    <BackButton onClick={model.navigation.back}>{model.navigation.fromProgramme ? t("返回项目") : model.navigation.location === 'opportunity' && model.navigation.view.selectedUniversityId ? t("返回大学") : t("返回列表")}</BackButton>
    <p role="status">{model.navigation.location === 'university' ? t("目录中暂时找不到这所大学。") : t("列表中暂时找不到这个条目。")}</p>
  </>
}

export function copy(en: string, zh: string) {
  return currentLanguage() === 'en' ? en : zh
}

export function universityLocation(university: University) {
  const city = university.city && catalogueText(university.city)
  const country = countryLabel(university.country)
  return [city && city.trim().toLowerCase() !== country.trim().toLowerCase() ? city : '', country].filter(Boolean).join(' · ')
}

export function UniversityBookmark({university, name, model}: {university: University; name: string; model: DiscoveryModel}) {
  const id = university.university_id
  const saved = model.schoolSaves.isSaved(id)
  return <button type="button" className={styles.schoolBookmark} aria-label={copy(`Save ${name}`, `收藏 ${name}`)}
    aria-pressed={saved} aria-disabled={model.schoolSaves.busy(id)}
    onClick={() => {if (!model.schoolSaves.busy(id)) void model.schoolSaves.toggle(id)}}>
    <Bookmark aria-hidden size={19} fill={saved ? 'currentColor' : 'none'}/>
  </button>
}

export type MatchingProgrammes = {
  listing: ExploreUniversity | null
  degrees?: string[]
  count: number
  pageSize: number
  offset: number
  error: boolean
  paginate: (offset: number) => void
  retry: () => Promise<void>
}

// Stable catalogue identity for cn-harbin-technology, independent of display language.
const hitUniversityId = '38304897-a461-5107-b1b4-9996825dd807'

export function UniversityDetail({university, model, matching, fromSaved = false, active = true, workspace, onPrepare, onOpenAssistant}: {university: UniversityResources; model: DiscoveryModel; matching?: MatchingProgrammes; active?: boolean; fromSaved?: boolean} & Pick<Props,'workspace'|'onPrepare'|'onOpenAssistant'>) {
  const [section, setSection] = useState<CampusTab>(matching?.offset ? 'programmes' : 'overview')
  const directory = useProgrammeDirectory(university.university_id)
  const today = useCatalogueDay()
  function switchSection(next: CampusTab) {
    setSection(next)
    document.getElementById('campus-tab-' + next)?.focus()
  }
  const [browseAll, setBrowseAll] = useState(false)
  const [preparing,setPreparing]=useState(false)
  const prepareContainer = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (preparing) prepareContainer.current?.scrollIntoView({block: 'start'})
  }, [preparing])
  const [directorySource, setDirectorySource] = useState<DirectoryPreparationSource | null>(null)
  const prepareButton=useRef<HTMLElement | null>(null)
  function prepareFromSource(source: DirectoryPreparationSource, opener: HTMLElement) {
    prepareButton.current = opener
    setDirectorySource(source)
    setPreparing(true)
  }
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
  const {draft, setTarget} = useFundingDraft()
  const degrees = matching?.degrees ?? []
  function compareProgramme(programme: ExploreProgramme) {
    const listing = matching?.listing
    if (!listing) return null
    const cards = universityCards([{...listing, programme_contributed_match: true,
      matching_programmes: [programme],
      matching_opportunity_ids: programme.opportunity_id ? [programme.opportunity_id] : []}], model.entries)
    const options = routeChoices(cards, model.entries, degrees, new Date())
    return options.map(route => {
      const full = draft && draft.leads.length >= 3 && !draft.leads.some(lead => lead.route.id === route.id)
      return full ? <p key={route.id}>{copy('Remove an option in Compare funding to add another.', '请先在比较资助中移除一个选项。')}</p>
        : <button key={route.id} type="button" className="outline-button" onClick={() => {
          setTarget({route, programmeOffset: matching.offset})
          model.navigation.back()
        }}>{copy('Compare funding', '比较资助')}{options.length > 1 && ' · ' + directoryDegree([route.level])}</button>
    })
  }
  const name = copy(university.name, university.name_zh || label(university.name))
  const course = featuredProgramme(programmes, directory.data, matching?.listing, today)
  const firstMatch = matching?.listing?.matching_programmes[0]
  const catalogue = <>
    <div id="campus-programmes" hidden={section !== 'programmes'}>
      {matching && !browseAll && matching.count > 0 && <section className={styles.exploreMatches} aria-labelledby="explore-matching-programmes">
        <h2 id="explore-matching-programmes" tabIndex={-1}>{exploreText('Matching programmes', '匹配项目')}</h2>
        {matching.error ? <div className="connection-notice" role="alert">
          <p>{exploreText('Could not load matching programmes.', '无法加载匹配项目。')}</p>
          <button type="button" className="outline-button" onClick={() => void matching.retry()}>{t("重试")}</button>
        </div> : matching.listing ? <ul>{matching.listing.matching_programmes.map(programme =>
          <li key={programme.opportunity_id ?? JSON.stringify([programme.source_key, programme.url, programme.name, programme.levels, programme.campus, programme.unit, programme.languages])}>
            <ExploreProgrammeLink programme={programme} hasOpportunity={id => model.entries.some(item => item.opportunity_id === id)}
              openOpportunity={model.navigation.openOpportunity} onPrepareSource={prepareFromSource}/>
            {!programme.opportunity_id && <SaveSource title={publicName(programme)} source={programmeSource(university.university_id, programme)}/>}
            {compareProgramme(programme)}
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
        {allProgrammes && <ProgrammeDirectoryView compact resource={directory} key={university.university_id} universityId={university.university_id} opportunities={programmes} onOpen={model.navigation.openOpportunity} onPrepareSource={prepareFromSource}/>}
      </div>
      {allProgrammes && Boolean(matching?.count) && <button type="button" className="outline-button" onClick={() => {focusProgrammeList.current = true; setBrowseAll(false)}}>{copy('Show matching programmes', '显示匹配项目')}</button>}
    </div>
    <div id="campus-scholarships" className={styles.itemSection} hidden={section !== 'scholarships'}>
      <CampusCosts course={course} university={university} compare={firstMatch && compareProgramme(firstMatch)}/>
      <UniversityScholarshipDirectory key={'awards-' + university.university_id} universityId={university.university_id} opportunities={awards} onOpen={(id, opener, award) => model.navigation.openOpportunity(id, opener, false, {
        ...award, university_name: university.name, listing_country: university.country,
      })}/>
      <OpportunityList items={awards} model={model} campus/>
    </div>
  </>
  return <>
    <UniversityContent universityId={university.university_id} fallbackHero={<UniversityVisual key={university.university_id} university={university} eager/>} directoryGaps={university.gaps}>{content =>
    <section className={`university-profile ${styles.universityProfile} ${campus.profile}`}>
      <CampusHero university={university} location={universityLocation(university)} name={name}
        model={model} fromSaved={fromSaved} content={content}/>
      <div className={campus.body}>
        <CampusTabs section={section} change={switchSection}/>
        {content.status}
        <div id="campus-overview" hidden={section !== 'overview'}>
          <CampusOverview content={content} university={university} course={course}
            open={model.navigation.openOpportunity} change={switchSection}
            failed={matching?.error ?? directory.error}
            loading={matching ? !matching.listing : directory.loading}/>
        </div>
        <div id="campus-admissions" hidden={section !== 'admissions'}>
          <CampusAdmissions content={content} university={university} course={course} ask={onOpenAssistant}/>
        </div>
        {active && university.university_id === hitUniversityId &&
          (!matching || matching.listing?.matching_programmes.some(row => row.preparation_route)) &&
          <PortalPreparationLauncher showProgramme onCreated={id => {
            void workspace.refresh()
            onPrepare(id)
          }}/>}
        {university.coverage_status === 'institution_directory' && <button type="button" className={styles.prepareLink} aria-expanded={preparing && !directorySource} onClick={event=>{prepareButton.current=event.currentTarget;setDirectorySource(null);setPreparing(true)}}>{copy('Prepare from an official programme link','从官方项目链接开始准备')}</button>}
        {active&&preparing&&<div ref={prepareContainer}>
          <PreparationPanel key={directorySource ? directoryDraftKey(university.university_id, directorySource) : university.university_id}
            directorySource={directorySource ?? undefined} workspace={workspace} openApplication={onPrepare} onOpenAssistant={onOpenAssistant}
            institutionContext={{id:university.university_id,name}}/>
          <button type="button" className="outline-button" disabled={workspace.busy||workspace.uncertain} onClick={()=>{setPreparing(false);prepareButton.current?.focus()}}>{directorySource ? copy('Cancel programme preparation','取消项目准备') : copy('Cancel programme-link entry','取消输入项目链接')}</button>
        </div>}
        {catalogue}
        <details className={styles.universityAbout}>
          <summary>{copy('About the university, photos and sources', '学校概况、照片与来源')}</summary>
          <div className={styles.campusSummary}>
            <div className={styles.campusNote}>
              {name !== university.name && <details className="academic-originals"><summary>{t("查看外文名称")}</summary><p>{university.name}</p></details>}
              {university.coverage_status === 'institution_directory' && <>
                {Boolean(university.designations?.length) && <p className={styles.campusDesignation}>
                  {university.designations?.map(value => copy(`Project ${value}`, `${value} 工程`)).join(' · ')} · {copy('Historical designation', '历史建设项目')}
                </p>}
                <p>{university.coverage_note}</p>
                {content.directoryGaps}
              </>}
              <div className={styles.campusLinks}>
                {university.official_url && <a href={university.official_url} target="_blank" rel="noreferrer">{copy('University website', '大学官网')} <ExternalLink aria-hidden size={13}/></a>}
                {university.evidence?.length ? <details className={styles.campusSources}><summary>{copy('Institution sources', '院校来源')}</summary>
                  {university.evidence.map(source => <p key={source.evidence_id}><a href={source.url} target="_blank" rel="noreferrer">{source.excerpt}</a></p>)}
                </details> : null}
              </div>
              {links.length > 0 && <div className={styles.campusResourceLinks}>
                {links.map(({url, label}) => <a key={url} href={url} target="_blank" rel="noreferrer">{label} <ExternalLink aria-hidden size={13}/></a>)}
              </div>}
            </div>
          </div>
          {content.details}
        </details>
        <CoverCredit university={university}/>
      </div>
    </section>
    }</UniversityContent>
    {active && <Comparison model={model}/>}
  </>
}
