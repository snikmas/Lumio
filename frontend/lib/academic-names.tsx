'use client'

import {createContext, useContext} from 'react'
import type {ApplicationKind, Target} from './workspace-api'
import {applicationLabel} from './application-label'

export const AcademicNames = createContext<Readonly<Record<string, string>> | undefined>(undefined)

export function useAcademicLabel() {
  const names = useContext(AcademicNames)
  return (original?: string | null) => {
    if (!original) return ''
    const chinese = names && Object.hasOwn(names, original) ? names[original] : null
    return chinese && chinese !== original ? `${chinese}（${original}）` : original
  }
}

export function AcademicName({value}: {value?: string | null}) {
  const label = useAcademicLabel()
  return label(value)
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
