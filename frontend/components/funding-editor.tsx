'use client'

import {useCallback, useMemo, useState} from 'react'
import {publicHttps} from '@/lib/catalogue-content'
import {costs, moneyText, minorUnits, type CostResult, type Estimate, type Expense} from '@/lib/funding-costs'
import {awardChanged, directoryAwards, switchAward, type Lead, type Route} from '@/lib/funding-routes'
import {ScholarshipDirectorySchema} from '@/lib/response-schemas'
import {api} from '@/lib/workspace-api'
import {useCatalogueRead} from '@/lib/use-catalogue'
import {copy} from './pen-explore-controls'
import styles from './funding-planner.module.css'

export const expenseName = (key: Expense) => ({
  tuition: copy('Tuition', '学费'), housing: copy('Housing', '住宿'), food: copy('Food', '餐费'),
  travel: copy('Travel', '交通'), insurance: copy('Insurance', '保险'), other: copy('Fees & other costs', '申请费及其他'),
})[key]

export function Amount({label, value, onChange}: {label: string; value: string; onChange: (value: string) => void}) {
  return <input aria-label={label} inputMode="decimal" placeholder="—" maxLength={13} value={value}
    aria-invalid={Boolean(value && minorUnits(value) === null)} onChange={event => onChange(event.target.value.trim())}/>
}

export function SourceLink({url, checked, name}: {url: string; checked: string; name: string}) {
  const href = publicHttps(url)
  return href ? <a href={href} rel="noreferrer" target="_blank">{name} ↗ {checked && <span>· {checked}</span>}</a>
    : <span>{copy('Check source URL', '请核对来源链接')}</span>
}

export function useLeadAwards(lead: Lead | undefined, route: Route | undefined, today: string) {
  const key = route?.hasDirectory ? route.universityId : ''
  const read = useCallback(async () => key ? {
    key, rows: await api('/catalogue/universities/' + encodeURIComponent(key) + '/scholarship-directory', ScholarshipDirectorySchema),
  } : null, [key])
  const directory = useCatalogueRead(read)
  const data = key && directory.data?.key === key ? directory.data.rows : null
  const loading = Boolean(key && (directory.loading || (!directory.error && !data)))
  const error = Boolean(key && directory.error)
  const intake = lead?.intake ?? ''
  const options = useMemo(() => route && data ? directoryAwards(route, data, today, intake)
    : key ? [] : route?.linked ?? [], [route, data, today, intake, key])
  const recent = options.find(item => item.id === lead?.award?.id)
  const changed = Boolean(lead?.award && !loading && !error && (!recent || awardChanged(lead.award, recent)))
  return {options, recent, changed, loading, error, reload: directory.load}
}

type AwardOptions = ReturnType<typeof useLeadAwards>

function AwardChoice({lead, directory, update}: {lead: Lead; directory: AwardOptions; update: (lead: Lead) => void}) {
  const {route, award} = lead
  const {options, recent, changed} = directory
  const [query, setQuery] = useState('')
  const filtered = options.length > 50 && query ? options.filter(item =>
    item.title.toLowerCase().includes(query.trim().toLowerCase())) : options
  const visible = filtered.slice(0, 50)
  if (recent && !visible.includes(recent)) visible.unshift(recent)
  return <>
    {options.length > 50 && <label>{copy('Search award titles', '查找奖项名称')}
      <input type="search" value={query} onChange={event => setQuery(event.target.value)}/>
      {copy('Showing up to 50 of ', '最多显示 50 条，共 ')}{filtered.length}
    </label>}
    <label>{copy('Scholarship to check', '待核实的奖学金')}
      <select value={award?.id ?? ''} onChange={event => update(switchAward(lead,
        options.find(item => item.id === event.target.value) ?? null))}>
        <option value="">{copy('No award selected', '未选择奖学金')}</option>
        {award && !recent && <option value={award.id} disabled>{award.title}</option>}
        {visible.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select>
    </label>
    {directory.loading && route.hasDirectory && <p role="status">{copy('Checking award listings…', '正在查找奖学金…')}</p>}
    {directory.error && <p role="alert">{copy('Award directory unavailable.', '奖学金目录加载失败。')}
      {' '}<button type="button" onClick={directory.reload}>{copy('Retry', '重试')}</button></p>}
    {!directory.loading && !directory.error && !options.length &&
      <p>{copy('No matching award in this university list. Check country-wide funding in Scholarships.', '该校目录中暂无匹配奖项，请在奖学金页查看全国性资助。')}</p>}
    {changed && <p className={styles.warning}>{copy('The listing changed or is missing. Recheck the terms before using these figures.', '奖项信息已变化或缺失。使用金额前请重新核实条件。')}</p>}
    {award && <p>{award.linked ? copy('Linked programme. Confirm personal eligibility and intake.', '已关联项目。请核实个人资格和入学批次。')
      : copy('University listing only. Check the degree, campus and intake before counting on it.', '仅为学校目录信息。请先核实学位、校区和入学批次。')}
      {' '}<SourceLink name={copy('Award terms', '奖项条款')} {...award}/></p>}
    <details><summary>{copy('Requirements and application steps', '要求与申请步骤')}</summary>
      <p><strong>{copy('Admission', '入学')}</strong> · {route.terms.join(' ') || copy('Check entry requirements and language tests.', '请核实入学和语言要求。')}</p>
      {award && <p><strong>{copy('Funding', '资助')}</strong> · {award.terms.join(' ') || copy('Check whether a separate form or nomination is required.', '请核实是否需单独申请或提名。')}</p>}
      <p>{copy('Selection odds are unknown. Check eligibility separately from tests, essays and reference deadlines.', '录取概率未知。请分别核实申请资格和考试、文书及推荐信截止日期。')}</p>
    </details>
  </>
}

function CostFields({lead, setPlan}: {lead: Lead; setPlan: (patch: Partial<Estimate>) => void}) {
  const {estimate, award} = lead
  return <div className={styles.costs}>
    <strong>{copy('First year', '第一年')}</strong><strong>{estimate.currency}</strong>
    {award ? <strong>{copy('If awarded', '获得资助后')}</strong> : <span/>}
    {costs.map(key => {
      const line = estimate.lines[key]
      const name = expenseName(key)
      const setLine = (patch: Partial<typeof line>) => setPlan({lines: {...estimate.lines, [key]: {...line, ...patch}}})
      return <div key={key} className={styles.line}>
        <span>{name}</span>
        <Amount label={name} value={line.cost} onChange={cost => setLine({cost})}/>
        {award ? <div className={styles.benefit}>
          <select value={line.coverage} aria-label={name + copy(' coverage', '资助范围')} onChange={event => {
            const coverage = event.target.value
            if (coverage === 'unknown' || coverage === 'excluded' || coverage === 'partial'
              || coverage === 'direct' || coverage === 'repaid') setLine({coverage, benefit: ''})
          }}>
            <option value="unknown">{copy('Unverified', '未核实')}</option>
            <option value="direct">{copy('Paid in full', '全额支付')}</option>
            <option value="partial">{copy('Part paid', '部分支付')}</option>
            <option value="repaid">{copy('Reimbursed', '事后报销')}</option>
            <option value="excluded">{copy('Excluded', '明确不含')}</option>
          </select>
          {(line.coverage === 'partial' || line.coverage === 'repaid') && <label>{copy('Amount covered', '资助金额')}
            <Amount label={name + copy(' covered amount', '资助金额')} value={line.benefit} onChange={benefit => setLine({benefit})}/></label>}
        </div> : <span/>}
      </div>
    })}
  </div>
}

export function FundingEditor({lead, directory, result, update}: {
  lead: Lead; directory: AwardOptions; result: CostResult; update: (lead: Lead) => void
}) {
  const {estimate, award, route} = lead
  const setPlan = (patch: Partial<Estimate>) => update({...lead, estimate: {...estimate, ...patch}})
  const dates = [
    ['prerequisite', copy('First test or nomination due', '最早考试或提名截止日')],
    ['deposit', copy('Deposit due', '押金截止日')], ['decision', copy('Award decision', '资助结果公布日')],
    ['payment', copy('First payment arrives', '首次资助到账日')],
  ] as const
  return <>
    <AwardChoice key={route.id} lead={lead} directory={directory} update={update}/>
    <p>{copy('Use first-year costs after guaranteed support. Enter 0 only for a known zero. Leave missing amounts blank. Include visa and application fees once.', '填写扣除已确认资助后的首年费用。确认免费才填 0，未知金额留空。签证费和申请费仅计算一次。')}</p>
    {route.tuition.length > 0 && <p>{copy('Listed annual tuition', '已公布的年学费')} · {route.tuition.map(item => item.currency + ' ' + item.amount).join(' / ')}</p>}
    <label>{copy('Cost currency', '费用币种')}
      <input maxLength={3} value={estimate.currency} aria-invalid={!/^[A-Z]{3}$/.test(estimate.currency)}
        onChange={event => setPlan({currency: event.target.value.toUpperCase().replace(/[^A-Z]/g, '')})}/>
    </label>
    <p>{copy('Changing the currency label does not convert amounts. Check every figure in the same currency.', '修改币种不会换算金额。请确保所有金额使用同一币种。')}</p>
    <CostFields lead={lead} setPlan={setPlan}/>
    {result.invalid.length > 0 && <p role="alert">{copy('Check these costs and benefits', '请核实费用和资助金额')} · {result.invalid.map(expenseName).join(', ')}</p>}
    <details><summary>{copy('Timing, cash upfront and renewal', '关键时间、垫付款与续期')}</summary>
      <div className={styles.fields}>
        {dates.map(([key, label]) => <label key={key}>{label}
          <input type="date" value={estimate[key]} onChange={event => setPlan({[key]: event.target.value})}/></label>)}
        <label>{copy('Cash needed before payment', '资助到账前所需款项')}
          <Amount label={copy('Cash needed upfront', '预付款')} value={estimate.upfront} onChange={upfront => setPlan({upfront})}/></label>
        <label>{copy('Programme length in years', '学制（年）')}
          <input inputMode="numeric" maxLength={2} value={estimate.years} onChange={event => {
            const years = event.target.value
            if (/^(?:[1-9]|1\d|20)?$/.test(years)) setPlan({years, later: '', renewed: ''})
          }}/></label>
        {Number(estimate.years) > 1 && <>
          <label>{copy('All later years without funding', '后续学年无资助总额')}
            <Amount label={copy('Later years without funding', '后续学年自费')} value={estimate.later} onChange={later => setPlan({later})}/></label>
          {award && <label>{copy('All later years if renewed', '续期后后续学年总额')}
            <Amount label={copy('Later years with renewal', '后续学年续期')} value={estimate.renewed} onChange={renewed => setPlan({renewed})}/></label>}
        </>}
      </div>
      <p>{copy('Include deposits once in your costs. Check the required grades and renewal dates each year.', '押金只计一次。每年请核实续期成绩要求和日期。')}</p>
    </details>
    {result.fullBefore !== null && <p>{copy('Whole degree without award', '无资助全学程')} · {moneyText(result.fullBefore, estimate.currency)}</p>}
    {result.fullAfter !== null && <p>{copy('If funded throughout', '全程获资助')} · {moneyText(result.fullAfter, estimate.currency)}</p>}
    {result.notRenewed !== null && Number(estimate.years) > 1 &&
      <p>{copy('If funding stops after year one', '若仅首年有资助')} · {moneyText(result.notRenewed, estimate.currency)}</p>}
  </>
}
