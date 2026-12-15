'use client'

import {useState,type KeyboardEvent} from 'react'

type Props={width:number;minWidth:number;maxWidth:number;setWidth:(width:number)=>void;english:boolean}

export default function WorkspaceNavigationResize({width,minWidth,maxWidth,setWidth,english}:Props) {
  const [dragging,setDragging]=useState(false)
  function resizeFromKeyboard(event:KeyboardEvent<HTMLDivElement>) {
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return
    event.preventDefault()
    setWidth(event.key==='Home'?minWidth:event.key==='End'?maxWidth:width+(event.key==='ArrowRight'?12:-12))
  }
  return <div className={`navigation-resize-handle ${dragging?'is-resizing':''}`} role="separator"
    aria-label={english?'Resize navigation':'调整导航宽度'} aria-orientation="vertical" aria-controls="workspace-navigation"
    aria-valuemin={minWidth} aria-valuemax={maxWidth} aria-valuenow={width} tabIndex={0}
    onDoubleClick={()=>setWidth(178)} onKeyDown={resizeFromKeyboard}
    onPointerDown={event=>{if(event.button!==0)return;event.preventDefault();event.currentTarget.focus();event.currentTarget.setPointerCapture(event.pointerId);setDragging(true)}}
    onPointerMove={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))setWidth(event.clientX)}}
    onPointerUp={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);setDragging(false)}}
    onPointerCancel={()=>setDragging(false)} onLostPointerCapture={()=>setDragging(false)}/>
}
