'use client'

import {useEffect, useState} from 'react'
import {DEFAULT_AVATAR, resolveAvatar, type AssistantAvatar} from './assistant-avatars'

const STORAGE_KEY = 'jingdong-assistant-avatar-v1'

/** Appearance is browser-local and deliberately independent of workspace actions. */
export function useAssistantAppearance() {
  const [avatar, setAvatar] = useState<AssistantAvatar>(DEFAULT_AVATAR)
  const [storageUnavailable, setStorageUnavailable] = useState(false)

  useEffect(() => {
    try {
      setAvatar(resolveAvatar(localStorage.getItem(STORAGE_KEY)))
    } catch {
      setStorageUnavailable(true)
    }
    const sync = (event: StorageEvent) => {
      try {
        if (event.storageArea === localStorage && (event.key === STORAGE_KEY || event.key === null)) {
          setAvatar(resolveAvatar(event.newValue))
        }
      } catch {
        setStorageUnavailable(true)
      }
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  function selectAvatar(value: AssistantAvatar) {
    const next = resolveAvatar(value)
    setAvatar(next)
    try {
      localStorage.setItem(STORAGE_KEY, next)
      setStorageUnavailable(false)
    } catch {
      setStorageUnavailable(true)
    }
  }

  return {avatar, selectAvatar, storageUnavailable}
}
