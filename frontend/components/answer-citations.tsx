import styles from './answer-citations.module.css'

export type AnswerCitation = {
  evidence_id: string
  opportunity_id: string | null
  title: string
  url: string
  excerpt: string
  checked_at: string
  applicability: string | null
  intake: string | null
  provenance: 'maintained' | 'live' | 'fixture'
}

const provenanceLabels: Record<AnswerCitation['provenance'], string> = {
  maintained: '已维护的目录来源',
  live: '已保留的查询来源',
  fixture: '离线演示资料',
}

function sourceLink(citation: AnswerCitation) {
  try {
    const url = new URL(citation.url)
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href
  } catch {
    return null
  }
  return null
}

export default function AnswerCitations({citations}: {citations?: AnswerCitation[]}) {
  if (!citations?.length) return null
  return <details className={styles.citations}>
    <summary>本次回答查阅的来源（{citations.length}）</summary>
    <ul>
      {citations.map(citation => {
        const href = sourceLink(citation)
        return <li key={`${citation.opportunity_id ?? ''}/${citation.evidence_id}`}>
          <strong>{citation.title}</strong>
          <span>{provenanceLabels[citation.provenance]} · 核对日期 {citation.checked_at.slice(0, 10)}</span>
          {citation.intake && <span>入学时间 {citation.intake}</span>}
          {citation.applicability && <span>适用范围 {citation.applicability}</span>}
          <blockquote>{citation.excerpt}</blockquote>
          {href && (citation.provenance === 'fixture'
            ? <span className={styles.fixtureUrl}>{href}</span>
            : <a href={href} target="_blank" rel="noreferrer">打开原始来源</a>)}
        </li>
      })}
    </ul>
  </details>
}
