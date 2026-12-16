import {currentLanguage} from '@/lib/language'
import type {Assessment} from '@/lib/use-assessments'

type Source = Assessment['inputs']['data']['opportunities'][number]

export function targetDetails(kind: Source[string] | undefined, target: Source[string] | undefined) {
  const en = currentLanguage() === 'en'
  const category = kind === 'scholarship' ? en ? 'Scholarship' : '奖学金'
    : kind === 'programme' ? en ? 'Programme' : '课程' : ''
  const facts = target && typeof target === 'object' && !Array.isArray(target)
    ? [target.institution, target.campus, target.intake] : []
  return [category, ...facts].filter(item => typeof item === 'string' && item.trim()).join(' · ')
}

export function assessmentTarget(record: Assessment, id: string) {
  const source = record.inputs.data.opportunities.find(option => option.id === id)
  const label = record.inputs.opportunities.find(item => item.id === id)?.label ?? id
  return [label, targetDetails(source?.kind, source?.target)].filter(Boolean).join(' · ')
}

export function assessmentStatus(status: Assessment['status']) {
  return currentLanguage() === 'en' ? status : {
    preview: '预览', running: '评估中', cancelled: '已停止', succeeded: '已完成', failed: '失败', interrupted: '已中断',
  }[status]
}

export function assessmentDate(date: string) {
  return new Intl.DateTimeFormat(currentLanguage(), {dateStyle: 'medium', timeStyle: 'short'}).format(new Date(date))
}
