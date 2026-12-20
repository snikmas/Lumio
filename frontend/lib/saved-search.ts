import type {Opportunity} from './catalogue'
import type {Lead} from './funding-routes'
import type {SourceBookmark} from './source-bookmarks'

export function leadNames({route, award}: Pick<Lead, 'route' | 'award'>) {
  const localAward = award?.linked && award.url === route.review?.awardUrl ? route.review.awardZh : undefined
  return [route.university, route.universityZh, route.title, route.titleZh, route.review?.alternateName, award?.title, award?.titleEn, award?.titleZh, localAward]
}

function normalize(value: string) {
  return value.normalize('NFKC').trim().toLowerCase()
}

export function savedSearch(query: string) {
  const terms = normalize(query).split(/\s+/)
  function matches(...values: (string | null | undefined)[]) {
    const text = normalize(values.filter(Boolean).join(' '))
    return terms.every(term => text.includes(term))
  }
  return {
    opportunity: (item: Opportunity) => matches(item.name, item.name_en, item.name_zh,
      item.target.institution, item.target.programme, item.target.campus, item.catalogue.subject),
    source: ({snapshot}: SourceBookmark) => matches(snapshot.selection.title, snapshot.title_en,
      snapshot.title_zh, snapshot.institution, snapshot.institution_zh, snapshot.selection.unit),
    matches,
  }
}
