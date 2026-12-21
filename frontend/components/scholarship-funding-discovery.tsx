'use client'

import {useCatalogueDay} from '@/lib/use-catalogue-day'

import {useCallback, useState} from 'react'
import {readUniversityResults} from '@/lib/read-university-results'
import {useCatalogueRead} from '@/lib/use-catalogue'
import {universityCards} from '@/lib/explore-university-filters'
import type {ExploreScholarship} from '@/lib/explore-catalogue'
import type {Opportunity} from '@/lib/catalogue'
import type {ProfileIntent} from '@/lib/profile-intent'
import {FundingPlanner} from './funding-planner'
import {copy} from './pen-explore-controls'
import styles from './funding-planner.module.css'

export function ScholarshipFundingDiscovery({countries, entries, intent, initialDegree, initialSubject, comparison}: {
  comparison?: {item: ExploreScholarship; dismiss: () => void}
  initialDegree?: string; initialSubject?: string
  countries: string[]; entries: Opportunity[]; intent: ProfileIntent | null
}) {
  const today = useCatalogueDay()
  const [selectedDegree, setDegree] = useState<string | null>(null)
  const requestedDegree = comparison?.item.reviewed_programme?.qualification
  const degree = requestedDegree ?? selectedDegree ?? initialDegree ?? intent?.degree ?? ''
  const [expanded, setExpanded] = useState(false)
  const params = new URLSearchParams({tab: 'universities', limit: '100', offset: '0'})
  if (countries.length) params.set('country', countries.join(','))
  if (degree) params.set('degree', degree)
  const query = params.toString()
  const read = useCallback(async () => expanded ? {query, page: await readUniversityResults(query)} : null, [query, expanded])
  const results = useCatalogueRead(read)
  const page = results.data?.query === query ? results.data.page : null
  const cards = universityCards(page?.items.filter(item => 'university' in item) ?? [], entries)
  return <section className={styles.fundingDiscovery} aria-label={copy('Find an affordable route', '寻找负担得起的方案')}>
    <FundingPlanner awardRequest={comparison && {item:comparison.item, finish:() => {
      if (requestedDegree) setDegree(requestedDegree)
      comparison.dismiss()
    }}} initialSubject={initialSubject} searchParams={query} cards={cards} entries={entries} countries={countries}
      degreePicker degrees={degree ? [degree] : []} today={today}
      title={copy('Find an affordable route', '寻找负担得起的方案')} onExpanded={setExpanded}
      introduction={<div className={styles.discoveryHeading}>
        <p>{copy('Your degree filters the programmes in this comparison. The award list has separate filters.', '学位筛选仅用于当前项目比较。下方奖学金列表可单独筛选。')}</p>
        <label>{copy('Degree for funding comparison', '资助比较的学位')}
          <select aria-label={copy('Degree for funding comparison', '资助比较的学位')} value={degree} onChange={event => {comparison?.dismiss(); setDegree(event.target.value)}}>
            <option value="">{copy('Choose a degree', '选择学位')}</option>
            <option value="bachelor">{copy('Bachelor’s', '本科')}</option>
            <option value="master">{copy('Master’s', '硕士')}</option>
            <option value="phd">{copy('PhD', '博士')}</option>
          </select>
        </label>
        {results.error && <p role="alert">{copy('Could not load programmes for comparison.', '无法读取可比较的项目。')} <button type="button" onClick={() => void results.load()}>{copy('Retry', '重试')}</button></p>}
      </div>}
      budget={intent?.budget ?? null} busy={results.loading || !page || Boolean(results.error)}/>
  </section>
}
