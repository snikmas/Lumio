'use client'

import * as responses from '@/lib/response-schemas'
import {useId, useState} from 'react'
import {api, json} from '../lib/workspace-api'
import type {HomeJourneyApplication} from '../lib/home-journey'
import {t,currentLanguage} from '../lib/language'
import styles from './deadline-notifications.module.css'

const operations = {
  applicant_reported: '本人提交记录',
  institution_acknowledged: '学校回执',
  follow_up: '跟进日期',
  document_request: '补充材料请求',
  result: '录取结果',
} as const
type Operation = keyof typeof operations

function recordedValue(row: HomeJourneyApplication, operation: Operation) {
  switch (operation) {
    case 'applicant_reported': return row.applicant_reported
    case 'institution_acknowledged': return row.submission?.provenance==='fixture'?'':row.submission?.receipt ?? ''
    case 'document_request': return row.document_request?.text ?? ''
    case 'follow_up': return row.follow_up_at ?? ''
    case 'result': return row.result?.text ?? ''
  }
}

export default function ApplicationJourneyUpdate({applicationId, onSaved}: {
  applicationId: string
  onSaved: () => void
}) {
  const en=currentLanguage()==='en'
  const [row, setRow] = useState<HomeJourneyApplication | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [finalConfirmed, setFinalConfirmed] = useState(false)
  const [message, setMessage] = useState('')
  const [operation, setOperation] = useState<Operation>('applicant_reported')
  const [value, setValue] = useState<boolean | string>(false)
  const heading = useId()
  const typeId = useId()
  const path = '/applications/' + encodeURIComponent(applicationId)

  function choose(next: Operation, record: HomeJourneyApplication) {
    setFinalConfirmed(false)
    setOperation(next)
    setValue(recordedValue(record, next))
    setMessage('')
  }

  async function load() {
    setOpen(true)
    setBusy(true)
    setMessage('')
    try {
      const data = await api(path, responses.ApplicationJourneyDetailSchema)
      if (data.journey.application_id !== applicationId) throw new Error()
      setRow(data.journey)
      choose(operation, data.journey)
    } catch {
      setRow(null)
      setMessage('暂时无法读取申请进展。')
    } finally {setBusy(false)}
  }

  const needsFinalConfirmation = operation === 'result' && !!String(value).trim() && !finalConfirmed

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!row || busy || needsFinalConfirmation) return
    setBusy(true)
    setMessage('')
    try {
      await api(path + '/lifecycle', responses.HomeJourneyApplicationSchema, json({
        operation, value: typeof value === 'string' ? value.trim() || null : value,
        expected_version: row.version, action_id: crypto.randomUUID(),
      }, 'PUT'))
      setRow(null)
      setOpen(false)
      setMessage('已保存申请进展。')
      onSaved()
    } catch {
      setRow(null)
      setMessage('请重新读取申请，核对保存状态后再试。')
    } finally {setBusy(false)}
  }

  if (!open) return <div>
    <button type="button" className="outline-button" onClick={() => void load()}>{t('记录申请进展')}</button>
    {message && <p role="status">{t(message)}</p>}
  </div>

  return <form className={styles.deadlineForm} aria-labelledby={heading} onSubmit={save}>
    <h3 id={heading}>{t('记录申请进展')}</h3>
    {busy && !row && <p role="status">{en ? 'Loading progress…' : '正在读取申请进展…'}</p>}
    {row && <fieldset disabled={busy}>
      {row.submission?.state==='outcome_unknown'&&<p role="status">{en
        ? 'The submission outcome is unknown. Check the original handoff before retrying. A manual update does not resolve that attempt.'
        : '提交结果待核实。重试前请核对原交接记录。手动更新无法确认该次提交结果。'}</p>}
      {operation==='result'&&<p>{en
        ? 'Enter a final decision only. It closes this application after any uncertain submission is resolved. For a waitlist, interview or document request, use a follow-up or document request.'
        : '仅填写最终决定。核实待确认的提交后，申请将关闭。候补、面试或补件请记录跟进日期或补充材料请求。'}</p>}
      <label htmlFor={typeId}>{t('记录类型')}</label><select id={typeId} value={operation} onChange={event => choose(event.target.value as Operation, row)}>
        {Object.entries(operations).map(([key, label]) => <option key={key} value={key} disabled={((key === 'follow_up'&&!row.follow_up_at)||(key === 'document_request'&&!row.document_request))&&!row.applicant_reported&&row.submission?.state!=='institution_acknowledged'}>{key==='document_request'?(en?'Document request':label):t(label)}</option>)}
      </select>
      {operation === 'applicant_reported'
        ? <label className={styles.check}><input type="checkbox" checked={value === true} onChange={event => setValue(event.target.checked)}/>{t('我已提交这份申请')}</label>
        : <label>{operation==='document_request'?(en?'Requested document (recorded by you)':'补充材料请求（由你记录）'):t(operation === 'institution_acknowledged' ? '学校回执编号或原文' : operations[operation])}
          <input type={operation === 'follow_up' ? 'date' : 'text'} maxLength={1000} value={String(value)} onChange={event => {setValue(event.target.value); setFinalConfirmed(false)}}/>
        </label>}
      {operation === 'result' && !!String(value).trim() && <label className={styles.check}>
        <input type="checkbox" checked={finalConfirmed} onChange={event => setFinalConfirmed(event.target.checked)}/>
        {en ? 'This decision is final. Close this application once any uncertain submission is resolved.' : '这是最终决定。核实所有待确认的提交后关闭此申请。'}
      </label>}
      {operation === 'applicant_reported' && <p>{en
        ? 'This updates your own record. Only a receipt confirms the institution received your application.'
        : '这里只记录你报告的提交情况。是否收件以学校回执为准。'}</p>}
      {!row.applicant_reported && row.submission?.state !== 'institution_acknowledged' && !row.document_request && !row.follow_up_at &&
        <p>{en ? 'Record a submission or receipt first to add a follow-up date or document request.' : '先记录提交情况或学校回执，再添加跟进日期或补充材料请求。'}</p>}
      {operation==='document_request'&&<p>{en?'Enter the request you received. Clear this field to mark it resolved or dismiss it. This does not submit a document.':'填写你收到的请求。清空此栏以标记已解决或关闭请求。本操作不会提交材料。'}</p>}
    </fieldset>}
    {message && <p role="alert">{t(message)}</p>}
    <div className={styles.actions}>
      {row
        ? <button className="primary-button" type="submit" disabled={busy || needsFinalConfirmation || value === recordedValue(row, operation)}>{t('保存进展')}</button>
        : <button className="outline-button" type="button" disabled={busy} onClick={() => void load()}>{t('读取最新申请')}</button>}
      <button className="outline-button" type="button" disabled={busy} onClick={() => {setOpen(false); setMessage('')}}>{t('取消')}</button>
    </div>
  </form>
}
