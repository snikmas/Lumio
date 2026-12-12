'use client'

import {useEffect, useState} from 'react'

const STORAGE = 'jingdong-workspace-layout-v2'
type LayoutPreferences = {assistant:number;motion:boolean;compactNavigation:boolean}
const DEFAULTS:LayoutPreferences = {assistant:360,motion:false,compactNavigation:true}
const clamp = (value:number, minimum:number, maximum:number) => Math.max(minimum, Math.min(maximum, value))

export type AssistantLayout = {
  width:number
  compact:boolean
  resizable:boolean
  maxWidth:number
  setWidth:(width:number)=>void
}

/** Read supported preferences from current or legacy fixed-rail layout storage. */
export function restoreWorkspaceLayoutPreferences(raw:string|null) {
  const saved:unknown=JSON.parse(raw??'null')
  if(!saved||typeof saved!=='object'||Array.isArray(saved))return DEFAULTS
  const values=saved as Record<string,unknown>
  return {
    assistant:typeof values.assistant==='number'&&Number.isFinite(values.assistant)?clamp(values.assistant,320,620):DEFAULTS.assistant,
    motion:values.motion===true,
    compactNavigation:typeof values.compactNavigation==='boolean'?values.compactNavigation:DEFAULTS.compactNavigation,
  }
}

export function useWorkspaceLayout() {
  const [viewport, setViewport] = useState(0)
  const [preferences, setPreferences] = useState(DEFAULTS)
  const [storageUnavailable, setStorageUnavailable] = useState(false)
  useEffect(() => {
    try {
      setPreferences(restoreWorkspaceLayoutPreferences(localStorage.getItem(STORAGE)))
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof DOMException)) throw error
      setStorageUnavailable(true)
    }
    const resize = () => setViewport(window.innerWidth)
    resize(); window.addEventListener('resize',resize)
    return () => window.removeEventListener('resize',resize)
  },[])
  function update(patch:Partial<LayoutPreferences>) {
    setPreferences(current => {
      const assistant=patch.assistant??current.assistant
      const motion=patch.motion??current.motion
      const compactNavigation=patch.compactNavigation??current.compactNavigation
      return current.assistant===assistant && current.motion===motion && current.compactNavigation===compactNavigation
        ? current : {assistant,motion,compactNavigation}
    })
  }
  useEffect(() => {
    if (!viewport) return
    try { localStorage.setItem(STORAGE, JSON.stringify(preferences)); setStorageUnavailable(false) }
    catch (error) {
      if (!(error instanceof DOMException)) throw error
      setStorageUnavailable(true)
    }
  }, [preferences, viewport])
  const mobile = viewport <= 700
  const compactNavigation = viewport > 900 && preferences.compactNavigation
  const sidebarWidth = mobile ? 0 : compactNavigation ? 88 : viewport <= 1100 ? 208 : 236
  const compact = viewport <= 1140
  const maxAssistant = Math.max(320, Math.min(620, compact ? viewport - 80 : viewport - sidebarWidth - 560))
  const assistantWidth = mobile ? viewport : clamp(preferences.assistant, 320, maxAssistant)
  const assistant:AssistantLayout={width:assistantWidth,compact,resizable:!mobile,maxWidth:maxAssistant,
    setWidth:(width:number)=>update({assistant:clamp(width,320,maxAssistant)})}
  return {
    tablet: viewport > 700 && viewport <= 900,sidebarWidth,storageUnavailable,assistant,
    compactNavigation,toggleNavigation:()=>update({compactNavigation:!preferences.compactNavigation}),
    motion:preferences.motion,setMotion:(motion:boolean)=>update({motion}),
    reset:()=>update({assistant:DEFAULTS.assistant,compactNavigation:DEFAULTS.compactNavigation}),
  }
}
