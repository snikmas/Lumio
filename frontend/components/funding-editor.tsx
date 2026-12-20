'use client'

import {useCallback, useMemo, useState} from 'react'
import {engineeringProjectSource, requiresPhdProject} from '@/lib/programme-references'
import {publicHttps} from '@/lib/catalogue-content'
import {costs, moneyText, minorUnits, type CostResult, type Estimate, type Expense} from '@/lib/funding-costs'
import {sourceDeadline, awardChanged, directoryAwards, refreshLead, switchAward, type Award, type Lead, type ReviewedFees, type Route} from '@/lib/funding-routes'
import {ScholarshipDirectorySchema} from '@/lib/response-schemas'
import {api} from '@/lib/workspace-api'
import {useCatalogueRead} from '@/lib/use-catalogue'
import {copy} from './pen-explore-controls'
import {catalogueText} from '@/lib/catalogue-display'
import {fundingTerm} from '@/lib/funding-terms'
import {ReviewedFeeChoices} from './reviewed-fees'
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
  return href ? <a href={href} rel="noreferrer" target="_blank">{name} ↗ {checked && <span>· {copy('Checked', '核实日期')} {checked}</span>}</a>
    : <span>{copy('Check source URL', '请核对来源链接')}</span>
}

function sourceFacts(source: Route | Award): [string, string][] {
  const unknown = copy('Unknown', '未知')
  const facts: [string, string][] = [
    [copy('Name', '名称'), source.title], [copy('Source', '来源'), source.url],
    [copy('Checked', '核实日期'), source.checked || unknown],
    [copy('Deadline', '截止日期'), sourceDeadline(source) || unknown],
    [copy('Requirements and terms', '要求与条款'), source.terms.join(' · ') || unknown],
  ]
  if ('universityId' in source) facts.push(
    [copy('University and degree', '学校与学位'), `${source.university} · ${source.level} · ${source.country}`],
    [copy('Campus and intake', '校区与批次'), `${source.campus || unknown} · ${source.intake || unknown}`],
    [copy('University city and campus names', '学校城市与校区名称'), `${source.location || unknown} · ${source.aliases.join(' / ') || unknown}`],
    [copy('Teaching languages', '授课语言'), source.languages?.join(' / ') || unknown],
    [copy('University guidance checked', '学校说明核对日期'), source.referenceDate || unknown],
    [copy('Annual tuition', '年学费'), source.tuition.map(item => `${item.currency} ${item.amount}`).join(' / ') || unknown],
    [copy('Tuition evidence supported', '学费证据已支持'), source.supportedTuition ? copy('Yes', '是') : copy('No', '否')],
    [copy('Award directory available', '有奖学金目录'), source.hasDirectory ? copy('Yes', '是') : copy('No', '否')],
    ...(source.review ? [[copy('Course and batches', '专业及批次'), [source.review.course, source.review.timeZone,
      ...source.review.batches, source.review.nextCheck, source.review.nextCheckZh,
      source.review.terms, source.review.termsZh].filter(Boolean).join(' · ')] satisfies [string, string]] : []),
    [copy('Linked awards', '关联奖项'), source.linked.map(item =>
      `${item.title} · ${item.url} · ${item.checked} · ${sourceDeadline(item)} · ${item.terms.join(' · ')}`).join('\n') || unknown],
  )
  else facts.push([copy('Programme link verified', '项目关联已核实'), source.linked ? copy('Yes', '是') : copy('No', '否')])
  return facts
}

export function SourceReview({before, current, accept}: {before: Route | Award; current: Route | Award; accept: () => void}) {
  const previous = sourceFacts(before)
  const differences = sourceFacts(current).filter(([name, value]) => previous.find(([key]) => key === name)?.[1] !== value)
  return <details open className={styles.warning}>
    <summary>{copy('Review source changes', '查看来源变动')}</summary>
    <table style={{width: '100%', tableLayout: 'fixed', overflowWrap: 'anywhere'}}><thead><tr><th>{copy('Fact', '信息')}</th><th>{copy('Previous', '此前')}</th><th>{copy('Current', '当前')}</th></tr></thead>
      <tbody>{differences.map(([name, value]) => <tr key={name}>
        <th>{name}</th><td>{previous.find(([key]) => key === name)?.[1]}</td><td>{value}</td>
      </tr>)}</tbody></table>
    {!differences.length && <p>{copy('Other source metadata changed. Check both source records.', '其他来源信息已变化，请核对两份来源记录。')}</p>}
    <SourceLink name={copy('Previous source', '此前来源')} {...before}/>{' · '}
    <SourceLink name={copy('Current source', '当前来源')} {...current}/>
    <p>{copy('Accepting keeps your previous evidence and personal estimates. Recheck the estimates against the new terms before relying on them. Save the lead to keep the refresh in this browser.', '接受后保留此前证据与个人估算。请根据新条款重新核实估算，确认前勿依赖其结果。保存线索后，刷新内容才会留在此浏览器中。')}</p>
    <button type="button" onClick={accept}>{copy('Accept refreshed source', '接受更新来源')}</button>
  </details>
}

export function SourceHistory({lead}: {lead: Lead}) {
  if (!lead.sourceHistory?.length) return null
  return <details><summary>{copy('Previous evidence and estimates', '此前证据与估算')} · {lead.sourceHistory.length}</summary>
    {lead.sourceHistory.map((snapshot, index) => <section key={index}>
      <h4>{copy('Previous version', '此前版本')} {index + 1} · {snapshot.route.title} · {snapshot.intake}</h4>
      <dl>{sourceFacts(snapshot.route).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      <SourceLink name={copy('Programme source', '项目来源')} {...snapshot.route}/>
      {snapshot.award && <><dl>{sourceFacts(snapshot.award).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
        <SourceLink name={copy('Award source', '奖项来源')} {...snapshot.award}/></>}
      <p>{copy('Previous personal estimate', '此前个人估算')} · {snapshot.estimate.currency} · {snapshot.note}</p>
      <dl>{costs.map(key => <div key={key}><dt>{expenseName(key)}</dt><dd>
        {snapshot.estimate.lines[key].cost || copy('Unknown', '未知')} · {({unknown: copy('Unverified', '未核实'),
          direct: copy('Paid in full', '全额支付'), excluded: copy('Excluded', '明确不含'),
          partial: copy('Part paid', '部分支付'), repaid: copy('Reimbursed', '事后报销')})[snapshot.estimate.lines[key].coverage]}
        {' · '}{snapshot.estimate.lines[key].benefit}
      </dd></div>)}</dl>
      <dl>{([
        ['prerequisite', copy('Test or nomination due', '考试或提名截止日')], ['deposit', copy('Deposit due', '押金截止日')],
        ['decision', copy('Award decision', '资助结果公布日')], ['payment', copy('First payment', '首次资助到账')],
        ['upfront', copy('Upfront cash', '预付款')], ['years', copy('Programme years', '学制年数')],
        ['later', copy('Later years without funding', '后续学年自费')], ['renewed', copy('Later years with renewal', '续期后费用')],
      ] as const).map(([key, name]) => <div key={key}><dt>{name}</dt><dd>{snapshot.estimate[key] || '—'}</dd></div>)}</dl>
    </section>)}
  </details>
}

export function useLeadAwards(lead: Lead | undefined, route: Route | undefined, today: string | Date) {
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
  const names = useMemo(() => new Map(data?.awards.map(row => [JSON.stringify([row.title, row.url]), row])), [data])
  const recent = options.find(item => item.id === lead?.award?.id)
  const checked = Boolean(route && !loading && !error)
  const missing = checked && Boolean(lead?.award && !recent)
  const changed = checked && Boolean(lead?.award && recent && awardChanged(lead.award, recent))
  return {options, names, recent, checked, missing, changed, loading, error, reload: directory.load}
}

type AwardOptions = ReturnType<typeof useLeadAwards>

function AwardChoice({lead, directory, update}: {lead: Lead; directory: AwardOptions; update: (lead: Lead) => void}) {
  const {route, award} = lead
  const {options, recent, changed} = directory
  const {review} = route
  const names = (item: Award) => directory.names.get(JSON.stringify([item.title, item.url]))
  const title = (item: Award) => {
    if (review && item.linked && item.url === review.awardUrl) return copy(item.title, review.awardZh)
    const row = names(item)
    return copy(row?.title_en || item.title, row?.title_zh || item.title)
  }
  const admission = review ? copy(review.nextCheck, review.nextCheckZh) : route.terms.map(catalogueText).join(' ')
  const waiver = review && award?.linked && award.url === review.awardUrl
  const benefit = waiver
    ? copy('Tuition only. Competitive, with annual review.', '仅免学费，需竞争评选并通过年度审核。')
    : award?.terms.map(fundingTerm).join(' ')
  const [query, setQuery] = useState('')
  const normalize = (text: string) => text.normalize('NFKC').trim().toLowerCase()
  const term = normalize(query)
  const filtered = options.length > 10 && term ? options.filter(item => {
    const row = names(item)
    return [item.title, row?.title_en, row?.title_zh, title(item)].some(value => value && normalize(value).includes(term))
  }) : options
  const excluded = route.level !== 'phd' && term && Array.from(directory.names.values()).find(row =>
    requiresPhdProject(row.url) && [row.title, row.title_en, row.title_zh].some(value => value && normalize(value).includes(term)))
  const visible = filtered.slice(0, 50)
  if (recent && !visible.includes(recent)) visible.unshift(recent)
  return <>
    {options.length > 10 && <label>{copy('Search award titles', '查找奖项名称')}
      <input type="search" value={query} onChange={event => setQuery(event.target.value)}/>
      {filtered.length > 50 ? copy(`Showing 50 of ${filtered.length}`, `共 ${filtered.length} 项，显示前 50 项`)
        : copy(`${filtered.length} ${filtered.length === 1 ? 'match' : 'matches'}`, `匹配 ${filtered.length} 项`)}
    </label>}
    {excluded && <p role="status">
      <SourceLink url={engineeringProjectSource} checked="2026-12-20"
        name={copy(excluded.title_en || excluded.title, excluded.title_zh || excluded.title)}/>{' · '}
      {copy('Only for eligible PhD projects. Excluded from this comparison.', '仅限符合条件的博士研究项目，不计入本次比较。')}
    </p>}
    <label>{copy('Scholarship to check', '待核实的奖学金')}
      <select value={award?.id ?? ''} onChange={event => update(switchAward(lead,
        options.find(item => item.id === event.target.value) ?? null))}>
        <option value="">{copy('No award selected', '未选择奖学金')}</option>
        {award && !recent && <option value={award.id} disabled>{title(award)}</option>}
        {[true, false].map(linked => {
          const group = visible.filter(item => item.linked === linked)
          if (!group.length) return null
          const label = linked ? copy('Linked to this programme', '已关联此项目')
            : copy('University listings · eligibility unverified', '学校目录 · 申请资格待核实')
          return <optgroup key={label} label={label}>
            {group.map(item => <option key={item.id} value={item.id}>{title(item)}</option>)}
          </optgroup>
        })}
      </select>
    </label>
    {directory.loading && route.hasDirectory && <p role="status">{copy('Checking award listings…', '正在查找奖学金…')}</p>}
    {directory.error && <p role="alert">{copy('Award directory unavailable.', '奖学金目录加载失败。')}
      {' '}<button type="button" onClick={directory.reload}>{copy('Retry', '重试')}</button></p>}
    {directory.checked && !options.length && !award &&
      <p>{copy('No matching award in this university list. Check country-wide funding in Scholarships.', '该校目录中暂无匹配奖项，请在奖学金页查看全国性资助。')}</p>}
    {changed && <p className={styles.warning}>{copy('The current award details differ from your saved copy. Check the differences before using these figures.', '当前奖项信息与保存的版本不同。使用估算前，请先核对差异。')}</p>}
    {changed && award && recent && <SourceReview before={award} current={recent}
      accept={() => update(refreshLead(lead, lead.route, recent))}/>}
    {directory.missing && <p className={styles.warning}>{copy(
      'The current list has no match for your saved award. Check the original terms for your degree and intake before using the estimate.',
      '当前目录中未找到与所保存奖项匹配的记录。使用估算前，请核对原条款是否适用于你的学位和入学批次。')}</p>}
    {award && <p>{award.linked ? copy('Linked to this programme. Check citizenship, intake and eligibility before relying on this award.', '已关联该项目。请核实国籍、入学批次和其他申请条件。')
      : copy('University listing only. Check citizenship, degree, campus and intake before counting on it.', '仅为学校目录信息。请先核实国籍、学位、校区和入学批次。')}
      {' '}<SourceLink name={copy('Award terms', '奖项条款')} {...award}/></p>}
    <details><summary>{copy('Requirements and application steps', '要求与申请步骤')}</summary>
      <p><strong>{copy('Admission', '入学')}</strong> · {admission || copy('Check entry requirements and language tests.', '请核实入学和语言要求。')}</p>
      {award && <p><strong>{copy('Funding', '资助')}</strong> · {benefit || copy('Check whether a separate form or nomination is required.', '请核实是否需单独申请或提名。')}</p>}
      {award && benefit && benefit !== award.terms.join(' ') && <details>
        <summary>{copy('Original award notes', '奖项记录原文')}</summary>
        {award.terms.map((term, index) => <p key={index}>{term}</p>)}
      </details>}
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

export function FundingEditor({lead, directory, result, update, fees}: {
  fees?: ReviewedFees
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
    {fees && <ReviewedFeeChoices key={route.id} fees={fees} lead={lead} setPlan={setPlan}/>}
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
      <p>{copy('Keep refundable deposits under upfront cash. Count non-refundable fees once. Check grades and renewal dates each year.', '可退押金只填在预付款中。不可退的费用只计一次。每年请核实续期成绩要求和日期。')}</p>
    </details>
    {result.fullBefore !== null && <p>{copy('Whole degree without award', '无资助全学程')} · {moneyText(result.fullBefore, estimate.currency)}</p>}
    {result.fullAfter !== null && <p>{copy('If funded throughout', '全程获资助')} · {moneyText(result.fullAfter, estimate.currency)}</p>}
    {result.notRenewed !== null && Number(estimate.years) > 1 &&
      <p>{copy('If funding stops after year one', '若仅首年有资助')} · {moneyText(result.notRenewed, estimate.currency)}</p>}
  </>
}
