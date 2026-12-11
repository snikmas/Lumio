'use client'

import { AcademicName,useAcademicLabel } from '@/lib/academic-names'
import { applicationStatusText } from '@/lib/application-status-text'
import { ChineseText } from '@/lib/chinese-display'
import type { Draft } from '@/lib/workspace-api'
import { FileText } from 'lucide-react'
import { intakeLabel } from '../lib/catalogue-display'
import { localizedLabels,t } from '../lib/language'
import styles from './application-records.module.css'

const requirementEvidence: Record<string, string> = localizedLabels({
  supported: '有来源支持',
  uncertain: '证据待核对',
  conflicting: '来源存在冲突',
  unavailable: '来源暂不可用',
})

const costPeriods = localizedLabels({
  academic_year: '每学年', semester: '每学期', subject: '每门课', once: '一次性', programme: '整个课程',
})

const considerationLabels = localizedLabels({
  unassessed: '个人资格尚未评估',
  needs_review: '个人资格待核对',
  not_applicable: '不符合已核对的条件',
  applicable: '初步符合已核对的条件',
})

export function useProgrammeTitle() {
  const label = useAcademicLabel()
  return (target: Draft['target']) => [label(target.institution), label(target.programme)].filter(Boolean).join(' · ') || t("项目待确认")
}

function DraftSources({draft, ids}: {draft: Draft; ids: string[]}) {
  const display = useAcademicLabel()
  return draft.evidence.filter(source => ids.includes(source.evidence_id)).map(source => {
    const fixture = source.mode === 'fixture'
    const excerpt = source.excerpt.length > 1200 ? `${source.excerpt.slice(0, 1200)}…` : source.excerpt
    return <details className="source-evidence" key={source.evidence_id}>
      <summary>{fixture ? t("样例来源") : source.mode === 'manual' ? t("操作人手动添加的来源") : t("自动抓取的候选来源")}{source.applicable_scope && ` · ${display(source.applicable_scope)}`}</summary>
      <p>{excerpt}</p>
      <a href={source.url} target="_blank" rel="noreferrer">{fixture ? t("样例来源链接") : t("官方来源")}</a>
      <small>{t("核对时间：")}{source.checked_at}</small>
    </details>
  })
}

function moneyLabel({amount, currency}: NonNullable<Draft['fees']>[number]['money']) {
  return amount == null ? t("金额待核实（{0}）", currency) : `${currency} ${amount}`
}

function DraftCostsAndFunding({draft}: {draft: Draft}) {
  const display = useAcademicLabel()
  return <>
    {!!draft.fees?.length && <section className={styles.draftSection} aria-label={t("申请费用")}>
      <h3 className="section-title">{t("申请费用")}</h3>
      {draft.fees.map(fee => <div className="requirement-row" key={fee.fee_id}><div>
        <strong><ChineseText value={fee.description}/> · {moneyLabel(fee.money)} · {costPeriods[fee.period]}</strong>
        <small>{[fee.academic_year, fee.student_category, fee.fee_category, fee.applicable_scope].filter(Boolean).map(display).join(' · ')}</small>
        <p><ChineseText value={fee.note}/></p>
        <small>{requirementEvidence[fee.evidence_state] || fee.evidence_state}</small>
        <DraftSources draft={draft} ids={fee.evidence_ids}/>
      </div></div>)}
    </section>}
    {!!draft.scholarships.length && <section className={styles.draftSection} aria-label={t("候选资助")}>
      <h3 className="section-title">{t("候选资助")}</h3>
      <p className="section-description">{t("个人资助以正式录取或资助通知为准。")}</p>
      {draft.scholarships.map(award => <div className="requirement-row" key={award.scholarship_id}><div>
        <strong><AcademicName value={award.name}/></strong>
        <small>{[considerationLabels[award.consideration_state], requirementEvidence[award.evidence_state], display(award.applicable_scope)].filter(Boolean).join(' · ')}</small>
        {!!award.benefits?.length && <ul>{award.benefits.map((benefit, i) => <li key={i}>
          <ChineseText value={benefit.description}/> · {benefit.money ? moneyLabel(benefit.money)
            : benefit.tuition_percent != null ? t("学费减免 {0}%", benefit.tuition_percent) : t("金额待核实")} · {benefit.period ? costPeriods[benefit.period] : t("期限{0}", t("待核实"))}
        </li>)}</ul>}
        {!!award.conditions?.length && <><p>{t("适用条件")}</p><ul>{award.conditions.map((condition, i) => <li key={i}><ChineseText value={condition}/></li>)}</ul></>}
        {award.application_method && <p>{t("申请方式：")}<ChineseText value={award.application_method}/></p>}
        <p><ChineseText value={award.note}/></p>
        <DraftSources draft={draft} ids={award.evidence_ids ?? []}/>
      </div></div>)}
    </section>}
  </>
}

function DraftRequirementList({draft, needsReview}: {draft: Draft; needsReview: boolean}) {
  const rows = draft.requirements.filter(item => (item.evidence_state !== 'supported') === needsReview)
  if (!rows.length) return null
  return <section className="requirement-list" aria-label={needsReview ? t("适用范围或证据待核对") : t("有来源支持的要求")}>
    <h3 className="section-title">{needsReview ? t("适用范围或证据待核对") : t("有来源支持的要求")}</h3>
    {needsReview && <p className="section-description">{t("先核对适用对象与阶段。入学后的学习、考试或毕业规定可能不适用于当前申请。")}</p>}
    {rows.map(item => <div className="requirement-row" key={item.requirement_id} data-requirement-id={item.requirement_id} tabIndex={-1}><FileText size={18} aria-hidden="true"/>
      <div><strong><ChineseText value={item.text}/></strong>
        <small>{requirementEvidence[item.evidence_state] || item.evidence_state}{needsReview ? '' : t(" · 材料满足情况尚待确认")}</small>
        {item.applicable_scope && <small>{t("适用范围：")}<ChineseText value={item.applicable_scope}/></small>}
        <DraftSources draft={draft} ids={item.evidence_ids}/>
      </div>
    </div>)}
  </section>
}

export function DraftDetails({draft, savedRecord = false}: {draft: Draft; savedRecord?: boolean}) {
  const programmeTitle = useProgrammeTitle()
  const sourceMode = draft.evidence.length === 0 ? t("暂无保留的来源")
    : draft.evidence.some(item => item.mode === 'fixture') ? t("离线样例来源")
      : draft.evidence.every(item => item.mode === 'manual') ? t("操作人手动添加的来源")
        : draft.evidence.some(item => item.mode === 'manual') ? t("自动抓取候选与手动补充来源") : t("自动抓取的候选来源")
  return <section><h2 className="section-title">{savedRecord ? t("申请要求与来源") : programmeTitle(draft.target)}</h2>
    <p className="section-description">{!savedRecord && `${intakeLabel(draft.target.intake)} · `}{sourceMode} {t("· 要求可能不完整，尚未确认申请资格")}</p>
    {draft.source_gaps.length > 0 && <div className="connection-notice">{draft.source_gaps.map((gap, i) => <p key={i}>{applicationStatusText(gap)}</p>)}</div>}
    <DraftRequirementList draft={draft} needsReview={false}/>
    <DraftRequirementList draft={draft} needsReview/>
    {draft.requirements.length === 0 && <p className="empty-state">{t("尚无已保存的要求条目。")}</p>}
    <DraftCostsAndFunding draft={draft}/>
  </section>
}
