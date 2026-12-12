'use client'

import * as responses from '@/lib/response-schemas'

import {useEffect,useState} from 'react'
import {Activity,ArrowRight,History,UsersRound} from 'lucide-react'
import {currentLanguage} from '@/lib/language'
import {api} from '@/lib/workspace-api'
import {profileFactValues, type ProfileData} from '@/lib/profile-editor'
import {AssessmentPanel} from './assessment-panel'
import styles from './pen-review.module.css'
import {StudioHeading} from './studio-heading'

const readers = [
  {key:'balanced',name:'Balanced',zh:'综合视角',art:'balanced',question:'What does the evidence establish?',questionZh:'现有证据能够说明什么？'},
  {key:'sceptical',name:'Sceptical',zh:'审慎视角',art:'sceptical',question:'Which claims need stronger support?',questionZh:'哪些说法需要更充分的支持？'},
  {key:'opportunity',name:'Opportunity',zh:'机会视角',art:'opportunity',question:'Where could this experience lead?',questionZh:'你的经历可以延伸到哪里？'},
  {key:'fit_story',name:'Fit and story',zh:'契合与叙事',art:'fit',question:'How do your goals meet the programme?',questionZh:'你的目标与项目如何关联？'},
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

  if(matches) return <section className={styles.wrap}>
    <header className={styles.head}><h1>{en?'Matches':'项目匹配'}</h1><p>{en?'Compare course requirements with the facts you have confirmed.':'将项目要求与已确认的个人资料进行比较。'}</p></header>
    {readError&&<p role="alert">The current profile could not be read. Each assessment identifies its saved profile version below.</p>}
    <AssessmentPanel key="matches" kind="matches" profileVersion={profile?.version}/>
    <button className={styles.primary} onClick={onWriting}>{en?'Browse universities':'浏览大学'} <ArrowRight size={15}/></button>
  </section>

  const saved=review?.status==='succeeded' ? review.result : null
  const current=saved?.readers?.find(item=>item.perspective===readers[reader].key)
  const profileVersion=profile?.version??'—'
  const facts=profile?.fields
  const recorded=profile?Object.values(profileFactValues(facts)).filter(Boolean).length:'—'
  const documents=profile?.documents?.length??'—'

  return <section className={`page-content ${styles.wrap}`}>
    {tab==='panel'&&<>
      <StudioHeading
        eyebrow={en?'Review · four readers':'审阅 · 四位读者'}
        title={en?<>Four readings,<br/>one record.</>:<>四种解读，<br/>一份记录。</>}
        deck={en?"The panel reads the same facts from different directions. Verdicts stay separate — the synthesis only reports where they agree and where they don't.":'四位读者从不同方向阅读同一份资料。各自保留判断，综合结论呈现共识与分歧。'}
        metric={profile?`v${review?.source_versions.profile??profile.version}`:'—'}
        detail={<>{en?'profile version':'资料版本'}<br/>{review?.created_at?new Intl.DateTimeFormat(en?'en':'zh-CN',{day:'numeric',month:'long'}).format(new Date(review.created_at)):(en?'not yet read':'尚未阅读')}</>}
      />
      <div className={styles.switcher} role="tablist" aria-label={en?'Readers':'读者'}>
        {readers.map((item,index)=><button key={item.key} role="tab" aria-selected={reader===index} aria-current={reader===index?'true':undefined} onClick={()=>setReader(index)}>
          <span className={styles.frame}><img src={`/workspace/art/reader-${item.art}.webp`} alt=""/></span>
          <span className={styles.tileText}><b className={styles.tileName}>{en?item.name:item.zh}</b><small className={styles.tileQuestion}>{en?item.question:item.questionZh}</small><span className={styles.tileVerdict} data-state={saved?.readers?.some(entry=>entry.perspective===item.key)?'assessed':'empty'}><i/>{saved?.readers?.some(entry=>entry.perspective===item.key)?(en?'Assessed':'已评估'):(en?'Pending':'待评估')}</span></span>
        </button>)}
      </div>
      <div className={styles.readerBody}>
        <article className={styles.readerMain} id="review-reader-article">
          <div className={styles.readerHead}>
            <img src={`/workspace/art/reader-${readers[reader].art}.webp`} alt=""/>
            <div className={styles.nameBlock}>
              <h2>{en?`${readers[reader].name} reader`:`${readers[reader].zh}读者`}</h2>
              <div className={styles.readerMeta}><span>{current?(en?'Assessed':'已评估'):(en?'Not assessed':'尚未评估')}</span><i/><span>{review?.created_at?new Intl.DateTimeFormat(en?'en':'zh-CN',{day:'numeric',month:'long',year:'numeric'}).format(new Date(review.created_at)):(en?'No review recorded':'尚无审阅记录')}</span>{review&&<><i/><span>{en?`Profile v${review.source_versions.profile}`:`资料 v${review.source_versions.profile}`}</span></>}</div>
            </div>
            <span className={styles.stamp}>{en?'Current record':'当前记录'}<b>{en?`${recorded} facts · ${documents} documents`:`${recorded} 项事实 · ${documents} 份文档`}</b></span>
          </div>
          <section className={styles.section}>
            <span className={styles.k}>{en?'TAKEAWAY':'要点'}</span>
            <p className={styles.takeaway}>{current?.takeaway ?? (en?readers[reader].question:readers[reader].questionZh)}</p>
          </section>
          <section className={styles.section}>
            <span className={styles.k}>{en?'IMPRESSION':'印象'}</span>
            <p>{current?.impression ?? (en?'No saved reader assessment is selected. Inspect a preview below, then consent to run a profile review.':'尚未有读者阅读这些记录。资料与文档准备好后，可以让 Wren 运行一次资料审阅。')}</p>
          </section>
          <section className={styles.section}>
            <span className={styles.k}>{en?'Evidence cited':'引用的证据'}</span>
            {current?.evidence?.length?<ul>{current.evidence.map((item,index)=><li key={index}><span className={styles.evidenceNumber}>{String(index+1).padStart(2,'0')}</span><div><p>{item.text}</p>{item.source_refs?.length?<em>{item.source_refs.slice(0,2).join(' · ')}</em>:null}</div></li>)}</ul>
              :<p className={styles.muted}>{en?'No evidence has been cited by this reader yet.':'这位读者还没有引用证据。'}</p>}
          </section>
          <section className={`${styles.section} ${styles.concernsSection}`}>
            <span className={styles.k}>{en?'CONCERNS':'疑问'}</span>
            {current?.concerns?.length?<ul className={styles.concerns}>{current.concerns.map((item,index)=><li key={index}>{item.text}</li>)}</ul>
              :<p className={styles.muted}>{en?'No concerns have been recorded.':'尚未记录疑问。'}</p>}
          </section>
          <div className={styles.readerEnd}><span>{en?'Read from your record, not from your draft.':'基于资料记录阅读，而非草稿。'}</span><button type="button" onClick={()=>{
            const controls=document.getElementById('review-assessment-controls')
            controls?.scrollIntoView({block:'start'})
            controls?.focus({preventScroll:true})
          }}>{saved?(en?'Run the panel again':'再次运行审阅'):(en?'Set up a review':'准备审阅')}<ArrowRight size={13}/></button></div>
        </article>
        <aside className={styles.compareStrip} aria-label={en?'Panel summary':'审阅概览'}>
          <section className={styles.railCard}>
            <div className={styles.railHead}><h3>{en?'All four readers':'四位读者'}</h3><span>{saved?.readers?.length??0} {en?'read':'已阅读'}</span></div>
            {readers.map((item,index)=>{
              const found=saved?.readers?.find(entry=>entry.perspective===item.key)
              return <button type="button" key={item.key} className={styles.verdictRow} onClick={()=>{setReader(index);document.getElementById('review-reader-article')?.scrollIntoView({behavior:'smooth',block:'start'})}} aria-pressed={reader===index}>
                <img src={`/workspace/art/reader-${item.art}.webp`} alt=""/>
                <b>{en?item.name:item.zh}</b>
                <span data-state={found?'assessed':'empty'}><i/>{found?(en?'Read':'已阅读'):(en?'Pending':'待评估')}</span>
              </button>
            })}
            <p className={styles.note}>{en?`${saved?.readers?.length??0} of 4 readers returned a verdict. No average is calculated.`:`${saved?.readers?.length??0} 位读者已给出判断，共 4 位。不计算平均分。`}</p>
          </section>
          <section className={styles.railCard}>
            <div className={styles.railHead}><h3>{en?'Synthesis':'综合结论'}</h3><span>{saved?(en?'kept open':'保留分歧'):(en?'pending':'待评估')}</span></div>
            <blockquote>{saved?.summary??(en?'The synthesis will appear after the panel reads your confirmed record.':'四位读者阅读已确认资料后，此处会显示综合结论。')}</blockquote>
            {!saved&&<div className={styles.synthesisSplit}>
              <div><span className={styles.k}>{en?'Agree':'共识'}</span><p>{en?'Awaiting the four readers.':'等待四位读者评估。'}</p></div>
              <div><span className={styles.k}>{en?'Disagree':'分歧'}</span><p>{en?'Awaiting the four readers.':'等待四位读者评估。'}</p></div>
            </div>}
          </section>
          <section className={styles.railCard}>
            <div className={styles.railHead}><h3>{en?'Before the deadlines':'截止前要做'}</h3><span>{saved?.actions?.length??0}</span></div>
            {saved?.actions?.length?<ul className={styles.nextActions}>{saved.actions.map((action,index)=><li key={index}><i/>{action}</li>)}</ul>:<p className={styles.note}>{en?'No review actions recorded yet.':'尚无已记录的审阅行动。'}</p>}
          </section>
          <section className={styles.wren}>
            <div className={styles.wrenWho}><img src="/workspace/art/scout.webp" alt=""/><b>{en?'Wren · Review':'Wren · 审阅'}</b></div>
            <blockquote>{en?'Read each perspective alongside the evidence in your record.':'结合资料中的证据，阅读每位读者的判断。'}</blockquote>
            <button type="button" onClick={onAsk??onWriting}>{en?'Ask about this review':'询问这次审阅'}<ArrowRight size={13}/></button>
          </section>
        </aside>
      </div>
      <div className={styles.actions}>
        <p>{readError?(en?'Your profile could not be read, so the panel cannot cite it.':'暂时无法读取资料，审阅无法引用资料。'):(en?'A review is an opinion built from your own record. It does not predict admission.':'审阅是基于你自己记录的判断，不预测录取结果。')}</p>

      </div>
    </>}

    <div className={styles.controls} id="review-assessment-controls" tabIndex={-1}>
    <nav className={styles.subnav} aria-label={en?'Review sections':'审阅栏目'}>
      {([['analysis','Analysis','分析',<Activity size={14} key="a"/>],['panel','Panel','多角度审阅',<UsersRound size={14} key="p"/>],['history','History','历史',<History size={14} key="h"/>]] as const).map(([value,label,zh,icon])=>
        <button key={value} aria-current={tab===value?'page':undefined} onClick={()=>setTab(value)}>{icon}<span>{en?label:zh}</span></button>)}
    </nav>
      <p className={styles.recordMeta}>{en?`Current profile v${profileVersion} · ${recorded} recorded facts · ${documents} documents`:`当前资料 v${profileVersion} · 已记录 ${recorded} 项事实 · ${documents} 份文档`}</p>
      {readError&&<p role="alert">{en?'Your current profile could not be read. Assessment versions below refer to their saved inputs.':'暂时无法读取当前资料。下方评估版本对应其已保存的输入。'}</p>}
      {tab==='panel'&&<button className={styles.ghost} onClick={onWriting}>{en?'Open writing workspace':'打开写作工作区'}</button>}
      <AssessmentPanel key="profile_review" kind="profile_review" profileVersion={profile?.version} showResult={false} onSelected={setReview}/>
    </div>

    {tab==='analysis'&&<>
      <header className={styles.head}><h1>{en?'Profile review':'资料审阅'}</h1>
        <p>{review?(en?`Selected assessment reads profile v${review.source_versions.profile} · ${review.status}`:`所选评估读取资料 v${review.source_versions.profile} · ${review.status}`):(en?'No saved assessment selected':'尚未选择已保存的评估')}</p>
        </header>
      <section className={styles.synthesis}>
        <span className={styles.k}>{en?'SYNTHESIS':'综合结论'}</span>
        <h2>{saved?.summary?(en?'Where the readings agree':'各视角的共识'):(en?'No synthesis yet':'尚无综合结论')}</h2>
        <p>{saved?.summary ?? (en?'Run a profile review to produce a synthesis from your confirmed facts and attached documents. Four readers keep their own verdicts; the synthesis shows where they disagree.':'运行一次资料审阅，基于已确认资料与所附文档生成综合结论。四位读者各自保留判断，综合结论会显示分歧所在。')}</p>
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
      <header className={styles.head}><h1>{en?'Review history':'审阅历史'}</h1><p>{en?'Use Assessment history above to select earlier reviews. Each keeps the profile version it read.':'较早的审阅会保留其读取的资料版本。'}</p></header>
      <section className={styles.synthesis}>
        {review?<div className={styles.historyRow}>
          <b>Profile v{review.source_versions.profile} · {review.status}{review.stale ? ' · stale' : ''}</b>
          <p>{review.created_at?new Intl.DateTimeFormat(en?'en':'zh-CN',{day:'numeric',month:'long',year:'numeric'}).format(new Date(review.created_at)):(en?'Undated review':'未记录日期')}</p>
          <span>{saved?.readers?.length??0} {en?'readers':'位读者'}</span>
        </div>:<><h2>{en?'Select a saved review':'选择已保存的审阅'}</h2>
          <p>{en?'Open Assessment history above. Read failures and empty history are shown there separately.':'打开上方评估历史，可分别查看读取失败和空历史状态。'}</p></>}
        <button className={styles.ghost} onClick={onWriting}>{en?'Open writing workspace':'打开写作工作区'}</button>
      </section>
    </>}
  </section>
}
