import {t, currentLanguage} from './language'
import {renderWriting, writingContent, type SavedWritingContent} from './writing-content'

export type WritingFormat = 'docx' | 'pdf' | 'txt'

export async function downloadWriting(draftId: string, version: number, format: WritingFormat) {
  const response = await fetch(`/api/writing/${draftId}/export?version=${version}&format=${format}`, {
    credentials: 'same-origin', cache: 'no-store',
  })
  if (!response.ok) {
    throw new Error(format === 'pdf' ? "PDF 暂时无法生成，请使用「打印 / 另存为 PDF」。" : "无法下载这个版本，请重新读取后再试。")
  }
  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = `draft-${draftId}-v${version}.${format}`
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function printWriting(title: string, version: number, revision: SavedWritingContent): Promise<void> {
  const printDocument = document.implementation.createHTMLDocument(`${title} · v${version}`)
  printDocument.documentElement.lang = currentLanguage()
  const css = printDocument.createElement('style')
  css.textContent = `
    @page { size: A4; margin: 18mm 18mm 20mm; }
    body { margin: 0; color: #171a19; font: 11pt/1.65 "Noto Sans CJK SC", "Noto Sans SC", "WenQuanYi Zen Hei", Arial, sans-serif; }
    header { font-size: 18pt; font-weight: bold; margin-bottom: 13pt; overflow-wrap: anywhere; break-after: avoid; }
    article { overflow-wrap: anywhere; white-space: pre-wrap; }
    p { margin: 0 0 8pt; orphans: 2; widows: 2; min-height: 1lh; }
    h1, h2 { line-height: 1.35; margin: 14pt 0 7pt; break-after: avoid; }
    h1 { font-size: 16pt; }
    h2 { font-size: 13pt; }
    ol, ul { margin: 5pt 0 8pt; padding-inline-start: 22pt; }
    li { orphans: 2; widows: 2; }
  `
  printDocument.head.append(css)
  const heading = printDocument.body.appendChild(printDocument.createElement('header'))
  heading.textContent = title
  const content = printDocument.body.appendChild(printDocument.createElement('article'))
  renderWriting(content, writingContent(revision))

  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe')
    frame.tabIndex = -1
    frame.setAttribute('aria-hidden', 'true')
    frame.title = t("打印已保存文稿")
    frame.style.cssText = 'position:fixed;width:1px;height:1px;inset:auto 0 0 auto;opacity:0;pointer-events:none;border:0'
    const timeout = window.setTimeout(() => {
      frame.remove()
      reject(new Error("无法打开打印，请再试一次。"))
    }, 10000)
    frame.addEventListener('load', () => {
      const windowToPrint = frame.contentWindow
      window.clearTimeout(timeout)
      if (!windowToPrint) {
        frame.remove()
        reject(new Error("无法打开打印，请再试一次。"))
        return
      }
      windowToPrint.addEventListener('afterprint', () => frame.remove(), {once: true})
      try {
        windowToPrint.print()
        resolve()
      } catch {
        frame.remove()
        reject(new Error("无法打开打印，请再试一次。"))
      }
      window.setTimeout(() => frame.remove(), 120000)
    }, {once: true})
    frame.srcdoc = '<!doctype html>' + printDocument.documentElement.outerHTML
    document.body.append(frame)
  })
}
