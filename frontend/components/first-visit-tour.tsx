'use client'

import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {ArrowRight, X} from 'lucide-react'
import styles from './first-visit-tour.module.css'

const preference='lumio-quick-tour-dismissed'

function dismissed() {
  try {return window.localStorage.getItem(preference)==='yes'}
  catch(error) {if(!(error instanceof DOMException&&error.name==='SecurityError'))throw error;return false}
}
function remember() {
  try {window.localStorage.setItem(preference,'yes')}
  catch(error) {if(!(error instanceof DOMException&&['SecurityError','QuotaExceededError'].includes(error.name)))throw error}
}

export function useQuickTour(firstVisit:boolean,requested=false,onOpened?:()=>void) {
  const [visible,setVisible]=useState(false)
  const [revision,setRevision]=useState(0)
  function replay() {setRevision(value=>value+1);setVisible(true)}
  useEffect(()=>{
    if(firstVisit&&!dismissed())setVisible(true)
  },[firstVisit])
  useEffect(()=>{
    if(requested){replay();onOpened?.()}
  },[requested,onOpened])
  function dismiss(){setVisible(false);remember()}
  return {visible,revision,replay,dismiss}
}

export function QuickTour({english:en,onClose}:{english:boolean;onClose:()=>void}) {
  const [step,setStep]=useState(0)
  const heading=useRef<HTMLHeadingElement>(null)
  const previous=useRef(step)
  useLayoutEffect(()=>{
    if(previous.current!==step)heading.current?.focus()
    previous.current=step
  },[step])
  const pages=en?[
    {title:'Welcome to Lumio',body:'Start with a country, a subject or a university. Explore programmes and save the options you want to compare.'},
    {title:'A next step for each application',body:'Your roadmap brings the next useful action forward. Each admission and funding application keeps its own checklist and dates.'},
    {title:'You can ask Wren',body:'Ask for help choosing, checking a requirement or working on a draft. Your profile and documents are available when you need them. You review and approve outgoing applications and messages.'},
  ]:[
    {title:'欢迎来到知渡',body:'从一个国家、专业或大学开始。探索项目，收藏你想比较的选择。'},
    {title:'每份申请都有下一步',body:'路线图会优先展示当前有用的行动。每份入学和资助申请都保留自己的清单与日期。'},
    {title:'随时问问小渡',body:'让小渡帮你选择、核对要求或撰写文稿。需要时再填写资料、添加文档。发出的申请和消息都由你审阅批准。'},
  ]
  return <section className={styles.tour} aria-labelledby="quick-tour-title" onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();onClose()}}}>
    <div className={styles.picture} aria-hidden="true"><img src="/ember/window.webp" alt=""/></div>
    <div className={styles.copy}>
      <div className={styles.top}><span>{en?`Quick tour · ${step+1} of 3`:`快速导览 · ${step+1}/3`}</span><button className={styles.close} onClick={onClose} aria-label={en?'Close tour':'关闭导览'}><X size={17}/></button></div>
      <h2 ref={heading} id="quick-tour-title" tabIndex={-1}>{pages[step].title}</h2>
      <p>{pages[step].body}</p>
      <div className={styles.actions}>
        <button onClick={onClose}>{en?'Skip tour':'跳过导览'}</button>
        <div>{step>0&&<button onClick={()=>setStep(value=>value-1)}>{en?'Previous':'上一步'}</button>}
          <button className={styles.next} onClick={()=>step===2?onClose():setStep(value=>value+1)}>{step===2?(en?'Get started':'开始探索'):(en?'Next':'下一步')}<ArrowRight size={14} aria-hidden/></button>
        </div>
      </div>
    </div>
  </section>
}
