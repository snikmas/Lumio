'use client'

import {useCallback, useState} from 'react'
import {useCatalogueRead} from '@/lib/use-catalogue'
import {currentLanguage, localizedLabels, t} from '@/lib/language'
import {PublicName, OriginalPublicName} from '@/lib/academic-names'
import {publicName, publicNameSearch} from '@/lib/public-names'
import {directoryOpportunity, type Opportunity} from '@/lib/catalogue'
import {api} from '@/lib/workspace-api'
import type {ExploreScholarship} from '../lib/explore-catalogue'
import {contentText, scholarshipDetail, type ContentStatus, type ScholarshipContext, type ScholarshipDetail} from '../lib/catalogue-content'
import {AwardDestination, ScholarshipContent} from './scholarship-content'
import styles from './university-programme-directory.module.css'

type Directory = {
  checked_on: string | null
  details?: ScholarshipDetail[]
  details_status?: ContentStatus
  sources: {url: string; coverage: 'partial' | 'complete' | 'blocked'; note: string}[]
  awards: (ScholarshipContext & {
    title: string
    title_en?: string | null
    title_zh?: string | null
    url: string
    source_url: string
    applicant_scope?: 'domestic_only' | 'uk_home_fee_status' | null
    not_expected_for_new_entrants_in?: string | null
    closes_on?: string | null
  })[]
}
const coverage = localizedLabels({partial: '部分收录', complete: '已收齐此来源所列奖项', blocked: '未能完整读取'})
const pageSize = 25

type Props = {universityId: string; opportunities: Opportunity[]; onOpen: (id: string, opener: HTMLElement, award: ExploreScholarship) => void}

export function UniversityScholarshipDirectory(props: Props) {
  return <ScholarshipDirectoryRead key={props.universityId} {...props}/>
}

function ScholarshipDirectoryRead({universityId, opportunities, onOpen}: Props) {
  const read = useCallback(() => api<Directory>(`/catalogue/universities/${universityId}/scholarship-directory`), [universityId])
  const {data, loading, error, load} = useCatalogueRead(read)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const terms = query.trim().normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean)
  const collator = new Intl.Collator(currentLanguage(), {sensitivity: 'base', numeric: true})
  const matches = data?.awards.map(award => {
    const opportunity = directoryOpportunity(opportunities, award.title, award.url)
    return {...award, opportunity, title_en: award.title_en || opportunity?.name_en, title_zh: award.title_zh || opportunity?.name_zh}
  }).filter(award => terms.every(term => publicNameSearch(award).includes(term)))
    .sort((a, b) => collator.compare(publicName(a), publicName(b))) ?? []

  return <section aria-labelledby="scholarships-title" className={styles.directory}>
    <h2 id="scholarships-title" tabIndex={-1} className="section-title">{t('奖学金目录')}</h2>
    {error && <div role="alert" className="connection-notice"><p>{t('暂时无法读取奖学金目录。')}</p>
      <button className="outline-button" onClick={() => void load()}>{t('重试')}</button></div>}
    {loading && !data && <p role="status">{t('正在读取奖学金…')}</p>}
    {data && <>
      {data.details_status === 'unavailable' && <div role="alert" className="connection-notice">
        <p>{contentText('Award details could not be loaded. The directory and official sources remain available.', '暂时无法读取奖项详情，仍可查看目录和官方来源。')}</p>
        <button type="button" className="outline-button" onClick={() => void load()}>{t('重试')}</button>
      </div>}
      {!data.awards.length && <p className={styles.note}>{t('此目录暂无已核实名称的奖学金。')}</p>}
      {data.sources.length > 0 && <details className={styles.sourcePanel}><summary>{t('奖学金来源与收录范围 · {0}', data.checked_on ?? '')}</summary>
        <ul>{data.sources.map(source => <li key={source.url}>
          <a href={source.url} target="_blank" rel="noreferrer">{new URL(source.url).hostname}</a> · {coverage[source.coverage]}
          <p>{source.note}</p>
        </li>)}</ul>
      </details>}
      {data.awards.length > 0 && <>
        <div className={styles.filters}><div><label htmlFor="scholarship-query">{t('搜索本校奖学金')}</label>
          <input id="scholarship-query" type="search" value={query} onChange={event => {setQuery(event.target.value); setLimit(pageSize)}}/>
        </div></div>
        <p className={styles.note} role="status">{t('显示 {0} 项，共 {1} 项匹配', Math.min(limit, matches.length), matches.length)}</p>
        <ul>{matches.slice(0, limit).map((award, index) => {
          const opportunity = award.opportunity
          return <li key={award.url + ' ' + award.title}>
            {opportunity ? <button type="button" id={`award-directory-${index}-${opportunity.opportunity_id}`} className="outline-button" onClick={event => onOpen(opportunity.opportunity_id, event.currentTarget, {
              ...award, id: opportunity.opportunity_id, university_id: universityId, university_name: null,
              opportunity_id: opportunity.opportunity_id, country: award.destination_is_external ? award.destination_country ?? null : opportunity.target.country,
              applicant_scope: award.applicant_scope ?? null, not_expected_for_new_entrants_in: award.not_expected_for_new_entrants_in ?? null,
              closes_on: award.closes_on ?? null, checked_on: award.checked_on ?? data.checked_on,
              details: scholarshipDetail(award, data.details), details_status: data.details_status,
            })}><PublicName record={award}/></button> : <a href={award.url} target="_blank" rel="noreferrer"><PublicName record={award}/></a>}
            <OriginalPublicName record={award}/>
            {award.applicant_scope === 'domestic_only' && <p><strong>{t('仅限本地申请者')}</strong></p>}
            {award.applicant_scope === 'uk_home_fee_status' && <p><strong>{t('仅限符合英国本地学费标准的申请者')}</strong></p>}
            {award.not_expected_for_new_entrants_in && <p>{t('校方预计 {0} 学年不向新生提供此奖项。', award.not_expected_for_new_entrants_in)}</p>}
            {award.closes_on && <p>{contentText('Recorded deadline', '已记录截止日期')}: {award.closes_on}</p>}
            {award.destination_is_external && <AwardDestination item={{country: award.destination_country, destination_is_external: true}}/>}
            <ScholarshipContent detail={scholarshipDetail(award, data.details)} context={award} closesOn={award.closes_on}/>
            <p><a href={award.url} target="_blank" rel="noreferrer">{contentText('Award page', '奖项页面')}</a>
              {award.source_url !== award.url && <> · <a href={award.source_url} target="_blank" rel="noreferrer">{contentText('Listing source', '条目来源')}</a></>}
              {!award.checked_on && data.checked_on && ` · ${contentText('Directory checked', '目录核对日期')} ${data.checked_on}`}</p>
          </li>
        })}</ul>
        {limit < matches.length && <button className="outline-button" onClick={() => setLimit(limit + pageSize)}>{t('显示更多奖学金')}</button>}
      </>}
    </>}
  </section>
}
