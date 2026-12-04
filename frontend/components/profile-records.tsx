'use client'

import {currentLanguage} from '../lib/language'
import {profileRecordKeys, type ProfileFields, type ProfileRecord, type ProfileRecordKey} from '../lib/profile-editor'
import type {Document} from '../lib/workspace-api'
import styles from './profile-records.module.css'

const text = (en: string, zh: string) => currentLanguage() === 'en' ? en : zh
const titles: Record<ProfileRecordKey, [string, string]> = {
  education_records: ['Education records', '教育记录'], test_scores: ['Test scores', '考试成绩'],
  languages: ['Languages', '语言能力'], experiences: ['Experience records', '经历记录'], referees: ['Referees', '推荐人'],
}
export const recordTitle = (key: ProfileRecordKey) => text(...titles[key])
type FieldSpec = {key: string; en: string; zh: string; required?: boolean; long?: boolean; type?: string; max?: number}
const specs: Record<ProfileRecordKey, FieldSpec[]> = {
  education_records: [
    {key:'institution',en:'Institution',zh:'院校',required:true}, {key:'degree',en:'Degree',zh:'学位',required:true},
    {key:'dates',en:'Study dates',zh:'就读日期'}, {key:'grade_scale',en:'Grade / original grading scale',zh:'成绩与原评分标准'},
    {key:'relevant_modules',en:'Relevant modules',zh:'相关课程',long:true},
  ],
  test_scores: [{key:'test_date',en:'Test date',zh:'考试日期',type:'date'}],
  languages: [{key:'language',en:'Language',zh:'语言',required:true}],
  experiences: [
    {key:'role',en:'Role / project',zh:'角色或项目',required:true}, {key:'organisation',en:'Organisation',zh:'组织'},
    {key:'dates',en:'Dates',zh:'日期'}, {key:'contribution',en:'Your contribution',zh:'你的贡献',required:true,long:true},
    {key:'outcome',en:'Outcome',zh:'成果',long:true}, {key:'evidence',en:'Evidence / referee note',zh:'证据或推荐人备注',long:true},
  ],
  referees: [
    {key:'name',en:'Referee name',zh:'推荐人姓名',required:true}, {key:'relationship',en:'Relationship',zh:'关系',required:true},
    {key:'email',en:'Email',zh:'邮箱',type:'email',max:254}, {key:'application_note',en:'Supporting application / note',zh:'支持的申请或备注',long:true},
  ],
}
const value = (row: ProfileRecord, key: string) => typeof row[key] === 'string' || typeof row[key] === 'number' ? String(row[key]) : ''
const testNames: Record<string, string> = {IELTS:'IELTS (0–9)', TOEFL_iBT:'TOEFL iBT (0–120)', GRE:'GRE', custom:'Other / custom'}
const componentNames: Record<string, [string,string]> = {
  listening:['Listening','听力'],reading:['Reading','阅读'],writing:['Writing','写作'],speaking:['Speaking','口语'],
  quantitative:['Quantitative','数学'],verbal:['Verbal','语文'],analytical_writing:['Analytical Writing','分析性写作'],
}

export function ProfileRecords({fields, documents, section, editing=false, disabled=false, onChange, onEdit, errors={}}: {
  fields: Pick<ProfileFields, ProfileRecordKey>; documents: Document[]; section: 'facts'|'experience'; editing?: boolean; disabled?: boolean
  errors?: Partial<Record<ProfileRecordKey, string>>
  onChange?: (patch: Pick<ProfileFields, ProfileRecordKey>) => void; onEdit?: (key: ProfileRecordKey, id?: string) => void
}) {
  const keys = profileRecordKeys.filter(key => section === 'experience' ? key === 'experiences' || key === 'referees' : key !== 'experiences')
  return <div className={styles.sections}>{keys.map(key => {
    const records = fields[key] ?? []
    const replace = (id: string, patch: Partial<ProfileRecord>) => onChange?.({[key]:records.map(row => row.id === id ? {...row,...patch} : row)})
    return <section className={styles.section} key={key} id={editing ? `profile-records-${key}` : undefined} aria-label={recordTitle(key)}>
      <header className={styles.heading}><h2>{recordTitle(key)}</h2>{editing
        ? <button type="button" className="outline-button" disabled={disabled || records.length >= 30} onClick={() => {
          const id = crypto.randomUUID()
          onChange?.({[key]:[...records,{id}]})
          requestAnimationFrame(() => document.getElementById(`profile-record-${id}`)?.querySelector<HTMLInputElement>('input, select')?.focus())
        }}>{text('Add record','添加记录')}</button>
        : <button type="button" className="outline-button" onClick={() => onEdit?.(key)}>{records.length ? text('Edit','编辑') : text('Add','添加')}</button>}
      </header>
      {editing && errors[key] && <p role="alert" className={styles.error}>{errors[key]}</p>}
      {key === 'languages' && <p className={styles.hint}>{text('Choose self-assessed or certified explicitly. A CV description does not establish certification.','请明确选择自评或已认证，简历中的描述不代表语言能力已获认证。')}</p>}
      {key === 'referees' && <p className={styles.hint}>{text('Saving a referee does not send an email or request a reference.','保存推荐人不会发送邮件或请求推荐信。')}</p>}
      {!records.length && <p className={styles.hint}>{text('No saved records yet.','尚无已保存记录。')}</p>}
      {records.map((row,index) => editing ? <fieldset disabled={disabled} className={styles.row} aria-invalid={Boolean(errors[key])} tabIndex={-1} key={row.id} id={`profile-record-${row.id}`}>
        <legend>{recordTitle(key)} · {index + 1}</legend>
        <div className={styles.grid}>
          {specs[key].map(spec => <RecordInput key={spec.key} spec={spec} row={row} change={patch => replace(row.id,patch)}/>)}
          {key === 'test_scores' && <ScoreInputs row={row} change={patch => replace(row.id,patch)}/>}
          {key === 'languages' && <LanguageInputs row={row} change={patch => replace(row.id,patch)}/>}
          <label className={styles.wide}>{text('Evidence original (optional)','证据原件（选填）')}<select value={value(row,'source_document_id')} onChange={event => {
            const doc=documents.find(item=>item.document_id===event.target.value)
            replace(row.id,{source_document_id:doc?.document_id ?? null,source_document_version:doc?.version ?? null})
          }}><option value="">{text('No linked source','不关联原件')}</option>{documents.map(doc=><option key={doc.document_id} value={doc.document_id}>{doc.display_name||doc.filename} · v{doc.version}</option>)}</select></label>
        </div>
        <button type="button" className="outline-button" onClick={() => onChange?.({[key]:records.filter(item=>item.id!==row.id)})}>{text('Remove record','删除记录')}</button>
      </fieldset> : <article className={styles.saved} key={row.id}>
        <header><h3>{(key === 'test_scores' ? (value(row,'test_name') || testNames[value(row,'test_type')]) : value(row, specs[key][0].key)) || `${recordTitle(key)} ${index+1}`}</h3><button type="button" className="outline-button" aria-label={`${text('Edit','编辑')} ${recordTitle(key)} ${index+1}`} onClick={()=>onEdit?.(key,row.id)}>{text('Edit','编辑')}</button></header>
        <SavedRecord kind={key} row={row} documents={documents}/>
      </article>)}
      {editing && <p className={styles.hint}>{text('Changes are saved with “Confirm and save profile” below.','请使用下方“确认并保存资料”保存修改。')}</p>}
    </section>
  })}</div>
}

function RecordInput({spec,row,change}:{spec:FieldSpec;row:ProfileRecord;change:(patch:Partial<ProfileRecord>)=>void}) {
  const props={value:value(row,spec.key),required:spec.required,maxLength:spec.max ?? (spec.long?4000:200),onChange:(event:React.ChangeEvent<HTMLInputElement|HTMLTextAreaElement>)=>change({[spec.key]:spec.type==='date' ? event.target.value||null : event.target.value})}
  return <label className={spec.long?styles.wide:undefined}>{text(spec.en,spec.zh)}{spec.required?' *':''}{spec.long?<textarea {...props} rows={3}/>:<input {...props} type={spec.type||'text'}/>}</label>
}

function ScoreInputs({row,change}:{row:ProfileRecord;change:(patch:Partial<ProfileRecord>)=>void}) {
  const kind=value(row,'test_type'), components = (row.component_scores ?? {}) as Record<string,string>
  const names=kind==='GRE'?['quantitative','verbal','analytical_writing']:['listening','reading','writing','speaking']
  return <>
    <label>{text('Test *','考试 *')}<select required value={kind} onChange={event=>change({test_type:event.target.value,overall:null,component_scores:{},test_name:'',scale:''})}><option value="">{text('Choose a test','选择考试')}</option>{Object.entries(testNames).map(([key,label])=><option key={key} value={key}>{key==='custom'?text('Other / custom','其他考试'):label}</option>)}</select></label>
    {kind==='custom' && <><RecordInput spec={{key:'test_name',en:'Test name',zh:'考试名称',required:true}} row={row} change={change}/><RecordInput spec={{key:'scale',en:'Original scoring scale',zh:'原评分标准',required:true}} row={row} change={change}/></>}
    {kind && kind!=='GRE' && <label>{text('Overall score','总分')}<input type="number" value={value(row,'overall')} min={0} max={kind==='IELTS'?9:kind==='TOEFL_iBT'?120:1000000} step={kind==='IELTS'?0.5:kind==='custom'?'any':1} onChange={event=>change({overall:event.target.value||null})}/></label>}
    {kind && kind!=='custom' && names.map(name=><label key={name}>{text(...componentNames[name])}<input type="number" value={components[name]??''} min={kind==='GRE'&&name!=='analytical_writing'?130:0} max={kind==='IELTS'?9:kind==='TOEFL_iBT'?30:name==='analytical_writing'?6:170} step={kind==='IELTS'||name==='analytical_writing'?0.5:1} onChange={event=>{
      const next={...components};if(event.target.value)next[name]=event.target.value;else delete next[name];change({component_scores:next})
    }}/></label>)}
    {kind==='custom' && <div className={styles.wide}><p>{text('Optional component scores (use the original scale)','分项成绩（选填，使用原评分标准）')}</p>{Object.entries(components).map(([name,score],index)=><div className={styles.component} key={index}><input aria-label={text('Component name','分项名称')} maxLength={200} required value={name} onChange={event=>{
      if(event.target.value!==name && Object.hasOwn(components,event.target.value)) return
      const next=Object.fromEntries(Object.entries(components).map(([key,val],i)=>[i===index?event.target.value:key,val]));change({component_scores:next})
    }}/><input aria-label={text('Component score','分项成绩')} type="number" min={0} max={1000000} step="any" required value={score} onChange={event=>change({component_scores:{...components,[name]:event.target.value}})}/><button type="button" className="outline-button" onClick={()=>{const next={...components};delete next[name];change({component_scores:next})}}>{text('Remove','删除')}</button></div>)}<button type="button" className="outline-button" disabled={Object.keys(components).length>=10 || Object.hasOwn(components,'')} onClick={()=>change({component_scores:{...components,'':''}})}>{text('Add component','添加分项')}</button></div>}
    <p className={`${styles.hint} ${styles.wide}`}>{text('Enter at least one score. Scores retain their original scale; no conversion is inferred.','请至少填写一项成绩。成绩保留原评分标准，不自动换算。')}</p>
  </>
}

function LanguageInputs({row,change}:{row:ProfileRecord;change:(patch:Partial<ProfileRecord>)=>void}) {
  return <>
    <label>{text('Assessment *','评定方式 *')}<select required value={value(row,'assessment')} onChange={event=>change({assessment:event.target.value,certification:''})}><option value="">{text('Choose assessment','选择评定方式')}</option><option value="self_assessed">{text('Self-assessed (not certified)','自评（未经认证）')}</option><option value="certified">{text('Certified','已认证')}</option></select></label>
    <label>{text('Level *','等级 *')}<select required value={value(row,'level')} onChange={event=>change({level:event.target.value})}><option value="">{text('Choose level','选择等级')}</option>{['A1','A2','B1','B2','C1','C2'].map(level=><option key={level} value={level}>CEFR {level}</option>)}<option value="native">{text('Native','母语')}</option><option value="other">{text('Other','其他')}</option></select></label>
    <RecordInput spec={{key:'level_note',en:'Level details',zh:'等级说明',required:row.level==='other'}} row={row} change={change}/>
    {row.assessment==='certified' && <RecordInput spec={{key:'certification',en:'Certificate / awarding body',zh:'证书或认证机构',required:true}} row={row} change={change}/>}
  </>
}

function SavedRecord({kind,row,documents}:{kind:ProfileRecordKey;row:ProfileRecord;documents:Document[]}) {
  const items=specs[kind].map(spec=>({label:text(spec.en,spec.zh),value:value(row,spec.key)}))
  if(kind==='test_scores') {
    items.push({label:text('Test','考试'),value:testNames[value(row,'test_type')]||value(row,'test_type')},{label:text('Test name','考试名称'),value:value(row,'test_name')},{label:text('Overall score','总分'),value:value(row,'overall')},{label:text('Original scoring scale','原评分标准'),value:value(row,'scale')})
    for(const [key,score] of Object.entries((row.component_scores??{}) as Record<string,string>))items.push({label:componentNames[key]?text(...componentNames[key]):key,value:String(score)})
  }
  if(kind==='languages') items.push({label:text('Assessment','评定方式'),value:row.assessment==='certified'?text('Certified','已认证'):text('Self-assessed (not certified)','自评（未经认证）')},{label:text('Level','等级'),value:row.level==='native'?text('Native','母语'):row.level==='other'?text('Other','其他'):`CEFR ${value(row,'level')}`},{label:text('Level details','等级说明'),value:value(row,'level_note')},{label:text('Certificate','证书'),value:value(row,'certification')})
  const source=documents.find(doc=>doc.document_id===row.source_document_id)
  return <><dl className={styles.details}>{items.map(item=><div key={item.label}><dt>{item.label}</dt><dd data-empty={!item.value}>{item.value||text('Not entered','未填写')}</dd></div>)}</dl>{row.source_document_id&&<p className={styles.hint}>{text('Linked evidence','关联证据')} · {source?.display_name||source?.filename||text('Original unavailable','原件不可用')} · v{row.source_document_version}</p>}</>
}
