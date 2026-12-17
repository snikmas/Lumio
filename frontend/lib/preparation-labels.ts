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
  registration: '注册或使用已有账号',
  authentication: '登录哈工大申请系统',
  verification: '完成验证',
  form_entry: '填写申请信息',
  upload: '上传已核对的材料',
  fee: '缴纳申请费',
  declarations_signature: '核对声明并签名',
  submission: '完成申请',
  waiting: '待你完成',
  user_reported: '已完成（本人记录）',
  outcome_unknown: '待核实',
  unknown: '尚未核实',
  inactive: '目前未申请或享受奖学金',
  applying: '正在申请',
  accepting: '正在考虑或接受奖学金',
  holding: '正在享受奖学金待遇',
  public_official_master_guide: '哈工大硕士招生简章',
  public_official_guide: '哈工大奖学金指南',
  public_official_major_list: '2027 年硕士专业目录',
  public_official_portal_entry: '哈工大申请系统介绍',
  public_official_registration: '哈工大首次注册说明',
}

export function portalLabel(key: string, original: string) {
  return currentLanguage() === 'zh-CN' && Object.hasOwn(portalLabels, key) ? portalLabels[key] : original
}

// Match known instructions exactly. Preserve new or changed wording until it has been reviewed.
const guidance: Readonly<Record<string, string>> = {
  "Upstream facts, target, scholarship context or document versions changed; review a new package.":
    '资料、申请目标、奖学金情况或文件版本已变更，请核对新的材料包。',
  "First-time HIT registration asks for a non-Gmail email. Current or former HIT students use their institution-provided account. This does not prohibit Gmail as a general contact address; Gmail inquiries do not guarantee portal notices. No forwarding or second mailbox is configured.":
    '首次注册须用非 Gmail 邮箱。哈工大在校生或校友请用学校分配的账号。日常联系可用 Gmail，但用它咨询并不保证能收到系统通知。此处未设置转发或第二个邮箱。',
  "Passport bio-page; expiry later than September 2027.":
    '请提供护照个人信息页，护照有效期须晚于 2027 年 9 月。',
  "Original/notarized degrees from undergraduate level onwards. Prospective graduates: expected graduation certificate; highest degree after admission.":
    '请提供本科及以上各阶段学位证书原件或公证件。应届生先交预毕业证明，录取后补交最高学位证书。',
  "Original/notarized transcripts since undergraduate enrolment; prospective graduates may use partial transcripts, full records upon admission.":
    '请提供本科入学以来的成绩单原件或公证件。应届生可先提交现有成绩单，录取后补交完整成绩单。',
  "Match instruction language: Chinese HSK4 ≥210 (2 years) or official Chinese-medium certificate; English IELTS ≥6.0 (bands ≥5.5), TOEFL iBT ≥80 or equivalent, official English-medium certificate; native English speakers exempt. Individual applicability needs human review.":
    '中文授课要求 HSK 四级 210 分及以上（两年内）或官方中文授课证明。英文授课要求雅思总分至少 6.0、单项至少 5.5，托福 iBT 至少 80 分或同等水平，或官方英文授课证明。英语母语者可免交。请逐项核实本人适用的要求。',
  "Study plan using official template, at least 1,500 words in Chinese or English.":
    '请按官方模板用中文或英文撰写学习计划，至少 1,500 词。',
  "Two letters from professors/associate professors evaluating objectives, competence and potential. Confidential letters stay under referee control; arrange human handoff if unavailable locally.":
    '请提供两封由教授或副教授撰写的推荐信，评价学习目标、能力和潜力。保密推荐信由推荐人保管，无法自行提供时请联系推荐人另行递交。',
  "Foreigners physical examination, valid within six months; hospital stamp, physician signature and sealed photo required.":
    '请提供六个月内有效的外国人体检证明，须有医院盖章、医生签名和加盖骑缝章的照片。',
  "Non-criminal record issued within six months before submission.":
    '无犯罪记录证明须在提交申请前六个月内开具。',
  "If currently studying in China: passport visa page and present institution's official performance certificate.":
    '目前在中国学习者须提供护照签证页和所在院校出具的在校表现证明。',
  "Supervisor acceptance letter: optional, encouraged.":
    '导师接收函可选，建议提供。',
  "Awards and research achievements: optional supporting materials.":
    '获奖和科研成果可作为补充材料选交。',
  "First-time applicants use a non-Gmail address, with one registration per passport and email. Current or former HIT students use their institution-provided account; do not create a second registration.":
    '首次注册须用非 Gmail 邮箱，每本护照和每个邮箱只能注册一次。哈工大在校生或校友请使用学校分配的账号，勿重复注册。',
  "Sign in yourself on HIT's official website. Your password stays there.":
    '请本人登录哈工大官网，密码只在官网输入。',
  "Complete verification on HIT's website. Never enter verification codes here.":
    '请在哈工大官网完成验证。切勿在此输入验证码。',
  "Check Faculty of Computing, Computer Science and Technology, master's, 2027, instruction language and admission versus scholarship. Use your confirmed details as references and check the portal's current questions.":
    '请核对计算学部、计算机科学与技术、硕士、2027 年、授课语言及申请类型（入学或奖学金）。参考已确认的资料，按申请系统当前的问题填写。',
  "Upload only your reviewed file versions after checking the portal's current size and type limits. Other-language documents need notarized Chinese or English translations.":
    '请核对系统当前的文件大小和格式限制，只上传已核对的版本。非中英文材料须附经公证的中文或英文译本。',
  "Pay the application fee yourself on HIT's portal. Unpaid applications are not processed; the current amount and payment details need checking.":
    '请本人在哈工大申请系统缴费。未缴费的申请不予处理，金额和付款方式请以官网为准。',
  "Review the truth declarations and sign yourself. Any offer or award acceptance is also your decision and action.":
    '请本人核对真实性声明并签名。是否接受录取或奖学金也由你本人决定并操作。',
  "Complete the online application yourself and record what you observed here. If the outcome is uncertain, check HIT's records before retrying. Your report is not an independently verified institutional receipt.":
    '请本人在线完成申请，在此记录看到的结果。结果不明时请先核对哈工大系统记录，再决定是否重试。个人记录不能作为校方回执。',
  "Operation identity belongs to a different request or target.":
    '本次操作的编号对应其他请求或申请。',
  "Select the exact linked admission application.":
    '请选择要关联的入学申请。',
  "Use the linked admission's instruction language.":
    '请使用关联入学申请的授课语言。',
  "Several saved preparations match. Choose the intended record in Applications.":
    '有多份准备记录符合条件，请在“申请”中选择。',
  "This preparation belongs to a different applicant or route.":
    '这份准备记录属于其他申请人或申请路径。',
  "Instruction language differs from the linked admission.":
    '授课语言与关联的入学申请不一致。',
  "Use the same HIT account route as the linked admission.":
    '请使用与关联入学申请相同的哈工大账号类型。',
  "Choose first-time registration or your existing HIT student account.":
    '请选择首次注册或使用已有的哈工大账号。',
  "HIT asks first-time applicants to register with a non-Gmail email.":
    '哈工大要求首次注册使用非 Gmail 邮箱。',
  "Resolve conflicting facts, deadline evidence or target choices.":
    '请核对相互冲突的资料、截止日期依据或申请目标。',
  "This exact application, destination, intake or award is unsupported.":
    '暂不支持这份申请、申请入口、入学批次或奖项。',
  "The linked admission target changed; research the route again.":
    '关联的入学申请目标已更改，请重新核实申请路径。',
  "The linked admission belongs to another applicant.":
    '关联的入学申请属于另一位申请人。',
  "Applying conflict: another active scholarship application in this intake requires resolution. The HIT guide prohibits simultaneous scholarship applications.":
    '同一入学批次还有另一份进行中的奖学金申请，请先处理。哈工大禁止同时申请多项奖学金。',
  "Holding conflict: another scholarship benefit is recorded for this intake. The HIT guide prohibits multiple scholarship benefits.":
    '同一入学批次已有其他奖学金资助记录。哈工大禁止同时享受多项奖学金。',
  "Other potentially relevant scholarship records exist. Check timing, award and applicant scope privately before applying or receiving benefits; unknown/different intakes do not establish a safe combination.":
    '还有其他可能相关的奖学金记录。申请或领取前请私下核对时间、奖项和适用人群。入学批次不同或不明也不能说明可以兼得。',
  "Accepting: no separate accepting prohibition is evidenced. Check whether acceptance creates simultaneous applications or overlapping benefits before any commitment.":
    '目前没有单独禁止接受奖学金的依据。承诺接受前请核实是否会构成同时申请或重复享受资助。',
  "Scholarship phase is unknown. Confirm applying, accepting or holding before the affected external action.":
    '奖学金阶段尚未确认。请先核实自己是在申请、接受还是领取奖学金，再到校方系统操作。',
  "Select distinct originals already attached to this application.":
    '请选择已关联到这份申请的不同原件。',
  "A selected original changed version; select it again.":
    '所选原件的版本已变更，请重新选择。',
  "Language evidence/exemption unassessed; verify instruction-language requirements individually.":
    '尚未核实语言证明或豁免资格，请按授课语言核对个人要求。',
  "Review the exact package for this application and applicant.":
    '请核对这份申请和申请人对应的材料包。',
  "The reference review expired; recheck sources and prepare again.":
    '本次审阅已过期，请重新核对来源并准备材料。',
  "Preparation changed; reload before acting.":
    '准备记录已更改，请重新读取后再操作。',
  "Resume the application before editing preparation.":
    '请先恢复申请，再修改准备记录。',
  "Confirm registration details and China-study applicability first.":
    '请先确认注册信息和在华学习情况。',
  "Recheck the cited official sources before a new review.":
    '请先复核所列官方来源，再重新审阅。',
  "Local review cutoff passed; recheck official dates.":
    '已过本地审阅期限，请重新核对官方日期。',
  "Revocation belongs to a different package.":
    '本次撤销针对其他材料包。',
  "Approval is not active, belongs to another package or was consumed.":
    '批准已失效、属于其他材料包或已使用。',
  "Approval expired, was revoked or changed.":
    '批准已过期、撤销或变更。',
  "This package already has a handoff; inspect it instead.":
    '此材料包已有交接记录，请查看该记录。',
  "Award phase belongs to a separate scholarship application.":
    '请在单独的奖学金申请中记录奖学金阶段。',
  "Reconcile or preserve the portal execution before preparing any retry.":
    '请先核实或保留申请系统的操作记录，再准备重试。',
  "Preserve the reported submission; no new preparation retry.":
    '请保留已记录的提交结果，无法重新准备。',
  "Outcome unknown; reconcile official records before preparing any retry.":
    '结果不明，请先核对官方记录再准备重试。',
  "Reconcile the previous submission before preparing any retry.":
    '请先核实上次提交的结果再准备重试。',
  "Progress must identify this exact application's handoff operation.":
    '请选择这份申请对应的交接记录。',
  "Use the saved execution controls for this automated operation.":
    '请通过已保存的执行记录处理这次自动操作。',
  "This handoff changed; reload it before recording another outcome.":
    '交接记录已更改，请重新读取后再记录结果。',
  "The historical review package failed its integrity check.":
    '历史材料包未通过完整性检查。',
  "A reported submission cannot be reset to permit a retry.":
    '已记录的提交结果不能通过重置来重试。',
  "Use explicit reconciliation for this uncertain step.":
    '请先核实这一步的结果。',
  "Only this handoff's selected uncertain step can be reconciled.":
    '只能核实本次交接记录中所选的结果不明步骤。',
  "The local service returned an invalid response. Reload the saved records before retrying.":
    '本地服务返回的数据异常，请重新读取已保存的记录后再试。',
}

type GuidanceRoute = {
  fact_labels: Record<string, string>
  documents: {slot: string; label: string}[]
}

export function portalGuidance(text: string, route?: GuidanceRoute) {
  if (currentLanguage() === 'en') return text
  if (Object.hasOwn(guidance, text)) return guidance[text]
  if (!route) return text
  for (const [key, label] of Object.entries(route.fact_labels)) {
    if (text === `Confirm ${label} in both linked applications.`) return `请在两份关联申请中确认${portalLabel(key, label)}。`
    if (text === `Resolve ${label} with the linked admission.`) return `请核对与关联入学申请不一致的${portalLabel(key, label)}。`
  }
  const missing = text.match(/^Incomplete reference package: (.+) needs (\d+) explicitly selected original\(s\), or a human\/referee handoff\.$/)
  if (missing) {
    const rule = route.documents.find(item => item.label === missing[1])
    if (rule) return `材料包不完整。请为“${portalLabel(rule.slot, rule.label)}”选择 ${missing[2]} 份原件，或安排本人或推荐人另行递交。`
  }
  return text
}
