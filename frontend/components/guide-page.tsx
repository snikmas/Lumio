'use client'

import {t} from '../lib/language'
import {intakeLabel} from '../lib/catalogue-display'
import {useAcademicLabel} from '@/lib/academic-names'
import {useEffect, useState, type KeyboardEvent} from 'react'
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
  const label = useAcademicLabel()
  const [article,setArticle]=useState(false)
  const [query,setQuery]=useState('')
  const [chosenStage, setChosenStage] = useState<Stage | null>(null)
  useEffect(() => {
    try {
      const previous = sessionStorage.getItem('lumio-guide-stage')
      setChosenStage(stages.find(stage => stage.id === previous)?.id ?? null)
    } catch { /* Help also works with browser storage disabled. */ }
  }, [])
  function selectStage(stage: Stage) {
    setArticle(true)
    setChosenStage(stage)
    try { sessionStorage.setItem('lumio-guide-stage', stage) } catch {}
  }
  const {applications, applicationId, documents} = workspace
  const application = applications.find(item => item.application_id === applicationId)
    ?? (applications.length === 1 ? applications[0] : undefined)
  const activeStage = chosenStage ?? (applications.length ? 'requirements' : 'direction')
  const target = application?.draft.target
  const content: Record<Stage, {question: string; answer: string; context?: string; label: string; open: () => void}> = {
    direction: {
      question: t("还没定学校，资料从哪里填起？"),
      answer: t("先填现在就读或毕业的学校和专业。比如从软件工程本科申请计算机硕士，可以把「原专业」和「意向专业」分开填。目的地可以多选，入学时间拿不准就选「尚未确定」。"),
      label: t("填写申请意向"),
      open: () => onNavigate('我的资料'),
    },
    programme: {
      question: t("同一方向的项目，怎么比较？"),
      answer: t("在「探索」里按目的地和学位筛选。本科先对照入学资格和课程，硕士可以比较课程、论文和实习安排，博士先看导师方向、研究条件和资助期限。把想进一步了解的项目加入收藏，即可并排比较。"),
      label: t("去探索大学"),
      open: () => onNavigate('探索'),
    },
    requirements: {
      question: t("学校官网上有好几个截止日期，该看哪个？"),
      answer: t("先确认项目名称、入学季，以及页面是否单列国际学生的日期。申请和奖学金可能分开截止。已建立申请的项目，可以在计划里继续核对。"),
      context: target
        ? [label(target.institution), label(target.programme), intakeLabel(target.intake)].filter(Boolean).join(' · ')
        : applications.length > 0 ? t("在计划中选择要继续核对的申请。") : undefined,
      label: applications.length ? t("查看申请计划") : t("查找项目要求"),
      open: () => {
        if (applications.length) onOpenApplication('plan', application?.application_id)
        else onNavigate('探索')
      },
    },
    materials: {
      question: t("两所学校都要成绩单，需要上传两遍吗？"),
      answer: t("先保存两份申请。在「文档」上传一次成绩单，然后选择「关联到申请」，分别确认这两份申请。先核对各校的语言、盖章和格式要求；需要不同版本时，分别上传。"),
      context: documents.length ? t("文档库有 {0} 份本地文件。", documents.length) : undefined,
      label: t("打开文档库"),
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
    selectStage(stages[next].id)
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
  }

  return <div className={`page-content ${styles.guide}`}>
    <nav className={styles.guideNav}><button onClick={()=>setArticle(false)} aria-current={!article?'page':undefined}>All chapters</button><button onClick={()=>{setArticle(true)}} aria-current={article?'page':undefined}>Reading</button></nav><header className="page-heading"><div><h1>{article?'Your application guide':'A clearer path, one chapter at a time.'}</h1><p>Practical steps for your next chapter.</p></div></header>
    {!article&&<><label className={styles.search}>Find a chapter<input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search the guide"/></label><div className={styles.chapters}>{stages.filter(s=>(t(s.title)+' '+content[s.id].question).toLowerCase().includes(query.toLowerCase())).map(({id,title,icon:Icon},i)=><button key={id} onClick={()=>selectStage(id)}><span className={styles.chapterNumber}>{String(i+1).padStart(2,'0')}</span><div><small>CHAPTER {i+1}</small><h2>{t(title)}</h2><p>{content[id].question}</p></div><Icon size={26}/><ArrowRight size={20}/></button>)}</div></>}
    <div className={styles.articleLayout} hidden={!article}>
    <div className={styles.stages} role="tablist" aria-label={t("申请阶段")}>
      {stages.map(({id, title, icon: Icon}, index) => <button
        key={id}
        id={`guide-stage-${id}`}
        type="button"
        role="tab"
        aria-selected={activeStage === id}
        aria-controls={`guide-panel-${id}`}
        tabIndex={activeStage === id ? 0 : -1}
        onClick={() => selectStage(id)}
        onKeyDown={event => moveStage(event, index)}
      >
        <Icon size={21} aria-hidden="true" />
        {t(title)}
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
    <section className={styles.help} aria-label={t("常见操作")}>
      <h2>{t("常见操作")}</h2>
      <details><summary>{t("如何判断自己是否符合要求？")}</summary><p>{t("打开项目的官方来源，逐项核对学历、成绩、语言和材料要求。申请条件可能因入学季和申请人类别而异。两个来源不一致时，先保留待核对状态，再向招生办公室确认。")}</p></details>
      <details><summary>{t("收藏项目后，怎样建立申请？")}</summary><p>{t("在收藏中打开项目，开始准备并核对要求，再确认保存申请。收藏只留下候选项目，保存申请后才能关联材料和核对截止时间。")}</p></details>
      <details><summary>{t("研究中断后，如何继续？")}</summary><p>{t("在「探索」打开原来的研究任务，查看已完成的部分和中断原因。核对官方项目链接后，再按任务里提供的操作继续。")}</p></details>
      <details><summary>{t("小渡能看到我的哪些资料？")}</summary><p>{t("上传的原件保存在本机。使用云端模型前，请在当前对话查看授权说明和会发送的内容。可在设置中撤销该对话的授权。")}</p></details>
    </section>
  </div>
}
