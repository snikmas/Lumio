'use client'

import {z} from 'zod/v4'
import {engineeringProjectSource, requiresPhdProject} from '@/lib/programme-references'
import {contentText, publicHttps, readableLabel, scholarshipCallState, type ContentStatus, type ReviewedValue, type ScholarshipContext, type ScholarshipDetail} from '../lib/catalogue-content'
import {scholarshipScopeCopy, scholarshipSourceState} from '../lib/scholarship-copy'
import {AcademicName} from '@/lib/academic-names'
import {currentLanguage} from '@/lib/language'
import {useChineseText} from '@/lib/chinese-display'
import {useState} from 'react'
import {countryLabel} from '@/lib/catalogue'
import styles from './catalogue-content.module.css'


export function savingAwardNotice() {
  return contentText('Saving an award doesn’t confirm eligibility or start an application.', '收藏不代表符合申请资格，也不会创建申请。')
}

export function exchangeOnlyNotice() {
  return contentText('Only for incoming non-degree exchange or visiting students.', '仅限来校参加非学历交流或访学的学生。')
}

const factLabels: Record<string, string> = {
  application_open: '开放申请日期', application_deadline: '申请截止日期',
  application_open_iso: '开放申请日期', application_deadline_iso: '申请截止日期',
  eligibility: '申请资格', nationality: '国籍要求', age: '年龄要求', requirements: '申请要求', route: '申请途径',
  routes: '申请途径', applicant_scope: '申请人范围', excluded_applicants: '不适用申请人', benefit: '资助内容',
  benefits: '资助内容', amount: '金额', currency: '币种', period: '周期', caveat: '限制说明', scope: '适用范围',
  application_route: '申请途径', application_window: '申请时间', amount_caveat: '金额限制', published_terms: '公布条款',
  programme_url: '项目官网', cycle: '申请批次', calendar_section_owner: '来源章节', renewal: '续期要求', deadline: '截止日期',
}

function factLabel(key: string) {
  return currentLanguage() === 'en' ? readableLabel(key) : factLabels[key] ?? '来源字段：' + readableLabel(key)
}

export function SourceText({value, chinese}: {value: string; chinese?: string}) {
  const translate = useChineseText()
  const [expanded, setExpanded] = useState(false)
  const text = currentLanguage() !== 'en' && chinese ? chinese : translate(value)
  if (currentLanguage() === 'en' || (text === value && !/[a-z]{3}/i.test(value))) return <>{text}</>
  return <>
    <span>{text === value ? '译文暂未提供，请查看原文核实。' : text}</span>
    <button type="button" className="translation-original" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起来源原文' : '查看来源原文'}</button>
    {expanded && <span lang="en"> {value}</span>}
  </>
}

function SourceScope({scope}: {scope: string}) {
  return scholarshipScopeCopy(scope) ?? <SourceText value={scope}/>
}

const publishedDate = new Intl.DateTimeFormat('en-GB', {dateStyle: 'long', timeZone: 'UTC'})

const programmeScope = z.strictObject({
  programme: z.string(), qualification: z.literal('bachelor'), intake: z.string(),
  teaching_language: z.string(), programme_url: z.url({protocol: /^https$/}),
})

function reviewedFacts(detail: ScholarshipDetail | null | undefined, scope: string | null | undefined) {
  const facts = {...detail?.reviewed_facts}
  delete facts.call_status
  const course = programmeScope.safeParse(facts.scope)
  if (course.success && typeof facts.scope_note_zh === 'string') {
    // Both languages already describe the programme, intake and audience in the scope note.
    facts.programme_url = course.data.programme_url
    delete facts.scope
  }
  delete facts.scope_note_zh
  for (const key of ['requirements', 'published_terms', 'benefit']) {
    if (typeof facts[key] === 'string') delete facts[key + '_zh']
  }
  if (facts.scope === scope || facts.scope === detail?.scope_note) delete facts.scope
  else if (typeof facts.scope === 'string') facts.scope = scholarshipScopeCopy(facts.scope) ?? facts.scope
  for (const field of ['application_open', 'application_deadline']) {
    const iso = facts[field + '_iso']
    if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) continue
    const date = Date.parse(iso)
    if (facts[field] && (!Number.isFinite(date) || publishedDate.format(date) !== facts[field])) continue
    if (currentLanguage() !== 'en' || !facts[field]) facts[field] = iso
    delete facts[field + '_iso']
  }
  return Object.entries(facts)
}

function ReviewedFact({value, chinese}: {value: ReviewedValue; chinese?: ReviewedValue}) {
  if (value === null) return <>{contentText('Not stated', '未说明')}</>
  if (Array.isArray(value)) return <ul>{value.map((entry, index) => <li key={index}><ReviewedFact value={entry}/></li>)}</ul>
  if (typeof value === 'object') return <dl>{Object.entries(value).map(([key, entry]) => <div key={key}><dt>{factLabel(key)}</dt><dd><ReviewedFact value={entry}/></dd></div>)}</dl>
  if (typeof value === 'boolean') return <>{value ? contentText('Yes', '是') : contentText('No', '否')}</>
  const url = typeof value === 'string' && publicHttps(value)
  return url ? <a href={url} target="_blank" rel="noreferrer">{url}</a> : typeof value === 'string' ? <SourceText value={value} chinese={typeof chinese === 'string' ? chinese : undefined}/> : <>{value}</>
}

type ContentProps = {detail?: ScholarshipDetail | null; context?: ScholarshipContext & {url?:string | null}; closesOn?: string | null; detailsStatus?: ContentStatus}

/** Listing context survives missing rich details; a listing institution is not a destination. */
export function AwardDestination({item, countryClassName}: {countryClassName?: string; item: {
  university_name?: string | null; listing_country?: string | null; country?: string | null; destination_is_external?: boolean
}}) {
  const listingCountry = item.listing_country ?? (item.destination_is_external ? null : item.country)
  return <>
    {item.destination_is_external && <p>{contentText('External study destination', '校外就读目的地')}: {item.country ? <span className={countryClassName}>{countryLabel(item.country)}</span> : contentText('Not verified', '尚未核实')}</p>}
    {(item.university_name || listingCountry) && <p>{contentText('Listed by', '发布院校')}: {item.university_name && <AcademicName value={item.university_name}/>}
      {item.university_name && listingCountry && ' · '}{listingCountry && <span className={countryClassName}>{countryLabel(listingCountry)}</span>}</p>}
  </>
}

export function ScholarshipSummary({detail, context, closesOn}: ContentProps) {
  const status = context?.call_status ?? detail?.call_status
  const scope = context?.scope_note ?? detail?.scope_note
  const checked = context?.checked_on ?? detail?.checked_on
  const state = scholarshipCallState(status ?? undefined, closesOn)
  const scopeText = scope && scholarshipScopeCopy(scope)
  const translated = detail && scope === detail.scope_note ? detail.reviewed_facts.scope_note_zh : null
  const label = state === 'closed' ? contentText('Closed call', '申请已截止') : state === 'historical' ? contentText('Historical information · not a current open call', '往期资料 · 非当前开放申请') : contentText('Current application round not verified', '当前申请轮次待核实')
  return <div>
    {status !== 'published_deadline_not_passed_open_status_not_independently_confirmed' &&
      <p><strong>{label}</strong></p>}
    {scopeText ? <p>{scopeText}</p> : scope && (/agent source-reader|985\/211|positive funding-detail|calendar contents hierarchy/i.test(scope)
      ? <details><summary>{contentText('Source scope', '来源范围')}</summary><p><SourceText value={scope}/></p></details>
      : <p><SourceText value={scope} chinese={typeof translated === 'string' ? translated : undefined}/></p>)}
    {status && <p className={styles.note}>{contentText('Source status', '来源状态')}: {scholarshipSourceState(status, state === 'closed')}</p>}
    {checked && <p className={styles.note}>{contentText('Listing checked', '奖项条目核对日期')}: {checked}</p>}
  </div>
}

export function ScholarshipContent({detail, context, closesOn, detailsStatus}: ContentProps) {
  const scope = context?.scope_note ?? detail?.scope_note
  const facts = reviewedFacts(detail, scope)
  const prominent = facts.filter(([key]) => /^(eligibility|nationality|age|requirements|route|applicant_scope|excluded_applicants)$/.test(key))
  const remaining = facts.filter(([key]) => !prominent.some(([primary]) => primary === key))
  const datesOnly = facts.length > 0 && facts.every(([key]) => /^application_(open|deadline)(_iso)?$/.test(key))
  const sources = detail ? [...new Map([
    {url: detail.url, checked_on: detail.checked_on},
    {url: detail.source_url, checked_on: detail.checked_on},
    ...detail.provenance.flatMap(source => [{url: source.url, checked_on: source.checked_on}, {url: source.source_url, checked_on: source.checked_on}]),
  ].map(source => [JSON.stringify([source.url, source.checked_on]), source])).values()] : []
  const projectOnly = requiresPhdProject(context?.url ?? detail?.url)
  return <div className={styles.scholarship}>
    <ScholarshipSummary detail={detail} context={context} closesOn={closesOn}/>
    {projectOnly && <p>
      <strong>{contentText('Only for eligible PhD projects. Taught master’s courses are excluded.', '仅限符合条件的博士研究项目，授课型硕士不适用。')}</strong>{' '}
      <a href={engineeringProjectSource} target="_blank" rel="noreferrer">
        {contentText('Project eligibility', '项目资格要求')} ↗
      </a> · {contentText('Checked', '核对日期')} 2026-12-20
    </p>}
    {detail ? <>
      {detail.published_title_years.length > 0 && <p className={styles.note}>{contentText('Published title years', '标题所载年份')}: {detail.published_title_years.join(' / ')}</p>}
      {detail.scope_note !== (context?.scope_note ?? detail.scope_note) && <p>{contentText('Detail source scope', '详情来源范围')}: <SourceScope scope={detail.scope_note}/></p>}
      {detail.call_status !== (context?.call_status ?? detail.call_status) && <p className={styles.note}>{contentText('Detail source status', '详情来源状态')}: {scholarshipSourceState(detail.call_status, scholarshipCallState(detail.call_status, closesOn) === 'closed')}</p>}
      {prominent.length > 0 && <dl className={styles.reviewed}>{prominent.map(([key, value]) => <div key={key}><dt>{factLabel(key)}</dt><dd><ReviewedFact value={value} chinese={detail.reviewed_facts[key + '_zh']}/></dd></div>)}</dl>}
      {remaining.length > 0 ? <details><summary>{datesOnly ? contentText('Application dates', '申请日期')
        : contentText('Benefits, eligibility and application details', '资助、资格与申请说明')}</summary>
        <dl className={styles.reviewed}>{remaining.map(([key, value]) => <div key={key}><dt>{factLabel(key)}</dt><dd><ReviewedFact value={value} chinese={detail.reviewed_facts[key + '_zh']}/></dd></div>)}</dl>
      </details> : !prominent.length && <p>{contentText('Benefits and eligibility have not yet been verified. This does not mean no award is available.', '资助与资格尚待核实，不代表没有奖学金。')}</p>}
      <details className={styles.sources}><summary>{contentText('Award sources and checked dates', '奖项来源与核对日期')}</summary>
        {sources.map(source => <p key={JSON.stringify(source)}><a href={source.url} target="_blank" rel="noreferrer">{contentText('Official source', '官方来源')} · {new URL(source.url).hostname}</a> · {contentText('Checked', '核对日期')} {source.checked_on}</p>)}
      </details>
    </> : <p className={styles.note} role="status">
      {detailsStatus === 'unavailable'
        ? contentText('Award details temporarily unavailable.', '奖学金详情暂时无法加载。')
        : !projectOnly && contentText('Award details unverified.', '奖学金详情待核实。')}
      {' '}{projectOnly ? contentText('Check the project listing for funding amounts and dates.', '请在博士项目页面核实资助金额和日期。')
        : contentText('Funding may still be available. Check benefits, eligibility and dates at the official source.', '仍可能有资助，请在官网核实资助内容、资格和日期。')}
    </p>}
  </div>
}
