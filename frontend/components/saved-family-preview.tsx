'use client'

import {useRef, useState} from 'react'
import {degreeLabels} from '@/lib/catalogue'
import {publicHttps} from '@/lib/catalogue-content'
import type {SavedComparison} from '@/lib/funding-comparisons'
import {costResult, moneyText, type Estimate} from '@/lib/funding-costs'
import {comparisonDates, downloadText} from '@/lib/saved-export'
import {expenseName} from './funding-editor'
import {WaiverTerms} from './funding-summary'
import {copy} from './pen-explore-controls'
import styles from './pen-saved.module.css'

function version(item: SavedComparison) {
  return [item.saved_at, item.comparison_id.slice(0, 10)].join(' · ')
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
    {estimate.deposit && ((estimate.decision && estimate.deposit < estimate.decision) ||
      (estimate.payment && estimate.deposit < estimate.payment)) &&
      <p>{copy('The deposit may be due before funding. Check refund terms.', '可能需要在获得资助前支付押金，请核实退款条件。')}</p>}
  </>
}

function VersionPreview({item, includeEstimates, today}: {item: SavedComparison; includeEstimates: boolean; today: Date}) {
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
    <p><strong>{waiver ? copy(award.title, review.awardZh) : award?.title || copy('No award selected', '未选择奖学金')}</strong></p>
    {award && <p>{award.linked ? copy('The award is not guaranteed.', '奖学金尚未确定。')
      : copy('Programme eligibility is unverified.', '此项目是否符合资助条件仍待核实。')}</p>}
    {waiver && <WaiverTerms/>}
    {terms.map((term, index) => <p key={index}>{term}</p>)}
    {includeEstimates && estimate && !estimateNeedsReview
      ? <FirstYear estimate={estimate} award={Boolean(award)}/>
      : <p>{includeEstimates && estimateNeedsReview
        ? copy('Check changed terms before using these estimates.', '条款有变动，请先核实再使用估算费用。')
        : copy('Personal estimates excluded. Confirm the total cost with and without funding.', '未附个人估算，请核实有资助和无资助时的总费用。')}</p>}
    <h4>{copy('Check next', '下一步核实')}</h4>
    <p>{dates.check} · {dates.zone}</p>
    {review && <p>{copy(review.nextCheck, review.nextCheckZh)}</p>}
    <p>{dates.labels.admission} · {dates.admission}</p>
    {award && <p>{dates.labels.funding} · {dates.funding}</p>}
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
  const selected = items.filter(item => ids.includes(item.comparison_id))
  const ready = selected.length === 2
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
      setIds([])
    }}>
      <header>
        <h2 tabIndex={-1} id="family-title">{copy('Family comparison', '家庭对比')}</h2>
        <button type="button" className={styles.ghost} onClick={() => dialog.current?.close()}>{copy('Close', '关闭')}</button>
      </header>
      {viewing && ready ? <>
        <div ref={preview} className={styles.versions}>
          {selected.map(item => <VersionPreview key={item.comparison_id} item={item} includeEstimates={includeEstimates} today={today}/>)}
        </div>
        <div className={styles.headActions}>
          <button type="button" className={styles.ghost} onClick={() => show(false)}>{copy('Edit selection', '更改选择')}</button>
          <button type="button" className={styles.primary} onClick={() => {
            if (preview.current) downloadText(preview.current.innerText, 'lumio-family-comparison.txt', 'text/plain')
          }}>{copy('Download this comparison', '下载此对比')}</button>
        </div>
      </> : <>
        <p>{copy('Choose two saved versions. Notes stay private. Nothing is sent.', '请选择两个已保存的版本。备注始终保密，预览不会发送任何内容。')}</p>
        {items.map(item => {
          const {route, award, intake} = item.snapshot
          const id = item.comparison_id
          const checked = ids.includes(id)
          return <label key={id}>
            <input type="checkbox" checked={checked} disabled={!checked && ready} onChange={() => {
              setEstimates(false)
              setIds([...selected.filter(row => row.comparison_id !== id).map(row => row.comparison_id), ...checked ? [] : [id]])
            }}/>
            <span>{[route.university, route.title, intake, award?.title].filter(Boolean).join(' · ')}<br/>{version(item)}</span>
          </label>
        })}
        {ready && hasEstimates && <label>
          <input type="checkbox" checked={includeEstimates} onChange={event => setEstimates(event.target.checked)}/>
          {copy('Include my first-year estimates and payment warnings in this preview and its download',
            '在本次预览及下载中加入我的首年费用估算和付款提醒')}
        </label>}
        <button type="button" className={styles.primary} disabled={!ready} onClick={() => show(true)}>
          {copy('Preview two versions', '预览两个版本')}
        </button>
      </>}
    </dialog>
  </>
}
