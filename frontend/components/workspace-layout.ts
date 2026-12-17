'use client'

import {useEffect, useLayoutEffect, useState} from 'react'

const STORAGE = 'jingdong-workspace-layout-v3'
const LEGACY_STORAGE = 'jingdong-workspace-layout-v2'
type LayoutPreferences = {assistant:number;navigation:number;motion:boolean;compactNavigation:boolean;assistantOpen:boolean}
export const ASSISTANT_DEFAULT_WIDTH = 298
export const ASSISTANT_MIN_WIDTH = 260
const DEFAULTS:LayoutPreferences = {assistant:ASSISTANT_DEFAULT_WIDTH,navigation:178,motion:false,compactNavigation:false,assistantOpen:true}
const clamp = (value:number, minimum:number, maximum:number) => Math.max(minimum, Math.min(maximum, value))

export type AssistantLayout = {
  width:number
  compact:boolean
  resizable:boolean
  maxWidth:number
  setWidth:(width:number)=>void
}

export function restoreWorkspaceLayoutPreferences(raw:string|null):LayoutPreferences {
  const saved:unknown=JSON.parse(raw??'null')
  if(!saved||typeof saved!=='object'||Array.isArray(saved))return DEFAULTS
  const values=saved as Record<string,unknown>
  return {
    assistant:typeof values.assistant==='number'&&Number.isFinite(values.assistant)?clamp(values.assistant,ASSISTANT_MIN_WIDTH,620):DEFAULTS.assistant,
    navigation:typeof values.navigation==='number'&&Number.isFinite(values.navigation)?clamp(values.navigation,152,300):DEFAULTS.navigation,
    motion:values.motion===true,
    compactNavigation:typeof values.compactNavigation==='boolean'?values.compactNavigation:DEFAULTS.compactNavigation,
    assistantOpen:typeof values.assistantOpen==='boolean'?values.assistantOpen:DEFAULTS.assistantOpen,
  }
}

export function workspaceLayoutGeometry(viewport:number,preferences:Pick<LayoutPreferences,'assistant'|'navigation'|'compactNavigation'>) {
  const drawer=viewport<=960
  const sidebarWidth=drawer||preferences.compactNavigation?0:preferences.navigation
  const maxAssistant=Math.max(ASSISTANT_MIN_WIDTH,Math.min(620,drawer?viewport-40:viewport-sidebarWidth-420))
  return {drawer,sidebarWidth,maxAssistant,assistantWidth:viewport<=700?viewport:clamp(preferences.assistant,ASSISTANT_MIN_WIDTH,maxAssistant)}
}

export function useWorkspaceLayout() {
  const [viewport, setViewport] = useState(0)
  const [ready, setReady] = useState(false)
  const [preferences, setPreferences] = useState(DEFAULTS)
  const [storageUnavailable, setStorageUnavailable] = useState(false)
  useLayoutEffect(() => {
    try {
      const saved=localStorage.getItem(STORAGE)
      const legacy=saved===null?restoreWorkspaceLayoutPreferences(localStorage.getItem(LEGACY_STORAGE)):null
      setPreferences(saved===null?{...DEFAULTS,motion:legacy?.motion??false}:restoreWorkspaceLayoutPreferences(saved))
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof DOMException)) throw error
      setStorageUnavailable(true)
    }
    setReady(true)
    const resize = () => setViewport(window.innerWidth)
    resize(); window.addEventListener('resize',resize)
    return () => window.removeEventListener('resize',resize)
  },[])
  function update(patch:Partial<LayoutPreferences>) {
    setPreferences(current => ({...current,...patch}))
  }
  useEffect(() => {
    if (!ready) return
    try { localStorage.setItem(STORAGE, JSON.stringify(preferences)); setStorageUnavailable(false) }
    catch (error) {
      if (!(error instanceof DOMException)) throw error
      setStorageUnavailable(true)
    }
  }, [preferences, ready])
  const {drawer,sidebarWidth,maxAssistant,assistantWidth}=workspaceLayoutGeometry(viewport,preferences)
  const assistant:AssistantLayout={width:assistantWidth,compact:drawer,resizable:viewport>700,maxWidth:maxAssistant,
    setWidth:(width:number)=>update({assistant:clamp(width,ASSISTANT_MIN_WIDTH,maxAssistant)})}
  return {
    ready,tablet:drawer,sidebarWidth,storageUnavailable,assistant,
    assistantOpen:preferences.assistantOpen,setAssistantOpen:(assistantOpen:boolean)=>update({assistantOpen}),
    navigation:{width:preferences.navigation,minWidth:152,maxWidth:300,setWidth:(width:number)=>update({navigation:clamp(width,152,300)})},
    compactNavigation:preferences.compactNavigation,toggleNavigation:()=>update({compactNavigation:!preferences.compactNavigation}),
    motion:preferences.motion,setMotion:(motion:boolean)=>update({motion}),
    reset:()=>update({assistant:DEFAULTS.assistant,navigation:DEFAULTS.navigation,compactNavigation:false,assistantOpen:true}),
  }
}
