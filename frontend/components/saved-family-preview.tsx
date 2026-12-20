'use client'

import {CourseContext} from './programme-reference'

import {useRef, useState} from 'react'
import {degreeLabels} from '@/lib/catalogue'
import {publicHttps} from '@/lib/catalogue-content'
import {comparisonDetails, type SavedComparison} from '@/lib/funding-comparisons'
import {costResult, minorUnits, moneyText, personalTasks, type Estimate} from '@/lib/funding-costs'
import {comparisonDates, downloadText} from '@/lib/saved-export'
import {taskLabel} from './comparison-check'
import {expenseName} from './funding-editor'
import {WaiverTerms} from './funding-summary'
import {copy} from './pen-explore-controls'
import styles from './pen-saved.module.css'

function version(item: SavedComparison) {
  const date = new Date(item.saved_at)
  const display = date.toLocaleString(copy('en', 'zh-CN'), {dateStyle: 'medium', timeStyle: 'long'})
  return display + ' · ' + copy('Ref. ', '编号 ') + item.comparison_id.slice(0, 10)
}

function Source({name, url, checked}: {name: string; url: string; checked: string}) {
  const href = publicHttps(url)
  return <p>{name} · {checked ? copy('Checked ', '核对日期 ') + checked : copy('Check date unknown', '核对日期待核实')}
    <br/>{href ? <a href={href} target="_blank" rel="noreferrer">{href}</a> : copy('Check the source URL', '请核实来源链接')}</p>
}

function FirstYear({estimate, award}: {estimate: Estimate; award: boolean}) {
  const {currency} = estimate
  const result = costResult(estimate, {currency, period: 'year', amount: '', minimum: ''}, award)
  const unknown = copy('Unknown', '未知')
  const price = (amount: number, complete: boolean, known: boolean) => {
    if (result.invalid.length || !known || (!complete && !amount)) return unknown
    return (complete ? '' : copy('At least ', '至少 ')) + moneyText(amount, currency)
  }
  return <>
    <h4>{copy('First-year estimates', '首年费用估算')}</h4>
    <p>{copy('Without funding', '无资助')} · {price(result.before, result.complete, result.knownBefore)}</p>
    {award && <p>{copy('If awarded', '获奖后')} · {price(result.after, result.funded, result.knownAfter)}</p>}
    {result.missing.length > 0 && <p>{copy('Costs to confirm', '待核实费用')} · {result.missing.map(expenseName).join(' / ')}</p>}
    {result.unclear.length > 0 && <p>{copy('Coverage to confirm', '待核实资助范围')} · {result.unclear.map(expenseName).join(' / ')}</p>}
    {result.reimbursed > 0 && <p>{copy('Pay first, claim later', '需先支付再报销')} · {moneyText(result.reimbursed, currency)}</p>}
  </>
}

function hasTiming(estimate: Estimate) {
  return Boolean(estimate.prerequisite || estimate.deposit || estimate.decision || estimate.payment || estimate.upfront)
}

function PersonalTiming({plan, today}: {plan: Estimate; today: Date}) {
  const tasks = personalTasks(plan, today)
  const next = tasks.find(task => !task.passed)
  const upfront = minorUnits(plan.upfront)
  return <>
    <h4>{copy('Personal plan · dates to verify', '个人计划 · 日期待核实')}</h4>
    {tasks.map(task => <p key={task.kind}>
      {task === next && <strong>{copy('Next personal task', '下一项个人任务')} · </strong>}
      {taskLabel(task.kind)} · {task.source.date}{task.passed && copy(' · Date passed', ' · 日期已过')}
    </p>)}
    {plan.decision && <p>{copy('Award decision', '资助结果公布日')} · {plan.decision}</p>}
    {plan.payment && <p>{copy('First payment arrives', '首次资助到账日')} · {plan.payment}</p>}
    {upfront !== null && <p>{copy('Cash needed upfront', '预付款')} · {moneyText(upfront, plan.currency)}
      {copy(' · Shown separately from first-year costs.', ' · 与首年费用分开列示。')}</p>}
  </>
}

function VersionPreview({item, includeEstimates, includeTiming, today}: {
  item: SavedComparison; includeEstimates: boolean; includeTiming: boolean; today: Date
}) {
  const {route, award, intake, openQuestions, estimate, estimateNeedsReview} = item.snapshot
  const {review} = route
  const waiver = review && award?.linked && award.url === review.awardUrl
  const dates = comparisonDates(item.snapshot, today)
  const terms = [...new Set([
    ...review ? [copy(review.terms, review.termsZh)] : route.terms,
    ...waiver ? [] : award?.terms ?? [],
  ])]
  return <article>
    <h3>{route.university} · {review ? copy(route.title, review.alternateName) : route.title}</h3>
    <p>{copy('Saved version', '保存版本')} · {version(item)}</p>
    <p>{[degreeLabels[route.level] || route.level, route.campus, intake].filter(Boolean).join(' · ')}</p>
    <p><strong>{waiver ? copy(award.title, review.awardZh) : award ? copy(award.titleEn || award.title, award.titleZh || award.title) : copy('No award selected', '未选择奖学金')}</strong></p>
    {award && <p>{award.linked ? copy('The award is not guaranteed.', '奖学金尚未确定。')
      : copy('Programme eligibility is unverified.', '此项目是否符合资助条件仍待核实。')}</p>}
    {waiver && <WaiverTerms/>}
    {review && route.country === 'China' && <p>{copy(
      'International admissions. Confirm citizenship requirements with the university.',
      '国际学生招生项目，请向学校核实国籍要求。')}</p>}
    <CourseContext route={route} family/>
    {terms.map((term, index) => <p key={index}>{term}</p>)}
    {includeEstimates && estimate && !estimateNeedsReview
      ? <FirstYear estimate={estimate} award={Boolean(award)}/>
      : <p>{!estimate
        ? copy('No estimates saved for this version.', '此版本未保存费用估算。')
        : includeEstimates && estimateNeedsReview
        ? copy('Check changed terms before using these estimates.', '条款有变动，请先核实再使用估算费用。')
        : copy('First-year estimates excluded. Confirm the total cost with and without funding.', '未附首年费用估算，请核实有资助和无资助时的总费用。')}</p>}
    {(!includeTiming || !estimate || estimateNeedsReview || !hasTiming(estimate)) && <p>{copy('Check nomination and test dates separately.', '请另行核对提名和考试日期。')}</p>}
    {includeTiming && estimate && !estimateNeedsReview && hasTiming(estimate) && <PersonalTiming plan={estimate} today={today}/>}
    {(includeTiming || includeEstimates) && estimate && !estimateNeedsReview && estimate.deposit &&
      ((estimate.decision && estimate.deposit < estimate.decision) || (estimate.payment && estimate.deposit < estimate.payment)) &&
      <p>{copy('The deposit may be due before funding. Check refund terms.', '可能需要在获得资助前支付押金，请核实退款条件。')}</p>}
    <h4>{dates.next ? copy('Next published deadline', '下一个已公布的截止日期') : copy('Check next', '下一步核实')}</h4>
    <p>{dates.check} · {dates.zone}</p>
    {review && <p>{copy(review.nextCheck, review.nextCheckZh)}</p>}
    {dates.batch && dates.next?.kind !== 'batch' && <p>{dates.labels.batch} · {dates.batch}</p>}
    {dates.next?.kind !== 'admission' && <p>{dates.labels.admission} · {dates.admission}</p>}
    {award && dates.next?.kind !== 'funding' && <p>{dates.labels.funding} · {dates.funding}</p>}
    <h4>{copy('Open questions at the time of saving', '保存时的待核实问题')}</h4>
    <ul>{openQuestions.map((question, index) => <li key={index}>{question}</li>)}</ul>
    <Source name={copy('Programme', '项目')} {...route}/>
    {review && <Source name={copy('Course list', '专业目录')} url={review.course} checked={route.checked}/>}
    {award && <Source name={copy('Award', '奖学金')} {...award}/>}
  </article>
}

export function FamilyPreview({items, today}: {items: SavedComparison[]; today: Date}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const [ids, setIds] = useState<string[]>([])
  const [viewing, setViewing] = useState(false)
  const [includeEstimates, setEstimates] = useState(false)
  const [includeTiming, setTiming] = useState(false)
  const selected = items.filter(item => ids.includes(item.comparison_id))
  const ready = selected.length > 0 && selected.length === ids.length
  const canShareTiming = selected.some(({snapshot}) =>
    snapshot.estimate && !snapshot.estimateNeedsReview && hasTiming(snapshot.estimate))
  const hasEstimates = selected.some(item => item.snapshot.estimate && !item.snapshot.estimateNeedsReview)
  const show = (value: boolean) => {
    setViewing(value)
    window.requestAnimationFrame(() => {
      dialog.current?.scrollTo(0, 0)
      dialog.current?.querySelector('h2')?.focus()
    })
  }
  return <>
    <button type="button" className={styles.ghost} aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
      {copy('Family preview', '家庭对比预览')}
    </button>
    <dialog className={styles.family} ref={dialog} aria-labelledby="family-title" onClose={() => {
      setViewing(false)
      setEstimates(false)
      setTiming(false)
      setIds([])
    }}>
      <header>
        <h2 tabIndex={-1} id="family-title">{copy('Family comparison', '家庭对比')}</h2>
        <button type="button" className={styles.ghost} onClick={() => dialog.current?.close()}>{copy('Close', '关闭')}</button>
      </header>
      {viewing && ready ? <>
        <div ref={preview} className={styles.versions}>
          {selected.map(item => <VersionPreview key={item.comparison_id} item={item} includeEstimates={includeEstimates} includeTiming={includeTiming} today={today}/>)}
        </div>
        <div className={styles.headActions}>
          <button type="button" className={styles.ghost} onClick={() => show(false)}>{copy('Edit selection', '更改选择')}</button>
          <button type="button" className={styles.primary} onClick={() => {
            if (preview.current) downloadText(preview.current.innerText, 'lumio-family-comparison.txt', 'text/plain')
          }}>{copy('Download this comparison', '下载此对比')}</button>
        </div>
      </> : <>
        <p>{copy('Choose one or two saved versions. Notes stay private. Nothing is sent.', '请选择一至两个已保存的版本。备注始终保密，预览不会发送任何内容。')}</p>
        {items.map(item => {
          const {route, intake} = item.snapshot
          const {title, awardTitle, version} = comparisonDetails(item)
          const id = item.comparison_id
          const checked = ids.includes(id)
          return <label key={id}>
            <input type="checkbox" checked={checked} disabled={!checked && selected.length === 2} onChange={() => {
              setEstimates(false)
              setTiming(false)
              setIds([...selected.filter(row => row.comparison_id !== id).map(row => row.comparison_id), ...checked ? [] : [id]])
            }}/>
            <span>{[route.university, title, intake || copy('Intake unknown', '入学批次待核实'), awardTitle].filter(Boolean).join(' · ')}<br/>{version}</span>
          </label>
        })}
        {ready && hasEstimates && <label>
          <input type="checkbox" checked={includeEstimates} onChange={event => setEstimates(event.target.checked)}/>
          {copy('Include my first-year estimates and payment warnings in this preview and its download',
            '在本次预览及下载中加入我的首年费用估算和付款提醒')}
        </label>}
        {ready && canShareTiming && <label>
          <input type="checkbox" checked={includeTiming} onChange={event => setTiming(event.target.checked)}/>
          {copy('Include my personal dates and upfront cash in this preview and its download',
            '在本次预览及下载中加入我的个人计划日期和预付款')}
        </label>}
        <button type="button" className={styles.primary} disabled={!ready} onClick={() => show(true)}>
          {selected.length === 2 ? copy('Preview two versions', '预览两个版本') : copy('Preview one version', '预览一个版本')}
        </button>
      </>}
    </dialog>
  </>
}
