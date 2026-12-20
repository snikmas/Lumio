import {registrationGuidance} from './programme-references'
import type {SourceBookmark} from './source-bookmarks'
import type {Opportunity, SavedItem} from './catalogue'
import {publicComparisonTiming, type SavedComparison} from './funding-comparisons'
import {sourceDeadline, type Lead} from './funding-routes'
import {currentLanguage} from './language'
import {lengthOf, opportunityDates, opportunityValue, originalBenefit, savedSourceWarning} from './opportunity-facts'

const copy = (english: string, chinese: string) => currentLanguage() === 'en' ? english : chinese
export type SavedSchool = {id: string; name: string; place: string | null}

type PublicLead = Pick<Lead, 'route' | 'award' | 'intake'>

export function comparisonDates(lead: Parameters<typeof publicComparisonTiming>[0], when: Date | string) {
  const {batch, admission, funding, next, nextDate, admissionPassed, fundingPassed} = publicComparisonTiming(lead, when)
  const registration = registrationGuidance(lead.route) && !admission
  const labels = {
    batch: copy('Next batch', '下一批次'),
    admission: lead.route.review || registration ? copy('Final admission deadline', '最终申请截止日') : copy('Admission closes', '入学申请截止'),
    funding: copy('Funding closes', '资助申请截止'),
  }
  const passed = copy(' · Date passed', ' · 日期已过')
  const unknown = copy('Unverified', '待核实')
  const dates = {
    batch, admission: admission ? sourceDeadline(lead.route) + (admissionPassed ? passed : '') : unknown,
    funding: funding ? sourceDeadline(lead.award) + (fundingPassed ? passed : '') : lead.award ? unknown : '',
  }
  const check = next ? labels[next.kind] + ' · ' + dates[next.kind]
    : registration ? copy('Check for a separate deadline after registration', '请核实注册后是否另有材料或申请截止日')
    : copy('Check the next intake and closing dates', '核实下一入学批次和截止日期')
  const clock = next?.kind === 'admission' ? lead.route.closing : next?.kind === 'funding' ? lead.award?.closing : null
  const zone = clock?.timezone ? (clock.time ? copy('Verify against the source', '请核对官方来源') : copy('Confirm closing hour', '请核实截止时刻'))
    : nextDate?.timezone === 'Asia/Shanghai'
      ? copy('Beijing time · confirm closing hour', '北京时间 · 请核实截止时刻')
      : copy('Check closing time and time zone', '请核实截止时刻和时区')
  return {check, zone, ...dates, labels, next}
}

function csvValue(value: string) {
  const text = /^\s*[=+@-]/.test(value) ? "'" + value : value
  return `"${text.replace(/"/g, '""')}"`
}

export function savedCsv(items: Opportunity[], schools: SavedSchool[], comparisons: SavedComparison[], leads: Lead[],
  when: Date | string, bookmarks?: ReadonlyMap<string, SavedItem>, sources: SourceBookmark[] = []) {
  const rows = [currentLanguage() === 'en'
    ? ['Kind', 'Name', 'Institution', 'Dates', 'Tuition', 'Length', 'Intake', 'Source', 'Source checked', 'Award',
      'Award deadline', 'Award source', 'Award checked', 'Campus', 'Degree', 'Award benefit', 'Saved at',
      'Next batch', 'Current check', 'Time zone', 'Course list', 'Source status', 'Original benefit wording', 'Listing source']
    : ['类型', '名称', '学校', '申请日期', '学费', '学制', '入学批次', '来源', '来源核对日期', '奖学金', '资助申请截止',
      '奖学金来源', '奖学金核对日期', '校区', '学位', '资助内容', '保存时间', '下一批次', '当前需核实', '时区', '专业目录', '来源状态', '资助说明原文', '目录来源']]
  for (const item of items) {
    const award = item.kind === 'scholarship'
    const value = opportunityValue(item)
    const saved = bookmarks?.get(item.opportunity_id)
    const dates = opportunityDates(item, when, saved).map(row => row.label).join(' / ')
    rows.push([copy(item.kind, award ? '奖学金' : '项目'), item.name, item.target.institution ?? '', dates,
      award ? '' : value, lengthOf(item) ?? '', item.target.intake ?? '', item.target.candidate_url,
      item.catalogue.checked_at.slice(0, 10), award ? item.name : '', '', '', '', item.target.campus ?? '',
      item.target.qualification ?? '', award ? value : '', '', '', '', '', '', savedSourceWarning(saved), originalBenefit(item)])
  }
  for (const {snapshot, saved_at} of sources) {
    const {selection, institution, checked_on} = snapshot
    const award = selection.kind === 'scholarship'
    const kind = award ? copy('scholarship lead', '奖学金线索') : copy('programme lead', '项目线索')
    rows.push([kind, selection.title, institution, '', '', '', '', selection.url, checked_on,
      award ? selection.title : '', '', '', '', selection.campus ?? '', selection.levels.join(' / '),
      '', saved_at, '', '', '', '', copy('Research lead', '待核实的线索'), '', selection.source_url])
  }
  for (const school of schools) rows.push([copy('university', '大学'), school.name, school.name])
  function addLead(kind: string, lead: PublicLead, savedAt = '') {
    const {route, award, intake} = lead
    const dates = comparisonDates(lead, when)
    const zone = dates.next?.kind === 'funding' ? award?.closing?.timezone
      : dates.next?.kind === 'admission' ? route.closing?.timezone : null
    rows.push([kind, route.title, route.university, dates.labels.admission + ' · ' + dates.admission, '', '', intake,
      route.url, route.checked, award?.title ?? '', dates.funding, award?.url ?? '', award?.checked ?? '', route.campus,
      route.level, '', savedAt, dates.batch ?? '', dates.check, zone || dates.zone, route.review?.course ?? ''])
  }
  for (const item of comparisons) addLead(copy('workspace comparison', '工作区比较'), item.snapshot, item.saved_at)
  for (const lead of leads) addLead(copy('browser lead', '浏览器线索'), lead)
  return rows.map(row => rows[0].map((_, index) => csvValue(row[index] ?? '')).join(',')).join('\r\n')
}

export function downloadText(text: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], {type: type + ';charset=utf-8'}))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
}
