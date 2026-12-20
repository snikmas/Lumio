'use client'

import type {Ref} from 'react'
import {comparisonDateLabel, publicComparisonTiming, type SavedComparisonDates} from '@/lib/funding-comparisons'
import {personalTasks, type PersonalTasks} from '@/lib/funding-costs'
import {compareCatalogueDates} from '@/lib/catalogue-clock'
import {comparisonDates} from '@/lib/saved-export'
import {copy} from './pen-explore-controls'
import styles from './workspace-funding.module.css'

type Snapshot = Parameters<typeof publicComparisonTiming>[0] & {estimate?: PersonalTasks | null}

export const taskLabel = (kind: keyof PersonalTasks) => kind === 'prerequisite'
  ? copy('Test or nomination due', '考试或提名截止日') : copy('Deposit due', '押金截止日')

function upcoming(item: Snapshot, when: Date | string) {
  const published = publicComparisonTiming(item, when)
  const tasks = personalTasks(item.estimate, when)
  const personal = tasks.find(task => !task.passed)
  const nextDate = personal && (!published.nextDate || compareCatalogueDates(personal.source, published.nextDate) <= 0)
    ? personal.source : published.nextDate
  return {nextDate, hasDate: Boolean(published.admission || published.funding || tasks.length)}
}

function DateText({value}: {value: string}) {
  return value.split(/(\d{4}-\d{2}-\d{2})/).map((part, index) => /^\d{4}-\d{2}-\d{2}$/.test(part)
    ? <span className={styles.calendarDate} key={index}>{part}</span> : part)
}

export function ComparisonCheck({snapshot, when, prominent = false}: {snapshot: Snapshot; when: Date | string; prominent?: boolean}) {
  const timing = comparisonDates(snapshot, when)
  const {batch, admission, funding, next, labels, check, zone} = timing
  const nextLabel = next ? copy('Next published deadline', '下一个已公布的截止日期') : copy('Next', '下一步')
  const tasks = personalTasks(snapshot.estimate, when)
  const personal = tasks.find(task => !task.passed)
  return <div className={prominent ? styles.dates : undefined}>
    {personal && <p><strong>{copy('Next personal task', '下一项个人任务')}</strong> · {taskLabel(personal.kind)} · {personal.source.date}</p>}
    {tasks.filter(task => task.passed).map(task => <p key={task.kind}>
      {copy('Personal date passed', '个人计划日期已过')} · {taskLabel(task.kind)} · {task.source.date}
    </p>)}
    {prominent ? <p className={styles.published}>
      <strong>{nextLabel}</strong>
      <span>{next ? <>{labels[next.kind]} <DateText value={timing[next.kind] ?? next.date}/></> : check}</span>
      {next && <small>{zone}</small>}
    </p> : <p><strong>{nextLabel}</strong> · {check}{next && ' · ' + zone}</p>}
    {batch && next?.kind !== 'batch' && <p>{labels.batch} · {prominent ? <DateText value={batch}/> : batch}</p>}
    {next?.kind !== 'admission' && <p>{labels.admission} · {prominent ? <DateText value={admission}/> : admission}</p>}
    {snapshot.award && next?.kind !== 'funding' && (prominent
      ? <p className={styles.fundingDate}>{labels.funding}<span><DateText value={funding}/></span></p>
      : <p>{labels.funding} · {funding}</p>)}
  </div>
}

export function HomeComparisonChecks({items, when, onReview, className, sectionRef}: {
  sectionRef?: Ref<HTMLElement>
  items: SavedComparisonDates[]; when: Date; onReview: () => void; className: string
}) {
  const dated = items.map(item => ({item, timing: upcoming(item, when)}))
    .filter(({timing}) => timing.hasDate)
    .sort((a, b) => a.timing.nextDate && b.timing.nextDate
      ? compareCatalogueDates(a.timing.nextDate, b.timing.nextDate)
      : Number(Boolean(b.timing.nextDate)) - Number(Boolean(a.timing.nextDate)))
  if (!dated.length) return null
  const first = dated[0].item
  return <section ref={sectionRef} tabIndex={-1} className={className} aria-label={copy('Saved comparison dates', '已保存的比较日期')}>
    <div>
      <h2>{copy('Check the dates in your saved comparison', '核实已保存比较中的日期')}</h2>
      <p>{comparisonDateLabel(first)}</p>
      <ComparisonCheck snapshot={first} when={when}/>
      <button type="button" className="outline-button" onClick={onReview}>{copy('Check sources in Saved', '在收藏中核实来源')}</button>
    </div>
  </section>
}
