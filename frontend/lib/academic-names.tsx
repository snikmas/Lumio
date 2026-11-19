'use client'

import {createContext, useContext} from 'react'
import type {ApplicationKind, Target} from './workspace-api'
import {applicationLabel} from './application-label'

export const AcademicNames = createContext<Readonly<Record<string, string>> | undefined>(undefined)

export function useAcademicLabel(includeOriginal = true) {
  const names = useContext(AcademicNames)
  return (original?: string | null) => {
    if (!original) return ''
    const chinese = names && Object.hasOwn(names, original) ? names[original] : null
    return chinese && chinese !== original ? (includeOriginal ? `${chinese}（${original}）` : chinese) : original
  }
}

export function AcademicName({value}: {value?: string | null}) {
  const label = useAcademicLabel()
  return label(value)
}

export function OriginalAcademicNames({values}: {values: (string | null | undefined)[]}) {
  const chinese = useAcademicLabel(false)
  const originals = [...new Set(values.filter((value): value is string => !!value && chinese(value) !== value))]
  if (!originals.length) return null
  return <details className="academic-originals"><summary>查看外文名称</summary>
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
