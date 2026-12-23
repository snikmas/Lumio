'use client'

import {ArrowRight, Award, MapPin} from 'lucide-react'
import type {ReactNode} from 'react'
import {useAcademicLabel} from '@/lib/academic-names'
import {countryLabel, degreeLabels, type University} from '@/lib/catalogue'
import {catalogueText, intakeLabel} from '@/lib/catalogue-display'
import {cardFacts, type UniversityCard, type UniversityFilters} from '@/lib/explore-university-filters'
import {money} from '@/lib/opportunity-facts'
import {teachingLanguageLabel} from '@/lib/teaching-languages'
import {copy, rowDate, ShelfPlate} from './pen-explore-controls'
import sheet from './explore-shelf.module.css'

export function hasScholarships(university: University) {
  return university.award_count > 0 || (university.scholarship_directory_count ?? 0) > 0
}

export function UniversityResultCard({card, filters, searchTerm, onOpenUniversity, renderBookmark}: {
  card: UniversityCard
  filters: UniversityFilters
  searchTerm: string
  onOpenUniversity: (id: string, opener: HTMLElement, filters: UniversityFilters) => void
  renderBookmark: (university: University, name: string) => ReactNode
}) {
  const label = useAcademicLabel()
  const {match, university, programmes} = card
  const name = copy(university.name, university.name_zh || label(university.name))
  const {first, tuition, deadline} = cardFacts(card, filters)
  const campusMatch = searchTerm && first?.campus && [first.campus, ...first.campus_aliases ?? []]
    .some(value => value.normalize('NFKC').toLowerCase().includes(searchTerm)
      || (searchTerm.includes('香港') && /hong kong/i.test(value)))

  const due = rowDate(deadline)
  const country = countryLabel(university.country)
  const city = catalogueText(university.city)
  const location = [city.toLowerCase() !== country.toLowerCase() && city, country].filter(Boolean).join(copy(', ', '，'))
  const count = match.programme_contributed_match ? match.matching_programme_count
    : Math.max(match.matching_programme_count, university.programme_directory_count ?? 0, university.programme_count ?? 0, programmes.length)
  const programmeName = first && copy(first.name_en || first.name, first.name_zh || label(first.name))
  const programme = first && [
    first.levels.map(level => degreeLabels[level] || level).join(' / '), programmeName,
    first.intake && intakeLabel(first.intake), first.languages?.map(teachingLanguageLabel).join(' / '),
  ].filter(Boolean).join(' · ')

  return <article className={sheet.card} data-clickable>
    <ShelfPlate university={university} name={name}/>
    <div className={sheet.body}>
      <p className={sheet.subLine}>
        <MapPin size={13} aria-hidden/>
        <span>{location || copy('Location not recorded', '地点未记录')}</span>
      </p>
      <button type="button" data-university-title id={`university-${university.university_id}`} className={sheet.name}
        onClick={event => onOpenUniversity(university.university_id, event.currentTarget, filters)}>{name}</button>
      {programme && <p className={sheet.matchTitle}>{programme}</p>}
      {first && campusMatch && <p className={sheet.matchTitle}>
        {copy('Programme campus', '项目校区')} · {first.campus}
      </p>}
      {count > 0 && <span className={sheet.prog}>{copy(
        `${count.toLocaleString()} ${count === 1 ? 'programme' : 'programmes'}`, `${count.toLocaleString()} 个项目`,
      )}</span>}
      {due && <span className={sheet.due}>{copy('Next programme deadline', '最近项目截止')} · {due}</span>}
    </div>
    <div className={sheet.foot}>
      {tuition ? <span>
        <span className="sr-only">{copy('Recorded annual tuition', '已记录年学费')} </span>
        <b>{money(tuition)}</b>{copy(' / yr', ' / 年')}
      </span> : <b>{copy('Check tuition', '查看学费')}</b>}
      {hasScholarships(university) ? <span className={sheet.funding}>
        <Award size={15} aria-hidden/>{copy('Funding', '资助')}
      </span> : <ArrowRight size={16} aria-hidden/>}
    </div>
    <span className={sheet.plateSave} data-bookmark>{renderBookmark(university, name)}</span>
  </article>
}
