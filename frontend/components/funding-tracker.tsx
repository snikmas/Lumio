'use client'

import type {HomeJourney} from '@/lib/home-journey'
import type {ReactNode} from 'react'
import {currentLanguage} from '@/lib/language'
import {PublicName} from '@/lib/academic-names'
import {useCatalogueRead, useSavedOpportunities} from '@/lib/use-catalogue'
import {readComparisons} from '@/lib/funding-comparisons'
import {useCatalogueDay} from '@/lib/use-catalogue-day'
import {WorkspaceComparisons, type RenderPreparation} from './workspace-funding'
import {cataloguePassed, nextCatalogueDeadline, savedOpportunity} from '@/lib/catalogue'
import type {Workspace} from '@/lib/use-workspace'
import {readAwardLinks} from '@/lib/source-bookmarks'
import {AwardLinks} from './award-links'
import {DeviceLeads, useLeads} from './funding-leads'
import {Plan} from './connected-workspace'
import styles from './funding-tracker.module.css'

export default function FundingTracker({workspace, journey, onOpenSaved, onExplore, onCompare, openApplication, onJourneySaved, renderDeadlineWatch, renderPreparation}: {
  renderPreparation: RenderPreparation
  workspace: Workspace
  journey: HomeJourney
  onOpenSaved: (id: string) => boolean
  onExplore: () => boolean
  onCompare: () => void
  openApplication: (id: string) => void
  onJourneySaved: () => void
  renderDeadlineWatch: (id: string) => ReactNode
}) {
  const links = useCatalogueRead(readAwardLinks)
  const saved = useSavedOpportunities(workspace)
  const {saved: leads, loaded, writable, message} = useLeads()
  const comparisons = useCatalogueRead(readComparisons)
  const today = useCatalogueDay()
  const en = currentLanguage() === 'en'
  const awards = saved.data?.filter(bookmark => savedOpportunity(bookmark).kind === 'scholarship') ?? []
  return <>
    <section className={`page-content ${styles.tracker}`} aria-label={en ? 'Saved funding leads' : '已收藏的资助线索'}>
      <header className="page-heading">
        <h1>{en ? 'Saved funding leads' : '已收藏的资助线索'}</h1>
        <p>{en ? 'Automatic reminders need a published deadline. Saving an award doesn’t submit an application.' : '公布截止日期后才能收到自动提醒。收藏奖学金不会提交申请。'}</p>
      </header>
      {comparisons.error && <p role="alert">{en ? 'Could not read workspace comparisons.' : '无法读取工作区比较。'}{' '}
        <button className="outline-button" onClick={() => void comparisons.load()}>{en ? 'Retry' : '重试'}</button>
      </p>}
      <WorkspaceComparisons items={comparisons.data ?? []} onCompare={onCompare} renderPreparation={renderPreparation} placement="tracker"
        reminders={({snapshot}) => {
          if (saved.loading || saved.error) return null
          const award = awards.find(bookmark => bookmark.opportunity_id === snapshot.award?.id)
          if (!award) return <p>{en
            ? 'Check the sources manually. Comparison dates have no automatic reminders. Only bookmarked awards can be watched.'
            : '请手动核对来源。比较中的日期不会自动提醒，只有单独收藏的奖项可以开启日期提醒。'}</p>
          return <button type="button" className="outline-button" onClick={() => {
            document.getElementById('watch-' + award.opportunity_id)?.focus()
          }}>{en ? 'Review reminders for the bookmarked award' : '查看已收藏奖项的提醒设置'}</button>
        }}/>
      {message && <p role="status">{message}</p>}
      <DeviceLeads saved={leads} onCompare={onCompare}/>
      {links.error && <p role="alert">{en?'Could not read saved award links.':'无法读取收藏的奖学金链接。'}{' '}
        <button type="button" className="outline-button" onClick={()=>void links.load()}>{en?'Retry':'重试'}</button></p>}
      <AwardLinks items={links.data??[]} mode={workspace.connection?.mode??'local'} when={today}/>
      {saved.error && <div className={`connection-notice ${styles.readStatus}`} role="alert"><p>{en ? 'Could not read saved funding.' : '无法读取已收藏资助。'} {saved.data !== null && (en ? 'Showing the last retained shortlist.' : '正在显示上次读取的清单。')}</p><button className="outline-button" onClick={() => void saved.load()}>{en ? 'Retry saved funding' : '重新读取资助收藏'}</button></div>}
      {((saved.loading && saved.data === null) || links.loading || comparisons.loading || !loaded) && <p className={styles.state} role="status">{en ? 'Loading saved funding…' : '正在读取资助收藏…'}</p>}
      {!saved.loading && !saved.error && !awards.length && !links.error && !links.loading && links.data?.length===0 && writable && !leads.length && !comparisons.loading && !comparisons.error && comparisons.data?.length === 0 && <p className={styles.state}>{en ? 'No saved funding leads yet.' : '尚无已收藏的资助线索。'}</p>}
      <div className={styles.leads}>{awards.map(bookmark => {
        const item=savedOpportunity(bookmark)
        const date = nextCatalogueDeadline(item, today)
        return <article key={item.opportunity_id} className={`interview-card ${styles.lead}`}>
          <h2><PublicName record={item}/></h2>
          <p>{en ? 'Check eligibility and intake.' : '请核实申请资格和入学批次。'}</p>
          {(bookmark.current===null||bookmark.stale)&&<p className={styles.retained}>{en?'Retained bookmark snapshot — current source information is unavailable or changed. Recheck the official source.':'已保留的收藏快照 — 最新来源不可用或已变化，请重新核对官网。'}</p>}
          <p className={styles.date}>{date ? <>
            {en ? 'Funding deadline' : '资助申请截止日'}{cataloguePassed(date, today) && (en ? ' · Passed' : ' · 已过期')}
            {' '}<time dateTime={date.date}>{date.date}</time>{' '}
            {date.time && <>{date.time} · </>}{date.timezone || (en ? 'Source time zone unconfirmed' : '来源时区待核实')}
          </> : en ? 'Date unknown — enabling a watch does not schedule a deadline.' : '日期未知 — 开启关注不代表已安排截止提醒。'}</p>
          {date && <p className={styles.source}>{date.source_text}</p>}
          <div className={styles.watch} id={'watch-' + item.opportunity_id} tabIndex={-1}>{renderDeadlineWatch(item.opportunity_id)}</div>
          <div className={styles.actions}>
            <button className="outline-button" onClick={() => onOpenSaved(item.opportunity_id)}>{en ? 'Open saved funding details' : '打开资助收藏详情'}</button>
          </div>
        </article>
      })}</div>
      <div className={styles.browse}>
        <button className="outline-button" onClick={onExplore}>{en ? 'Find scholarships' : '寻找奖学金'}</button>
      </div>
    </section>
    <Plan workspace={workspace} journey={journey} scholarships openApplication={openApplication} onExplore={onExplore} onJourneySaved={onJourneySaved}
      emptyContent={<p>{en ? 'No scholarship applications yet.' : '暂无奖学金申请。'}</p>}/>
  </>
}
