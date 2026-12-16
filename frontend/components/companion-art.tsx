import {createContext, useContext} from 'react'
import {avatarSource, avatarNeedsCrop, DEFAULT_AVATAR, type AssistantAvatar, type AssistantPose} from '@/lib/assistant-avatars'

export const CompanionAvatar = createContext<AssistantAvatar>(DEFAULT_AVATAR)

// Decorative artwork: surrounding text and button labels identify the assistant.
export default function CompanionArt({variant = 'portrait', avatar: selected, className = ''}: {
  variant?: AssistantPose
  avatar?: AssistantAvatar
  className?: string
}) {
  const current = useContext(CompanionAvatar)
  const avatar = selected ?? current
  const cropPortrait = variant === 'portrait' && avatarNeedsCrop(avatar)
  return <span className={`companion-art companion-art-${variant} ${cropPortrait ? 'companion-art-full-portrait' : ''} ${className}`} aria-hidden="true">
    <img src={avatarSource(avatar)} alt="" draggable={false}/>
  </span>
}
