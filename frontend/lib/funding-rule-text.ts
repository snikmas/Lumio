import {copy} from './preparation-labels'

export const fundingActions = ['applying', 'accepting', 'holding'] as const
type FundingAction = typeof fundingActions[number]

export function fundingActionText(action: FundingAction) {
  switch (action) {
    case 'applying': return copy('Applying', '申请奖学金')
    case 'accepting': return copy('Accepting an award', '接受奖学金')
    case 'holding': return copy('Receiving benefits', '领取资助')
  }
}

const notices = new Map<string, [string, string]>([
  ['Select a separate scholarship application to check award rules.',
    ['Select a scholarship application to check the rules.', '请选择一份奖学金申请来核对规则。']],
  ['The recorded portal URL is unsafe or non-public; verify the official destination.',
    ['The saved link is unsafe or private. Check the official portal.', '已保存的链接不安全或未公开。请核实官方申请入口。']],
  ['A candidate rule needs your official-source and scope review. It is not an established restriction yet.',
    ['This rule is unconfirmed. Check the official source and who it covers.', '这条限制尚未核实。请核对官方来源和适用范围。']],
  ['The recorded rule’s award, intake or applicant category is unconfirmed. Check its official scope before acting.',
    ['Check which award, intake and applicants this rule covers.', '请核实这条规则适用的奖学金、入学批次和申请人类别。']],
  ['Another scholarship’s award identity is unconfirmed; verify whether the one-university rule covers it.',
    ['Identify the other scholarship and check whether the one-university rule applies.', '请确认另一项奖学金的名称，并核实是否限报一所大学。']],
  ['A related award has an unconfirmed applicant category; check its official scope.',
    ['Check which applicants the related award covers.', '请核实相关奖学金适用的申请人类别。']],
  ['Another scholarship has an unknown intake; verify its cycle before acting.',
    ['Check the other scholarship’s intake.', '请核实另一项奖学金的入学批次。']],
  ['Check whether the scholarships cover the same intake. One record gives only the year.',
    ['Check whether the scholarships cover the same intake. One record gives only the year.',
      '其中一份记录只注明了年份，请核实两项奖学金是否适用于同一入学批次。']],
  ['A related award has an unknown university; check the one-university rule.',
    ['Confirm the other award’s university and check the one-university rule.', '请确认另一项奖学金所属的大学，并核实是否限报一所大学。']],
  ['A relevant scholarship phase is unknown. Confirm applying, accepting or holding before proceeding.',
    ['Confirm whether you applied for, accepted or received the other award.', '请确认另一项奖学金的进度，是已申请、已接受还是已领取。']],
])

// Only rewrite the funding service's own notices. Award terms and quotations stay verbatim.
export function fundingNotice(text: string) {
  for (const action of fundingActions) {
    if (text === `No official ${action} restriction is recorded. This is not confirmation that combining awards is allowed. Research the exact award/intake or prepare an inquiry for your approval.`) {
      const stage = fundingActionText(action)
      return copy(`${stage} · No verified rule. Check this award and intake or draft an inquiry before combining awards.`,
        `${stage}的限制尚未核实。请查阅该奖学金本批次的规定，或起草咨询邮件，确认能否兼得。`)
    }
  }
  const translations = notices.get(text)
  return translations ? copy(...translations) : text
}
