import {localizedLabels, t} from '../lib/language'
import {useChineseText} from '@/lib/chinese-display'
import {intakeLabel} from '@/lib/catalogue-display'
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
  review_method?: 'human_checked' | 'ai_assisted' | 'unspecified'
  source_version?: string | null
  provenance: 'maintained' | 'live' | 'fixture' | 'manual'
}

const provenanceLabels: Record<AnswerCitation['provenance'], string> = localizedLabels({
  manual: '操作人手动添加的来源（核对方式见申请记录）',
  maintained: '已维护的目录来源',
  live: '已保留的查询来源',
  fixture: '离线演示资料',
})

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
  const display = useChineseText()
  if (!citations?.length) return null
  return <details className={styles.citations}>
    <summary>{t("本次回答查阅的来源（")}{citations.length}）</summary>
    <ul>
      {citations.map(citation => {
        const href = sourceLink(citation)
        return <li key={`${citation.opportunity_id ?? ''}/${citation.evidence_id}`}>
          <strong>{display(citation.title)}</strong>
          <span>{citation.provenance === 'manual' && citation.review_method === 'human_checked' ? t("操作人声明已查阅官方原文") : citation.provenance === 'manual' && citation.review_method === 'ai_assisted' ? t("AI 辅助录入，未作人工核验声明") : provenanceLabels[citation.provenance]} {t("· 核对日期")} {citation.checked_at.slice(0, 10)}</span>
          {citation.intake && <span>{t("入学时间")} {intakeLabel(citation.intake)}</span>}
          {citation.applicability && <span>{t("适用范围")} {display(citation.applicability)}</span>}
          <blockquote>{citation.excerpt}</blockquote>
          {href && (citation.provenance === 'fixture'
            ? <span className={styles.fixtureUrl}>{href}</span>
            : <a href={href} target="_blank" rel="noreferrer">{t("打开原始来源")}</a>)}
        </li>
      })}
    </ul>
  </details>
}
