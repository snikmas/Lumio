import {z} from 'zod/v4'
import type {ExploreProgramme, ExploreScholarship} from './explore-catalogue'
import {publicHttps} from './catalogue-content'
import {api, json} from './workspace-api'

const path = '/source-bookmarks'
const sourceUrl = z.string().max(4096).refine(value => Boolean(publicHttps(value)))
const name = z.string().min(1).max(1000)
const selectionSchema = z.object({
  kind: z.enum(['programme', 'scholarship']),
  university_id: z.uuid(), title: name, url: sourceUrl, source_url: sourceUrl,
  source_key: name.nullable(), campus: name.nullable(), levels: z.array(name).max(4),
  unit: name.nullable(), languages: z.array(name).max(64),
})
const bookmarkSchema = z.object({
  bookmark_id: z.uuid(), revision: z.int().positive(), saved_at: z.iso.datetime({offset: true}),
  snapshot: z.object({
    selection: selectionSchema, institution: name, institution_zh: name.nullable(),
    title_en: name.nullable(), title_zh: name.nullable(), checked_on: z.iso.date(),
  }),
})
const privateBookmarkSchema = bookmarkSchema.extend({note: z.string().max(5000)})
export type SourceSelection = z.infer<typeof selectionSchema>
export type SourceBookmark = z.infer<typeof privateBookmarkSchema>

export function programmeSource(universityId: string,
  programme: Pick<ExploreProgramme, 'name'|'url'|'source_url'|'source_key'|'campus'|'levels'|'unit'|'languages'>,
): SourceSelection | null {
  if (!programme.source_url) return null
  return {
    kind: 'programme', university_id: universityId, title: programme.name,
    url: programme.url || programme.source_url, source_url: programme.source_url,
    source_key: programme.source_key, campus: programme.campus ?? null,
    levels: [...new Set(programme.levels)], unit: programme.unit ?? null,
    languages: programme.languages ?? [],
  }
}

export function awardSource(award: Pick<ExploreScholarship, 'university_id'|'title'|'url'|'source_url'>): SourceSelection | null {
  if (!award.university_id || !award.url || !award.source_url) return null
  return {
    kind: 'scholarship', university_id: award.university_id, title: award.title,
    url: award.url, source_url: award.source_url, source_key: null, campus: null,
    levels: [], unit: null, languages: [],
  }
}

export function sourceKey(source: SourceSelection) {
  return JSON.stringify([source.kind, source.university_id, source.title, source.url, source.source_url,
    source.source_key, source.campus, source.levels, source.unit, source.languages])
}

export const readSourceCounts = () => api(path + '/counts', z.object({
  programme: z.int().nonnegative(), scholarship: z.int().nonnegative(),
}))
export const readPrivateSources = () => api(path + '?include_notes=true', z.array(privateBookmarkSchema))
export const readSources = () => api(path, z.array(bookmarkSchema))
export const readAwardLinks = async () => (await readSources()).filter(row => row.snapshot.selection.kind === 'scholarship')
export const readSourceKeys = async () => (await readSources())
  .map(item => sourceKey(item.snapshot.selection))
export const saveSource = (selection: SourceSelection) => api(path, bookmarkSchema, json(selection))
export const saveSourceNote = (id: string, revision: number, note: string) =>
  api(path + '/' + id + '/note', privateBookmarkSchema, json({expected_revision: revision, note}, 'PUT'))
export const removeSource = (id: string, revision: number) =>
  api(path + '/' + id + '?expected_revision=' + revision, z.null(), {method: 'DELETE'})
