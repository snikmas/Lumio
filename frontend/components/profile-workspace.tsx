'use client'

import {useEffect, useRef, useState} from 'react'
import type {Workspace} from '@/lib/use-workspace'
import {api, json, type Document} from '@/lib/workspace-api'
import {Heading} from './connected-workspace'

type Fields = {education:string; background:string; degree_goal:'bachelor'|'master'|'phd'|null; subject_goal:string; destinations:string[]; intake_goal:string; study_preferences:string; budget:{amount:string; currency:string; period:string}|null}
type ProfileData = {version:number; fields:Fields; documents:Document[]; extraction:{available:boolean; reason?:string}}
const empty:Fields = {education:'',background:'',degree_goal:null,subject_goal:'',destinations:[],intake_goal:'',study_preferences:'',budget:null}
const labels:Record<string,string> = {education:'教育背景',background:'相关经历与成绩',degree_goal:'目标学位',subject_goal:'学科方向',destinations:'意向国家或地区',intake_goal:'目标入学时间',study_preferences:'学习偏好与个人目标'}

export function Profile({workspace:w}:{workspace:Workspace}) {
  const [profile,setProfile]=useState<ProfileData|null>(null)
  const [fields,setFields]=useState<Fields>(empty)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [dirty,setDirty]=useState(false)
  const [loading,setLoading]=useState(true)
  const loadSequence=useRef(0)
  const [file,setFile]=useState<File|null>(null)
  const [kind,setKind]=useState('other')
  const [chosen,setChosen]=useState('')
  const fileRef=useRef<HTMLInputElement>(null)
  async function load(){const sequence=++loadSequence.current;setLoading(true);try {const p=await api<ProfileData>('/profile');if(sequence!==loadSequence.current)return;setProfile(p);setFields({...empty,...p.fields});setDirty(false);setError('')}catch(e){if(sequence===loadSequence.current)setError((e as Error).message)}finally{if(sequence===loadSequence.current)setLoading(false)}}
  useEffect(()=>{void load();return()=>{loadSequence.current++}},[])
  function edit(key:string,value:string){setFields(f=>({...f,[key]:key==='destinations'?value.split('、').map(v=>v.trim()).filter(Boolean):key==='degree_goal'?(value||null):value}));setDirty(true);setNotice('')}
  async function save(){if(!profile)return;const body={action_id:crypto.randomUUID(),expected_version:profile.version,confirmed:true,fields};await w.execute(async()=>{const p=await api<ProfileData>('/profile',json(body,'PUT'));setProfile(p);setFields({...empty,...p.fields});setDirty(false);setNotice('资料已保存。已有申请不会自动改写。')})}
  async function associate(documentId:string,version:number){if(!profile)return;const body={action_id:crypto.randomUUID(),expected_version:profile.version,document_id:documentId,document_version:version};await w.execute(async()=>{const p=await api<ProfileData>('/profile/documents',json(body));setProfile(p);setChosen('');setNotice('已关联同一份本地原件；文档内容未被提取或发送。')})}
  async function upload(){if(!file||!profile)return;const uploadId=crypto.randomUUID(),linkId=crypto.randomUUID(),expectedVersion=profile.version;let stored:Document|null=null;await w.execute(async()=>{if(!stored)stored=await api<Document>('/documents',{method:'POST',body:file,headers:{'Content-Type':'application/octet-stream','X-Document-Name':encodeURIComponent(file.name),'X-Document-Kind':kind,'X-Action-ID':uploadId}});const p=await api<ProfileData>('/profile/documents',json({action_id:linkId,expected_version:expectedVersion,document_id:stored.document_id,document_version:stored.version}));setProfile(p);setFile(null);if(fileRef.current)fileRef.current.value='';setNotice('原件已保存到文档库并关联资料。资料字段未自动填写。')})}
  const blocked=w.busy||w.uncertain||loading
  const linked=new Set(profile?.documents.map(d=>d.document_id))
  return <div className="page-content profile-content"><Heading title="我的资料" description="记录你的背景与学习方向。浏览项目不需要填写资料；所有字段均为选填。"/>
    {error&&<div role="alert" className="connection-notice">{error}<button className="outline-button" onClick={()=>void load()}>重新读取资料</button></div>}
    {notice&&<p role="status" className="success-notice">{notice}</p>}
    {!profile&&!error&&<p role="status">正在读取资料…</p>}
    {profile&&<><form className="profile-form" onSubmit={e=>{e.preventDefault();void save()}}><fieldset disabled={blocked}><legend>背景与目标</legend><div className="form-grid">{Object.entries(labels).map(([key,label])=><label key={key}>{label}{key==='degree_goal'?<select value={fields.degree_goal||''} onChange={e=>edit(key,e.target.value)}><option value="">尚未确定</option><option value="bachelor">本科</option><option value="master">硕士</option><option value="phd">博士</option></select>:['background','study_preferences'].includes(key)?<textarea value={fields[key as keyof Fields] as string} maxLength={2000} onChange={e=>edit(key,e.target.value)} rows={3}/>:<input value={key==='destinations'?fields.destinations.join('、'):fields[key as keyof Fields] as string} maxLength={200} onChange={e=>edit(key,e.target.value)}/>}</label>)}</div></fieldset>
    <fieldset disabled={blocked}><legend>预算（选填）</legend><label className="inline-label"><input type="checkbox" checked={fields.budget!==null} onChange={e=>{setFields(f=>({...f,budget:e.target.checked?{amount:'',currency:'CNY',period:'year'}:null}));setDirty(true)}}/>记录预算，比较费用时保留币种与周期</label>{fields.budget&&<div className="form-grid"><label>预算金额<input type="number" min="0.01" step="0.01" required value={fields.budget.amount} onChange={e=>{setFields(f=>({...f,budget:{...f.budget!,amount:e.target.value}}));setDirty(true)}}/></label><label>币种<select value={fields.budget.currency} onChange={e=>{setFields(f=>({...f,budget:{...f.budget!,currency:e.target.value}}));setDirty(true)}}>{['CNY','GBP','USD','EUR','SGD','AUD','HKD'].map(v=><option key={v}>{v}</option>)}</select></label><label>预算周期<select value={fields.budget.period} onChange={e=>{setFields(f=>({...f,budget:{...f.budget!,period:e.target.value}}));setDirty(true)}}><option value="year">每年</option><option value="month">每月</option><option value="total">整个课程</option></select></label></div>}</fieldset>
    <p className="section-description">点击保存即确认这些手动填写的信息。资料不是录取资格证明，也不会覆盖已审阅的申请内容。</p><div className="action-row"><button className="primary-button" disabled={blocked||!dirty}>确认并保存资料</button><button type="button" className="outline-button" disabled={blocked} onClick={()=>void load()}>重新读取已保存版本</button></div></form>
    <section className="profile-documents"><h2>关联资料原件</h2><p>原件保存在本机，与文档库使用同一份文件。关联不代表材料满足要求。</p><form className="preparation-form" onSubmit={e=>{e.preventDefault();void upload()}}><label>上传原件（最多 20 MiB）<input ref={fileRef} type="file" accept=".pdf,.docx,.jpg,.jpeg,.png" disabled={blocked} onChange={e=>setFile(e.target.files?.[0]||null)}/></label><label>文档类型<select value={kind} onChange={e=>setKind(e.target.value)}>{Object.entries({other:'其他',transcript:'成绩单',language_test:'语言成绩',cv:'简历',statement:'个人陈述'}).map(([v,l])=><option value={v} key={v}>{l}</option>)}</select></label><button className="primary-button" disabled={!file||blocked}>上传并关联资料</button></form>
    <form className="preparation-form" onSubmit={e=>{e.preventDefault();const doc=w.documents.find(d=>d.document_id===chosen);if(doc)void associate(doc.document_id,doc.version)}}><label>从文档库选择已有原件<select value={chosen} disabled={blocked} onChange={e=>setChosen(e.target.value)}><option value="">选择原件</option>{w.documents.filter(d=>!linked.has(d.document_id)).map(d=><option value={d.document_id} key={d.document_id}>{d.filename} · 版本 {d.version}</option>)}</select></label><button className="outline-button" disabled={!chosen||blocked}>关联已有原件</button></form>
    {profile.documents.length?<ul className="profile-document-list">{profile.documents.map(d=><li key={d.document_id}><a href={`/api/documents/${d.document_id}/download`}>{d.filename}</a><span>版本 {d.version} · 本地原件</span></li>)}</ul>:<p className="section-description">尚未关联资料原件。</p>}</section>
    <section className="availability-note"><h2>上传后自动填写：尚未提供</h2><p>目前只保存和关联原件，不读取文档内容。文档提取仍需单独的处理授权、来源标注、冲突检查和逐项确认流程；请先手动填写资料。</p></section></>}
  </div>
}

type SnapshotPreview={target_id?:string;expected_profile_version:number; expected_application_version:number; changes:{key:string;previous:unknown;proposed:unknown;status:string}[]; warnings:string[];profile:{documents:Document[]}}
export function ProfileSnapshot({workspace:w}:{workspace:Workspace}) {
  const [preview,setPreview]=useState<SnapshotPreview|null>(null),[error,setError]=useState(''),[done,setDone]=useState(false)
  const identity=useRef({id:w.applicationId,version:w.detail?.application.version});identity.current={id:w.applicationId,version:w.detail?.application.version}
  const request=useRef(0)
  useEffect(()=>{request.current++;setPreview(null);setError('');setDone(false);return()=>{request.current++}},[w.applicationId,w.detail?.application.version])
  async function review(){if(!w.detail)return;const id=w.detail.application.application_id,version=w.detail.application.version,sequence=++request.current;try{const result=await api<SnapshotPreview>(`/applications/${id}/profile-snapshot`);if(sequence!==request.current||identity.current.id!==id||identity.current.version!==version)return;setPreview({...result,target_id:id});setError('')}catch(e){if(sequence===request.current)setError((e as Error).message)}}
  async function apply(){if(!w.detail||!preview||preview.target_id!==w.detail.application.application_id||preview.expected_application_version!==w.detail.application.version)return;const id=preview.target_id,body={action_id:crypto.randomUUID(),expected_profile_version:preview.expected_profile_version,expected_application_version:preview.expected_application_version,confirmed:true};await w.execute(async()=>{await api(`/applications/${id}/profile-snapshot`,json(body));setPreview(null);setDone(true)})}
  return <section className="profile-snapshot"><h2>使用已确认的个人资料</h2><p>先查看资料快照，再明确应用到这份申请。以后修改资料不会自动改写本申请。</p><button className="outline-button" disabled={w.busy||w.uncertain} onClick={()=>void review()}>预览个人资料快照</button>{error&&<p role="alert">{error}</p>}{done&&<p role="status">资料快照已保存到当前申请。</p>}{preview&&<div className="snapshot-review"><p>资料版本 {preview.expected_profile_version} · 申请版本 {preview.expected_application_version}</p><h3>将使用的资料字段</h3><dl className="snapshot-fields">{preview.changes.map(c=><div key={c.key}><dt>{labels[c.key.replace(/^profile\./,'')]||({budget:'预算'} as Record<string,string>)[c.key]||c.key}</dt><dd>已保存：{formatValue(c.previous)}</dd><dd>拟使用：{formatValue(c.proposed)}</dd><dd>{c.status==='unchanged'?'无变化':'请核对变更'}</dd></div>)}</dl><h3>将关联的资料原件</h3>{preview.profile.documents.length?<ul>{preview.profile.documents.map(doc=><li key={doc.document_id}>{doc.filename} · 版本 {doc.version} · {w.detail?.documents.some(d=>d.document_id===doc.document_id)?'已关联到本申请':'确认后新增关联'}</li>)}</ul>:<p>这份资料没有关联原件。</p>}{preview.warnings.map((text,i)=><p className="connection-notice" key={i}>{text}</p>)}<p>仅复用已确认事实，不确认录取资格或材料满足情况。</p><button className="primary-button" disabled={w.busy||w.uncertain} onClick={()=>void apply()}>确认应用这份资料快照</button><button className="outline-button" onClick={()=>setPreview(null)}>取消</button></div>}</section>
}

function formatValue(value:unknown):string {if(value===null||value===undefined||value==='')return '未填写';if(Array.isArray(value))return value.join('、')||'未填写';if(typeof value==='object'){const v=value as {amount?:string;currency?:string;period?:string};return `${v.amount||''} ${v.currency||''} ${{year:'每年',month:'每月',total:'整个课程'}[v.period||'']||''}`};return ({bachelor:'本科',master:'硕士',phd:'博士'} as Record<string,string>)[String(value)]||String(value)}
