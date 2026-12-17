'use client'

import { currentLanguage,localizedLabels,t } from '../lib/language'

import { catalogueText,intakeLabel } from '../lib/catalogue-display'

import { AcademicName,OriginalAcademicNames,OriginalPublicName,PublicName,useAcademicLabel } from '@/lib/academic-names'

import { publicName } from '@/lib/public-names'

import { useEffect,useRef,type MouseEvent,type ReactNode } from 'react'

import { Bookmark,ExternalLink } from 'lucide-react'

import {
benefitTerms,checkDate,countryLabel,degreeLabels,feeTerms,filterOpportunities,filters,
fundingLabels,nextCatalogueDeadline,
staleDate,unknown,
type Opportunity,
type SavedItem
} from '@/lib/catalogue'

import { universityMedia } from '@/lib/university-media'

import type { ProfileFields } from '@/lib/profile-editor'

import { type Evidence } from '@/lib/workspace-api'

import { PreparationPanel } from './connected-workspace'

import { FundingPreparationPanel } from './funding-preparation-panel'

import { savingAwardNotice, SourceText } from './scholarship-content'
import { ScholarshipListingContent } from './directory-award-detail'

import { indexedScholarshipContext } from '@/lib/catalogue-content'

import styles from './discovery-styles'

import { type DiscoveryModel,type Props } from './use-discovery'

import { UniversityVisual } from './discovery-visual'

import { NoteEditor } from './discovery-notes'

import { cdeAwardId,filterKeys,programmeRestriction,ReadStatus } from './discovery-common'

export type Budget = NonNullable<ProfileFields['budget']>

export type SourcedCatalogue = Opportunity['catalogue'] & {funding_evidence_ids?: string[]; application_evidence_ids?: string[]}

export type CatalogueFee = Opportunity['catalogue']['costs'][number] & {fee_category?: string | null; student_category?: string}

export type LanguageRequirement = Opportunity['catalogue']['requirements'][number] & {evidence_state?: string}

export const budgetPeriods: Record<string, string> = localizedLabels({year: '每年', month: '每月', total: '整个课程'})

export const amountFormat = new Intl.NumberFormat('en', {maximumFractionDigits: 2})

export function OpportunityList({items, model, shortlist = false, campus = false, renderDeadlineWatch}: {items: Opportunity[]; model: DiscoveryModel; shortlist?: boolean; campus?: boolean; renderDeadlineWatch?: Props['renderDeadlineWatch']}) {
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

export function ShortlistSummary({item, saved, renderDeadlineWatch}: {item: Opportunity; saved?: SavedItem; renderDeadlineWatch?: Props['renderDeadlineWatch']}) {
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

export function CollapsibleText({text}: {text: string}) {
  return text.length > 160 ? <details className={styles.conditions}><summary>{text.slice(0, 130)}{t("… · 展开全文")}</summary><p>{text}</p></details> : <p>{text}</p>
}

export function BookmarkButton({item, model, detailed = false}: {item: Opportunity; model: DiscoveryModel; detailed?: boolean}) {
  const saved = Boolean(model.savedItem(item.opportunity_id))
  return <button className="outline-button" aria-pressed={saved} disabled={model.blocked} onClick={() => void model.bookmark(item)}>
    <Bookmark aria-hidden size={16} fill={saved ? 'currentColor' : 'none'}/>{saved ? t("取消收藏") : detailed ? t("收藏这个条目") : currentLanguage() === 'en' ? 'Save' : '收藏'}
  </button>
}

export function CompareButton({item, model}: {item: Opportunity; model: DiscoveryModel}) {
  const selected = model.comparison.selected.includes(item.opportunity_id)
  return <button className={`outline-button ${styles.compareButton}`} aria-pressed={selected} disabled={!selected && model.comparison.full} title={!selected && model.comparison.full ? t("最多对比四项") : undefined} onClick={() => model.comparison.toggle(item.opportunity_id)}>
    {selected ? t("移出对比") : t("加入对比")}
  </button>
}

export function kindLabel(item: Opportunity) {
  return item.kind === 'programme' ? t("学位项目") : t("资助")
}

export function degreeLabel(item: Opportunity) {
  const value = item.target.qualification
  return value ? degreeLabels[value] || value : t(unknown)
}

export function SourceLink({item}: {item: Opportunity}) {
  return <a href={item.target.candidate_url} target="_blank" rel="noreferrer">{item.mode === 'fixture' ? t("查看样例项目链接") : t("查看官方页面")} <ExternalLink aria-hidden size={14}/></a>
}

export function additionalFundingNote(item: Opportunity) {
  const note = item.catalogue.funding_note
  const award = item.scholarship
  if (!note || !award) return note
  const displayed = [...(award.benefits ?? []).map(benefit => benefit.description), award.note].filter(Boolean)
  return displayed.includes(note) || displayed.join(' ') === note ? null : note
}

export function AwardTerms({item, compact = false}: {item: Opportunity; compact?: boolean}) {
  const award = item.scholarship
  if (!award) return <p>{fundingLabels[item.catalogue.funding_state] || t(unknown)}</p>
  return <>
    {!!award.benefits?.length && <ul className={styles.awardList}>{award.benefits.map((benefit, index) => <li key={index}><SourceText value={catalogueText(benefit.description)}/> · {benefitTerms(benefit)}</li>)}</ul>}
    {!!award.conditions?.length && <ul className={styles.awardList}>{award.conditions.map((condition, index) => <li key={index}>{compact ? <CollapsibleText text={catalogueText(condition)}/> : <SourceText value={catalogueText(condition)}/>}</li>)}</ul>}
  </>
}

export function linkedAwards(item: Opportunity, entries: Opportunity[]) {
  return (item.catalogue.funding_ids ?? []).flatMap(id => entries.find(candidate => candidate.opportunity_id === id) ?? [])
}

export function selectedEvidence(item: Opportunity, ids?: string[]) {
  return (item.evidence ?? []).filter(source => ids?.includes(source.evidence_id))
}

export function evidenceTopic(source: Evidence) {
  try {
    const url = new URL(source.url)
    const page = url.pathname.split('/').filter(Boolean).pop()
    return page && /\p{L}/u.test(page) ? page.replaceAll('-', ' ') : url.hostname
  } catch {
    return source.applicable_scope || t("核对记录")
  }
}

export function EvidenceDisclosure({source, label, prominent = false}: {source: Evidence; label?: string; prominent?: boolean}) {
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

export function BudgetComparison({item, resource}: {item: Opportunity; resource: DiscoveryModel['budget']}) {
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

export function tuitionGap(fee: CatalogueFee, budget: Budget) {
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

export function OpportunityView({item, model, workspace, onPrepare, onAsk, onOpenAssistant, shortlisted, renderDeadlineWatch, applicantScope}: Props & {item: Opportunity; model: DiscoveryModel; shortlisted?: boolean; applicantScope?: string | null}) {
  const saved = model.savedItem(item.opportunity_id)
  const capability = model.capability(item)
  const preparing = model.navigation.view.preparing === item.opportunity_id
  const awards = linkedAwards(item, model.entries)
  const catalogue: SourcedCatalogue = item.catalogue
  const fundingNote = additionalFundingNote(item)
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
        {programmePreparation && <button className="primary-button" disabled={model.actionsBlocked || !canPrepare} aria-describedby={!canPrepare ? 'programme-preparation-limit' : undefined} onClick={prepare}>{t("开始准备这个项目")}</button>}
      </div>
      {item.kind === 'scholarship' && <p className="section-description">{savingAwardNotice()}</p>}
      {programmePreparation && !capability?.available && (model.context.error ? <ReadStatus resource={model.context} label={t("准备选项")}/> : <p id="programme-preparation-limit" className="connection-notice">{model.context.loading ? t("正在读取准备选项…") : workspace.connection?.mode === 'fixture' ? (currentLanguage() === 'en' ? 'Programme preparation is available for sample programmes in this demo. The current catalogue programme can still be saved and compared.' : '演示模式仅支持样例项目的申请准备；你仍可收藏和比较当前目录项目。') : t(catalogueText(capability?.reason)) || t("此项目暂不可自动准备。")}</p>)}
      <p className={styles.sourceLine}><SourceLink item={item}/><span>{t("核对日期")} {checkDate(item.catalogue.checked_at)}{staleDate(item.catalogue.checked_at) ? t(" · 请重新核对") : ''}</span></p>
      {item.kind === 'programme' ? <p>{catalogueText(item.catalogue.coverage_note)}</p> : <details><summary>{currentLanguage() === 'en' ? 'Listing scope' : '条目范围'}</summary><p>{catalogueText(item.catalogue.coverage_note)}</p></details>}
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
        {item.kind === 'scholarship' && item.scholarship && <><AwardTerms item={item}/>{item.scholarship.note && <p><SourceText value={catalogueText(item.scholarship.note)}/></p>}</>}
        {scholarshipContext && <ScholarshipListingContent item={scholarshipContext}/>}
        {awards.map(award => <button className="funding-link" key={award.opportunity_id} id={`funding-${item.opportunity_id}-${award.opportunity_id}`} onClick={event => model.navigation.openLinkedAward(award.opportunity_id, event.currentTarget)}><PublicName record={award}/> · {fundingLabels[award.catalogue.funding_state] || t(unknown)}</button>)}
        {fundingNote && <p><SourceText value={catalogueText(fundingNote)}/></p>}
        {fundingSources.map(source => <EvidenceDisclosure key={source.evidence_id} source={source} label={source.mode === 'fixture' ? t("资助样例来源") : t("官方资助参考")} prominent/>)}
        {catalogue.application_method && <>
          <h3>{t("申请方式")}</h3>
          <p><SourceText value={catalogueText(catalogue.application_method)}/></p>
          {applicationSources.map(source => <EvidenceDisclosure key={source.evidence_id} source={source} label={source.mode === 'fixture' ? t("申请样例来源") : t("官方申请参考")} prominent/>)}
        </>}
        <Deadlines item={item}/>
        {saved && renderDeadlineWatch?.(item.opportunity_id)}
      </section>
      {isCdeFunding &&
        <FundingPreparationPanel key={`funding-${item.opportunity_id}`} opportunityId={item.opportunity_id} workspace={workspace} openDetails={preparing}/>}
      {(!!item.unknowns?.length || otherSources.length > 0) && <details>
        <summary>{t("来源与待核实信息")}</summary>
        {!!item.unknowns?.length && <ul>{item.unknowns.map((value, index) => <li key={index}>{catalogueText(value)}</li>)}</ul>}
        {otherSources.map(source => <EvidenceDisclosure key={source.evidence_id} source={source}/>)}
      </details>}
      {saved && <NoteEditor key={`note-${saved.opportunity_id}`} item={saved} blocked={model.blocked} onSave={(value, revision) => model.note(saved, value, revision)}/>}
    </article>
    <Comparison model={model}/>
    {programmePreparation && <>
      {preparing && capability?.available && <div ref={preparation} tabIndex={-1}>
        <PreparationPanel key={item.opportunity_id} workspace={workspace} openApplication={onPrepare} onOpenAssistant={onOpenAssistant} preset={{source_url: item.target.candidate_url, intake: capability.intake || '', intake_note: capability.intake_note, opportunity_id: item.opportunity_id}}/>
      </div>}
    </>}
  </>
}

export function DeadlineScope({scope}: {scope?: string | null}) {
  if (!scope) return null
  const scopeNote = 'UCAS is outside this 985/211 institution set.'
  const internalNote = scope.endsWith(scopeNote)
  const visible = internalNote ? scope.slice(0, -scopeNote.length).trim() : scope
  return <>
    {visible && <p><SourceText value={catalogueText(visible)}/></p>}
    {internalNote && <details>
      <summary>{currentLanguage() === 'en' ? 'Catalogue coverage' : '目录覆盖范围'}</summary>
      <p>{currentLanguage() === 'en' ? scopeNote : '本目录所列 985/211 院校不包括中国科学院大学。'}</p>
    </details>}
  </>
}

export function Deadlines({item}: {item: Opportunity}) {
  const next = nextCatalogueDeadline(item)
  if (!item.catalogue.deadlines?.length) return <p>{t("截止日期")} {catalogueText(item.catalogue.deadline) || t(unknown)}</p>
  return <div className="sourced-deadlines">
    <h3>{t("日期与适用范围")}</h3>
    {next && (item.catalogue.deadlines.length > 1 || (next.date && next.date < new Date().toISOString().slice(0, 10))) && <p className={styles.nextDate}>{t("下一记录日期 ·")} {next.date} · {catalogueText(next.label)}{next.date! < new Date().toISOString().slice(0, 10) && t(" · 已过记录日期，需复核")}</p>}
    {item.catalogue.deadlines.map((deadline, index) => <article key={index}>
      <h4>{catalogueText(deadline.label)}</h4>
      <p><strong>{deadline.date || t("完整日期待核实")}</strong>{deadline.time ? ` · ${deadline.time}` : t(" · 具体时间未提供")}{deadline.timezone ? ` · ${deadline.timezone}` : t(" · 时区未提供")}</p>
      <DeadlineScope scope={deadline.applicable_scope}/>
      <details><summary>{t("查看日期原文与来源")}</summary><p>{deadline.source_text}</p>
        {selectedEvidence(item, deadline.evidence_ids).map(evidence => <a key={evidence.evidence_id} href={evidence.url} target="_blank" rel="noreferrer">{evidence.mode === 'fixture' ? t("样例日期来源") : t("官方日期来源")}</a>)}
      </details>
    </article>)}
  </div>
}

export function LanguageComparison({item}: {item: Opportunity}) {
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

export function AwardComparison({item, model}: {item: Opportunity; model: DiscoveryModel}) {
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

export const comparisonRows: {label: string; value: (item: Opportunity, model: DiscoveryModel) => ReactNode}[] = [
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

export function Comparison({model}: {model: DiscoveryModel}) {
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
