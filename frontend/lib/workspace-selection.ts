export function restoredSelection(key: string) {
  try {
    const id = sessionStorage.getItem(key)
    if (!id || /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id)) return id
    sessionStorage.removeItem(key)
  } catch { /* Browser storage may be disabled; server records remain available. */ }
  return null
}
