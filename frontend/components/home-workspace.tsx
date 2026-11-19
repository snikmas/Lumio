'use client'

import {useEffect, useState} from 'react'
import {ArrowRight, Compass, ExternalLink, FileCheck2, Files, GraduationCap, UserRound} from 'lucide-react'
import {avatarSource, type AssistantAvatar} from '@/lib/assistant-avatars'
import {api} from '@/lib/workspace-api'
import {universityCoverageSummary, universityResourceLinks, type UniversityResources} from '@/lib/catalogue-resource-links'
import type {Workspace} from '@/lib/use-workspace'

type DestinationPage = '探索' | '收藏' | '我的资料' | '文档'
const regions = [
  {id: 'europe', label: '欧洲', x: 51, y: 20, countries: ['United Kingdom','Ireland','Netherlands','Germany','Switzerland','Italy','Sweden','Finland']},
  {id: 'america', label: '北美', x: 22, y: 25, countries: ['United States','Canada']},
  {id: 'asia', label: '亚洲', x: 79, y: 35, countries: ['Hong Kong','Singapore','Japan']},
  {id: 'oceania', label: '大洋洲', x: 84, y: 70, countries: ['Australia','New Zealand']},
] as const

export type HomeDestinationSelection = {regionId: typeof regions[number]['id']; country: string}
export const initialHomeDestinationSelection: HomeDestinationSelection = {regionId: 'europe', country: ''}

const countryNames: Record<string,string> = {
  'United Kingdom':'英国', Ireland:'爱尔兰', Netherlands:'荷兰', Germany:'德国',
  Switzerland:'瑞士', Italy:'意大利', Sweden:'瑞典', Finland:'芬兰', 'United States':'美国',
  Canada:'加拿大', 'Hong Kong':'中国香港', Singapore:'新加坡', Japan:'日本', Australia:'澳大利亚',
  'New Zealand':'新西兰',
}

const heroAvatars: Record<string,string> = {
  '/avatars/girl-02.png': '/avatars/girl-02-hero.webp',
  '/avatars/boy-01.png': '/avatars/boy-01-hero.webp',
}

export default function HomeWorkspace({workspace:w,avatar,destinationSelection,onDestinationSelectionChange,onNavigate,onCountry,onContinue,onOpenApplication}:{
  workspace: Workspace
  avatar: AssistantAvatar
  destinationSelection: HomeDestinationSelection
  onDestinationSelectionChange: (selection:HomeDestinationSelection) => void
  onNavigate: (page:DestinationPage) => void
  onCountry: (country:string) => void
  onContinue: (applicationId?:string) => void
  onOpenApplication: (tab:'records'|'plan', applicationId?:string) => void
}) {
  const [universities,setUniversities] = useState<UniversityResources[]|null>(null)
  const [savedCount,setSavedCount] = useState<number|null>(null)
  const [error,setError] = useState(false)
  const welcomeArt = avatarSource(avatar,'welcome')

  useEffect(() => {
    let alive = true
    void api<UniversityResources[]>('/catalogue/universities').then(items => {
      if (alive) setUniversities(items)
    }).catch(() => {
      if (alive) setError(true)
    })
    void api<unknown[]>('/saved').then(items => {
      if (alive) setSavedCount(items.length)
    }).catch(() => { /* The journey still links to Saved while its count is unavailable. */ })
    return () => {alive = false}
  }, [])

  const application = w.detail?.application
  const current = application?.draft.target
  const task = w.chat?.workflow_summary
  const applicationId = application?.application_id ?? task?.result_application_id ?? undefined
  const nextAction = w.detail?.status.next_action.description
  const region = regions.find(item=>item.id === destinationSelection.regionId) ?? regions[0]

  function openDestination(country: string) {
    onDestinationSelectionChange({regionId:region.id, country})
    onCountry(country)
  }

  const countryCounts = new Map<string,number>()
  for (const university of universities ?? []) {
    countryCounts.set(university.country, (countryCounts.get(university.country) ?? 0) + 1)
  }
  const sourceChecks = (universities ?? []).flatMap(university => {
    const checkedAt = university.checked_at
    const links = universityResourceLinks(university).filter(link => link.url.startsWith('https://'))
    return checkedAt && Number.isFinite(Date.parse(checkedAt)) && links.length
      ? [{university, links, checkedAt, coverage: universityCoverageSummary(university)}] : []
  }).sort((a,b) => Date.parse(b.checkedAt) - Date.parse(a.checkedAt)).slice(0,2)
  const steps = [
    {title:'找到方向', detail:'填写学位和入学季', open:()=>onNavigate('我的资料'), icon:UserRound},
    {title:'探索与收藏', detail:savedCount ? `${savedCount} 个已收藏条目` : '收藏想申请的项目', open:()=>openDestination(''), icon:Compass},
    {title:'建立申请', detail:w.applications.length ? `${w.applications.length} 份已保存申请` : '核对项目与入学季', open:()=>onOpenApplication('records'), icon:GraduationCap},
    {title:'整理材料', detail:w.documents.length ? `${w.documents.length} 份本地原件` : '上传成绩单等原件', open:()=>onNavigate('文档'), icon:Files},
    {title:'核对下一步', detail:'查看还缺哪些材料', open:()=>onOpenApplication('plan',applicationId), icon:FileCheck2},
  ]

  return <div className="home-dashboard">
    <div className="dashboard content-wrap">
      <section className="home-hero">
        <div className="home-hero-copy">
          <h1>想去哪所大学？</h1>
          <p>逛逛校园，看看各校有哪些专业，再去官网核对入学要求。</p>
          <button className="primary-button" onClick={()=>openDestination('')}>探索大学 <ArrowRight size={18}/></button>
        </div>
        <div className="home-hero-artwork" aria-hidden="true">
          <img src="/illustrations/campus-autumn-background.webp" width={1440} height={480} alt="" className="home-campus-art"/>
          <img src={heroAvatars[welcomeArt] ?? welcomeArt} width={540} height={720} alt="" className="home-hero-avatar"/>
        </div>
      </section>

      <div className="home-maps">
        <section className="journey-section" aria-label="申请旅程地图">
          <div className="home-section-heading">
            <div><h2>申请旅程</h2></div>
            <button className="text-action" onClick={()=>onNavigate('收藏')}>我的收藏</button>
          </div>
          <div className="journey-landscape">
            <ol className="journey-stops" role="list">{steps.map(({title,detail,open,icon:Icon})=><li key={title}>
              <button onClick={open}>
                <span className="journey-stop-icon"><Icon size={18} aria-hidden="true"/></span>
                <strong>{title}</strong><span className="journey-caption">{detail}</span>
              </button>
            </li>)}</ol>
          </div>
          {(current || task) && <div className="journey-current">
            <div>
              <span>继续准备</span>
              <strong>{current?.institution || task?.label}</strong>
              <p>{current?.programme || '查看已保留的研究'}{current?.intake ? ` · ${current.intake}` : ''}</p>
              {nextAction && <p>{nextAction}</p>}
            </div>
            {applicationId ? <div className="action-row">
              <button className="outline-button" onClick={()=>onContinue(applicationId)}>查看申请</button>
              <button className="outline-button" onClick={()=>onOpenApplication('plan',applicationId)}>查看下一步 <ArrowRight size={16}/></button>
            </div> : <button className="outline-button" onClick={()=>onContinue()}>继续研究 <ArrowRight size={16}/></button>}
          </div>}
        </section>

        <section className="destination-section" aria-label="留学目的地地图">
          <div className="home-section-heading">
            <div><h2>按目的地探索</h2><p aria-live="polite">{error ? '目录暂时未读到，你仍可打开探索重试。' :
              universities ? `收录 ${universities.length} 所大学，覆盖 ${countryCounts.size} 个国家与地区。` : '正在读取已覆盖目的地'}</p></div>
            <button className="text-action" onClick={()=>openDestination('')}>浏览全部 <ArrowRight size={16}/></button>
          </div>
          <div className="destination-layout">
            <div className="destination-map">
              <div className="destination-map-window">
                <img src="/illustrations/world-land.svg" width={1000} height={500} alt="世界陆地示意图"/>
                <div className="destination-regions" role="group" aria-label="地区">
                  {regions.map(item=>{
                    const count = item.countries.reduce((sum,country)=>sum + (countryCounts.get(country) ?? 0), 0)
                    return <button key={item.id} className="map-region" style={{left:`${item.x}%`,top:`${item.y}%`}} onClick={()=>onDestinationSelectionChange({...destinationSelection, regionId:item.id})} aria-pressed={region.id === item.id} aria-label={`${item.label}，${count} 所已收录大学`}>
                      <strong>{item.label}</strong><small>{count}</small>
                    </button>
                  })}
                </div>
              </div>
              <small className="destination-map-note">区域示意</small>
            </div>
            <div className="destination-countries">
              <div className="destination-country-heading">
                <img className="destination-guide" src={avatarSource(avatar,'portrait')} width={44} height={44} alt=""/>
                <div><h3 aria-live="polite">{region.label}</h3><p>选一个目的地，查看当地大学。</p></div>
              </div>
              <div className="destination-lists">{regions.map(item =>
                <div key={item.id} className="destination-country-grid" inert={item.id !== region.id} aria-hidden={item.id !== region.id}>
                  {item.countries.map(country=>{
                    const count = countryCounts.get(country) ?? 0
                    return <button key={country} disabled={!count} aria-current={destinationSelection.country === country ? 'true' : undefined} onClick={()=>openDestination(country)}>
                      <span>{countryNames[country] || country}</span><small>{count} 所大学</small>
                    </button>
                  })}
                </div>
              )}</div>
            </div>
          </div>
        </section>
      </div>

      {sourceChecks.length > 0 && <section className="home-source-checks" aria-label="近期来源核查">
        <div><h2>近期来源核查</h2><time dateTime={sourceChecks[0].checkedAt}>{sourceChecks[0].checkedAt.slice(0,10)}</time></div>
        <ul role="list">{sourceChecks.map(({university, links, coverage}) => <li key={university.university_id}>
          {links.map(({url, label, scope}) => <div key={url}>
            <a href={url} target="_blank" rel="noreferrer"><span lang={university.name_zh ? 'zh-CN' : 'en'}>{university.name_zh || university.name}</span> <span>{label}</span> <ExternalLink size={14} aria-hidden="true"/></a>
            {scope && <p className="section-description">{scope}</p>}
          </div>)}
          {coverage && <p className="section-description">{coverage}</p>}
        </li>)}</ul>
      </section>}
    </div>
  </div>
}
