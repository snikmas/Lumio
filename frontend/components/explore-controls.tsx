'use client'

import {currentLanguage} from '@/lib/language'

export function exploreText(english: string, chinese: string) {
  return currentLanguage() === 'en' ? english : chinese
}
