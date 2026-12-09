import {t} from '../lib/language'
import type {AnswerCitation} from './answer-citations'
import {formatAssistantReply, type ReplyInline} from '@/lib/assistant-message-format'
import {useChineseText} from '@/lib/chinese-display'
import styles from './agent-chat-panel.module.css'

export default function AssistantReply({text, original, citations}: {text: string; original?: string; citations?: AnswerCitation[]}) {
  const chinese = useChineseText(false)
  let translated = false
  function inline(parts: ReplyInline[]): React.ReactNode[] {
    return parts.map((part, i) => {
      if (part.kind === 'text' || part.kind === 'source') {
        const value = chinese(part.text)
        if (value !== part.text) translated = true
        return part.kind === 'text' ? value : <a key={i} href={part.href} target="_blank" rel="noreferrer">{value}</a>
      }
      return part.kind === 'strong' ? <strong key={i}>{inline(part.children)}</strong> : <em key={i}>{inline(part.children)}</em>
    })
  }
  const blocks = formatAssistantReply(text, citations).map((block, i) => {
    if (block.kind === 'paragraph') return <p key={i}>{inline(block.children)}</p>
    const items = block.items.map((item, j) => <li key={j}>{inline(item)}</li>)
    return block.ordered ? <ol key={i} start={block.start}>{items}</ol> : <ul key={i}>{items}</ul>
  })
  return <><div className={styles.reply}>{blocks}</div>
    {(original || translated) && <details className={styles.diagnostics}>
      <summary>{translated ? t("本机参考译文 · 查看原始回复") : t("查看原始回复")}</summary><p>{original || text}</p>
    </details>}
  </>
}
