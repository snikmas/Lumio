export const ASSISTANT_AVATARS = [
  {id: 'girl-02', label: '红发相机女孩'},
  {id: 'girl-01', label: '眼镜书本女孩'},
  {id: 'boy-01', label: '金发书本男孩'},
] as const

export type AssistantAvatar = typeof ASSISTANT_AVATARS[number]['id']
export type AssistantPose = 'portrait' | 'welcome' | 'working'
export const DEFAULT_AVATAR: AssistantAvatar = 'girl-02'

export function resolveAvatar(value: unknown): AssistantAvatar {
  return ASSISTANT_AVATARS.find(avatar => avatar.id === value)?.id ?? DEFAULT_AVATAR
}

export function avatarSource(avatar: AssistantAvatar, pose: AssistantPose): string {
  // Only the default character has separate portraits/poses. Other characters
  // retain their own supplied artwork in every identity surface.
  const variant = avatar === DEFAULT_AVATAR && pose !== 'welcome' ? `-${pose}` : ''
  return `/avatars/${avatar}${variant}.png`
}
