import {currentLanguage} from './language'
import {benefitTerms, cataloguePassed, catalogueMilestones, feeTerms, formatMoney, type Opportunity, type SavedItem} from './catalogue'
import {sourceCalendarDay} from './catalogue-clock'
import {catalogueText} from './catalogue-display'

export type Money = {amount: string | null; currency: string}

const en = () => currentLanguage() === 'en'
const copy = (english: string, chinese: string) => en() ? english : chinese

export function money(value: Money | null) {
  return value ? formatMoney(value) : '—'
}

type Fee = Opportunity['fees'][number]

export function tuitionFees(item: Opportunity) {
  return [...item.fees, ...item.catalogue.costs].filter((fee: Fee) =>
    fee.fee_category === 'tuition' || (!fee.fee_category && /tuition|学费/i.test(fee.description)))
}

export function opportunityValue(item: Opportunity) {
  if (item.kind === 'scholarship') {
    const benefits = item.scholarship?.benefits.map(benefit => {
      if (benefit.money?.amount != null || benefit.tuition_percent != null) return benefitTerms(benefit)
      return catalogueText(benefit.description).trim()
    }).filter(Boolean)
    return [...new Set(benefits)].join(' / ') || copy('Check terms', '请核实资助条款')
  }
  const fees = tuitionFees(item).map(fee => [feeTerms(fee), catalogueText(fee.student_category)]
    .filter(Boolean).join(' · '))
  return [...new Set(fees)].join(' / ') || copy('Tuition unverified', '学费待核实')
}

export function originalBenefit(item: Opportunity) {
  if (item.kind !== 'scholarship') return ''
  const original = item.scholarship?.benefits.map(benefit => benefit.description).join(' / ') ?? ''
  return original === opportunityValue(item) ? '' : original
}

export function savedSourceWarning(saved?: SavedItem) {
  if (saved?.current === null) return copy('Saved copy only. Check the official source for current terms and dates.',
    '仅显示收藏时的记录。请查看官网，核实最新条款和日期。')
  return saved?.stale ? copy('Recheck the source for current terms and dates.', '请重新核对来源，确认最新条款和日期。') : ''
}

export function opportunityDates(item: Opportunity, when: Date | string, saved?: SavedItem) {
  return catalogueMilestones(item, when).map(event => {
    const funding = event.event === 'funding_application'
    const opening = event.phase === 'opening'
    const today = sourceCalendarDay(event, when)
    const passed = cataloguePassed(event, when)
    const purpose = opening
      ? funding ? copy('Funding opens', '资助申请开放') : copy('Admission opens', '入学申请开放')
      : funding ? copy('Funding closes', '资助申请截止') : copy('Admission closes', '入学申请截止')
    const label = [purpose, event.date, event.time, event.timezone || copy('Check time zone', '时区待核实'),
      passed && copy('Date passed', '日期已过')].filter(Boolean).join(' · ')
    const days = today === null ? null : (Date.parse(event.date) - Date.parse(today)) / 86_400_000
    const countdown = saved?.current === null || opening || passed || days === null || days > 14 ? null
      : !days ? copy('Due today', '今日截止')
      : copy(`Due in ${days} ${days === 1 ? 'day' : 'days'}`, `${days} 天后截止`)
    return {label, countdown, event}
  })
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
