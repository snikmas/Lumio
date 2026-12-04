import type {Opportunity, University} from './catalogue'

/** Counts describe retained listings, never total institutional provision or eligibility. */
export function universityCardFacts(university: University, entries: Opportunity[]) {
  const programmes = entries.filter(item => item.university_id === university.university_id && item.kind === 'programme')
  const awards = entries.filter(item => item.university_id === university.university_id && item.kind === 'scholarship')
  const positiveCount = (...values: (number | null | undefined)[]) => {
    const count = values.find(value => typeof value === 'number' && Number.isInteger(value) && value > 0)
    return count ?? null
  }
  return {
    programmeCount: positiveCount(university.programme_directory_count, programmes.length),
    awardCount: positiveCount(university.scholarship_directory_count, university.award_count, awards.length),
    levels: [...new Set(programmes.map(item => item.target.qualification).filter((value): value is string => Boolean(value)))].slice(0, 2),
    subjects: [...new Set(programmes.map(item => item.catalogue.subject).filter(value => value && !/^(multiple|unknown|unclassified)$/i.test(value)))].slice(0, 2),
    directoryOnly: university.coverage_status === 'institution_directory',
  }
}

/** Missing amounts and broad funding states must not become numeric award claims. */
export function scholarshipBenefit(item?: Opportunity) {
  return item?.scholarship?.benefits.find(benefit =>
    (benefit.money?.amount != null && benefit.money.amount !== '') || benefit.tuition_percent != null,
  ) ?? null
}
