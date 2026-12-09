import {currentLanguage} from './language.ts'
import type {Opportunity} from './catalogue'
import type {ExploreScholarship} from './explore-catalogue'

export const contentText = (english: string, chinese: string) => currentLanguage() === 'en' ? english : chinese

export type ContentStatus = 'available' | 'not_indexed' | 'unavailable'
export type ProfileField = 'description' | 'institution_type' | 'founded_year' | 'address' | 'campus_overview' | 'student_life_overview' | 'official_website' | 'admissions_url' | 'about_url' | 'campus_url' | 'contact_url' | 'student_life_url'
export type ProfileSource = {key: string; url: string; kind: 'official' | 'reference' | 'commons_search'; status: 'retrieved' | 'blocked'; checked_at: string}
export type ProfileFact = {field: ProfileField; value: string | number; source_key: string; additional_source_keys?: string[]; scope?: string | null}
type PhotoReference = {id: string; title: string; alt: string; author: string; source_page: string; checked_at: string}
export type CampusPhoto = PhotoReference & {storage: 'local'; status: 'ready'; rights_status: 'reusable_licensed'; local_path: string; license: string; license_url: string; local_edits: string}
export type RemotePhoto = PhotoReference & {storage: 'remote_reference'; status: 'remote_reference'; rights_status: 'unknown' | 'all_rights_reserved'; rights_note: string}
export type UniversityEnrichment = {key: string; name: string; facts: ProfileFact[]; sources: ProfileSource[]; photos: (CampusPhoto | RemotePhoto)[]}
export type UniversityContentDetail = {university_id: string; enrichment?: UniversityEnrichment | null; enrichment_status?: ContentStatus}

export function licensedPhotos(enrichment?: UniversityEnrichment | null): CampusPhoto[] {
  return enrichment?.photos.filter((photo): photo is CampusPhoto => photo.storage === 'local' && photo.status === 'ready' && photo.rights_status === 'reusable_licensed' && /^\/universities\/gallery\/[\w-]+\/[\w.-]+\.(jpg|png)$/.test(photo.local_path)) ?? []
}

export type ReviewedValue = string | number | boolean | null | ReviewedValue[] | {[key: string]: ReviewedValue}
export type ScholarshipContext = {
  scope_note?: string | null
  call_status?: string | null
  checked_on?: string | null
  destination_is_external?: boolean
  destination_country?: string | null
}
export type ScholarshipDetail = {
  university_id: string
  title: string
  url: string
  source_url: string
  checked_on: string
  published_title_years: string[]
  call_status: string
  scope_note: string
  destination_is_external?: boolean
  destination_country?: string | null
  reviewed_facts: Record<string, ReviewedValue>
  provenance: {url: string; source_url: string; checked_on: string}[]
}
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

export function scholarshipCallState(status?: string, closesOn?: string | null, today = new Date().toISOString().slice(0, 10)): 'historical' | 'closed' | 'unverified' {
  if (status?.includes('historical') || status?.includes('legacy')) return 'historical'
  if (status?.includes('closed') || (closesOn && /^\d{4}-\d{2}-\d{2}$/.test(closesOn) && closesOn < today)) return 'closed'
  // A dated guide, annual window or published call is not proof the round is open now.
  return 'unverified'
}

export function publicHttps(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? value : undefined
  } catch { return undefined }
}
