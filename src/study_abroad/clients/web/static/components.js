import { escapeHTML as e, pages } from './model.js';

const paths = {
  home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  university: '<path d="m3 9 9-6 9 6H3m1 12h16M6 10v8m6-8v8m6-8v8"/>',
  award: '<circle cx="12" cy="8" r="5"/><path d="m8 12-2 9 6-3 6 3-2-9"/>',
  folder: '<path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  file: '<path d="M14 2H5v20h14V7zM14 2v6h5M8 12h8m-8 4h6"/>',
  pen: '<path d="m16 3 5 5-12 12-6 1 1-6zM13 6l5 5"/>',
  mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3m-4 0h8"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v5m10-5v5M3 11h18m-14 4h3m4 0h3"/>',
  book: '<path d="M12 5v16M3 3c4 0 6 0 9 2 3-2 5-2 9-2v16c-4 0-6 0-9 2-3-2-5-2-9-2z"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  chat: '<path d="M21 11a9 9 0 0 1-9 9H3l2-5a9 9 0 1 1 16-4Z"/><path d="M8 10h8m-8 4h5"/>',
  expand: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
  shrink: '<path d="M3 8h5V3m8 0v5h5M8 21v-5H3m13 5v-5h5"/>',
  link: '<path d="m10 14 4-4m-6 1-3 3a4 4 0 0 0 6 6l3-3m-4-10 3-3a4 4 0 0 1 6 6l-3 3"/>',
  external: '<path d="M14 3h7v7m0-7L10 14M10 3H3v18h18v-7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v1"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  leaf: '<path d="M20 3C7 1 1 9 6 16s17 1 14-13ZM4 21l11-11"/>',
  pin: '<path d="m9 3 12 12-5 1-3 4-9-9 4-3zM9 15l-6 6"/>',
};
export function icon(name, cls = '') {
  return `<svg class="icon ${cls}" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.file}</svg>`;
}
export function brand() {
  return '<a class="brand" href="#/home" aria-label="启程首页"><img src="./mark.svg" alt="" width="40" height="40"><span>启程<small>留学申请工作台</small></span></a>';
}
export function navigation(active) {
  return `<nav aria-label="主要导航">${pages.map(([id, label, glyph], i) => `${i === 0 ? '<p class="nav-group">申请空间</p>' : i === 6 ? '<p class="nav-group">准备与成长</p>' : ''}<a href="#/${id}" class="nav-link ${active === id ? 'active' : ''}" ${active === id ? 'aria-current="page"' : ''}>${icon(glyph)}<span>${label}</span>${['profile', 'scholarships', 'interviews'].includes(id) ? '<span class="nav-dot" title="开发中"></span>' : ''}</a>`).join('')}</nav>`;
}
export function badge(text, tone = '') { return `<span class="badge ${tone}">${e(text)}</span>`; }
export function heading(title, subtitle, action = '') {
  return `<header class="page-heading"><div><h1 tabindex="-1">${e(title)}</h1><p>${e(subtitle)}</p></div>${action}</header>`;
}
export function empty(title, description, action = '', glyph = 'folder') {
  return `<div class="empty-state"><span class="empty-icon">${icon(glyph)}</span><h2>${e(title)}</h2><p>${e(description)}</p>${action}</div>`;
}
export function button(label, action, glyph = '', primary = false, attrs = '') {
  return `<button type="button" class="button ${primary ? 'primary' : ''}" data-action="${action}" ${attrs}>${glyph ? icon(glyph) : ''}${e(label)}</button>`;
}
export function programmeMark(p) { return `<span class="programme-mark ${p.tone}" aria-hidden="true">${e(p.initials)}</span>`; }
