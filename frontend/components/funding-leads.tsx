'use client'

import {useEffect, useState} from 'react'
import {actionDate, deviceLeadChecks, leadKey, savedLeads, storageKey, type Lead} from '@/lib/funding-routes'
import {SourceLink} from './funding-editor'
import {leadTitle, timingName} from './funding-summary'
import {copy} from './pen-explore-controls'
import {useFundingDraft} from './funding-draft'
import styles from './funding-planner.module.css'

function readSaved(): Lead[] | null {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    const parsed = savedLeads.safeParse(raw)
    return parsed.success ? parsed.data : null
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof DOMException) return null
    throw error
  }
}

export function useLeads() {
  const [saved, setSaved] = useState<Lead[]>([])
  const [loaded, setLoaded] = useState(false)
  const [message, setMessage] = useState('')
  const [writable, setWritable] = useState(false)
  useEffect(() => {
    const refresh = () => {
      const leads = readSaved()
      setLoaded(true)
      setWritable(leads !== null)
      if (leads) setSaved(leads)
      else setMessage(copy('Saved leads unavailable. You can still compare.', '本地线索无法读取，仍可比较。'))
    }
    refresh()
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [])
  const persist = (lead: Lead, remove: boolean) => {
    const latest = readSaved()
    if (!latest) return setMessage(copy('Could not read this browser’s leads.', '无法读取本地线索。'))
    const next = latest.filter(item => leadKey(item) !== leadKey(lead))
    if (!remove) next.unshift(lead)
    if (next.length > 12) return setMessage(copy('You have 12 leads. Remove one to save another.', '已保存 12 条线索。请移除一条后再保存。'))
    const valid = savedLeads.safeParse(next)
    if (!valid.success) return setMessage(copy('Check currency, dates and amounts before saving.', '请先核实币种、日期和金额。'))
    try {
      localStorage.setItem(storageKey, JSON.stringify(valid.data))
      window.dispatchEvent(new Event('storage'))
      setSaved(valid.data)
      setMessage(remove ? copy('Lead removed.', '已移除线索。') : copy('Saved in this browser.', '已保存在此浏览器。'))
    } catch (error) {
      if (!(error instanceof DOMException)) throw error
      setMessage(copy('Browser storage unavailable. Changes were not saved.', '本地存储不可用，更改未保存。'))
    }
  }
  return {saved, loaded, writable, message, persist}
}

export function DeviceLeadChecks({saved, today, onReview, className}: {
  saved: Lead[]; today: string | Date; onReview: () => void; className?: string
}) {
  const checks = deviceLeadChecks(saved, today)
  if (!checks.length) return null
  return <section className={className} aria-label={copy('Unconfirmed funding lead dates', '未确认的资助线索日期')}>
    <h2>{copy('Check your saved funding leads', '核实已保存的资助线索')}</h2>
    <p>{copy('Browser leads only. These dates are unconfirmed and are separate from application deadlines. Time zones and current requirements need checking.', '仅为浏览器中的线索。日期未确认，与申请截止日期分开。请核实时区与当前要求。')}</p>
    {checks.map(({lead, kind, date, overdue, dueToday, next}) => <article key={leadKey(lead)}>
      <h3>{lead.route.university} · {leadTitle(lead)}</h3>
      {lead.award && <p>{lead.award.title}</p>}
      <p><strong>{overdue ? copy('Overdue · recheck', '已过期 · 请核实')
        : dueToday === null ? copy('Check time zone', '请核实时区')
        : dueToday ? copy('Due today', '今日到期') : copy('Upcoming', '即将到期')}</strong> · {kind === 'admission' && date !== lead.route.deadline ? copy('Next batch', '下一批次') : timingName(kind)} · {actionDate(lead, {kind, date})} · {copy('Unconfirmed', '未确认')}</p>
      {next && <p>{copy('Next', '下一步')} · {next.kind === 'admission' && next.date !== lead.route.deadline
        ? copy('Next batch', '下一批次') : timingName(next.kind)} · {actionDate(lead, next)}</p>}
      <SourceLink name={copy('Programme source', '项目来源')} {...lead.route}/>{' · '}
      {lead.award && <SourceLink name={copy('Award source', '奖项来源')} {...lead.award}/>}
      <p>{copy('Check this first to avoid closing off the option. Review this lead in Saved before starting preparation.', '请先核实此项，以免错过机会。开始准备前，请在收藏中查看此线索。')}</p>
    </article>)}
    <button type="button" onClick={onReview}>{copy('Review saved funding leads', '查看已保存的资助线索')}</button>
  </section>
}

export function DeviceLeads({saved, onCompare}: {saved: Lead[]; onCompare: () => void}) {
  const {setTarget} = useFundingDraft()
  if (!saved.length) return null
  return <section className={styles.device}>
    <div>
      <h2>{copy('Funding leads on this device', '此设备上的资助线索')} · {saved.length}</h2>
      <p>{saved.map(lead => lead.route.university).join(' · ')}</p>
      <p>{copy('Saved in this browser only. Open the comparison to review estimates and sources.', '仅保存在此浏览器中。打开比较，查看估算与来源。')}</p>
    </div>
    <button type="button" className="outline-button" onClick={() => {
      setTarget('saved')
      onCompare()
    }}>{copy('Open saved comparison', '打开已保存的比较')}</button>
  </section>
}
