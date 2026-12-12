// The workspace has no account name to read, so a name is only shown when the
// applicant has stored one. Server and first client render both use the empty
// default, and the stored value arrives after mount, so hydration stays stable.
export const defaultApplicantName = ''

const key = 'lumio-applicant-name'

export function applicantName(): string {
  try {
    const stored = window.localStorage.getItem(key)
    return stored?.trim() || ''
  } catch {
    return ''
  }
}

export function setApplicantName(name: string): void {
  try {
    const trimmed = name.trim()
    if (trimmed) window.localStorage.setItem(key, trimmed)
    else window.localStorage.removeItem(key)
  } catch {
    // A private-mode browser simply has no stored name.
  }
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || ''
}
