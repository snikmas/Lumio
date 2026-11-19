'use client'

import {useEffect, useState} from 'react'

const STORAGE = 'jingdong-workspace-layout-v2'
const DEFAULTS = {sidebar:224, assistant:380, collapsed:false, motion:false}
const clamp = (value:number, minimum:number, maximum:number) => Math.max(minimum, Math.min(maximum, value))

/** Both separators share the same central-space budget. Stored values are preferences,
 * while derived widths are clamped again whenever the viewport changes. */
export function useWorkspaceLayout(assistantOpen:boolean) {
  const [viewport, setViewport] = useState(0)
  const [preferences, setPreferences] = useState(DEFAULTS)
  const [storageUnavailable, setStorageUnavailable] = useState(false)
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE) || 'null')
      if (saved) setPreferences({sidebar:Number.isFinite(saved.sidebar)?clamp(saved.sidebar,192,300):224, assistant:Number.isFinite(saved.assistant)?clamp(saved.assistant,320,620):380, collapsed:saved.collapsed===true, motion:saved.motion===true})
    } catch { setStorageUnavailable(true) }
    const resize = () => setViewport(window.innerWidth)
    resize(); window.addEventListener('resize',resize)
    return () => window.removeEventListener('resize',resize)
  },[])
  function update(patch:Partial<typeof DEFAULTS>) {
    setPreferences(current => {
      const next = {...current,...patch}
      return next
    })
  }
  useEffect(() => {
    if (!viewport) return
    try { localStorage.setItem(STORAGE, JSON.stringify(preferences)); setStorageUnavailable(false) }
    catch { setStorageUnavailable(true) }
  }, [preferences, viewport])
  const mobile = viewport <= 855
  const automaticallyCollapsed = !mobile && assistantOpen && viewport < preferences.sidebar + 560 + 320 + 72
  const collapsed = preferences.collapsed || automaticallyCollapsed
  const sidebarWidth = mobile ? 0 : collapsed ? 72 : preferences.sidebar
  const compact = viewport - sidebarWidth - 72 < 560 + 320
  const maxAssistant = Math.max(320,Math.min(620,viewport-sidebarWidth-560-72))
  const assistantWidth = clamp(preferences.assistant,320,maxAssistant)
  const maxSidebar = Math.max(192,Math.min(300,viewport-560-72-(assistantOpen&&!compact?assistantWidth:0)))
  return {
    mobile, collapsed, automaticallyCollapsed, sidebarWidth, sidebarPreference:preferences.sidebar, maxSidebar, storageUnavailable,
    setSidebarWidth:(width:number) => update({sidebar:clamp(width,192,maxSidebar)}),
    toggleSidebar:() => update({collapsed:!collapsed}),
    assistant:{width:assistantWidth,compact,maxWidth:maxAssistant,setWidth:(width:number) => update({assistant:clamp(width,320,maxAssistant)})},
    motion:preferences.motion,setMotion:(motion:boolean)=>update({motion}),reset:()=>update({sidebar:DEFAULTS.sidebar,assistant:DEFAULTS.assistant,collapsed:DEFAULTS.collapsed}),
  }
}
