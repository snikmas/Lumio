export const PROFILE_REFERENCE_VERSION = "2026-11-18.2"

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
  readonly englishName?: string
  readonly type: string
  readonly country: string
  readonly region?: string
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

// Project membership comes from the historical MoE rosters cited in profile-reference-sources.txt.
// Zhengzhou retains its existing record and aliases below.
const projectUniversities: readonly (readonly [name: string, code: string, city: string])[] = [
  ["北京大学", "4111010001", "北京市"],
  ["中国人民大学", "4111010002", "北京市"],
  ["清华大学", "4111010003", "北京市"],
  ["北京交通大学", "4111010004", "北京市"],
  ["北京工业大学", "4111010005", "北京市"],
  ["北京航空航天大学", "4111010006", "北京市"],
  ["北京理工大学", "4111010007", "北京市"],
  ["北京科技大学", "4111010008", "北京市"],
  ["北京化工大学", "4111010010", "北京市"],
  ["北京邮电大学", "4111010013", "北京市"],
  ["中国农业大学", "4111010019", "北京市"],
  ["北京林业大学", "4111010022", "北京市"],
  ["北京中医药大学", "4111010026", "北京市"],
  ["北京师范大学", "4111010027", "北京市"],
  ["北京外国语大学", "4111010030", "北京市"],
  ["中国传媒大学", "4111010033", "北京市"],
  ["中央财经大学", "4111010034", "北京市"],
  ["对外经济贸易大学", "4111010036", "北京市"],
  ["北京体育大学", "4111010043", "北京市"],
  ["中央音乐学院", "4111010045", "北京市"],
  ["中央民族大学", "4111010052", "北京市"],
  ["中国政法大学", "4111010053", "北京市"],
  ["华北电力大学", "4111010054", "北京市"],
  ["南开大学", "4112010055", "天津市"],
  ["天津大学", "4112010056", "天津市"],
  ["天津医科大学", "4112010062", "天津市"],
  ["河北工业大学", "4113010080", "天津市"],
  ["太原理工大学", "4114010112", "太原市"],
  ["内蒙古大学", "4115010126", "呼和浩特市"],
  ["辽宁大学", "4121010140", "沈阳市"],
  ["大连理工大学", "4121010141", "大连市"],
  ["东北大学", "4121010145", "沈阳市"],
  ["大连海事大学", "4121010151", "大连市"],
  ["吉林大学", "4122010183", "长春市"],
  ["延边大学", "4122010184", "延边朝鲜族自治州"],
  ["东北师范大学", "4122010200", "长春市"],
  ["哈尔滨工业大学", "4123010213", "哈尔滨市"],
  ["哈尔滨工程大学", "4123010217", "哈尔滨市"],
  ["东北农业大学", "4123010224", "哈尔滨市"],
  ["东北林业大学", "4123010225", "哈尔滨市"],
  ["复旦大学", "4131010246", "上海市"],
  ["同济大学", "4131010247", "上海市"],
  ["上海交通大学", "4131010248", "上海市"],
  ["华东理工大学", "4131010251", "上海市"],
  ["东华大学", "4131010255", "上海市"],
  ["华东师范大学", "4131010269", "上海市"],
  ["上海外国语大学", "4131010271", "上海市"],
  ["上海财经大学", "4131010272", "上海市"],
  ["上海大学", "4131010280", "上海市"],
  ["南京大学", "4132010284", "南京市"],
  ["苏州大学", "4132010285", "苏州市"],
  ["东南大学", "4132010286", "南京市"],
  ["南京航空航天大学", "4132010287", "南京市"],
  ["南京理工大学", "4132010288", "南京市"],
  ["中国矿业大学", "4132010290", "徐州市"],
  ["中国矿业大学（北京）", "4111011413", "北京市"],
  ["河海大学", "4132010294", "南京市"],
  ["江南大学", "4132010295", "无锡市"],
  ["南京农业大学", "4132010307", "南京市"],
  ["中国药科大学", "4132010316", "南京市"],
  ["南京师范大学", "4132010319", "南京市"],
  ["浙江大学", "4133010335", "杭州市"],
  ["安徽大学", "4134010357", "合肥市"],
  ["中国科学技术大学", "4134010358", "合肥市"],
  ["合肥工业大学", "4134010359", "合肥市"],
  ["厦门大学", "4135010384", "厦门市"],
  ["福州大学", "4135010386", "福州市"],
  ["南昌大学", "4136010403", "南昌市"],
  ["山东大学", "4137010422", "济南市"],
  ["中国海洋大学", "4137010423", "青岛市"],
  ["中国石油大学（北京）", "4111011414", "北京市"],
  ["中国石油大学（华东）", "4137010425", "青岛市"],
  ["武汉大学", "4142010486", "武汉市"],
  ["华中科技大学", "4142010487", "武汉市"],
  ["中国地质大学（北京）", "4111011415", "北京市"],
  ["中国地质大学（武汉）", "4142010491", "武汉市"],
  ["武汉理工大学", "4142010497", "武汉市"],
  ["华中农业大学", "4142010504", "武汉市"],
  ["华中师范大学", "4142010511", "武汉市"],
  ["中南财经政法大学", "4142010520", "武汉市"],
  ["湖南大学", "4143010532", "长沙市"],
  ["中南大学", "4143010533", "长沙市"],
  ["湖南师范大学", "4143010542", "长沙市"],
  ["中山大学", "4144010558", "广州市"],
  ["暨南大学", "4144010559", "广州市"],
  ["华南理工大学", "4144010561", "广州市"],
  ["华南师范大学", "4144010574", "广州市"],
  ["广西大学", "4145010593", "南宁市"],
  ["海南大学", "4146010589", "海口市"],
  ["四川大学", "4151010610", "成都市"],
  ["西南交通大学", "4151010613", "成都市"],
  ["电子科技大学", "4151010614", "成都市"],
  ["四川农业大学", "4151010626", "雅安市"],
  ["西南财经大学", "4151010651", "成都市"],
  ["重庆大学", "4150010611", "重庆市"],
  ["西南大学", "4150010635", "重庆市"],
  ["贵州大学", "4152010657", "贵阳市"],
  ["云南大学", "4153010673", "昆明市"],
  ["西藏大学", "4154010694", "拉萨市"],
  ["西北大学", "4161010697", "西安市"],
  ["西安交通大学", "4161010698", "西安市"],
  ["西北工业大学", "4161010699", "西安市"],
  ["西安电子科技大学", "4161010701", "西安市"],
  ["长安大学", "4161010710", "西安市"],
  ["西北农林科技大学", "4161010712", "咸阳市"],
  ["陕西师范大学", "4161010718", "西安市"],
  ["兰州大学", "4162010730", "兰州市"],
  ["青海大学", "4163010743", "西宁市"],
  ["宁夏大学", "4164010749", "银川市"],
  ["新疆大学", "4165010755", "乌鲁木齐市"],
  ["石河子大学", "4165010759", "石河子市"],
]

const militaryUniversities = [
  ["国防科技大学", "91002", "长沙市", "国防科学技术大学"],
  ["海军军医大学", "91020", "上海市", "第二军医大学"],
  ["空军军医大学", "91030", "西安市", "第四军医大学"],
] as const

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
  ...projectUniversities.map(([label, code, city]): SchoolReference => ({
    id: `cn-school-${code.slice(-5)}`, label, city, location: city, country: "中国",
    status: "current", type: "公办本科", aliases: [],
    source: {...ministrySchools, code},
  })),
  ...militaryUniversities.map(([label, code, city, historical]): SchoolReference => ({
    id: `cn-school-${code}`, label, city, location: city, country: "中国",
    status: "current", type: "军队院校",
    aliases: [{label: historical, language: "zh", sourceUrl: "https://www.moe.gov.cn/srcsite/A22/s7065/200512/t20051223_82762.html"}],
    source: code === "91020"
      ? {namespace: "cn-admissions-code", code, edition: "2025", url: "https://www.xjzk.gov.cn/upload/resources/file/2025/03/13/29256.pdf"}
      : {namespace: "cn-admissions-code", code, edition: "2024", url: "https://szeb.sz.gov.cn/attachment/1/1457/1457610/11385017.pdf"},
  })),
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
