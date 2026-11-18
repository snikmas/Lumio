export const PROFILE_REFERENCE_VERSION = "2026-11-18.1"

export interface ReferenceSource {
  readonly namespace: string
  readonly code: string
  readonly edition: string
  readonly url: string
}

export interface SchoolAlias {
  readonly label: string
  readonly language: "zh" | "en"
  readonly sourceUrl: string
  readonly supersededOn?: string
}

export interface SchoolReference {
  readonly id: string
  readonly label: string
  readonly englishName: string
  readonly type: string
  readonly country: string
  readonly region: string
  readonly city: string
  readonly location: string
  readonly aliases: readonly SchoolAlias[]
  readonly source: ReferenceSource
  readonly status: "current" | "predecessor"
  readonly successorId?: string
  readonly transitionDate?: string
}

export interface PriorMajorReference {
  readonly id: string
  readonly label: string
  readonly aliases: readonly string[]
  readonly source: ReferenceSource
}

export interface IntendedSubject {
  readonly id: string
  readonly label: string
  readonly aliases: readonly string[]
}

const ministrySchools = {
  namespace: "cn-moe-school",
  edition: "2024-06-20",
  url: "https://ghc.xust.edu.cn/__local/F/62/C7/8890209E97774B6E07297AEE381_9E094762_9A61C.pdf",
}

const zhengzhou = {
  type: "公办本科",
  country: "中国",
  region: "河南",
  city: "郑州",
  location: "河南 · 郑州",
  status: "current",
} as const

const adelaide = {
  type: "大学",
  country: "澳大利亚",
  region: "南澳大利亚州",
  city: "阿德莱德",
  location: "南澳大利亚州 · 阿德莱德",
} as const

const teqsaRegister = {
  namespace: "au-teqsa-provider",
  edition: "2026-11-18",
}

const zzuOverview = "https://ao.zzu.edu.cn/index/zdgl.htm"
const zzuEnglish = "https://english.zzu.edu.cn/2025-09/23/c_2254.htm"
const zzuliAbout = "https://en.zzuli.edu.cn/_s6/2015/0512/c348a2590/page.psp"
const zuaAbout = "https://english.zua.edu.cn/ABOUT/About.htm"
const adelaideMarketing = "https://adelaide.edu.au/content/dam/adelaideuniversity/documents/about/pdfs/Marketing%20Guide%20for%20Agents%20and%20Partners_July%202025.pdf"

export const schools: readonly SchoolReference[] = [
  {
    ...zhengzhou,
    id: "cn-school-10459",
    label: "郑州大学",
    englishName: "Zhengzhou University",
    aliases: [
      { label: "郑大", language: "zh", sourceUrl: zzuOverview },
      { label: "ZZU", language: "en", sourceUrl: zzuOverview },
      { label: "Zhengzhou University", language: "en", sourceUrl: zzuEnglish },
    ],
    source: { ...ministrySchools, code: "4141010459" },
  },
  {
    ...zhengzhou,
    id: "cn-school-10462",
    label: "郑州轻工业大学",
    englishName: "Zhengzhou University of Light Industry",
    aliases: [
      { label: "ZZULI", language: "en", sourceUrl: zzuliAbout },
      { label: "Zhengzhou University of Light Industry", language: "en", sourceUrl: zzuliAbout },
      {
        label: "郑州轻工业学院",
        language: "zh",
        sourceUrl: "https://www.moe.gov.cn/srcsite/A03/s181/201909/t20190910_398482.html",
        supersededOn: "2018-11-30",
      },
    ],
    source: { ...ministrySchools, code: "4141010462" },
  },
  {
    ...zhengzhou,
    id: "cn-school-10485",
    label: "郑州航空工业管理学院",
    englishName: "Zhengzhou University of Aeronautics",
    aliases: [
      { label: "ZUA", language: "en", sourceUrl: zuaAbout },
      { label: "Zhengzhou University of Aeronautics", language: "en", sourceUrl: zuaAbout },
    ],
    source: { ...ministrySchools, code: "4141010485" },
  },
  {
    ...adelaide,
    id: "au-school-prv14404",
    label: "阿德莱德大学（Adelaide University）",
    englishName: "Adelaide University",
    aliases: [{ label: "阿德莱德大学", language: "zh", sourceUrl: adelaideMarketing }],
    source: { ...teqsaRegister, code: "PRV14404", url: "https://www.teqsa.gov.au/provider/adelaide-university" },
    status: "current",
  },
  {
    ...adelaide,
    id: "au-school-prv12105",
    label: "The University of Adelaide",
    englishName: "The University of Adelaide",
    aliases: [],
    source: { ...teqsaRegister, code: "PRV12105", url: "https://www.teqsa.gov.au/provider/university-adelaide" },
    status: "predecessor",
    successorId: "au-school-prv14404",
    transitionDate: "2026-01-01",
  },
  {
    ...adelaide,
    id: "au-school-prv12107",
    label: "University of South Australia",
    englishName: "University of South Australia",
    aliases: [],
    source: { ...teqsaRegister, code: "PRV12107", url: "https://www.teqsa.gov.au/provider/university-south-australia" },
    status: "predecessor",
    successorId: "au-school-prv14404",
    transitionDate: "2026-01-01",
  },
]

const ministryMajors = {
  namespace: "cn-moe-undergraduate-major",
  edition: "2026",
  url: "https://www.moe.gov.cn/srcsite/A08/moe_1034/s3882/202604/W020260427440749576927.pdf",
}

const majorEntries: readonly (readonly [code: string, label: string, aliases: readonly string[]])[] = [
  ["020101", "经济学", ["Economics"]],
  ["020301K", "金融学", ["Finance"]],
  ["030101K", "法学", ["Law"]],
  ["050201", "英语", ["English"]],
  ["070101", "数学与应用数学", ["Mathematics and Applied Mathematics"]],
  ["080701", "电子信息工程", ["Electronic Information Engineering"]],
  ["080717T", "人工智能", ["Artificial Intelligence", "AI"]],
  ["080901", "计算机科学与技术", ["Computer Science and Technology", "Computer Science", "CS"]],
  ["080902", "软件工程", ["Software Engineering"]],
  ["080904K", "信息安全", ["Information Security"]],
  ["080910T", "数据科学与大数据技术", ["Data Science and Big Data Technology"]],
  ["100201K", "临床医学", ["Clinical Medicine"]],
  ["120201K", "工商管理", ["Business Administration"]],
  ["120203K", "会计学", ["Accounting"]],
]

export const priorMajors: readonly PriorMajorReference[] = majorEntries.map(([code, label, aliases]) => ({
  id: `cn-major-${code}`,
  label,
  aliases,
  source: { ...ministryMajors, code },
}))

export const intendedSubjects: readonly IntendedSubject[] = [
  { id: "computing", label: "计算机科学", aliases: ["Computer Science", "Computing", "CS"] },
  { id: "artificial-intelligence", label: "人工智能", aliases: ["Artificial Intelligence", "AI", "机器学习", "Machine Learning"] },
  { id: "data-science", label: "数据科学", aliases: ["Data Science", "数据分析", "Data Analytics"] },
  { id: "engineering", label: "工程与技术", aliases: ["Engineering", "Technology"] },
  { id: "environment", label: "环境与可持续发展", aliases: ["Environmental Studies", "Sustainability", "ESG"] },
  { id: "economics-finance", label: "经济与金融", aliases: ["Economics", "Finance", "经济学", "金融学"] },
  { id: "business-management", label: "商业与管理", aliases: ["Business", "Management", "商科"] },
  { id: "social-sciences", label: "社会科学", aliases: ["Social Sciences", "社会学", "Sociology"] },
  { id: "humanities", label: "人文与语言", aliases: ["Humanities", "Languages"] },
  { id: "medicine-health", label: "医学与健康", aliases: ["Medicine", "Health", "公共卫生", "Public Health"] },
  { id: "life-sciences", label: "生命科学", aliases: ["Life Sciences", "Biology", "生物"] },
  { id: "arts-design", label: "艺术与设计", aliases: ["Arts", "Design"] },
  { id: "interdisciplinary", label: "跨学科方向", aliases: ["Interdisciplinary", "交叉学科", "复合方向"] },
]
