export const ASSISTANT_AVATARS = [
  {id: 'girl-02', label: '红发相机女孩', source: '/avatars/girl-02.png'},
  {id: 'girl-01', label: '眼镜书本女孩', source: '/avatars/girl-01-v2.webp'},
  {id: 'boy-01', label: '金发书本男孩', source: '/avatars/boy-01.png'},
  {id: 'boy-02', label: '速写本男孩', source: '/avatars/boy-02.webp'},
] as const

export type AssistantAvatar = typeof ASSISTANT_AVATARS[number]['id']
export type AssistantPose = 'portrait' | 'welcome' | 'working'
export const DEFAULT_AVATAR: AssistantAvatar = 'girl-02'

export function resolveAvatar(value: unknown): AssistantAvatar {
  return ASSISTANT_AVATARS.find(avatar => avatar.id === value)?.id ?? DEFAULT_AVATAR
}

export function avatarSource(avatar: AssistantAvatar, pose: AssistantPose): string {
  if (avatar === DEFAULT_AVATAR && pose !== 'welcome') return `/avatars/girl-02-${pose}.png`
  return (ASSISTANT_AVATARS.find(option => option.id === avatar) ?? ASSISTANT_AVATARS[0]).source
}
