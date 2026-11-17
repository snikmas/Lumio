'use client'

import {useEffect, useRef, useState} from 'react'
import {api, ApiError, json} from '@/lib/workspace-api'
import type {Workspace} from '@/lib/use-workspace'

type Revision={version:number;text:string;kind:string;created_at:string;proposal_id:string|null}
type Proposal={proposal_id:string;base_version:number;before:string;text:string;status:string;changed:boolean;stale:boolean;feedback:{counts:{paragraphs:number;english_words:number;han_characters:number};checks:string[];review_prompts:string[];limitations:string}}
type Draft={draft_id:string;title:string;version:number;text:string;original:Revision;versions:Omit<Revision,'text'>[];proposal:Proposal|null}
type Listing={entries:{draft_id:string;title:string;version:number}[];total_count:number;next_offset:number|null}

export default function WritingWorkspace({workspace:w,onDirtyChange}:{workspace:Workspace;onDirtyChange?:(dirty:boolean)=>void}) {
  const [listing,setListing]=useState<Listing>({entries:[],total_count:0,next_offset:null})
  const [offset,setOffset]=useState(0)
  const [draft,setDraft]=useState<Draft|null>(null)
  const [title,setTitle]=useState('')
  const [text,setText]=useState('')
  const [history,setHistory]=useState<Revision|null>(null)
  const [readError,setReadError]=useState('')
  const [notice,setNotice]=useState('')
  const [needsReview,setNeedsReview]=useState(false)
  const [loading,setLoading]=useState(false)
  const generation=useRef(0)
  const listingGeneration=useRef(0)
  const listingPage=useRef(offset)
  listingPage.current=offset
  const mounted=useRef(true)
  const blocked=w.busy||w.uncertain||loading
  const dirty=draft?text!==draft.text:Boolean(text||title)
  const dirtyCallback=useRef(onDirtyChange)
  dirtyCallback.current=onDirtyChange
  useEffect(()=>{dirtyCallback.current?.(dirty)},[dirty])
  useEffect(()=>()=>dirtyCallback.current?.(false),[])
  useEffect(()=>{
    if(!dirty)return
    const preventLoss=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=''}
    window.addEventListener('beforeunload',preventLoss)
    return()=>window.removeEventListener('beforeunload',preventLoss)
  },[dirty])

  async function loadList(page=listingPage.current){
    const request=++listingGeneration.current
    const current=()=>mounted.current&&request===listingGeneration.current&&page===listingPage.current
    try{
      const result=await api<Listing>(`/writing?limit=20&offset=${page}`)
      if(current()){setListing(result);setReadError('')}
    }catch(error){
      if(current()){setReadError((error as Error).message);throw error}
    }
  }
  useEffect(()=>{
    mounted.current=true
    return()=>{mounted.current=false;generation.current++;listingGeneration.current++}
  },[])
  useEffect(()=>{void loadList(offset).catch(()=>{})},[offset])

  async function open(id:string,keepEditor=false){
    const request=++generation.current
    setLoading(true);setReadError('')
    try {
      const result=await api<Draft>(`/writing/${id}`)
      if(!mounted.current||request!==generation.current)return
      setDraft(result);setTitle(result.title);setHistory(null)
      if(keepEditor)setNeedsReview(true)
      else {setText(result.text);setNeedsReview(false)}
    }catch(error){if(mounted.current&&request===generation.current)setReadError((error as Error).message)}
    finally{if(mounted.current&&request===generation.current)setLoading(false)}
  }
  function fresh(){generation.current++;setDraft(null);setTitle('');setText('');setHistory(null);setNeedsReview(false);setNotice('');setReadError('')}
  async function mutation(path:string,body:object,method='POST'){
    const request=++generation.current
    const options=json({action_id:crypto.randomUUID(),...body},method)
    return w.execute(async()=>{
      try {
        const result=await api<Draft>(path,options)
        if(mounted.current&&request===generation.current){setDraft(result);setTitle(result.title);setText(result.text);setHistory(null);setNeedsReview(false);setNotice('已保存在本地；原稿与历史版本保留。')}
        await loadList()
      }catch(error){
        if(mounted.current&&request===generation.current&&error instanceof ApiError&&error.code==='writing_conflict')setNeedsReview(true)
        throw error
      }
    })
  }
  async function save(){
    if(draft)await mutation(`/writing/${draft.draft_id}`,{text,expected_version:draft.version},'PUT')
    else await mutation('/writing',{title,text})
  }
  async function propose(){if(draft)await mutation(`/writing/${draft.draft_id}/proposals`,{expected_version:draft.version})}
  async function decide(decision:'accept'|'reject'){
    if(draft?.proposal)await mutation(`/writing/${draft.draft_id}/proposals/${draft.proposal.proposal_id}/decision`,{expected_version:draft.version,decision})
  }
  async function loadVersion(version:number){
    if(!draft)return
    const request=++generation.current
    try{const result=await api<Revision>(`/writing/${draft.draft_id}/versions/${version}`);if(mounted.current&&request===generation.current)setHistory(result)}
    catch(error){if(mounted.current&&request===generation.current)setReadError((error as Error).message)}
  }
  const proposal=draft?.proposal
  return <div className="page-content writing-workspace">
    <div className="page-heading"><div><h1>写作</h1><p>保留自己的原稿，逐版修改。反馈与格式建议在本地完成，不调用 AI，也不上传内容。</p></div></div>
    {(readError||notice)&&<p className="connection-notice" role="status">{readError||notice}</p>}
    <div className="writing-layout">
      <section className="content-panel writing-list" aria-label="本地文稿">
        <div className="action-row"><h2>本地文稿 · {listing.total_count}</h2><button className="outline-button" disabled={blocked||dirty} onClick={fresh}>新文稿</button></div>
        {!listing.entries.length?<p>还没有保存文稿。可先写几句话，再逐步补充。</p>:<ul>{listing.entries.map(item=><li key={item.draft_id}><button className="outline-button" aria-pressed={draft?.draft_id===item.draft_id} disabled={blocked||dirty} onClick={()=>void open(item.draft_id)}>{item.title} · v{item.version}</button></li>)}</ul>}
        <div className="action-row"><button className="outline-button" disabled={blocked||offset===0} onClick={()=>setOffset(Math.max(0,offset-20))}>上一页</button><button className="outline-button" disabled={blocked||listing.next_offset===null} onClick={()=>setOffset(listing.next_offset!)}>下一页</button></div>
      </section>
      <section className="content-panel writing-editor" aria-label="文稿编辑">
        <h2>{draft?`${draft.title} · v${draft.version}`:'新文稿'}</h2>
        {!draft&&<label>文稿标题<input aria-label="文稿标题" value={title} maxLength={120} disabled={blocked} onChange={e=>setTitle(e.target.value)}/></label>}
        <label>文稿内容<textarea aria-label="文稿内容" rows={14} value={text} maxLength={20000} disabled={blocked} onChange={e=>{setText(e.target.value);setNotice('')}}/></label>
        <p className="section-description">{draft?'保存修改会新增手动修订，不会覆盖原始保存稿。':'首次保存的文字将作为原始保存稿保留。'} 20000 字符为本地存储上限，不是作文要求。</p>
        {dirty&&<div className="action-row"><p>切换文稿前请先保存，或明确放弃本次未保存编辑。</p><button className="outline-button" disabled={blocked} onClick={()=>{if(draft){setText(draft.text);setNeedsReview(false)}else fresh()}}>放弃未保存编辑</button></div>}
        <div className="action-row"><button className="primary-button" disabled={blocked||!text.trim()||(!draft&&!title.trim())||(Boolean(draft)&&!dirty)||needsReview} onClick={()=>void save()}>{draft?'保存新修订':'保存原稿'}</button>{draft&&<button className="outline-button" disabled={blocked||dirty||needsReview} onClick={()=>void propose()}>获取本地结构反馈与格式建议</button>}</div>
        {draft&&dirty&&!needsReview&&<p>先保存当前编辑，再为这个保存版本获取反馈。</p>}
        {draft&&needsReview&&<div className="connection-notice"><p>保存稿发生冲突，编辑文字保留。先重新读取并对照最新保存稿，再决定如何继续。</p><button className="outline-button" disabled={blocked} onClick={()=>void open(draft.draft_id,true)}>读取最新保存稿，保留编辑文字</button><details><summary>当前已读取的保存稿 · v{draft.version}</summary><pre>{draft.text}</pre></details><div className="action-row"><button className="outline-button" disabled={blocked} onClick={()=>{setText(draft.text);setNeedsReview(false)}}>使用已读取的保存稿</button><button className="outline-button" disabled={blocked} onClick={()=>setNeedsReview(false)}>已对照，继续编辑我的文字</button></div></div>}
        {draft&&<>
          <div className="action-row"><a className="outline-button" href={`/api/writing/${draft.draft_id}/export?version=original`}>导出原稿 TXT</a><a className="outline-button" href={`/api/writing/${draft.draft_id}/export?version=current`}>导出当前稿 TXT</a></div>
          <details><summary>原始保存稿 · v1</summary><pre>{draft.original.text}</pre></details>
          <label>查看历史版本<select aria-label="查看历史版本" value={history?.version||''} disabled={blocked} onChange={e=>void loadVersion(Number(e.target.value))}><option value="" disabled>选择一个已保存版本</option>{draft.versions.map(item=><option key={item.version} value={item.version}>v{item.version} · {item.kind==='original'?'原稿':item.kind==='accepted'?'接受的格式建议':'手动修订'}</option>)}</select></label>
          {history&&<div className="writing-history"><h3>历史版本 v{history.version} · 只读</h3><pre>{history.text}</pre><a className="outline-button" href={`/api/writing/${draft.draft_id}/export?version=${history.version}`}>导出此版本 TXT</a></div>}
        </>}
      </section>
    </div>
    {proposal&&<section className="content-panel writing-review" aria-label="本地反馈与建议预览">
      <h2>本地结构自查 · 基于 v{proposal.base_version}</h2>
      <p>{proposal.feedback.limitations}</p><p>段落 {proposal.feedback.counts.paragraphs} · 英文词（近似）{proposal.feedback.counts.english_words} · 汉字 {proposal.feedback.counts.han_characters}</p>
      {proposal.feedback.checks.length>0&&<ul>{proposal.feedback.checks.map(item=><li key={item}>{item}</li>)}</ul>}
      <h3>请自己核对</h3><ul>{proposal.feedback.review_prompts.map(item=><li key={item}>{item}</li>)}</ul>
      <h3>格式整理预览</h3><p>仅整理行尾空格、首尾空白与多余连续空行，不增加或改写经历、观点及事实。</p>
      <div className="writing-comparison"><div><h4>整理前</h4><pre>{proposal.before}</pre></div><div><h4>建议版本</h4><pre>{proposal.text}</pre></div></div>
      {proposal.status==='proposed'?<>{proposal.stale?<p>原稿已更新，这份旧建议不能接受。请为最新保存版本重新获取反馈。</p>:!proposal.changed?<p>没有可自动整理的格式变化。可依据自查问题手动修订。</p>:<p>确认接受后会保留原稿，并新增一个版本。</p>}<div className="action-row"><button className="primary-button" disabled={blocked||dirty||needsReview||proposal.stale||!proposal.changed} onClick={()=>void decide('accept')}>接受格式建议并保存新版本</button><button className="outline-button" disabled={blocked||dirty||needsReview} onClick={()=>void decide('reject')}>拒绝这份建议</button></div></>:<p>{proposal.status==='accepted'?'这份格式建议已接受，版本记录已保留。':'这份建议已拒绝，文稿保持原样。'}</p>}
    </section>}
  </div>
}
