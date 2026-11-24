'use client'

import {t} from './language'
import {useChineseText} from './chinese-display'
import type {ApplicationKind, Target} from './workspace-api'
import {applicationLabel} from './application-label'

export const useAcademicLabel = useChineseText

export function AcademicName({value}: {value?: string | null}) {
  const label = useAcademicLabel()
  return label(value)
}

export function OriginalAcademicNames({values}: {values: (string | null | undefined)[]}) {
  const chinese = useAcademicLabel()
  const originals = [...new Set(values.filter((value): value is string => !!value && chinese(value) !== value))]
  if (!originals.length) return null
  return <details className="academic-originals"><summary>{t("查看外文名称")}</summary>
    {originals.map(value => <p key={value}>{value}</p>)}
  </details>
}

export function useApplicationLabel() {
  const label = useAcademicLabel()
  return (target: Target, kind?: ApplicationKind, award?: string | null) =>
    applicationLabel(target, kind, award, label)
}

export function useWorkflowLabel() {
  const label = useAcademicLabel()
  // Preparation records use " / " between the original institution and programme.
  return (original?: string | null) => original?.split(' / ').map(label).join(' / ') || ''
}
