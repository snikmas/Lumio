import {contentText} from './catalogue-content'

type Copy = readonly [english: string, chinese: string]

// Only replace known editorial templates. An award-specific restriction must survive verbatim.
const scopeNotes = new Map<string, Copy>([
  ['Exact per-award URL and h1 title. Value comes only from the labelled Value field, never from donor/endowment amounts in background prose. Individual restrictions and published application dates retained.',
    ['Use the award value listed by the university. A donor’s total gift may be much larger.', '请以学校列出的奖学金金额为准。捐赠总额可能远高于个人可获资助额。']],
  ['Exact per-award URL and h1 title. Financial values, eligibility, application requirements and displayed status are scoped to this award. Missing exact deadlines remain missing.',
    ['Check this award’s own conditions and deadline before applying.', '申请前请核对这项奖学金的具体条件和截止日期。']],
  ['Exact Award Explorer row; offered-by, stage, citizenship, application requirement and estimated value apply only to this named listing. No per-row cycle inferred.',
    ['Check the study level and citizenship requirements for this award. The amount is an estimate.', '请核对这项奖学金对学习阶段和国籍的要求。所列金额为估算值。']],
  ['Exact public opportunity ID and title. Award field is not treated as a monetary benefit unless it publishes a currency/tuition value. Deadline is the displayed opportunity deadline, not a future forecast.',
    ['Dates apply to the listed round only. Check the amount or tuition waiver with the provider.', '日期仅适用于所列批次。请向资助方核实金额或学费减免额度。']],
  ['Named award paragraph in the November 2026 2026-2027 calendar. Boundaries follow the calendar contents hierarchy and next award heading; other sections are not inherited. Calendar publication is not a live open-round confirmation.',
    ['Listed in the 2026–2027 academic calendar published in November 2026. Check the current application dates.', '此奖项见于 2026 年 11 月发布的 2026–2027 学年校历。请核对本轮申请日期。']],
  ['Exact programName.en + programId. Visible competitions retain separate cycle, raw UTC timestamps and document link. Year-9999 dates are placeholders, never deadlines. Explicit closure/successor alerts take precedence. Detail documents must match the exact fund identifier; bounded main-content closure alerts may qualify an API-linked legacy programme. Undated terms deadlines remain distinct from dated competition timestamps.',
    ['Check each round’s dates in UTC and any notice of closure or replacement. Ignore dates showing the year 9999.', '请按批次核对申请时间（UTC）及停办或替代项目的通知。年份为 9999 的日期无效。']],
  ['No explicit directory introduction recovered; no audience inferred from URL. This is the scope under which the source lists this award, not proof of exclusive award eligibility.',
    ['Check who can apply on the award page. The directory category alone does not determine eligibility.', '请查看奖项官网的申请资格要求。仅凭目录分类无法确定是否符合条件。']],
  ['Exact public API id + name + baseline detail URL. utlyst=false explicitly means not announced; null dates are not filled. Published amount records preserve total-pool versus payment type and are not represented as guaranteed per-student amounts.',
    ['Check whether the published amount covers all recipients or one student. Individual funding is not guaranteed.', '请确认所列金额是资助总额还是每人可获金额。实际资助额以评审结果为准。']],
  ['Exact scholarship scheme ID and original h1 title; source last-update date retained. Historical/undated terms do not establish a current open cycle or applicant eligibility.',
    ['These terms may be outdated. Check this round’s eligibility requirements and dates.', '条款可能已过期，请核对本轮的申请资格和日期。']],
  ['Exact fund title and baseline PDF page; five-digit foundation ID retained. Original Swedish terms from the 31 January 2025 inventory, not translated, not a current-open confirmation. Recurring term wording is not converted to future dates.',
    ['The Swedish terms are from 31 January 2025. Check for new dates before applying.', '瑞典语条款来自 2025 年 1 月 31 日的资料。申请前请核实最新日期。']],
  ['Named award supported by positive funding-detail/list evidence or agent source-reader review. The specific route, audience and cycle in the cited source govern; no universal eligibility or open application inferred. Years in a donor or cohort name are not an application cycle.',
    ['Check who can apply, how and when. A year in the award name may refer to the donor or cohort.', '请核对申请资格、途径和时间。奖项名称中的年份可能指捐赠人或学生届别。']],
])

export function scholarshipScopeCopy(scope: string) {
  const copy = scopeNotes.get(scope)
  return copy && contentText(...copy)
}

const sourceStates = new Map<string, Copy>([
  ['published_deadline_not_passed_open_status_not_independently_confirmed', ['The deadline had not passed when checked. Confirm that applications are open.', '公布的截止日期尚未到，是否开放申请仍待核实']],
  ['historical_closed_call', ['Historical closed call', '往期申请已截止']],
  ['past_call', ['Past call', '往期申请']],
  ['overview', ['Overview only', '概览，尚未核实本轮申请状态']],
  ['closed_published_deadline_passed', ['The published deadline has passed.', '已过公布的截止日期。']],
  ['closed_all_visible_competition_deadlines_passed', ['All listed rounds have ended.', '所列批次均已截止。']],
  ['closed_to_new_entrants_continuing_students_only', ['Only continuing students can apply.', '仅限在读学生申请。']],
  ['published_closed_label_no_future_deadline_inferred', ['Applications were closed when checked. No new deadline was listed.', '核对时申请已截止，尚未公布下一轮截止日期。']],
  ['published_open_label_no_exact_deadline_inferred', ['Applications were open when checked. No exact deadline was listed.', '核对时申请已开放，未列出具体截止日期。']],
  ['published_round_not_yet_open', ['Applications had not opened when checked.', '核对时尚未开放申请。']],
  ['published_not_announced', ['The provider had not announced a round when checked.', '核对时资助方尚未发布申请通知。']],
  ['undated_current_open_status_not_published', ['The listing gives no application dates.', '条目未列出申请日期。']],
  ['undated_scheme_terms_current_round_not_published', ['The provider lists general terms without dates for this round.', '资助方仅列出一般条款，未注明本轮日期。']],
  ['competition_variants_current_round_unverified', ['Application dates vary by competition.', '各项竞赛的申请日期不同。']],
  ['published_multiple_dated_rounds_application_status_per_round', ['Check the dates for your round.', '请核对所选批次的日期。']],
  ['2027_brochure_conflicting_deadlines', ['The 2027 brochure lists conflicting deadlines. Contact the provider.', '2027 年简章中的截止日期不一致，请联系资助方核实。']],
  ['country_dependent', ['Dates depend on the country.', '日期因国家而异。']],
  ['historical_closed_replaced_program', ['This programme has been replaced.', '此项目已有替代项目。']],
])

export function scholarshipSourceState(status: string, closed: boolean) {
  if (closed && !status.includes('closed')) return contentText('The listed deadline has passed.', '已过所列截止日期。')
  const copy = sourceStates.get(status)
  if (copy) return contentText(...copy)
  const checked = /^(not_yet_)?open_on_(\d{4}-\d{2}-\d{2})$/.exec(status)
  if (checked) return checked[1]
    ? contentText(`Applications had not opened on ${checked[2]}.`, `截至 ${checked[2]} 尚未开放申请。`)
    : contentText(`Applications were open on ${checked[2]}. Check whether you can still apply.`, `${checked[2]} 可申请，请核实目前是否仍可申请。`)
  if (status.includes('closed')) return contentText('Applications have closed.', '申请已截止。')
  if (status.includes('historical') || status.includes('legacy')) return contentText('Past terms only.', '仅提供往期条款。')
  if (status.includes('programme_specific')) return contentText('Check the dates for your programme.', '请核对所选项目的日期。')
  return contentText('Check the latest call on the official website.', '请在官网核对最新申请通知。')
}
