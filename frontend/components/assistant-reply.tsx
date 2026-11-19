import type {AnswerCitation} from './answer-citations'
import {formatAssistantReply, type ReplyInline} from '@/lib/assistant-message-format'
import styles from './agent-chat-panel.module.css'

function inline(parts: ReplyInline[]) {
  return parts.map((part, i) => part.kind === 'text' ? part.text
    : part.kind === 'source' ? <a key={i} href={part.href} target="_blank" rel="noreferrer">{part.text}</a>
    : part.kind === 'strong' ? <strong key={i}>{inline(part.children)}</strong>
    : <em key={i}>{inline(part.children)}</em>)
}

export default function AssistantReply({text, citations}: {text: string; citations?: AnswerCitation[]}) {
  return <div className={styles.reply}>{formatAssistantReply(text, citations).map((block, i) => {
    if (block.kind === 'paragraph') return <p key={i}>{inline(block.children)}</p>
    const items = block.items.map((item, j) => <li key={j}>{inline(item)}</li>)
    return block.ordered ? <ol key={i} start={block.start}>{items}</ol> : <ul key={i}>{items}</ul>
  })}</div>
}
