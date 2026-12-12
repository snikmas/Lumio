'use client'

import type {ReactNode} from 'react'
import {currentLanguage} from '@/lib/language'
import {PublicName} from '@/lib/academic-names'
import {useSavedOpportunities} from '@/lib/use-catalogue'
import {nextCatalogueDeadline, savedOpportunity} from '@/lib/catalogue'
import type {Workspace} from '@/lib/use-workspace'
import {DeviceLeads, useLeads} from './funding-leads'
import {Plan} from './connected-workspace'
import styles from './funding-tracker.module.css'

export default function FundingTracker({workspace, onOpenSaved, onExplore, onCompare, openApplication, onJourneySaved, renderDeadlineWatch}: {
  workspace: Workspace
  onOpenSaved: (id: string) => boolean
  onExplore: () => boolean
  onCompare: () => void
  openApplication: (id: string) => void
  onJourneySaved: () => void
  renderDeadlineWatch: (id: string) => ReactNode
}) {
  const saved = useSavedOpportunities(workspace)
  const {saved: leads} = useLeads()
  const en = currentLanguage() === 'en'
  const awards = saved.data?.filter(bookmark => savedOpportunity(bookmark).kind === 'scholarship') ?? []
  return <>
    <section className={`page-content ${styles.tracker}`} aria-label={en ? 'Saved funding leads' : '已收藏的资助线索'}>
      <header className="page-heading">
        <h1>{en ? 'Saved funding leads' : '已收藏的资助线索'}</h1>
        <p>{en ? 'Bookmarks and date reminders are leads, not scholarship applications. Only sourced dates generate reminders.' : '收藏与日期提醒是线索，不是奖学金申请。只有有来源的日期才会产生提醒。'}</p>
      </header>
      <DeviceLeads saved={leads} onCompare={onCompare}/>
      {saved.error && <div className={`connection-notice ${styles.readStatus}`} role="alert"><p>{en ? 'Could not read saved funding.' : '无法读取已收藏资助。'} {saved.data !== null && (en ? 'Showing the last retained shortlist.' : '正在显示上次读取的清单。')}</p><button className="outline-button" onClick={() => void saved.load()}>{en ? 'Retry saved funding' : '重新读取资助收藏'}</button></div>}
      {saved.loading && saved.data === null && <p className={styles.state} role="status">{en ? 'Loading saved funding…' : '正在读取资助收藏…'}</p>}
      {!saved.loading && !saved.error && !awards.length && !leads.length && <p className={styles.state}>{en ? 'No saved funding leads yet.' : '尚无已收藏的资助线索。'}</p>}
      <div className={styles.leads}>{awards.map(bookmark => {
        const item=savedOpportunity(bookmark)
        const date = nextCatalogueDeadline(item)
        return <article key={item.opportunity_id} className={`interview-card ${styles.lead}`}>
          <h2><PublicName record={item}/></h2>
          <p>{en ? 'Saved lead · eligibility and intake still need checking.' : '收藏线索 · 仍需核实资格与入学时间。'}</p>
          {(bookmark.current===null||bookmark.stale)&&<p className={styles.retained}>{en?'Retained bookmark snapshot — current source information is unavailable or changed. Recheck the official source.':'已保留的收藏快照 — 最新来源不可用或已变化，请重新核对官网。'}</p>}
          <p className={styles.date}>{date ? `${date.date}${date.time ? ` ${date.time}` : ''} · ${date.timezone || (en ? 'Source time zone unconfirmed' : '来源时区待核实')}` : en ? 'Date unknown — enabling a watch does not schedule a deadline.' : '日期未知 — 开启关注不代表已安排截止提醒。'}</p>
          {date && <p className={styles.source}>{date.source_text}</p>}
          <div className={styles.watch}>{renderDeadlineWatch(item.opportunity_id)}</div>
          <div className={styles.actions}>
            <button className="outline-button" onClick={() => onOpenSaved(item.opportunity_id)}>{en ? 'Open saved funding details' : '打开资助收藏详情'}</button>
          </div>
        </article>
      })}</div>
      <div className={styles.browse}>
        <button className="outline-button" onClick={onExplore}>{en ? 'Find scholarships' : '寻找奖学金'}</button>
      </div>
    </section>
    <Plan workspace={workspace} scholarships openApplication={openApplication} onExplore={onExplore} onJourneySaved={onJourneySaved}
      emptyContent={<p>{en ? 'No scholarship applications yet. Saving an award or enabling reminders does not create an application. Retained funding preparations are shown separately below.' : '尚无奖学金申请。收藏奖项或开启提醒不会创建申请。已保留的资助准备在下方单独显示。'}</p>}/>
  </>
}
