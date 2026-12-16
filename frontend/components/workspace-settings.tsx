'use client'

import {useNotice} from "../lib/use-notice"
import {t,type Language} from '../lib/language'
import {useEffect, useRef, useState, type SyntheticEvent} from 'react'
import {ChevronDown, Cloud, Cpu, Laptop, LayoutPanelLeft, MessageSquare, RefreshCw, ShieldCheck} from 'lucide-react'
import './workspace-settings.css'
import type {Workspace} from '@/lib/use-workspace'
import {modelChoice, reasoningLabel} from '@/lib/workspace-api'
import {ASSISTANT_NAME} from '@/lib/branding'
import {ASSISTANT_AVATARS, DEFAULT_AVATAR} from '@/lib/assistant-avatars'
import type {useAssistantAppearance} from '@/lib/use-assistant-appearance'
import CompanionArt from './companion-art'
import {GmailSettings} from './gmail-pilot'

export default function WorkspaceSettings({appearance, workspace: w, motion, onMotionChange, onResetLayout, layoutStorageUnavailable = false, onDirtyChange, onOpenAssistant, section='general',language='en',onLanguageChange,timezone}: {
  language?:Language
  onLanguageChange?:(language:Language)=>void
  timezone?:string
  section?:'general'|'agent'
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
  const [savedNotice, setSavedNotice] = useNotice()
  const appearancePanel = useRef<HTMLElement>(null)
  const retryButton = useRef<HTMLButtonElement>(null)
  const [artworkFailed, setArtworkFailed] = useState(false)
  const editing = useRef(false)
  const currentChatId = useRef(w.chatId)
  currentChatId.current = w.chatId
  const [privacyReceipt, setPrivacyReceipt] = useState<{chatId: string; success: boolean} | null>(null)
  const [browserNotice, setBrowserNotice] = useNotice()
  const [chatCreationResult,setChatCreationResult]=useState<'created'|'rejected'|null>(null)
  useEffect(() => {
    // Polling may update the saved default while this form has an unsaved choice.
    if (!editing.current || selectedRoute === w.aiSettings?.route) {
      editing.current = false
      setSelectedRoute(w.aiSettings?.route ?? '')
    }
  }, [w.aiSettings?.version, w.aiSettings?.route, selectedRoute])

  const choices = w.aiSettings?.choices ?? []
  const selected = modelChoice(w.aiSettings, selectedRoute)
  const providers = [...new Map(choices.map(choice => [choice.provider, t(choice.provider_label)]))]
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
    editing.current = route !== w.aiSettings?.route
    setSelectedRoute(route)
    setSavedNotice('')
  }

  async function saveDefault() {
    if (!w.aiSettings || !selected?.selectable) return
    setSavedNotice('')
    if (await w.saveAiSettings(selected.route, w.aiSettings.version)) {
      editing.current = false
      setSavedNotice("默认模型已保存，仅用于新对话。")
    }
  }

  async function createDefaultChat() {
    setChatCreationResult(null)
    const created=await w.newChat()
    setChatCreationResult(created?'created':'rejected')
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

  const en = language === 'en'
  const agent = section === 'agent'
  return <div className="page-content settings-content" data-section={section}>
    <header className="campus-heading settings-heading">
      <h1>{agent ? en?'Agent preferences':'助手偏好' : en?'Settings':'设置'}</h1>
      <p>{agent
        ? en?'Choose a default model, manage chat privacy and personalise Wren.':'选择默认模型、管理对话隐私并设置小渡的形象。'
        : en?'Manage your local workspace, language and connections.':'管理本地工作区、界面语言和连接。'}</p>
    </header>
    {!agent && <>
      <details className="settings-integration">
        <summary>{en?'Gmail integration':'Gmail 集成'} <span>{en?'Inquiries, replies and connection settings':'咨询、回复和连接设置'}</span></summary>
        <GmailSettings/>
      </details>
      <div className="source-settings-form">
        <section>
          <h2>{en?'Workspace':'工作区'}</h2>
          <p>{en?'This installation uses a local workspace. Manage application details in Profile.':'你正在使用本地工作区。请在个人资料中管理申请信息。'}</p>
          <div className="source-setting-row">
            <div>
              <h3>{en?'Language':'界面语言'}</h3>
              <p>{en?'Changes the interface in this browser. Saved documents and drafts keep their original language.':'更改此浏览器中的界面语言。已保存的文件和草稿保留原文。'}</p>
            </div>
            <select aria-label={en?'Workspace language':'工作区语言'} value={language} disabled={!onLanguageChange}
              onChange={event=>onLanguageChange?.(event.target.value==='zh-CN'?'zh-CN':'en')}>
              <option value="en">English</option><option value="zh-CN">简体中文</option>
            </select>
          </div>
          <div className="source-setting-row">
            <div>
              <h3>{en?'Reminder time zone':'提醒时区'}</h3>
              <p>{en?'Change this in reminder settings. Check each official deadline in the institution’s time zone.':'可在提醒设置中更改。请按院校使用的时区核对官方截止时间。'}</p>
            </div>
            <span>{timezone || (en?'Not available':'暂无信息')}</span>
          </div>
        </section>
        <section>
          <h2>{en?'Privacy & data':'隐私与数据'}</h2>
          <p>{en?'Download individual files from Documents and saved drafts from Writing. Full workspace export is unavailable.':'可在材料库下载单个文件，在写作页导出已保存的草稿。暂不支持导出整个工作区。'}</p>
          <p>{en?'Uploaded originals, drafts, conversations and consent records remain in this local workspace. Stopping a review or removing a chat selection does not erase them. Full local removal is unavailable here; backups and providers may retain copies already made. This workspace has no hosted account to delete.':'上传原件、草稿、对话和授权记录保留在本机工作区。停止审阅或移除对话中的文件选择不会删除这些记录。此处暂不支持完整删除本地数据；备份和服务商可能保留已生成的副本。本工作区没有可注销的托管账户。'}</p>
        </section>
      </div>
    </>}
    {agent && <section className="source-settings-form source-conversation">
      <h2>{en?'Conversation':'对话'}</h2>
      <p>{en?'The default model applies to new conversations. Existing chats retain their model and consent.':'默认模型仅用于新对话。已有对话保留原模型和授权。'}</p>
      <p>{en?'Ask for a language or level of detail in your message. The workspace language controls the interface only.':'请在消息中说明希望使用的语言和详细程度。工作区语言只影响界面。'}</p>
    </section>}
    <div className="settings-grid">
      <section className="settings-section settings-models" aria-labelledby="settings-models">
        <div className="settings-title-row">
          <h2 id="settings-models" tabIndex={-1}>{t("模型与连接")}</h2>
          <button className="settings-text-button" onClick={refreshSettings} aria-label={t("刷新连接与记录")}><RefreshCw aria-hidden="true"/>{t("刷新连接")}</button>
        </div>
        {!w.aiSettings ? <p role="status">{w.error ? t("暂时无法读取模型设置。") : t("正在读取模型设置…")}</p> : <>
          <div className="settings-model-fields">
            <label htmlFor="ai-model">{t("新对话默认模型")}</label>
            <span className="settings-select"><select id="ai-model" aria-describedby="model-scope" value={selected?.route ?? ''} disabled={blocked || !choices.some(choice => choice.selectable)} onChange={event => chooseRoute(event.target.value)}>
              {!selected && <option value="" disabled>{t("请选择模型")}</option>}
              {providers.map(([provider, name]) => {
                const models = choices.filter(choice => choice.provider === provider && (choice.selectable || choice.route === selectedRoute))
                return models.length > 0 && <optgroup key={provider} label={name}>{models.map(choice =>
                  <option key={choice.route} value={choice.route} disabled={!choice.selectable}>
                    {t(choice.model_label)}{!choice.selectable && t("（当前不可用）")}
                  </option>)}</optgroup>
              })}
            </select><ChevronDown aria-hidden="true"/></span>
            <p id="model-scope" className="settings-help">{t("用于之后创建的对话。已有对话继续使用原模型。")}</p>
            {selected?.reasoning === 'high' && <p className="settings-model-meta">{t("推理强度 ·")} {reasoningLabel(selected.reasoning)}{t("（固定）")}</p>}
          </div>
          <div className="settings-save">
            <button className="primary-button" disabled={blocked || !selected?.selectable || !defaultChanged} onClick={() => void saveDefault()}>{t("保存默认模型")}</button>
            {defaultChanged && <button className="settings-text-button" disabled={blocked} onClick={() => w.aiSettings && chooseRoute(w.aiSettings.route)}>{t("放弃更改")}</button>}
            <span role="status">{savedNotice || (defaultChanged ? t("有未保存的更改") : selected?.selectable ? t("已是默认设置") : '')}</span>
          </div>
          <div className="provider-list" role="group" aria-labelledby="provider-list-title">
            <h3 id="provider-list-title">{t("模型提供方")}</h3>
            {providers.map(([provider, name]) => {
              const models = choices.filter(choice => choice.provider === provider)
              const available = models.some(choice => choice.selectable)
              const local = provider === 'fixture'
              const Icon = local ? Laptop : provider === 'chatgpt-subscription' ? Cloud : Cpu
              const mode = local ? t("本机运行") : provider === 'chatgpt-subscription' ? t("订阅账号 · Codex CLI") : t("API 服务")
              return <details key={provider} className="provider-connection">
                <summary>
                  <span className="provider-icon"><Icon aria-hidden="true"/></span>
                  <span className="provider-identity"><strong>{name}</strong><small>{mode}</small></span>
                  <span className="connection-state" data-available={available}>{available ? t("已配置") : t("未配置")}</span>
                  <ChevronDown className="provider-chevron" aria-hidden="true"/>
                </summary>
                <div className="provider-guidance">
                  <p>{models.map(choice => t(choice.model_label)).join(', ')}</p>
                  {[...new Set(models.map(choice => choice.reason))].map(reason => <p key={reason}>{t(reason)}</p>)}
                </div>
              </details>
            })}
          </div>
          {chatRoute && <div className="settings-chat" role="group" aria-labelledby="settings-current-chat">
            <div>
              <strong id="settings-current-chat"><MessageSquare aria-hidden="true"/>{t("当前对话")}</strong>
              <p>{currentChoice ? `${t(currentChoice.provider_label)} · ${t(currentChoice.model_label)}` : chatRoute}{currentChoice?.reasoning === 'high' && t(" · 推理强度高")}</p>
              {currentChoice && <details className="settings-details"><summary>{t("查看模型连接详情")}</summary><p>{chatRoute}</p></details>}
            </div>
            <button className="outline-button" disabled={!w.canCreateChat} onClick={() => void createDefaultChat()} aria-describedby={!w.canCreateChat?'settings-chat-recovery':undefined}>{t("使用默认模型新建对话")}</button>
          </div>}
          {chatRoute&&!w.canCreateChat&&<div id="settings-chat-recovery" className="connection-notice" role="status">
            <p>{!w.connection||Boolean(w.chatId&&!w.chat)
              ?language==='en'?'The current conversation must finish loading or be re-read before another conversation can be created.':'请等当前对话读取完成，或重新读取记录后，再新建对话。'
              :w.pendingTurn
              ?language==='en'?'This conversation has unfinished work. Open Wren to inspect retained records and explicitly stop the reply before starting a new conversation. Stopping does not undo completed changes.':'此对话还有未完成的工作。请打开助手检查已保留的记录，并明确停止回复后，再新建对话。停止不会撤销已完成的变更。'
              :language==='en'?'The current request or approval still needs checking. Open Wren and check retained records before creating another conversation. Do not repeat a request whose outcome is unconfirmed.':'当前请求或授权仍需核对。新建对话前，请打开助手检查已保留的记录。结果未确认时，不要重复请求。'}</p>
            <button className="outline-button" disabled={w.busy||w.chatControlBusy} onClick={()=>void w.checkAssistantRecords()}>{t("检查保留记录")}</button>
            {onOpenAssistant&&<button className="outline-button" onClick={onOpenAssistant}>{language==='en'?'Open Wren to resolve this':'打开助手处理此事项'}</button>}
          </div>}
          {chatCreationResult&&<div role="status" className="connection-notice">
            <p>{chatCreationResult==='created'
              ?language==='en'?'A new conversation was created with the saved default model. Its cloud approval is separate.':'已使用保存的默认模型新建对话。新对话需要独立的云端授权。'
              :language==='en'?'A new conversation was not opened. Check retained records in Wren before deciding whether to retry the same request.':'未打开新对话。请先在助手中检查已保留的记录，再决定是否重试同一请求。'}</p>
            {onOpenAssistant&&<button className="outline-button" onClick={onOpenAssistant}>{language==='en'?'Open Wren':'打开助手'}</button>}
          </div>}
        </>}
      </section>

      <section ref={appearancePanel} className="settings-section settings-appearance" aria-labelledby="settings-appearance"
        onLoadCapture={updateArtwork} onErrorCapture={updateArtwork}>
        <div className="avatar-studio">
          <img className="avatar-studio-backdrop" src="/illustrations/campus-autumn-background.webp" alt=""/>
          <div className="avatar-studio-copy">
            <h2 id="settings-appearance">{en?'Your companion':'你的助手'}</h2>
            <p>{t(ASSISTANT_NAME)}</p>
            <span>{en?avatar.labelEn:avatar.label}</span>
          </div>
          <CompanionArt avatar={appearance.avatar} variant="welcome" className="studio-character"/>
        </div>
        <fieldset className="avatar-picker" aria-describedby="avatar-description">
          <legend className="sr-only">{t("助手形象")}</legend>
          <p id="avatar-description">{t("选择{0}的形象。立即应用，仅保存在此浏览器。", t(ASSISTANT_NAME))}</p>
          {artworkFailed && <div className="artwork-recovery">
            <span role="status">{language === 'en' ? 'Some companion images could not load.' : '部分外观图片未能加载。'}</span>
            <button ref={retryButton} className="settings-text-button" onClick={retryArtwork}>{language === 'en' ? 'Retry images' : '重试图片'}</button>
          </div>}
          <div className="avatar-options">{ASSISTANT_AVATARS.map(option => <label className="avatar-option" key={option.id}>
            <input type="radio" name="assistant-avatar" value={option.id} checked={appearance.avatar === option.id} onChange={() => appearance.selectAvatar(option.id)}/>
            <CompanionArt avatar={option.id} className="avatar-choice-art"/>
            <span className="avatar-option-label">{option.id===DEFAULT_AVATAR?t(ASSISTANT_NAME):(en?option.labelEn:option.label)}</span>
            <span className="avatar-option-badges">{option.id === DEFAULT_AVATAR && <span className="avatar-default-badge">{t("默认")}</span>}{appearance.avatar === option.id && <span className="avatar-selected-badge">{t("已选择")}</span>}</span>
          </label>)}</div>
          <div className="avatar-preference-footer">
            {appearance.storageUnavailable && <p role="status">{t("浏览器无法保存外观偏好；当前选择仅在本页有效。")}</p>}
            <button className="outline-button" onClick={() => {appearance.selectAvatar(DEFAULT_AVATAR); setBrowserNotice("已恢复默认形象。")}}>{t("恢复默认形象")}</button>
          </div>
        </fieldset>
      </section>

      <section className="settings-section settings-privacy" aria-labelledby="settings-privacy">
        <h2 id="settings-privacy"><ShieldCheck aria-hidden="true"/>{t("对话隐私")}</h2>
        <p>{t("云端授权按对话管理。授权后才会发送消息、工具结果、已保存的申请偏好及已选择的申请任务信息。文档原件保留在本机。")}</p>
        {w.chatId && (w.assistantMayHaveConsent || (chatRoute && chatRoute !== 'fixture')) ? <div className="privacy-permission">
          <div>
            <strong>{w.chat?.title || w.chats.find(chat => chat.session_id === w.chatId)?.title || t("当前对话")}</strong>
            <span>{t("当前对话：")}{w.assistantConsentRecorded ? t("已允许云端处理") : w.assistantMayHaveConsent ? t("正在核实授权状态") : t("尚未允许云端处理")}</span>
            {w.assistantConsentNeedsReview && <p className="privacy-note">{t("继续发送前需再次确认授权。")}</p>}
          </div>
          {w.assistantMayHaveConsent && <button className="outline-button" disabled={w.chatControlBusy} onClick={() => void revokeConsent()}>{w.chatControlBusy ? t("正在撤销授权…") : privacyReceipt?.chatId === w.chatId && !privacyReceipt.success ? t("重试撤销此对话授权") : t("撤销此对话授权")}</button>}
          {onOpenAssistant && <button className="settings-text-button" onClick={onOpenAssistant}>{t("打开当前对话管理授权")}</button>}
          {privacyReceipt?.chatId === w.chatId && <p role="status" className={privacyReceipt.success ? 'privacy-receipt' : 'privacy-receipt privacy-error'}>{privacyReceipt.success ? t("已撤销此对话的云端授权。") : t("尚未确认撤销成功。当前对话已暂停发送；请重试撤销，或打开对话查看详情。")}</p>}
        </div> : <p className="privacy-note">{(w.chat?.route ?? w.aiSettings?.route ?? w.connection?.route) === 'fixture' ? t("离线样例在本机运行。") : t("打开一段对话后可管理授权。")}</p>}
        {!w.chatId && (w.aiSettings?.route ?? w.connection?.route) !== 'fixture' && onOpenAssistant && <button className="outline-button" onClick={onOpenAssistant}>{t("打开对话管理授权")}</button>}
      </section>

      <section className="settings-section settings-layout" aria-labelledby="settings-layout">
        <h2 id="settings-layout"><LayoutPanelLeft aria-hidden="true"/>{t("布局")}</h2>
        <p className="settings-help">{t("立即应用，仅保存在此浏览器。")}</p>
        <label className="setting-toggle">
          <span><strong>{t("助手出场动画")}</strong><small>{t("开启后播放出场动画；系统要求减少动态效果时仍关闭。")}</small></span>
          <input type="checkbox" checked={motion} onChange={event => onMotionChange(event.target.checked)}/>
        </label>
        <div className="layout-reset"><span>{t("恢复侧栏和助手面板的宽度")}</span><button className="outline-button" onClick={() => {onResetLayout(); setBrowserNotice("已恢复默认布局。")}}>{t("恢复默认布局")}</button></div>
        {layoutStorageUnavailable && <p role="status" className="settings-help">{t("浏览器无法保存布局偏好；当前设置仅在本页有效。")}</p>}
      </section>
    </div>
    {browserNotice && <p role="status" className="settings-browser-notice">{browserNotice}</p>}
  </div>
}
