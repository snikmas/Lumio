'use client'

import * as responses from './response-schemas'
import {currentLanguage} from './language'
import {createContext, useContext, useEffect, useMemo, useState, type ReactNode} from 'react'
import {api, json, type Connection} from './workspace-api'
import {catalogueText} from './catalogue-display'

type Display = {
  names?: Record<string, string>
  translated: ReadonlyMap<string, string>
  request?: (values: Set<string>) => void
}

const DisplayContext = createContext<Display>({translated: new Map()})

// Only the text requested by mounted display components enters this in-memory queue.
export function ChineseDisplayProvider({connection, children}: {connection: Connection | null; children: ReactNode}) {
  const [translated, setTranslated] = useState<ReadonlyMap<string, string>>(new Map())
  const queue = useMemo(() => {
    const pending = new Set<string>()
    const seen = new Set<string>()
    let running = false
    async function drain() {
      if (running) return
      running = true
      try {
        while (pending.size) {
          const batch: string[] = []
          let bytes = 32
          for (const value of pending) {
            const size = new TextEncoder().encode(JSON.stringify(value)).length + 1
            if (batch.length && (bytes + size > 126000 || batch.length === 8)) break
            batch.push(value)
            bytes += size
          }
          batch.forEach(value => pending.delete(value))
          try {
            const results = await api('/display/chinese', responses.ChineseDisplaySchema, json({texts: batch}))
            if (results.length === batch.length) setTranslated(previous => {
              const next = new Map(previous)
              batch.forEach((text, index) => next.set(text, results[index] || text))
              return next
            })
          } catch {
            // Keep the source readable; a later visit can retry after a lost connection.
            batch.forEach(value => seen.delete(value))
          }
        }
      } finally { running = false }
    }
    return (values: Set<string>) => {
      for (const value of values) if (!seen.has(value)) { seen.add(value); pending.add(value) }
      if (pending.size) queueMicrotask(drain)
    }
  }, [])
  return <DisplayContext.Provider value={{names: connection?.academic_names, translated, request: connection?.local_translation ? queue : undefined}}>{children}</DisplayContext.Provider>
}

function displayPieces(source: string) {
  if (source.length <= 12000) return [source]
  return source.match(/[\s\S]{1,12000}(?:\s|$)|[\s\S]{1,12000}/gu) || [source]
}

function isMachineTranslation(source: string, translations: ReadonlyMap<string, string>) {
  return displayPieces(source).some(piece => translations.has(piece) && translations.get(piece) !== piece)
}

export function useChineseText(markReference = true) {
  const {names, translated, request} = useContext(DisplayContext)
  const missing = new Set<string>()
  useEffect(() => { if (missing.size) request?.(missing) })
  function lookup(source: string): string {
    const known = names && Object.hasOwn(names, source) ? names[source] : catalogueText(source)
    if (known !== source) return known
    const cached = translated.get(source)
    if (cached !== undefined) return cached
    if (request && /[a-z]/.test(source)) missing.add(source)
    return source
  }
  return (source?: string | null): string => {
    if (!source || currentLanguage() === 'en') return source || ''
    // Fit long historical paragraphs into bounded API requests without dropping their tail.
    const result = displayPieces(source).map(lookup).join('')
    return markReference && isMachineTranslation(source, translated) ? result + '（参考译文）' : result
  }
}

export function ChineseText({value}: {value?: string | null}) {
  const display = useChineseText(false)
  const {translated} = useContext(DisplayContext)
  const [expanded, setExpanded] = useState(false)
  const label = display(value)
  if (!value || !isMachineTranslation(value, translated) || label === value) return label
  return <span>{label} <button type="button" className="translation-original" aria-expanded={expanded}
    onClick={() => setExpanded(!expanded)}>{expanded ? '收起原文' : '参考译文 · 查看原文'}</button>
    {expanded && <span lang="en"> {value}</span>}
  </span>
}
