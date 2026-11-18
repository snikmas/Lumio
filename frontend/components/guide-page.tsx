'use client'

import {useState, type KeyboardEvent} from 'react'
import {ArrowRight, ClipboardList, Compass, Files, GraduationCap} from 'lucide-react'
import type {Workspace} from '@/lib/use-workspace'
import type {OpenApplication, WorkspacePage} from '@/lib/use-workspace-navigation'
import {Heading} from './connected-workspace'
import styles from './guide-page.module.css'

const stages = [
  {id: 'direction', title: '找方向', icon: Compass},
  {id: 'programme', title: '选项目', icon: GraduationCap},
  {id: 'requirements', title: '查要求', icon: ClipboardList},
  {id: 'materials', title: '备材料', icon: Files},
] as const

type Stage = typeof stages[number]['id']

export default function GuidePage({workspace, onNavigate, onOpenApplication}: {
  workspace: Workspace
  onNavigate: (page: WorkspacePage) => void
  onOpenApplication: OpenApplication
}) {
  const [chosenStage, setChosenStage] = useState<Stage | null>(null)
  const {applications, applicationId, documents} = workspace
  const application = applications.find(item => item.application_id === applicationId)
    ?? (applications.length === 1 ? applications[0] : undefined)
  const activeStage = chosenStage ?? (applications.length ? 'requirements' : 'direction')
  const target = application?.draft.target
  const content: Record<Stage, {example: string; context?: string; label: string; open: () => void}> = {
    direction: {
      example: '比如想读计算机硕士，可以先在资料里填写目标学位和意向专业，再比较不同目的地。',
      label: '填写申请意向',
      open: () => onNavigate('我的资料'),
    },
    programme: {
      example: '比如先按学位和目的地缩小范围，收藏一个想了解的项目，再和另一个项目比较。',
      label: '去探索大学',
      open: () => onNavigate('探索'),
    },
    requirements: {
      example: '比如先核对目标入学季的语言要求和截止日期，并保留官方来源。',
      context: target
        ? [target.institution, target.programme, target.intake || '入学时间待确认'].filter(Boolean).join(' · ')
        : applications.length > 0 ? '在计划中选择要继续核对的申请。' : undefined,
      label: applications.length ? '查看下一步' : '查找项目要求',
      open: () => {
        if (applications.length) onOpenApplication('plan', application?.application_id)
        else onNavigate('探索')
      },
    },
    materials: {
      example: '比如先保存成绩单原件，再在文档库将它关联到需要这份材料的申请。',
      context: documents.length ? `文档库有 ${documents.length} 份本地文件。` : undefined,
      label: '打开文档库',
      open: () => onNavigate('文档'),
    },
  }

  function moveStage(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number
    switch (event.key) {
      case 'ArrowLeft': next = (index + stages.length - 1) % stages.length; break
      case 'ArrowRight': next = (index + 1) % stages.length; break
      case 'Home': next = 0; break
      case 'End': next = stages.length - 1; break
      default: return
    }
    event.preventDefault()
    setChosenStage(stages[next].id)
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
  }

  return <div className={`page-content ${styles.guide}`}>
    <Heading title="指南与帮助" description="选择你想做的一步，从那里开始。" />
    <div className={styles.stages} role="tablist" aria-label="申请阶段">
      {stages.map(({id, title, icon: Icon}, index) => <button
        key={id}
        id={`guide-stage-${id}`}
        type="button"
        role="tab"
        aria-selected={activeStage === id}
        aria-controls={`guide-panel-${id}`}
        tabIndex={activeStage === id ? 0 : -1}
        onClick={() => setChosenStage(id)}
        onKeyDown={event => moveStage(event, index)}
      >
        <Icon size={21} aria-hidden="true" />
        {title}
      </button>)}
    </div>
    {stages.map(({id, title}) => {
      const item = content[id]
      return <section
        key={id}
        id={`guide-panel-${id}`}
        className={styles.panel}
        role="tabpanel"
        aria-labelledby={`guide-stage-${id}`}
        hidden={activeStage !== id}
      >
        <h2>{title}</h2>
        <p>{item.example}</p>
        {item.context && <p className={styles.context}>{item.context}</p>}
        <button type="button" className="primary-button" onClick={item.open}>{item.label}<ArrowRight size={16} aria-hidden="true" /></button>
      </section>
    })}
  </div>
}
