'use client'

import {useEffect, useState} from 'react'
import {z} from 'zod/v4'
import {copy} from '@/lib/preparation-labels'
import {fundingActions, fundingActionText, fundingNotice} from '@/lib/funding-rule-text'
import {api, ApiError, json} from '@/lib/workspace-api'

const ruleSchema = z.object({award_key:z.string(), intake:z.string(), applicant_category:z.string(), action:z.enum(fundingActions), scope:z.enum(['single_university','all_awards']), text:z.string()})
const viewSchema = z.object({
  action:z.enum(fundingActions), application_version:z.number(), reviews:z.array(z.object({token:z.string(), reviewed:z.boolean()})), rules:z.array(ruleSchema), source_urls:z.array(z.string()),
  conflicts:z.array(z.object({application_id:z.string(),institution:z.string().nullable(),phase:z.enum(fundingActions),rule:z.string(),rule_application_id:z.string(),rule_award:z.string(),rule_institution:z.string().nullable(),source_urls:z.array(z.string())})),
  unknowns:z.array(z.string()), linked_admission_id:z.string().nullable(),
  dependency:z.object({consideration:z.enum(['automatic','separate_application','unknown']),portal_url:z.string().nullable(),account:z.string().nullable(),required_application_number:z.string().nullable(),prerequisite:z.string().nullable(),deadline_text:z.string().nullable()}).nullable(),
}).refine(value => value.reviews.length === value.rules.length)
type View = z.infer<typeof viewSchema>

export function FundingRulesPanel({applicationId,revision}:{applicationId:string;revision:number}) {
  const [open,setOpen]=useState(false),[action,setAction]=useState<View['action']>('applying')
  const [view,setView]=useState<View|null>(null),[error,setError]=useState<'read'|'confirm'|null>(null),[retry,setRetry]=useState(0)
  useEffect(()=>{
    if(!open)return
    let current=true
    setView(null);setError(null)
    void api(`/applications/${encodeURIComponent(applicationId)}/funding-rules?action=${action}`,viewSchema)
      .then(result=>{if(current)setView(result)})
      .catch(error=>{
        if (!(error instanceof ApiError)) throw error
        if(current)setError('read')
      })
    return ()=>{current=false}
  },[applicationId,revision,action,open,retry])
  async function confirm(token:string) {
    if(!view)return
    try {
      await api(`/applications/${encodeURIComponent(applicationId)}/funding-rules/confirm`,viewSchema,
        json({expected_version:view.application_version,review_token:token,checked_official_source_and_scope:true}))
      setRetry(value=>value+1)
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      setView(null)
      setError('confirm')
    }
  }
  return <details open={open} onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>{copy('Funding steps and award conflicts','奖学金申请步骤与冲突')}</summary>
    <label>{copy('Check rules for','核对规则')} <select value={action} onChange={event=>{
      setAction(z.enum(fundingActions).parse(event.target.value))
    }}>
      {fundingActions.map(stage=><option key={stage} value={stage}>{fundingActionText(stage)}</option>)}
    </select></label>
    <p>{copy('A limit on receiving awards may still allow you to apply. Other admission applications stay available.',
      '限制同时领取多项资助，不一定限制同时申请。你仍可办理其他入学申请。')}</p>
    {error&&<p role="alert">{error==='read'
      ?copy('Couldn’t check the rules. Refresh before relying on them.', '未能核对规则，请刷新后再查看。')
      :copy('Rule changed or review failed. Recheck the official terms.', '规则已更新或确认失败。请重新核对官方条款。')}</p>}
    {!view&&!error&&<p role="status">{copy('Checking award rules…','正在核对奖学金规则…')}</p>}
    <button type="button" className="outline-button" onClick={()=>setRetry(value=>value+1)}>{copy('Recheck current records','重新核对当前记录')}</button>
    {view&&<>
      {view.conflicts.map(conflict=><div role="alert" key={`${conflict.application_id}:${conflict.rule_application_id}:${conflict.rule}`}>
        <p><strong>{copy('Resolve this conflict first','请先处理冲突')}</strong> · {conflict.institution||copy('Another university','其他大学')} · {fundingActionText(conflict.phase)} · {copy('Application','申请编号')} {conflict.application_id}</p>
        <p>{copy('Rule from ', '规则来源：')}{conflict.rule_award}
          {conflict.rule_institution && ` · ${conflict.rule_institution}`}</p>
        <p>{conflict.rule}</p>
        {conflict.source_urls.map(url=><p key={url}><a href={url} target="_blank" rel="noreferrer">{copy('Read the official restriction','查看官方限制')}</a></p>)}
      </div>)}
      {view.conflicts.length>0&&<p>{copy('Choose one award or check with the university. Confirm the other application’s status before updating it.',
        '请选择一项奖学金，或先向学校核实。确认另一份申请的实际进度后再更新。')}</p>}
      {view.unknowns.map(text=><p role="status" key={text}>{fundingNotice(text)}</p>)}
      {view.source_urls.map(url=><p key={url}><a href={url} target="_blank" rel="noreferrer">{copy('Read award instructions','查看奖学金说明')}</a></p>)}
      {view.rules.length>0&&<details>
        <summary>{copy('Check rules and who they cover','核对规则及适用范围')}</summary>
        <p>{copy('Confirming a rule records your review only. It grants no access to files or accounts and sends no inquiries or applications.',
          '确认只会记录你的核对结果，不会授权访问文件或账户，也不会发送咨询邮件或提交申请。')}</p>
        <ul>{view.rules.map((rule,index)=><li key={index}>
          {fundingActionText(rule.action)} · {rule.text}<br/>
          {rule.award_key} · {rule.intake} · {rule.applicant_category} · {rule.scope==='single_university'?copy('One university','限一所大学'):copy('All awards','所有奖学金')}
          {view.reviews[index].reviewed?<p>{copy('Source and scope reviewed','已核对来源和适用范围')}</p>
            :<p><button type="button" className="outline-button" onClick={()=>void confirm(view.reviews[index].token)}>
              {copy('I checked this rule, award, intake and applicant category against the official source',
                '我已对照官方来源核实这条规则、奖学金、入学批次和申请人类别')}
            </button></p>}
        </li>)}</ul>
      </details>}
      <h4>{copy('How to apply','申请方式')}</h4>
      {view.dependency?<AwardSteps dependency={view.dependency}/>:<p>{copy(
        'Portal, account, admission number, award consideration and deadline are unconfirmed. Check the official instructions or ask Wren to draft an inquiry for your approval.',
        '申请入口、账户、入学申请编号、评选方式和截止日期均待核实。请查阅官方说明，或让小渡起草咨询邮件供你确认。')}</p>}
      {view.linked_admission_id&&<p>{copy('Linked admission reference: ','关联入学申请编号：')}{view.linked_admission_id}
        {copy('. Check its deadline and decision separately.', '。请单独核对该申请的截止日期和录取结果。')}</p>}
    </>}
  </details>
}

function AwardSteps({dependency}: {dependency: NonNullable<View['dependency']>}) {
  return <>
    <p>{dependency.consideration==='automatic'?copy('Admission includes automatic award consideration.', '提交入学申请后将自动参与奖学金评选。')
      :dependency.consideration==='separate_application'?copy('Apply for this award separately.', '这项奖学金需单独申请。')
        :copy('Check whether you need to apply separately.', '请核实是否需要单独申请。')}</p>
    <p>{copy('Check your intake’s official instructions before opening the portal or creating an account.',
      '打开申请系统或注册账户前，请核对本入学批次的官方说明。')}</p>
    {dependency.portal_url&&<p><a href={dependency.portal_url} target="_blank" rel="noreferrer">
      {copy('Open the recorded award portal','打开已记录的奖学金申请入口')}</a> · {copy('Apply manually','需自行申请')}</p>}
    <p>{copy('Account: ','账户：')}{dependency.account||copy('Check if required.', '是否需要账户待核实。')}</p>
    <p>{copy('Admission application number: ','入学申请编号：')}{dependency.required_application_number||copy('Check if required.', '是否需要编号待核实。')}</p>
    <p>{dependency.prerequisite||copy('Check prerequisites.', '请核对前置条件。')}</p>
    <p>{copy('Award deadline: ','奖学金截止日期：')}{dependency.deadline_text||copy('Unconfirmed. Check official instructions.', '待核实，请查看官方说明。')}</p>
  </>
}
