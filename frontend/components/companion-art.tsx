import {avatarSource, DEFAULT_AVATAR, type AssistantAvatar, type AssistantPose} from '@/lib/assistant-avatars'

type CompanionArtwork = AssistantPose | 'girl-01' | 'boy-01'

// Decorative artwork: surrounding text and button labels identify the assistant.
export default function CompanionArt({variant = 'portrait', avatar = DEFAULT_AVATAR, className = ''}: {
  variant?: CompanionArtwork
  avatar?: AssistantAvatar
  className?: string
}) {
  const pose = variant === 'girl-01' || variant === 'boy-01' ? 'welcome' : variant
  const character = variant === 'girl-01' || variant === 'boy-01' ? variant : avatar
  const cropPortrait = pose === 'portrait' && character !== DEFAULT_AVATAR
  return <span className={`companion-art companion-art-${pose} ${cropPortrait ? 'companion-art-full-portrait' : ''} ${className}`} aria-hidden="true">
    <img src={avatarSource(character, pose)} alt="" draggable={false}/>
  </span>
}
