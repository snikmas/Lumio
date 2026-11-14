import { freshExample, programmes, tasks } from './sample.js';

export const STORAGE_KEY = 'study-abroad-cn.frontend-example.v1';
const ids = new Set(programmes.map(p => p.id));
const taskIds = new Set(tasks.map(t => t.id));
export const pages = [
  ['home', '首页', 'home'], ['profile', '我的资料', 'user'], ['universities', '大学', 'university'],
  ['scholarships', '奖学金', 'award'], ['applications', '申请', 'folder'], ['documents', '文档', 'file'],
  ['writing', '写作', 'pen'], ['interviews', '面试', 'mic'], ['plan', '我的计划', 'calendar'], ['guide', '指南', 'book'],
];

export function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function parseRoute(hash) {
  const [page = 'home', id, extra] = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (!pages.some(p => p[0] === page) || extra || (id && (page !== 'applications' || !ids.has(id)))) return { page: 'not-found' };
  return { page, id };
}

export function validExample(value) {
  return value && value.schema === 1 && Number.isSafeInteger(value.revision) && value.revision >= 0
    && Array.isArray(value.savedIds) && value.savedIds.every(id => ids.has(id)) && new Set(value.savedIds).size === value.savedIds.length
    && Array.isArray(value.completedTasks) && value.completedTasks.every(id => taskIds.has(id))
    && typeof value.writing === 'string' && value.writing.length <= 20000
    && Array.isArray(value.versions) && value.versions.length <= 20
    && value.versions.every(v => typeof v.text === 'string' && v.text.length <= 20000 && typeof v.at === 'string' && Number.isFinite(Date.parse(v.at)));
}

export function readExample(storage) {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return { data: freshExample(), error: null };
    const data = JSON.parse(raw);
    if (!validExample(data)) throw new Error('invalid');
    return { data, error: null };
  } catch {
    return { data: freshExample(), error: '无法读取此浏览器的示例记录。原有记录没有被覆盖；当前可以浏览，但不能保存。' };
  }
}

// Return a new state only after persistence succeeds; never show a false saved state.
export function commitExample(storage, current, changes) {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    const existing = raw ? JSON.parse(raw) : null;
    if ((existing && (!validExample(existing) || existing.revision !== current.revision)) || (!existing && current.revision !== 0)) {
      return { error: '示例记录已在另一个页面更新。请复制未保存的文字，再刷新页面。', data: current };
    }
    const next = { ...current, ...changes, revision: current.revision + 1 };
    if (!validExample(next)) return { error: '内容无法保存。草稿最多 20,000 字符。', data: current };
    storage.setItem(STORAGE_KEY, JSON.stringify(next));
    return { data: next, error: null };
  } catch {
    return { error: '保存失败：浏览器存储不可用或空间不足。文字仍保留在当前页面，请先复制备份。', data: current };
  }
}

export function writingChanges(current, text, now = new Date()) {
  if (text === current.writing) return null;
  // Preserve the previous saved draft, including the initial original.
  return { writing: text, versions: [...current.versions, { text: current.writing, at: now.toISOString() }].slice(-20) };
}

export function filterProgrammes(query, region = 'all', savedOnly = false, savedIds = []) {
  const needle = query.trim().toLocaleLowerCase();
  return programmes.filter(p => (!savedOnly || savedIds.includes(p.id)) && (region === 'all' || p.region === region)
    && `${p.university} ${p.original} ${p.programme} ${p.city}`.toLocaleLowerCase().includes(needle));
}

export function safeExternalURL(value) {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null; }
  catch { return null; }
}
