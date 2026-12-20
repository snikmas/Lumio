'use client'

import * as responses from '@/lib/response-schemas'
import {useEffect, useId, useRef, useState} from 'react'
import {api, ApiError, json} from '../lib/workspace-api'
import type {HomeJourneyApplication} from '../lib/home-journey'
import {t,currentLanguage} from '../lib/language'
import styles from './deadline-notifications.module.css'

const interim = {
  interview: ['Interview invitation', '面试邀请'],
  waitlist: ['Waitlist', '候补'],
  conditional_offer: ['Conditional offer', '有条件录取'],
} as const
type Interim = keyof typeof interim
function isInterim(key: string): key is Interim {
  return Object.hasOwn(interim, key)
}
const operations = {
  applicant_reported: '本人提交记录',
  institution_acknowledged: '学校回执',
  follow_up: '跟进日期',
  document_request: '补充材料请求',
  interview: interim.interview[1],
  waitlist: interim.waitlist[1],
  conditional_offer: interim.conditional_offer[1],
  result: '录取结果',
} as const
type Operation = keyof typeof operations

function recordedValue(row: HomeJourneyApplication, operation: Operation) {
  switch (operation) {
    case 'applicant_reported': return row.applicant_reported
    case 'institution_acknowledged': return row.submission?.provenance==='fixture'?'':row.submission?.receipt ?? ''
    case 'document_request': return row.document_request?.text ?? ''
    case 'interview':
    case 'waitlist':
    case 'conditional_offer': return ''
    case 'follow_up': return (row.general_follow_up_at === undefined ? row.follow_up_at : row.general_follow_up_at) ?? ''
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
  const title = useRef<HTMLHeadingElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const opened = useRef(false)
  useEffect(() => {
    if (open) title.current?.focus()
    else if (opened.current) trigger.current?.focus()
    opened.current = open
  }, [open])
  const [busy, setBusy] = useState(false)
  const [finalConfirmed, setFinalConfirmed] = useState(false)
  const [message, setMessage] = useState('')
  const [operation, setOperation] = useState<Operation>('applicant_reported')
  const [value, setValue] = useState<boolean | string>(false)
  const [eventDate, setEventDate] = useState('')
  const heading = useId()
  const typeId = useId()
  const path = '/applications/' + encodeURIComponent(applicationId)

  function choose(next: Operation, record: HomeJourneyApplication) {
    setFinalConfirmed(false)
    setOperation(next)
    setEventDate('')
    setValue(recordedValue(record, next))
    setMessage('')
  }

  async function load() {
    setOpen(true)
    setBusy(true)
    setMessage('')
    try {
      const data = await api(path, responses.ApplicationJourneyDetailSchema)
      if (data.journey.application_id !== applicationId) throw new ApiError('application_conflict', 'Application changed')
      setRow(data.journey)
      choose('applicant_reported', data.journey)
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      setRow(null)
      setMessage('暂时无法读取申请进展。')
    } finally {setBusy(false)}
  }

  const needsFinalConfirmation = operation === 'result' && !!String(value).trim() && !finalConfirmed

  const addingEvent = isInterim(operation)
  const submitted = row?.applicant_reported || row?.submission?.state === 'institution_acknowledged'
  const cannotAddEvent = !submitted || !!row?.result || !!row?.closed
  const unchanged = row && (addingEvent ? cannotAddEvent : value === recordedValue(row, operation))

  const editing = row && (addingEvent ? Boolean(eventDate || value) : value !== recordedValue(row, operation))

  async function save(completedEventId?: string) {
    if (!row || busy || (!completedEventId && (needsFinalConfirmation || unchanged))) return
    setBusy(true)
    setMessage('')
    try {
      const update = completedEventId
        ? {operation: 'complete_event_follow_up', value: completedEventId}
        : {
            operation, value: typeof value === 'string' ? value.trim() || null : value,
            ...(addingEvent && eventDate ? {event_follow_up: eventDate} : {}),
          }
      await api(path + '/lifecycle', responses.HomeJourneyApplicationSchema, json({
        ...update,
        expected_version: row.version, action_id: crypto.randomUUID(),
      }, 'PUT'))
      setRow(null)
      setOpen(false)
      setMessage('已保存申请进展。')
      onSaved()
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      setRow(null)
      setMessage('请重新读取申请，核对保存状态后再试。')
    } finally {setBusy(false)}
  }

  if (!open) return <div>
    <button ref={trigger} type="button" className="outline-button" onClick={() => void load()}>{t('记录申请进展')}</button>
    {message && <p role="status">{t(message)}</p>}
  </div>

  return <form className={styles.deadlineForm} aria-labelledby={heading} onSubmit={event => {event.preventDefault(); void save()}}>
    <h3 id={heading} ref={title} tabIndex={-1}>{t('记录申请进展')}</h3>
    {busy && !row && <p role="status">{en ? 'Loading progress…' : '正在读取申请进展…'}</p>}
    {row && <fieldset disabled={busy}>
      {!!row.interim_events?.length && <section>
        <strong>{en ? 'Interim updates' : '阶段性进展'}</strong>
        <ol className={styles.events}>
          {[...row.interim_events].reverse().map(item => <li key={item.event_id}>
            <b>{interim[item.kind][en ? 0 : 1]}</b> · {new Date(item.recorded_at).toLocaleDateString(en ? 'en-GB' : 'zh-CN')}
            {item.note && <p>{item.note}</p>}
            {item.follow_up_at && <div>
              {en ? 'Follow-up' : '跟进'} · {item.follow_up_at}
              {item.followed_up_at ? (en ? ' · Done' : ' · 已完成') : !row.closed && !row.result &&
                <button type="button" className="outline-button"
                  disabled={!!editing} onClick={() => void save(item.event_id)}>{en ? 'Mark followed up' : '标为已跟进'}</button>}
            </div>}
          </li>)}
        </ol>
      </section>}
      {row.submission?.state==='outcome_unknown'&&<p role="status">{en
        ? 'The submission outcome is unknown. Check the original handoff before retrying. A manual update does not resolve that attempt.'
        : '提交结果待核实。重试前请核对原交接记录。手动更新无法确认该次提交结果。'}</p>}
      {operation==='result'&&<p>{en
        ? 'Enter a final decision only. It closes this application after any uncertain submission is resolved. Choose the matching record type for an interview, waitlist or conditional offer.'
        : '仅填写最终决定。核实待确认的提交后，申请将关闭。候补、面试或有条件录取请使用对应的记录类型。'}</p>}
      <label htmlFor={typeId}>{t('记录类型')}</label><select id={typeId} value={operation} onChange={event => choose(event.target.value as Operation, row)}>
        {Object.entries(operations).map(([key, label]) => {
          const disabled = isInterim(key) ? cannotAddEvent : !submitted && (
            (key === 'follow_up' && !recordedValue(row, 'follow_up')) ||
            (key === 'document_request' && !row.document_request)
          )
          const title = isInterim(key) ? interim[key][en ? 0 : 1]
            : key === 'document_request' && en ? 'Document request' : t(label)
          return <option key={key} value={key} disabled={disabled}>{title}</option>
        })}
      </select>
      {addingEvent ? <>
        <p>{en ? 'This update keeps the application open. It does not accept an offer or confirm receipt.' : '此记录不会关闭申请，也不代表接受录取或确认收件。'}</p>
        <label>{en ? 'Note (optional)' : '备注（可选）'}
          <input type="text" maxLength={1000} value={String(value)} onChange={event => setValue(event.target.value)}/>
        </label>
        <label>{en ? 'Follow-up date (optional)' : '跟进日期（可选）'}
          <input type="date" value={eventDate} onChange={event => setEventDate(event.target.value)}/>
        </label>
      </> : operation === 'applicant_reported'
        ? <label className={styles.check}><input type="checkbox" checked={value === true} onChange={event => setValue(event.target.checked)}/>{t('我已提交这份申请')}</label>
        : <label>{operation==='document_request'?(en?'Requested document (recorded by you)':'补充材料请求（由你记录）'):t(operation === 'institution_acknowledged' ? '学校回执编号或原文' : operations[operation])}
          <input type={operation === 'follow_up' ? 'date' : 'text'} maxLength={1000} value={String(value)} onChange={event => {setValue(event.target.value); setFinalConfirmed(false)}}/>
        </label>}
      {operation === 'result' && !!String(value).trim() && <label className={styles.check}>
        <input type="checkbox" checked={finalConfirmed} onChange={event => setFinalConfirmed(event.target.checked)}/>
        {en ? 'This decision is final. Close this application once any uncertain submission is resolved.' : '这是最终决定。核实所有待确认的提交后关闭此申请。'}
      </label>}
      {operation === 'applicant_reported' && <p>{en
        ? 'Only a university receipt confirms delivery.'
        : '是否收件以学校回执为准。'}</p>}
      {!row.applicant_reported && row.submission?.state !== 'institution_acknowledged' && !row.document_request && !row.follow_up_at &&
        <p>{en ? 'Record a submission or receipt first to add an interim update, follow-up date or document request.' : '先记录提交情况或学校回执，再添加阶段性进展、跟进日期或补充材料请求。'}</p>}
      {operation==='document_request'&&<p>{en?'Enter the request you received. Clear this field to mark it resolved or dismiss it. This does not submit a document.':'填写你收到的请求。清空此栏以标记已解决或关闭请求。本操作不会提交材料。'}</p>}
    </fieldset>}
    {message && <p role="alert">{t(message)}</p>}
    <div className={styles.actions}>
      {row
        ? <button className="primary-button" type="submit" disabled={busy || needsFinalConfirmation || !!unchanged}>{t('保存进展')}</button>
        : <button className="outline-button" type="button" disabled={busy} onClick={() => void load()}>{t('读取最新申请')}</button>}
      <button className="outline-button" type="button" disabled={busy} onClick={() => {setOpen(false); setMessage('')}}>{t('取消')}</button>
    </div>
  </form>
}
