// Synthetic, opt-in UI examples. These are not admissions advice or live research.
export const programmes = [
  { id: 'manchester', university: '曼彻斯特大学', original: 'The University of Manchester', programme: 'MSc Advanced Computer Science', region: '英国', level: '硕士', intake: '2027 年秋季（示例）', initials: 'M', tone: 'jade', city: 'Manchester', url: 'https://www.manchester.ac.uk/', next: '核实英语要求及适用入学季', requirements: [
    { id: 'degree', title: '相关专业的本科学历', status: '待核实', note: '需要从项目官方页面确认学位、专业及成绩要求。', quote: '', source: '大学官网入口', verified: false },
    { id: 'english', title: '英语语言成绩', status: '待核实', note: '总分、单项分数及豁免条件尚未核实。不要根据示例判断资格。', quote: '', source: '大学官网入口', verified: false },
    { id: 'transcript', title: '成绩单', status: '示例已关联', note: '示例成绩单已关联。上传或关联材料不代表满足录取要求。', quote: '', source: '待补充官方来源', verified: false },
    { id: 'statement', title: '个人陈述', status: '示例草稿', note: '此项用于演示写作视图；是否要求提交仍待核实。', quote: '', source: '待补充官方来源', verified: false },
  ] },
  { id: 'melbourne', university: '墨尔本大学', original: 'The University of Melbourne', programme: 'Master of Information Technology', region: '澳大利亚', level: '硕士', intake: '2027 年（示例）', initials: 'M', tone: 'clay', city: 'Melbourne', url: 'https://www.unimelb.edu.au/', next: '确认项目方向与入学时间', requirements: [
    { id: 'intake', title: '入学季与项目方向', status: '待核实', note: '不同方向可能适用不同要求，需要核实具体项目。', quote: '', source: '大学官网入口', verified: false },
    { id: 'academic', title: '学术背景', status: '待核实', note: '尚未确认适用的学术背景及成绩要求。', quote: '', source: '大学官网入口', verified: false },
  ] },
  { id: 'nus', university: '新加坡国立大学', original: 'National University of Singapore', programme: 'Master of Computing', region: '新加坡', level: '硕士', intake: '2027 年（示例）', initials: 'N', tone: 'blue', city: 'Singapore', url: 'https://www.nus.edu.sg/', next: '核实申请轮次与材料清单', requirements: [
    { id: 'round', title: '申请轮次', status: '待核实', note: '尚未核实开放时间、截止时间或适用轮次。', quote: '', source: '大学官网入口', verified: false },
    { id: 'materials', title: '申请材料清单', status: '待核实', note: '请以具体项目的官方要求为准。', quote: '', source: '大学官网入口', verified: false },
  ] },
];

export const documents = [
  { id: 'transcript', name: '示例成绩单.pdf', type: '成绩单', version: 'v1', application: 'manchester', status: '示例已关联', note: '仅展示文件信息和关联方式，没有上传、保存或解析任何真实文件。' },
  { id: 'statement', name: '个人陈述示例草稿', type: '文书', version: '草稿', application: 'manchester', status: '可编辑示例', note: '在写作页面编辑示例文本。保存仅写入这个浏览器的示例空间。' },
  { id: 'cv', name: '示例简历.pdf', type: '简历', version: 'v1', application: 'melbourne', status: '待核实', note: '示例文件不代表符合任何项目要求；当前没有可下载的原始文件。' },
];

export const initialWriting = '这是一份用于体验编辑和版本保存的示例草稿。\n\n在这里梳理你想研究的问题、相关课程或项目，以及选择这个专业的原因。请只写下真实经历，并保留可以支持这些经历的材料。\n\n这段示例不是个人陈述成稿，也没有经过大学要求核实。';

export function freshExample() {
  return { schema: 1, revision: 0, savedIds: ['manchester', 'melbourne'], completedTasks: [], writing: initialWriting, versions: [] };
}

export const tasks = [
  { id: 'english', application: 'manchester', title: '核实英语要求与豁免条件', detail: '查看官方来源，确认适用入学季', category: '核实要求' },
  { id: 'statement', application: 'manchester', title: '整理个人陈述的真实素材', detail: '先列出课程、项目与研究兴趣', category: '准备材料' },
  { id: 'intake', application: 'melbourne', title: '确认项目方向与入学时间', detail: '当前日期未知，不生成截止提醒', category: '确认目标' },
];
