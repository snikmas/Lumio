const storageKey = 'lumio-home-welcome-retired'

export function isHomeWelcomeRetired() {
  try {return localStorage.getItem(storageKey) === 'true'} catch {return false}
}

export function retireHomeWelcome() {
  try {localStorage.setItem(storageKey, 'true')} catch {}
}
