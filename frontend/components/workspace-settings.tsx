'use client'

import {useEffect, useState} from 'react'
import type {Workspace} from '@/lib/use-workspace'
import {BRAND_NAME, ASSISTANT_NAME} from '@/lib/branding'
import {ASSISTANT_AVATARS, DEFAULT_AVATAR} from '@/lib/assistant-avatars'
import type {useAssistantAppearance} from '@/lib/use-assistant-appearance'
import CompanionArt from './companion-art'

export default function WorkspaceSettings({appearance,workspace:w,motion,onMotionChange,onResetLayout}:{appearance:ReturnType<typeof useAssistantAppearance>;workspace:Workspace;motion:boolean;onMotionChange:(value:boolean)=>void;onResetLayout:()=>void}) {
  const [selectedRoute,setSelectedRoute]=useState('')
  const [savedNotice,setSavedNotice]=useState('')
  useEffect(()=>{if(w.aiSettings)setSelectedRoute(w.aiSettings.route)},[w.aiSettings?.version,w.aiSettings?.route])
  const choices=w.aiSettings?.choices||[]
  const selected=choices.find(option=>option.route===selectedRoute)
  const providers=choices.filter((option,index)=>choices.findIndex(item=>item.provider===option.provider)===index)
  const providerChoices=choices.filter(option=>option.provider===selected?.provider)
  const savedChoice=choices.find(option=>option.route===w.aiSettings?.route)
  const blocked=w.busy||w.uncertain
  async function saveDefault(){
    if(!w.aiSettings||!selected?.selectable)return
    setSavedNotice('')
    if(await w.saveAiSettings(selected.route,w.aiSettings.version))setSavedNotice('新对话默认路线已保存。已有对话保持原路线。')
  }
  return <div className="page-content settings-content"><div className="page-heading"><div><h1>设置</h1><p>管理当前浏览器的显示偏好与对话授权。</p></div></div>
    <section className="settings-section"><h2>外观与布局</h2>
      <fieldset className="avatar-picker" aria-describedby="avatar-description">
        <legend>助手形象</legend>
        <p id="avatar-description">选择 {ASSISTANT_NAME} 的外观。仅改变形象，对话、工作目标、资料与授权保持不变。</p>
        <div className="avatar-options">{ASSISTANT_AVATARS.map(option => <label className="avatar-option" key={option.id}>
          <input type="radio" name="assistant-avatar" value={option.id} checked={appearance.avatar===option.id} onChange={()=>appearance.selectAvatar(option.id)}/>
          <CompanionArt avatar={option.id} variant="welcome" className="avatar-choice-art"/>
          <span className="avatar-option-label">{option.label}</span>
          <span className="avatar-option-badges">{option.id===DEFAULT_AVATAR&&<span className="avatar-default-badge">默认</span>}{appearance.avatar===option.id&&<span className="avatar-selected-badge">已选择</span>}</span>
        </label>)}</div>
        <div className="avatar-preference-footer"><p role="status">{appearance.storageUnavailable?'浏览器无法保存外观偏好；当前选择仅在本页有效。':'形象偏好保存在当前浏览器，刷新后仍会保留。'}</p><button className="outline-button" onClick={()=>appearance.selectAvatar(DEFAULT_AVATAR)}>恢复默认形象</button></div>
      </fieldset><label className="setting-toggle"><span><strong>助手轻微互动</strong><small>打开助手时显示一次轻微出场动作。阅读对话时保持静止；系统减少动态效果设置优先。</small></span><input type="checkbox" checked={motion} onChange={e=>onMotionChange(e.target.checked)}/></label><div className="setting-row"><span>恢复侧栏和助手的默认宽度</span><button className="outline-button" onClick={onResetLayout}>恢复默认布局</button></div></section>
    <section className="settings-section"><h2>AI 提供方与模型</h2>
      <p>仅影响之后创建的新对话。已有对话、研究任务和云端授权继续使用原路线。</p>
      {!w.aiSettings?<p role="status">正在读取模型设置；连接失败时可用下方按钮重新读取。</p>:<>
        <div className="setting-row"><label htmlFor="ai-provider">提供方</label><select id="ai-provider" value={selected?.provider||''} disabled={blocked} onChange={event=>{const option=choices.find(item=>item.provider===event.target.value&&item.selectable);if(option){setSelectedRoute(option.route);setSavedNotice('')}}}>{providers.map(option=><option key={option.provider} value={option.provider} disabled={!choices.some(item=>item.provider===option.provider&&item.selectable)}>{option.provider_label}{!choices.some(item=>item.provider===option.provider&&item.selectable)?' · 未配置':''}</option>)}</select></div>
        <div className="setting-row"><label htmlFor="ai-model">模型</label><select id="ai-model" value={selectedRoute} disabled={blocked} onChange={event=>{setSelectedRoute(event.target.value);setSavedNotice('')}}>{providerChoices.map(option=><option key={option.route} value={option.route} disabled={!option.selectable}>{option.model_label}{!option.selectable?' · 未配置':''}</option>)}</select></div>
        <div className="setting-row"><label htmlFor="ai-reasoning">推理强度</label><select id="ai-reasoning" value={selected?.reasoning||'high'} disabled aria-describedby="ai-availability"><option value={selected?.reasoning||'high'}>{selected?.reasoning==='none'?'离线样例，不适用':'High · 当前适配器固定配置'}</option></select></div>
        <p id="ai-availability" className="section-description">{selected?.reason} 推理强度仅显示实际支持的配置。</p>
        <details><summary>查看未配置的路线</summary>{choices.filter(option=>!option.selectable).map(option=><p className="section-description" key={option.route}>{option.provider_label} · {option.model_label}：{option.reason}</p>)}</details>
        <div className="setting-row"><span>已保存的新对话默认：{savedChoice?.model_label||w.aiSettings.route} · {savedChoice?.reasoning||'原配置'}</span><button className="primary-button" disabled={blocked||!selected?.selectable||selectedRoute===w.aiSettings.route} onClick={()=>void saveDefault()}>保存新对话默认</button></div>
        {savedNotice&&<p role="status">{savedNotice}</p>}
        {w.chat&&<div className="setting-row"><span>当前对话仍使用 {w.chat.route}。可在助手中直接继续；如需新默认，请新建对话。</span><button className="outline-button" disabled={blocked} onClick={()=>void w.newChat()}>按已保存默认新建对话</button></div>}
        {w.chat?.error_code&&<p role="status">当前对话错误：{w.chat.error_code}。记录已保留，不会自动换用其他模型。</p>}
      </>}
    </section>
    <section className="settings-section"><h2>AI 与隐私</h2><p>云端授权按对话管理。新对话需要重新允许；上传文档原件不属于对话授权范围。</p>{w.chat && w.connection?.mode==='live'?<div className="setting-row"><span>当前对话：{w.chat.cloud_consent?'已允许云端处理消息与工具结果':'尚未允许云端处理'}</span>{w.chat.cloud_consent&&<button className="outline-button" onClick={()=>void w.consent(false)}>撤销此对话授权</button>}</div>:<p className="section-description">{w.connection?.mode==='fixture'?'当前为离线样例模式，不调用在线模型。':'在助手中选择对话后查看授权状态。'}</p>}</section>
    <section className="settings-section"><h2>连接详情</h2><dl className="settings-facts"><div><dt>工作台</dt><dd>{BRAND_NAME} · 本地存储</dd></div><div><dt>运行模式</dt><dd>{w.connection?.mode==='fixture'?'离线样例':w.connection?'云端模式，调用需对话授权':'连接中'}</dd></div><div><dt>新对话默认路线</dt><dd>{w.aiSettings?.route||'尚未读取'}</dd></div></dl><button className="outline-button" onClick={()=>void w.refresh()}>重新读取连接与记录</button></section>
  </div>
}
