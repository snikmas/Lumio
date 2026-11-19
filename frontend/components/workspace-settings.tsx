'use client'

import {useEffect, useRef, useState} from 'react'
import {ChevronDown, LayoutPanelLeft, MessageSquare, RefreshCw, ShieldCheck} from 'lucide-react'
import './workspace-settings.css'
import type {Workspace} from '@/lib/use-workspace'
import {modelChoice, reasoningLabel} from '@/lib/workspace-api'
import {ASSISTANT_NAME} from '@/lib/branding'
import {ASSISTANT_AVATARS, DEFAULT_AVATAR} from '@/lib/assistant-avatars'
import type {useAssistantAppearance} from '@/lib/use-assistant-appearance'
import CompanionArt from './companion-art'

export default function WorkspaceSettings({appearance, workspace: w, motion, onMotionChange, onResetLayout, layoutStorageUnavailable = false, onDirtyChange, onOpenAssistant}: {
  appearance: ReturnType<typeof useAssistantAppearance>
  workspace: Workspace
  motion: boolean
  onMotionChange: (value: boolean) => void
  onResetLayout: () => void
  layoutStorageUnavailable?: boolean
  onDirtyChange?: (dirty: boolean) => void
  onOpenAssistant?: () => void
}) {
  const [selectedRoute, setSelectedRoute] = useState(() => w.aiSettings?.route ?? '')
  const [savedNotice, setSavedNotice] = useState('')
  const editing = useRef(false)
  const currentChatId = useRef(w.chatId)
  currentChatId.current = w.chatId
  const [privacyReceipt, setPrivacyReceipt] = useState<{chatId: string; success: boolean} | null>(null)
  const [browserNotice, setBrowserNotice] = useState('')
  useEffect(() => {
    // Polling may update the saved default while this form has an unsaved choice.
    if (!editing.current || selectedRoute === w.aiSettings?.route) {
      editing.current = false
      setSelectedRoute(w.aiSettings?.route ?? '')
    }
  }, [w.aiSettings?.version, w.aiSettings?.route, selectedRoute])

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
    editing.current = route !== w.aiSettings?.route
    setSelectedRoute(route)
    setSavedNotice('')
  }

  async function saveDefault() {
    if (!w.aiSettings || !selected?.selectable) return
    setSavedNotice('')
    if (await w.saveAiSettings(selected.route, w.aiSettings.version)) {
      editing.current = false
      setSavedNotice('默认模型已保存，仅用于新对话。')
    }
  }

  async function revokeConsent() {
    const chatId = w.chatId
    if (!chatId || w.chatControlBusy) return
    setPrivacyReceipt(null)
    const success = await w.consent(false)
    if (currentChatId.current === chatId) setPrivacyReceipt({chatId, success: success === true})
  }

  const avatar = ASSISTANT_AVATARS.find(option => option.id === appearance.avatar) ?? ASSISTANT_AVATARS[0]
  const defaultChanged = Boolean(selected && selected.route !== w.aiSettings?.route)

  useEffect(() => {onDirtyChange?.(defaultChanged)}, [defaultChanged, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  return <div className="page-content settings-content">
    <header className="campus-heading settings-heading">
      <h1>工作台设置</h1>
      <p>设置默认模型、对话隐私和{ASSISTANT_NAME}的外观。</p>
    </header>

    <div className="settings-grid">
      <section className="settings-section settings-models" aria-labelledby="settings-models">
        <div className="settings-title-row">
          <h2 id="settings-models">模型与连接</h2>
          <button className="settings-text-button" onClick={() => void w.refresh()} aria-label="刷新连接与记录"><RefreshCw aria-hidden="true"/>刷新连接</button>
        </div>
        {!w.aiSettings ? <p role="status">{w.error ? '暂时无法读取模型设置。' : '正在读取模型设置…'}</p> : <>
          <div className="settings-default">
            <span>新对话默认模型</span>
            <strong>{savedChoice?.model_label ?? w.aiSettings.route}</strong>
            {savedChoice && <small>{savedChoice.provider_label}</small>}
          </div>
          <fieldset className="provider-picker">
            <legend>提供方</legend>
            <div className="provider-options">
              {providers.map(([provider, label]) => {
                const available = selectableProviders.has(provider)
                return <label key={provider} className="provider-option">
                  <input type="radio" name="ai-provider" value={provider} checked={selected?.provider === provider}
                    disabled={blocked || !available} onChange={() => {
                      const choice = choices.find(item => item.provider === provider && item.selectable)
                      if (choice) chooseRoute(choice.route)
                    }}/>
                  <span>{label}</span><small>{available ? '已配置' : '未配置'}</small>
                </label>
              })}
            </div>
          </fieldset>
          {unavailable.length > 0 && <div className="settings-connection-help">
            <p>标为“未配置”的提供方暂不可用。刷新可重新检查当前连接，连接步骤见下方。</p>
            <details className="settings-details">
              <summary>查看连接步骤与不可用原因</summary>
              <p>ChatGPT 订阅：在运行此工作台的电脑上安装 Codex CLI，通过其登录流程连接账号，再以在线模式启动工作台。账号权限和可用额度会在调用时核对。</p>
              {unavailable.map(choice => <p key={choice.route}>{choice.provider_label} · {choice.model_label}：{choice.reason}</p>)}
              <p>连接设置不会更改已有对话的模型，也不会自动授予云端处理权限。</p>
            </details>
          </div>}
          <div className="settings-model-fields">
            <label htmlFor="ai-model">模型
              <span className="settings-select"><select id="ai-model" value={selected?.route ?? ''} disabled={blocked || !selected} onChange={event => chooseRoute(event.target.value)}>
                {!selected && <option value="" disabled>请选择模型</option>}
                {providerChoices.map(choice => <option key={choice.route} value={choice.route} disabled={!choice.selectable}>
                  {choice.model_label}{!choice.selectable && ' · 未配置'}
                </option>)}
              </select><ChevronDown aria-hidden="true"/></span>
            </label>
            {selected && <div><span>推理强度</span><strong>{reasoningLabel(selected.reasoning)}{selected.reasoning === 'high' && '（固定）'}</strong></div>}
          </div>
          {selected && <p className="settings-help">{selected.reason}</p>}
          <div className="settings-save">
            <button className="primary-button" disabled={blocked || !selected?.selectable || !defaultChanged} onClick={() => void saveDefault()}>保存默认模型</button>
            {defaultChanged && <button className="settings-text-button" disabled={blocked} onClick={() => chooseRoute(w.aiSettings!.route)}>放弃更改</button>}
            <span role="status">{savedNotice || (defaultChanged ? '有未保存的更改' : selected?.selectable ? '已是默认设置' : '')}</span>
          </div>
          {chatRoute && <div className="settings-chat" role="group" aria-labelledby="settings-current-chat">
            <div>
              <strong id="settings-current-chat"><MessageSquare aria-hidden="true"/>当前对话</strong>
              <p>{currentChoice ? `${currentChoice.provider_label} · ${currentChoice.model_label}` : chatRoute}{currentChoice?.reasoning === 'high' && ' · 推理强度高'}</p>
              {currentChoice && <details className="settings-details"><summary>查看模型连接详情</summary><p>{chatRoute}</p></details>}
            </div>
            <button className="outline-button" disabled={blocked} onClick={() => void w.newChat()}>使用默认模型新建对话</button>
          </div>}
        </>}
      </section>

      <section className="settings-section settings-appearance" aria-labelledby="settings-appearance">
        <div className="avatar-studio">
          <div className="avatar-studio-copy">
            <h2 id="settings-appearance">助手外观</h2>
            <p>{ASSISTANT_NAME}</p>
            <span>{avatar.label}</span>
          </div>
          <CompanionArt avatar={avatar.id} variant="welcome" className="studio-character"/>
        </div>
        <fieldset className="avatar-picker" aria-describedby="avatar-description">
          <legend className="sr-only">助手形象</legend>
          <p id="avatar-description">选择{ASSISTANT_NAME}的形象。立即应用，仅保存在此浏览器。</p>
          <div className="avatar-options">{ASSISTANT_AVATARS.map(option => <label className="avatar-option" key={option.id}>
            <input type="radio" name="assistant-avatar" value={option.id} checked={appearance.avatar === option.id} onChange={() => appearance.selectAvatar(option.id)}/>
            <CompanionArt avatar={option.id} variant="welcome" className="avatar-choice-art"/>
            <span className="avatar-option-label">{option.label}</span>
            <span className="avatar-option-badges">{option.id === DEFAULT_AVATAR && <span className="avatar-default-badge">默认</span>}{appearance.avatar === option.id && <span className="avatar-selected-badge">已选择</span>}</span>
          </label>)}</div>
          <div className="avatar-preference-footer">
            {appearance.storageUnavailable && <p role="status">浏览器无法保存外观偏好；当前选择仅在本页有效。</p>}
            <button className="outline-button" onClick={() => {appearance.selectAvatar(DEFAULT_AVATAR); setBrowserNotice('已恢复默认形象。')}}>恢复默认形象</button>
          </div>
        </fieldset>
      </section>

      <section className="settings-section settings-privacy" aria-labelledby="settings-privacy">
        <h2 id="settings-privacy"><ShieldCheck aria-hidden="true"/>对话隐私</h2>
        <p>云端授权按对话管理。授权后才会发送消息、工具结果、已保存的申请偏好及已选择的申请任务信息。文档原件保留在本机。</p>
        {w.chatId && (w.assistantMayHaveConsent || (chatRoute && chatRoute !== 'fixture')) ? <div className="privacy-permission">
          <div>
            <strong>{w.chat?.title || w.chats.find(chat => chat.session_id === w.chatId)?.title || '当前对话'}</strong>
            <span>当前对话：{w.assistantConsentRecorded ? '已允许云端处理' : w.assistantMayHaveConsent ? '正在核实授权状态' : '尚未允许云端处理'}</span>
            {w.assistantConsentNeedsReview && <p className="privacy-note">继续发送前需再次确认授权。</p>}
          </div>
          {w.assistantMayHaveConsent && <button className="outline-button" disabled={w.chatControlBusy} onClick={() => void revokeConsent()}>{w.chatControlBusy ? '正在撤销授权…' : privacyReceipt?.chatId === w.chatId && !privacyReceipt.success ? '重试撤销此对话授权' : '撤销此对话授权'}</button>}
          {onOpenAssistant && <button className="settings-text-button" onClick={onOpenAssistant}>打开当前对话管理授权</button>}
          {privacyReceipt?.chatId === w.chatId && <p role="status" className={privacyReceipt.success ? 'privacy-receipt' : 'privacy-receipt privacy-error'}>{privacyReceipt.success ? '已撤销此对话的云端授权。' : '尚未确认撤销成功。当前对话已暂停发送；请重试撤销，或打开对话查看详情。'}</p>}
        </div> : <p className="privacy-note">{(w.chat?.route ?? w.aiSettings?.route ?? w.connection?.route) === 'fixture' ? '离线样例在本机运行。' : '打开一段对话后可管理授权。'}</p>}
        {!w.chatId && (w.aiSettings?.route ?? w.connection?.route) !== 'fixture' && onOpenAssistant && <button className="outline-button" onClick={onOpenAssistant}>打开对话管理授权</button>}
      </section>

      <section className="settings-section settings-layout" aria-labelledby="settings-layout">
        <h2 id="settings-layout"><LayoutPanelLeft aria-hidden="true"/>布局</h2>
        <p className="settings-help">立即应用，仅保存在此浏览器。</p>
        <label className="setting-toggle">
          <span><strong>助手出场动画</strong><small>开启后播放出场动画；系统要求减少动态效果时仍关闭。</small></span>
          <input type="checkbox" checked={motion} onChange={event => onMotionChange(event.target.checked)}/>
        </label>
        <div className="layout-reset"><span>恢复侧栏和助手面板的宽度</span><button className="outline-button" onClick={() => {onResetLayout(); setBrowserNotice('已恢复默认布局。')}}>恢复默认布局</button></div>
        {layoutStorageUnavailable && <p role="status" className="settings-help">浏览器无法保存布局偏好；当前设置仅在本页有效。</p>}
      </section>
    </div>
    {browserNotice && <p role="status" className="settings-browser-notice">{browserNotice}</p>}
  </div>
}
