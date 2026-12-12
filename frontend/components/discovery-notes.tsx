'use client'



import { t } from '../lib/language'




import { useEffect,useRef,useState,useSyncExternalStore } from 'react'


import {
type SavedItem
} from '@/lib/catalogue'























import styles from './discovery-styles'

export type NoteDraft = {value: string; baseline: string; revision: number}

export const noteDrafts = new Map<string, NoteDraft>()

export const noteListeners = new Set<() => void>()

export function subscribeNoteDrafts(listener: () => void) {
  noteListeners.add(listener)
  return () => {noteListeners.delete(listener)}
}

export function updateNoteDraft(id: string, draft?: NoteDraft) {
  if (draft) noteDrafts.set(id, draft)
  else noteDrafts.delete(id)
  noteListeners.forEach(listener => listener())
}

export function NoteEditor({item, blocked, onSave}: {item: SavedItem; blocked: boolean; onSave: (value: string, revision: number) => Promise<boolean>}) {
  const id = item.opportunity_id
  const draft = useSyncExternalStore(subscribeNoteDrafts, () => noteDrafts.get(id), () => undefined)
  const [open, setOpen] = useState(Boolean(draft))
  const [didSave, setDidSave] = useState(false)
  const saving = useRef(false)
  const savedNote = item.note ?? ''
  const value = draft?.value ?? savedNote
  const conflict = draft && (draft.revision !== item.revision || draft.baseline !== savedNote) && draft.value !== savedNote

  useEffect(() => {
    if (draft?.value === savedNote && noteDrafts.get(id) === draft) updateNoteDraft(id)
  }, [draft, id, savedNote])

  function edit(next: string) {
    setDidSave(false)
    updateNoteDraft(id, next === savedNote ? undefined : {
      value: next,
      baseline: draft?.baseline ?? savedNote,
      revision: draft?.revision ?? item.revision,
    })
  }

  return <details className={styles.noteDisclosure} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t("个人备注")}{savedNote && <small> {t("· 已有备注")}</small>}{draft && value !== savedNote && <small> {t("· 有未保存的修改")}</small>}</summary>
    <form className="saved-note" onSubmit={event => {
      event.preventDefault()
      if (blocked || conflict || !draft || value === savedNote || saving.current) return
      saving.current = true
      void onSave(value, draft.revision).then(ok => {
        saving.current = false
        setDidSave(ok)
        if (ok && noteDrafts.get(id) === draft) updateNoteDraft(id)
      })
    }}>
      <label>{t("个人备注")}<textarea maxLength={5000} rows={3} value={value} disabled={blocked} onChange={event => edit(event.target.value)}/></label>
      {conflict && <div className="connection-notice" role="status">
        <p>{t("备注已在其他页面更新。你的未保存文字仍保留在上方。")}</p>
        <p>{t("最新已保存备注 ·")} {savedNote || t("空白")}</p>
        <button type="button" className="outline-button" onClick={() => updateNoteDraft(id)}>{t("采用最新备注")}</button>
        <button type="button" className="outline-button" onClick={() => updateNoteDraft(id, {value, baseline: savedNote, revision: item.revision})}>{t("保留我的文字，确认覆盖")}</button>
      </div>}
      <button className="outline-button" disabled={blocked || Boolean(conflict) || !draft || value === savedNote}>{t("保存备注")}</button>
      {didSave && <span role="status">{t("备注已保存")}</span>}
    </form>
  </details>
}
