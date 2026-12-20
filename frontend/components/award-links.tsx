'use client'

import {readAwardLinks} from '@/lib/source-bookmarks'
import {useCatalogueRead} from '@/lib/use-catalogue'
import {calendarDay} from '@/lib/calendar-day'
import {useCallback} from 'react'
import {useCheckDates} from '@/lib/plan-check-dates'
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

export function useAwardChecks(enabled: boolean, mode: string) {
  const read = useCallback(async () => enabled ? readAwardLinks() : [], [enabled])
  const links = useCatalogueRead(read)
  const checks = useCheckDates(enabled ? links.data ?? [] : [], item => keyFor(mode, item))
  return {
    items: checks.map(({item, date}) => ({id:item.bookmark_id, date, title:awardName(item)})),
    error: enabled && links.error,
    retry: links.load,
  }
}
