import {currentLanguage, type Language} from './language.ts'

export type PublicName = {
  name?: string
  name_en?: string | null
  name_zh?: string | null
  title?: string
  title_en?: string | null
  title_zh?: string | null
}

// Public labels are persisted display translations, never identity or official-name claims.
export function publicName(record: PublicName, language: Language = currentLanguage()): string {
  return (language === 'en' ? record.name_en || record.title_en : record.name_zh || record.title_zh)
    || originalName(record)
}

export function originalName(record: PublicName): string {
  return record.name ?? record.title ?? ''
}

export function publicNameSearch(record: PublicName): string {
  return [originalName(record), record.name_en, record.name_zh, record.title_en, record.title_zh]
    .filter(Boolean).join(' ').normalize('NFKC').toLowerCase()
}
