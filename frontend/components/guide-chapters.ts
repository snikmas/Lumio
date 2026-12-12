import type {Language} from "@/lib/language"

export const chapters = [
  {
    id:'direction', title:'Before you start', category:'Foundations',
    description:'Gather your school records and documents.',
    article:'Build your application on confirmed facts',
    sections:[
      {title:'Start with what you know', text:'In Profile, record your current or previous school, prior subject and education. Keep the subject you have studied separate from the subject you want to study next. Leave undecided goals open.'},
      {title:'Make experience specific', text:'Write down your role, what you contributed, what changed and what evidence supports the result. Include dates and the grading scale for any scores. Lumio stores your notes separately from verified documents.'},
      {title:'Keep documents reusable', text:'Upload an original once in Documents, then confirm which applications it belongs to. Check each institution’s language, certification and file-format requirements. Upload separate versions when those requirements differ.'},
      {title:'Confirm before using', text:'Saving your profile confirms that record. It does not rewrite an existing application. Review the sourced requirements and the information being used before confirming an application.'},
    ],
  },
  {
    id:'programme', title:'Choosing programmes', category:'Shortlisting',
    description:'Compare courses, entry requirements and deadlines.',
    article:'Read requirements without filling the gaps yourself',
    sections:[
      {title:'Compare like with like', text:'Use Explore to narrow the university directory by destination and degree. Compare the qualification, intake and subject. For a taught degree, inspect modules, project work and placement arrangements. For research, check supervision and funding conditions.'},
      {title:'Read the exact requirements', text:'Open the official source and check academic, subject, language and document requirements individually. A grade requirement does not replace a prerequisite module. Requirements may differ by intake and applicant category. Unresolved differences should remain marked for checking.'},
      {title:'Separate the deadlines', text:'Confirm the programme and intake first, then check whether international applicants have a separate deadline. Admission, scholarships and document submission can close on different dates. Check the institution’s timezone as well as the date.'},
      {title:'Turn a shortlist into preparation', text:'Saving a programme keeps it as a candidate. Open the saved programme, start preparation, inspect the sourced preview and confirm the application. That application then has its own checklist, documents and next action.'},
    ],
  },
  {
    id:'writing', title:'Writing statements', category:'Writing',
    description:'Support your answer with specific examples.',
    article:'Write to the actual question',
    sections:[
      {title:'Keep the brief beside you', text:'Read the exact statement prompt and official word limit in the application portal. In Writing, choose “Start with a prompt” or open Prompt in an existing draft. Save the question and word limit before requesting feedback. Check them against the portal before you export.'},
      {title:'Use evidence, not a template', text:'Choose experiences that explain why this subject is a sensible next step. Describe your own contribution and result, then connect them to what you want to learn. A possible outline is motivation, relevant evidence, programme connection and next steps. Adapt it to the question.'},
      {title:'Save before checking', text:'Writing saves drafts locally and retains revisions. Save the current text before running local structure and formatting checks. Those checks report counts and self-review questions. They cannot predict admission. Preview a formatting proposal before accepting it.'},
      {title:'Export the right version', text:'Choose a saved version when exporting. Download DOCX, PDF or TXT, use print, or store a supported export in Documents. Unsaved text is not part of that saved-version export. Check the final file against the application portal’s instructions.'},
    ],
  },
  {
    id:'funding', title:'Funding', category:'Funding',
    description:'Check eligibility, costs and award deadlines.',
    article:'Plan funding as its own decision',
    sections:[
      {title:'Check what the award covers', text:'In Explore, open Scholarships and read the official award source. Separate tuition support from living costs, travel and other expenses. Check the award period, renewal conditions and currency. A headline amount does not establish total affordability.'},
      {title:'Confirm eligibility', text:'Check degree level, subject, applicant category and any destination or residency restrictions. Some awards are automatic with admission. Others require a separate form, nomination or supporting documents. Do not assume that admission makes you eligible.'},
      {title:'Keep award dates separate', text:'An award may close before admission or require an offer first. Record and check the actual award deadline and its dependency on the programme. Keep several possible funding routes rather than treating an unconfirmed award as secured.'},
      {title:'Use your own budget', text:'The optional Profile budget records an amount, currency and period. Use a consistent period when comparing it with official costs. Confirm exchange rates, living-cost assumptions and uncovered expenses separately. The profile does not guarantee a funding outcome.'},
    ],
  },
  {
    id:'after', title:'After you apply', category:'Late stage',
    description:'Track replies, requests and offer conditions.',
    article:'Keep every application’s next step visible',
    sections:[
      {title:'Record what actually happened', text:'Track each application separately. An applicant-reported submission is different from an institution-confirmed acknowledgement or decision. Keep the portal receipt, message or official record that supports the update.'},
      {title:'Follow up on requests', text:'Check the official portal and institutional messages for missing documents, interview invitations or other requests. Record the next action and deadline for that application. Uploading a file into Lumio does not submit it to the institution.'},
      {title:'Compare conditions before deciding', text:'Read offer conditions, deposit dates, funding terms and any deferral rules from the institution. Payments, declarations, signatures and offer acceptance remain your responsibility. The workspace does not take those actions for you.'},
      {title:'Keep the record current', text:'Open Plan to review the recorded requirement that needs attention. Keep waiting, decisions and outcomes attached to the relevant application rather than treating your whole shortlist as one shared status.'},
    ],
  },
] as const
export type ChapterId = typeof chapters[number]['id']

type GuideChapter = {
  id: ChapterId
  title: string
  category: string
  description: string
  article: string
  sections: readonly {title: string; text: string}[]
}

const chinese: readonly GuideChapter[] = [
  {
    id:'direction', title:'申请前的准备', category:'基础信息',
    description:'整理学业记录和申请材料。',
    article:'从已确认的信息开始准备申请',
    sections:[
      {title:'先填已确定的信息', text:'在个人资料里填写就读或毕业院校、所学专业和学历。把原来的专业和下一阶段希望学习的方向分开填写。尚未确定的目标可以先留空。'},
      {title:'把经历写具体', text:'记录你的角色、具体贡献、成果和能证明成果的材料。写明时间，成绩还要注明评分标准。你填的备注和已核实的文件会分开保存。'},
      {title:'让材料可以重复使用', text:'在材料库上传原件，再确认它适用于哪些申请。逐一核对各院校对语言、认证和文件格式的要求。要求不同时，请分别上传相应版本。'},
      {title:'使用前再确认一次', text:'保存个人资料后，已有的申请仍保留原来的信息。确认申请前，请核对有来源的院校要求和这次申请实际使用的资料。'},
    ],
  },
  {
    id:'programme', title:'选择项目', category:'筛选项目',
    description:'比较课程、入学要求和截止日期。',
    article:'逐项核对申请要求，保留待确认的问题',
    sections:[
      {title:'比较同一层次的项目', text:'在探索页按目的地和学位筛选院校，核对学历层次、入学时间与专业方向。授课型项目要看课程、实践和实习安排，研究型项目则要核实导师和资助条件。'},
      {title:'逐条阅读具体要求', text:'打开官方网站，分别核实学业、专业、语言和材料要求。达到成绩门槛后，还要确认是否修过先修课程。要求可能因入学批次和申请人类别而异，存在疑问的地方先标为待核实。'},
      {title:'区分不同的截止日期', text:'先确认项目和入学批次，再查看国际申请人是否有单独的截止日期。入学申请、奖学金申请和补交材料的截止时间可能不同。请同时核对日期和院校采用的时区。'},
      {title:'从收藏到准备申请', text:'收藏后，项目会列入候选名单。打开已收藏的项目开始准备，核对预览中的信息及来源，再确认申请。每份申请都有自己的清单、材料和下一步任务。'},
    ],
  },
  {
    id:'writing', title:'撰写申请文书', category:'文书写作',
    description:'用具体事例回答题目。',
    article:'紧扣院校的文书题目',
    sections:[
      {title:'把题目放在手边', text:'在申请系统核对原题和字数上限。在写作页从题目开始新建草稿，或打开已有草稿的题目。请求反馈前先保存原题和字数限制，导出前再对照官网核实。'},
      {title:'用经历支撑你的观点', text:'选择能说明你为何想继续学习这个专业的经历。写清你做了什么、取得哪些成果，再联系想深入学习的内容。可按动机、相关经历、项目契合度和未来计划组织内容，具体顺序根据题目调整。'},
      {title:'先保存，再检查', text:'写作区会保留本地草稿和修订版本。运行本地结构与格式检查前先保存正文。检查会给出统计和自查问题，无法预测录取结果。应用格式建议前请先查看预览。'},
      {title:'导出正确的版本', text:'选择已保存的版本，下载 DOCX、PDF 或 TXT，或打印、将支持的格式保存到材料库。未保存的文字不会出现在该版本的导出文件中。请按申请系统的要求检查最终文件。'},
    ],
  },
  {
    id:'funding', title:'奖学金与预算', category:'资金规划',
    description:'核对申请资格、费用和奖学金截止日期。',
    article:'单独规划申请资金',
    sections:[
      {title:'了解奖学金覆盖范围', text:'在探索页打开奖学金，阅读官方说明。分开计算学费、生活费、交通费等开支，核实资助期限、续领条件和币种。只看奖学金总额无法判断是否负担得起全部费用。'},
      {title:'确认申请资格', text:'核实学位层次、专业、申请人类别和地区或居住地限制。有些奖学金在录取时自动评审，另一些需要单独填表、获得提名或提交证明。获得录取后仍要核对资助资格。'},
      {title:'单独记录奖学金日期', text:'有些奖学金在入学申请之前截止，另一些需要先拿到录取通知。记录实际截止时间及与项目申请的先后关系。资助尚未确认时，请保留其他筹资方案。'},
      {title:'用自己的预算做比较', text:'可以在个人资料中填写预算金额、币种和周期。与官方费用比较时使用相同周期，分别核实汇率、生活费估算和自付费用。填写预算不会保证获得资助。'},
    ],
  },
  {
    id:'after', title:'递交申请后', category:'跟进申请',
    description:'跟踪院校回复、补件请求和录取条件。',
    article:'明确每份申请的下一步',
    sections:[
      {title:'如实记录进展', text:'分别跟踪每份申请。自己标记已提交与院校确认收件、作出决定是不同的状态。请保留申请系统的回执、消息或官方记录作为依据。'},
      {title:'及时处理院校请求', text:'查看官方申请系统和院校消息，留意补件要求、面试邀请等通知。在对应申请中记录下一步任务和截止时间。上传到 Lumio 的文件仍需通过院校指定渠道提交。'},
      {title:'决定前比较录取条件', text:'阅读院校公布的录取条件、押金缴纳期限、资助条款和延期规定。付款、声明、签字和接受录取都需要你本人完成。'},
      {title:'及时更新申请记录', text:'打开申请计划查看需要处理的要求。把等待、决定和结果分别记录在相应的申请下，避免混淆不同项目的进度。'},
    ],
  },
]

export function guideChapters(language:Language): readonly GuideChapter[] {
  return language === 'en' ? chapters : chinese
}

export function matchesChapter(chapter:GuideChapter, query:string) {
  const text = [chapter.title, chapter.category, chapter.description, chapter.article,
    ...chapter.sections.flatMap(section => [section.title, section.text])].join(' ').toLowerCase()
  return query.trim().toLowerCase().split(/\s+/).every(word => text.includes(word))
}
