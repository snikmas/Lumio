import { programmes, documents, tasks } from './sample.js';
import { STORAGE_KEY, pages, escapeHTML as e, parseRoute, readExample, commitExample, writingChanges, filterProgrammes, safeExternalURL } from './model.js';
import { icon, brand, navigation, badge, heading, empty, button, programmeMark } from './components.js';

const root = document.getElementById('app');
const navDialog = document.getElementById('nav-dialog');
const detailDialog = document.getElementById('detail-dialog');
const chatDialog = document.getElementById('chat-dialog');
// Accessing localStorage itself may throw in a restricted browser.
let storage;
try { storage = window.localStorage; } catch { storage = { getItem() { throw new Error('unavailable'); } }; }
let loaded = readExample(storage);
let data = loaded.data;
const ui = {
  demo: false, route: parseRoute(location.hash), query: '', region: 'all', savedOnly: false,
  comparison: new Set(), docQuery: '', docType: 'all', appTab: 'requirements',
  writing: data.writing, chatDraft: '', pinned: null, chatOpen: true, chatExpanded: false,
  storageError: loaded.error, toastTimer: null,
};
const byId = id => programmes.find(p => p.id === id);
const dirty = () => ui.writing !== data.writing;
const sampleButton = () => button('浏览示例工作区', 'demo', 'arrow', true);
const sampleOnly = () => empty('先了解工作台，再开始申请', '当前是前端预览，尚未连接真实申请记录。打开示例，体验页面与操作；示例不会进入你的正式工作区。', sampleButton());

root.innerHTML = `<aside class="sidebar">${brand()}<div id="desktop-nav"></div><div class="sidebar-bottom"><div class="workspace-avatar">启</div><div>本地工作区<small>你的申请，由你掌握</small></div></div></aside>
  <div class="workspace"><header class="topbar"><button class="icon-button mobile-menu" data-action="menu" aria-label="打开导航">${icon('menu')}</button><span id="breadcrumb">工作台</span><div class="topbar-actions"><span class="local-label">${icon('leaf')}本地优先</span><button class="button compact" data-action="toggle-chat" aria-controls="assistant" aria-expanded="true">${icon('chat')}<span>申请助手</span></button></div></header>
  <div id="preview-banner" class="preview-banner"></div><div id="storage-alert" class="storage-alert" role="alert" hidden></div><main id="main" tabindex="-1"></main></div><aside id="assistant-host"></aside>`;

const assistant = document.createElement('section');
assistant.id = 'assistant';
assistant.className = 'assistant';
assistant.setAttribute('aria-label', '申请助手');
assistant.innerHTML = `<header class="assistant-header"><div class="assistant-identity"><span class="assistant-emblem">${icon('chat')}</span><div><h2>申请助手</h2><span class="connection-status">尚未连接</span></div></div><div class="assistant-controls"><button class="icon-button expand-chat" data-action="expand-chat" aria-label="展开对话">${icon('expand')}</button><button class="icon-button" data-action="close-chat" aria-label="收起助手">${icon('close')}</button></div></header>
  <div id="assistant-context" class="assistant-context"></div><div class="assistant-body"><div class="assistant-intro"><span class="intro-symbol">${icon('leaf')}</span><h3>让每一步，都更清楚。</h3><p>整理要求、追溯来源，或一起看看下一步。</p></div><div class="connection-note">${icon('info')}<p>对话功能正在接入。现在可以选择申请上下文、准备问题；消息不会发送。</p></div><div class="assistant-topics"><p>可以从这些问题开始</p><button data-action="prompt" data-prompt="这个申请还有哪些要求需要核实？">哪些要求需要核实？ ${icon('arrow')}</button><button data-action="prompt" data-prompt="帮我整理这个申请接下来的准备步骤。">接下来可以准备什么？ ${icon('arrow')}</button></div></div>
  <div class="composer"><label for="chat-draft">准备你的问题</label><textarea id="chat-draft" maxlength="4000" rows="3" placeholder="写下问题，接入后再发送…"></textarea><div class="composer-foot"><span>未发送 · 暂存于当前页面</span><button class="send-button" disabled aria-label="发送消息（对话功能尚未连接）">${icon('arrow')}</button></div></div>`;
document.getElementById('assistant-host').append(assistant);

function notify(text) {
  const toast = document.getElementById('toast');
  toast.textContent = text;
  toast.classList.add('visible');
  clearTimeout(ui.toastTimer);
  ui.toastTimer = setTimeout(() => toast.classList.remove('visible'), 4500);
}

function persist(changes) {
  if (ui.storageError) { notify(ui.storageError); return false; }
  const result = commitExample(storage, data, changes);
  if (result.error) { ui.storageError = result.error; updateChrome(); return false; }
  data = result.data;
  return true;
}

function updateChrome() {
  document.getElementById('desktop-nav').innerHTML = navigation(ui.route.page);
  document.getElementById('breadcrumb').textContent = pages.find(p => p[0] === ui.route.page)?.[1] || '未找到页面';
  document.getElementById('preview-banner').innerHTML = ui.demo
    ? `<span>${badge('示例工作区', 'warm')}数据仅供体验，不是真实申请结果</span><button class="text-button" data-action="leave-demo">退出示例 ${icon('close')}</button>`
    : `<span>${badge('前端预览')}真实记录和助手尚未接入</span><button class="text-button" data-action="demo">浏览示例 ${icon('arrow')}</button>`;
  const alert = document.getElementById('storage-alert');
  alert.hidden = !ui.storageError;
  alert.textContent = ui.storageError || '';
  document.title = `${pages.find(p => p[0] === ui.route.page)?.[1] || '未找到页面'} · 启程`;
  updateContext();
}

function updateContext() {
  const p = ui.demo && ui.pinned ? byId(ui.pinned) : null;
  document.getElementById('assistant-context').innerHTML = p
    ? `${icon('pin')}<div><small>当前讨论 · 示例申请</small><strong>${e(p.university)}</strong><span>${e(p.programme)}</span></div><button class="icon-button" data-action="unpin" aria-label="取消申请上下文">${icon('close')}</button>`
    : `${icon('pin')}<div><small>当前讨论</small><strong>尚未选择申请</strong><span>从申请详情选择，不随页面切换</span></div>`;
}

function pendingTasks() { return tasks.filter(t => data.savedIds.includes(t.application) && !data.completedTasks.includes(t.id)); }
function appLink(p, text = '查看申请') { return `<a class="text-link" href="#/applications/${p.id}">${e(text)} ${icon('arrow')}</a>`; }

function dossier(p) {
  return `<article class="dossier"><div class="dossier-top">${programmeMark(p)}<div><h3><a href="#/applications/${p.id}">${e(p.university)}</a></h3><p>${e(p.original)}</p></div>${badge('初步准备')}</div><h4>${e(p.programme)}</h4><div class="dossier-meta"><span>${e(p.region)}</span><span>${e(p.intake)}</span></div><div class="dossier-next"><span>下一步</span><p>${e(p.next)}</p></div><footer><span>${icon('info')}要求尚待核实</span>${appLink(p)}</footer></article>`;
}

function home() {
  const applications = programmes.filter(p => data.savedIds.includes(p.id));
  if (!ui.demo) return `${heading('把下一步，整理清楚。', '从一个项目开始，把要求、材料和计划放在一起。')}
    <section class="welcome-workspace"><div class="welcome-copy">${badge('欢迎来到启程', 'jade')}<h2>你的申请，<br>有条理地向前。</h2><p>大学项目、准备中的材料，以及每个需要确认的细节，都有自己的位置。</p>${sampleButton()}<small>使用示例体验，不会读取或修改真实记录。</small></div><div class="paper-illustration" aria-hidden="true"><div class="paper-back"></div><div class="paper-front"><span class="paper-seal">启</span><span class="paper-title">申请档案</span><span class="paper-line long"></span><span class="paper-line"></span><span class="paper-check">✓ <i></i></span><span class="paper-check">✓ <i></i></span><span class="paper-check muted">○ <i></i></span><span class="paper-foot">每一步，都有据可循</span></div><span class="paper-tab">准备中</span></div></section>
    <section class="start-overview"><div><span class="step-number">01</span><h3>确定目标</h3><p>整理感兴趣的大学、项目和入学季。</p></div><div><span class="step-number">02</span><h3>核实要求</h3><p>保留来源，区分已知信息与待确认事项。</p></div><div><span class="step-number">03</span><h3>逐步准备</h3><p>把材料、草稿与下一步关联到申请。</p></div></section>`;
  const next = pendingTasks()[0];
  return `${heading('今天，从一件事开始。', '看清当前进展，把注意力留给下一步。', `<a class="button" href="#/universities">${icon('plus')}浏览项目</a>`)}
    <section class="next-step"><div class="next-step-icon">${icon(next ? 'leaf' : 'check')}</div><div>${badge(next ? '建议下一步 · 示例' : '示例任务已完成', 'jade')}<h2>${e(next?.title || '再检查一次尚未核实的要求')}</h2><p>${next ? `${e(byId(next.application).university)} · ${e(next.detail)}` : '任务完成并不代表满足录取要求。请回到申请，核实官方来源。'}</p></div>${next ? appLink(byId(next.application), '查看相关申请') : '<a class="text-link" href="#/applications">查看申请</a>'}</section>
    <div class="section-title"><h2>准备中的申请 <span class="count">${applications.length}</span></h2><a class="text-link" href="#/applications">全部申请 ${icon('arrow')}</a></div>
    <div class="dossier-grid">${applications.map(dossier).join('') || empty('还没有示例申请', '到大学页保存一个示例项目。', '<a class="button" href="#/universities">浏览项目</a>')}</div>
    <div class="home-bottom"><section><div class="section-title"><h2>接下来</h2><a class="text-link" href="#/plan">我的计划 ${icon('arrow')}</a></div><div class="task-list">${taskList(pendingTasks().slice(0, 3))}</div></section><section class="quiet-note"><span class="note-icon">${icon('clock')}</span><h3>时间，先核实再安排。</h3><p>示例项目的截止日期尚未确认。正式接入后，提醒应来自带有来源的日期。</p><a class="text-link" href="#/guide">了解准备流程 ${icon('arrow')}</a></section></div>`;
}

function universities() {
  if (!ui.demo) return heading('大学与项目', '从目标开始，逐步确认适合自己的选择。') + sampleOnly();
  return `${heading('大学与项目', '保留感兴趣的选择，核实每一个重要细节。', button(`比较项目（${ui.comparison.size}）`, 'compare', 'university', false, ui.comparison.size < 2 ? 'disabled' : ''))}
    <div class="toolbar"><div class="search-field"><label for="programme-search">搜索大学或项目</label><div>${icon('search')}<input id="programme-search" type="search" value="${e(ui.query)}" placeholder="大学、项目名称或城市"></div></div><div class="select-field"><label for="region">地区</label><select id="region">${['all', '英国', '澳大利亚', '新加坡'].map(v => `<option value="${v}" ${ui.region === v ? 'selected' : ''}>${v === 'all' ? '全部地区' : v}</option>`).join('')}</select></div><label class="checkbox-label"><input id="saved-only" type="checkbox" ${ui.savedOnly ? 'checked' : ''}>仅看已保存</label></div>
    <div id="programme-results">${programmeResults()}</div><p class="section-note">示例不提供排名、录取概率、已核实费用或截止日期。请以具体项目的官方来源为准。</p>`;
}

function programmeResults() {
  const filtered = filterProgrammes(ui.query, ui.region, ui.savedOnly, data.savedIds);
  return `<p class="result-count" role="status">${filtered.length} 个示例项目</p><div class="programme-list">${filtered.map(p => `<article class="programme-card"><div class="programme-top">${programmeMark(p)}<div><h2>${e(p.university)}</h2><p>${e(p.original)}</p></div><label class="compare-check"><input type="checkbox" data-compare="${p.id}" ${ui.comparison.has(p.id) ? 'checked' : ''}><span>比较</span></label></div><h3>${e(p.programme)}</h3><div class="programme-facts"><span>${icon('university')}${e(p.region)}</span><span>${e(p.level)}</span><span>${e(p.intake)}</span></div><footer><a class="text-link" href="${e(p.url)}" target="_blank" rel="noopener noreferrer">大学官网 ${icon('external')}</a><div>${data.savedIds.includes(p.id) ? `${badge('示例已保存', 'jade')} ${appLink(p)}` : button('保存到示例申请', 'save-programme', 'plus', false, `data-id="${p.id}"`)}</div></footer></article>`).join('') || empty('没有找到匹配项目', '试试其他关键词，或清除筛选条件。', button('清除筛选', 'clear-filters'))}</div>`;
}

function applications() {
  if (!ui.demo) return heading('我的申请', '每份申请独立保存要求、材料与准备进展。') + sampleOnly();
  const p = byId(ui.route.id);
  if (!ui.route.id) return `${heading('我的申请', '先核实要求，再准备材料。每份申请都有自己的记录。', '<a class="button primary" href="#/universities">浏览项目</a>')}<div class="dossier-grid">${programmes.filter(p => data.savedIds.includes(p.id)).map(dossier).join('') || empty('尚未保存示例申请', '在大学页选择项目，保存到示例空间。')}</div>`;
  if (!p || !data.savedIds.includes(p.id)) return empty('这个项目尚未保存到示例申请', '从大学页保存后，可以查看独立的要求与材料。', '<a class="button" href="#/universities">浏览大学</a>');
  const appDocs = documents.filter(d => d.application === p.id);
  return `<a class="back-link" href="#/applications">${icon('arrow')}全部申请</a>${heading(p.university, p.original, button(ui.pinned === p.id ? '已选为对话上下文' : '在助手中讨论', 'pin', 'chat', false, `data-id="${p.id}"`))}
    <section class="application-summary">${programmeMark(p)}<div><h2>${e(p.programme)}</h2><p>${e(p.region)} · ${e(p.intake)}</p></div>${badge('示例 · 初步准备', 'warm')}</section>
    <div class="application-notice">${icon('info')}<p><strong>要求尚未核实，不能据此判断申请资格。</strong>以下是界面示例。正式要求需要关联官方原文、适用入学季及核实时间。</p></div>
    <nav class="tabs" aria-label="申请内容">${[['requirements', '要求与来源'], ['documents', `关联材料（${appDocs.length}）`], ['tasks', '准备任务']].map(([id, name]) => `<button data-action="app-tab" data-tab="${id}" class="${ui.appTab === id ? 'active' : ''}" aria-pressed="${ui.appTab === id}">${name}</button>`).join('')}</nav>
    ${ui.appTab === 'requirements' ? `<div class="section-title"><h2>需要核实的事项</h2><span class="muted">${p.requirements.length} 项示例</span></div><div class="requirement-list">${p.requirements.map(r => `<article class="requirement"><span class="requirement-symbol">${icon('info')}</span><div><h3>${e(r.title)}</h3><p>${e(r.note)}</p><button class="text-button" data-action="source" data-id="${p.id}" data-requirement="${r.id}">${icon('link')}来源与适用范围</button></div>${badge(r.status, r.status === '待核实' ? 'warm' : '')}</article>`).join('')}</div>` : ui.appTab === 'documents' ? documentRows(appDocs) : `<div class="task-list">${taskList(tasks.filter(t => t.application === p.id))}</div>`}
    <div class="section-note">当前没有提交功能。正式提交需要对确切目标与材料包进行单独审核。</div>`;
}

function documentRows(rows) {
  return rows.length ? `<div class="document-list">${rows.map(d => `<button class="document-row" data-action="document" data-id="${d.id}"><span class="file-icon">${icon(d.type === '文书' ? 'pen' : 'file')}</span><span class="document-name"><strong>${e(d.name)}</strong><small>${e(byId(d.application).university)} · ${e(d.type)}</small></span>${badge(d.status)}<span class="document-version">${e(d.version)}</span>${icon('chevron')}</button>`).join('')}</div>` : empty('没有关联材料', '当前视图没有匹配的示例材料。上传与真实文件保存尚未接入。', '', 'file');
}
function docs() {
  if (!ui.demo) return heading('文档库', '原件、版本与申请关联，清楚地放在一起。') + sampleOnly();
  return `${heading('文档库', '关联了材料，不等于满足要求。原件与核实状态分别记录。', button('上传文档 · 开发中', 'unavailable', 'plus', false, 'disabled'))}
    <div class="toolbar"><div class="search-field"><label for="document-search">搜索示例材料</label><div>${icon('search')}<input id="document-search" type="search" value="${e(ui.docQuery)}" placeholder="文件名或材料类型"></div></div><div class="select-field"><label for="document-type">材料类型</label><select id="document-type">${['all', '成绩单', '文书', '简历'].map(v => `<option value="${v}" ${ui.docType === v ? 'selected' : ''}>${v === 'all' ? '全部材料' : v}</option>`).join('')}</select></div></div><div id="document-results">${filteredDocuments()}</div><p class="section-note">这里没有真实文件。上传、下载、解析与云端处理均未启用。</p>`;
}
function filteredDocuments() {
  const query = ui.docQuery.trim().toLocaleLowerCase();
  return documentRows(documents.filter(d => data.savedIds.includes(d.application) && (ui.docType === 'all' || d.type === ui.docType) && `${d.name} ${d.type}`.toLocaleLowerCase().includes(query)));
}

function writing() {
  if (!ui.demo) return heading('写作', '从真实经历出发，保留原稿，逐步修改。') + sampleOnly();
  return `${heading('让你的经历，表达得更清楚。', '示例编辑器 · 保存仅写入这个浏览器，不同步到正式申请。', button('版本记录', 'versions', 'clock'))}
    <div class="writing-layout"><section class="editor"><div class="editor-header"><div>${icon('pen')}<h2>个人陈述 · 示例草稿</h2></div><span id="draft-state" role="status">${dirty() ? '有未保存修改' : '与示例记录一致'}</span></div><label class="sr-only" for="writing-draft">示例个人陈述草稿</label><textarea id="writing-draft" maxlength="20000" spellcheck="false"></textarea><footer><span id="word-count">${ui.writing.length.toLocaleString('zh-CN')} / 20,000 字符</span>${button('保存示例版本', 'save-writing', 'check', true)}</footer></section>
    <aside class="writing-notes"><h2>动笔之前</h2><p>先回答具体的问题，再组织成自己的叙述。</p><ol><li><strong>你想研究什么？</strong><p>从一个真实的问题或兴趣开始。</p></li><li><strong>哪些经历支持这个方向？</strong><p>记录你的实际贡献与可以核实的结果。</p></li><li><strong>为什么是这个项目？</strong><p>核实课程与研究方向，避免套用泛泛的描述。</p></li></ol><div class="inline-note">${icon('info')}<p>这里只提供静态写作提示。AI 反馈、翻译和建议采纳尚未接入。</p></div><p class="section-note">保留最近 20 次修改前的示例版本。正式文档版本管理仍待接入。</p></aside></div>`;
}

function taskList(rows) {
  return rows.length ? rows.map(t => `<label class="task-row ${data.completedTasks.includes(t.id) ? 'done' : ''}"><input type="checkbox" data-task="${t.id}" ${data.completedTasks.includes(t.id) ? 'checked' : ''}><span><strong>${e(t.title)}</strong><small>${e(byId(t.application).university)} · ${e(t.detail)}</small></span>${badge(t.category)}</label>`).join('') : '<p class="empty-inline">当前没有待办示例。完成任务不代表申请已就绪。</p>';
}
function plan() {
  if (!ui.demo) return heading('我的计划', '把下一步拆小，稳稳地往前走。') + sampleOnly();
  const rows = tasks.filter(t => data.savedIds.includes(t.application));
  return `${heading('我的计划', '按申请整理准备事项。只安排已经确认的时间。')}<div class="plan-summary"><div><strong>${pendingTasks().length}</strong><span>项待办示例</span></div><p>完成标记仅保存在浏览器示例空间。<br>这里没有经过核实的截止日期，也不会发送提醒。</p></div><div class="section-title"><h2>准备事项</h2><span class="muted">${rows.length - pendingTasks().length} / ${rows.length} 已完成</span></div><div class="task-list">${taskList(rows)}</div><div class="quiet-note horizontal">${icon('calendar')}<div><h3>确认日期后，再加入日程。</h3><p>正式接入后，截止时间需要保留来源、适用入学季和时区。</p></div></div>`;
}

const previews = {
  profile: ['我的资料', '让每份申请使用同一份经过确认的个人信息。', 'user', [['教育经历', '学校、学位、课程与成绩'], ['语言与考试', '成绩、考试日期与有效期'], ['申请偏好', '研究方向、地区与预算范围']]],
  scholarships: ['奖学金', '将资助机会和对应申请关联起来。', 'award', [['资助机会', '保存奖项与官方信息'], ['资格与材料', '单独核实奖学金的申请要求'], ['关联申请', '区分录取申请与资助申请']]],
  interviews: ['面试练习', '从真实经历出发，练习清楚地表达。', 'mic', [['练习问题', '围绕申请方向与个人经历'], ['回答与回看', '保留每次练习内容'], ['反馈与再练习', '区分主观建议和正式要求']]],
};
function preview(page) {
  const [title, description, glyph, items] = previews[page];
  return `${heading(title, description)}<section class="preview-section"><div class="preview-title"><span class="empty-icon">${icon(glyph)}</span>${badge('开发中')}</div><h2>这里将成为你的${title === '我的资料' ? '个人资料空间' : title}。</h2><p>页面已开放预览，以下功能尚未启用。</p><div class="preview-features">${items.map(([name, detail]) => `<div><h3>${e(name)}</h3><p>${e(detail)}</p></div>`).join('')}</div><a class="button" href="#/guide">先了解准备流程 ${icon('arrow')}</a></section>`;
}

function guide() {
  const guides = [
    ['从一个明确的项目开始', '记录大学、具体项目、学位和入学季。同一大学的不同项目可能有不同要求。先确认目标，再整理材料。'],
    ['把来源和结论放在一起', '为每项要求保留官方链接、相关原文和核实时间。来源没有覆盖的内容，应保留为“待核实”，而不是自行补全。'],
    ['材料已上传，不等于要求已满足', '检查材料类型、语言、版本及适用性。需要确认的个人信息应由申请人核对；不要仅凭文件名判断。'],
    ['用真实经历准备文书', '先整理事实与素材，再修改表达。保留原稿，对建议逐条判断，不编造经历、成绩或推荐内容。'],
    ['提交之前，单独审核', '准备进度不等于提交许可。审核确切项目、入学季、最终材料和声明；付款、签名与重要承诺需要本人处理。'],
  ];
  return `${heading('申请指南', '把复杂的流程拆开，一次弄清一件事。')}<div class="guide-intro">${icon('book')}<p>这些是一般准备方法，不是某所大学的具体录取要求。</p></div><div class="guide-list">${guides.map(([title, text], i) => `<details ${i === 0 ? 'open' : ''}><summary><span class="guide-number">${i + 1}</span><h2>${title}</h2>${icon('plus')}</summary><p>${text}</p></details>`).join('')}</div>`;
}

function render(focus = false) {
  updateChrome();
  const views = { home, universities, applications, documents: docs, writing, plan, guide };
  document.getElementById('main').innerHTML = previews[ui.route.page] ? preview(ui.route.page) : views[ui.route.page]?.() || empty('没有找到这个页面', '链接可能已经改变。你可以回到首页继续。', '<a class="button primary" href="#/home">回到首页</a>');
  const editor = document.getElementById('writing-draft');
  if (editor) editor.value = ui.writing;
  if (focus) (document.querySelector('main h1') || document.getElementById('main')).focus({ preventScroll: true });
}

function showDetail(title, html, wide = false) {
  detailDialog.classList.toggle('wide', wide);
  detailDialog.innerHTML = `<header class="dialog-header"><h2 id="dialog-title">${e(title)}</h2><button class="icon-button" data-action="close-detail" aria-label="关闭详情">${icon('close')}</button></header><div class="dialog-content">${html}</div>`;
  detailDialog.showModal();
}

function showSource(programmeId, requirementId) {
  const p = byId(programmeId), r = p?.requirements.find(r => r.id === requirementId);
  if (!r) return;
  const url = safeExternalURL(p.url);
  showDetail('来源与适用范围', `<div class="source-heading">${badge('未核实', 'warm')}<h3>${e(r.title)}</h3><p>${e(p.university)} · ${e(p.programme)}</p></div><dl class="detail-facts"><div><dt>适用入学季</dt><dd>尚未核实</dd></div><div><dt>官方原文</dt><dd>暂无已核实摘录</dd></div><div><dt>核实时间</dt><dd>尚未核实</dd></div></dl><p>${e(r.note)}</p><div class="inline-note">${icon('info')}<p>链接仅指向大学官网入口，不能证明这项要求。示例没有执行网页检索。</p></div>${url ? `<a class="button" href="${e(url)}" target="_blank" rel="noopener noreferrer">打开大学官网 ${icon('external')}</a>` : ''}`);
}

function showDocument(id) {
  const d = documents.find(d => d.id === id);
  if (!d) return;
  showDetail('材料详情', `<span class="empty-icon">${icon('file')}</span><h3>${e(d.name)}</h3>${badge('示例材料', 'warm')}<dl class="detail-facts"><div><dt>材料类型</dt><dd>${e(d.type)}</dd></div><div><dt>版本</dt><dd>${e(d.version)}</dd></div><div><dt>关联申请</dt><dd>${e(byId(d.application).university)}</dd></div></dl><p>${e(d.note)}</p>${d.type === '文书' ? '<a class="button primary" data-close-dialog href="#/writing">打开示例编辑器</a>' : button('下载 · 尚无真实文件', 'unavailable', 'file', false, 'disabled')}`);
}

function compare() {
  if (ui.comparison.size < 2) return;
  const items = programmes.filter(p => ui.comparison.has(p.id));
  showDetail('比较示例项目', `<p class="section-note">比较的是示例项目标签，不是经过核实的录取或资助信息。</p><div class="table-scroll" tabindex="0" role="region" aria-label="项目比较，可横向滚动"><table><caption class="sr-only">所选示例项目比较</caption><thead><tr><th scope="col">项目</th>${items.map(p => `<th scope="col">${e(p.university)}</th>`).join('')}</tr></thead><tbody>${[['专业', 'programme'], ['地区', 'region'], ['学位', 'level'], ['入学季', 'intake']].map(([label, key]) => `<tr><th scope="row">${label}</th>${items.map(p => `<td>${e(p[key])}</td>`).join('')}</tr>`).join('')}<tr><th scope="row">费用与截止时间</th>${items.map(() => '<td>尚未核实</td>').join('')}</tr></tbody></table></div>`, true);
}

function showVersions() {
  showDetail('示例版本记录', `<p>保存时保留修改前的文本，最多 20 个历史版本。恢复只替换编辑区，仍需单独保存。</p>${data.versions.length ? [...data.versions].reverse().map((v, index) => `<details class="version-entry"><summary>历史版本 ${data.versions.length - index} · ${e(new Date(v.at).toLocaleString('zh-CN'))}</summary><pre>${e(v.text)}</pre>${button('放入编辑区', 'restore-version', 'pen', false, `data-index="${data.versions.length - 1 - index}"`)}</details>`).join('') : '<p class="empty-inline">还没有历史版本。修改并保存示例草稿后，会保留上一个版本。</p>'}`);
}

const smallScreen = matchMedia('(max-width: 1199px)');
function layoutChat() {
  const modal = ui.chatOpen && (smallScreen.matches || ui.chatExpanded);
  if (modal) {
    if (assistant.parentElement !== chatDialog) chatDialog.append(assistant);
    if (!chatDialog.open) chatDialog.showModal();
  } else {
    if (chatDialog.open) chatDialog.close();
    document.getElementById('assistant-host').append(assistant);
  }
  root.classList.toggle('chat-hidden', !ui.chatOpen || modal);
  assistant.hidden = !ui.chatOpen;
  document.querySelector('[data-action="toggle-chat"]').setAttribute('aria-expanded', String(ui.chatOpen));
  const expand = assistant.querySelector('[data-action="expand-chat"]');
  expand.innerHTML = icon(ui.chatExpanded ? 'shrink' : 'expand');
  expand.setAttribute('aria-label', ui.chatExpanded ? '还原对话大小' : '展开对话');
}

document.addEventListener('click', event => {
  if (event.target.closest('.skip-link')) {
    event.preventDefault();
    document.getElementById('main').focus();
    return;
  }
  const target = event.target.closest('[data-action]');
  if (event.target.closest('[data-close-dialog]')) detailDialog.close();
  if (!target || target.disabled) return;
  const action = target.dataset.action;
  if (action === 'demo') { ui.demo = true; render(true); window.scrollTo(0, 0); }
  else if (action === 'leave-demo') { ui.demo = false; ui.pinned = null; render(true); window.scrollTo(0, 0); }
  else if (action === 'menu') { navDialog.innerHTML = `<header class="dialog-header">${brand()}<button class="icon-button" data-action="close-menu" aria-label="关闭导航">${icon('close')}</button></header>${navigation(ui.route.page)}`; navDialog.showModal(); }
  else if (action === 'close-menu') navDialog.close();
  else if (action === 'close-detail') detailDialog.close();
  else if (action === 'toggle-chat') { ui.chatOpen = !ui.chatOpen; layoutChat(); }
  else if (action === 'close-chat') { ui.chatOpen = false; ui.chatExpanded = false; layoutChat(); document.querySelector('[data-action="toggle-chat"]').focus(); }
  else if (action === 'expand-chat') { ui.chatExpanded = !ui.chatExpanded; layoutChat(); }
  else if (action === 'pin' && ui.demo) { ui.pinned = target.dataset.id; ui.chatOpen = true; updateContext(); layoutChat(); notify('已选择示例申请。切换页面不会改变对话目标。'); }
  else if (action === 'unpin') { ui.pinned = null; updateContext(); }
  else if (action === 'prompt') { ui.chatDraft = target.dataset.prompt; const input = document.getElementById('chat-draft'); input.value = ui.chatDraft; input.focus(); }
  else if (action === 'save-programme' && ui.demo) {
    const id = target.dataset.id;
    if (byId(id) && !data.savedIds.includes(id) && persist({ savedIds: [...data.savedIds, id] })) { render(); notify('已保存到浏览器的示例申请。'); }
  }
  else if (action === 'clear-filters') { ui.query = ''; ui.region = 'all'; ui.savedOnly = false; render(); document.getElementById('programme-search').focus(); }
  else if (action === 'compare') compare();
  else if (action === 'app-tab') { ui.appTab = target.dataset.tab; render(); document.querySelector(`[data-tab="${ui.appTab}"]`).focus(); }
  else if (action === 'source') showSource(target.dataset.id, target.dataset.requirement);
  else if (action === 'document') showDocument(target.dataset.id);
  else if (action === 'save-writing' && ui.demo) {
    const changes = writingChanges(data, ui.writing);
    if (!changes) { notify('没有需要保存的修改。'); return; }
    if (persist(changes)) { render(); notify('示例版本已保存到此浏览器。'); }
  }
  else if (action === 'versions') showVersions();
  else if (action === 'restore-version') {
    if (dirty()) { notify('当前有未保存修改。请先保存，再恢复历史版本。'); return; }
    const version = data.versions[Number(target.dataset.index)];
    if (version) { ui.writing = version.text; detailDialog.close(); render(); document.getElementById('writing-draft').focus(); notify('历史文本已放入编辑区，尚未保存。'); }
  }
});

document.addEventListener('input', event => {
  const el = event.target;
  if (el.id === 'programme-search') { ui.query = el.value; document.getElementById('programme-results').innerHTML = programmeResults(); }
  else if (el.id === 'document-search') { ui.docQuery = el.value; document.getElementById('document-results').innerHTML = filteredDocuments(); }
  else if (el.id === 'writing-draft') { ui.writing = el.value; document.getElementById('draft-state').textContent = dirty() ? '有未保存修改' : '与示例记录一致'; document.getElementById('word-count').textContent = `${ui.writing.length.toLocaleString('zh-CN')} / 20,000 字符`; }
  else if (el.id === 'chat-draft') ui.chatDraft = el.value;
});

document.addEventListener('change', event => {
  const el = event.target;
  if (el.id === 'region' || el.id === 'saved-only') { ui.region = document.getElementById('region').value; ui.savedOnly = document.getElementById('saved-only').checked; document.getElementById('programme-results').innerHTML = programmeResults(); }
  else if (el.id === 'document-type') { ui.docType = el.value; document.getElementById('document-results').innerHTML = filteredDocuments(); }
  else if (el.dataset.compare) {
    if (el.checked) ui.comparison.add(el.dataset.compare); else ui.comparison.delete(el.dataset.compare);
    const compareButton = document.querySelector('[data-action="compare"]');
    compareButton.innerHTML = `${icon('university')}比较项目（${ui.comparison.size}）`;
    compareButton.disabled = ui.comparison.size < 2;
  } else if (el.dataset.task && ui.demo) {
    const id = el.dataset.task;
    const completedTasks = el.checked ? [...new Set([...data.completedTasks, id])] : data.completedTasks.filter(t => t !== id);
    if (persist({ completedTasks })) { render(); document.querySelector(`[data-task="${id}"]`)?.focus(); notify(el.checked ? '示例任务已标记完成。' : '示例任务已恢复为待办。'); }
    else el.checked = data.completedTasks.includes(id);
  }
});

navDialog.addEventListener('click', event => { if (event.target.closest('a[href]')) navDialog.close(); });
chatDialog.addEventListener('cancel', event => { event.preventDefault(); ui.chatOpen = false; ui.chatExpanded = false; layoutChat(); document.querySelector('[data-action="toggle-chat"]').focus(); });
smallScreen.addEventListener('change', () => { ui.chatOpen = !smallScreen.matches; ui.chatExpanded = false; layoutChat(); });
window.addEventListener('hashchange', () => { ui.route = parseRoute(location.hash); ui.appTab = 'requirements'; render(true); window.scrollTo(0, 0); });
window.addEventListener('beforeunload', event => { if (dirty() || ui.chatDraft.trim()) { event.preventDefault(); event.returnValue = ''; } });
window.addEventListener('storage', event => { if (event.key === STORAGE_KEY || event.key === null) { ui.storageError = '示例记录已在另一个页面更新。为避免覆盖，请复制未保存的文字后刷新页面。'; updateChrome(); } });
ui.chatOpen = !smallScreen.matches;
layoutChat();
render();
