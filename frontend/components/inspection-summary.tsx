'use client'

import {z} from 'zod/v4'
import {PreparationProvenanceSchema} from '../lib/response-schemas/application'
import {currentLanguage} from '../lib/language'

export function InspectionSummary({provenance, openAssistant}: {
  provenance?: z.infer<typeof PreparationProvenanceSchema>
  openAssistant?: () => void
}) {
  if (!provenance) return null
  const en = currentLanguage() === 'en'
  const assessment = provenance.assessment
  if (!assessment) return <p className="connection-notice">{en
    ? 'This retained preview did not assess fees, funding or applicant eligibility.'
    : '此保留预览尚未评估费用、资助或个人申请资格。'}</p>
  const sources = new Map(assessment.sources.map(source => [source.evidence_id, source]))
  return <section className="inspection-summary" aria-label={en ? 'Source review and eligibility' : '来源核对与申请资格'}>
    <h3>{en ? 'Fees, potential funding and eligibility' : '费用、潜在资助与申请资格'}</h3>
    <p>{en ? 'Fees: ' : '费用：'}{assessment.fee_status === 'partial'
      ? (en ? 'partial sourced terms' : '已获取部分来源条款') : (en ? 'unknown' : '未知')}
      {' · '}{en ? 'Funding: ' : '资助：'}{assessment.funding_status === 'potential'
        ? (en ? 'conditional opportunities' : '有条件的潜在机会') : (en ? 'unknown' : '未知')}</p>
    <p>{en ? 'Personal eligibility remains unverified. Matching a published criterion does not establish admission or an award.' : '个人申请资格仍待核实。符合一项公开条件不代表获录取或获奖。'}</p>
    <details><summary>{en ? 'Review cited eligibility criteria' : '查看附有来源的申请条件'}</summary>
      {assessment.eligibility_checks.map(check => <div key={check.requirement_id}>
        <p>{check.criterion} · {check.status === 'matched' ? (en ? 'Reported fact matches' : '所报信息符合此条件') : check.status === 'mismatched' ? (en ? 'Reported fact does not match' : '所报信息不符合此条件') : (en ? 'Applicant fulfilment unknown' : '个人是否符合尚未知')}</p>
        {check.evidence_ids.map(id => {const source = sources.get(id); return source
          ? <a key={id} href={source.url} target="_blank" rel="noreferrer">{en ? 'Official source' : '官方来源'} · {source.checked_at.slice(0, 10)}</a> : null})}
      </div>)}
      {!assessment.eligibility_checks.length && <p>{en ? 'No criteria were extracted; eligibility remains unknown.' : '尚未提取到条件，申请资格仍未知。'}</p>}
    </details>
    <p>{en ? 'Select a current unsaved preparation preview, then ask Wren to compare your explicitly reported facts. Share only the facts you want checked, such as your prior qualification or IELTS overall score. Missing facts and unsupported rules stay unknown.' : '选中当前未保存的准备预览，再请求小渡比较你明确提供的信息。仅提供你希望核对的信息，例如已有学历或雅思总分。缺失信息及缺乏来源支持的规则仍标为未知。'}</p>
    {openAssistant && <button type="button" className="outline-button" onClick={openAssistant}>{en ? 'Open Wren to compare facts' : '打开小渡比较个人信息'}</button>}
  </section>
}
