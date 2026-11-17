'use client'

import type {Workspace} from '@/lib/use-workspace'
import {BRAND_NAME, ASSISTANT_NAME} from '@/lib/branding'
import {ASSISTANT_AVATARS, DEFAULT_AVATAR} from '@/lib/assistant-avatars'
import type {useAssistantAppearance} from '@/lib/use-assistant-appearance'
import CompanionArt from './companion-art'

export default function WorkspaceSettings({appearance,workspace:w,motion,onMotionChange,onResetLayout}:{appearance:ReturnType<typeof useAssistantAppearance>;workspace:Workspace;motion:boolean;onMotionChange:(value:boolean)=>void;onResetLayout:()=>void}) {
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
    <section className="settings-section"><h2>AI 与隐私</h2><p>云端授权按对话管理。新对话需要重新允许；上传文档原件不属于对话授权范围。</p>{w.chat && w.connection?.mode==='live'?<div className="setting-row"><span>当前对话：{w.chat.cloud_consent?'已允许云端处理消息与工具结果':'尚未允许云端处理'}</span>{w.chat.cloud_consent&&<button className="outline-button" onClick={()=>void w.consent(false)}>撤销此对话授权</button>}</div>:<p className="section-description">{w.connection?.mode==='fixture'?'当前为离线样例模式，不调用在线模型。':'在助手中选择对话后查看授权状态。'}</p>}</section>
    <section className="settings-section"><h2>连接详情</h2><dl className="settings-facts"><div><dt>工作台</dt><dd>{BRAND_NAME} · 本地存储</dd></div><div><dt>运行模式</dt><dd>{w.connection?.mode==='fixture'?'离线样例':w.connection?'云端模式，调用需对话授权':'连接中'}</dd></div><div><dt>模型路线（只读）</dt><dd>{w.connection?.route||'尚未连接'}</dd></div></dl><button className="outline-button" onClick={()=>void w.refresh()}>重新读取连接与记录</button></section>
  </div>
}
