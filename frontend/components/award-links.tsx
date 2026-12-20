'use client'

import {readAwardLinks} from '@/lib/source-bookmarks'
import {useCatalogueRead} from '@/lib/use-catalogue'
import {calendarDay} from '@/lib/calendar-day'
import {checkDateStatus, useCheckDates} from '@/lib/plan-check-dates'
import {publicName} from '@/lib/public-names'
import {copy} from '@/lib/preparation-labels'
import {PersonalCheckDate} from './plan-check-date'
import styles from './funding-tracker.module.css'

type Links = Awaited<ReturnType<typeof readAwardLinks>>
type Context = {mode: string; when: Date}

function keyFor(mode: string, item: Links[number]) {
  return 'lumio.award-check.v1.' + JSON.stringify([mode, item.bookmark_id])
}

function awardName({snapshot}: Links[number]) {
  return publicName({title:snapshot.selection.title, title_en:snapshot.title_en, title_zh:snapshot.title_zh})
}

export function AwardLinks({items, mode, when}: Context & {items: Links}) {
  if (!items.length) return null
  return <section>
    <h2>{copy('Saved award links', '收藏的奖学金链接')}</h2>
    <p>{copy('Check dates at the source. These links have no automatic reminders.',
      '请打开原网页核对日期。收藏的链接不会自动提醒。')}</p>
    <div className={styles.leads}>
      {items.map(item => <article key={item.bookmark_id} className={`interview-card ${styles.lead}`}>
        <h3><a href={item.snapshot.selection.url} target="_blank" rel="noreferrer">{awardName(item)} ↗</a></h3>
        <p>{copy(item.snapshot.institution, item.snapshot.institution_zh || item.snapshot.institution)}</p>
        <PersonalCheckDate storageKey={keyFor(mode, item)} today={calendarDay(when)} editable
          hint={copy('Your check date appears on Home in this browser. No alerts are sent.',
            '核对日期会在本浏览器的首页显示，不会发送通知。')}/>
      </article>)}
    </div>
  </section>
}

export function AwardLinkChecks({mode, when, onReview, className}: Context & {onReview:()=>void; className:string}) {
  const links = useCatalogueRead(readAwardLinks)
  const checks = useCheckDates(links.data ?? [], item => keyFor(mode, item))
  if (links.error) return <p role="alert">{copy('Could not load award checks.', '无法读取奖学金核对日期。')}{' '}
    <button type="button" onClick={()=>void links.load()}>{copy('Retry', '重试')}</button></p>
  if (!checks.length) return null
  return <section className={className}>
    <h2>{copy('Personal award checks', '奖学金核对提醒')}</h2>
    {checks.map(({item, date})=><p key={item.bookmark_id}>
      {checkDateStatus(date, calendarDay(when))} · <time dateTime={date}>{date}</time> · {awardName(item)}
    </p>)}
    <button type="button" onClick={onReview}>{copy('Open tracker', '打开跟踪')}</button>
  </section>
}
