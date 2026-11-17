'use client'

import {useEffect,useRef,useState,type KeyboardEvent} from 'react'
import {ArrowUp,ChevronDown,CircleHelp,Plus,Square} from 'lucide-react'
import CompanionArt from '@/components/companion-art'
import PreferenceReceipt,{preferenceProposal} from './preference-receipt'
import {ASSISTANT_NAME} from '@/lib/branding'
import type {AssistantAvatar} from '@/lib/assistant-avatars'
import type {Workspace} from '@/lib/use-workspace'
import type {useWorkspaceLayout} from './workspace-layout'

type Props={avatar:AssistantAvatar;workspace:Workspace;open:boolean;onOpenChange:(open:boolean)=>void;layout:ReturnType<typeof useWorkspaceLayout>['assistant'];page:string;onOpenApplication:()=>void}

// Presentation changes do not change dispatch, target revision checks, or replay identity.
export default function AgentChatPanel({avatar,workspace:w,open,onOpenChange,layout,onOpenApplication}:Props){
  const {width,compact,maxWidth,setWidth}=layout
  const [input,setInput]=useState('')
  const [resizing,setResizing]=useState(false)
  const [changingTarget,setChangingTarget]=useState(false)
  const panel=useRef<HTMLElement>(null)
  const launcher=useRef<HTMLButtonElement>(null)
  const form=useRef<HTMLFormElement>(null)
  const transcript=useRef<HTMLDivElement>(null)
  const followMessages=useRef(true)
  const selected=w.applications.find(app=>app.application_id===w.chat?.selected_application_id)
  const task=w.chat?.workflow_summary
  const blocked=!w.chat||w.busy||w.uncertain||w.pendingTurn||(w.connection?.mode==='live'&&!w.chat.cloud_consent)
  const targetLabel=w.chat?.workflow_selection_required?'请明确选择准备任务':task?.label||(selected?`${selected.draft.target.institution} · ${selected.draft.target.programme}`:'尚未选择项目')
  const savedId=task?.result_application_id||w.chat?.preparation?.data?.application_id
  function conversationLabel(chat:Workspace['chats'][number]){
    const sameTitle=w.chats.filter(item=>item.title===chat.title).sort((a,b)=>(a.created_at||'').localeCompare(b.created_at||'')||a.session_id.localeCompare(b.session_id))
    return sameTitle.length>1?`${chat.title}（${sameTitle.findIndex(item=>item.session_id===chat.session_id)+1}）`:chat.title
  }
  useEffect(()=>{setInput('');setChangingTarget(false);followMessages.current=true},[w.chatId])
  useEffect(()=>{
    const frame=open?requestAnimationFrame(()=>panel.current?.focus()):null
    if(!open)setResizing(false)
    const previousOverflow=document.body.style.overflow
    if(open&&compact)document.body.style.overflow='hidden'
    return()=>{if(frame!==null)cancelAnimationFrame(frame);if(open&&compact)document.body.style.overflow=previousOverflow;if(open)launcher.current?.focus()}
  },[open,compact])
  useEffect(()=>{if(open&&followMessages.current&&transcript.current)transcript.current.scrollTop=w.chat?.messages.length?transcript.current.scrollHeight:0},[open,w.chat?.messages.length,w.busy])
  function resizeFromKeyboard(event:KeyboardEvent<HTMLDivElement>){
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return
    event.preventDefault();setWidth(event.key==='Home'?320:event.key==='End'?maxWidth:width+(event.key==='ArrowLeft'?24:-24))
  }
  function panelKeyDown(event:KeyboardEvent<HTMLElement>){
    if(event.key==='Escape'){event.preventDefault();onOpenChange(false)}
    if(compact&&event.key==='Tab'){
      const items=[...(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,a[href]')||[])].filter(item=>item.getClientRects().length>0)
      if(!items.length)return
      const first=items[0],last=items[items.length-1]
      if(event.shiftKey&&(document.activeElement===first||document.activeElement===panel.current)){event.preventDefault();last.focus()}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus()}
    }
  }
  async function submitMessage(text:string){if(blocked||!text.trim())return;followMessages.current=true;if(await w.action('message',{message:text.trim()}))setInput(current=>current===text?'':current)}
  async function changeTarget(value:string){
    const [kind,...identifier]=value.split(':');const id=identifier.join(':')
    if(!id)return
    const success=kind==='workflow'?await w.action('preparation',{preparation_operation:'activate',arguments:{selector:id}}):await w.action('select',{application_id:id})
    if(success)setChangingTarget(false)
  }
  const lastHuman=w.chat?.messages.findLastIndex(item=>item.role==='human')??-1
  const activeProposal=w.chat?.messages.findLastIndex((item,i)=>i>lastHuman&&Boolean(preferenceProposal(item)))??-1
  const suggestions=w.connection?.mode==='fixture'?[{label:'查看已保存的申请',message:'list'},{label:'查看当前申请状态',message:'status'}]:[{label:'查看已保存的申请',message:'请列出我已保存的申请。'},{label:'查看当前申请缺少什么',message:'请查看当前申请的要求和下一步。'}]
  return <>
    {open&&compact&&<button className="assistant-backdrop" onClick={()=>onOpenChange(false)} aria-label={`关闭 ${ASSISTANT_NAME} 助手`} tabIndex={-1}/>}
    <aside id="agent-chat-panel" className={`assistant-panel ${open?'assistant-panel-open':''} ${resizing?'assistant-panel-resizing':''}`} ref={panel} tabIndex={-1} role={compact?'dialog':'complementary'} aria-modal={open&&compact?true:undefined} aria-label={ASSISTANT_NAME} aria-hidden={!open} inert={!open} onKeyDown={panelKeyDown} onTransitionEnd={event=>{if(open&&compact&&event.target===event.currentTarget&&event.propertyName==='transform'&&!event.currentTarget.contains(document.activeElement))event.currentTarget.focus()}}>
      {open&&!compact&&<div className="assistant-resize-handle" role="separator" aria-label={`调整 ${ASSISTANT_NAME} 对话宽度；方向键调整，Home 最窄，End 最宽`} aria-orientation="vertical" aria-controls="agent-chat-panel" aria-valuemin={320} aria-valuemax={maxWidth} aria-valuenow={width} tabIndex={0} onDoubleClick={()=>setWidth(380)} onKeyDown={resizeFromKeyboard} onPointerDown={event=>{if(event.button!==0)return;event.currentTarget.setPointerCapture(event.pointerId);event.preventDefault();setResizing(true)}} onPointerMove={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))setWidth(window.innerWidth-event.clientX)}} onPointerUp={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);setResizing(false)}} onPointerCancel={()=>setResizing(false)} onLostPointerCapture={()=>setResizing(false)}/>}
      <header className="assistant-header"><div className="assistant-identity"><CompanionArt avatar={avatar} className="assistant-avatar"/><span><strong>{ASSISTANT_NAME}</strong>{w.connection?.mode==='fixture'&&<small>离线样例 · 本地工具</small>}</span></div><div className="assistant-actions"><button className="assistant-icon-button" disabled={w.busy||w.uncertain} onClick={()=>void w.newChat()} aria-label="开始新对话" title="新对话"><Plus size={20}/></button><button className="assistant-icon-button" onClick={()=>onOpenChange(false)} aria-label={`收起 ${ASSISTANT_NAME} 助手`}><ChevronDown size={21}/></button></div></header>
      <div className="assistant-session"><label className="sr-only" htmlFor="assistant-chat">选择对话</label><select id="assistant-chat" value={w.chatId||''} disabled={w.busy||w.uncertain} onChange={event=>w.selectChat(event.target.value||null)}><option value="">选择对话</option>{w.chats.map(chat=><option key={chat.session_id} value={chat.session_id}>{conversationLabel(chat)}</option>)}</select>
        <div className="assistant-target"><span><small>正在处理</small><strong>{targetLabel}</strong></span><button disabled={!w.chat||w.busy||w.uncertain||w.pendingTurn} onClick={()=>setChangingTarget(!changingTarget)} aria-expanded={changingTarget} aria-controls="assistant-target-choice">更换</button></div>
        {changingTarget&&<div className="assistant-target-choice" id="assistant-target-choice"><label htmlFor="assistant-target-select">选择工作目标</label><select id="assistant-target-select" value="" onChange={e=>void changeTarget(e.target.value)} disabled={w.busy||w.uncertain||w.pendingTurn}><option value="">请选择项目或准备任务</option>{w.chat?.workflows.length? <optgroup label="已保留的准备任务">{w.chat.workflows.map(item=><option key={item.workflow_id} value={`workflow:${item.workflow_id}`}>{item.label}</option>)}</optgroup>:null}{w.applications.length?<optgroup label="已保存的申请">{w.applications.map(app=><option key={app.application_id} value={`application:${app.application_id}`}>{app.draft.target.institution} · {app.draft.target.programme}</option>)}</optgroup>:null}</select><p>浏览页面不会改变此目标。开始新项目请到探索页面。</p></div>}
      </div>
      <section className="assistant-messages" ref={transcript} aria-live="polite" aria-label="聊天记录" onScroll={event=>{const el=event.currentTarget;followMessages.current=!w.chat?.messages.length||el.scrollHeight-el.scrollTop-el.clientHeight<80}}>
        {w.chat&&w.connection?.mode==='live'&&(w.chat.cloud_consent?<details className="consent-status"><summary>已允许此对话使用云端模型 · 管理</summary><p>提供方 / 路线：{w.chat.route}。仅此对话的消息与工具结果；不包含文档原件。</p><button className="outline-button" onClick={()=>void w.consent(false)}>撤销此对话授权</button></details>:<div className="consent-notice"><strong>此对话需要云端授权</strong><p>提供方 / 路线：{w.chat.route}。允许发送此对话的消息与工具结果，不包含文档原件；新对话需单独允许。</p><label><input type="checkbox" checked={false} disabled={w.busy||w.uncertain} onChange={event=>void w.consent(event.target.checked)}/>允许此对话使用云端模型</label></div>)}
        {w.chat?.workflow_selection_required&&<p className="connection-notice" role="status">请用上方「更换」明确选择准备任务，再继续准备或保存。已选申请的记录仍可查看。</p>}
        {!w.chat?.messages.length&&<div className="assistant-welcome"><CompanionArt avatar={avatar} className="assistant-welcome-avatar"/><h2>从一个问题开始</h2><p>{w.chat?'查看项目要求，或一起理清当前申请的下一步。':'创建或选择一个对话，保留你的准备记录。'}</p>{!w.chat?<button className="outline-button" disabled={w.busy||w.uncertain} onClick={()=>void w.newChat()}><Plus size={16}/>创建对话</button>:<div className="assistant-suggestions">{suggestions.map(s=><button key={s.label} onClick={()=>void submitMessage(s.message)} disabled={blocked}>{s.label}<ArrowUp size={16}/></button>)}</div>}</div>}
        {w.chat?.messages.map((item,i)=>item.role==='tool'&&preferenceProposal(item)?<PreferenceReceipt key={item.id||i} proposal={preferenceProposal(item)!} active={i===activeProposal} blocked={Boolean(blocked)} onConfirm={submitMessage}/>:item.role==='tool'?<details className="tool-receipt" key={item.id||i}><summary>工具结果 · 查看详情</summary><small>{item.name}</small><pre>{item.text}</pre></details>:<article className={`assistant-message ${item.role==='human'?'assistant-message-user':'assistant-message-agent'}`} key={item.id||i}>{item.role!=='human'&&<><CompanionArt avatar={avatar} className="assistant-message-avatar"/><span className="sr-only">{ASSISTANT_NAME}：</span></>}<p>{item.role==='human'&&/^confirm preference [a-f0-9]{20}$/.test(item.text)?'确认保存偏好变更':item.role==='human'&&item.text==='cancel preference change'?'暂不保存偏好变更':item.text}</p></article>)}
        {task?.phase==='preview_ready'&&<p className="assistant-preview-status" role="status">预览尚未保存。请在探索页面检查要求后，明确确认保存申请。</p>}
        {savedId&&<div className="assistant-outcome"><strong>已保存申请</strong><button className="outline-button" onClick={()=>{w.selectApplication(savedId);onOpenApplication()}}>查看已保存的申请</button></div>}
        {w.busy&&<div className="assistant-typing" role="status"><span className="loading-dot"/><span>正在处理请求…</span></div>}
        {w.chat?.actions.some(action=>action.state==='pending')&&<p className="connection-notice">操作仍在执行或上次被中断。请先检查保留记录，避免重复发送。</p>}
        {w.chat?.error_code&&<p className="connection-notice">{w.chat.error_code} · 已保留成功的工具结果与未完成工作。</p>}
        {w.error&&<div className="assistant-error" role="alert"><CircleHelp size={18}/><span>{w.error}</span></div>}
        {(w.uncertain||w.chat?.pending.length||w.chat?.error_code||w.chat?.actions.some(action=>action.state==='pending'))?<div className="action-row assistant-recovery"><button className="outline-button" onClick={()=>void w.refresh()}>检查保留记录</button>{!!w.chat?.pending.length&&<button className="outline-button" disabled={w.busy||w.uncertain} onClick={()=>void w.action('continue')}>明确继续</button>}{w.uncertain&&<><button className="outline-button" disabled={w.busy} onClick={()=>void w.retry()}>重试同一请求</button><button className="outline-button" disabled={w.busy} onClick={w.acknowledge}>已检查记录，结束重试</button></>}</div>:null}
      </section>
      <details className="assistant-details"><summary>对话详情</summary><div><dl><dt>模型路线</dt><dd>{w.chat?.route||w.connection?.route||'连接中'}</dd><dt>对话标识</dt><dd>{w.chatId||'尚未选择'}</dd><dt>准备任务</dt><dd>{task?`${task.label} · ${task.workflow_id} · ${task.phase}`:'无'}</dd><dt>已选申请</dt><dd>{selected?`${selected.draft.target.institution} · ${selected.application_id}`:'无'}</dd></dl><button className="outline-button" onClick={()=>void w.refresh()}>刷新记录</button>{w.chat?.actions.length?<details><summary>原始操作回执</summary><pre>{JSON.stringify(w.chat.actions,null,2)}</pre></details>:null}{w.connection?.mode==='fixture'&&<p>离线命令：list、status、preview、save；不会调用在线模型。</p>}</div></details>
      <form className="assistant-composer" ref={form} onSubmit={event=>{event.preventDefault();void submitMessage(input)}}><label className="sr-only" htmlFor="assistant-input">给{ASSISTANT_NAME}发送消息</label><textarea id="assistant-input" value={input} onChange={event=>setInput(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing&&event.keyCode!==229){event.preventDefault();form.current?.requestSubmit()}}} placeholder="询问项目要求或当前申请…" rows={2} maxLength={20000}/><div className="assistant-composer-bottom"><span>{!w.chat?'先创建或选择对话':w.connection?.mode==='live'&&!w.chat.cloud_consent?'先允许此对话使用云端模型':w.uncertain?'请先检查上次请求结果':w.pendingTurn?'请先处理未完成的工作':'Enter 发送 · Shift + Enter 换行'}</span>{w.busy||w.chat?.actions.some(action=>action.state==='pending')?<button type="button" className="assistant-stop" onClick={()=>void w.stop()} aria-label="停止生成"><Square size={16}/>停止</button>:<button type="submit" className="assistant-send" disabled={blocked||!input.trim()} aria-label="发送消息"><ArrowUp size={20}/></button>}</div></form>
      <div className="assistant-disclaimer">AI 回复可能不准确，请核实重要信息。</div>
    </aside>
    <button ref={launcher} inert={open} className={`assistant-fab ${open?'assistant-fab-hidden':''}`} tabIndex={open?-1:0} aria-hidden={open} onClick={()=>onOpenChange(true)} aria-label={`打开 ${ASSISTANT_NAME} 助手`} aria-expanded={open} aria-controls="agent-chat-panel"><CompanionArt avatar={avatar} className="assistant-launcher-avatar"/><span>{ASSISTANT_NAME}</span></button>
  </>
}
