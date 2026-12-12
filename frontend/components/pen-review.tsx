'use client'

import * as responses from '@/lib/response-schemas'

import {useEffect,useState,useCallback,useRef,type KeyboardEvent} from 'react'
import {Activity,ArrowRight,History,UsersRound} from 'lucide-react'
import {currentLanguage} from '@/lib/language'
import {api} from '@/lib/workspace-api'
import {profileFactValues, type ProfileData} from '@/lib/profile-editor'
import {assessmentStatus} from './assessment-identity'
import {AssessmentPanel} from './assessment-panel'
import styles from './pen-review.module.css'
import CompanionArt from './companion-art'
import {StudioHeading} from './studio-heading'

const readers = [
  {
    key:'balanced',name:'Balanced',zh:'综合视角',art:'balanced',
    question:'What stands out?',questionZh:'亮点在哪里？',
    tip:'Include your role and the outcome of each project.',tipZh:'写清你在每个项目中的角色和成果。',
  },
  {
    key:'sceptical',name:'Sceptical',zh:'审慎视角',art:'sceptical',
    question:'What needs proof?',questionZh:'哪些说法需要证据？',
    tip:'Check your grades and dates against your documents.',tipZh:'核对文档中的成绩和日期。',
  },
  {
    key:'opportunity',name:'Opportunity',zh:'机会视角',art:'opportunity',
    question:'What comes next?',questionZh:'下一步有哪些可能？',
    tip:'Mention a skill you want to develop further.',tipZh:'写下一项你想继续提升的技能。',
  },
  {
    key:'fit_story',name:'Fit and story',zh:'契合与叙事',art:'fit',
    question:'Why this programme?',questionZh:'为什么选择这个项目？',
    tip:'Connect a past experience to your study goals.',tipZh:'说明过去的经历如何影响你的学习目标。',
  },
] as const

type Assessment = responses.ResponseOf<typeof responses.AssessmentSchema>

export default function PenReview({matches=false,onWriting,onAsk}:{matches?:boolean;onWriting:()=>void;onAsk?:()=>void}) {
  const en=currentLanguage()==='en'
  const [tab,setTab]=useState<'analysis'|'panel'|'history'>('panel')
  const [reader,setReader]=useState(0)
  const [profile,setProfile]=useState<ProfileData|null>(null)
  const [review,setReview]=useState<Assessment|null>(null)
  const [readError,setReadError]=useState(false)
  useEffect(()=>{
    let alive=true
    void api('/profile', responses.ProfileDataSchema).then(value=>{if(alive)setProfile(value)}).catch(()=>{if(alive)setReadError(true)})
    return()=>{alive=false}
  },[])

  const results = useRef<HTMLDivElement>(null)
  const showReview = useCallback(() => {
    setTab('panel')
    requestAnimationFrame(() => {
      results.current?.focus({preventScroll:true})
      results.current?.scrollIntoView({block:'start'})
    })
  }, [])

  if(matches) return <section className={`page-content ${styles.wrap}`}>
    <header className={styles.head}><h1>{en?'Matches':'项目匹配'}</h1><p>{en?'Compare course requirements with the facts you have confirmed.':'将项目要求与已确认的个人资料进行比较。'}</p></header>
    {readError&&<p role="alert">{en?'The current profile could not be read. Each assessment identifies its saved profile version below.':'无法读取当前资料。请核对每份评估标注的资料版本。'}</p>}
    <AssessmentPanel key="matches" kind="matches" profileVersion={profile?.version}/>
    <button className={styles.primary} onClick={onWriting}>{en?'Browse universities':'浏览大学'} <ArrowRight size={15}/></button>
  </section>

  const saved=review?.status==='succeeded' ? review.result : null
  const current=saved?.readers?.find(item=>item.perspective===readers[reader].key)
  const stale=review?.stale||Boolean(review&&profile&&review.source_versions.profile<profile.version)
  const profileVersion=profile?.version??'—'
  const facts=profile?.fields
  const recorded=profile?Object.values(profileFactValues(facts)).filter(Boolean).length:'—'
  const documents=profile?.documents?.length??'—'

  function moveReader(event:KeyboardEvent<HTMLButtonElement>,index:number) {
    let next:number
    switch(event.key) {
      case 'ArrowRight':next=(index+1)%readers.length;break
      case 'ArrowLeft':next=(index+readers.length-1)%readers.length;break
      case 'Home':next=0;break
      case 'End':next=readers.length-1;break
      default:return
    }
    event.preventDefault()
    setReader(next)
    event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
  }

  return <section className={`page-content ${styles.wrap}`}>
    <nav className={styles.subnav} aria-label={en?'Review sections':'审阅栏目'}>
      {([['analysis','Analysis','分析',<Activity size={14} key="a"/>],['panel','Panel','多角度审阅',<UsersRound size={14} key="p"/>],['history','History','历史',<History size={14} key="h"/>]] as const).map(([value,label,zh,icon])=>
        <button key={value} aria-current={tab===value?'page':undefined} onClick={()=>setTab(value)}>{icon}<span>{en?label:zh}</span></button>)}
    </nav>
    {tab==='panel'&&<>
      <StudioHeading
        title={en?'Profile review':'资料审阅'}
        deck={en?'Compare four perspectives on your profile.':'从四个角度审阅你的资料。'}
        metric={profile?`v${review?.source_versions.profile??profile.version}`:'—'}
        detail={en?'profile version':'资料版本'}
      />
      <div className={styles.switcher} role="tablist" aria-label={en?'Readers':'读者'}>
        {readers.map((item,index)=>{
          const assessed=saved?.readers.some(entry=>entry.perspective===item.key)
          return <button key={item.key} role="tab" id={`reader-tab-${item.key}`}
            aria-selected={reader===index} aria-controls="review-reader-panel" tabIndex={reader===index?0:-1}
            onClick={()=>setReader(index)} onKeyDown={event=>moveReader(event,index)}>
            <span className={styles.frame}><img src={`/workspace/art/reader-${item.art}.webp`} alt=""/></span>
            <span className={styles.tileText}>
              <b className={styles.tileName}>{en?item.name:item.zh}</b>
              <small className={styles.tileQuestion}>{en?item.question:item.questionZh}</small>
              <span className={styles.tileVerdict} data-state={assessed?'assessed':'empty'}>
                <i/>{assessed?(en?'Assessed':'已评估'):(en?'Pending':'待评估')}
              </span>
            </span>
          </button>
        })}
      </div>
      <div className={styles.readerBody}>
        <div ref={results} role="tabpanel" id="review-reader-panel" aria-labelledby={`reader-tab-${readers[reader].key}`}
          className={styles.readerMain} tabIndex={0}>
          <article id="review-reader-article">
            <div className={styles.readerHead}>
              <img src={`/workspace/art/reader-${readers[reader].art}.webp`} alt=""/>
              <div className={styles.nameBlock}>
                <h2>{en?`${readers[reader].name} reader`:`${readers[reader].zh}读者`}</h2>
                {review&&<div className={styles.readerMeta}>
                  <span>{en?`Profile v${review.source_versions.profile}`:`资料 v${review.source_versions.profile}`}</span>
                  {review.created_at&&<><i/><span>{new Intl.DateTimeFormat(en?'en':'zh-CN',{day:'numeric',month:'long',year:'numeric'}).format(new Date(review.created_at))}</span></>}
                </div>}
              </div>
              <span className={styles.stamp}>{en?'Current record':'当前记录'}<b>{en?`${recorded} facts · ${documents} documents`:`${recorded} 项事实 · ${documents} 份文档`}</b></span>
            </div>
            {saved&&stale&&<p className={styles.stale}>
              {en?'Saved inputs have changed since this review.':'审阅后，已保存的资料有更新。'}
            </p>}
            {current?<>
              <section className={styles.section}>
                <span className={styles.k}>{en?'Takeaway':'要点'}</span>
                <p className={styles.takeaway}>{current.takeaway}</p>
              </section>
              <section className={styles.section}>
                <span className={styles.k}>{en?'Impression':'印象'}</span>
                <p>{current.impression}</p>
              </section>
              <section className={styles.section}>
                <span className={styles.k}>{en?'Evidence cited':'引用的证据'}</span>
                {current.evidence?.length?<ul>{current.evidence.map((item,index)=><li key={index}><span className={styles.evidenceNumber}>{String(index+1).padStart(2,'0')}</span><div><p>{item.text}</p>{item.source_refs?.length?<em>{item.source_refs.slice(0,2).join(' · ')}</em>:null}</div></li>)}</ul>
                  :<p className={styles.muted}>{en?'None cited.':'未引用证据。'}</p>}
              </section>
              <section className={`${styles.section} ${styles.concernsSection}`}>
                <span className={styles.k}>{en?'Concerns':'疑问'}</span>
                {current.concerns?.length?<ul className={styles.concerns}>{current.concerns.map((item,index)=><li key={index}>{item.text}</li>)}</ul>
                  :<p className={styles.muted}>{en?'None recorded.':'尚未记录疑问。'}</p>}
              </section>
            </>:<section className={styles.section}>
              <span className={styles.k}>{en?'Before review':'审阅前'}</span>
              <p>{en?readers[reader].tip:readers[reader].tipZh}</p>
            </section>}
            <div className={styles.readerEnd}>
              <span>{en?'Preview your profile and give consent before each run.':'每次审阅前，请先预览资料并确认授权。'}</span>
              <button type="button" onClick={()=>{
                const controls=document.getElementById('review-assessment-controls')
                controls?.scrollIntoView({block:'start'})
                controls?.focus({preventScroll:true})
              }}>{saved?(en?'Run the panel again':'再次运行审阅'):(en?'Set up a review':'准备审阅')}<ArrowRight size={13}/></button>
            </div>
          </article>
        </div>
        <aside className={styles.compareStrip} aria-label={en?'Panel summary':'审阅概览'}>
          <section className={styles.railCard}>
            <div className={styles.railHead}><h3>{en?'All four readers':'四位读者'}</h3><span>{saved?.readers?.length??0} {en?'read':'已阅读'}</span></div>
            {readers.map((item,index)=>{
              const found=saved?.readers?.find(entry=>entry.perspective===item.key)
              return <button type="button" key={item.key} className={styles.verdictRow} onClick={()=>{setReader(index);showReview()}} aria-pressed={reader===index}>
                <img src={`/workspace/art/reader-${item.art}.webp`} alt=""/>
                <b>{en?item.name:item.zh}</b>
                <span data-state={found?'assessed':'empty'}><i/>{found?(en?'Read':'已阅读'):(en?'Pending':'待评估')}</span>
              </button>
            })}
          </section>
          <section className={styles.railCard}>
            <div className={styles.railHead}><h3>{en?'Synthesis':'综合结论'}</h3></div>
            {saved?.summary?<blockquote>{saved.summary}</blockquote>
              :<p className={styles.note}>{en?'See where readers agree and disagree after a review.':'审阅后可查看各位读者的共识与分歧。'}</p>}
          </section>
          <section className={styles.railCard}>
            <div className={styles.railHead}><h3>{en?'Next steps':'下一步'}</h3><span>{saved?.actions?.length??0}</span></div>
            {saved?.actions?.length?<ul className={styles.nextActions}>{saved.actions.map((action,index)=><li key={index}><i/>{action}</li>)}</ul>:<p className={styles.note}>{en?'No review actions recorded yet.':'尚无已记录的审阅行动。'}</p>}
          </section>
          <section className={styles.wren}>
            <div className={styles.wrenWho}><CompanionArt/><b>{en?'Wren':'小渡'}</b></div>
            <blockquote>{en?'Check each opinion against the evidence.':'对照证据查看每位读者的判断。'}</blockquote>
            <button type="button" onClick={onAsk??onWriting}>{en?'Ask about this review':'询问这次审阅'}<ArrowRight size={13}/></button>
          </section>
        </aside>
      </div>
      <div className={styles.actions}>
        <p>{en?'Reviews are opinions and cannot predict admission.':'审阅仅供参考，无法预测录取结果。'}</p>
      </div>
    </>}

    {tab==='analysis'&&<>
      <header className={styles.head}><h1>{en?'Profile review':'资料审阅'}</h1>
        <p>{review?(en?`Selected assessment reads profile v${review.source_versions.profile} · ${review.status}`:`所选评估读取资料 v${review.source_versions.profile} · ${assessmentStatus(review.status)}`):(en?'No saved assessment selected':'尚未选择已保存的评估')}</p>
        </header>
      <section className={styles.synthesis}>
        <h2>{saved?.summary?(en?'Synthesis':'综合结论'):(en?'No synthesis yet':'尚无综合结论')}</h2>
        <p>{saved?.summary ?? (en?'Run a review to compare the four readers’ opinions.':'审阅后可比较四位读者的判断。')}</p>
        {saved?.evidence?.length?<>
          <div className={styles.k}>{en?'STRONGEST EVIDENCE':'最有力的证据'}</div>
          <ul className={styles.evidence}>{saved.evidence.slice(0,4).map((item,index)=><li key={index}>{item.text}</li>)}</ul>
        </>:null}
        {saved?.concerns?.length?<>
          <div className={styles.k}>{en?'BIGGEST RISK':'最大风险'}</div>
          <ul className={styles.concerns}>{saved.concerns.slice(0,3).map((item,index)=><li key={index}>{item.text}</li>)}</ul>
        </>:null}
        {saved?.actions?.length?<>
          <div className={styles.k}>{en?'BEFORE THE DEADLINES':'截止前要做'}</div>
          <ul className={styles.actionsList}>{saved.actions.map((item,index)=><li key={index}>{item}</li>)}</ul>
        </>:null}

      </section>
    </>}

    {tab==='history'&&<>
      <header className={styles.head}><h1>{en?'Review history':'审阅历史'}</h1></header>
      <section className={styles.synthesis}>
        {review?<div className={styles.historyRow}>
          <b>{en?'Profile':'个人资料'} v{review.source_versions.profile} · {assessmentStatus(review.status)}{stale ? (en?' · stale':' · 已过期') : ''}</b>
          <p>{review.created_at?new Intl.DateTimeFormat(en?'en':'zh-CN',{day:'numeric',month:'long',year:'numeric'}).format(new Date(review.created_at)):(en?'Undated review':'未记录日期')}</p>
          <span>{saved?.readers?.length??0} {en?'readers':'位读者'}</span>
        </div>:<><h2>{en?'Select a saved review':'选择已保存的审阅'}</h2>
          <p>{en?'Choose an entry from Assessment history below.':'请从下方的评估历史中选择一项。'}</p></>}
        <button className={styles.ghost} onClick={onWriting}>{en?'Open writing workspace':'打开写作工作区'}</button>
      </section>
    </>}
    <div className={styles.controls} id="review-assessment-controls" tabIndex={-1}>
      <p className={styles.recordMeta}>{en?`Current profile v${profileVersion} · ${recorded} recorded facts · ${documents} documents`:`当前资料 v${profileVersion} · 已记录 ${recorded} 项事实 · ${documents} 份文档`}</p>
      {readError&&<p role="alert">{en?'Your current profile could not be read. Assessment versions below refer to their saved inputs.':'暂时无法读取当前资料。下方评估版本对应其已保存的输入。'}</p>}
      {tab==='panel'&&<button className={styles.ghost} onClick={onWriting}>{en?'Open writing workspace':'打开写作工作区'}</button>}
      <AssessmentPanel key="profile_review" kind="profile_review" historyFirst={tab==='history'} profileVersion={profile?.version} showResult={false} onSelected={setReview} onShowReview={showReview}/>
    </div>

  </section>
}
