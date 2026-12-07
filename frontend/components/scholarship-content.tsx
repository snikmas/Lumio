import {contentText, publicHttps, readableLabel, scholarshipCallState, type ContentStatus, type ReviewedValue, type ScholarshipContext, type ScholarshipDetail} from '../lib/catalogue-content'
import {AcademicName} from '@/lib/academic-names'
import {countryLabel} from '@/lib/catalogue'
import styles from './catalogue-content.module.css'

function ReviewedFact({value}: {value: ReviewedValue}) {
  if (value === null) return <>{contentText('Not stated', '未说明')}</>
  if (Array.isArray(value)) return <ul>{value.map((entry, index) => <li key={index}><ReviewedFact value={entry}/></li>)}</ul>
  if (typeof value === 'object') return <dl>{Object.entries(value).map(([key, entry]) => <div key={key}><dt>{readableLabel(key)}</dt><dd><ReviewedFact value={entry}/></dd></div>)}</dl>
  if (typeof value === 'boolean') return <>{value ? contentText('Yes', '是') : contentText('No', '否')}</>
  const url = typeof value === 'string' && publicHttps(value)
  return url ? <a href={url} target="_blank" rel="noreferrer">{url}</a> : <>{value}</>
}

type ContentProps = {detail?: ScholarshipDetail | null; context?: ScholarshipContext; closesOn?: string | null; detailsStatus?: ContentStatus}

/** Listing context survives missing rich details; a listing institution is not a destination. */
export function AwardDestination({item}: {item: {
  university_name?: string | null; listing_country?: string | null; country?: string | null; destination_is_external?: boolean
}}) {
  const listingCountry = item.listing_country ?? (item.destination_is_external ? null : item.country)
  return <>
    {item.destination_is_external && <p>{contentText('External study destination', '校外就读目的地')}: {item.country ? countryLabel(item.country) : contentText('Not verified', '尚未核实')}</p>}
    {(item.university_name || listingCountry) && <p>{contentText('Listed by', '发布院校')}: {item.university_name && <AcademicName value={item.university_name}/>}
      {item.university_name && listingCountry && ' · '}{listingCountry && countryLabel(listingCountry)}</p>}
  </>
}

export function ScholarshipSummary({detail, context, closesOn}: ContentProps) {
  const status = context?.call_status ?? detail?.call_status
  const scope = context?.scope_note ?? detail?.scope_note
  const checked = context?.checked_on ?? detail?.checked_on
  const state = scholarshipCallState(status ?? undefined, closesOn)
  const label = state === 'closed' ? contentText('Closed call', '申请已截止') : state === 'historical' ? contentText('Historical information · not a current open call', '往期资料 · 非当前开放申请') : contentText('Current application round not verified', '当前申请轮次待核实')
  return <div>
    <p><strong>{label}</strong></p>
    {scope && <p>{scope}</p>}
    {status && <p className={styles.note}>{contentText('Source status', '来源状态')}: {readableLabel(status)}</p>}
    {checked && <p className={styles.note}>{contentText('Listing checked', '奖项条目核对日期')}: {checked}</p>}
  </div>
}

export function ScholarshipContent({detail, context, closesOn, detailsStatus}: ContentProps) {
  const facts = Object.entries(detail?.reviewed_facts ?? {}).filter(([key]) => key !== 'call_status')
  const sources = detail ? [...new Map([
    {url: detail.url, checked_on: detail.checked_on},
    {url: detail.source_url, checked_on: detail.checked_on},
    ...detail.provenance.flatMap(source => [{url: source.url, checked_on: source.checked_on}, {url: source.source_url, checked_on: source.checked_on}]),
  ].map(source => [JSON.stringify([source.url, source.checked_on]), source])).values()] : []
  return <div className={styles.scholarship}>
    <ScholarshipSummary detail={detail} context={context} closesOn={closesOn}/>
    {detailsStatus === 'unavailable' && <p role="status">{contentText('Rich award details are temporarily unavailable. Listing context and official sources remain available.', '丰富奖项详情暂时不可用，仍可查看条目背景与官方来源。')}</p>}
    {detail ? <>
      {detail.published_title_years.length > 0 && <p className={styles.note}>{contentText('Published title years', '标题所载年份')}: {detail.published_title_years.join(' / ')}</p>}
      {detail.scope_note !== (context?.scope_note ?? detail.scope_note) && <p>{contentText('Detail source scope', '详情来源范围')}: {detail.scope_note}</p>}
      {detail.call_status !== (context?.call_status ?? detail.call_status) && <p className={styles.note}>{contentText('Detail source status', '详情来源状态')}: {readableLabel(detail.call_status)}</p>}
      {facts.length > 0 ? <details><summary>{contentText('Benefits, eligibility and application details', '资助、资格与申请说明')}</summary>
        <dl className={styles.reviewed}>{facts.map(([key, value]) => <div key={key}><dt>{readableLabel(key)}</dt><dd><ReviewedFact value={value}/></dd></div>)}</dl>
      </details> : <p>{contentText('Benefits and eligibility have not yet been verified. This does not mean no award is available.', '资助与资格尚待核实，不代表没有奖学金。')}</p>}
      <details className={styles.sources}><summary>{contentText('Award sources and checked dates', '奖项来源与核对日期')}</summary>
        {sources.map(source => <p key={JSON.stringify(source)}><a href={source.url} target="_blank" rel="noreferrer">{contentText('Official source', '官方来源')} · {new URL(source.url).hostname}</a> · {contentText('Checked', '核对日期')} {source.checked_on}</p>)}
      </details>
    </> : <p className={styles.note}>{contentText('Award details have not yet been verified. Check the official source for benefits, eligibility and dates; missing details do not mean no funding is available.', '奖项详情尚待核实，请查看官方来源的资助、资格与日期；缺少详情不代表没有资助。')}</p>}
  </div>
}
