'use client'

import {useEffect, useState} from 'react'
import {leadKey, savedLeads, storageKey, type Lead} from '@/lib/funding-routes'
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
      setSaved(valid.data)
      setMessage(remove ? copy('Lead removed.', '已移除线索。') : copy('Saved in this browser.', '已保存在此浏览器。'))
    } catch (error) {
      if (!(error instanceof DOMException)) throw error
      setMessage(copy('Browser storage unavailable. Changes were not saved.', '本地存储不可用，更改未保存。'))
    }
  }
  return {saved, loaded, writable, message, persist}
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
