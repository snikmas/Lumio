import {t} from './language'
import type {ProfileFields} from './profile-editor'

/**
 * The parts of a confirmed profile that can steer the catalogue without guessing.
 * Everything here comes from a recorded field; nothing is inferred from prose
 * except the Chinese-taught preference, which the applicant states explicitly.
 */
export type ProfileIntent = {
  degree: 'bachelor' | 'master' | 'phd' | null
  country: string | null
  destinationLabel: string | null
  chineseTaught: boolean
  budget: {amount: number; currency: string; period: string} | null
  intakeYear: number | null
}

const countryNames: Record<string, string> = {
  CN: 'China', GB: 'United Kingdom', US: 'United States', HK: 'Hong Kong',
  SG: 'Singapore', JP: 'Japan', AU: 'Australia', NZ: 'New Zealand',
  CA: 'Canada', IE: 'Ireland', NL: 'Netherlands', DE: 'Germany',
  CH: 'Switzerland', IT: 'Italy', SE: 'Sweden', FI: 'Finland',
}

const chineseTaught = /chinese[\s-]taught|taught in chinese|中文授课|汉语授课|中文教学/i

export function profileIntent(fields: ProfileFields | null | undefined): ProfileIntent | null {
  if (!fields) return null
  const choice = fields.destination_choices?.[0]
  const code = choice?.code?.toUpperCase()
  const label = choice?.label ?? fields.destinations?.[0] ?? null
  const country = (code && countryNames[code]) || (label ? t(label) : null)
  const budget = fields.budget && Number(fields.budget.amount) > 0
    ? {amount: Number(fields.budget.amount), currency: fields.budget.currency, period: fields.budget.period}
    : null
  const intakeYear = fields.intake_choice?.year ?? null
  const prose = `${fields.study_preferences || ''} ${fields.subject_goal || ''}`
  return {
    degree: fields.degree_goal && ['bachelor', 'master', 'phd'].includes(fields.degree_goal) ? fields.degree_goal : null,
    country,
    destinationLabel: label,
    chineseTaught: Boolean(country === 'China' && chineseTaught.test(prose)),
    budget,
    intakeYear,
  }
}

export const postgradTitle = /\b(master|master's|msc|mba|mres|mphil|phd|doctor|doctoral|postgraduate|graduate)\b/i
export const undergradTitle = /\b(bachelor|bachelor's|undergraduate|bsc|beng|ba|hons)\b/i

/** A title can rule an award out; absence of a level word is not proof of eligibility. */
export function awardLevel(title: string): 'bachelor' | 'postgraduate' | null {
  if (postgradTitle.test(title)) return 'postgraduate'
  if (undergradTitle.test(title)) return 'bachelor'
  return null
}
