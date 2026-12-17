import {currentLanguage} from './language'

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
