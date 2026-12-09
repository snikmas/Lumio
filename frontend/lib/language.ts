import english from './messages.en.json' with {type: 'json'}

export type Language = 'en' | 'zh-CN'
const dictionary: Readonly<Record<string, string>> = english

// Only use this lookup for application-owned copy. Interpolated values are
// inserted verbatim so names, quotations and applicant records keep their text.
export function currentLanguage(): Language {
  return typeof document !== 'undefined' && document.documentElement.lang === 'zh-CN' ? 'zh-CN' : 'en'
}

export function englishLabel(source: string) {
  return Object.hasOwn(dictionary, source) ? dictionary[source] : source
}

export function t(source: string, ...values: unknown[]): string {
  const format = currentLanguage() === 'en' ? englishLabel(source) : source
  return values.length ? format.replace(/\{(\d+)\}/g, (slot, index) =>
    index < values.length ? String(values[index]) : slot) : format
}

// Static option tables are shared by option lists and individual status lookups.
// Resolve their display values when read, keeping their keys stable on a switch.
export function localizedLabels<K extends string>(source: Record<K, string>): Record<K, string> {
  const labels = {...source}
  for (const key of Object.keys(source) as K[]) {
    Object.defineProperty(labels, key, {enumerable: true, get: () => t(source[key])})
  }
  return labels
}
