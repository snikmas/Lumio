'use client'

import {useRef, useState} from 'react'
import {ArrowRight, Copy, Search} from 'lucide-react'
import {currentLanguage} from '@/lib/language'
import {guideChapters, matchesChapter, type ChapterId} from './guide-chapters'
import styles from './pen-workspace.module.css'

type Topic = {id: ChapterId | 'agent'; title: string; body: string}

type Feedback = {category: number; message: string}

export default function PenHelp({feedback, onFeedback, onGuide, onSettings}: {
  feedback: Feedback
  onFeedback: (draft: Feedback) => void
  onGuide: (chapter: ChapterId) => void
  onSettings: () => void
}) {
  const language = currentLanguage()
  const en = language === 'en'
  const [query, setQuery] = useState('')
  const {category, message} = feedback
  const [notice, setNotice] = useState<'copied' | 'manual' | null>(null)
  const messageRef = useRef<HTMLTextAreaElement>(null)
  const chapters = guideChapters(language)
  const topics: Topic[] = en ? [
    {id:'direction', title:'Build your profile', body:'Confirm your background and manage supporting documents.'},
    {id:'programme', title:'Find the right course', body:'Explore universities and check individual course requirements.'},
    {id:'writing', title:'Write a statement', body:'Check the prompt, save revisions and export a draft.'},
    {id:'funding', title:'Plan your funding', body:'Check scholarship eligibility and compare costs.'},
    {id:'after', title:'Save your next step', body:'Track requests, replies and deadlines after applying.'},
    {id:'agent', title:'Work with Wren', body:'Open agent preferences to choose a model and review chat consent.'},
  ] : [
    {id:'direction', title:'完善个人资料', body:'核实个人背景，整理申请材料。'},
    {id:'programme', title:'找到合适的项目', body:'探索大学并逐一核对项目要求。'},
    {id:'writing', title:'撰写申请文书', body:'核实题目，保存修订版本并导出草稿。'},
    {id:'funding', title:'规划留学资金', body:'核实奖学金申请资格，比较各项费用。'},
    {id:'after', title:'记录下一步任务', body:'申请后跟踪补件请求、院校回复和截止日期。'},
    {id:'agent', title:'使用小渡助手', body:'打开助手偏好设置，选择模型并查看对话授权。'},
  ]
  const categories = en ? ['Something is not working', 'Design feedback', 'Feature idea', 'Other']
    : ['功能异常', '设计反馈', '功能建议', '其他']
  const filtered = topics.filter(({id, title, body}) => {
    const chapter = chapters.find(item => item.id === id)
    return (title+' '+body).toLowerCase().includes(query.trim().toLowerCase())
      || (chapter && matchesChapter(chapter, query))
  })

  function manualCopy() {
    setNotice('manual')
    messageRef.current?.focus()
    messageRef.current?.select()
  }

  async function copy() {
    if (!navigator.clipboard) return manualCopy()
    const heading = en ? 'Lumio feedback\nCategory: ' : '知渡反馈\n类别：'
    const text = heading + categories[category] + '\n\n' + message
    try {
      await navigator.clipboard.writeText(text)
      setNotice('copied')
    } catch (error) {
      if (!(error instanceof DOMException && ['NotAllowedError','SecurityError','AbortError'].includes(error.name))) throw error
      manualCopy()
    }
  }

  const searchLabel = en ? 'Search help articles' : '搜索帮助文章'
  return <section className={styles.helpPage}>
    <header>
      <h1>{en?'How can we help?':'需要什么帮助？'}</h1>
      <p>{en?'Search the application guide or prepare feedback to share yourself.':'搜索申请指南，或整理反馈并自行分享。'}</p>
      <label>
        <Search size={18} aria-hidden="true"/>
        <span className="sr-only">{searchLabel}</span>
        <input type="search" value={query} onChange={event=>setQuery(event.target.value)} placeholder={searchLabel}/>
      </label>
    </header>
    <div className={styles.helpColumns}>
      <section>
        <h2>{en?'Start here':'常见问题'}</h2>
        {filtered.map(({id,title,body})=><button key={id} onClick={()=>id==='agent'?onSettings():onGuide(id)}>
          <div><h3>{title}</h3><p>{body}</p></div>
          <ArrowRight size={18} aria-hidden="true"/>
        </button>)}
        {!filtered.length&&<p role="status">{en?'No matching articles. Try “profile”, “course” or “Wren”.':'没有匹配的文章。试试“资料”“项目”或“小渡”。'}</p>}
      </section>
      <form onSubmit={event=>{event.preventDefault();void copy()}}>
        <h2>{en?'Help us make Lumio better':'帮助我们改进知渡'}</h2>
        <p>{en?'Describe what happened and what you expected. Leave private information out.':'请描述实际情况和预期结果，避免填写隐私信息。'}</p>
        <label>{en?'Category':'类别'}
          <select value={category} onChange={event=>{onFeedback({message, category:event.target.selectedIndex});setNotice(null)}}>
            {categories.map((value,index)=><option key={value} value={index}>{value}</option>)}
          </select>
        </label>
        <label>{en?'Your message':'反馈内容'}
          <textarea required ref={messageRef} value={message} onChange={event=>{onFeedback({category, message:event.target.value});setNotice(null)}} rows={7}
            placeholder={en?'What would you like us to know?':'请填写你的反馈'}/>
        </label>
        <p>{en?'Feedback is copied only. Your draft stays here until you reload or close this tab.':'此表单只会复制反馈。刷新或关闭此标签页后，反馈草稿会清空。'}</p>
        <button className="primary-button" disabled={!message.trim()}><Copy size={15} aria-hidden="true"/>{en?'Copy feedback':'复制反馈'}</button>
        {notice&&<p role="status">{notice==='copied'
          ? en?'Feedback copied. Nothing has been sent.':'反馈已复制，尚未发送。'
          : en?'Could not copy automatically. Copy the selected message manually.':'无法自动复制。请手动复制已选中的内容。'}</p>}
      </form>
    </div>
  </section>
}
