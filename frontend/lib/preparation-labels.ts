import {currentLanguage} from './language'

export function copy(english: string, chinese: string) {
  return currentLanguage() === 'en' ? english : chinese
}

const portalLabels: Readonly<Record<string, string>> = {
  legal_name: '法定姓名（与护照一致）',
  email: '联系邮箱（选填）',
  registration_email: '注册邮箱',
  passport_number: '护照号码',
  nationality: '国籍（资格需单独核实）',
  date_of_birth: '出生日期',
  current_qualification: '当前学历',
  graduation_date: '毕业或预计毕业日期',
  passport: '护照',
  degrees: '学位证书',
  transcripts: '成绩单',
  language: '语言能力证明',
  study_plan: '学习计划',
  recommendations: '推荐信',
  medical: '体检证明',
  noncriminal: '无犯罪记录证明',
  china_study: '在华学习证明',
  supervisor: '导师接收函',
  achievements: '获奖与科研成果',
}

export function portalLabel(key: string, original: string) {
  return currentLanguage() === 'zh-CN' && Object.hasOwn(portalLabels, key) ? portalLabels[key] : original
}
