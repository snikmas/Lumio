import type {AnswerCitation} from '@/components/answer-citations'

export type ReplyInline =
  | {kind: 'text'; text: string}
  | {kind: 'strong' | 'emphasis'; children: ReplyInline[]}
  | {kind: 'source'; text: string; href: string}
export type ReplyBlock =
  | {kind: 'paragraph'; children: ReplyInline[]}
  | {kind: 'list'; ordered: boolean; start: number; items: ReplyInline[][]}

function sourceUrl(value: string) {
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) ? url.href : null
  } catch { return null }
}

// Only links backed by this reply's structured, non-demo sources may be opened.
// All other syntax, including HTML, remains text for React to escape.
export function formatAssistantReply(text: string, citations: AnswerCitation[] = []): ReplyBlock[] {
  const sources = new Set(citations.filter(item => item.provenance !== 'fixture')
    .map(item => sourceUrl(item.url)).filter((url): url is string => url !== null))

  function inline(value: string): ReplyInline[] {
    const parts: ReplyInline[] = []
    const pattern = /\[([^\]\n]+)\]\(([^\s)]+)\)|\*\*([^*\n]+)\*\*|(?<![\p{L}\p{N}])__([^_\n]+)__(?![\p{L}\p{N}])|\*([^*\n]+)\*|(?<![\p{L}\p{N}])_([^_\n]+)_(?![\p{L}\p{N}])/gu
    let start = 0
    for (const match of value.matchAll(pattern)) {
      if (match.index > start) parts.push({kind: 'text', text: value.slice(start, match.index)})
      if (match[1]) {
        const href = sourceUrl(match[2])
        parts.push(href && sources.has(href)
          ? {kind: 'source', text: match[1], href}
          : {kind: 'text', text: match[0]})
      } else {
        parts.push({kind: match[3] || match[4] ? 'strong' : 'emphasis', children: [{kind: 'text', text: match[3] || match[4] || match[5] || match[6]}]})
      }
      start = match.index + match[0].length
    }
    if (start < value.length) parts.push({kind: 'text', text: value.slice(start)})
    return parts
  }

  const blocks: ReplyBlock[] = []
  let paragraph: string[] = []
  function flush() {
    if (paragraph.length) blocks.push({kind: 'paragraph', children: inline(paragraph.join('\n'))})
    paragraph = []
  }
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!line.trim()) { flush(); continue }
    const item = line.match(/^\s{0,3}(?:([-+*])\s+|(\d+)[.)]\s+)(.+)$/)
    if (!item) { paragraph.push(line); continue }
    flush()
    const ordered = Boolean(item[2])
    const previous = blocks.at(-1)
    if (previous?.kind === 'list' && previous.ordered === ordered) previous.items.push(inline(item[3]))
    else blocks.push({kind: 'list', ordered, start: ordered ? Number(item[2]) : 1, items: [inline(item[3])]})
  }
  flush()
  return blocks
}
