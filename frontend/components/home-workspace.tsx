'use client'

import {useEffect, useState} from 'react'
import {ArrowRight, Bookmark, Compass, FileCheck2, Files, GraduationCap, UserRound} from 'lucide-react'
import {api} from '@/lib/workspace-api'
import type {Workspace} from '@/lib/use-workspace'

type DestinationPage = '探索' | '收藏' | '申请' | '我的资料' | '文档'
type University = {university_id:string; country:string}
const regions = [
  {id:'europe', label:'欧洲', x:51, y:20, countries:['United Kingdom','Ireland','Netherlands','Germany','Switzerland','Italy','Sweden','Finland']},
  {id:'america', label:'北美', x:24, y:25, countries:['United States','Canada']},
  {id:'asia', label:'亚洲', x:81, y:35, countries:['Hong Kong','Singapore','Japan']},
  {id:'oceania', label:'大洋洲', x:87, y:69, countries:['Australia','New Zealand']},
]
const countryNames:Record<string,string> = {'United Kingdom':'英国','Ireland':'爱尔兰','Netherlands':'荷兰','Germany':'德国','Switzerland':'瑞士','Italy':'意大利','Sweden':'瑞典','Finland':'芬兰','United States':'美国','Canada':'加拿大','Hong Kong':'中国香港','Singapore':'新加坡','Japan':'日本','Australia':'澳大利亚','New Zealand':'新西兰'}

export default function HomeWorkspace({workspace:w,onNavigate,onCountry,onContinue}:{workspace:Workspace;onNavigate:(page:DestinationPage)=>void;onCountry:(country:string)=>void;onContinue:()=>void}) {
  const [universities,setUniversities]=useState<University[]>([])
  const [savedCount,setSavedCount]=useState<number|null>(null)
  const [error,setError]=useState('')
  const [region,setRegion]=useState('europe')
  useEffect(()=>{
    let alive=true
    void Promise.all([api<University[]>('/catalogue/universities'),api<unknown[]>('/saved')]).then(([u,s])=>{if(alive){setUniversities(u);setSavedCount(s.length);setError('')}}).catch(()=>{if(alive)setError('目录暂时未读到，你仍可打开探索重试。')})
    return()=>{alive=false}
  },[])
  const current=w.detail?.application.draft.target
  const task=w.chat?.workflow_summary
  const chosen=regions.find(item=>item.id===region)!
  const count=(countries:string[])=>universities.filter(u=>countries.includes(u.country)).length
  const steps = [
    {title:'找到方向',detail:'背景与偏好',target:'我的资料' as const,icon:UserRound},
    {title:'探索与收藏',detail:savedCount===null?'寻找心动的项目':`${savedCount} 个已收藏条目`,target:'探索' as const,icon:Compass},
    {title:'建立申请',detail:`${w.applications.length} 份已保存申请`,target:'申请' as const,icon:GraduationCap},
    {title:'整理材料',detail:`${w.documents.length} 份本地原件`,target:'文档' as const,icon:Files},
    {title:'核对下一步',detail:'检查要求与待办',target:'申请' as const,icon:FileCheck2},
  ]
  return <div className="dashboard content-wrap">
    <section className="home-hero"><img src="/illustrations/campus-autumn.png" alt="" className="home-campus-art"/><div className="home-hero-copy"><h1>你的下一站，<br/>从这里出发。</h1><p>先找到心动的大学，再一起准备申请。</p><button className="primary-button" onClick={()=>onNavigate('探索')}>探索大学 <ArrowRight size={18}/></button></div></section>
    <section className="journey-section" aria-label="申请旅程地图">
      <div className="home-section-heading"><div><h2>把远方，一步步变近</h2><p>从任意一步开始。记录会保留在你的工作台。</p></div><button className="text-action" onClick={()=>onNavigate('收藏')}><Bookmark size={16}/>我的收藏</button></div>
      <div className="journey-landscape">
        <svg className="journey-trail" viewBox="0 0 1000 250" preserveAspectRatio="none" aria-hidden="true"><path d="M70 170 C135 170 135 70 260 70 S380 175 450 175 S580 70 650 70 S795 175 920 175"/></svg>
        <img className="journey-companion" src="/avatars/girl-02-working.png" alt=""/>
        <ol className="journey-stops">{steps.map(({title,detail,target,icon:Icon},index)=><li key={title}><button onClick={()=>onNavigate(target)}><span className="journey-stop-icon"><Icon size={24}/><small>{index+1}</small></span><strong>{title}</strong><span>{detail}</span></button></li>)}</ol>
      </div>
      {(current||task)&&<div className="journey-current"><div><span>继续准备</span><strong>{current?current.institution:task?.label}</strong><p>{current?.programme||'查看已保留的研究'}{current?.intake?` · ${current.intake}`:''}</p></div><button className="outline-button" onClick={onContinue}>查看下一步 <ArrowRight size={16}/></button></div>}
    </section>
    <section className="destination-section" aria-label="留学目的地地图">
      <div className="home-section-heading"><div><h2>看看世界的另一边</h2><p>{universities.length?`${universities.length} 所大学，${new Set(universities.map(u=>u.country)).size} 个国家与地区`:'正在读取已覆盖目的地'}</p></div><button className="text-action" onClick={()=>onCountry('')}>浏览全部 <ArrowRight size={16}/></button></div>
      {error&&<p role="status">{error}</p>}
      <div className="destination-layout"><div className="destination-map">
        <img src="/illustrations/world-land.svg" alt="世界陆地示意图；使用下方地区按钮和国家列表探索目录"/>
        {regions.map(item=><button key={item.id} className={`map-region ${region===item.id?'selected':''}`} style={{left:`${item.x}%`,top:`${item.y}%`}} onClick={()=>setRegion(item.id)} aria-pressed={region===item.id} aria-label={`${item.label}，${count(item.countries)} 所已收录大学`}><span>{count(item.countries)}</span><strong>{item.label}</strong></button>)}
        <small>区域示意 · 非校园坐标</small>
      </div><div className="destination-countries"><h3>{chosen.label}</h3><p>选择国家或地区，查看收录大学。</p><div>{chosen.countries.map(country=><button key={country} disabled={!count([country])} onClick={()=>onCountry(country)}><span>{countryNames[country]||country}</span><small>{count([country])} 所大学</small><ArrowRight size={15}/></button>)}</div><small>收录部分项目与资助；完整范围见官方目录。</small></div></div>
    </section>
  </div>
}
