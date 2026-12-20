'use client'

import {useEffect, useRef, useState, useSyncExternalStore} from 'react'
import type {PublicName} from '@/lib/public-names'
import type {SavedItem} from '@/lib/catalogue'
import {currentLanguage, t} from '@/lib/language'
import styles from './discovery-styles'
import savedStyles from './pen-saved.module.css'

export type NoteDraft = {value: string; baseline: string; revision: number; sourceName?: PublicName}

const emptyDrafts = new Map<string, NoteDraft>()
export let noteDrafts: ReadonlyMap<string, NoteDraft> = emptyDrafts
const noteListeners = new Set<() => void>()

function subscribeNoteDrafts(listener: () => void) {
  noteListeners.add(listener)
  return () => {noteListeners.delete(listener)}
}

export function useNoteDrafts() {
  return useSyncExternalStore(subscribeNoteDrafts, () => noteDrafts, () => emptyDrafts)
}

export function updateNoteDraft(id: string, draft?: NoteDraft) {
  const next = new Map(noteDrafts)
  if (draft) next.set(id, draft)
  else next.delete(id)
  noteDrafts = next
  noteListeners.forEach(listener => listener())
}

type NoteProps = {
  item: Pick<SavedItem, 'opportunity_id' | 'note' | 'revision'>
  blocked: boolean
  uncertain?: boolean
  inlineFor?: string
  sourceName?: PublicName
  onSave: (value: string, revision: number) => Promise<boolean>
}

export function NoteEditor({item, blocked, uncertain, inlineFor, sourceName, onSave}: NoteProps) {
  const en = currentLanguage() === 'en'
  const id = item.opportunity_id
  const draft = useSyncExternalStore(subscribeNoteDrafts, () => noteDrafts.get(id), () => undefined)
  const [open, setOpen] = useState(Boolean(draft))
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | {failedValue: string}>('idle')
  const opener = useRef<HTMLButtonElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const savedNote = item.note
  const value = draft?.value ?? savedNote
  const conflict = draft && (draft.revision !== item.revision || draft.baseline !== savedNote) && draft.value !== savedNote
  const busy = status === 'saving'

  useEffect(() => {
    if (draft?.value === savedNote && noteDrafts.get(id) === draft) updateNoteDraft(id)
  }, [draft, id, savedNote])

  function edit(next: string) {
    setStatus('idle')
    updateNoteDraft(id, next === savedNote ? undefined : {
      value: next, sourceName,
      baseline: draft?.baseline ?? savedNote,
      revision: draft?.revision ?? item.revision,
    })
  }

  function close() {
    setOpen(false)
    window.requestAnimationFrame(() => opener.current?.focus())
  }

  useEffect(() => {
    if (typeof status !== 'object' || uncertain || savedNote !== status.failedValue || conflict) return
    setStatus('saved')
    if (inlineFor) close()
  }, [status, uncertain, savedNote, conflict, inlineFor])

  async function save() {
    if (blocked || conflict || !draft || value === savedNote || busy) return
    setStatus('saving')
    const ok = await onSave(value, draft.revision)
    setStatus(ok ? 'saved' : {failedValue: value})
    if (ok && noteDrafts.get(id) === draft) updateNoteDraft(id)
    if (inlineFor && ok && !noteDrafts.has(id)) close()
  }

  const receipt = status === 'saved' && <span role="status">{t("备注已保存")}</span>
  const form = <form className={inlineFor ? savedStyles.noteEditor : 'saved-note'}
    onSubmit={event => {event.preventDefault(); void save()}}>
    <label>{!inlineFor && t("个人备注")}
      <textarea ref={field} aria-label={inlineFor ? en ? `Note for ${inlineFor}` : `备注：${inlineFor}` : undefined}
        maxLength={5000} rows={3} value={value} readOnly={busy || uncertain} onChange={event => edit(event.target.value)}/>
    </label>
    {conflict && <div className="connection-notice" role="status">
      <p>{t("备注已在其他页面更新。你的未保存文字仍保留在上方。")}</p>
      <p>{t("最新已保存备注 ·")} {savedNote || t("空白")}</p>
      <button type="button" className="outline-button" disabled={busy || uncertain}
        onClick={() => {setStatus('idle'); updateNoteDraft(id)}}>{t("采用最新备注")}</button>
      <button type="button" className="outline-button" disabled={busy || uncertain}
        onClick={() => {setStatus('idle'); updateNoteDraft(id, {value, sourceName, baseline: savedNote, revision: item.revision})}}>
        {t("保留我的文字，确认覆盖")}
      </button>
    </div>}
    {typeof status === 'object' && draft && !conflict && <p role="alert">{uncertain
      ? en ? 'Save unconfirmed. Check the pending request before retrying.' : '保存结果待确认，请先核对未完成的请求。'
      : en ? 'Note not saved. Your draft is here. Try again.' : '备注保存失败，已保留草稿，请重试。'}</p>}
    <div>
      <button type="submit" className={inlineFor ? savedStyles.noteSave : 'outline-button'}
        disabled={blocked || busy || Boolean(conflict) || !draft || value === savedNote}>{t("保存备注")}</button>
      {inlineFor && <button type="button" className={savedStyles.noteCancel} disabled={busy || uncertain}
        onClick={() => {updateNoteDraft(id); setStatus('idle'); close()}}>{en ? 'Cancel' : '取消'}</button>}
    </div>
    {receipt}
  </form>

  if (inlineFor) return open ? form : <>
    <button type="button" ref={opener} className={savedNote ? savedStyles.noteLine : savedStyles.noteAdd}
      title={savedNote} onClick={() => {
        setOpen(true)
        setStatus('idle')
        window.requestAnimationFrame(() => field.current?.focus())
      }}>{savedNote || (en ? '+ Note' : '+ 备注')}</button>
    {receipt}
  </>

  return <details className={styles.noteDisclosure} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t("个人备注")}{savedNote && <small> {t("· 已有备注")}</small>}{draft && value !== savedNote && <small> {t("· 有未保存的修改")}</small>}</summary>
    {form}
  </details>
}
