import {useState} from 'react'
import {t} from './language'

type Notice = string | {key: string; values: unknown[]}

// Keep the source message in state so a language change can re-render feedback
// without clearing pending operations, validation or unsaved edits.
export function useNotice() {
  const [notice, setNotice] = useState<Notice>('')
  return [typeof notice === 'string' ? t(notice) : t(notice.key, ...notice.values), setNotice] as const
}
