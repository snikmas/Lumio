import {catalogueText} from './catalogue-display'
import {copy} from './preparation-labels'

// Keep the reviewed wording as the lookup key so edits to dates, amounts or restrictions
// cannot silently inherit an older summary.
const summaries = new Map<string, [string, string]>([
  ['2027–2028 TypeB call; batches have different level/major limits. Not all listed undergraduate programmes are eligible in every batch.', [
    'Type B, 2027–28. Degree and subject rules vary by round. Some undergraduate courses are excluded in certain rounds.',
    '2027–2028 学年 B 类奖学金。各批次对学位和专业的要求不同，部分批次不接受某些本科专业。',
  ]],
  ['Tuition/housing exemption, insurance; monthly bachelor2500/master3000/doctor3500RMB for12months/year.', [
    'The award waives tuition and housing and includes insurance. Monthly stipend for 12 months a year — CNY 3,500 for PhD students, CNY 3,000 for master’s students and CNY 2,500 for undergraduates.',
    '免学费和住宿费，含保险。生活费每年发放 12 个月，每月博士生 3,500 元、硕士生 3,000 元、本科生 2,500 元。',
  ]],
  ['Non-Chinese, source age/degree/language requirements; average≥80, potentially≥78 for exceptional research.', [
    'Applicants must be non-Chinese citizens. Check age, degree and language requirements. The minimum average is 80, possibly 78 for exceptional research.',
    '申请人须为非中国籍公民。请核对年龄、学历和语言要求。均分须达到 80 分，科研表现特别突出者可能放宽至 78 分。',
  ]],
  ['Batch1:2026-11-09 to2027-02-28, master/doctorate only, all majors. Batch2:2027-03-01 to2027-03-31, expected transport/mechanical/computer/civil/vehicle engineering; final availability per call.', [
    '9 Nov 2026 – 28 Feb 2027 covers all majors for master’s and PhD applicants only. For 1–31 Mar 2027, transport, mechanical, computer, civil and vehicle engineering are expected. Confirm the final list and closing times with the university.',
    '第一批（2026 年 11 月 9 日至 2027 年 2 月 28 日）仅限硕士和博士，不限专业。第二批（2027 年 3 月 1 日至 31 日）预计包括交通、机械、计算机、土木和车辆工程，最终专业和截止时刻请以学校通知为准。',
  ]],
  ['CSC TypeB agency10710 plus Chang’an application system;600RMB non-refundable application fee.', [
    'Apply through both CSC Type B (agency 10710) and Chang’an University. The CNY 600 application fee is non-refundable.',
    '须同时通过 CSC 系统（B 类，受理机构编号 10710）和长安大学申请系统提交申请。申请费 600 元，不予退还。',
  ]],
])

export function fundingTerm(term: string) {
  const summary = summaries.get(term)
  return summary ? copy(...summary) : catalogueText(term)
}
