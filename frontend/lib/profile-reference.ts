import {englishLabel} from './language.ts'
import { intendedSubjects, priorMajors, schools } from "./profile-reference-data"

export { PROFILE_REFERENCE_VERSION } from "./profile-reference-data"
export type { IntendedSubject, PriorMajorReference, SchoolAlias, SchoolReference } from "./profile-reference-data"

const maxResults = 6
const maxQueryLength = 96

function words(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()
}

function compact(value: string): string {
  return words(value).replaceAll(" ", "")
}

function editDistance(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let row = 1; row <= left.length; row++) {
    const next = [row]
    for (let col = 1; col <= right.length; col++) {
      const change = left[row - 1] === right[col - 1] ? 0 : 1
      next.push(Math.min(previous[col] + 1, next[col - 1] + 1, previous[col - 1] + change))
    }
    previous = next
  }
  return previous[right.length]
}

function matchScore(query: string, name: string): number {
  if (name === query) return 0
  if (name.startsWith(query)) return 10
  if (query.length >= 2 && name.includes(query)) return 20

  // Keep short acronyms exact or prefix-only, and avoid fuzzy numeric codes.
  const tolerance = query.length >= 6 ? 2 : query.length >= 4 ? 1 : 0
  if (!tolerance || /\d/.test(query + name) || Math.abs(query.length - name.length) > tolerance) return Infinity
  const distance = editDistance(query, name)
  return distance <= tolerance ? 30 + distance : Infinity
}

function makeIndex<T extends { id: string; label: string }>(entries: readonly T[], names: (entry: T) => readonly string[]) {
  return entries.map((entry) => ({
    entry,
    names: Array.from(new Set([entry.label, englishLabel(entry.label), ...names(entry)].map(compact))),
  }))
}

const schoolIndex = makeIndex(schools, (school) => [
  school.englishName ?? "",
  ...school.aliases.map((alias) => alias.label),
  school.source.code,
])
const majorIndex = makeIndex(priorMajors, (major) => [...major.aliases, major.source.code])
const subjectIndex = makeIndex(intendedSubjects, (subject) => subject.aliases)

function search<T>(input: string, index: readonly { entry: T; names: readonly string[] }[]): T[] {
  const query = compact(input)
  if (!query || query.length > maxQueryLength) return []

  return index
    .map(({ entry, names }) => ({ entry, score: Math.min(...names.map((name) => matchScore(query, name))) }))
    .filter(({ score }) => Number.isFinite(score))
    .sort((left, right) => left.score - right.score)
    .slice(0, maxResults)
    .map(({ entry }) => entry)
}

export function searchSchools(query: string) {
  return search(query, schoolIndex)
}

export function searchPriorMajors(query: string) {
  return search(query, majorIndex)
}

export function searchIntendedSubjects(query: string) {
  return search(query, subjectIndex)
}

export function findSchool(id: string) {
  return schools.find((school) => school.id === id)
}

export function findPriorMajor(id: string) {
  return priorMajors.find((major) => major.id === id)
}

const latinOrDigit = /[\p{Script=Latin}\p{N}]/u

export function suggestSchoolsFromEducation(education: string) {
  const narrative = words(education)
  if (!narrative) return []

  const matches = schools.flatMap((school) => {
    const labels = new Set([school.label, school.englishName ?? "", ...school.aliases.map((alias) => alias.label)].map(words))
    return [...labels].flatMap((label) => {
      // Two-character Chinese abbreviations are useful as queries, but ambiguous in prose.
      if (label.length < 3 && narrative !== label) return []
      const spans = []
      for (let start = narrative.indexOf(label); start !== -1; start = narrative.indexOf(label, start + label.length)) {
        const end = start + label.length
        if (latinOrDigit.test(label[0]) && latinOrDigit.test(narrative.charAt(start - 1))) continue
        if (latinOrDigit.test(label[label.length - 1]) && latinOrDigit.test(narrative.charAt(end))) continue
        spans.push({ school, start, end })
      }
      return spans
    })
  })

  // A complete neighboring name can contain another school's English label.
  matches.sort((left, right) => left.start - right.start || right.end - left.end)
  const candidates = new Set<(typeof schools)[number]>()
  let longest: (typeof matches)[number] | undefined
  for (const match of matches) {
    if (!longest || match.end > longest.end) longest = match
    if (match.start === longest.start && match.end === longest.end) candidates.add(match.school)
  }
  return [...candidates].slice(0, maxResults)
}
