'use client'

import {currentLanguage, localizedLabels, t} from '../lib/language'
import {useState} from 'react'
import styles from './local-change-review.module.css'
import {degreeLabels} from '@/lib/catalogue'
import type {Chat} from '@/lib/workspace-api'

const labels:Record<string,string>=localizedLabels({degree_goal:'学位目标',subject_goal:'学科目标',destinations:'目的地',intake_goal:'入学时间',study_preferences:'学习偏好',budget:'预算'})
type Proposal={token:string;operation:'update_preferences'|'forget_preferences';patch:Record<string,unknown>;confirmation:string;expected_version:number; previous?:Record<string,unknown>}
const preferenceTools = ['update_preferences', 'forget_preferences']

export function preferenceProposal(item:Chat['messages'][number]):Proposal|null {
  if(item.role!=='tool'||!preferenceTools.includes(item.name||''))return null
  try {
    const result=JSON.parse(item.text),p=result.data?.proposal
    if(!result.ok||result.data.saved!==false||!p||!/^[a-f0-9]{20}$/.test(p.token)||p.confirmation!==`confirm preference ${p.token}`||p.operation!==item.name||!Number.isInteger(p.expected_version)||!p.patch||typeof p.patch!=='object'||Array.isArray(p.patch)||!Object.keys(p.patch).length||Object.keys(p.patch).some(key=>!labels[key]))return null
    const current = result.data.current
    if (current && (
      current.version !== p.expected_version || !current.fields ||
      !Object.keys(p.patch).every(key => Object.hasOwn(current.fields, key))
    )) return null
    return {...p, previous: current?.fields}
  }catch{return null}
}

function display(value:unknown):string {
  if(value===null||value===''||(Array.isArray(value)&&!value.length))return t("未设置")
  if(Array.isArray(value))return value.map(display).join('、')
  if(typeof value==='object')return Object.entries(value as Record<string,unknown>).map(([k,v])=>`${k}: ${display(v)}`).join(' · ')
  return String(value)
}

type ReviewStatus = 'pending' | 'confirmed' | 'dismissed' | 'expired'

type Props = {
  proposal: Proposal
  active: boolean
  blocked: boolean
  status?: ReviewStatus
  onConfirm: () => Promise<boolean>
  onDismiss: () => Promise<boolean>
}

export default function PreferenceReceipt({proposal,active,blocked,status,onConfirm,onDismiss}: Props) {
  const [decision,setDecision]=useState<'confirmed' | 'dismissed' | null>(null)
  const [pending,setPending]=useState(false)
  const outcome = decision ?? status
  const en = currentLanguage() === 'en'
  const valueLabel = (key: string, value: unknown) =>
    key === 'degree_goal' && typeof value === 'string' ? degreeLabels[value] ?? display(value) : display(value)

  async function review(confirm: boolean) {
    setPending(true)
    try {
      const saved = await (confirm ? onConfirm() : onDismiss())
      if (saved) setDecision(confirm ? 'confirmed' : 'dismissed')
    } finally {
      setPending(false)
    }
  }

  return <section className={`tool-receipt preference-review ${styles.card}`} aria-label={t("确认偏好变更")}>
    <strong>{proposal.operation==='forget_preferences'?t("忘记这些偏好？"):t("保存这些偏好？")}</strong>
    <p>{en ? 'Profile · Study preferences' : '个人资料 · 学习偏好'} · v{proposal.expected_version}</p>
    <p>{en ? 'Source · Wren’s proposal in this chat' : '来源 · 小渡在本次对话中的建议'}</p>
    <dl>{Object.entries(proposal.patch).map(([key, value]) => <div key={key}>
      <dt>{labels[key]}</dt>
      {proposal.previous && <dd>{en ? 'Current' : '当前'} · {valueLabel(key, proposal.previous[key])}</dd>}
      <dd>{en ? 'Proposed' : '建议'} · <span>{valueLabel(key, value)}</span></dd>
    </div>)}</dl>
    <p>{t("用于后续对话。已有申请和历史消息保持原样。")}</p>
    {active && (!outcome || outcome === 'pending') ? <div className="action-row">
      <button type="button" className="primary-button" disabled={blocked || pending} onClick={() => void review(true)}>{proposal.operation === 'forget_preferences' ? t("确认忘记") : t("确认保存偏好")}</button>
      <button type="button" className="outline-button" disabled={blocked || pending} onClick={() => void review(false)}>{t("暂不保存")}</button>
    </div> : <small>{outcome === 'confirmed' ? t("偏好已更新") : outcome === 'dismissed' ? t("未保存") : t("此提议已结束。如需修改，请重新提出。")}</small>}
  </section>
}
