'use client'

import {useState} from 'react'
import styles from './local-change-review.module.css'
import {currentLanguage} from '@/lib/language'
import type {LocalChangeCard} from '@/lib/response-schemas/local-change'

type Props = {
  card: LocalChangeCard
  blocked: boolean
  documentName?: string
  review: (operation: 'confirm_local_change' | 'dismiss_local_change', fields: object) => Promise<boolean>
}

export default function LocalChangeReview({card, blocked, documentName, review}: Props) {
  const [pending, setPending] = useState(false)
  const en = currentLanguage() === 'en'
  const {change, token, proposal_message_id} = card
  const action = {
    attach: en ? 'Link document' : '关联文档',
    undo_attach: en ? 'Undo document link' : '撤销关联',
    save: en ? 'Save option' : '收藏项目',
    note: en ? 'Update note' : '更新备注',
    unsave: en ? 'Remove from Saved' : '取消收藏',
    undo_unsave: en ? 'Restore saved option' : '恢复收藏',
  }[change.operation]
  const undo = change.operation === 'undo_attach' || change.operation === 'undo_unsave'
  const noNote = en ? 'No note' : '无备注'

  async function decide(confirmed: boolean) {
    if (pending || blocked) return
    setPending(true)
    try {
      await review(confirmed ? 'confirm_local_change' : 'dismiss_local_change', {
        arguments: {token, proposal_message_id},
      })
    } finally {
      setPending(false)
    }
  }

  return <section className={`tool-receipt preference-review ${styles.card}`} aria-label={en ? 'Review local change' : '核对本机变更'}>
    <strong>{undo
      ? (change.operation === 'undo_attach'
        ? en ? 'Document linked locally' : '已在本机关联文档'
        : en ? 'Option removed from Saved' : '已取消收藏')
      : en ? 'Review before saving' : '保存前请核对'}</strong>
    <dl>
      <div><dt>{en ? 'Target' : '目标'}</dt><dd>{change.target}</dd></div>
      {'document' in change ? <>
        <div><dt>{en ? 'Application' : '申请'} · v{change.document.application_version}</dt>
          <dd>{change.document.application_id}</dd></div>
        <div><dt>{en ? 'Source · Documents' : '来源 · 文档'} · v{change.document.document_version}</dt>
          <dd>{documentName || change.document.kind} · {change.document.document_id}</dd></div>
        <div><dt>{en ? 'Change' : '变更'}</dt><dd>{undo
          ? en ? 'Remove this link and keep the original file.' : '解除关联并保留原文件。'
          : en ? 'Link this file to the application. No file is sent.' : '将此文件关联到申请，不会发送文件。'}</dd></div>
      </> : <>
        <div><dt>{en ? 'Source' : '来源'} · v{change.revision}</dt><dd>{change.source}</dd><dd>{change.opportunity_id}</dd></div>
        <div><dt>{en ? 'Change' : '变更'}</dt><dd>{action}</dd></div>
        {'previous_note' in change && change.previous_note !== null && <div>
          <dt>{en ? 'Current note' : '现有备注'}</dt>
          <dd>{change.previous_note || noNote}</dd>
        </div>}
        {change.note !== null && <div><dt>{en ? 'Proposed note' : '变更后的备注'}</dt>
          <dd>{change.note || noNote}</dd></div>}
        {change.operation === 'unsave' && <div><dd>{en
          ? 'Removes the saved snapshot and its note. You can undo this for five minutes.'
          : '将移除收藏快照及备注，五分钟内可以撤销。'}</dd></div>}
        {change.watched && (change.operation === 'unsave' || undo) && <div><dd>{undo
          ? en ? 'Restores deadline alerts.' : '同时恢复截止日期提醒。'
          : en ? 'Also stops deadline alerts.' : '同时关闭截止日期提醒。'}</dd></div>}
        {change.operation === 'undo_unsave' && <div><dd>{en ? 'Undo until ' : '可撤销至 '}
          <time dateTime={change.expires_at}>{new Date(change.expires_at).toLocaleTimeString()}</time>
        </dd></div>}
      </>}
    </dl>
    <div className="action-row">
      <button type="button" className="primary-button" disabled={pending || blocked} onClick={() => void decide(true)}>
        {undo ? action : en ? `Confirm · ${action}` : `确认${action}`}
      </button>
      <button type="button" className="outline-button" disabled={pending || blocked} onClick={() => void decide(false)}>
        {undo ? en ? 'Done' : '完成' : en ? 'Dismiss' : '取消'}
      </button>
    </div>
  </section>
}
