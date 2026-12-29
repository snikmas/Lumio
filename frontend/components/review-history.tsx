'use client'

import {useId, useLayoutEffect, useRef, useState} from 'react'
import {z} from 'zod/v4'
import {currentLanguage} from '../lib/language'
import {api, ApiError, json} from '../lib/workspace-api'
import styles from './review-history.module.css'

const previewSchema = z.object({
  question_id: z.uuid(),
  question: z.string().nullable(),
  reply: z.string().nullable(),
  receipt: z.object({
    approved_at: z.iso.datetime({offset: true}),
    destination: z.string().min(1),
    versions: z.array(z.int().positive()).min(1).max(3),
    reply_recorded: z.boolean(),
  }).nullable(),
  dependencies: z.object({
    originals: z.int().nonnegative(), applications: z.int().nonnegative(),
    profile: z.boolean(), automatic_title: z.boolean(),
  }),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
})
type Preview = z.infer<typeof previewSchema>
type Part = 'content' | 'receipt'

function receiptDetails(receipt: NonNullable<Preview['receipt']>, en: boolean, forExport = false) {
  const status = receipt.destination === 'fixture'
    ? (en ? 'Offline demo · No provider' : '本地体验 · 未发送至服务商')
    : receipt.reply_recorded
      ? (en ? 'Reply recorded' : '已记录回复')
      : (en ? 'Delivery unconfirmed' : '尚未确认送达')
  const date = forExport ? receipt.approved_at : new Date(receipt.approved_at).toLocaleString(en ? 'en-GB' : 'zh-CN',
    {dateStyle: 'medium', timeStyle: 'short'})
  const versions = receipt.versions.map(v => 'v' + v).join(', ')
  const destination = receipt.destination === 'fixture' ? [] : [receipt.destination]
  return [date, ...destination, versions, status].join(' · ')
}

function download(preview: Preview, en: boolean) {
  const lines = [en ? 'Wren · File review' : '小渡 · 文件审阅']
  if (preview.receipt) lines.push(receiptDetails(preview.receipt, en, true))
  if (preview.question) lines.push(en ? 'Question' : '问题', preview.question)
  if (preview.reply) lines.push(en ? 'Reply' : '回复', preview.reply)
  const url = URL.createObjectURL(new Blob([lines.join('\n\n')], {type: 'text/plain;charset=utf-8'}))
  const link = document.createElement('a')
  link.href = url
  link.download = 'lumio-file-review.txt'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function ReviewHistory({chatId, questionId, refresh, busy}: {
  chatId: string
  questionId: string
  refresh: () => Promise<void>
  busy: boolean
}) {
  const en = currentLanguage() === 'en'
  const trigger = useRef<HTMLButtonElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const request = useRef(0)
  const [opened, setOpened] = useState(false)
  const heading = useId()
  const [preview, setPreview] = useState<Preview | null>(null)
  const [part, setPart] = useState<Part | null>(null)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState(false)
  const path = '/chats/' + encodeURIComponent(chatId) + '/file-reviews/' + encodeURIComponent(questionId)

  useLayoutEffect(() => {
    if (!opened) return
    title.current?.focus({preventScroll: true})
    return () => {trigger.current?.focus({preventScroll: true})}
  }, [opened])

  function close() {
    request.current++
    setOpened(false)
    setPart(null)
    setPreview(null)
    setWorking(false)
  }

  async function open() {
    const revision = ++request.current
    setPart(null)
    setError(false)
    setWorking(true)
    setOpened(true)
    try {
      const result = await api(path, previewSchema)
      if (result.question_id !== questionId) throw new ApiError('context_conflict', 'Review changed')
      if (request.current === revision) setPreview(result)
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      if (request.current === revision) setError(true)
    } finally { if (request.current === revision) setWorking(false) }
  }

  async function remove() {
    if (!preview || !part || working || busy) return
    const revision = request.current
    setWorking(true)
    try {
      await api(path + '/remove', z.object({removed: z.literal(part)}),
        json({part, confirmed: true, revision: preview.revision}))
      if (request.current === revision) close()
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      if (request.current === revision) {
        setPart(null)
        setPreview(null)
        setError(true)
      }
    } finally {
      if (request.current === revision) setWorking(false)
      await refresh()
    }
  }

  const info = preview?.dependencies
  return <>
    <button ref={trigger} type="button" className={styles.trigger} hidden={opened} disabled={working} onClick={() => void open()}>
      {en ? 'Manage review history' : '管理审阅记录'}
    </button>
    {opened && <section className={styles.history} aria-labelledby={heading}
      onKeyDown={event => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        close()
      }}>
      <h3 ref={title} tabIndex={-1} id={heading}>{en ? 'File review history' : '文件审阅记录'}</h3>
      {working && <p role="status">{en ? 'Checking this review…' : '正在核对该记录…'}</p>}
      {error && <p role="alert">{en ? 'Could not confirm the current record. Close and reopen to check before trying again.' : '无法确认当前记录，请关闭并重新打开核对后再试。'}</p>}
      {preview && info && <>
        {preview.receipt && <p className={styles.summary}>{receiptDetails(preview.receipt, en)}</p>}
        {preview.question && <blockquote>{preview.question}</blockquote>}
        {info.originals > 0 && <p>{en
          ? `Saved files · ${info.originals}. Linked applications · ${info.applications}. Profile link · ${info.profile ? 'Yes' : 'No'}.`
          : `已保存文件 ${info.originals} 份，关联申请 ${info.applications} 份，${info.profile ? '已关联个人资料' : '未关联个人资料'}。`}</p>}
        <p>{en ? 'Only this review in local chat history changes. Documents, linked records, prior backups, downloaded copies and information already sent to a provider stay unchanged.'
          : '仅更改本地对话中的这次审阅。文档、关联记录、已有备份、已下载副本和已发给服务商的内容不受影响。'}</p>
        {!part ? <div className={styles.actions}>
          <button type="button" className="outline-button" onClick={() => download(preview, en)}>
            {en ? 'Export review (.txt)' : '导出审阅记录 (.txt)'}
          </button>
          {preview.question && <button type="button" className="outline-button" disabled={busy} onClick={() => setPart('content')}>
            {en ? 'Remove content' : '移除问答内容'}
          </button>}
          {preview.receipt && <button type="button" className="outline-button" disabled={busy} onClick={() => setPart('receipt')}>
            {en ? 'Remove receipt' : '移除授权回执'}
          </button>}
        </div> : <section className={styles.confirm} aria-live="polite">
          {part === 'content' ? <>
            <p className={styles.warning}>{en ? 'Permanently remove this question and its reply?' : '确定永久移除此问题及回复吗？'}</p>
            {preview.receipt && <p>{en ? 'Keep only the approval date, destination, file versions and reply status.' : '仅保留授权时间、目的地、文件版本和回复状态。'}</p>}
            {info.automatic_title && <p>{en ? 'The automatic chat title will also be replaced.' : '自动生成的对话标题也会被替换。'}</p>}
          </> : <>
            <p className={styles.warning}>{en ? 'Permanently remove this approval receipt and its file references?' : '确定永久移除本次授权回执及文件引用吗？'}</p>
            {preview.question && <p>{en ? 'The question and any reply will stay in the chat.' : '问题和已有回复会保留在对话中。'}</p>}
          </>}
          <div className={styles.actions}>
            <button type="button" disabled={working} className="outline-button" onClick={() => setPart(null)}>{en ? 'Cancel' : '取消'}</button>
            <button type="button" disabled={working || busy} className="primary-button" onClick={() => void remove()}>
              {part === 'content' ? (en ? 'Confirm content removal' : '确认移除内容') : (en ? 'Confirm receipt removal' : '确认移除回执')}
            </button>
          </div>
        </section>}
      </>}
      <button type="button" className="outline-button" onClick={close}>{en ? 'Close' : '关闭'}</button>
    </section>}
  </>
}
