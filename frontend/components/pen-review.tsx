'use client'

import * as responses from '@/lib/response-schemas'

import {useEffect,useLayoutEffect,useState,useCallback,useRef,type KeyboardEvent,type ReactNode} from 'react'
import {Activity,ArrowRight,History,UsersRound} from 'lucide-react'
import {currentLanguage} from '@/lib/language'
import {api} from '@/lib/workspace-api'
import {profileFactValues, type ProfileData} from '@/lib/profile-editor'
import {assessmentStatus} from './assessment-identity'
import {assessmentText} from '@/lib/sample-assessment'
import {AssessmentPanel} from './assessment-panel'
import styles from './pen-review.module.css'
import CompanionArt from './companion-art'
import {StudioHeading} from './studio-heading'

const readers = [
  {
    key:'sceptical',name:'Lin',role:'Evidence',zh:'证据',art:'lin',
    question:'What needs proof?',questionZh:'哪些说法需要证据？',
    tip:'Support each claim with a date and a document or example.',
    tipZh:'为每项说法注明日期，并提供佐证文件或实例。',
  },
  {
    key:'balanced',name:'Eli',role:'Strengths',zh:'优势',art:'eli',
    question:'What stands out?',questionZh:'亮点在哪里？',
    tip:'Choose a project where you made a decision. Describe your part and what changed because of it.',
    tipZh:'选择一个你参与决策的项目，说明你的角色，以及这个决定带来的变化。',
  },
  {
    key:'opportunity',name:'Noor',role:'Opportunities',zh:'发展机会',art:'noor',
    question:'What could you build on?',questionZh:'你可以在哪些方面继续成长？',
    tip:'Name one skill you want to develop and an opportunity in the programme that would help you practise it.',
    tipZh:'写下一项你想提升的技能，以及该项目中帮助你练习这项技能的机会。',
  },
  {
    key:'fit_story',name:'Finn',role:'Programme fit',zh:'项目契合度',art:'finn',
    question:'Why this programme?',questionZh:'为什么选择这个项目？',
    tip:'Connect a specific course or research group to something you have already tried and want to explore further.',
    tipZh:'将具体课程或研究团队与你已有的尝试及未来想深入探索的方向联系起来。',
  },
] as const

type Assessment = responses.ResponseOf<typeof responses.AssessmentSchema>

export default function PenReview({matches=false,onWriting,onAsk,comparisons}:{matches?:boolean;comparisons?:ReactNode;onWriting:()=>void;onAsk?:(excerpt?:string)=>void}) {
  const en=currentLanguage()==='en'
  const [tab,setTab]=useState<'analysis'|'panel'|'history'>('panel')
  const [reader,setReader]=useState(0)
  const [setupOpen,setSetupOpen]=useState(false)
  const [profile,setProfile]=useState<ProfileData|null>(null)
  const [review,setReview]=useState<Assessment|null>(null)
  const [hasResults,setHasResults]=useState(false)
  const [readError,setReadError]=useState(false)
  const [selectedExcerpt,setSelectedExcerpt]=useState('')
  useEffect(()=>{
    let alive=true
    void api('/profile', responses.ProfileDataSchema).then(value=>{if(alive)setProfile(value)}).catch(()=>{if(alive)setReadError(true)})
    return()=>{alive=false}
  },[])

  useEffect(()=>{
    if(review&&review.status!=='succeeded')setSetupOpen(true)
  },[review])

  const results = useRef<HTMLDivElement>(null)
  const [focusResult, setFocusResult] = useState(false)
  const showReview = useCallback(() => {
    setTab('panel')
    setFocusResult(true)
  }, [])
  useLayoutEffect(() => {
    if (!focusResult) return
    const panel = results.current
    if (panel && tab === 'panel' && review?.status === 'succeeded') {
      panel.scrollIntoView({block:'start', behavior:'instant'})
      panel.focus({preventScroll:true})
    }
    setFocusResult(false)
  }, [focusResult, tab, review])

  if(matches) return <section className={`page-content ${styles.wrap}`}>
    <header className={styles.head}><h1>{en?'Matches':'项目匹配'}</h1></header>
    {readError&&<p role="alert">{en?'The current profile could not be read. Each assessment identifies its saved profile version below.':'无法读取当前资料。请核对每份评估标注的资料版本。'}</p>}
    {comparisons}
    <AssessmentPanel key="matches" kind="matches" profileVersion={profile?.version}
      browse={<button className={styles.primary} onClick={onWriting}>{en?'Browse universities':'浏览大学'} <ArrowRight size={15}/></button>}/>
  </section>

  const saved=review?.status==='succeeded' ? review.result : null
  const independent=review?.review_mode==='independent_v1'
  const current=saved?.readers?.find(item=>item.perspective===readers[reader].key)
  const observations=[
    ...(current?.evidence??[]).map(item=>item.text),
    ...(current?.concerns??[]).map(item=>item.text),
  ]
  const excerpt=observations.includes(selectedExcerpt)?selectedExcerpt:''
  const stale=review?.stale||Boolean(review&&profile&&review.source_versions.profile<profile.version)
  const profileVersion=profile?.version??'—'
  const facts=profile?.fields
  const recorded=profile?Object.values(profileFactValues(facts)).filter(Boolean).length:'—'
  const display = (text: string) => assessmentText(Boolean(review?.fixture), text)
  const readerCount = saved?.readers?.length ?? 0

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
        <button key={value} aria-current={tab===value?'page':undefined} onClick={()=>{setTab(value);if(value==='history')setSetupOpen(true)}}>{icon}<span>{en?label:zh}</span></button>)}
    </nav>
    <StudioHeading
      title={tab==='history'?(en?'Review history':'审阅历史'):(en?'Profile review':'资料审阅')}
      metric={profile?`v${review?.source_versions.profile??profile.version}`:'—'}
      detail={en?'profile version':'资料版本'}
    />
    <details className={styles.controls} id="review-assessment-controls" open={setupOpen}
      onToggle={event=>setSetupOpen(event.currentTarget.open)}>
      <summary className={styles.setupSummary}>
        <span>{en?`${recorded} of 8 core facts · Original files excluded`:`基本资料 ${recorded} / 8 项 · 不含原始文件`}</span>
        <b>{tab==='history'?(en?'Review setup and history':'审阅设置与历史'):(en?'Set up review':'准备审阅')} <ArrowRight size={15}/></b>
      </summary>
      <div className={styles.setupBody}>
        {profile && <p className={styles.recordMeta}>{en?`Current profile v${profileVersion}`:`当前资料 v${profileVersion}`}</p>}
        {readError&&<p role="alert">{en?'Your current profile could not be read. Assessment versions below refer to their saved inputs.':'暂时无法读取当前资料。下方评估版本对应其已保存的输入。'}</p>}
        <AssessmentPanel key="profile_review" kind="profile_review" historyFirst={tab==='history'} profileVersion={profile?.version} showResult={false} onSelected={setReview} onReviewHistory={setHasResults} onShowReview={showReview}/>
      </div>
    </details>
    {!setupOpen && <p className={styles.consentNote}>{en ? 'You approve what you share before each review.' : '每次审阅前，由你确认分享的内容。'}</p>}
    {readError&&!setupOpen&&<p role="alert">{en?'Your current profile could not be read. Open setup to check the saved inputs.':'暂时无法读取当前资料。请打开审阅设置，核对已保存的输入。'}</p>}
    {tab==='panel'&&<>
      {!saved && <p className={styles.exampleNote}>{en ? 'Example guidance · these perspectives have not reviewed your profile.' : '示例建议 · 以下视角尚未审阅你的资料。'}</p>}
      <div className={styles.selectorHeading}><b>{independent
        ? review.fixture ? (en?'Sample reviewers':'示例审阅者') : (en?'Independent AI reviewers':'独立 AI 审阅者')
        : (en?'AI perspectives':'AI 审阅视角')}</b></div>
      <div className={styles.switcher} role="tablist" aria-label={en?'Review perspectives':'审阅视角'}>
        {readers.map((item,index)=>{
          const assessed=saved?.readers.some(entry=>entry.perspective===item.key)
          const run=review?.reader_runs?.find(job=>job.perspective===item.key)
          const badge=run?.status==='invalid'||run?.status==='failed' ? (en?' · Failed':' · 失败')
            : run?.status==='sample' ? (en?' · Sample':' · 示例')
            : assessed ? (en?' · Reviewed':' · 已审阅') : ''
          return <button key={item.key} role="tab" id={`reader-tab-${item.key}`}
            aria-selected={reader===index} aria-controls="review-reader-panel" tabIndex={reader===index?0:-1}
            onClick={()=>setReader(index)} onKeyDown={event=>moveReader(event,index)}>
            <span className={styles.frame}><img src={`/workspace/art/${item.art}.webp`} alt=""/></span>
            <span className={styles.tileText}>
              <b className={styles.tileName}>{en?item.role:item.zh}</b>
              <small className={styles.tileQuestion}>{item.name}{badge}</small>
            </span>
          </button>
        })}
      </div>
      <div className={styles.readerBody}>
        <div ref={results} role="tabpanel" id="review-reader-panel" aria-labelledby={`reader-tab-${readers[reader].key}`}
          className={styles.readerMain} tabIndex={0}>
          <article id="review-reader-article">
            <div className={styles.readerHead}>
              <div className={styles.nameBlock}>
                <h2>{en?readers[reader].question:readers[reader].questionZh}</h2>
                {review&&<div className={styles.readerMeta}>
                  <span>{en?`Profile v${review.source_versions.profile}`:`资料 v${review.source_versions.profile}`}</span>
                  {review.created_at&&<><i/><span>{new Intl.DateTimeFormat(en?'en':'zh-CN',{day:'numeric',month:'long',year:'numeric'}).format(new Date(review.created_at))}</span></>}
                </div>}
              </div>
            </div>
            {saved&&stale&&<p className={styles.stale}>
              {en?'Saved inputs have changed since this review.':'审阅后，已保存的资料有更新。'}
            </p>}
            {current?<>
              <section className={styles.section}>
                <span className={styles.k}>{en?'Takeaway':'要点'}</span>
                <p className={styles.takeaway}>{display(current.takeaway)}</p>
              </section>
              <section className={styles.section}>
                <span className={styles.k}>{en?'Impression':'印象'}</span>
                <p>{display(current.impression)}</p>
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
              <span className={styles.k}>{saved?(en?'No saved result for this perspective':'此视角暂无已保存结果'):(en?'Try this in your draft':'可在文稿中尝试')}</span>
              <p>{en?readers[reader].tip:readers[reader].tipZh}</p>
            </section>}
            {saved && <div className={styles.readerEnd}>
              <button type="button" onClick={()=>{
                setSetupOpen(true)
                const controls=document.getElementById('review-assessment-controls')
                controls?.scrollIntoView({block:'start'})
                controls?.querySelector('summary')?.focus({preventScroll:true})
              }}>{en?'Run the panel again':'再次运行审阅'}<ArrowRight size={13}/></button>
            </div>}
          </article>
        </div>
        <aside className={styles.compareStrip} aria-label={en?'Panel summary':'审阅概览'}>
          {saved?.summary&&<section className={styles.railCard}>
            <div className={styles.railHead}><h3>{en?'Panel overview · independent opinions':'审阅概览 · 独立意见'}</h3></div>
            <blockquote>{display(saved.summary)}</blockquote>
          </section>}
          {Boolean(saved?.actions?.length)&&<section className={styles.railCard}>
            <div className={styles.railHead}><h3>{en?'Next steps':'下一步'}</h3></div>
            <ul className={styles.nextActions}>{saved?.actions.map((action,index)=><li key={index}><i/>{display(action)}</li>)}</ul>
          </section>}
          <section className={styles.wren}>
            <div className={styles.wrenWho}><CompanionArt/><b>{en?'Wren':'小渡'}</b></div>
            {saved && <blockquote>{en?'Check each opinion against the evidence.':'对照证据查看每位读者的判断。'}</blockquote>}
            {observations.length>0&&<label>
              {en?'Choose an excerpt to share':'选择要分享的片段'}
              <select value={excerpt} onChange={event=>setSelectedExcerpt(event.target.value)}>
                <option value="">{en?'Keep review private':'不分享审阅'}</option>
                {observations.map((text,index)=><option key={index} value={text}>{text}</option>)}
              </select>
            </label>}
            <button type="button" onClick={()=>{
              if(onAsk&&review&&excerpt)onAsk(
                `Profile review ${review.assessment_id}; profile v${review.source_versions.profile}; ${readers[reader].name} (${readers[reader].key}):\n“${excerpt}”\n${en?'Help me understand this selected observation and its evidence.':'请帮我理解这条选定的观察及其证据。'}`
              )
              else if(onAsk)onAsk()
              else onWriting()
            }}>{en?(excerpt?'Ask Wren about selected excerpt':'Open Wren · review not shared'):(excerpt?'向小渡询问所选片段':'打开小渡 · 不分享审阅')}<ArrowRight size={13}/></button>
          </section>
        </aside>
      </div>
      <div className={styles.actions}>
        <p>{en?'Reviews are opinions and cannot predict admission.':'审阅仅供参考，无法预测录取结果。'}</p>
      </div>
    </>}

    {tab==='analysis'&&<>
      {review && <header className={styles.head}><p>{en?`Selected assessment reads profile v${review.source_versions.profile} · ${review.status}`:`所选评估读取资料 v${review.source_versions.profile} · ${assessmentStatus(review.status)}`}</p></header>}
      <section className={styles.synthesis}>
        {saved?.summary ? <>
          <h2>{en?'Panel overview · independent opinions':'审阅概览 · 独立意见'}</h2>
          <p>{display(saved.summary)}</p>
        </> : !saved && <p>{hasResults
          ? (en ? 'Select a review from History.' : '请从历史记录中选择一份审阅。')
          : (en ? 'Set up a review to compare feedback.' : '先设置审阅，再比较不同意见。')}</p>}
        {saved?.evidence?.length?<>
          <div className={styles.k}>{en?'ONE OBSERVATION PER READER':'每位读者的一条观察'}</div>
          <ul className={styles.evidence}>{readers.flatMap(reader=>{
            const item=saved.readers.find(report=>report.perspective===reader.key)?.evidence[0]
            return item?[<li key={reader.key}><b>{reader.name}:</b> {item.text}</li>]:[]
          })}</ul>
        </>:null}
        {saved?.concerns?.length?<>
          <div className={styles.k}>{en?'ONE CONCERN PER READER':'每位读者的一条疑问'}</div>
          <ul className={styles.concerns}>{readers.flatMap(reader=>{
            const item=saved.readers.find(report=>report.perspective===reader.key)?.concerns[0]
            return item?[<li key={reader.key}><b>{reader.name}:</b> {item.text}</li>]:[]
          })}</ul>
        </>:null}
        {saved?.actions?.length?<>
          <div className={styles.k}>{en?'BEFORE THE DEADLINES':'截止前要做'}</div>
          <ul className={styles.actionsList}>{saved.actions.map((item,index)=><li key={index}>{display(item)}</li>)}</ul>
        </>:null}

      </section>
    </>}

    {tab==='history'&&<>
      <section className={styles.synthesis}>
        {review?<div className={styles.historyRow}>
          <b>{en?'Profile':'个人资料'} v{review.source_versions.profile} · {assessmentStatus(review.status)}{stale ? (en?' · stale':' · 已过期') : ''}</b>
          <p>{review.created_at?new Intl.DateTimeFormat(en?'en':'zh-CN',{day:'numeric',month:'long',year:'numeric'}).format(new Date(review.created_at)):(en?'Undated review':'未记录日期')}</p>
          <span>{readerCount} {en?(readerCount===1?'reader':'readers'):'位读者'}</span>
        </div>:null}
        <button className={styles.ghost} onClick={onWriting}>{en?'Open writing workspace':'打开写作工作区'}</button>
      </section>
    </>}
  </section>
}
