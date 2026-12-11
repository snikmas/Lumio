export const recoveryStorageMessage = 'This browser cannot keep the recovery record. Enable site storage before sending this request.'

export function saveRecoveryMarker(key: string, value: object): boolean {
  try {
    sessionStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}
