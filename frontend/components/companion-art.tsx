import {avatarSource, DEFAULT_AVATAR, type AssistantAvatar, type AssistantPose} from '@/lib/assistant-avatars'

// Decorative artwork: surrounding text and button labels identify the assistant.
export default function CompanionArt({variant = 'portrait', avatar = DEFAULT_AVATAR, className = ''}: {
  variant?: AssistantPose
  avatar?: AssistantAvatar
  className?: string
}) {
  const cropPortrait = variant === 'portrait' && avatar !== DEFAULT_AVATAR
  return <span className={`companion-art companion-art-${variant} ${cropPortrait ? 'companion-art-full-portrait' : ''} ${className}`} aria-hidden="true">
    <img src={avatarSource(avatar, variant)} alt="" draggable={false}/>
  </span>
}
