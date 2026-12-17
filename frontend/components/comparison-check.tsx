'use client'

import type {Ref} from 'react'
import {publicComparisonTiming, type SavedComparisonDates} from '@/lib/funding-comparisons'
import {compareCatalogueDates} from '@/lib/catalogue-clock'
import {comparisonDates} from '@/lib/saved-export'
import {copy} from './pen-explore-controls'

type Snapshot = Parameters<typeof publicComparisonTiming>[0]

export function ComparisonCheck({snapshot, when}: {snapshot: Snapshot; when: Date | string}) {
  const {batch, admission, funding, next, labels, check, zone} = comparisonDates(snapshot, when)
  return <div>
    <p><strong>{copy('Next', '下一步')}</strong> · {check}{next && ' · ' + zone}</p>
    {batch && next?.kind !== 'batch' && <p>{labels.batch} · {batch}</p>}
    {next?.kind !== 'admission' && <p>{labels.admission} · {admission}</p>}
    {snapshot.award && next?.kind !== 'funding' && <p>{labels.funding} · {funding}</p>}
  </div>
}

export function HomeComparisonChecks({items, when, onReview, className, sectionRef}: {
  sectionRef?: Ref<HTMLElement>
  items: SavedComparisonDates[]; when: Date; onReview: () => void; className: string
}) {
  const dated = items.map(item => ({item, timing: publicComparisonTiming(item, when)}))
    .filter(({timing}) => timing.admission || timing.funding)
    .sort((a, b) => a.timing.nextDate && b.timing.nextDate
      ? compareCatalogueDates(a.timing.nextDate, b.timing.nextDate)
      : Number(Boolean(b.timing.nextDate)) - Number(Boolean(a.timing.nextDate)))
  if (!dated.length) return null
  const first = dated[0].item
  return <section ref={sectionRef} tabIndex={-1} className={className} aria-label={copy('Saved comparison dates', '已保存的比较日期')}>
    <div>
      <h2>{copy('Check the dates in your saved comparison', '核实已保存比较中的日期')}</h2>
      <p>{[first.university, first.title, first.intake, first.award?.title].filter(Boolean).join(' · ')}</p>
      <ComparisonCheck snapshot={first} when={when}/>
      <button type="button" className="outline-button" onClick={onReview}>{copy('Check sources in Saved', '在收藏中核实来源')}</button>
    </div>
  </section>
}
