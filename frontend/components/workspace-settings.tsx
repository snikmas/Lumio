'use client'

import {useEffect, useRef, useState, type SyntheticEvent} from 'react'
import {ChevronDown, LayoutPanelLeft, MessageSquare, RefreshCw, ShieldCheck} from 'lucide-react'
import './workspace-settings.css'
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
  const appearancePanel = useRef<HTMLElement>(null)
  const retryButton = useRef<HTMLButtonElement>(null)
  const [artworkFailed, setArtworkFailed] = useState(false)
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

  function updateArtwork(event: SyntheticEvent<HTMLElement>) {
    const image = event.target
    if (!(image instanceof HTMLImageElement)) return
    image.toggleAttribute('data-load-failed', event.type === 'error')
    const failed = Boolean(event.currentTarget.querySelector('img[data-load-failed]'))
    if (!failed && retryButton.current && document.activeElement === retryButton.current) {
      event.currentTarget.querySelector<HTMLInputElement>('input:checked')?.focus({preventScroll: true})
    }
    setArtworkFailed(failed)
  }

  function retryArtwork() {
    for (const image of appearancePanel.current?.querySelectorAll<HTMLImageElement>('img[data-load-failed]') ?? []) {
      const source = image.getAttribute('src')
      if (source) image.src = source
    }
  }

  function refreshSettings() {
    retryArtwork()
    void w.refresh()
  }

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

  const avatar = ASSISTANT_AVATARS.find(option => option.id === appearance.avatar) ?? ASSISTANT_AVATARS[0]
  const defaultChanged = Boolean(selected && selected.route !== w.aiSettings?.route)

  return <div className="page-content settings-content">
    <header className="settings-heading">
      <h1>工作台设置</h1>
      <p>管理新对话的默认模型、隐私和{ASSISTANT_NAME}的外观。</p>
    </header>

    <div className="settings-grid">
      <section className="settings-section settings-models" aria-labelledby="settings-models">
        <div className="settings-title-row">
          <h2 id="settings-models">模型与连接</h2>
          <button className="settings-text-button" onClick={refreshSettings} aria-label="刷新连接与记录"><RefreshCw aria-hidden="true"/>刷新连接</button>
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
          {unavailable.length > 0 && <details className="settings-details">
            <summary>查看暂不可选的模型</summary>
            {unavailable.map(choice => <p key={choice.route}>{choice.provider_label} · {choice.model_label}：{choice.reason}</p>)}
          </details>}
          <div className="settings-save">
            <button className="primary-button" disabled={blocked || !selected?.selectable || !defaultChanged} onClick={() => void saveDefault()}>保存新对话默认</button>
            <span role="status">{savedNotice || (defaultChanged ? '有未保存的更改' : selected?.selectable ? '已是默认设置' : '')}</span>
          </div>
          {chatRoute && <div className="settings-chat" role="group" aria-labelledby="settings-current-chat">
            <div>
              <strong id="settings-current-chat"><MessageSquare aria-hidden="true"/>当前对话</strong>
              <p>{currentChoice ? `${currentChoice.provider_label} · ${currentChoice.model_label}` : chatRoute}{currentChoice?.reasoning === 'high' && ' · 推理强度高'}</p>
              {currentChoice && <details className="settings-details"><summary>查看记录的路线</summary><p>{chatRoute}</p></details>}
            </div>
            <button className="outline-button" disabled={blocked} onClick={() => void w.newChat()}>按已保存默认新建对话</button>
          </div>}
        </>}
      </section>

      <section ref={appearancePanel} className="settings-section settings-appearance" aria-labelledby="settings-appearance"
        onLoadCapture={updateArtwork} onErrorCapture={updateArtwork}>
        <div className="avatar-studio">
          <img className="avatar-studio-backdrop" src="/illustrations/campus-autumn-background.webp" alt=""/>
          <div className="avatar-studio-copy">
            <h2 id="settings-appearance">助手外观</h2>
            <p>{ASSISTANT_NAME}</p>
            <span>{avatar.label}</span>
          </div>
          <CompanionArt avatar={avatar.id} variant="welcome" className="studio-character"/>
        </div>
        <fieldset className="avatar-picker" aria-describedby="avatar-description">
          <legend className="sr-only">助手形象</legend>
          <p id="avatar-description">选择{ASSISTANT_NAME}在此浏览器中的形象。</p>
          {artworkFailed && <div className="artwork-recovery">
            <span role="status">部分外观图片未能加载。</span>
            <button ref={retryButton} className="settings-text-button" onClick={retryArtwork}>重试图片</button>
          </div>}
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

      <section className="settings-section settings-privacy" aria-labelledby="settings-privacy">
        <h2 id="settings-privacy"><ShieldCheck aria-hidden="true"/>对话隐私</h2>
        <p>云端授权按对话管理。授权后才会发送消息、工具结果、已保存的申请偏好及已选择的申请任务信息。文档原件保留在本机。</p>
        {w.chatId && (w.assistantMayHaveConsent || (chatRoute && chatRoute !== 'fixture')) ? <div className="privacy-permission">
          <div>
            <span>当前对话：{w.assistantConsentRecorded ? '已允许云端处理' : w.assistantMayHaveConsent ? '正在核实授权状态' : '尚未允许云端处理'}</span>
            {w.assistantConsentNeedsReview && <p className="privacy-note">继续发送前需再次确认授权。</p>}
          </div>
          {w.assistantMayHaveConsent && <button className="outline-button" onClick={() => void w.consent(false)}>撤销此对话授权</button>}
        </div> : <p className="privacy-note">{(w.chat?.route ?? w.aiSettings?.route ?? w.connection?.route) === 'fixture' ? '离线样例在本机运行。' : '打开一段对话后可管理授权。'}</p>}
      </section>

      <section className="settings-section settings-layout" aria-labelledby="settings-layout">
        <h2 id="settings-layout"><LayoutPanelLeft aria-hidden="true"/>布局</h2>
        <label className="setting-toggle">
          <span><strong>助手出场动画</strong><small>遵循系统的减少动态效果设置。</small></span>
          <input type="checkbox" checked={motion} onChange={event => onMotionChange(event.target.checked)}/>
        </label>
        <div className="layout-reset"><span>侧栏和助手的默认宽度</span><button className="outline-button" onClick={onResetLayout}>恢复默认布局</button></div>
      </section>
    </div>
  </div>
}
