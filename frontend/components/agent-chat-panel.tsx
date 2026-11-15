'use client'

import {useEffect, useRef, useState, type KeyboardEvent} from 'react'
import {ArrowUp, ChevronDown, CircleHelp, Plus, Sparkles, Square} from 'lucide-react'
import CompanionArt from '@/components/companion-art'
import type {Workspace} from '@/lib/use-workspace'

export function useAssistantLayout() {
  const [width, setWidth] = useState(380)
  const [compact, setCompact] = useState(true)
  const [maxWidth, setMaxWidth] = useState(620)
  useEffect(() => {
    const resize = () => {
      const small = window.innerWidth <= 820
      const maximum = Math.max(280, Math.min(620, Math.floor(window.innerWidth * .55), window.innerWidth - 440))
      setCompact(small); setMaxWidth(maximum)
      if (!small) setWidth(current => Math.max(280, Math.min(current, maximum)))
    }
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  return {width, compact, maxWidth, setWidth}
}

type Props = {
  workspace: Workspace
  open: boolean
  onOpenChange: (open: boolean) => void
  layout: ReturnType<typeof useAssistantLayout>
  page: string
}

// Visual structure and resize interaction adapted from Mary's updated v0 frontend.
// Conversation ownership, consent and dispatch remain with the existing workspace API.
export default function AgentChatPanel({workspace: w, open, onOpenChange, layout, page}: Props) {
  const {width, compact, maxWidth, setWidth} = layout
  const [input, setInput] = useState('')
  const [resizing, setResizing] = useState(false)
  const panel = useRef<HTMLElement>(null)
  const launcher = useRef<HTMLButtonElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const followMessages = useRef(true)
  const selected = w.applications.find(app => app.application_id === w.chat?.selected_application_id)
  const task = w.chat?.workflow_summary
  const blocked = !w.chat || w.busy || w.uncertain || w.pendingTurn || (w.connection?.mode === 'live' && !w.chat.cloud_consent)

  useEffect(() => {setInput(''); followMessages.current = true}, [w.chatId])
  useEffect(() => {
    // Wait for the formerly hidden panel to become focusable after its CSS changes.
    const frame = open ? requestAnimationFrame(() => panel.current?.focus()) : null
    if (!open) setResizing(false)
    // Restore to a stable launcher even when another page's control opened chat.
    return () => {if (frame !== null) cancelAnimationFrame(frame); if (open) launcher.current?.focus()}
  }, [open, compact])
  useEffect(() => {
    if (open && followMessages.current && transcript.current) {
      transcript.current.scrollTop = w.chat?.messages.length ? transcript.current.scrollHeight : 0
    }
  }, [open, w.chat?.messages.length, w.busy])

  function resizeFromPointer(clientX: number) {
    const next = window.innerWidth - clientX
    if (next < 120) {onOpenChange(false); setResizing(false); return}
    setWidth(Math.max(280, Math.min(maxWidth, next)))
  }
  function resizeFromKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    if (event.key === 'ArrowRight' && width <= 280) onOpenChange(false)
    else setWidth(event.key === 'Home' ? 280 : event.key === 'End' ? maxWidth : Math.max(280, Math.min(maxWidth, width + (event.key === 'ArrowLeft' ? 24 : -24))))
  }
  function panelKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {event.preventDefault(); onOpenChange(false)}
    if (compact && event.key === 'Tab') {
      const items = panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,a[href]')
      if (!items?.length) return
      const first = items[0], last = items[items.length - 1]
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {event.preventDefault(); last.focus()}
      else if (!event.shiftKey && document.activeElement === last) {event.preventDefault(); first.focus()}
    }
  }
  async function submitMessage(text: string) {
    if (blocked || !text.trim()) return
    followMessages.current = true
    if (await w.action('message', {message: text.trim()})) setInput(current => current === text ? '' : current)
  }
  const suggestions = w.connection?.mode === 'fixture'
    ? [{label:'查看已保存的申请', message:'list'}, {label:'查看当前申请状态', message:'status'}]
    : [{label:'查看已保存的申请', message:'请列出我已保存的申请。'}, {label:'查看当前申请缺少什么', message:'请查看当前申请的要求和下一步。'}]

  return <>
    {open && compact && <button className="assistant-backdrop" onClick={() => onOpenChange(false)} aria-label="关闭 AI 助手" tabIndex={-1}/>}
    <aside id="agent-chat-panel" className={`assistant-panel ${open ? 'assistant-panel-open' : ''} ${resizing ? 'assistant-panel-resizing' : ''}`} ref={panel} tabIndex={-1} role={compact ? 'dialog' : 'complementary'} aria-modal={open && compact ? true : undefined} aria-label="启程 AI 留学助手" aria-hidden={!open} inert={!open} onKeyDown={panelKeyDown} onTransitionEnd={event => {if (open && compact && event.target === event.currentTarget && event.propertyName === 'transform' && !event.currentTarget.contains(document.activeElement)) event.currentTarget.focus()}}>
      {open && !compact && <div className="assistant-resize-handle" role="separator" aria-label="调整 AI 对话宽度；拖到最右侧可收起" aria-orientation="vertical" aria-controls="agent-chat-panel" aria-valuemin={280} aria-valuemax={maxWidth} aria-valuenow={width} tabIndex={0} onKeyDown={resizeFromKeyboard} onPointerDown={event => {if (event.button !== 0) return; event.currentTarget.setPointerCapture(event.pointerId); event.preventDefault(); setResizing(true)}} onPointerMove={event => {if(event.currentTarget.hasPointerCapture(event.pointerId)) resizeFromPointer(event.clientX)}} onPointerUp={event => {if(event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);setResizing(false)}} onPointerCancel={() => setResizing(false)} onLostPointerCapture={() => setResizing(false)}/>}
      <header className="assistant-header"><div className="assistant-identity"><CompanionArt className="assistant-avatar"/><span><strong>启程 AI 助手</strong><small>{w.connection?.mode === 'fixture' ? '离线样例 · 本地工具' : w.connection ? '申请助手 · 云端需授权' : '连接中…'}</small></span></div><div className="assistant-actions"><button className="assistant-icon-button" disabled={w.busy || w.uncertain} onClick={() => void w.newChat()} aria-label="开始新对话" title="新对话"><Plus size={18}/></button><button className="assistant-icon-button" onClick={() => onOpenChange(false)} aria-label="收起助手"><ChevronDown size={19}/></button></div></header>
      <div className="assistant-context"><Sparkles size={14}/><span>正在查看「{page}」 · 浏览页面不会切换助手目标</span></div>
      <div className="assistant-session"><label className="sr-only" htmlFor="assistant-chat">选择对话</label><select id="assistant-chat" value={w.chatId || ''} disabled={w.busy || w.uncertain} onChange={event => w.selectChat(event.target.value || null)}><option value="">选择对话</option>{w.chats.map(chat => <option key={chat.session_id} value={chat.session_id}>{chat.title} · {chat.session_id.slice(0,8)} · {chat.route}</option>)}</select><p>已选保存记录：{selected ? `${selected.draft.target.institution} · ${selected.draft.target.programme}` : '未选择已保存申请'}<br/>当前准备任务：{task ? `${task.label} · ${task.workflow_id.slice(0,8)}${task.phase === 'preview_ready' ? ' · 预览尚未保存' : ''}` : '无'}<br/>运行模式：{w.connection?.route || '连接中'}</p></div>
      {w.chat?.workflow_selection_required && <p className="connection-notice" role="status">准备任务尚未确认，任务操作已暂停。已选保存记录仍可查看状态并明确关联文档。请在大学页面选择已保留的任务，或开始新任务，再继续准备或保存。</p>}
      <section className="assistant-messages" ref={transcript} aria-live="polite" aria-label="聊天记录" onScroll={event => {const el=event.currentTarget; followMessages.current=!w.chat?.messages.length || el.scrollHeight-el.scrollTop-el.clientHeight < 80}}>
        {w.chat && w.connection?.mode === 'live' && <label className="consent-notice"><input type="checkbox" checked={w.chat.cloud_consent} onChange={event => void w.consent(event.target.checked)}/>允许此对话的消息与工具结果发送至 {w.chat.route}。文档原件不会发送。新对话需要单独允许。</label>}
        {!w.chat?.messages.length && <div className="assistant-welcome"><CompanionArt variant="welcome" className="assistant-welcome-art"/><span className="assistant-eyebrow">YOUR APPLICATION COMPANION</span><h2>你好，启程者</h2><p>{w.chat ? '一起查看项目要求、整理已保存的申请与下一步。' : '创建或选择一个对话，继续准备你的申请。'}</p>{!w.chat ? <button className="outline-button" disabled={w.busy || w.uncertain} onClick={() => void w.newChat()}><Plus size={14}/>创建对话</button> : <div className="assistant-suggestions">{suggestions.map(s => <button key={s.label} onClick={() => void submitMessage(s.message)} disabled={blocked}>{s.label}<ArrowUp size={13}/></button>)}</div>}</div>}
        {w.chat?.messages.map((item, i) => item.role === 'tool' ? <details className="tool-receipt" key={item.id || i}><summary>工具结果 · {item.name}</summary><pre>{item.text}</pre></details> : <article className={`assistant-message ${item.role === 'human' ? 'assistant-message-user' : 'assistant-message-agent'}`} key={item.id || i}>{item.role !== 'human' && <CompanionArt className="assistant-message-avatar"/>}<p>{item.text}</p></article>)}
        {w.busy && <div className="assistant-typing" role="status"><CompanionArt className="assistant-typing-avatar"/><div><i/><i/><i/></div><small>正在处理请求</small></div>}
        {w.chat?.actions.some(action => action.state === 'pending') && <p className="connection-notice">操作正在执行，或上次执行被中断。请检查保留的记录，不要重复发送。</p>}
        {w.chat?.error_code && <p className="connection-notice">{w.chat.error_code} · 已保留成功的工具结果与未完成工作。</p>}
        {w.error && <div className="assistant-error" role="alert"><CircleHelp size={16}/><span>{w.error}</span></div>}
        <div className="action-row assistant-recovery"><button className="outline-button" onClick={() => void w.refresh()}>刷新记录</button><button className="outline-button" disabled={!w.chat} onClick={() => void w.stop()}><Square size={13}/>停止</button>{!!w.chat?.pending.length && <button className="outline-button" disabled={w.busy || w.uncertain} onClick={() => void w.action('continue')}>明确继续</button>}{w.uncertain && <><button className="outline-button" disabled={w.busy} onClick={() => void w.retry()}>重试同一请求</button><button className="outline-button" disabled={w.busy} onClick={w.acknowledge}>已检查记录，结束重试</button></>}</div>
      </section>
      {w.connection?.mode === 'fixture' && <div className="assistant-footnote">离线命令：list、status、preview、save；不会调用在线模型。</div>}
      <form className="assistant-composer" ref={form} onSubmit={event => {event.preventDefault(); void submitMessage(input)}}><label className="sr-only" htmlFor="assistant-input">给启程 AI 助手发送消息</label><textarea id="assistant-input" value={input} onChange={event => setInput(event.target.value)} onKeyDown={event => {if(event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {event.preventDefault(); form.current?.requestSubmit()}}} placeholder="询问项目要求或当前申请…" rows={2} maxLength={20000}/><div className="assistant-composer-bottom"><span>Enter 发送 · Shift + Enter 换行</span>{w.busy ? <button type="button" className="assistant-stop" onClick={() => void w.stop()} aria-label="停止生成"><Square size={14}/>停止</button> : <button type="submit" className="assistant-send" disabled={blocked || !input.trim()} aria-label="发送消息"><ArrowUp size={17}/></button>}</div></form>
      <div className="assistant-disclaimer">AI 回复可能不准确，请核实重要信息。</div>
    </aside>
    <button ref={launcher} inert={open} className={`assistant-fab ${open ? 'assistant-fab-hidden' : ''}`} tabIndex={open ? -1 : 0} aria-hidden={open} onClick={() => onOpenChange(true)} aria-label="打开 AI 助手" aria-expanded={open} aria-controls="agent-chat-panel"><CompanionArt className="assistant-launcher-avatar"/><span>AI 助手</span></button>
  </>
}
