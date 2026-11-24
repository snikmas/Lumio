import {currentLanguage, t} from './language'
import catalogueCopy from './catalogue-copy.zh.json'
import requirements from '../../src/study_abroad/domain/catalogue_requirements.zh.json'

const copy: Readonly<Record<string, string>> = {...catalogueCopy, ...requirements}
const months = 'January February March April May June July August September October November December'.toLowerCase().split(' ')
const seasons: Record<string, string> = {spring: '春季', summer: '夏季', fall: '秋季', autumn: '秋季', winter: '冬季'}

export function catalogueText(value?: string | null): string {
  if (currentLanguage() === 'en') return value || ''
  return value && Object.hasOwn(copy, value) ? copy[value] : value || ''
}

export function intakeLabel(value?: string | null, fallback = '入学时间待确认'): string {
  if (!value) return t(fallback)
  if (currentLanguage() === 'en') return value
  const term = value.trim()
  const named = /^([a-z]+)\s+(\d{4})$/i.exec(term)
  if (named) {
    const name = named[1].toLowerCase()
    const month = months.indexOf(name)
    if (month !== -1) return `${named[2]} 年 ${month + 1} 月`
    if (Object.hasOwn(seasons, name)) return `${named[2]} 年${seasons[name]}`
  }
  const year = /^(?:AY\s*(\d{4}\/\d{2,4})|(\d{4}\/\d{2,4}) entry)$/i.exec(term)
  if (year) return `${year[1] || year[2]} 学年`
  return catalogueText(value)
}
