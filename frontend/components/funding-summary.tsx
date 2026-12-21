'use client'

import {registrationGuidance} from '@/lib/programme-references'
import {CourseContext} from './programme-reference'

import type {Ref} from 'react'
import {fundingExample} from '@/lib/funding-example'
import {PublishedCosts} from './funding-example'
import {fundingTerm} from '@/lib/funding-terms'
import {calendarDay} from '@/lib/calendar-day'
import {countryLabel, degreeLabels} from '@/lib/catalogue'
import {minorUnits, moneyText, type BudgetGroup, type Limit} from '@/lib/funding-costs'
import {actionDate, sourceDeadline, compareLeads, coverageCounts, leadKey, type Lead, type ListedRoute} from '@/lib/funding-routes'
import {expenseName, SourceLink, type useLeadAwards} from './funding-editor'
import {copy} from './pen-explore-controls'
import {SaveComparison} from './workspace-funding'
import styles from './funding-planner.module.css'

export function timingName(kind: string) {
  const names: Record<string, string> = {prerequisite: copy('Test or nomination', '考试或提名'), deposit: copy('Deposit', '押金'),
    admission: copy('Admission', '入学申请'), funding: copy('Funding', '奖学金申请')}
  return names[kind] ?? kind
}

export function timingStatus(date: string, today: string) {
  return date < today ? copy('Overdue · recheck', '已过期 · 请核实')
    : date === today ? copy('Due today', '今日到期') : copy('Upcoming', '即将到期')
}

function groupLabel(group: BudgetGroup) {
  return {
    now: copy('Within budget now', '目前预算内'), win: copy('Only if I win', '仅获奖后可负担'),
    unknown: copy('Cost still unclear', '费用仍不明确'), over: copy('Still over budget', '仍超出预算'),
  }[group]
}

export function WaiverTerms() {
  return <p>{copy('Tuition only if awarded. Competitive, with annual review.', '仅获奖后免学费，需竞争评选和年度审核。')}</p>
}

const deposit = /\bdeposits?\b|押金|保证金|留位费/i
const refund = /refund|退还|退款|不退/i
const exclusivity = /simultaneous|concurrent|cannot be combined|mutually exclusive|other (?:awards?|scholarships?)|同时申请|重复申请|兼得|其他奖学金|叠加/i
const renewal = /\brenew(?:al|able|ed)?\b|annual review|续期|续领|年度审核|年审/i

function importantTerm(text: string) {
  return deposit.test(text) || refund.test(text) || exclusivity.test(text) || renewal.test(text)
}

function ComparisonTerms({lead, waiver}: {lead: Lead; waiver: boolean}) {
  const {route, award, estimate} = lead
  const reviewed = route.review ? copy(route.review.terms, route.review.termsZh) : ''
  // Keep the surrounding source text with any exception or refund condition.
  const indexed = [...route.terms, ...(!waiver && award ? award.terms : [])]
    .filter(term => importantTerm(term) && !reviewed.includes(term)).map(fundingTerm)
  const terms = [...new Set([reviewed, ...indexed].filter(Boolean))]
  if (!terms.length) return null
  return <div className={styles.coverage}>
    {terms.map(term => <p key={term}>{term.split(/(?<=[。！？!?])|(?<=\.)(?=\s)/).map((sentence, index) =>
      importantTerm(sentence) ? <strong key={index}>{sentence}</strong> : sentence
    )}</p>)}
    {terms.some(term => deposit.test(term)) && <p>
      {copy('Keep refundable deposits separate from annual costs.', '可退押金请与年度费用分开计算。')}{' '}
      {!estimate.deposit && (deposit.test(reviewed)
        ? copy('Confirm when the deposit is due.', '请核实押金支付日期。')
        : copy('If you owe a deposit, check when it’s due.', '如需缴纳押金，请核实支付日期。'))}
    </p>}
  </div>
}

export function leadTitle(lead: Lead) {
  const {route, intake} = lead
  return [route.review ? copy(route.title, route.review.alternateName) : route.title, degreeLabels[route.level] || route.level, intake, route.campus].filter(Boolean).join(' · ')
}

export function FundingSummary({leads, limit, today, active, select, remove, exclusions, selectedCard, changeNote, directories, listings}: {
  listings?: (ListedRoute | undefined)[]
  directories?: ReturnType<typeof useLeadAwards>[]
  selectedCard: Ref<HTMLHeadingElement>; changeNote: (note: string) => void
  leads: Lead[]; exclusions: string[]; limit: Limit; today: string | Date; active: number
  select: (index: number, award?: NonNullable<Lead['award']>) => void; remove: (index: number) => void
}) {
  const ranked = compareLeads(leads, limit, today)
    .sort((a, b) => Number(Boolean(exclusions[a.index])) - Number(Boolean(exclusions[b.index])))
  const inScope = ranked.filter(row => !exclusions[row.index] && !row.timing.elapsed.length)
  const examples = leads.map((lead, index) => exclusions[index] ? null : fundingExample(lead, listings?.[index], limit))
  const plans = inScope.filter(row => row.lead.award && !examples[row.index]).map(row => row.lead.estimate)
  const unknown = copy('Unknown', '未知')
  const maximum = minorUnits(limit.amount)
  const shortfalls = inScope.filter(row => row.result.group === 'over')
  const closest = shortfalls.length > 1 ? shortfalls[0] : undefined
  const hasMatch = inScope.some(row => ['now', 'win'].includes(row.result.group))
  return <>
    {!limit.amount && inScope.some(row => row.lead.estimate.lines.tuition.cost || examples[row.index]) &&
      <p>{copy('Enter your budget to check the gap. Saved versions leave it out.', '请填写预算以查看差额。保存的版本不含个人预算。')}</p>}
    {maximum !== null && <p>{limit.period === 'total' ? copy('Degree budget', '全学程预算')
      : limit.period === 'month' ? copy('Monthly budget', '每月预算') : copy('Annual budget', '年度预算')}
      {' · '}{moneyText(maximum, limit.currency)}</p>}
    <div className={styles.results}>
      {ranked.map(({lead, index, result, timing}) => {
        const {route, award, estimate} = lead
        const {review} = route
        const directory = directories?.[index]
        const choices = directory?.checked ? directory.options : []
        const waiver = review && award?.linked && award.url === review.awardUrl
        const first = timing.first
        const firstAdmission = first?.kind === 'admission' && first.date === route.deadline
        const firstFunding = first?.kind === 'funding'
        const registration = registrationGuidance(route) && !route.deadline
        const admissionLabel = review || registration ? copy('Final admission deadline', '最终申请截止日') : timingName('admission')
        const firstLabel = firstAdmission ? admissionLabel
          : first?.kind === 'admission' ? copy('Next batch', '下一批次') : first && timingName(first.kind)
        const scheduled = timing.check?.kind === 'admission' || (timing.check?.kind === 'funding' && waiver)
        const beijing = scheduled && review?.timeZone === 'Asia/Shanghai'
        const action = review ? copy(review.nextCheck, review.nextCheckZh) : ''
        const price = (amount: number) => moneyText(amount, estimate.currency)
        const lower = copy('At least ', '至少 ')
        const upfront = minorUnits(estimate.upfront)
        const pending = result.missing[0] ?? result.unclear[0]
        const conflict = timing.elapsed.length > 0
        const example = conflict ? null : examples[index]
        const lowerBound = result.minimumUnfundedGap === null ? null
          : copy(`At least ${price(result.minimumUnfundedGap)} over without funding`,
            `无资助时至少超出预算 ${price(result.minimumUnfundedGap)}`)
        const check = timing.check
        const clock = firstFunding ? award?.closing : firstAdmission ? route.closing : null
        const timeHint = clock?.timezone ? (clock.time ? copy('Verify against the source', '请核对官方来源') : copy('Confirm closing hour', '请核实截止时刻'))
          : beijing ? copy('Beijing time · confirm closing hour', '北京时间 · 请核实截止时刻') : copy('Time zone unverified', '时区未核实')
        const deadlineCheck = check?.kind === 'funding' ? copy('Confirm the funding deadline', '核实奖学金申请截止日期')
          : check?.kind === 'admission' && timing.batch ? copy('Confirm the next admission batch', '核实下一批次的申请截止日期')
          : check?.kind === 'admission' ? copy('Confirm the admission deadline', '核实入学申请截止日期') : null
        const next = deadlineCheck || (check
          ? copy('Check ', '核实') + timingName(check.kind) + ' · ' + check.date
          : conflict ? copy('Check the next intake and closing dates', '核实下一入学批次和截止日期')
          : pending ? copy('Verify ', '核实') + expenseName(pending)
          : limit.period === 'total' && result.fullBefore === null ? copy('Check later years', '核实后续学年')
          : copy('Confirm requirements and timing', '确认要求与时间'))
        const reminder = !check ? next : deadlineCheck ? deadlineCheck + ' · ' + actionDate(lead, check)
          : copy('Check your planned date for ', '核实个人计划日期 · ') + timingName(check.kind)
        const nextCheck = action && scheduled ? action + ' ' + reminder : reminder
        const budgetStatus = maximum === null && result.complete && (!award || result.funded)
          ? copy('Enter a budget to compare', '填写预算后比较') : groupLabel(result.group)
        const openQuestions = [
          exclusions[index],
          !route.level && copy('Which degree level is offered?', '提供哪个学位层次？'),
          !route.campus && copy('Which campus offers this programme?', '哪个校区开设此项目？'),
          !route.intake && !registration && copy('Is the planned intake available?', '计划入学批次是否开放？'),
          award ? copy('Does the award cover this programme, campus and intake?', '此奖项是否适用于该项目、校区和入学批次？')
            : copy('Which awards are available for this programme?', '此项目有哪些可申请的奖项？'),
          registration ? copy('Are there steps due after registration for my intake?', '我申请的批次在注册后还有哪些步骤和时限？')
            : beijing ? copy('What is the exact closing hour in Beijing time?', '北京时间几点截止？') :
          copy('What are the current deadlines and time zones?', '当前截止时间和时区是什么？'),
          result.missing.length > 0 && copy(
            'What are the costs for these items? ' + result.missing.map(expenseName).join(', '),
            '这些费用各是多少？' + result.missing.map(expenseName).join('、')),
          result.unclear.length > 0 && copy(
            'How much of each cost is covered? ' + result.unclear.map(expenseName).join(', '),
            '以下费用各能获得多少资助？' + result.unclear.map(expenseName).join('、')),
        ].filter((value): value is string => Boolean(value))
        return <section key={index} className={styles.option} data-active={active === index}>
          <h3 tabIndex={-1} ref={active === index ? selectedCard : undefined}>{route.university}</h3>
          <p>{leadTitle(lead)} · {countryLabel(route.country)}</p>
          {!example && <>
            <div className={styles.status} data-group={conflict || exclusions[index] || lowerBound ? 'over' : result.group}>
              {exclusions[index] || (conflict ? copy('Recheck dates', '请核实日期') : lowerBound ?? budgetStatus)}
            </div>
            {(conflict || exclusions[index]) && lowerBound && <p className={styles.warning}>{lowerBound}</p>}
            {award && lowerBound && result.minimumGap === null && <p>{copy('Cost if awarded still unclear', '获奖后费用仍待核实')}</p>}
            {award && result.minimumGap !== null && <p className={styles.warning}>
              {copy(`At least ${price(result.minimumGap)} over if awarded`, `获奖后仍至少超出预算 ${price(result.minimumGap)}`)}
            </p>}
          </>}
          <CourseContext route={route}/>
          {!route.campus && <p>{copy('Campus unverified', '校区未核实')}{route.location && ' · ' + copy('University city', '学校城市') + ' ' + route.location}</p>}
          <p>{waiver ? copy(award.title, review.awardZh) : award ? copy(award.titleEn || award.title, award.titleZh || award.title) : copy('No award selected', '未选择奖学金')}</p>
          {!award && choices.length > 0 && <>
            <p>{copy('Eligibility unverified', '申请资格待核实')}{choices.length === 1 && ' · ' + choices[0].title}</p>
            <button type="button" onClick={() => select(index, choices.length === 1 ? choices[0] : undefined)}>
              {copy(choices.length === 1 ? 'Compare with this award' : `Check ${choices.length} possible awards`,
                choices.length === 1 ? '加入此奖项进行比较' : `查看 ${choices.length} 项待核实的奖学金`)}
            </button>
          </>}
          {!award && directory?.loading && <p>{copy('Checking award listings…', '正在查找奖学金…')}</p>}
          {!award && directory?.error && <button type="button" onClick={directory.reload}>
            {copy('Retry award search', '重新查找奖学金')}
          </button>}
          {waiver && <WaiverTerms/>}
          {route.review && route.country === 'China' && <p className={styles.warning}>{copy(
            'International admissions. Check citizenship requirements.',
            '面向国际学生招生，请先核实国籍要求。')}</p>}
          {award && !waiver && <p className={styles.warning}>{award.linked
            ? copy('Check eligibility for this intake before relying on the award.', '请核实该入学批次的奖项申请资格。')
            : copy('Programme eligibility unverified', '项目资助资格未核实')}</p>}
          {example ? <PublishedCosts example={example}/> : <>
            {result.knownBefore || (result.knownAfter && (result.funded || result.after > 0)) ? <dl>
              <dt>{copy('Year 1 without award', '首年无资助')}</dt>
              <dd>{result.knownBefore && (result.complete || result.before > 0) ? (result.complete ? '' : lower) + price(result.before) : unknown}</dd>
              {award && <><dt>{copy('Year 1 if I win', '首年获奖后')}</dt>
              <dd>{result.knownAfter && (result.funded || result.after > 0)
                ? (result.funded ? '' : lower) + price(result.after)
                : waiver ? copy('Confirm living costs and fees', '请核实生活费和其他费用')
                : copy('Check award coverage', '请核实资助范围')}</dd></>}
            </dl> : <p>{copy('Check first-year tuition for your intake on the programme page.', '请在项目官网核实该入学批次的首年学费。')}</p>}
            {result.missing.length > 0 && <p className={styles.warning}>
              {copy('Add missing costs', '请补充费用')} · {result.missing.map(expenseName).join(copy(', ', '、'))}
            </p>}
          </>}
          {limit.period === 'total' && <p>{copy('Degree totals', '全学程总额')} · {result.fullBefore === null ? unknown : price(result.fullBefore)}{award && <> / {result.fullAfter === null ? unknown : price(result.fullAfter)}</>}</p>}
          {!hasMatch && closest?.index === index && <strong>{copy('Smallest estimated gap so far', '目前估算的最小差额')}</strong>}
          {result.unfundedGap !== null && result.unfundedGap > 0 && award && <p>{copy('Without award, short by ', '未获奖时差额 ')}{price(result.unfundedGap)}</p>}
          {result.gap !== null && result.gap > 0 && <p className={styles.warning}>{copy('Still needed ', '仍需 ')}{price(result.gap)}</p>}
          {result.crossesRange && <p>{copy('Needs the upper end of your budget range.', '需要动用预算范围的较高部分。')}</p>}
          {limit.currency !== (example ? 'CNY' : estimate.currency) && <p className={styles.warning}>{copy('Different currencies. No conversion applied.', '币种不同，未换算。')}</p>}
          <p><strong>{copy('Next', '下一步')}</strong> · {action && scheduled ? action : next}</p>
          {first && <p><strong>{copy('First due', '最早到期')}</strong> · {firstLabel} {actionDate(lead, first)}</p>}
          {!firstAdmission && <p>{admissionLabel} · {sourceDeadline(route) || unknown}</p>}
          {review && review.batches.length > 0 && <details>
            <summary>{copy('Admission batches', '入学申请批次')}</summary>
            {review.batches.map(date => <p key={date}>{date} · {timingStatus(date, calendarDay(today, review.timeZone))}</p>)}
          </details>}
          {award && !firstFunding && <p>{timingName('funding')} · {sourceDeadline(award) || unknown}</p>}
          {conflict && <p className={styles.warning}>{copy('Date passed', '日期已过')} {timing.elapsed.map(item => timingName(item.kind)).join(', ')}</p>}
          {timing.check && <p className={styles.warning}>{copy('Unconfirmed date', '日期未确认')}
            {timing.day && <> · {timingStatus(timing.check.date, timing.day)}</>} · {timeHint}</p>}
          {timing.beforeDecision && <p className={styles.warning}>{copy('Deposit due before the award decision. Check refund terms.', '押金早于获奖结果，请核实退款条款。')}</p>}
          {timing.beforePayment && <p className={styles.warning}>{copy('Deposit due before funding arrives.', '押金须在资助到账前支付。')}</p>}
          {upfront !== null && <p>{copy('Upfront', '预付')} · {price(upfront)} · {copy('Separate from first-year costs', '与首年费用分开列示')}</p>}
          {result.reimbursed > 0 && <p>{copy('Pay first, claim later', '先支付后报销')} · {price(result.reimbursed)}</p>}
          <ComparisonTerms lead={lead} waiver={Boolean(waiver)}/>
          <div className={styles.sources}>
            <SourceLink name={copy('Programme', '项目')} {...route}/>
            {review && <SourceLink name={copy('Course list', '专业目录')} url={review.course} checked={route.checked}/>}
            {award && <SourceLink name={copy('Award', '奖项')} {...award}/>}
          </div>
          {active === index && <label>{copy('Why keep this lead?', '收藏理由')}
            <input maxLength={240} value={lead.note} onChange={event => changeNote(event.target.value)}/></label>}
          <SaveComparison key={leadKey(lead)} hasExample={Boolean(example)} lead={lead} checks={{openQuestions, nextCheck}} invalid={Boolean(result.invalid.length)}/>
          <div className={styles.actions}>
            <button type="button" className={styles.primary} aria-pressed={index === active} onClick={() => select(index)}>{copy('Edit costs', '编辑费用')}</button>
            <button type="button" onClick={() => remove(index)}>{copy('Remove', '移除')}</button>
          </div>
        </section>
      })}
    </div>
    {plans.length > 0 && <div className={styles.coverage}>
      <strong>{copy('Coverage in your personal estimates', '个人估算中的资助范围')}</strong>
      {(['travel','insurance'] as const).map(key => {
        const counts = coverageCounts(plans, key)
        return <p key={key}>{expenseName(key)} · {copy('excluded', '明确不含')} {counts.excluded}/{plans.length}
          {' · '}{copy('unverified', '未核实')} {counts.unknown}/{plans.length}
          {' · '}{copy('reimbursed', '事后报销')} {counts.reimbursed}/{plans.length}</p>
      })}
      {!hasMatch && <p>{copy('No confirmed fit here. Check missing terms or compare a lower-cost programme before changing your limits.', '尚无确定可行的选项。放宽限制前，请先核实缺失条款或比较费用更低的项目。')}</p>}
    </div>}
  </>
}
