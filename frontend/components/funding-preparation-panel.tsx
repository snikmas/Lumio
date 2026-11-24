'use client'

import {useNotice} from "../lib/use-notice"
import {t, localizedLabels} from '../lib/language'
import {AcademicName, useAcademicLabel} from '@/lib/academic-names'
import {catalogueText, intakeLabel} from '../lib/catalogue-display'
import {useCallback, useEffect, useId, useRef, useState} from 'react'
import {checkDate, type CatalogueRequirement, type Opportunity} from '@/lib/catalogue'
import {SOURCE_STATUS_REFRESH_MS, useCatalogueRead} from '@/lib/use-catalogue'
import type {Workspace} from '@/lib/use-workspace'
import {api, json, type Document} from '@/lib/workspace-api'
import styles from './funding-preparation-panel.module.css'

type FundingDocumentLink = {requirement_id: string; document_id: string; document_version: number}
type FundingSnapshot = {
  revision: number
  snapshot: Opportunity
  handoff_url: string
  reviewed_requirement_ids: string[]
  document_links?: FundingDocumentLink[]
}
type FundingRecord = FundingSnapshot & {
  funding_preparation_id: string
  history?: (FundingSnapshot & {replaced_at: string})[]
}
type FundingEvidence = {url: string; excerpt: string; applicable_scope: string}
type FundingRefresh = {
  review_token: string
  retained_requirement_ids: string[]
  requirements: CatalogueRequirement[]
  requirement_evidence: Record<string, FundingEvidence>
  changes: {field: string; previous: unknown; current: unknown}[]
  evidence_changes: {previous: FundingEvidence | null; current: FundingEvidence | null}[]
}
type FundingPreparation = {
  available: boolean
  catalogue_present?: boolean
  record: FundingRecord | null
  source_status: 'current' | 'changed' | 'stale' | 'closed' | 'stale_last_known_closed' | 'unavailable'
  handoff_url: string | null
  refresh?: FundingRefresh
}

type FundingListItem = {
  opportunity_id: string
  name: string
  intake: string | null
  catalogue_present: boolean
}

function readFundingList() {
  return api<FundingListItem[]>('/funding-preparations')
}

export function FundingPreparationList({workspace}: {workspace: Workspace}) {
  const list = useCatalogueRead(readFundingList, {refreshInterval: SOURCE_STATUS_REFRESH_MS})
  const [selectedId, setSelectedId] = useState<string | null>(null)
  if (!list.data?.length && !list.error) return null
  return <section className={styles.list} aria-labelledby="plan-funding-heading">
    <h2 id="plan-funding-heading" className="section-title">{t("资助申请准备记录")}</h2>
    {list.error && <div role="alert" className="connection-notice">
      <p>{t("暂时无法读取最新资助准备记录。")}</p>
      <button type="button" className="outline-button" onClick={() => void list.load()}>{t("重新读取资助准备记录")}</button>
    </div>}
    <ul>{list.data?.map(item => {
      const open = item.opportunity_id === selectedId
      return <li key={item.opportunity_id}>
        <button type="button" className="outline-button" aria-expanded={open} onClick={() => setSelectedId(open ? null : item.opportunity_id)}>
          <AcademicName value={item.name}/>{item.intake && ` · ${intakeLabel(item.intake)}`}
        </button>
        {!item.catalogue_present && <span>{t("已从目录撤下")}</span>}
        {open && <FundingPreparationPanel opportunityId={item.opportunity_id} workspace={workspace} openDetails/>}
      </li>
    })}</ul>
  </section>
}

export function FundingPreparationPanel({opportunityId, workspace, openDetails = false}: {
  opportunityId: string; workspace: Workspace; openDetails?: boolean
}) {
  const path = `/funding-preparations/${opportunityId}`
  const read = useCallback(() => api<FundingPreparation>(path), [path])
  const resource = useCatalogueRead(read, {refreshInterval: SOURCE_STATUS_REFRESH_MS})
  const [opened, setOpened] = useState(false)
  const [checkingHandoff, setCheckingHandoff] = useState(false)
  const [handoffError, setHandoffError] = useNotice()
  const headingId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const record = resource.data?.record
  const preview = resource.data?.refresh
  const sourceStatus = resource.data?.source_status
  const showDetails = Boolean(record) && (opened || openDetails)
  const sourceCurrent = sourceStatus === 'current'
  const actionBlocked = workspace.busy || workspace.uncertain || resource.error || resource.loading
  const blocked = actionBlocked || !sourceCurrent
  const handoffDestination = !resource.error && !resource.loading && sourceCurrent ? resource.data?.handoff_url : null

  useEffect(() => {
    if (showDetails) heading.current?.focus()
  }, [showDetails])

  async function write(path: string, payload: object, open = false) {
    const actionId = crypto.randomUUID()
    const saved = await workspace.execute(async () => {
      const next = await api<FundingRecord>(path, json({...payload, action_id: actionId}, 'PUT'))
      resource.replace(current => ({
        available: current?.available ?? false, source_status: current?.source_status ?? 'unavailable',
        catalogue_present: current?.catalogue_present,
        handoff_url: current?.handoff_url ?? null, record: next,
      }))
      if (open) setOpened(true)
    })
    void resource.load()
    return saved
  }

  function review(requirement: CatalogueRequirement, reviewed: boolean) {
    if (!record) return
    void write(`${path}/checklist/${requirement.requirement_id}`, {reviewed, expected_revision: record.revision})
  }

  function linkDocument(requirementId: string, document: Document) {
    if (!record) return Promise.resolve(false)
    return write(`${path}/checklist/${requirementId}/documents/${document.document_id}`, {
      funding_preparation_id: record.funding_preparation_id,
      expected_revision: record.revision,
      expected_document_version: document.version,
    })
  }

  async function refreshSource() {
    if (!record || !preview || actionBlocked || sourceStatus !== 'changed') return
    const body = {
      action_id: crypto.randomUUID(),
      funding_preparation_id: record.funding_preparation_id,
      expected_revision: record.revision,
      review_token: preview.review_token,
    }
    const saved = await workspace.execute(async () => {
      await api(`${path}/refresh`, json(body, 'PUT'))
      await resource.load()
    })
    if (!saved) void resource.load()
  }

  async function openHandoff() {
    if (!record || !handoffDestination || checkingHandoff) return
    setHandoffError('')
    // Reserve the tab within the click gesture so even a slow check can open
    // the verified destination. An unsuccessful check closes this empty tab.
    const popup = window.open('about:blank', '_blank')
    if (!popup) {
      setHandoffError("浏览器已阻止新标签页。请允许此页面打开新标签页后重试。")
      return
    }
    popup.opener = null
    setCheckingHandoff(true)
    const query = new URLSearchParams({
      funding_preparation_id: record.funding_preparation_id, expected_revision: String(record.revision),
    })
    try {
      const {handoff_url: destination} = await api<{handoff_url: string}>(`${path}/handoff?${query}`)
      const url = new URL(destination)
      if (url.protocol !== 'https:' || destination !== handoffDestination) throw new Error()
      if (!popup.closed) {
        const link = popup.document.createElement('a')
        link.href = url.href
        link.rel = 'noreferrer'
        popup.document.body.append(link)
        link.click()
      }
    } catch {
      popup.close()
      setHandoffError("暂时无法确认当前申请入口。请核对最新的来源和截止时间。")
      void resource.load()
    } finally {
      setCheckingHandoff(false)
    }
  }

  if (resource.error && !record) return <section role="alert">
    <p>{t("暂时无法读取资助准备记录。")}</p>
    <button className="outline-button" onClick={() => void resource.load()}>{t("重新读取")}</button>
  </section>
  if (resource.loading && !resource.data) return <p role="status">{t("正在读取资助准备记录…")}</p>
  if (!record && !resource.data?.available && sourceStatus !== 'stale_last_known_closed') return null

  const requirements = record?.snapshot.catalogue.requirements ?? []
  const documentRequirements = requirements.filter(item => item.document_kind !== null)
  const localOriginals = workspace.documents.filter(document => 'mode' in document && document.mode === 'local')
  return <section aria-labelledby={headingId} className={styles.panel}>
    <h3 id={headingId} ref={heading} tabIndex={-1}>{t("资助申请准备")}</h3>
    {!sourceCurrent && <div className="connection-notice" role="alert">
      {record && resource.data?.catalogue_present === false && <p>{t("此资助已从当前目录撤下。")}</p>}
      <p>{sourceStatus === 'changed' ? t("当前来源、申请入口或适用范围已变化。以下保留的是原准备记录，勾选不代表已复核新要求。")
        : sourceStatus === 'stale' ? t("来源核对已过期，请先重新核对当期官方要求。")
        : sourceStatus === 'stale_last_known_closed' ? t("上次记录的截止日期已过，请到官网核实当前申请状态。")
        : sourceStatus === 'closed' ? t("此轮资助申请已截止。")
        : t("当前已无法确认此资助的申请入口。已保存的材料和复核进度仍保留。")}</p>
      <p>{t("暂时停用清单编辑和申请入口。")}{record && t("可查看保存时的来源与本地材料。")}</p>
    </div>}
    {record && showDetails ? <>
      <p>{t("入学")} {intakeLabel(record.snapshot.target.intake)} {t("· 保存记录中的来源核对日期")} {checkDate(record.snapshot.catalogue.checked_at)}</p>
      <p>{t("准备记录编号")} <code>{record.funding_preparation_id}</code></p>
      <p>{t("勾选只记录你的复核进度。实际申请资格和资助结果由官方审核。")}</p>
      <p role="status">{sourceCurrent ? t("已复核") : t("原记录已复核")} {record.reviewed_requirement_ids.length} / {requirements.length} {t("项")}</p>
      {sourceStatus === 'changed' && preview && <SourceChanges key={preview.review_token}
        preview={preview} record={record} disabled={actionBlocked} confirm={refreshSource}/>}
      {resource.error && <div className="connection-notice" role="alert">
        <p>{t("暂时无法刷新资助准备记录。当前显示上次读取的进度。")}</p>
        <button className="outline-button" onClick={() => void resource.load()}>{t("重新读取")}</button>
      </div>}
      <fieldset disabled={blocked}>
        <legend>{t("材料清单")}</legend>
        <Checklist requirements={documentRequirements} record={record} review={review} documents={localOriginals}/>
        <DocumentAssociation key={record.history?.length ?? 0} requirements={documentRequirements}
          documents={localOriginals} linkDocument={linkDocument}/>
      </fieldset>
      <fieldset disabled={blocked}>
        <legend>{t("资格核对")}</legend>
        <Checklist requirements={requirements.filter(item => item.document_kind === null)} record={record} review={review}/>
      </fieldset>
      <p>{catalogueText(record.snapshot.catalogue.application_method)}</p>
      <p>{t("请先在官网核对当期开放状态，再通过官方入口自行申请。")}</p>
      {handoffDestination &&
        <button className="outline-button" type="button" disabled={checkingHandoff}
          onClick={() => void openHandoff()}>{t("打开官方申请公告（新标签页）")}</button>}
      {checkingHandoff && <p role="status">{t("正在核对当前申请入口…")}</p>}
      {handoffError && <p role="alert">{handoffError}</p>}
      {record.history?.length ? <details className={styles.history}>
        <summary>{t("查看以前的准备记录（")}{record.history.length}）</summary>
        {[...record.history].reverse().map(entry => <details key={entry.revision}>
          <summary>{t("第")} {entry.revision} {t("版 ·")} {intakeLabel(entry.snapshot.target.intake)} {t("· 替换于")} {checkDate(entry.replaced_at)}</summary>
          <p>{t("来源核对日期")} {checkDate(entry.snapshot.catalogue.checked_at)}</p>
          <p>{t("原申请公告地址")} <code>{entry.handoff_url}</code></p>
          {entry.snapshot.catalogue.applicable_scope && <p>{t("适用范围")}　{entry.snapshot.catalogue.applicable_scope}</p>}
          <p>{catalogueText(entry.snapshot.catalogue.application_method)}</p>
          {entry.snapshot.catalogue.funding_note && <p>{entry.snapshot.catalogue.funding_note}</p>}
          {entry.snapshot.scholarship?.conditions.length ? <ul>
            {entry.snapshot.scholarship.conditions.map(condition => <li key={condition}>{condition}</li>)}
          </ul> : null}
          {entry.snapshot.catalogue.deadlines?.map((deadline, index) => <p key={index}>{deadline.source_text}</p>)}
          <Checklist requirements={entry.snapshot.catalogue.requirements} record={entry} documents={localOriginals}/>
          <details>
            <summary>{t("查看保存时的来源摘录")}</summary>
            {entry.snapshot.evidence.map(source => <p key={source.evidence_id}>
              <a href={source.url} target="_blank" rel="noreferrer">{source.url}</a> · {checkDate(source.checked_at)}
              <br/>{source.excerpt}
            </p>)}
          </details>
        </details>)}
      </details> : null}
    </> : record ? <>
      <p>{t("本地已保存这项资助的准备记录。")}</p>
      <button className="primary-button" onClick={() => setOpened(true)}>{t("继续准备这项资助")}</button>
    </> : <>
      <p>{t("按官方材料和资格要求整理清单，再到联合项目官网自行申请。")}</p>
      <button className="primary-button" disabled={blocked} onClick={() => void write(path, {}, true)}>{t("开始准备这项资助")}</button>
    </>}
  </section>
}

const termLabels: Record<string, string> = localizedLabels({
  name: '名称', programme: '项目', intake: '入学批次', institution: '院校', country: '国家或地区',
  candidate_url: '项目链接', qualification: '学位', major: '专业', campus: '校区', study_mode: '学习形式',
  applicable_scope: '适用范围', application_url: '官方申请公告', application_method: '申请方式',
  conditions: '资助条件', benefits: '资助项目', funding_note: '资助说明', funding_state: '资助范围',
  deadlines: '申请时间', fees: '费用', costs: '费用', unknowns: '待核实事项', note: '说明',
  description: '内容', money: '金额', amount: '金额', currency: '币种', period: '周期',
  tuition_percent: '学费减免比例', provider_name: '资助机构', provider_url: '机构官网',
  application_evidence_ids: '申请来源', funding_evidence_ids: '资助来源',
  identity_evidence_ids: '项目来源', evidence_ids: '引用来源',
})

function termValue(value: unknown): string {
  if (value == null || value === '') return '—'
  if (Array.isArray(value)) return value.length ? value.map(termValue).join('\n') : '—'
  if (typeof value === 'object') {
    if ('source_text' in value && typeof value.source_text === 'string') {
      const structured = 'date' in value && [value.date, 'time' in value && value.time, 'timezone' in value && value.timezone].filter(Boolean).join(' ')
      return structured ? `${structured}\n${value.source_text}` : value.source_text
    }
    return Object.entries(value)
      .filter(([key, item]) => item != null && !key.endsWith('_id') && !key.endsWith('_ids'))
      .map(([key, item]) => `${termLabels[key] ?? key}　${termValue(item)}`)
      .join('\n') || '—'
  }
  return String(value)
}

function SourceChanges({preview, record, disabled, confirm}: {
  preview: FundingRefresh; record: FundingRecord; disabled: boolean; confirm: () => Promise<void>
}) {
  const chinese = useAcademicLabel()
  const before = new Map(record.snapshot.catalogue.requirements.map(row => [row.requirement_id, row]))
  const after = new Map(preview.requirements.map(row => [row.requirement_id, row]))
  const previousSources = new Map(record.snapshot.evidence.map(row => [row.evidence_id, row]))
  const retained = new Set(preview.retained_requirement_ids)
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(key => !retained.has(key))
  return <details className={styles.history}>
    <summary>{t("查看新旧资助要求")}</summary>
    {preview.changes.length > 0 && <ul>
      {preview.changes.map(({field, previous, current}, index) => <li key={`${field}-${index}`}>
        <strong>{termLabels[field] ?? field}</strong>
        <div className={styles.term}>{t("原记录")}　{chinese(termValue(previous))}</div>
        <div className={styles.term}>{t("当前")}　{chinese(termValue(current))}</div>
      </li>)}
    </ul>}
    {changed.length > 0 && <>
      <h4>{t("需要重新核对的清单项")}</h4>
      <ul>{changed.map(key => {
        const old = before.get(key), next = after.get(key)
        const removedSources = old?.evidence_ids.filter(id => !next?.evidence_ids.includes(id)) ?? []
        const addedSources = next?.evidence_ids.filter(id => !old?.evidence_ids.includes(id)) ?? []
        return <li key={key}>
          {old && <p>{next ? t("原要求") : t("已移除")}　{catalogueText(old.text)}</p>}
          {next && <p>{old ? t("当前要求") : t("新增要求")}　{catalogueText(next.text)}</p>}
          {old && next && old.applicable_scope !== next.applicable_scope && <p>{t("适用范围")}　{catalogueText(old.applicable_scope)} → {catalogueText(next.applicable_scope)}</p>}
          {old && next && old.document_kind !== next.document_kind && <p>{t("材料类别")}　{old.document_kind ?? t("无")} → {next.document_kind ?? t("无")}</p>}
          {old && next && removedSources.map(id => {
            const citation = previousSources.get(id)
            return citation && <p key={id}>{t("原引用")}　<a href={citation.url} target="_blank" rel="noreferrer">{citation.url}</a><br/>{citation.excerpt}</p>
          })}
          {old && next && addedSources.map(id => <EvidenceChange key={id} label={t("新增引用")} source={preview.requirement_evidence[id] ?? null}/>)}
        </li>
      })}</ul>
    </>}
    {preview.evidence_changes.length > 0 && <details>
      <summary>{t("查看变更的来源摘录")}</summary>
      <ul>{preview.evidence_changes.map(({previous, current}, index) => <li key={index}>
        <EvidenceChange label={t("原来源")} source={previous}/>
        <EvidenceChange label={t("当前来源")} source={current}/>
      </li>)}</ul>
    </details>}
    <p>{t("切换后，保留")} {retained.size} {t("项未变更要求的复核进度和材料关联。旧记录和材料关联可在以前的准备记录中查看。")}</p>
    <button className="primary-button" disabled={disabled} onClick={() => void confirm()}>{t("确认切换到当前要求")}</button>
  </details>
}

function EvidenceChange({label, source}: {label: string; source: FundingEvidence | null}) {
  return <p>{label}　{source ? <>
    <a href={source.url} target="_blank" rel="noreferrer">{source.url}</a>
    <br/>{catalogueText(source.applicable_scope)}<br/>{source.excerpt}
  </> : t("无")}</p>
}

function Checklist({requirements, record, review, documents = []}: {
  requirements: CatalogueRequirement[]
  record: FundingSnapshot
  review?: (requirement: CatalogueRequirement, reviewed: boolean) => void
  documents?: Document[]
}) {
  return <ul className={styles.checklist}>
    {requirements.map(requirement => <li key={requirement.requirement_id}>
      {review ? <label className="inline-label">
        <input type="checkbox" checked={record.reviewed_requirement_ids.includes(requirement.requirement_id)} onChange={event => review(requirement, event.target.checked)}/>
        <span>{catalogueText(requirement.text)}</span>
      </label> : <p>{record.reviewed_requirement_ids.includes(requirement.requirement_id) ? t("已复核") : t("未复核")}　{catalogueText(requirement.text)}</p>}
      <div className={styles.sources}>{record.snapshot.evidence.filter(source => requirement.evidence_ids.includes(source.evidence_id)).map((source, index) =>
        <a key={source.evidence_id} href={source.url} target="_blank" rel="noreferrer">{t("官方来源")} {index + 1}</a>)}</div>
      {record.document_links?.filter(link => link.requirement_id === requirement.requirement_id).map(link => {
        const original = documents.find(document => document.document_id === link.document_id && document.version === link.document_version)
        return <p key={link.document_id} className={styles.linkedDocument}>
          {t("本地已关联 ·")} {original ? original.display_name || original.filename : <code>{link.document_id}</code>} · v{link.document_version}
          {original && <a href={`/api/documents/${encodeURIComponent(link.document_id)}/download`}>{t("下载原件")}</a>}
        </p>
      })}
    </li>)}
  </ul>
}

function DocumentAssociation({requirements, documents, linkDocument}: {
  requirements: CatalogueRequirement[]
  documents: Document[]
  linkDocument: (requirementId: string, document: Document) => Promise<boolean>
}) {
  const requirementSelectId = useId()
  const originalSelectId = useId()
  const [requirementId, setRequirementId] = useState('')
  const [originalKey, setOriginalKey] = useState('')
  const requirement = requirements.find(item => item.requirement_id === requirementId)
  const originals = requirement ? documents.filter(document => document.kind === requirement.document_kind) : []
  const documentKey = (document: Document) => `${document.document_id}:${document.version}`
  const selected = originals.find(document => documentKey(document) === originalKey)

  return <form className={styles.association} onSubmit={async event => {
    event.preventDefault()
    if (requirement && selected && await linkDocument(requirement.requirement_id, selected)) setOriginalKey('')
  }}>
    <p>{t("关联仅保存在此资助准备记录中。材料是否符合要求由官方审核。")}</p>
    <label htmlFor={requirementSelectId}>{t("关联到材料要求")}</label>
    <select id={requirementSelectId} value={requirementId} onChange={event => {
      setRequirementId(event.target.value)
      setOriginalKey('')
    }}>
      <option value="">{t("选择一项材料要求")}</option>
      {requirements.map(item => <option key={item.requirement_id} value={item.requirement_id}>{catalogueText(item.text)}</option>)}
    </select>
    <label htmlFor={originalSelectId}>{t("本地文档原件")}</label>
    <select id={originalSelectId} value={selected ? originalKey : ''} disabled={!originals.length}
      onChange={event => setOriginalKey(event.target.value)}>
      <option value="">{requirement && !originals.length ? t("文档库中暂无此类别的原件") : t("选择已保存的原件")}</option>
      {originals.map(document => <option key={document.document_id} value={documentKey(document)}>
        {document.display_name || document.filename} · v{document.version}
      </option>)}
    </select>
    <button className="outline-button" type="submit" disabled={!selected}>{t("保存本地关联")}</button>
  </form>
}
