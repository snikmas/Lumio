import {currentLanguage} from './language'

export function fileDetails(file: {document_id:string;size:number}) {
  const size = file.size.toLocaleString(currentLanguage() === 'en' ? 'en' : 'zh-CN')
  const bytes = currentLanguage() === 'en' ? (file.size === 1 ? 'byte' : 'bytes') : '字节'
  return `${size} ${bytes} · #${file.document_id.slice(-8)}`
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
