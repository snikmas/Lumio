export const ASSISTANT_AVATARS = [
  {id: 'girl-02', label: '红发相机女孩', source: '/avatars/girl-02.png', labelEn: 'Red-haired girl with camera', format: 'portrait'},
  {id: 'girl-01', label: '眼镜书本女孩', source: '/avatars/girl-01-v2.webp', labelEn: 'Girl with glasses and book', format: 'character'},
  {id: 'boy-01', label: '金发书本男孩', source: '/avatars/boy-01.png', labelEn: 'Blond boy with book', format: 'character'},
  {id: 'boy-02', label: '速写本男孩', source: '/avatars/boy-02.webp', labelEn: 'Boy with sketchbook', format: 'character'},
  {id: 'lin', label: 'Lin 肖像', labelEn: 'Lin portrait', source: '/workspace/art/lin.webp', format: 'portrait'},
  {id: 'eli', label: 'Eli 肖像', labelEn: 'Eli portrait', source: '/workspace/art/eli.webp', format: 'portrait'},
  {id: 'noor', label: 'Noor 肖像', labelEn: 'Noor portrait', source: '/workspace/art/noor.webp', format: 'portrait'},
  {id: 'finn', label: 'Finn 肖像', labelEn: 'Finn portrait', source: '/workspace/art/finn.webp', format: 'portrait'},
] as const

export type AssistantAvatar = typeof ASSISTANT_AVATARS[number]['id']
export type AssistantPose = 'portrait' | 'welcome' | 'working'
export const DEFAULT_AVATAR: AssistantAvatar = 'girl-02'

export function resolveAvatar(value: unknown): AssistantAvatar {
  return ASSISTANT_AVATARS.find(avatar => avatar.id === value)?.id ?? DEFAULT_AVATAR
}

export function avatarSource(avatar: AssistantAvatar): string {
  if (avatar === DEFAULT_AVATAR) return '/workspace/art/scout.webp'
  return (ASSISTANT_AVATARS.find(option => option.id === avatar) ?? ASSISTANT_AVATARS[0]).source
}

export function avatarNeedsCrop(avatar: AssistantAvatar): boolean {
  return ASSISTANT_AVATARS.find(option => option.id === avatar)?.format === 'character'
}
