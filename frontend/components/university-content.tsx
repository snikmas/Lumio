'use client'

import * as responses from '@/lib/response-schemas'
import {useCallback, useState, type ReactNode} from 'react'
import {useCatalogueRead} from '../lib/use-catalogue'
import {api} from '../lib/workspace-api'
import {contentText, licensedPhotos, publicHttps, type CampusPhoto, type ProfileFact, type ProfileField, type UniversityEnrichment} from '../lib/catalogue-content'
import styles from './catalogue-content.module.css'

const labels: Record<ProfileField, [string, string]> = {
  description: ['Overview', '学校简介'], institution_type: ['Institution type', '学校类型'], founded_year: ['Founding year', '创立年份'], address: ['Address', '地址'],
  campus_overview: ['Campus', '校园'], student_life_overview: ['Student life', '学生生活'], official_website: ['University website', '大学官网'],
  admissions_url: ['Admissions', '招生'], about_url: ['About the university', '关于学校'], campus_url: ['Campus information', '校园信息'], contact_url: ['Contact', '联系方式'], student_life_url: ['Student life information', '学生生活信息'],
}
const fieldOrder = Object.keys(labels)
const unresolvedWebsiteGaps = new Set([
  'Homepage verification was unavailable; identity is sourced from the Ministry list. No verified university website link is supplied.',
  'Homepage verification was unavailable; identity is sourced from the Ministry list. No verified official website link is supplied.',
])

function PhotoCredit({photo}: {photo: CampusPhoto}) {
  return <details className={styles.credit}><summary>
    <span className={styles.creditLabel}>{contentText('Photo credit and licence', '照片署名与许可')}</span>
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7v1"/></svg>
  </summary>
    <div className={styles.creditBody}>
      <p>{photo.author} · <a href={photo.source_page} target="_blank" rel="noreferrer">{contentText('Photo source', '照片来源')}</a> · <a href={photo.license_url} target="_blank" rel="noreferrer">{photo.license}</a></p>
      <p>{photo.local_edits}</p><small>{contentText('Checked', '核对日期')} {photo.checked_at.slice(0, 10)}</small>
    </div>
  </details>
}

function Photo({photo, hero = false, fallback}: {photo: CampusPhoto; hero?: boolean; fallback?: ReactNode}) {
  const [failed, setFailed] = useState(false)
  if (failed && fallback) return <>{fallback}</>
  return <figure className={hero ? styles.hero : styles.photo}>
    {failed ? <p role="status">{contentText('Photo unavailable. Open photo credit and licence for source details.', '照片暂不可用，请打开照片署名与许可查看来源。')}</p>
      : <img src={photo.local_path} alt={photo.alt} loading={hero ? 'eager' : 'lazy'} onError={() => setFailed(true)}/>}
    <figcaption><PhotoCredit photo={photo}/></figcaption>
  </figure>
}

function Fact({fact, enrichment}: {fact: ProfileFact; enrichment: UniversityEnrichment}) {
  const title = contentText(...labels[fact.field])
  const url = (fact.field.endsWith('_url') || fact.field === 'official_website') && publicHttps(String(fact.value))
  const keys = [fact.source_key, ...(fact.additional_source_keys ?? [])]
  const sources = enrichment.sources.filter(source => keys.includes(source.key) && source.status === 'retrieved')
  return <div className={styles.fact}>
    <dt>{title}</dt><dd>{url ? <a href={url} target="_blank" rel="noreferrer">{title}</a> : <p>{fact.value}</p>}
      {fact.scope && <p className={styles.note}>{fact.scope}</p>}
      <details className={styles.sources}><summary>{contentText('Sources and checked dates', '来源与核对日期')}</summary>
        {sources.map(source => <p key={source.key}><a href={source.url} target="_blank" rel="noreferrer">{source.kind === 'reference' ? contentText('Wikipedia / Wikidata reference', '维基百科 / Wikidata 参考资料') : contentText('Institution source', '院校来源')} · {new URL(source.url).hostname}</a> · {contentText('Checked', '核对日期')} {source.checked_at.slice(0, 10)}</p>)}
      </details>
    </dd>
  </div>
}

export function UniversityOverview({enrichment, heroPhotoId}: {enrichment: UniversityEnrichment; heroPhotoId?: string}) {
  const photos = licensedPhotos(enrichment).filter(photo => photo.id !== heroPhotoId)
  const references = enrichment.photos.filter(photo => photo.storage === 'remote_reference')
  const facts = [...enrichment.facts].sort((left, right) => fieldOrder.indexOf(left.field) - fieldOrder.indexOf(right.field))
  return <section className={styles.content} aria-label={contentText('University overview', '大学概况')}>
    <h2 className="section-title">{contentText('About the university', '关于学校')}</h2>
    <p className={styles.note}>{contentText('This profile covers the facts checked below, not every aspect of the university. Source text is kept in its original language.', '此简介仅涵盖下方已核对的资料，并非学校的全部信息。来源文字保留原语言。')}</p>
    {facts.length ? <dl className={styles.facts}>{facts.map(fact => <Fact key={fact.field} fact={fact} enrichment={enrichment}/>)}</dl>
      : <p>{contentText('Profile details have not yet been checked. Visit the university’s official pages for more information.', '学校简介资料尚待核对，请查看大学官方页面。')}</p>}
    {(photos.length > 0 || references.length > 0) && <section aria-label={contentText('Campus photos', '校园照片')}>
      <h3>{contentText('Campus photos', '校园照片')}</h3>
      {photos.length > 0 && <div className={styles.gallery}>{photos.map(photo => <Photo key={photo.id} photo={photo}/>)}</div>}
      {references.map(photo => <p key={photo.id}><a href={photo.source_page} target="_blank" rel="noreferrer">{contentText('Official photo source', '官方照片来源')} · {photo.alt || photo.title}</a><br/><small>{photo.rights_note} · {contentText('Checked', '核对日期')} {photo.checked_at.slice(0, 10)}</small></p>)}
    </section>}
  </section>
}

export type CampusContent = {
  hero: ReactNode
  overview: ReactNode
  status: ReactNode
  details: ReactNode
  directoryGaps: ReactNode
  enrichment?: UniversityEnrichment | null
  photos: CampusPhoto[]
  index: number
  select: (index: number) => void
}

type ContentProps = {
  universityId: string
  fallbackHero: ReactNode
  directoryGaps?: string[]
  children: (content: CampusContent) => ReactNode
}

/** Key the read and photo state here, even when a host retains its detail component. */
export function UniversityContent(props: ContentProps) {
  return <UniversityContentRead key={props.universityId} {...props}/>
}

function UniversityContentRead({universityId, fallbackHero, directoryGaps, children}: ContentProps) {
  const read = useCallback(async () => {
    const detail = await api(`/catalogue/universities/${encodeURIComponent(universityId)}`, responses.UniversityContentDetailSchema)
    if (detail.university_id !== universityId) throw new Error('University detail identity mismatch')
    return detail
  }, [universityId])
  const {data, error, loading, load} = useCatalogueRead(read)
  const enrichment = data?.enrichment
  const [selected, setSelected] = useState<string>()
  const photos = licensedPhotos(enrichment)
  const index = Math.max(0, photos.findIndex(photo => photo.id === selected))
  const photo = photos[index]
  const hasSourcedWebsite = enrichment?.facts.some(fact => fact.field === 'official_website' && publicHttps(String(fact.value)) &&
    enrichment.sources.some(source => source.kind === 'official' && source.status === 'retrieved' &&
      (source.key === fact.source_key || fact.additional_source_keys?.includes(source.key))))
  const gaps = directoryGaps?.map(gap => <p key={gap}>{hasSourcedWebsite && unresolvedWebsiteGaps.has(gap) ? 'Identity is sourced from the Ministry list.' : gap}</p>)
  const unavailable = error || data?.enrichment_status === 'unavailable'
  const status = <>
    {unavailable && <div className="connection-notice" role="alert"><p>{contentText('University background and photos could not be refreshed. Programmes and scholarships are still available.', '暂时无法更新学校背景与照片，仍可浏览项目和奖学金。')}</p><button type="button" className="outline-button" onClick={() => void load()}>{contentText('Retry university information', '重试学校信息')}</button></div>}
    {!data && loading && <p role="status">{contentText('Loading university background and photos…', '正在读取学校背景与照片…')}</p>}
  </>
  const details = enrichment ? <UniversityOverview enrichment={enrichment} heroPhotoId={photo?.id}/>
      : data && !unavailable && <p className={styles.note}>{contentText('University background and photos have not yet been added. Use the official links and the programme and scholarship listings.', '学校简介尚未收录，请查看官方链接及项目和奖学金。')}</p>
  return children({
    hero: photo ? <Photo key={photo.id} photo={photo} hero fallback={fallbackHero}/> : fallbackHero,
    overview: <>{status}{details}</>, status, details, directoryGaps: gaps,
    enrichment, photos, index, select: next => setSelected(photos[next]?.id),
  })
}
