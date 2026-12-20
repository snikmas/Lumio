import {currentLanguage} from './language'

export function fileDetails(file: {document_id:string;size:number;uploaded_at?:string}) {
  const size = file.size.toLocaleString(currentLanguage() === 'en' ? 'en' : 'zh-CN')
  const bytes = currentLanguage() === 'en' ? (file.size === 1 ? 'byte' : 'bytes') : '字节'
  const identity = `${size} ${bytes} · #${file.document_id.slice(-8)}`
  if (!file.uploaded_at) return identity
  const english = currentLanguage() === 'en'
  const timestamp = new Date(file.uploaded_at).toLocaleString(english ? 'en-GB' : 'zh-CN', {
    dateStyle:'medium', timeStyle:'medium',
  })
  return `${identity} · ${english ? 'Uploaded' : '上传于'} ${timestamp}`
}

interface FileIdentity {
  document_id: string
  filename: string
  display_name?: string | null
}

export function duplicateFileName(file: FileIdentity, files: FileIdentity[]) {
  const name = file.display_name || file.filename
  return files.some(other => other.document_id !== file.document_id &&
    (other.filename === file.filename || (other.display_name || other.filename) === name))
}
