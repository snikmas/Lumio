import { localizedLabels,t } from '@/lib/language'
import { intakeLabel,type ProfileFields } from '@/lib/profile-editor'

export const labels: Record<keyof ProfileFields, string> = localizedLabels({
  education: '教育背景', school: '就读或毕业学校', prior_major: '原专业',
  background: '相关经历与成绩', degree_goal: '目标学位', subject_goal: '意向专业',
  intended_subject: '意向专业', destinations: '意向国家或地区', destination_choices: '意向国家或地区',
  intake_goal: '预计入学时间', intake_choice: '预计入学时间',
  study_preferences: '学习偏好与个人目标', budget: '预算',
})

export const degreeNames = localizedLabels({bachelor: '本科', master: '硕士', phd: '博士'})

export const budgetPeriods = localizedLabels({year: '每年', month: '每月', total: '整个课程'})

export function savedFields(fields: ProfileFields, chinese: (value?: string | null) => string) {
  return [
    {label: labels.school, value: formatValue(chinese(fields.school?.label))},
    {label: labels.prior_major, value: formatValue(chinese(fields.prior_major?.label))},
    {label: labels.education, value: formatValue(fields.education)},
    {label: labels.background, value: formatValue(fields.background)},
    {label: labels.degree_goal, value: formatValue(fields.degree_goal)},
    {label: labels.intended_subject, value: formatValue(chinese(fields.intended_subject?.label ?? fields.subject_goal))},
    {label: labels.destination_choices, value: formatValue(fields.destination_choices?.map(choice => choice.label) ?? fields.destinations)},
    {label: labels.intake_choice, value: fields.intake_choice ? intakeLabel(fields.intake_choice) : formatValue(fields.intake_goal)},
    {label: labels.study_preferences, value: formatValue(fields.study_preferences)},
    {label: labels.budget, value: formatValue(fields.budget)},
  ]
}

export function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return t("未填写")
  if (Array.isArray(value)) return value.join('、') || t("未填写")
  if (typeof value === 'object') {
    const budget = value as NonNullable<ProfileFields['budget']>
    return `${budget.amount} ${budget.currency} ${budgetPeriods[budget.period as keyof typeof budgetPeriods]}`
  }
  const label = String(value)
  return degreeNames[label as keyof typeof degreeNames] ?? label
}
