'use client'

import * as responses from '@/lib/response-schemas'


import { currentLanguage,t } from '../lib/language'

import { catalogueText,intakeLabel } from '../lib/catalogue-display'

import { OriginalPublicName,PublicName,useAcademicLabel } from '@/lib/academic-names'


import { useCallback,useEffect,useRef,useState,useSyncExternalStore,type ReactNode } from 'react'

import { Bookmark,ExternalLink,MapPin,Search } from 'lucide-react'

import {
benefitLabels,
countryLabel,degreeLabels,
filterOpportunities,
fundingLabels,
providerLabels,savedOpportunity,sortByCatalogueDeadline,
subjectLabel,
type CatalogueFilters,type Opportunity,
type University
} from '@/lib/catalogue'

import { universityResourceLinks,type UniversityResources } from '@/lib/catalogue-resource-links'

import { useCatalogueRead } from '@/lib/use-catalogue'



import { universityMedia } from '@/lib/university-media'



import { api } from '@/lib/workspace-api'

import { Heading,PreparationPanel } from './connected-workspace'

import { FundingPreparationPanel } from './funding-preparation-panel'

import { ResearchJobsPanel } from './research-jobs'

import { UniversityScholarshipDirectory } from './university-scholarship-directory'

import { UniversityProgrammeDirectory } from './university-programme-directory'

import { UniversityContent } from './university-content'

import { AwardDestination,ScholarshipSummary } from './scholarship-content'

import { DirectoryAwardDetail } from './directory-award-detail'

import { ExploreControls,exploreText } from './explore-controls'

import PhotoCredits from './photo-credits'

import type { ExploreProgramme,ExploreUniversity } from '@/lib/explore-catalogue'


import styles from './discovery-styles'

import { useDiscovery,type BookmarkListener,type DiscoveryModel,type Props } from './use-discovery'

import { BackButton,cdeAwardId,Empty,filterKeys,programmeRestriction,ReadStatus } from './discovery-common'

import { Comparison,OpportunityList,OpportunityView } from './discovery-opportunities'

import { UniversityVisual } from './discovery-visual'

export const searchLabel = '搜索大学、项目、学科或资助'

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
    params, result: await api(`/catalogue/explore?${params}`, responses.ExploreResponseSchema),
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
    key: matchingPageKey, result: await api(`/catalogue/explore?${matchingPageKey}`, responses.ExploreResponseSchema),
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
                return <article className={styles.exploreListing} key={item.id}>
                  <h2><button type="button" id={`explore-award-${item.id}`} className={styles.titleButton}
                    onClick={event => openOpportunity(id, event.currentTarget, false, item)}><PublicName record={item}/></button></h2>
                  <AwardDestination item={item}/>
                  <ScholarshipSummary context={item} closesOn={item.closes_on}/>
                </article>
              })}
            </div>}
            {page.total > page.limit && <div className={styles.exploreToolbarRow}>
              <button type="button" className="outline-button" disabled={!view.offset}
                onClick={() => goToPage(Math.max(0, view.offset - page.limit))}>{exploreText('Previous results', '上一页结果')}</button>
              <button type="button" className="outline-button" disabled={view.offset + page.limit >= page.total}
                onClick={() => goToPage(view.offset + page.limit)}>{exploreText('Next results', '下一页结果')}</button>
            </div>}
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

export function ScholarshipSheet({active,onClose,children}:{active:boolean;onClose:()=>void;children:ReactNode}) {
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{if(active&&!dialog.current?.open)dialog.current?.showModal()},[active])
  if(!active)return <>{children}</>
  return <dialog ref={dialog} className={styles.scholarshipSheet} aria-label="Scholarship details" onCancel={event=>{event.preventDefault();onClose()}}><button className="outline-button" autoFocus onClick={onClose}>Close scholarship details</button>{children}</dialog>
}

export function ExploreProgrammeLink({programme, hasOpportunity, openOpportunity}: {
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
        <ScholarshipSheet active={selected.kind==='scholarship'} onClose={back}><OpportunityView item={selected} model={model} workspace={workspace} onPrepare={onPrepare} onAsk={onAsk} onOpenAssistant={onOpenAssistant}
          shortlisted={!view.selectedUniversityId} renderDeadlineWatch={renderDeadlineWatch}/></ScholarshipSheet>
      </> : campusPage ? null : location !== 'list' ? (context.data || context.error) && <UnavailableSelection model={model}/>
        : total === 0 && saved.data && schoolSaves.resource.data && !saved.loading && !schoolSaves.resource.loading && !saved.error && !schoolSaves.resource.error
          ? <Empty title={t("还没有收藏")} action={t("去探索大学")} onAction={onExplore}>{t("在探索中收藏感兴趣的大学、项目或资助。")}</Empty>
          : <>
            {total > 0 && <p className={styles.savedCount} aria-live="polite">{saved.error||schoolSaves.resource.error||saved.data===null||schoolSaves.resource.data===null?(en?'Known saved items':'已读取的收藏'):t("已收藏")} {total} {t("项")}</p>}
            {savedEntries.length > 0 && <>
              <CatalogueFiltersPanel model={model} entries={savedEntries} shortlist/>
              <Comparison model={model}/>
              <label className={styles.sortControl}>{t("排序")}<select aria-label={t("收藏排序")} value={deadlineSort ? 'deadline' : 'name'} onChange={event => setDeadlineSort(event.target.value === 'deadline')}><option value="name">{t("项目名称")}</option><option value="deadline">{t("记录的日期（最近在前）")}</option></select></label>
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

export const narrowFilters = '(max-width: 640px)'

export function subscribeFilterWidth(listener: () => void) {
  const media = window.matchMedia(narrowFilters)
  media.addEventListener('change', listener)
  return () => media.removeEventListener('change', listener)
}

export function CatalogueFiltersPanel({model, entries, shortlist = false}: {model: DiscoveryModel; entries: Opportunity[]; shortlist?: boolean}) {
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

export function UniversityCard({university, match, model}: {university: University; match?: ExploreProgramme; model: DiscoveryModel}) {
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

export type MatchingProgrammes = {
  listing: ExploreUniversity | null
  count: number
  pageSize: number
  offset: number
  error: boolean
  paginate: (offset: number) => void
  retry: () => Promise<void>
}

export function UniversityDetail({university, model, matching, active = true, workspace, onPrepare, onOpenAssistant}: {university: UniversityResources; model: DiscoveryModel; matching?: MatchingProgrammes; active?: boolean} & Pick<Props,'workspace'|'onPrepare'|'onOpenAssistant'>) {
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
        <div className={styles.campusHeroBody}>
          <p className={styles.campusLocation}><MapPin aria-hidden size={16}/>{universityLocation(university)}</p>
          <h1 tabIndex={-1} data-catalogue-title>{(currentLanguage() === 'en' ? university.name : university.name_zh || label(university.name))}</h1>
          <UniversityBookmark university={university} name={copy(university.name, university.name_zh || label(university.name))} model={model}/>
          {((currentLanguage() === 'en' ? university.name : university.name_zh || label(university.name))) !== university.name && <details className="academic-originals"><summary>{t("查看外文名称")}</summary><p>{university.name}</p></details>}
        </div>
      </div>
      <div className={styles.campusSummary}>
        {university.coverage_status === 'institution_directory' && <div>
          <p>{university.designations?.map(value => `Project ${value}`).join(' · ')} · {copy('Historical designation', '历史建设项目')}</p>
          <p>{university.coverage_note}</p>
          {directoryGaps}
          {university.official_url && <p><a href={university.official_url} target="_blank" rel="noreferrer">{copy('University website', '大学官网')} <ExternalLink aria-hidden size={14}/></a></p>}
          <details><summary>{copy('Institution sources', '院校来源')}</summary>
            {university.evidence?.map(source => <p key={source.evidence_id}><a href={source.url} target="_blank" rel="noreferrer">{source.excerpt}</a></p>)}
          </details>
          <button ref={prepareButton} type="button" className="outline-button" aria-expanded={preparing} onClick={()=>setPreparing(true)}>{copy('Prepare from an official programme link','从官方项目链接开始准备')}</button>
        </div>}
        {overview}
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
