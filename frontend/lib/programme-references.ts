// Each edition is pinned to a course URL and year. Retain previous editions
// for saved comparisons even after a new intake is published.
const delft = 'https://www.tudelft.nl/en/onderwijs/opleidingen/bachelors/computer-science-and-engineering/bachelor-of-computer-science-and-engineering'
const manchester = 'https://www.manchester.ac.uk/study/masters/courses/list/04342/msc-mechanical-engineering-design/'
const sheffield = 'https://sheffield.ac.uk/postgraduate/taught/courses/2027/advanced-mechanical-engineering-msc'

type Reference = {
  course: string
  level: string
  checked: string
  intake: string
  points: {en: string; zh: string; source: string}[]
}

const guides: Reference[] = [
  {
    course:delft, level:'bachelor', intake:'2027', checked:'2026-12-20',
    points:[
      {
        en:'Annual tuition for 2027–28 is €20,563 for non-EU/EFTA nationals and €2,771 for EU/EFTA nationals. Check your fee category.',
        zh:'2027–28 学年学费为非欧盟及欧洲自由贸易联盟国家学生每年 20,563 欧元，成员国学生每年 2,771 欧元。请核实适用的收费类别。',
        source:delft+'/from-application-to-enrollment/tuition-and-fees',
      },
      {
        en:'An English-only track is available. With a foreign diploma, the bilingual track also requires proof of Dutch.',
        zh:'可选全英文授课方向。持国外文凭申请荷英双语方向，还须满足荷兰语要求。',
        source:delft,
      },
      {
        en:'Places are limited. Register in Studielink before 23:59 CET on 15 January 2027. With an international secondary diploma, complete Osiris by 15 January too.',
        zh:'名额有限。请在欧洲中部时间 2027 年 1 月 15 日 23:59 前完成 Studielink 注册。持国际中学文凭者还须在 1 月 15 日前通过 Osiris 交齐材料。',
        source:delft+'/from-application-to-enrollment/selection-procedure',
      },
    ],
  },
  {
    course:manchester, level:'master', intake:'2027', checked:'2026-12-20',
    points:[
      {
        en:'September 2027 annual tuition is £40,300 for international students including EU students, or £17,100 at the UK rate.',
        zh:'2027 年 9 月入学的国际学生（含欧盟学生）年学费为 40,300 英镑，适用英国本地收费标准者为 17,100 英镑。',
        source:manchester,
      },
      {
        en:'Normally a UK 2:1 or equivalent in a relevant science or engineering field. Manchester considers relevant module marks. IELTS requires 7.0 overall and 6.5 in each skill.',
        zh:'一般要求相关理工科英国二等一学位或同等学历，并考察相关课程成绩。雅思要求总分 7.0、单项至少 6.5。',
        source:manchester,
      },
    ],
  },
  {
    course:sheffield, level:'master', intake:'2027', checked:'2026-12-20',
    points:[
      {
        en:'Check your transcript for a relevant 2:1 or equivalent and modules in at least two areas among solid mechanics, dynamics, thermodynamics and fluids. Lab and experimental modules do not count.',
        zh:'一般要求相关专业英国二等一学位或同等学历。请核对成绩单，固体力学、动力学、热力学和流体力学四类中至少两类须有相应课程，实验课不计入。',
        source:sheffield,
      },
      {
        en:'The course includes an individual research project. IELTS requires 6.5 overall and 6.0 in each skill, or an accepted equivalent.',
        zh:'课程包括独立研究项目。雅思要求总分 6.5、单项至少 6.0，也可提交学校认可的同等语言成绩。',
        source:sheffield,
      },
    ],
  },
]

export function programmeReference(url: string | null | undefined, levels: string[], edition?: string) {
  return guides.find(item => item.course === url && levels.includes(item.level) &&
    (edition === undefined || edition === item.checked))
}

const engineeringProject = '/study/postgraduate-research/fees-and-funding/search-for-funding/school-of-engineering-scholarship/'
export const engineeringProjectSource = 'https://www.eps.manchester.ac.uk' + engineeringProject

export function requiresPhdProject(url: string) {
  return url === engineeringProjectSource || url === 'https://www.se.manchester.ac.uk' + engineeringProject
}
