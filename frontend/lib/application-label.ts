import {t} from './language'
import {intakeLabel} from './catalogue-display'
import type {ApplicationKind, Draft, Target} from './workspace-api'

export function selectedAwardName(draft: Draft) {
  if (draft.application_kind !== 'scholarship') return null
  return draft.scholarships.find(award => award.scholarship_id === draft.scholarship_target_id)?.name ?? null
}

export function applicationKindLabel(kind?: ApplicationKind, awardName?: string | null) {
  if (kind !== 'scholarship') return t("录取申请")
  return awardName ? t("奖学金申请：{0}", awardName) : t("奖学金申请")
}

export function applicationLabel(target: Target, kind?: ApplicationKind, awardName?: string | null, label = (value?: string | null) => value || '') {
  return [
    label(target.institution),
    label(target.programme),
    intakeLabel(target.intake),
    applicationKindLabel(kind, label(awardName)),
  ].filter(Boolean).join(' · ')
}
