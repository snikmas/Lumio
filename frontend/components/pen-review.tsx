'use client'

import {useState} from 'react'
import {Activity, ArrowRight, Compass, History, UsersRound} from 'lucide-react'
import styles from './pen-workspace.module.css'

const readers = [['Balanced','G4xgJo'],['Sceptical','km0Or'],['Opportunity','TvwWn'],['Fit and story','Qq7hF']] as const
const dimensions = ['Breadth', 'Depth', 'Leadership', 'Evidence']

function UnassessedRadar() {
  return <div className={styles.radarBox}>
    <svg viewBox="0 0 230 174" role="img" aria-label="Breadth, depth, leadership and evidence: not assessed">
      <g fill="none" stroke="var(--line)">
        <path d="M115 22 181 86 115 150 49 86Z"/><path d="M115 38 165 86 115 134 65 86Z"/>
        <path d="M115 54 149 86 115 118 81 86Z"/><path d="M115 22V150M49 86H181"/>
      </g>
      <g fill="var(--ink2)" fontSize="9" textAnchor="middle">
        <text x="115" y="13">Depth</text><text x="27" y="89">Breadth</text>
        <text x="204" y="89">Lead.</text><text x="115" y="166">Evidence</text>
      </g>
    </svg>
    <div className={styles.metricStrip}>{dimensions.map(name=><div key={name}><strong>—</strong><span>{name}</span></div>)}</div>
    <span className={styles.unassessed}>Not assessed</span>
  </div>
}

export default function PenReview({matches=false,onWriting}:{matches?:boolean;onWriting:()=>void}) {
  const [tab,setTab]=useState('Analysis')
  const [reader,setReader]=useState(0)
  if(matches) return <section className={styles.review}>
    <header><h1>Your matches</h1><p>Compare course requirements with the facts you have confirmed.</p></header>
    <div className={styles.reviewTable}><table><thead><tr>{['Course','University','Requirements','Assessment'].map(name=><th key={name}>{name}</th>)}</tr></thead><tbody><tr><td colSpan={4}>No course assessments recorded.</td></tr></tbody></table></div>
    <div className={styles.empty}><Compass size={36}/><h2>No fit assessments yet</h2><p>Open a course to inspect its sourced requirements. No admission probability is inferred.</p><button className="primary-button" onClick={onWriting}>Browse universities <ArrowRight size={16}/></button></div>
  </section>
  return <section className={styles.review}>
    <nav className={styles.tabs} aria-label="Review sections">{['Analysis','Reader panel','History'].map(value=><button key={value} aria-current={value===tab?'page':undefined} onClick={()=>setTab(value)}>{value==='Analysis'?<Activity size={14}/>:value==='Reader panel'?<UsersRound size={14}/>:<History size={14}/>}<span>{value==='Reader panel'?'Panel':value}</span></button>)}</nav>
    <header><h1>{tab==='Analysis'?'Profile review':tab==='Reader panel'?'Four readers. Different perspectives.':'Review history'}</h1>{tab==='Reader panel'&&<p>Compare perspectives without hiding disagreement. Reader assessments are not connected yet.</p>}</header>
    {tab==='Analysis'&&<>
      <section className={styles.synthesisCard} aria-label="Profile review synthesis">
        <UnassessedRadar/>
        <div className={styles.synthesisCopy}><small>SYNTHESIS</small><h2>No profile assessment yet.</h2><p>Reader analysis is not connected in this workspace. No verdict or score is inferred from your profile.</p>
          <div className={styles.evidenceRisk}><section><h3>Strongest evidence</h3><p>No assessed evidence.</p></section><section><h3>Biggest risk</h3><p>No assessed risks. Missing analysis does not establish readiness.</p></section></div>
        </div>
      </section>
      <div className={styles.reviewAction}><div><strong>Work with your own evidence</strong><p>Local writing checks and saved draft versions are available.</p></div><button className="outline-button" onClick={onWriting}>Open writing workspace</button></div>
    </>}
    {tab!=='History'&&<>
      <nav className={styles.readerTabs} aria-label="Reader perspectives">{readers.map(([name,art],i)=><button key={name} aria-pressed={reader===i} onClick={()=>setReader(i)}><img src={`/pen/${art}.png`} alt=""/>{name}</button>)}</nav>
      <div className={styles.readerGrid}>
        <section aria-label={`${readers[reader][0]} reader assessment`}>
          <div className={styles.readerHeading}><img src={`/pen/${readers[reader][1]}.png`} width="34" height="34" alt=""/><h2>{readers[reader][0]} reader</h2><span>Not assessed</span></div>
          <div><h3>Takeaway</h3><p>No reader assessment has been generated.</p></div>
          <div><h3>Impression</h3><p>No reader impression is available.</p></div>
          <div><h3>Evidence</h3><p className={styles.evidencePlaceholder}>No assessed evidence. Your saved facts and documents remain unchanged.</p></div>
          <div><h3>Concerns</h3><p>No reader concerns recorded.</p></div>
        </section>
        <aside><h2>All four readers</h2>{readers.map(([name,art],i)=><button key={name} aria-pressed={reader===i} onClick={()=>setReader(i)}><img src={`/pen/${art}.png`} alt=""/><span>{name}<small>Not assessed</small></span></button>)}<p>Reader verdicts and comparisons are unavailable.</p></aside>
      </div>
    </>}
    {tab==='History'&&<section className={styles.reviewHistory}><h2>Past analyses</h2><p>Reader-review history is not connected yet.</p><div><h3>No reviews recorded</h3><p>Saved writing revisions remain available in your draft’s version history.</p><button className="outline-button" onClick={onWriting}>Open writing workspace</button></div></section>}
  </section>
}
