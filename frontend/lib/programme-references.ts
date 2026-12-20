import guides from '../../src/study_abroad/domain/programme_references.json'

// Each edition is pinned to a course URL and year. Retain previous editions
// for saved comparisons even after a new intake is published.
export function programmeReference(url: string | null | undefined, levels: string[], edition?: string) {
  return guides.find(item => item.course === url && levels.includes(item.level) &&
    (edition === undefined || edition === item.checked))
}

const engineeringProject = '/study/postgraduate-research/fees-and-funding/search-for-funding/school-of-engineering-scholarship/'
export const engineeringProjectSource = 'https://www.eps.manchester.ac.uk' + engineeringProject

export function requiresPhdProject(url?: string | null) {
  return url === engineeringProjectSource || url === 'https://www.se.manchester.ac.uk' + engineeringProject
}

export function registrationGuidance(route: {url?: string; level?: string; referenceDate?: string}) {
  if (!route.level || !route.referenceDate) return false
  return programmeReference(route.url, [route.level], route.referenceDate)?.registration === true
}
