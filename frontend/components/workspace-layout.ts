'use client'

import {useEffect, useState} from 'react'

const STORAGE = 'jingdong-workspace-layout-v2'
type LayoutPreferences = {assistant:number;motion:boolean}
const DEFAULTS:LayoutPreferences = {assistant:336,motion:false}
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
  }
}

/** Desktop Wren stays alongside content; only the mobile sheet is modal. */
export function workspaceLayoutForViewport(viewport:number, preferredWidth:number) {
  const mobile=viewport<=700
  const sidebarWidth=mobile?0:viewport<=1140?76:92
  const maxWidth=Math.max(320,Math.min(620,viewport-sidebarWidth-440))
  return {mobile,sidebarWidth,compact:mobile,maxWidth,width:mobile?viewport:clamp(preferredWidth,320,maxWidth)}
}

/** Rail widths are fixed; only Wren width and motion are stored preferences. */
export function useWorkspaceLayout() {
  const [viewport, setViewport] = useState(0)
  const [preferences, setPreferences] = useState(DEFAULTS)
  const [storageUnavailable, setStorageUnavailable] = useState(false)
  useEffect(() => {
    try {
      setPreferences(restoreWorkspaceLayoutPreferences(localStorage.getItem(STORAGE)))
    } catch { setStorageUnavailable(true) }
    const resize = () => setViewport(window.innerWidth)
    resize(); window.addEventListener('resize',resize)
    return () => window.removeEventListener('resize',resize)
  },[])
  function update(patch:Partial<LayoutPreferences>) {
    setPreferences(current => {
      const assistant=patch.assistant??current.assistant
      const motion=patch.motion??current.motion
      return current.assistant===assistant&&current.motion===motion?current:{assistant,motion}
    })
  }
  useEffect(() => {
    if (!viewport) return
    try { localStorage.setItem(STORAGE, JSON.stringify(preferences)); setStorageUnavailable(false) }
    catch { setStorageUnavailable(true) }
  }, [preferences, viewport])
  const {mobile,sidebarWidth,compact,maxWidth:maxAssistant,width:assistantWidth}=workspaceLayoutForViewport(viewport,preferences.assistant)
  const assistant:AssistantLayout={width:assistantWidth,compact,resizable:!mobile,maxWidth:maxAssistant,
    setWidth:(width:number)=>update({assistant:clamp(width,320,maxAssistant)})}
  return {
    mobile,sidebarWidth,storageUnavailable,assistant,
    motion:preferences.motion,setMotion:(motion:boolean)=>update({motion}),reset:()=>update({assistant:DEFAULTS.assistant}),
  }
}
