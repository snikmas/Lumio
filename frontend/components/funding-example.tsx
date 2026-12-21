import {moneyText} from '@/lib/funding-costs'
import {exampleMonths, type FeeRange, type FundingExample} from '@/lib/funding-example'
import {copy} from './pen-explore-controls'
import styles from './funding-planner.module.css'

const cny = (value: number) => moneyText(value, 'CNY')

function price({low, high}: FeeRange) {
  return low === high ? cny(low) : cny(low) + '–' + cny(high).replace(/^CNY /, '')
}

function Balance({fees, ceiling}: {fees: FeeRange; ceiling: number | null}) {
  if (ceiling === null) return null
  const {low, high} = fees
  if (low > ceiling) {
    const gap = price({low:low - ceiling, high:high - ceiling})
    return <p className={styles.warning}>{copy(`${gap} over budget`, `超出预算 ${gap}`)}</p>
  }
  if (high > ceiling) return <p className={styles.warning}>{copy(
    `Up to ${cny(high - ceiling)} over budget`, `最多超出预算 ${cny(high - ceiling)}`)}</p>
  if (high === ceiling && low === ceiling) return <p className={styles.warning}>{copy(
    'No budget left for other costs', '已无预算支付其他费用')}</p>
  const left = price({low:ceiling - high, high:ceiling - low})
  return <p>{copy(`${left} left for other costs`, `剩余 ${left} 可用于其他费用`)}</p>
}

export function PublishedCosts({example}: {example: FundingExample}) {
  const {direct, awarded, ceiling, monthly, housing, insurance, tuition, directFee, awardFee, deposit} = example
  return <div className={styles.example}>
    <strong>{copy('Year 1 example · listed fees only', '首年费用示例 · 仅含已公布的项目')}</strong>
    <p>{monthly
      ? copy(`Room at ${price(monthly)}/month × ${exampleMonths} months. Confirm billable months.`,
        `按月租 ${price(monthly)}、${exampleMonths} 个月估算，请确认收费月数。`)
      : copy(`Triple room at ${price(housing)}/year. Confirm availability.`,
        `按三人间每年 ${price(housing)} 估算，请确认有无床位。`)}</p>
    <dl>
      <dt>{copy('Without award · direct self-funding', '无奖学金 · 直接自费申请')}</dt>
      <dd>{price(direct)}<Balance fees={direct} ceiling={ceiling}/></dd>
      {awarded && <><dt>{copy('If I win the tuition waiver', '若获得学费全免')}</dt>
        <dd>{price(awarded)}<Balance fees={awarded} ceiling={ceiling}/></dd></>}
    </dl>
    <p>{copy('Still to budget for', '另需预留')}{' · '}{monthly
      ? copy('food, travel, utilities, internet, visa and other costs.', '餐费、交通、水电、网络、签证及其他费用。')
      : copy('food, travel, visa and other costs.', '餐费、交通、签证及其他费用。')}</p>
    {deposit !== null && <p className={styles.warning}>{copy(
      `Set aside another ${cny(deposit)} for the deposit. Refund conditions apply.`,
      `另需预留 ${cny(deposit)} 押金，符合条件才可退还。`)}</p>}
    <details>
      <summary>{copy('How these subtotals work', '查看小计明细')}</summary>
      <p>{copy(`Room ${price(housing)} and insurance ${price(insurance)} for the year.`,
        `全年住宿费 ${price(housing)}，保险费 ${price(insurance)}。`)}</p>
      <p>{copy(`Self-funded applicants also pay ${cny(tuition)} tuition and a ${cny(directFee)} application fee.`,
        `直接自费申请另计学费 ${cny(tuition)} 和申请费 ${cny(directFee)}。`)}</p>
      {awarded && <p>{copy(`The waiver covers tuition only. The application fee is ${cny(awardFee)}.`,
        `奖学金仅免学费。申请费为 ${cny(awardFee)}。`)}</p>}
    </details>
  </div>
}
