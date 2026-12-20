import {ExternalLink} from 'lucide-react'
import {OriginalPublicName, PublicName} from '@/lib/academic-names'
import {t} from '@/lib/language'
import {contentText, scholarshipDetail} from '../lib/catalogue-content'
import type {ExploreScholarship} from '../lib/explore-catalogue'
import {publicName} from '@/lib/public-names'
import {awardSource} from '@/lib/source-bookmarks'
import {SaveSource} from './source-bookmarks'
import {AwardDestination, exchangeOnlyNotice, ScholarshipContent} from './scholarship-content'

/** Shared rich detail surface for scholarship discovery adapters. */
export function DirectoryAwardDetail({item}: {item: ExploreScholarship}) {
  return <article className="opportunity-detail">
    <h1 data-catalogue-title tabIndex={-1}><PublicName record={item}/></h1>
    <OriginalPublicName record={item}/>
    <SaveSource title={publicName(item)} source={awardSource(item)}/>
    <ScholarshipListingContent item={item}/>
  </article>
}

/** Listing facts also accompany indexed awards without replacing their controls. */
export function ScholarshipListingContent({item}: {item: ExploreScholarship}) {
  const detail = item.details && item.url && item.source_url
    ? scholarshipDetail({title: item.title, url: item.url, source_url: item.source_url}, [item.details]) : undefined
  const sources = [...new Set([item.url, item.source_url].filter((url): url is string => Boolean(url)))]
  return <>
    <AwardDestination item={item}/>
    {item.applicant_scope === 'domestic_only' && <p>{t('仅限本地申请者')}</p>}
    {item.applicant_scope === 'uk_home_fee_status' && <p>{t('仅限符合英国本地学费标准的申请者')}</p>}
    {item.applicant_scope === 'exchange_only' && <p><strong>{exchangeOnlyNotice()}</strong></p>}
    {item.closes_on && <p>{contentText('Recorded closing date', '记录的截止日期')} · {item.closes_on}</p>}
    {item.not_expected_for_new_entrants_in && <p>{contentText('Not expected for new entrants in', '预计不面向该批次新生')} {item.not_expected_for_new_entrants_in}</p>}
    <ScholarshipContent detail={detail} context={item} closesOn={item.closes_on} detailsStatus={item.details_status}/>
    {sources.map((url, index) => <p key={url}><a href={url} target="_blank" rel="noreferrer">{index === 0 ? contentText('Official scholarship source', '官方奖学金来源') : contentText('Listing source', '条目来源')} <ExternalLink aria-hidden size={15}/></a></p>)}
  </>
}
