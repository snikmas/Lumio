import {z} from 'zod/v4'
import {currentLanguage} from './language'
import {recoveryStorageMessage} from './recovery-storage'
import {DocumentSchema} from './response-schemas'
import {api, ApiError} from './workspace-api'

export const documentFormats = '.pdf,.docx,.jpg,.jpeg,.png'

export function documentUploadError(file: Pick<File, 'name' | 'size'>): string {
  const en = currentLanguage() === 'en'
  const extension = /\.([a-z0-9]{1,10})$/i.exec(file.name)?.[1]?.toLowerCase()
  if (!extension || !documentFormats.split(',').includes(`.${extension}`)) {
    if (!extension) return en ? 'Choose a PDF, DOCX, JPEG or PNG file.' : '请选择 PDF、DOCX、JPEG 或 PNG 文件。'
    const type = extension.toUpperCase()
    return en ? `${type} files aren’t supported.` : `不支持 ${type} 文件。`
  }
  if (file.size === 0) return en ? 'This file is empty.' : '文件为空。'
  if (file.size > 20 * 1024 * 1024) return en ? 'This file exceeds 20 MiB.' : '文件超过 20 MiB。'
  return ''
}

// After a reload the applicant can reselect the exact file. Keep only an opaque
// fingerprint and request ID in this tab, never the filename or document bytes.
async function recoveryKey(file: File, kind: string) {
  const input = new Blob([JSON.stringify([file.name, kind, file.size]), file])
  const digest = await crypto.subtle.digest('SHA-256', await input.arrayBuffer())
  return 'lumio-upload:' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

function retainRequest(key: string, proposed: string) {
  try {
    const saved = z.uuid().safeParse(sessionStorage.getItem(key))
    if (saved.success) return saved.data
    sessionStorage.setItem(key, proposed)
    return proposed
  } catch (error) {
    if (!(error instanceof DOMException)) throw error
    throw new ApiError('recovery_storage_unavailable', currentLanguage() === 'en'
      ? recoveryStorageMessage : '浏览器无法保存恢复记录。请先允许此网站存储数据，再上传文件。')
  }
}

export async function uploadOriginal(file: File, kind: string, proposed: string) {
  const key = await recoveryKey(file, kind)
  const actionId = retainRequest(key, proposed)
  const saved = await api('/documents', DocumentSchema, {
    method: 'POST', body: file, headers: {
      'Content-Type': 'application/octet-stream', 'X-Document-Name': encodeURIComponent(file.name),
      'X-Document-Kind': kind, 'X-Action-ID': actionId,
    },
  })
  sessionStorage.removeItem(key)
  return saved
}
