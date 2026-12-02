'use client'

import {useState} from 'react'
import {Activity, ArrowRight, Compass, History, UsersRound} from 'lucide-react'
import {currentLanguage} from '@/lib/language'
import styles from './pen-workspace.module.css'

const readers = [
  {name:'Balanced',zh:'综合视角',art:'balanced',question:'What does the evidence establish?',questionZh:'现有证据能够说明什么？'},
  {name:'Sceptical',zh:'审慎视角',art:'sceptical',question:'Which claims need stronger support?',questionZh:'哪些说法需要更充分的支持？'},
  {name:'Opportunity',zh:'机会视角',art:'opportunity',question:'Where could your experience lead?',questionZh:'你的经历可以延伸到哪里？'},
  {name:'Fit and story',zh:'契合与叙事',art:'fit',question:'How do your goals connect to the programme?',questionZh:'你的目标与项目如何关联？'},
] as const

export default function PenReview({matches=false,onWriting}:{matches?:boolean;onWriting:()=>void}) {
  const [tab,setTab]=useState('Analysis')
  const en=currentLanguage()==='en'
  if(matches) return <section className={styles.review}>
    <header><h1>{en?'Your matches':'项目匹配'}</h1><p>{en?'Compare course requirements with the facts you have confirmed.':'将项目要求与已确认的个人资料进行比较。'}</p></header>
    <div className={styles.empty}><Compass size={36}/><h2>{en?'No fit assessments yet':'尚无契合度评估'}</h2><p>{en?'Open a course to inspect its sourced requirements. No admission probability is inferred.':'打开项目查看有来源的要求。这里不会推测录取概率。'}</p><button className="primary-button" onClick={onWriting}>{en?'Browse universities':'浏览大学'} <ArrowRight size={16}/></button></div>
  </section>
  return <section className={styles.review}>
    <nav className={styles.tabs} aria-label={en?'Review sections':'审阅栏目'}>{[['Analysis','分析'],['Reader panel','多角度审阅'],['History','历史']].map(([value,zh])=><button key={value} aria-current={value===tab?'page':undefined} onClick={()=>setTab(value)}>{value==='Analysis'?<Activity size={14}/>:value==='Reader panel'?<UsersRound size={14}/>:<History size={14}/>}<span>{en?value:zh}</span></button>)}</nav>
    <header><p className={styles.eyebrow}>{en?'one workspace, four ways of reading':'一个工作台，四种阅读视角'}</p><h1>{tab==='History'?(en?'Review history':'审阅历史'):tab==='Reader panel'?(en?'Four readers. Different perspectives.':'四种视角，各有侧重。'):(en?'Profile review':'资料审阅')}</h1><p>{en?'Reader analysis is not connected in this workspace. Your evidence stays yours; no score or verdict is inferred.':'此工作台尚未接入多角度分析。你的证据保持原样，不会推测分数或结论。'}</p></header>
    {tab!=='History'&&<>
      {tab==='Analysis'&&<section className={styles.synthesisCard} aria-label={en?'Profile review synthesis':'资料审阅综合'}>
        <p className={styles.eyebrow}>{en?'where the readings stand':'各角度的审阅状态'}</p><h2>{en?'No profile assessment yet.':'尚无资料评估。'}</h2>
        <span aria-hidden="true"/>
        <p>{en?'No reader has assessed these records. Missing analysis does not establish readiness. Local writing checks remain available for your saved drafts.':'尚未对这些记录进行评估。没有分析不代表已准备就绪。已保存文稿仍可使用本地结构检查。'}</p>
      </section>}
      <div className={styles.readerGrid}>{readers.map(reader=><section className={styles.readerCard} key={reader.art} aria-label={`${en?reader.name:reader.zh}${en?' reader assessment':'审阅'}`}>
        <div className={styles.readerHeading}><img src={`/workspace/art/reader-${reader.art}.webp`} alt=""/><h2>{en?`${reader.name} reader`:reader.zh}</h2><span>{en?'Not assessed':'尚未评估'}</span></div>
        <p>{en?reader.question:reader.questionZh}</p><h3>{en?'Evidence and concerns':'证据与疑问'}</h3><p>{en?'No reader assessment has been generated. Saved facts and documents remain unchanged.':'尚未生成评估。已保存的资料与文档保持不变。'}</p>
      </section>)}</div>
      <div className={styles.reviewAction}><div><strong>{en?'Work with your own evidence':'从自己的证据出发'}</strong><p>{en?'Local writing checks and saved draft versions are available.':'可以使用本地写作检查并查看已保存版本。'}</p></div><button className="outline-button" onClick={onWriting}>{en?'Open writing workspace':'打开写作工作区'}</button></div>
    </>}
    {tab==='History'&&<section className={styles.reviewHistory}><h2>{en?'Past analyses':'过往分析'}</h2><p>{en?'Reader-review history is not connected yet.':'尚未接入审阅历史。'}</p><div><h3>{en?'No reviews recorded':'尚无审阅记录'}</h3><p>{en?'Saved writing revisions remain available in your draft’s version history.':'已保存的写作修订仍可在文稿历史版本中查看。'}</p><button className="outline-button" onClick={onWriting}>{en?'Open writing workspace':'打开写作工作区'}</button></div></section>}
  </section>
}
