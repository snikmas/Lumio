import {cataloguePassed, type SourceDate} from './catalogue-clock.ts'
import type * as responses from './response-schemas'
import {currentLanguage} from './language.ts'
import type {Opportunity} from './catalogue'
import type {ExploreScholarship} from './explore-catalogue'

export const contentText = (english: string, chinese: string) => currentLanguage() === 'en' ? english : chinese

export type ContentStatus = responses.ResponseOf<typeof responses.ContentStatusSchema>
export type ProfileField = responses.ResponseOf<typeof responses.ProfileFieldSchema>
export type ProfileSource = responses.ResponseOf<typeof responses.ProfileSourceSchema>
export type ProfileFact = responses.ResponseOf<typeof responses.ProfileFactSchema>

export type CampusPhoto = responses.ResponseOf<typeof responses.CampusPhotoSchema>
export type RemotePhoto = responses.ResponseOf<typeof responses.RemotePhotoSchema>
export type UniversityEnrichment = responses.ResponseOf<typeof responses.UniversityEnrichmentSchema>
export type UniversityContentDetail = responses.ResponseOf<typeof responses.UniversityContentDetailSchema>

export function licensedPhotos(enrichment?: UniversityEnrichment | null): CampusPhoto[] {
  return enrichment?.photos.filter((photo): photo is CampusPhoto => photo.storage === 'local' && photo.status === 'ready' && photo.rights_status === 'reusable_licensed' && /^\/universities\/gallery\/[\w-]+\/[\w.-]+\.(jpg|png)$/.test(photo.local_path)) ?? []
}

export type ReviewedValue = responses.ResponseOf<typeof responses.ReviewedValueSchema>
export type ScholarshipContext = responses.ResponseOf<typeof responses.ScholarshipContextSchema>
export type ScholarshipDetail = responses.ResponseOf<typeof responses.ScholarshipDetailSchema>
export type AwardIdentity = {title: string; url: string; source_url: string}

/** The API scopes details to the requested university; never join by title alone. */
export function scholarshipDetail(award: AwardIdentity, details: ScholarshipDetail[] = []) {
  const matches = details.filter(detail => detail.title === award.title && detail.url === award.url && detail.source_url === award.source_url)
  return matches.length === 1 ? matches[0] : undefined
}

/** Retain a clicked listing only for its indexed award, institution and official page. */
export function indexedScholarshipContext(item: Opportunity, listing?: ExploreScholarship | null) {
  const name = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
  return listing && item.kind === 'scholarship' && listing.opportunity_id === item.opportunity_id &&
    listing.university_id === item.university_id && name(listing.title) === name(item.name) &&
    listing.url?.replace(/\/+$/, '') === item.target.candidate_url.replace(/\/+$/, '') ? listing : undefined
}

export function readableLabel(value: string) {
  const text = value.replaceAll('_', ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function scholarshipCallState(status?: string, closesOn?: string | null, when: Date | string = new Date(),
  clock?: Pick<SourceDate, 'time' | 'timezone'>): 'historical' | 'closed' | 'unverified' {
  if (status?.includes('historical') || status?.includes('legacy')) return 'historical'
  if (status?.includes('closed') || (closesOn && /^\d{4}-\d{2}-\d{2}$/.test(closesOn) &&
    cataloguePassed({date: closesOn, time: clock?.time ?? null, timezone: clock?.timezone ?? null}, when))) return 'closed'
  // A dated guide, annual window or published call is not proof the round is open now.
  return 'unverified'
}

export function publicHttps(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? value : undefined
  } catch { return undefined }
}
