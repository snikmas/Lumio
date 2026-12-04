export type WritingBrief = {
  opportunity_id: string | null
  target_label: string
  kind: 'programme' | 'scholarship' | 'custom'
  prompt: string
  word_limit: number | null
  source_url: string
}
export type BriefForm = Omit<WritingBrief, 'word_limit'> & {word_limit: string}
export function briefForm(brief?: WritingBrief | null): BriefForm {
  return brief ? {...brief, word_limit: brief.word_limit === null ? '' : String(brief.word_limit)}
    : {opportunity_id: null, target_label: '', kind: 'custom', prompt: '', word_limit: '', source_url: ''}
}
export function sameBrief(form: BriefForm, saved?: WritingBrief | null) {
  const baseline = briefForm(saved)
  return (Object.keys(baseline) as (keyof BriefForm)[]).every(key => baseline[key] === form[key])
}
export function briefError(form: BriefForm): string | null {
  if (!form.target_label.trim() || form.target_label.length > 200) return 'Choose a course or award, or enter a custom target (up to 200 characters).'
  if (!form.prompt.trim() || form.prompt.length > 8000) return 'Enter the exact prompt (up to 8000 characters).'
  if (form.word_limit !== '' && (!/^[0-9]+$/.test(form.word_limit) || Number(form.word_limit) < 1 || Number(form.word_limit) > 20000)) return 'Enter a whole word limit from 1 to 20000, or leave it blank.'
  if (form.source_url) {
    try {
      const url = new URL(form.source_url)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || /[\s\\]/.test(form.source_url) || form.source_url.length > 2000) return 'Use an HTTP or HTTPS source URL without credentials.'
    } catch {return 'Enter a valid HTTP or HTTPS source URL.'}
  }
  return null
}
export function savedBrief(form: BriefForm): WritingBrief {
  return {...form, word_limit: form.word_limit === '' ? null : Number(form.word_limit)}
}
export function englishWordCount(text: string) {
  return (text.match(/(?<![\p{L}\p{N}_])[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*(?![\p{L}\p{N}_])/gu) ?? []).length
}
