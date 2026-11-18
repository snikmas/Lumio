'use client'

import {useState, type KeyboardEvent} from 'react'
import {ArrowRight, ClipboardList, Compass, Files, GraduationCap} from 'lucide-react'
import type {Workspace} from '@/lib/use-workspace'
import type {OpenApplication, WorkspacePage} from '@/lib/use-workspace-navigation'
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
  const content: Record<Stage, {question: string; answer: string; context?: string; label: string; open: () => void}> = {
    direction: {
      question: '还没定学校，资料从哪里填起？',
      answer: '先填现在就读或毕业的学校和专业。比如从软件工程本科申请计算机硕士，可以把「已学专业」和「意向专业」分开填。目的地可以多选，入学时间拿不准就选「尚未确定」。',
      label: '填写申请意向',
      open: () => onNavigate('我的资料'),
    },
    programme: {
      question: '同名的硕士项目，怎么选？',
      answer: '在「探索」里按目的地和学位筛选，打开大学的项目目录。想走研究方向，重点看有没有论文或导师要求；想直接就业，可以先看课程和实习安排。把感兴趣的项目放进收藏，再回来看。',
      label: '去探索大学',
      open: () => onNavigate('探索'),
    },
    requirements: {
      question: '学校官网上有好几个截止日期，该看哪个？',
      answer: '先确认项目名称、入学季，以及页面是否单列国际学生的日期。申请和奖学金可能分开截止。已建立申请的项目，可以在计划里继续核对。',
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
      question: '两所学校都要成绩单，需要上传两遍吗？',
      answer: '同一份原件在文档库上传一次，再分别关联到两份申请。先看各校是否要求英文版、盖章件或指定格式；材料要求不同，就保留各自需要的版本。',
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
    <header className="page-heading"><h1>指南与帮助</h1></header>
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
    {stages.map(({id}) => {
      const item = content[id]
      return <section
        key={id}
        id={`guide-panel-${id}`}
        className={styles.panel}
        role="tabpanel"
        aria-labelledby={`guide-stage-${id}`}
        hidden={activeStage !== id}
      >
        <h2>{item.question}</h2>
        <p>{item.answer}</p>
        {item.context && <p className={styles.context}>{item.context}</p>}
        <button type="button" className="primary-button" onClick={item.open}>{item.label}<ArrowRight size={16} aria-hidden="true" /></button>
      </section>
    })}
  </div>
}
