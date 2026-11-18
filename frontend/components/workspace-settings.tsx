'use client'

import {useEffect, useState} from 'react'
import type {Workspace} from '@/lib/use-workspace'
import {modelChoice, reasoningLabel} from '@/lib/workspace-api'
import {ASSISTANT_NAME} from '@/lib/branding'
import {ASSISTANT_AVATARS, DEFAULT_AVATAR} from '@/lib/assistant-avatars'
import type {useAssistantAppearance} from '@/lib/use-assistant-appearance'
import CompanionArt from './companion-art'

export default function WorkspaceSettings({appearance, workspace: w, motion, onMotionChange, onResetLayout}: {
  appearance: ReturnType<typeof useAssistantAppearance>
  workspace: Workspace
  motion: boolean
  onMotionChange: (value: boolean) => void
  onResetLayout: () => void
}) {
  const [selectedRoute, setSelectedRoute] = useState(() => w.aiSettings?.route ?? '')
  const [savedNotice, setSavedNotice] = useState('')
  useEffect(() => {
    setSelectedRoute(w.aiSettings?.route ?? '')
  }, [w.aiSettings?.version, w.aiSettings?.route])

  const choices = w.aiSettings?.choices ?? []
  const selected = modelChoice(w.aiSettings, selectedRoute)
  const providers = [...new Map(choices.map(choice => [choice.provider, choice.provider_label]))]
  const selectableProviders = new Set(choices.filter(choice => choice.selectable).map(choice => choice.provider))
  const providerChoices = choices.filter(choice => choice.provider === selected?.provider)
  const unavailable = choices.filter(choice => !choice.selectable)
  const savedChoice = modelChoice(w.aiSettings, w.aiSettings?.route)
  const chatRoute = w.chat?.route ?? w.chats.find(chat => chat.session_id === w.chatId)?.route
  const currentChoice = modelChoice(w.aiSettings, chatRoute)
  const blocked = w.busy || w.uncertain

  function chooseRoute(route: string) {
    setSelectedRoute(route)
    setSavedNotice('')
  }

  async function saveDefault() {
    if (!w.aiSettings || !selected?.selectable) return
    setSavedNotice('')
    if (await w.saveAiSettings(selected.route, w.aiSettings.version)) {
      setSavedNotice('新对话默认路线已保存。已有对话保持原路线。')
    }
  }

  return <div className="page-content settings-content">
    <div className="page-heading"><h1>设置</h1></div>

    <section className="settings-section" aria-labelledby="settings-models">
      <div className="section-toolbar">
        <h2 id="settings-models">模型与连接</h2>
        <button className="outline-button" onClick={() => void w.refresh()}>重新读取连接与记录</button>
      </div>
      {!w.aiSettings ? <p role="status">{w.error ? '暂时无法读取模型设置。' : '正在读取模型设置…'}</p> : <>
        <div className="setting-row">
          <span>新对话默认模型</span>
          <strong>{savedChoice ? `${savedChoice.provider_label} · ${savedChoice.model_label}` : w.aiSettings.route}</strong>
        </div>
        <div className="setting-row">
          <label htmlFor="ai-provider">提供方</label>
          <select id="ai-provider" value={selected?.provider ?? ''} disabled={blocked} onChange={event => {
            const choice = choices.find(item => item.provider === event.target.value && item.selectable)
            if (choice) chooseRoute(choice.route)
          }}>
            {!selected && <option value="" disabled>请选择提供方</option>}
            {providers.map(([provider, label]) => <option key={provider} value={provider} disabled={!selectableProviders.has(provider)}>
              {label}{!selectableProviders.has(provider) && ' · 未配置'}
            </option>)}
          </select>
        </div>
        <div className="setting-row">
          <label htmlFor="ai-model">模型</label>
          <select id="ai-model" value={selected?.route ?? ''} disabled={blocked || !selected} onChange={event => chooseRoute(event.target.value)}>
            {!selected && <option value="" disabled>请选择模型</option>}
            {providerChoices.map(choice => <option key={choice.route} value={choice.route} disabled={!choice.selectable}>
              {choice.model_label}{!choice.selectable && ' · 未配置'}
            </option>)}
          </select>
        </div>
        {selected && <>
          <div className="setting-row"><span>推理强度</span><span>{reasoningLabel(selected.reasoning)}{selected.reasoning === 'high' && '（固定）'}</span></div>
          <p className="section-description">{selected.reason}</p>
        </>}
        {unavailable.length > 0 && <details>
          <summary>查看暂不可选的模型</summary>
          {unavailable.map(choice => <p className="section-description" key={choice.route}>{choice.provider_label} · {choice.model_label}：{choice.reason}</p>)}
        </details>}
        <div className="setting-row">
          <button className="primary-button" disabled={blocked || !selected?.selectable || selectedRoute === w.aiSettings.route} onClick={() => void saveDefault()}>保存新对话默认</button>
        </div>
        {savedNotice && <p role="status">{savedNotice}</p>}
        {chatRoute && <div className="setting-row">
          <div>
            <strong>当前对话</strong>
            <p className="section-description">{currentChoice ? `${currentChoice.provider_label} · ${currentChoice.model_label}` : chatRoute}{currentChoice?.reasoning === 'high' && ' · 推理强度高'}</p>
            {currentChoice && <details><summary>查看记录的路线</summary><p className="section-description">{chatRoute}</p></details>}
          </div>
          <button className="outline-button" disabled={blocked} onClick={() => void w.newChat()}>按已保存默认新建对话</button>
        </div>}
      </>}
    </section>

    <section className="settings-section">
      <h2>对话隐私</h2>
      <p>云端授权按对话管理。消息、工具结果、已保存的申请偏好及已选择的申请任务信息仅在授权后发送。文档原件保留在本机。</p>
      {w.chatId && (w.assistantMayHaveConsent || (chatRoute && chatRoute !== 'fixture')) ? <div className="setting-row">
        <div>
          <span>当前对话：{w.assistantConsentRecorded ? '已允许云端处理' : w.assistantMayHaveConsent ? '正在核实授权状态' : '尚未允许云端处理'}</span>
          {w.assistantConsentNeedsReview && <p className="section-description">继续发送前需再次确认授权。</p>}
        </div>
        {w.assistantMayHaveConsent && <button className="outline-button" onClick={() => void w.consent(false)}>撤销此对话授权</button>}
      </div> : <p className="section-description">{(w.chat?.route ?? w.aiSettings?.route ?? w.connection?.route) === 'fixture' ? '离线样例在本机运行。' : '打开一段对话后可管理授权。'}</p>}
    </section>

    <section className="settings-section">
      <h2>助手外观</h2>
      <fieldset className="avatar-picker" aria-describedby="avatar-description">
        <legend className="sr-only">助手形象</legend>
        <p id="avatar-description">选择 {ASSISTANT_NAME} 在当前浏览器中的形象。</p>
        <div className="avatar-options">{ASSISTANT_AVATARS.map(option => <label className="avatar-option" key={option.id}>
          <input type="radio" name="assistant-avatar" value={option.id} checked={appearance.avatar === option.id} onChange={() => appearance.selectAvatar(option.id)}/>
          <CompanionArt avatar={option.id} variant="welcome" className="avatar-choice-art"/>
          <span className="avatar-option-label">{option.label}</span>
          <span className="avatar-option-badges">{option.id === DEFAULT_AVATAR && <span className="avatar-default-badge">默认</span>}{appearance.avatar === option.id && <span className="avatar-selected-badge">已选择</span>}</span>
        </label>)}</div>
        <div className="avatar-preference-footer">
          {appearance.storageUnavailable && <p role="status">浏览器无法保存外观偏好；当前选择仅在本页有效。</p>}
          <button className="outline-button" onClick={() => appearance.selectAvatar(DEFAULT_AVATAR)}>恢复默认形象</button>
        </div>
      </fieldset>
    </section>

    <section className="settings-section">
      <h2>布局</h2>
      <label className="setting-toggle">
        <span><strong>助手出场动画</strong><small>遵循系统的减少动态效果设置。</small></span>
        <input type="checkbox" checked={motion} onChange={event => onMotionChange(event.target.checked)}/>
      </label>
      <div className="setting-row"><span>侧栏和助手的默认宽度</span><button className="outline-button" onClick={onResetLayout}>恢复默认布局</button></div>
    </section>
  </div>
}
