'use client'

import {useState} from 'react'
import {Activity, History, UsersRound} from 'lucide-react'
import {currentLanguage} from '@/lib/language'
import {useAcademicLabel,useApplicationLabel} from '@/lib/academic-names'
import type {Workspace} from '@/lib/use-workspace'
import type {HomeJourney} from '@/lib/home-journey'
import styles from './pen-workspace.module.css'
import {AssessmentPanel} from './assessment-panel'

type EvidenceProps = {
  workspace: Workspace
  journey: HomeJourney
  onOpenAction: (id?: string, requirementId?: string) => void
  onApplications: () => void
  onExplore: () => void
  onDocuments: () => void
}
type ReviewProps = {onWriting: () => void} & ({matches: true} | ({matches?: false} & EvidenceProps))

function ApplicationEvidence({workspace:w,journey,onOpenAction,onApplications,onExplore,onDocuments}:EvidenceProps) {
  const en=currentLanguage()==='en'
  const label=useAcademicLabel()
  const applicationLabel=useApplicationLabel()
  const selected=w.applications.find(app=>app.application_id===w.applicationId)
  const recorded=selected?journey.applications.find(app=>app.application_id===selected.application_id&&app.version===selected.version):undefined
  const detail=selected&&w.detail?.application.application_id===selected.application_id&&w.detail.application.version===selected.version?w.detail:null
  const requirements=recorded?.requirements??[]
  const outstanding=requirements.filter(item=>!item.complete)
  return <section className={styles.reviewEvidence} aria-labelledby="review-evidence-heading">
    <h2 id="review-evidence-heading">{en?'Your application evidence':'申请证据记录'}</h2>
    <p>{en?'Recorded requirements and linked files, not an admissions assessment. Completing this checklist does not establish eligibility or admissions readiness.':'这里显示已记录的要求与关联文件，不是录取评估。完成清单不代表符合资格或已准备好申请。'}</p>
    {w.recordsReadError?<div role="alert"><p>{en?'Application records are unavailable, not empty.':'申请记录暂不可用，不代表没有记录。'}</p><button className="outline-button" onClick={()=>void w.refresh()}>{en?'Reload records':'重新读取记录'}</button></div>:!w.recordsLoaded?<p role="status">{en?'Loading application records…':'正在读取申请记录…'}</p>:<>
      {w.applications.length>0&&<label className={styles.reviewSelector}>{en?'Selected application':'所选申请'}<select value={w.applicationId??''} onChange={event=>w.selectApplication(event.target.value||null)}><option value="">{en?'Choose an application':'选择申请'}</option>{w.applications.map(app=><option key={app.application_id} value={app.application_id}>{applicationLabel(app.draft.target,app.draft.application_kind,app.draft.scholarships.find(item=>item.scholarship_id===app.draft.scholarship_target_id)?.name)}</option>)}</select></label>}
      {!selected?<div><h3>{w.applicationId?(en?'Selected application is unavailable':'所选申请暂不可用'):w.applications.length?(en?'Choose an application to review its records':'选择申请，查看对应记录'):(en?'No applications yet':'暂无申请')}</h3><p>{en?'Save a preparation preview to create an application. Saved universities and drafts alone are not applications.':'确认保存准备预览后才会创建申请。大学收藏与文稿本身不是申请。'}</p><div className="action-row"><button className="outline-button" onClick={onApplications}>{en?'Open application preparation':'打开申请准备'}</button><button className="outline-button" onClick={onExplore}>{en?'Explore universities':'探索大学'}</button></div></div>:<>
        <h3>{applicationLabel(selected.draft.target,selected.draft.application_kind,recorded?.scholarship_name)}</h3>
        <div className={styles.evidenceRisk}><section><h3>{en?'Recorded requirements':'已记录的要求'}</h3>
          {journey.status==='loading'?<p role="status">{en?'Loading requirement progress…':'正在读取要求进度…'}</p>:journey.status==='error'||!recorded?<div role="alert"><p>{en?'Current requirement progress is unavailable.':'当前要求进度暂不可用。'}</p><button className="outline-button" onClick={journey.refresh}>{en?'Reload progress':'重新读取进度'}</button></div>:<>
            <p>{requirements.length?en?`${requirements.length-outstanding.length} of ${requirements.length} recorded requirements complete`:`已完成 ${requirements.length-outstanding.length} / ${requirements.length} 项已记录要求`:en?'No requirements recorded yet.':'尚未记录要求。'}</p>
            {requirements.length>0&&<progress aria-label={en?'Recorded requirements complete':'已完成的要求'} max={requirements.length} value={requirements.length-outstanding.length}/>}
            <h4>{en?'Outstanding requirements':'未完成的要求'}</h4>
            {outstanding.length?<ul className={styles.evidenceList}>{outstanding.map(item=><li key={item.requirement_id}><span>{label(item.text)}</span><button className="outline-button" onClick={()=>onOpenAction(selected.application_id,item.requirement_id)}>{en?'Open requirement':'打开要求'}</button></li>)}</ul>:<p>{requirements.length?(en?'No outstanding recorded requirements. Check the official instructions for anything not recorded here.':'已记录的要求中没有未完成项。仍需核对官方说明，确认是否有未记录的事项。'):(en?'Open preparation to inspect the official requirements.':'打开申请准备，查看官方要求。')}</p>}
          </>}
          <button className="outline-button" onClick={()=>onOpenAction(selected.application_id)}>{en?'Open application preparation':'打开申请准备'}</button>
        </section><section><h3>{en?'Linked documents':'关联文档'}</h3>
          {!detail?<><p role="status">{en?'Selected application document details are not available. No document count is inferred.':'所选申请的文档详情暂不可用，不会推测文档数量。'}</p><button className="outline-button" onClick={()=>void w.refresh()}>{en?'Reload document details':'重新读取文档详情'}</button></>:<><p>{en?`${detail.documents.length} documents linked to this application`:`此申请关联了 ${detail.documents.length} 份文档`}</p>{detail.documents.length?<ul className={styles.evidenceList}>{detail.documents.map(document=><li key={document.document_id}><span>{document.display_name||document.filename}<small>{document.kind}</small></span></li>)}</ul>:<p>{en?'No documents linked to this application. Files elsewhere in the workspace are not counted.':'此申请尚未关联文档。工作台中的其他文件不计入此处。'}</p>}</>}
          <p>{en?'A linked file is not verified evidence or proof of submission to the institution.':'关联文件不代表证据已核实，也不代表已提交给学校。'}</p><button className="outline-button" onClick={onDocuments}>{en?'Manage documents':'管理文档'}</button>
        </section></div>
      </>}
    </>}
  </section>
}

export default function PenReview(props:ReviewProps) {
  const [tab,setTab]=useState<'Analysis'|'Reader panel'|'History'>('Analysis')
  const en=currentLanguage()==='en'
  if(props.matches) return <section className={styles.review}>
    <header><h1>{en?'Your matches':'项目匹配'}</h1><p>{en?'Compare sourced course and scholarship requirements with the facts you have confirmed.':'将有来源的项目与奖学金要求与已确认的个人资料进行比较。'}</p></header>
    <AssessmentPanel kind="matches"/>
  </section>
  return <section className={styles.review}>
    <nav className={styles.tabs} aria-label={en?'Review sections':'审阅栏目'}>{(['Analysis','Reader panel','History'] as const).map(value=><button key={value} aria-current={value===tab?'page':undefined} onClick={()=>setTab(value)}>{value==='Analysis'?<Activity size={14}/>:value==='Reader panel'?<UsersRound size={14}/>:<History size={14}/>}<span>{en?value:value==='Analysis'?'分析':value==='Reader panel'?'多角度审阅':'历史'}</span></button>)}</nav>
    <header><h1>{tab==='History'?(en?'Review history':'审阅历史'):tab==='Reader panel'?(en?'Four readers. Different perspectives.':'四种视角，各有侧重。'):(en?'Profile review':'资料审阅')}</h1><p>{en?'Look at your experience from four perspectives, find gaps in the evidence, and choose what to work on next.':'从四种视角审阅经历，找出证据中的空缺，选择下一步行动。'}</p></header>
    {tab==='Analysis'&&<ApplicationEvidence {...props}/>}
    <AssessmentPanel kind="profile_review" disabled={props.workspace.busy||props.workspace.uncertain} view={tab==='History'?'history':tab==='Reader panel'?'readers':'all'}/>
    <div className={styles.reviewAction}><div><strong>{en?'Turn the review into your own writing':'将审阅意见转化为自己的表达'}</strong><p>{en?'Keep your prompt, draft and saved revisions together.':'将写作要求、文稿与历史版本保存在一起。'}</p></div><button className="outline-button" onClick={props.onWriting}>{en?'Open writing workspace':'打开写作工作区'}</button></div>
  </section>
}
