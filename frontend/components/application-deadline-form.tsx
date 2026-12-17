'use client'

import * as responses from '@/lib/response-schemas'
import {copy} from '../lib/preparation-labels'
import {useNotice} from "../lib/use-notice"
import {t} from '../lib/language'
import {reminderTime} from '../lib/deadline-display'
import {publicHttps} from '@/lib/catalogue-content'
import {intakeLabel} from '@/lib/catalogue-display'
import {useAcademicLabel} from '@/lib/academic-names'
import {useEffect, useId, useRef, useState} from 'react'
import {api, ApiError, json} from '@/lib/workspace-api'
import styles from './deadline-notifications.module.css'

type Confirmation = responses.ResponseOf<typeof responses.DeadlineConfirmationSchema>

function sourceOption(excerpt: string) {
  if (/\b(?:deadline|closing date|apply by)\b|截止/i.test(excerpt)) return copy('Deadline', '截止日期')
  if (/IELTS|雅思/i.test(excerpt)) return copy('IELTS', '雅思')
  if (/tuition|学费|£|\bfees?\b/i.test(excerpt)) return copy('Fees', '费用')
  return excerpt.slice(0, 32)
}

export function ApplicationDeadlineForm({applicationId, close, confirmed}: {
  applicationId: string
  close: () => void
  confirmed: () => void
}) {
  const path = `/deadline-notifications/applications/${encodeURIComponent(applicationId)}`
  const [attempt, setAttempt] = useState(0)
  const [view, setView] = useState<Confirmation | null>(null)
  const [failed, setFailed] = useState(false)

  function reload() {
    setView(null)
    setFailed(false)
    setAttempt(value => value + 1)
  }

  useEffect(() => {
    const controller = new AbortController()
    const {signal} = controller
    void api(path, responses.DeadlineConfirmationSchema, {signal}).then(result => {
      if (signal.aborted) return
      if (result.application_id !== applicationId) setFailed(true)
      else setView(result)
    }).catch(() => {if (!signal.aborted) setFailed(true)})
    return () => controller.abort()
  }, [applicationId, attempt, path])

  if (view) return <DeadlineFields view={view} path={path} close={close} confirmed={confirmed} reload={reload}/>
  return <div className={styles.form}>
    {failed ? <>
      <p role="alert">{t("暂时无法读取此申请的日期来源。")}</p>
      <button className="outline-button" type="button" onClick={reload}>{t("读取最新申请")}</button>
    </> : <p role="status">{t("正在读取此申请的日期来源…")}</p>}
    <button className="outline-button" type="button" onClick={close}>{t("取消")}</button>
  </div>
}

function DeadlineFields({view, path, close, confirmed, reload}: {
  view: Confirmation; path: string; close: () => void; confirmed: () => void; reload: () => void
}) {
  const label = useAcademicLabel()
  const heading = useRef<HTMLHeadingElement>(null)
  const headingId = useId()
  const zoneHint = useId()
  const lead = view.provisional_date
  const canAdd = view.can_add_deadline_link
  const [link, setLink] = useState(view.deadline_link ?? '')
  const [evidenceId, setEvidenceId] = useState(canAdd && (view.deadline_link || !view.evidence.length) ? 'link'
    : lead && view.evidence.length === 1
    ? view.evidence[0].evidence_id : view.deadline_needs_review ? '' : (view.deadline_evidence_id ?? ''))
  const [date, setDate] = useState(view.deadline?.slice(0, 10) ?? lead ?? '')
  const [time, setTime] = useState(view.deadline?.match(/T(\d\d:\d\d(?::\d\d)?)/)?.[1] ?? '')
  const [timezone, setTimezone] = useState(view.deadline_timezone ?? view.deadline?.match(/(Z|[+-]\d{2}:\d{2})$/)?.[0].replace('Z', 'UTC') ?? '')
  const [approved, setApproved] = useState(false)
  const [pending, setPending] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [error, setError] = useNotice()
  const source = view.evidence.find(item => item.evidence_id === evidenceId)

  const personal = canAdd && evidenceId === 'link'
  const validSource = personal ? Boolean(publicHttps(link.trim())) : Boolean(source)
  const supportedDay = source && view.source_dates?.[source.evidence_id]
  const review = personal || Boolean(source && (source.mode !== 'live'
    || view.review_source_ids?.includes(source.evidence_id)
    || (supportedDay && date && date !== supportedDay)))
  const hasOptions = view.evidence.length > 0 || canAdd

  useEffect(() => {heading.current?.focus()}, [])

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!approved || !validSource || pending || conflict) return
    setPending(true)
    setError('')
    try {
      await api(path, responses.ApplicationIdSchema, json({
        expected_version: view.version,
        ...(personal ? {deadline_link: link.trim()} : {evidence_id: source?.evidence_id}),
        date, time, timezone: timezone.trim(), applicant_confirmed: true,
      }, 'PUT'))
      confirmed()
    } catch (failure) {
      const code = failure instanceof ApiError ? failure.code : ''
      const changed = ['application_conflict', 'application_not_found', 'outcome_unknown'].includes(code)
      setConflict(changed)
      setError(changed
        ? "无法确认此版本的保存状态。请读取最新申请并重新核对。"
        : personal ? copy('Check the public HTTPS link, date, time and time zone. Use a UTC offset if the time is ambiguous.',
          '请核对公开的 HTTPS 链接、日期、时间和时区。若时间存在歧义，请填写 UTC 偏移。')
        : "日期未保存。请检查日期、时间和来源时区。若当地时间存在夏令时歧义，请使用来源注明的 UTC 偏移。")
    } finally {
      setPending(false)
    }
  }

  return <form className={styles.deadlineForm} aria-labelledby={headingId} onSubmit={event => void save(event)}>
    <h3 id={headingId} ref={heading} tabIndex={-1}>{t("核对申请截止时间")}</h3>
    <p>{[label(view.target.institution), label(view.target.programme), intakeLabel(view.target.intake)].filter(Boolean).join(' · ')} {t("· 申请版本")} {view.version}</p>
    {lead && <p role="status">
      {view.application_kind === 'scholarship'
        ? copy(`Provisional funding date · ${lead}`, `奖学金申请日期待核实 · ${lead}`)
        : copy(`Provisional self-funded admission date · ${lead}`, `自费入学申请日期待核实 · ${lead}`)}
      <br/>{copy('Leave this date unconfirmed until HIT verifies the closing time and time zone. Check Notifications for the reminder.',
        '请向哈工大核实截止时间和时区后再确认。可在“通知”中查看核对提醒。')}
    </p>}
    {view.deadline_needs_review && <p role="status">{t("来源已变化。请用当前证据重新核对。")}</p>}
    {hasOptions ? <fieldset disabled={pending || conflict}>
      {(!lead || view.evidence.length !== 1) && <label>{t("日期来源")}<select required value={evidenceId} onChange={event => {
        setEvidenceId(event.target.value)
        setApproved(false)
      }}>
        <option value="">{t("请选择此申请保留的来源")}</option>
        {canAdd && <option value="link">{copy('Add a deadline link', '添加截止日期链接')}</option>}
        {view.evidence.map((item, index) => <option key={item.evidence_id} value={item.evidence_id}>
          {index + 1} · {sourceOption(item.excerpt)} · {item.applicable_scope || item.url}
        </option>)}
      </select></label>}
      {personal && <label>{copy('Public deadline page', '公开的截止日期页面')}
        <input type="url" required placeholder="https://" maxLength={2000} value={link}
          onChange={event => {setLink(event.target.value); setApproved(false)}}/>
        <small>{copy('Use a public link without personal details. Lumio saves the link without visiting it.',
          '请使用不含个人信息的公开链接。知渡只保存链接，不会访问页面。')}</small>
      </label>}
      {source && <div className="source-evidence">
        <p>{source.excerpt}</p>
        <a href={source.url} target="_blank" rel="noreferrer">{t("查看所选日期来源")}</a>
        <p>{t("核对时间")} {reminderTime(source.checked_at, 'UTC') ?? source.checked_at} · {source.mode === 'fixture' ? t("离线样例来源") : source.mode === 'manual' ? t("操作人手动添加的来源") : t("自动抓取的候选来源")}</p>
      </div>}
      {review && <p role="status">{copy('This source needs review. Your entry will be marked for checking.',
        '此来源待核实。你填写的时间将标为待核对。')}</p>}
      <div className={styles.times}>
        <label>{t("截止日期")}<input type="date" required readOnly={Boolean(lead)} value={date} onChange={event => {setDate(event.target.value); setApproved(false)}}/></label>
        <label>{t("截止时间")}<input type="time" required step={1} value={time} onChange={event => {setTime(event.target.value); setApproved(false)}}/></label>
      </div>
      <label>{t("来源时区")}<input required maxLength={100} value={timezone} aria-describedby={zoneHint}
        placeholder={lead ? undefined : 'Asia/Shanghai'} onChange={event => {setTimezone(event.target.value); setApproved(false)}}/></label>
      <p id={zoneHint}>{lead ? copy('Use the time zone or UTC offset HIT provides.', '请填写哈工大提供的时区或 UTC 偏移。')
        : t("填写来源注明的时区或 UTC 偏移，例如 Asia/Shanghai 或 +08:00。")}</p>
      <label className={styles.check}><input type="checkbox" required checked={approved} onChange={event => setApproved(event.target.checked)}/>
        {review ? copy('I checked my entry and will verify the deadline.', '我已核对填写内容，稍后将核实截止时间。') : t("我已核对所选来源、截止日期、时间和时区")}</label>
    </fieldset> : <p>{t("此申请暂无保留的来源。请先更新申请来源。")}</p>}
    {error && <p role="alert">{error}</p>}
    <div className={styles.actions}>
      {conflict ? <button className="outline-button" type="button" onClick={reload}>{t("读取最新申请")}</button>
        : hasOptions && <button className="primary-button" type="submit" disabled={pending || !validSource || !approved}>
          {review ? copy('Record for review', '记录为待核实') : t("保存已核对的截止时间")}</button>}
      <button className="outline-button" type="button" onClick={close} disabled={pending}>{lead ? copy('Leave unconfirmed', '暂不确认') : t("取消")}</button>
    </div>
  </form>
}
