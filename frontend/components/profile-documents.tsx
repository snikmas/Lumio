'use client'

import {documentFormats, documentUploadError} from '@/lib/document-upload'
import { savedFields } from './profile-field-display'

import { useAcademicLabel } from '@/lib/academic-names'
import {
type ProfileData
} from '@/lib/profile-editor'
import * as responses from '@/lib/response-schemas'
import type { Workspace } from '@/lib/use-workspace'
import { api,ApiError,json,type Document } from '@/lib/workspace-api'
import { useRef,useState } from 'react'
import { localizedLabels,t } from '../lib/language'
import { useNotice } from "../lib/use-notice"
import styles from './profile-workspace.module.css'

export const documentKinds = localizedLabels({other: '其他', transcript: '成绩单', language_test: '语言成绩', cv: '简历', statement: '个人陈述'})

export function ProfileDocuments({workspace: w, profile, reloading, reloadProfile, onProfile}: {
  workspace: Workspace; profile: ProfileData; reloading: boolean
  reloadProfile: () => Promise<void>; onProfile: (profile: ProfileData) => void
}) {
  const chinese = useAcademicLabel()
  const [file, setFile] = useState<File | null>(null)
  const [checked, setChecked] = useState(false)
  const validationError = file && checked ? documentUploadError(file) : ''
  const [kind, setKind] = useState('other')
  const [chosen, setChosen] = useState('')
  const [notice, setNotice] = useNotice()
  const [stored, setStored] = useState<Document | null>(null)
  const [conflictVersion, setConflictVersion] = useState<number | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const blocked = w.busy || w.uncertain || reloading
  const needsRefresh = conflictVersion !== null && profile.version <= conflictVersion
  const linked = new Set(profile.documents.map(document => document.document_id))

  async function link(original: Document, actionId: string, expectedVersion: number, uploaded: boolean) {
    try {
      onProfile(await api('/profile/documents', responses.ProfileDataSchema, json({
        action_id: actionId, expected_version: expectedVersion,
        document_id: original.document_id, document_version: original.version,
      })))
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'profile_conflict') throw error
      setConflictVersion(expectedVersion)
      await reloadProfile()
      return
    }
    setConflictVersion(null)
    if (uploaded) setStored(null)
    setChosen('')
    setNotice(uploaded ? "原件已保存到文档库并关联资料。" : "已关联同一份本地原件。")
  }

  async function upload() {
    if (blocked || needsRefresh || (!file && !stored)) return
    setNotice('')
    if (stored) {
      const linkId = crypto.randomUUID()
      await w.execute(() => link(stored, linkId, profile.version, true))
      return
    }
    if (!file) return
    if (documentUploadError(file)) {
      setChecked(true)
      return
    }
    const uploadId = crypto.randomUUID(), linkId = crypto.randomUUID(), expectedVersion = profile.version
    // An uncertain response replays the same action IDs. Once upload returns,
    // both replay and a new association attempt use its original receipt.
    let receipt: Document | null = null
    await w.execute(async () => {
      if (!receipt) receipt = await api('/documents', responses.DocumentSchema, {
        method: 'POST', body: file, headers: {
          'Content-Type': 'application/octet-stream', 'X-Document-Name': encodeURIComponent(file.name),
          'X-Document-Kind': kind, 'X-Action-ID': uploadId,
        },
      })
      setStored(receipt)
      setFile(null)
      if (fileRef.current) fileRef.current.value = ''
      await link(receipt, linkId, expectedVersion, true)
    })
  }

  return <section className={`profile-documents ${styles.documents}`}>
    <h2 className={styles.documentsTitle}>{t("关联资料原件")}</h2>
    <p>{t("上传的原件会保存在文档库并关联到资料。目前不会自动填写上方表单，请手动填写需要使用的信息。")}</p>
    <form className="preparation-form" onSubmit={event => {event.preventDefault(); void upload()}}>
      <label>{t("上传原件（最多 20 MiB）")}
        <input ref={fileRef} type="file" accept={documentFormats} disabled={blocked || Boolean(stored)}
          aria-invalid={Boolean(validationError)} aria-describedby={validationError ? 'profile-upload-error' : undefined}
          onChange={event => {setFile(event.target.files?.[0] ?? null); setChecked(false)}}/>
      </label>
      {validationError && <p id="profile-upload-error" role="alert">{validationError}</p>}
      <label>{t("文档类型")}<select value={kind} disabled={blocked || Boolean(stored)} onChange={event => setKind(event.target.value)}>
        {Object.entries(documentKinds).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
      </select></label>
      {stored && <p role="status">「{stored.display_name || stored.filename}{t("」原件已保存在文档库。")}</p>}
      <button className="primary-button" disabled={(!file && !stored) || blocked || needsRefresh}>
        {stored ? t("重试关联此原件") : t("上传并关联资料")}
      </button>
      {stored && <button type="button" className="outline-button" disabled={blocked} onClick={() => {
        setNotice("原件已保留在文档库。")
        setStored(null)
        setConflictVersion(null)
      }}>{t("稍后关联")}</button>}
    </form>
    {conflictVersion !== null && <div className="connection-notice">
      <p role="status">{needsRefresh ? t("已保存的资料有更新。请读取最新版本后再关联。")
        : t("已读取最新资料（版本 {0}）。请核对后重试关联。", profile.version)}</p>
      {needsRefresh ? <button type="button" className="outline-button" disabled={blocked}
        onClick={() => void reloadProfile()}>{t("读取最新资料以关联原件")}</button>
        : <details><summary>{t("核对最新资料")}</summary><dl className={styles.changedFields}>
          {savedFields(profile.fields, chinese).map(({label, value}) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl></details>}
    </div>}
    <form className="preparation-form" onSubmit={event => {
      event.preventDefault()
      const document = w.documents.find(item => item.document_id === chosen)
      if (!document || blocked || stored || needsRefresh || linked.has(document.document_id)) return
      const actionId = crypto.randomUUID()
      setNotice('')
      void w.execute(() => link(document, actionId, profile.version, false))
    }}>
      <label>{t("从文档库选择已有原件")}<select value={chosen} disabled={blocked || Boolean(stored)} onChange={event => setChosen(event.target.value)}>
        <option value="">{t("选择原件")}</option>
        {w.documents.filter(document => !linked.has(document.document_id)).map(document => <option key={document.document_id} value={document.document_id}>
          {document.filename} {t("· 版本")} {document.version}
        </option>)}
      </select></label>
      <button className="outline-button" disabled={!chosen || blocked || Boolean(stored) || needsRefresh || linked.has(chosen)}>{t("关联已有原件")}</button>
    </form>
    {notice && <p role="status" className="success-notice">{notice}</p>}
    {profile.documents.length ? <ul className="profile-document-list">{profile.documents.map(document => <li key={document.document_id}>
      <a href={`/api/documents/${document.document_id}/download`}>{document.filename}</a><span>{t("版本")} {document.version} {t("· 本地原件")}</span>
    </li>)}</ul> : <p className="section-description">{t("尚未关联资料原件。")}</p>}
  </section>
}
