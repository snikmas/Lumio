import {currentLanguage} from './language.ts'

const labels: Record<string, readonly [string, string]> = {
  english: ['English', '英语'], chinese: ['Chinese', '中文'],
  french: ['French', '法语'], german: ['German', '德语'], japanese: ['Japanese', '日语'],
  italian: ['Italian', '意大利语'], swedish: ['Swedish', '瑞典语'], finnish: ['Finnish', '芬兰语'],
  dutch: ['Dutch', '荷兰语'], spanish: ['Spanish', '西班牙语'], portuguese: ['Portuguese', '葡萄牙语'],
}

export function teachingLanguageLabel(value: string): string {
  const normalized = value.trim().toLowerCase()
  const key = ['英文', '英语'].includes(normalized) ? 'english'
    : ['中文', '汉语'].includes(normalized) ? 'chinese' : normalized
  const translated = Object.hasOwn(labels, key) ? labels[key] : undefined
  return translated ? translated[currentLanguage() === 'en' ? 0 : 1] : value
}
