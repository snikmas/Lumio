'use client'

import {useCallback, useEffect, useId, useRef, useState} from 'react'
import {checkDate, type CatalogueRequirement, type Opportunity} from '@/lib/catalogue'
import {useCatalogueRead} from '@/lib/use-catalogue'
import type {Workspace} from '@/lib/use-workspace'
import {api, json, type Document} from '@/lib/workspace-api'
import styles from './funding-preparation-panel.module.css'

type FundingDocumentLink = {requirement_id: string; document_id: string; document_version: number}
type FundingRecord = {
  funding_preparation_id: string
  revision: number
  snapshot: Opportunity
  handoff_url: string
  reviewed_requirement_ids: string[]
  document_links?: FundingDocumentLink[]
}
type FundingPreparation = {
  available: boolean
  record: FundingRecord | null
  source_status: 'current' | 'changed' | 'stale' | 'unavailable'
  handoff_url: string | null
}

export function FundingPreparationPanel({opportunityId, workspace, openDetails = false}: {
  opportunityId: string; workspace: Workspace; openDetails?: boolean
}) {
  const path = `/funding-preparations/${opportunityId}`
  const read = useCallback(() => api<FundingPreparation>(path), [path])
  const resource = useCatalogueRead(read)
  const [opened, setOpened] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const record = resource.data?.record
  const sourceStatus = resource.data?.source_status
  const showDetails = Boolean(record) && (opened || openDetails)
  const sourceCurrent = sourceStatus === 'current'
  const blocked = workspace.busy || workspace.uncertain || resource.error || resource.loading || !sourceCurrent

  useEffect(() => {
    if (showDetails) heading.current?.focus()
  }, [showDetails])

  async function write(path: string, payload: object, open = false) {
    const actionId = crypto.randomUUID()
    const saved = await workspace.execute(async () => {
      const next = await api<FundingRecord>(path, json({...payload, action_id: actionId}, 'PUT'))
      resource.replace(current => ({
        available: current?.available ?? false, source_status: current?.source_status ?? 'unavailable',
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

  if (resource.error && !record) return <section role="alert">
    <p>暂时无法读取资助准备记录。</p>
    <button className="outline-button" onClick={() => void resource.load()}>重新读取</button>
  </section>
  if (resource.loading && !resource.data) return <p role="status">正在读取资助准备记录…</p>
  if (!record && !resource.data?.available) return null

  const requirements = record?.snapshot.catalogue.requirements ?? []
  const documentRequirements = requirements.filter(item => item.document_kind !== null)
  const localOriginals = workspace.documents.filter(document => 'mode' in document && document.mode === 'local')
  return <section aria-labelledby="funding-preparation-heading" className={styles.panel}>
    <h3 id="funding-preparation-heading" ref={heading} tabIndex={-1}>资助申请准备</h3>
    {!sourceCurrent && <div className="connection-notice" role="alert">
      <p>{sourceStatus === 'changed' ? '当前来源、申请入口或适用范围已变化。以下保留的是原准备记录，勾选不代表已复核新要求。'
        : sourceStatus === 'stale' ? '来源核对已过期，请先重新核对当期官方要求。'
        : '当前已无法确认此资助的申请入口。已保存的材料和复核进度仍保留。'}</p>
      <p>暂时停用清单编辑和申请入口。可查看保存时的来源与本地材料。</p>
    </div>}
    {record && showDetails ? <>
      <p>入学 {record.snapshot.target.intake} · 保存记录中的来源核对日期 {checkDate(record.snapshot.catalogue.checked_at)}</p>
      <p>准备记录编号 <code>{record.funding_preparation_id}</code></p>
      <p>勾选只记录你的复核进度。实际申请资格和资助结果由官方审核。</p>
      <p role="status">{sourceCurrent ? '已复核' : '原记录已复核'} {record.reviewed_requirement_ids.length} / {requirements.length} 项</p>
      {resource.error && <div className="connection-notice" role="alert">
        <p>暂时无法刷新资助准备记录。当前显示上次读取的进度。</p>
        <button className="outline-button" onClick={() => void resource.load()}>重新读取</button>
      </div>}
      <fieldset disabled={blocked}>
        <legend>材料清单</legend>
        <Checklist requirements={documentRequirements} record={record} review={review} documents={localOriginals}/>
        <DocumentAssociation key={record.funding_preparation_id} requirements={documentRequirements}
          documents={localOriginals} linkDocument={linkDocument}/>
      </fieldset>
      <fieldset disabled={blocked}>
        <legend>资格核对</legend>
        <Checklist requirements={requirements.filter(item => item.document_kind === null)} record={record} review={review}/>
      </fieldset>
      <p>{record.snapshot.catalogue.application_method}</p>
      <p>请先在官网核对当期开放状态，再通过官方入口自行申请。</p>
      {!resource.error && !resource.loading && sourceCurrent && resource.data?.handoff_url && <a className="outline-button" href={resource.data.handoff_url} target="_blank" rel="noreferrer">打开官方申请公告（新标签页）</a>}
    </> : record ? <>
      <p>本地已保存这项资助的准备记录。</p>
      <button className="primary-button" onClick={() => setOpened(true)}>继续准备这项资助</button>
    </> : <>
      <p>按官方材料和资格要求整理清单，再到联合项目官网自行申请。</p>
      <button className="primary-button" disabled={blocked} onClick={() => void write(path, {}, true)}>开始准备这项资助</button>
    </>}
  </section>
}

function Checklist({requirements, record, review, documents = []}: {
  requirements: CatalogueRequirement[]
  record: FundingRecord
  review: (requirement: CatalogueRequirement, reviewed: boolean) => void
  documents?: Document[]
}) {
  return <ul className={styles.checklist}>
    {requirements.map(requirement => <li key={requirement.requirement_id}>
      <label className="inline-label">
        <input type="checkbox" checked={record.reviewed_requirement_ids.includes(requirement.requirement_id)} onChange={event => review(requirement, event.target.checked)}/>
        <span>{requirement.text}</span>
      </label>
      <div className={styles.sources}>{record.snapshot.evidence.filter(source => requirement.evidence_ids.includes(source.evidence_id)).map((source, index) =>
        <a key={source.evidence_id} href={source.url} target="_blank" rel="noreferrer">官方来源 {index + 1}</a>)}</div>
      {record.document_links?.filter(link => link.requirement_id === requirement.requirement_id).map(link => {
        const original = documents.find(document => document.document_id === link.document_id && document.version === link.document_version)
        return <p key={link.document_id} className={styles.linkedDocument}>
          本地已关联 · {original ? original.display_name || original.filename : <code>{link.document_id}</code>} · v{link.document_version}
          {original && <a href={`/api/documents/${encodeURIComponent(link.document_id)}/download`}>下载原件</a>}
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
    <p>关联仅保存在此资助准备记录中。材料是否符合要求由官方审核。</p>
    <label htmlFor={requirementSelectId}>关联到材料要求</label>
    <select id={requirementSelectId} value={requirementId} onChange={event => {
      setRequirementId(event.target.value)
      setOriginalKey('')
    }}>
      <option value="">选择一项材料要求</option>
      {requirements.map(item => <option key={item.requirement_id} value={item.requirement_id}>{item.text}</option>)}
    </select>
    <label htmlFor={originalSelectId}>本地文档原件</label>
    <select id={originalSelectId} value={selected ? originalKey : ''} disabled={!originals.length}
      onChange={event => setOriginalKey(event.target.value)}>
      <option value="">{requirement && !originals.length ? '文档库中暂无此类别的原件' : '选择已保存的原件'}</option>
      {originals.map(document => <option key={document.document_id} value={documentKey(document)}>
        {document.display_name || document.filename} · v{document.version}
      </option>)}
    </select>
    <button className="outline-button" type="submit" disabled={!selected}>保存本地关联</button>
  </form>
}
