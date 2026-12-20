'use client'

import {useState} from 'react'
import {moneyText, moneyPattern, type Estimate} from '@/lib/funding-costs'
import type {Lead, ReviewedFees} from '@/lib/funding-routes'
import {copy} from './pen-explore-controls'
import styles from './funding-planner.module.css'

const cny = (amount: number) => moneyText(amount * 100, 'CNY')

export function ReviewedFeeChoices({fees, lead, setPlan}: {
  fees: ReviewedFees
  lead: Lead
  setPlan: (patch: Partial<Estimate>) => void
}) {
  const {estimate, route, award} = lead
  const [choice, setChoice] = useState('')
  const [months, setMonths] = useState('')
  const waiver = award?.linked && award.url === route.review?.awardUrl
  const application = waiver ? fees.application_cny : !award ? fees.self_funded_application_cny : undefined
  const rate = Number(choice)
  const monthly = fees.monthly_room_cny?.includes(rate)
  const housing = choice === 'triple' ? fees.annual_triple_room_cny
    : monthly && months ? rate * Number(months) : undefined
  function offer(key: 'housing' | 'insurance' | 'other' | 'upfront', label: string, amount: number) {
    if (!moneyPattern.test(String(amount))) return null
    const current = key === 'upfront' ? estimate.upfront : estimate.lines[key].cost
    const selected = current !== '' && Number(current) === amount
    const replace = key === 'insurance' && !selected && current !== '' &&
      fees.annual_insurance_cny.includes(Number(current))
    const apply = () => {
      if (current && !replace) return
      if (key === 'upfront') setPlan({upfront: String(amount)})
      else setPlan({lines: {...estimate.lines, [key]: {...estimate.lines[key], cost: String(amount)}}})
    }
    return <button key={key + amount} type="button" disabled={Boolean(current) && !replace} onClick={apply}>
      {replace ? copy(`Replace ${cny(Number(current))} with`, `将 ${cny(Number(current))} 改为`)
        : selected ? copy('Applied', '已采用') : copy('Use', '采用')} · {label} · {cny(amount)}
    </button>
  }
  if (estimate.currency !== 'CNY') return null
  return <details className={styles.coverage}>
    <summary>{copy('Use listed fees', '采用已公布的费用')}</summary>
    <p>{copy('Confirm each amount. You can switch between listed insurance rates.', '请逐项确认金额。可切换已列出的保险费率。')}</p>
    <div className={styles.fields}>
      <label>{copy('Accommodation', '住宿选择')}
        <select value={choice} onChange={event => {setChoice(event.target.value); setMonths('')}}>
          <option value="">{copy('Choose a room or enter your own cost', '选择房型或自行填写费用')}</option>
          {fees.annual_triple_room_cny && <option value="triple">
            {copy('Triple room per year', '三人间每年')} · {cny(fees.annual_triple_room_cny)}
          </option>}
          {fees.monthly_room_cny?.map(rate => <option key={rate} value={rate}>
            {copy('Room per month', '每月住宿费')} · {cny(rate)}
          </option>)}
        </select>
      </label>
      {monthly && <label>{copy('Billable months', '收费月数')}
        <select value={months} onChange={event => setMonths(event.target.value)}>
          <option value="">{copy('Choose months', '选择月数')}</option>
          {Array.from({length: 12}, (_, index) => <option key={index}>{index + 1}</option>)}
        </select>
      </label>}
      {housing && offer('housing', copy('Housing', '住宿费'), housing)}
    </div>
    {monthly && <p>{copy('Confirm your room rate. Add utilities and internet separately.', '请确认房费，水电费和网费另计。')}</p>}
    {fees.annual_insurance_cny.length > 1 && <p>{copy('Insurance varies by plan. Confirm your rate before using either end of the range.',
      '保险费因方案而异。采用区间上下限前，请核实适用的保费。')}</p>}
    <div className={styles.actions}>
      {fees.annual_insurance_cny.map(amount => offer('insurance', copy('Annual insurance', '年度保险费'), amount))}
      {application && offer('other', copy('Application fee', '申请费'), application)}
      {waiver && fees.refundable_deposit_cny && offer('upfront',
        copy('Deposit as upfront cash', '押金计入预付款'), fees.refundable_deposit_cny)}
    </div>
    {application && <p>{copy('Add any other fees to the application fee in “Fees & other costs”.',
      '如有其他费用，请与申请费合计后填入“申请费及其他”。')}</p>}
    {waiver && fees.refundable_deposit_cny && <p>{copy('Check registration and refund conditions before paying the deposit.',
      '支付押金前，请确认报到和退款条件。')}</p>}
  </details>
}
