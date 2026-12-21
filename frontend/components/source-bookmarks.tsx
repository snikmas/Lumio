'use client'

import {createContext, useContext, useEffect, useRef, useState, type ReactNode} from 'react'
import {ApiError} from '@/lib/workspace-api'
import {useCatalogueRead} from '@/lib/use-catalogue'
import {degreeLabels} from '@/lib/catalogue'
import {publicName} from '@/lib/public-names'
import {OriginalPublicName} from '@/lib/academic-names'
import {
  readPrivateSources, readSources, removeSource, saveSource, saveSourceNote, sourceKey,
  type SourceBookmark, type SourceSelection,
} from '@/lib/source-bookmarks'
import {copy} from './pen-explore-controls'
import {NoteEditor, noteDrafts, updateNoteDraft, useNoteDrafts} from './discovery-notes'
import styles from './pen-saved.module.css'

const changes = new Set<() => void>()

function useSourceReader<T>(read: () => Promise<T>) {
  const resource = useCatalogueRead(read)
  const {load} = resource
  useEffect(() => {
    changes.add(load)
    return () => {changes.delete(load)}
  }, [load])
  return resource
}

const SourceContext = createContext<{
  blocked: boolean
  saved: ReadonlySet<string>
  awardCount: number | null
  add: (source: SourceSelection) => Promise<void>
} | null>(null)

export function useSavedAwardLinkCount() {
  const links = useContext(SourceContext)
  return links ? links.awardCount : 0
}

export function SourceBookmarks({children, blocked}: {children: ReactNode; blocked: boolean}) {
  const {data, load, replace, error} = useSourceReader(readSources)
  const saved = new Set(data?.map(row => sourceKey(row.snapshot.selection)))
  const awardCount = data && !error ? data.filter(row => row.snapshot.selection.kind === 'scholarship').length : null
  async function add(source: SourceSelection) {
    const receipt = await saveSource(source)
    replace(current => [...(current ?? []).filter(row => row.bookmark_id !== receipt.bookmark_id), receipt])
    changes.forEach(refresh => {if (refresh !== load) refresh()})
  }
  return <SourceContext.Provider value={{blocked: blocked || !data || error, saved, awardCount, add}}>
    {error && <p role="alert">{copy('Could not read saved links.', '无法读取收藏的链接。')} <button
      type="button" className="outline-button" onClick={() => void load()}>{copy('Retry', '重试')}</button></p>}
    {children}
  </SourceContext.Provider>
}

export function SaveSource({source, title, className = 'outline-button'}: {
  source: SourceSelection | null; title: string; className?: string
}) {
  const links = useContext(SourceContext)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState('')
  if (!links || !source) return null
  const saved = links.saved.has(sourceKey(source))
  const disabled = links.blocked || saved || pending
  const label = saved ? copy('Link saved', '已收藏链接') : pending ? copy('Saving…', '正在收藏…') : copy('Save link', '收藏链接')
  return <>
    <button type="button" className={className} data-saved={saved} aria-disabled={disabled}
      aria-label={label + ' · ' + title} aria-live="polite"
      onClick={async () => {
        if (disabled) return
        setPending(true)
        setFailure('')
        try {
          await links.add(source)
        } catch (error) {
          if (!(error instanceof ApiError)) throw error
          setFailure(error.code === 'source_not_found'
            ? copy('Listing changed. Reload the directory.', '条目已更新，请重新读取目录。')
            : copy('Save unconfirmed. Check Saved or retry.', '收藏结果待确认。请查看收藏或重试。'))
        } finally {
          setPending(false)
        }
      }}>{label}</button>
    {failure && !saved && <span role="alert">{failure}</span>}
  </>
}

export function useSavedSources() {
  return useSourceReader(readPrivateSources)
}

type SavedSources = ReturnType<typeof useSavedSources>

export function ResearchLeads({resource, items, blocked, onRemoved}: {
  resource: SavedSources; items: SourceBookmark[]; blocked: boolean; onRemoved: () => void
}) {
  return <>
    {resource.data && <RemovedSourceNotes sources={resource.data} onDiscard={onRemoved}/>}
    {(items.length > 0 || resource.error) && <section className={styles.block}>
      {resource.error && <p role="alert">{copy('Could not refresh your research leads.', '无法更新收藏的线索。')}{' '}
        <button type="button" className={styles.ghost} onClick={() => void resource.load()}>{copy('Retry', '重试')}</button></p>}
      {items.length > 0 && <>
        <div className={styles.blockHead}>
          <h2>{copy('Research leads', '待核实的线索')}</h2><span>{items.length}</span>
        </div>
        <p className={styles.status}>{copy('Use the original links to check eligibility, costs and dates. Notes stay private.',
          '请在原网页核实申请资格、费用和日期。备注仅自己可见。')}</p>
        {items.map(item => <ResearchLead key={item.bookmark_id} item={item} blocked={blocked || resource.error}
          resource={resource} onRemoved={onRemoved}/>)}
      </>}
    </section>}
  </>
}

function RemovedSourceNotes({sources, onDiscard}: {sources: SourceBookmark[]; onDiscard: () => void}) {
  const drafts = useNoteDrafts()
  const saved = new Set(sources.map(source => 'source-' + source.bookmark_id))
  return Array.from(drafts, ([id, draft]) => draft.sourceName && !saved.has(id)
    ? <RemovedSourceNote key={id} title={publicName(draft.sourceName)} value={draft.value}
        onDiscard={() => {updateNoteDraft(id); onDiscard()}}/>
    : null)
}

function RemovedSourceNote({title, value, onDiscard}: {title: string; value: string; onDiscard: () => void}) {
  const field = useRef<HTMLTextAreaElement>(null)
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual'>('idle')
  async function copyNote() {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(value)
        setStatus('copied')
        return
      } catch (error) {
        if (!(error instanceof DOMException)) throw error
      }
    }
    field.current?.select()
    setStatus('manual')
  }
  return <section className={styles.block}>
    <div className={styles.nameBlock}>
      <strong className={styles.name}>{title}</strong>
      <p role="alert">{copy('This link was removed. Copy your unsaved note before reloading or closing this tab.',
        '此链接已移除。请在刷新或关闭此标签页前复制未保存的备注。')}</p>
      <div className={styles.noteEditor}>
        <textarea readOnly ref={field} rows={3} value={value} aria-label={copy('Unsaved note', '未保存的备注') + ' · ' + title}/>
        <div>
          <button type="button" className={styles.noteSave} onClick={() => void copyNote()}>{copy('Copy note', '复制备注')}</button>
          <button type="button" className={styles.noteCancel} onClick={onDiscard}>{copy('Discard draft', '丢弃草稿')}</button>
        </div>
        {status === 'copied' && <p role="status">{copy('Note copied.', '已复制备注。')}</p>}
        {status === 'manual' && <p role="alert">{copy('Copy the selected text manually.', '请手动复制选中的文字。')}</p>}
      </div>
    </div>
  </section>
}

function ResearchLead({item, resource, blocked, onRemoved}: {
  item: SourceBookmark; resource: SavedSources; blocked: boolean; onRemoved: () => void
}) {
  const [removal, setRemoval] = useState<{revision: number; draft: boolean} | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    if (!removal || !element) return
    element.showModal()
    return () => element.close()
  }, [removal])
  const [removing, setRemoving] = useState(false)
  const [failed, setFailed] = useState(false)
  const {bookmark_id: id, snapshot, revision, note} = item
  const {selection, checked_on, institution, institution_zh} = snapshot
  const name = {title: selection.title, title_en: snapshot.title_en, title_zh: snapshot.title_zh}
  const title = publicName(name)
  const draftId = 'source-' + id
  const changed = removal && removal.revision !== revision
  const degree = selection.levels.map(level => degreeLabels[level] || copy('Other', '其他')).join(' / ')
  const kind = selection.kind === 'programme' ? copy('Programme', '项目') : copy('Scholarship', '奖学金')
  async function remove() {
    if (!removal || changed || removing || blocked) return
    setRemoving(true)
    try {
      await removeSource(id, removal.revision)
      updateNoteDraft(draftId)
      dialog.current?.close()
      resource.replace(current => (current ?? []).filter(saved => saved.bookmark_id !== id))
      changes.forEach(refresh => {if (refresh !== resource.load) refresh()})
      onRemoved()
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      setFailed(true)
      setRemoval(null)
      void resource.load()
    } finally {
      setRemoving(false)
    }
  }
  return <article className={styles.schoolRow}>
    <div className={styles.nameBlock}>
      <a className={styles.name} href={selection.url} target="_blank" rel="noreferrer">{title}</a>
      <OriginalPublicName record={name}/>
      <p>{[kind, copy(institution, institution_zh || institution), degree, selection.campus, selection.unit, selection.languages.join(' / ')].filter(Boolean).join(' · ')}</p>
      <p>{copy('Source checked', '来源核对日期')} {checked_on}
        {selection.url !== selection.source_url && <> · <a href={selection.source_url} target="_blank" rel="noreferrer">{copy('Listing source', '目录来源')}</a></>}</p>
      <NoteEditor inlineFor={title} sourceName={name} item={{opportunity_id: draftId, note, revision}}
        blocked={blocked || removing || Boolean(removal)} onSave={async (value, expected) => {
          try {
            const saved = await saveSourceNote(id, expected, value)
            resource.replace(current => (current ?? []).map(row => row.bookmark_id === id ? saved : row))
            return true
          } catch (error) {
            if (!(error instanceof ApiError)) throw error
            void resource.load()
            return false
          }
        }}/>
      {failed && <span role="alert">{copy('Removal unconfirmed. Check your saved links and retry.', '移除结果待确认，请核对收藏后重试。')}</span>}
    </div>
    <button className={styles.remove} type="button" aria-haspopup="dialog"
      aria-label={copy('Remove link', '移除链接') + ' · ' + title} disabled={blocked || removing}
      onClick={() => {
        setFailed(false)
        setRemoval({revision, draft: noteDrafts.has(draftId)})
      }}>×</button>
    {removal && <dialog className={styles.family} ref={dialog} aria-labelledby={'remove-' + id}
      onCancel={event => {
        if (removing) event.preventDefault()
        else setRemoval(null)
      }}>
      <h2 id={'remove-' + id}>{copy('Remove this link?', '移除此链接？')}</h2>
      <p>{title}</p>
      {changed ? <p role="alert">{copy('The saved note changed. Review it before removing the link.', '已保存的备注有更新。请核对后再移除链接。')}</p>
        : (note || removal.draft) && <p>{copy('This will also delete the private note and any unsaved edits.', '个人备注和未保存的修改也会被删除。')}</p>}
      <div className={styles.headActions}>
        <button type="button" className={styles.ghost} disabled={removing}
          onClick={() => setRemoval(null)}>{copy('Keep link', '保留链接')}</button>
        <button type="button" className={styles.primary} disabled={blocked || removing || Boolean(changed)}
          onClick={() => void remove()}>{copy('Confirm removal', '确认移除')}</button>
      </div>
    </dialog>}
  </article>
}
