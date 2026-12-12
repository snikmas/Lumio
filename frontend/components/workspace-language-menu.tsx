import {Globe} from 'lucide-react'
import {useEffect, useId, useRef, useState} from 'react'
import {t, type Language} from '../lib/language'

const languages = [
  {id: 'en', label: 'English'},
  {id: 'zh-CN', label: '中文'},
] as const

export default function WorkspaceLanguageMenu({language, onChange, compact=false}: {
  compact?: boolean
  language: Language
  onChange: (language: Language) => void
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const label = t('显示语言')

  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus()
  }, [open])

  function close() {
    setOpen(false)
    trigger.current?.focus()
  }

  return <div className="workspace-language" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
  }} onKeyDown={event => {
    if (open && event.key === 'Escape') {
      event.preventDefault()
      close()
    }
  }}>
    <button ref={trigger} type="button" className="language-switch" title={label} aria-label={label}
      aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
      onClick={() => {
        if (open) close()
        else setOpen(true)
      }} onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          if (open) menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus()
          else setOpen(true)
        }
      }}>
      {compact ? (language==='en'?'EN':'中文') : <Globe size={18} aria-hidden="true"/>}
    </button>
    {open && <div ref={menu} id={menuId} className="workspace-language-options"
      role="menu" aria-label={label} onKeyDown={event => {
        const items = event.currentTarget.querySelectorAll<HTMLButtonElement>('button')
        switch (event.key) {
          case 'Home':
            items[0]?.focus()
            break
          case 'End':
            items[items.length - 1]?.focus()
            break
          case 'ArrowDown':
          case 'ArrowUp':
            // With two choices either arrow moves to the other choice.
            items[event.target === items[0] ? 1 : 0]?.focus()
            break
          case 'Tab':
            requestAnimationFrame(() => setOpen(false))
            return
          default:
            return
        }
        event.preventDefault()
      }}>
      {languages.map(option => <button key={option.id} type="button" role="menuitemradio"
        tabIndex={-1} aria-checked={language === option.id} lang={option.id}
        onClick={() => {
          onChange(option.id)
          close()
        }}>{option.label}</button>)}
    </div>}
  </div>
}
