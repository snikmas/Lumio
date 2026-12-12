import {currentLanguage} from './language'
import type {Opportunity} from './catalogue'

export type Money = {amount: string | null; currency: string}

const en = () => currentLanguage() === 'en'

export function tuitionOf(item?: Opportunity | null): Money | null {
  if (!item) return null
  const fees = [...(item.fees ?? []), ...(item.catalogue?.costs ?? [])]
    .filter(fee => (fee as {fee_category?: string}).fee_category !== 'application')
    .filter(fee => fee.money?.amount && Number(fee.money.amount) > 0)
    .map(fee => ({amount: fee.money.amount as string, currency: fee.money.currency || ''}))
  if (!fees.length) return null
  return fees.sort((a, b) => Number(a.amount) - Number(b.amount))[0]
}

export function money(value: Money | null) {
  if (!value) return '—'
  const amount = Number(value.amount)
  if (!Number.isFinite(amount)) return value.amount || '—'
  const symbol: Record<string, string> = {
    GBP: '£', USD: '$', EUR: '€', CNY: '¥', RMB: '¥', AUD: 'A$', CAD: 'C$',
    SGD: 'S$', HKD: 'HK$', JPY: '¥', KRW: '₩', CHF: 'CHF ', SEK: 'kr ',
  }
  const rounded = amount >= 10000 ? Math.round(amount / 100) * 100 : Math.round(amount)
  return `${symbol[value.currency] ?? `${value.currency} `}${rounded.toLocaleString('en-GB')}`
}

export function lengthOf(item?: Opportunity | null) {
  if (!item) return null
  const mode = item.target.study_mode || ''
  const months = mode.match(/(\d+)\s*month/i)
  if (months) return `${months[1]} ${en() ? 'mo' : '个月'}`
  const years = mode.match(/(\d+)\s*year/i)
  if (years) return `${years[1]} ${en() ? 'yr' : '年'}`
  return null
}

export function shortDate(date?: string | null) {
  if (!date) return null
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return null
  return new Intl.DateTimeFormat(en() ? 'en' : 'zh-CN', {day: 'numeric', month: 'short', timeZone: 'UTC'}).format(parsed)
}

export function daysUntil(date?: string | null) {
  if (!date) return null
  const target = Date.parse(`${date}T00:00:00Z`)
  if (Number.isNaN(target)) return null
  const today = Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z')
  return Math.round((target - today) / 86_400_000)
}
