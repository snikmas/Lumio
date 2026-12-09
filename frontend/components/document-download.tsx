'use client'

import {t} from '../lib/language'
import {useState, type ReactNode} from 'react'
import styles from './document-download.module.css'

/** Keep file errors inside the workspace instead of navigating to an API response. */
export function DocumentDownload({documentId, filename, children, className, onDownloaded}: {
  documentId: string; filename: string; children: ReactNode; className?: string; onDownloaded?: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const href = `/api/documents/${encodeURIComponent(documentId)}/download`

  async function download() {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      const response = await fetch(href, {credentials: 'same-origin', cache: 'no-store', redirect: 'error'})
      const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
      if (!response.ok || mime === 'application/json' || mime === 'text/html') throw new Error('Download unavailable')
      const content = await response.blob()
      const url = URL.createObjectURL(content)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      onDownloaded?.()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return <span className={styles.download}>
    <a href={href} className={className} aria-disabled={busy || undefined}
      onClick={event => {event.preventDefault(); void download()}}>{busy ? t("正在下载…") : children}</a>
    {failed && <span className={styles.error} role="alert">{t("无法下载此文件。请检查本地服务后重试。")}
      <button type="button" className="outline-button" disabled={busy} onClick={() => void download()}>{t("重试下载")}</button>
    </span>}
  </span>
}
