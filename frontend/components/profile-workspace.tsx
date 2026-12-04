'use client'

import {useNotice} from "../lib/use-notice"
import {currentLanguage, localizedLabels, t} from '../lib/language'
import {useCallback, useEffect, useRef, useState} from 'react'
import {useAcademicLabel} from '@/lib/academic-names'
import type {Workspace} from '@/lib/use-workspace'
import {api, ApiError, json, type Document} from '@/lib/workspace-api'
import {
  adoptProfile, confirmSavedProfile, emptyReference, hasProfileEdits, intakeLabel,
  receiveProfile, saveProfileFields, startEditor, validateProfileDraft,
  type Editor, type ProfileData, type ProfileDraft, type ProfileErrors, type ProfileFields,
} from '@/lib/profile-editor'
import {
  findPriorMajor, findSchool, searchIntendedSubjects, searchPriorMajors, searchSchools, suggestSchoolsFromEducation,
  type SchoolReference,
} from '@/lib/profile-reference'
import {DestinationPicker, IntakePicker, ProfileLookup} from './profile-controls'
import {ProfileRecords, recordTitle} from './profile-records'
import {profileRecordKeys, type ProfileRecordKey} from '@/lib/profile-editor'
import {DocumentDownload} from './document-download'
import styles from './profile-workspace.module.css'

const labels: Record<keyof ProfileFields, string> = localizedLabels({
  education: '教育背景', school: '就读或毕业学校', prior_major: '原专业',
  background: '相关经历与成绩', degree_goal: '目标学位', subject_goal: '意向专业',
  intended_subject: '意向专业', destinations: '意向国家或地区', destination_choices: '意向国家或地区',
  intake_goal: '预计入学时间', intake_choice: '预计入学时间',
  study_preferences: '学习偏好与个人目标', budget: '预算',
  education_records: '教育记录', test_scores: '考试成绩', languages: '语言能力', experiences: '经历记录', referees: '推荐人',
})
const degreeNames = localizedLabels({bachelor: '本科', master: '硕士', phd: '博士'})
const budgetPeriods = localizedLabels({year: '每年', month: '每月', total: '整个课程'})
const currencies = ['CNY', 'GBP', 'USD', 'EUR', 'SGD', 'AUD', 'CAD', 'NZD', 'HKD', 'JPY', 'KRW', 'CHF', 'SEK', 'NOK', 'DKK']

function schoolOption(school: SchoolReference, query = '') {
  const sought = query.normalize('NFKC').trim().toLowerCase()
  const formerName = school.aliases.find(alias => alias.supersededOn && alias.label.normalize('NFKC').toLowerCase() === sought)
  return {
    id: school.id,
    label: school.label,
    detail: [school.location.split(' · ').map(part => t(part)).join(' · '), t(school.type),
      school.status === 'predecessor' ? t("合并前院校") : '', formerName ? t("曾用校名 {0}", t(formerName.label)) : '']
      .filter(Boolean).join(' · '),
  }
}

function schoolOptions(query: string) {
  return searchSchools(query).map(school => schoolOption(school, query))
}

function majorOptions(query: string) {
  return searchPriorMajors(query).map(major => ({id: major.id, label: major.label, detail: t("专业代码 {0}", major.source.code)}))
}

function savedFields(fields: ProfileFields, chinese: (value?: string | null) => string) {
  return [
    {label: labels.school, value: formatValue(chinese(fields.school?.label))},
    {label: labels.prior_major, value: formatValue(chinese(fields.prior_major?.label))},
    {label: labels.education, value: formatValue(fields.education)},
    {label: labels.background, value: formatValue(fields.background)},
    {label: labels.degree_goal, value: formatValue(fields.degree_goal)},
    {label: labels.intended_subject, value: formatValue(chinese(fields.intended_subject?.label ?? fields.subject_goal))},
    {label: labels.destination_choices, value: formatValue(fields.destination_choices?.map(choice => choice.label) ?? fields.destinations)},
    {label: labels.intake_choice, value: fields.intake_choice ? intakeLabel(fields.intake_choice) : formatValue(fields.intake_goal)},
    {label: labels.study_preferences, value: formatValue(fields.study_preferences)},
    {label: labels.budget, value: formatValue(fields.budget)},
    ...profileRecordKeys.map(key => ({label: recordTitle(key), value: JSON.stringify(fields[key] ?? [])})),
  ]
}

export function Profile({workspace: w, onDirtyChange, section='facts',onDocuments}: {workspace: Workspace; onDirtyChange?: (dirty: boolean) => void; section?:'facts'|'experience';onDocuments?:()=>void}) {
  const chinese = useAcademicLabel()
  const en=currentLanguage()==='en'
  const [editingProfile,setEditingProfile]=useState(false)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [readError, setReadError] = useNotice()
  const [notice, setNotice] = useNotice()
  const [reportedErrors, setErrors] = useState<ProfileErrors>({})
  const [reloading, setReloading] = useState(false)
  const saving = useRef(false)
  const manualReload = useRef(false)
  const loadSequence = useRef(0)
  const mounted = useRef(false)
  const dirty = editor !== null && hasProfileEdits(editor)

  useEffect(() => {onDirtyChange?.(dirty)}, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  const load = useCallback(async (discard = false) => {
    const sequence = ++loadSequence.current
    try {
      const profile = await api<ProfileData>('/profile')
      if (!mounted.current || sequence !== loadSequence.current) return
      setEditor(previous => discard ? startEditor(profile) : receiveProfile(previous, profile))
      setReadError('')
    } catch (failure) {
      if (mounted.current && sequence === loadSequence.current) setReadError((failure as Error).message)
    }
  }, [])

  useEffect(() => {
    mounted.current = true
    void load()
    const focused = () => {if (!saving.current && !manualReload.current) void load()}
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') focused()
    }, 4000)
    window.addEventListener('focus', focused)
    return () => {
      mounted.current = false
      loadSequence.current++
      window.clearInterval(timer)
      window.removeEventListener('focus', focused)
    }
  }, [load])

  const preferenceReceipt = w.chat?.messages.findLast(item => item.role === 'tool' &&
    (item.name === 'update_preferences' || item.name === 'forget_preferences'))?.id
  useEffect(() => {if (preferenceReceipt && !saving.current && !manualReload.current) void load()}, [load, preferenceReceipt])

  function updateDraft(patch: Partial<ProfileDraft>) {
    setEditor(previous => previous && {...previous, draft: {...previous.draft, ...patch}})
    setErrors(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => !Object.hasOwn(patch, key))))
    setNotice('')
  }

  function edit<K extends keyof ProfileDraft>(key: K, value: ProfileDraft[K]) {
    updateDraft({[key]: value})
  }

  function editRecords(key: ProfileRecordKey, id?: string) {
    setEditingProfile(true)
    requestAnimationFrame(() => {
      const target = document.getElementById(id ? `profile-record-${id}` : `profile-records-${key}`)
      target?.scrollIntoView({block: 'center', behavior: 'smooth'})
      target?.querySelector<HTMLInputElement>('input, select, textarea, button')?.focus()
    })
  }

  function adopt(keepDraft: boolean) {
    setEditor(previous => previous && adoptProfile(previous, keepDraft))
    setErrors({})
    setNotice(keepDraft ? "已保留你的修改并合并其他最新资料。请核对后保存。" : "已采用最新资料。")
  }

  async function reset() {
    if (manualReload.current || saving.current) return
    if (dirty && !window.confirm(t("放弃本次未保存的修改并重新读取资料？"))) return
    manualReload.current = true
    setReloading(true)
    setNotice('')
    setErrors({})
    try {
      await load(true)
    } finally {
      manualReload.current = false
      if (mounted.current) setReloading(false)
    }
  }

  async function save() {
    if (!editor || editor.external || !dirty || w.busy || w.uncertain || manualReload.current) return
    const validation = validateProfileDraft(editor.draft)
    setErrors(validation)
    if (Object.keys(validation).length) {
      requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.profile-form [aria-invalid="true"]')?.focus())
      return
    }

    const body = {
      action_id: crypto.randomUUID(), expected_version: editor.profile.version, confirmed: true,
      fields: saveProfileFields(editor.draft),
    }
    await w.execute(async () => {
      saving.current = true
      loadSequence.current++
      try {
        const profile = await api<ProfileData>('/profile', json(body, 'PUT'))
        if (mounted.current) {
          setEditor(previous => confirmSavedProfile(previous, profile))
          setNotice("资料已保存。已有申请不会自动改写。")
        }
      } catch (failure) {
        if (failure instanceof ApiError && failure.code === 'profile_conflict' && mounted.current) await load()
        throw failure
      } finally {
        saving.current = false
      }
    })
  }

  const profile = editor?.profile
  const fields = editor?.draft
  const currentErrors = fields ? validateProfileDraft(fields) : {}
  const errors = Object.fromEntries(Object.keys(reportedErrors).map(key => [key, currentErrors[key as keyof ProfileErrors]]))
  const external = editor?.external
  const blocked = w.busy || w.uncertain || reloading
  const inputsBlocked = saving.current || w.uncertain || reloading
  const originalSubject = profile && !profile.fields.intended_subject ? fields?.subject_goal : ''
  const originalIntake = profile && !profile.fields.intake_choice ? fields?.intake_goal : ''
  const schoolSuggestions = fields?.education && !fields.school.selected
    ? suggestSchoolsFromEducation(fields.education).map(school => schoolOption(school)) : []
  const schoolId = fields?.school.selected?.entity_id
  const priorMajorId = fields?.prior_major.selected?.entity_id
  const selectedSchool = schoolId ? findSchool(schoolId) : undefined
  const selectedMajor = priorMajorId ? findPriorMajor(priorMajorId) : undefined

  return <div className={`page-content profile-content ${styles.profile}`} data-section={section}>

    {external && <section className="connection-notice" aria-label={t("资料更新冲突")}>
      <p role="status">{t("助手或其他窗口已更新已保存资料。你的未保存修改仍保留，请核对后再保存。")}</p>
      <details><summary>{t("查看最新保存的资料")}</summary><dl className={styles.changedFields}>
        {savedFields(external.fields, chinese).map(({label, value}) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl></details>
      <div className="action-row">
        <button className="outline-button" disabled={blocked} onClick={() => adopt(false)}>{t("采用最新资料，替换未保存修改")}</button>
        <button className="outline-button" disabled={blocked} onClick={() => adopt(true)}>{t("保留我的修改并核对最新资料")}</button>
      </div>
    </section>}
    {readError && <div role="alert" className="connection-notice">{readError} <button className="outline-button" disabled={blocked} onClick={() => void load()}>{t("重新读取资料")}</button></div>}
    {!profile && !readError && <p role="status">{t("正在读取资料…")}</p>}
    {profile && fields && <>
      <div className={styles.profileOverview} hidden={editingProfile}>
        <header className={styles.profileBanner}>
          <div><span className={styles.eyebrow}>{en?'Applicant profile':'申请人资料'}</span><h1>{section==='experience'?(en?'Your experience':'个人经历'):(en?'About you':'个人资料')}</h1><p>{[chinese(profile.fields.school?.label),chinese(profile.fields.prior_major?.label)].filter(Boolean).join(' · ')||(en?'Your education, experience and plans, in one place.':'将教育背景、个人经历与未来计划整理在一起。')}</p></div>
          <button className="primary-button" onClick={()=>setEditingProfile(true)}>{section==='experience'?(en?'Edit experience':'编辑经历'):(en?'Edit facts':'编辑资料')}</button>
        </header>
        <div className={styles.overviewColumns}>
          <article className={styles.profileSheet} aria-label={en?'Saved profile':'已保存资料'}>
            <div className={styles.sheetCaption}><span>{en?'Your personal record':'个人记录'}</span><span>{en?'Saved information · You entered':'已保存资料 · 由你填写'}</span></div>
            {section==='experience'?<section className={styles.cvSection}>
              <h2>{en?'Experience & achievements':'经历与成就'}</h2><p className={styles.narrative}>{profile.fields.background||(en?'Add your research, work, projects or volunteering. Describe your role, contribution, results and evidence.':'补充科研、工作、项目或志愿服务，写清角色、贡献、结果与证据。')}</p>
            </section>:<>
              <section className={styles.cvSection}>
                <h2>{en?'Education':'教育背景'}</h2>
                <ProfileRows rows={[
                  {label:labels.school,value:chinese(profile.fields.school?.label)},
                  {label:labels.prior_major,value:chinese(profile.fields.prior_major?.label)},
                  {label:labels.education,value:profile.fields.education},
                ]}/>
              </section>
              <section className={styles.cvSection}>
                <h2>{en?'Experience & academic background':'经历与学术背景'}</h2>
                <p className={styles.narrative}>{profile.fields.background||(en?'Add relevant courses, projects, work or achievements, with dates and evidence.':'补充相关课程、项目、工作或成就，并注明日期与证据。')}</p>
              </section>
              <section className={styles.cvSection}>
                <h2>{en?'Languages & test records':'语言与考试记录'}</h2>
                {profile.documents.some(doc=>doc.kind==='language_test')?<ul className={styles.languageRecords}>{profile.documents.filter(doc=>doc.kind==='language_test').map(doc=><li key={doc.document_id}><DocumentDownload documentId={doc.document_id} filename={doc.filename}>{doc.display_name||doc.filename}</DocumentDownload><span>{en?'Linked original · Results not extracted':'已关联原件 · 尚未提取成绩'}</span></li>)}</ul>:<p className={styles.sectionHint}>{en?'Add your language levels and test scores below, and optionally link an original.':'在下方添加语言能力与考试成绩，也可关联原件。'}</p>}
              </section>
              <section className={styles.cvSection}>
                <h2>{en?'Application goals':'申请目标'}</h2>
                <ProfileRows rows={[
                  {label:labels.degree_goal,value:profile.fields.degree_goal},
                  {label:labels.intended_subject,value:chinese(profile.fields.intended_subject?.label??profile.fields.subject_goal)},
                  {label:labels.destination_choices,value:profile.fields.destination_choices?.map(choice=>choice.label)??profile.fields.destinations},
                  {label:labels.intake_choice,value:profile.fields.intake_choice?intakeLabel(profile.fields.intake_choice):profile.fields.intake_goal},
                ]}/>
              </section>
              <section className={styles.cvSection}>
                <h2>{en?'Preferences & budget':'学习偏好与预算'}</h2>
                <ProfileRows rows={[
                  {label:labels.study_preferences,value:profile.fields.study_preferences},
                  {label:labels.budget,value:profile.fields.budget},
                ]}/>
              </section>
            </>}
            <ProfileRecords fields={profile.fields} documents={profile.documents} section={section} onEdit={editRecords}/>
            <footer className={styles.sheetFooter}>{en?'These are your saved facts and notes. Review them before using them in an application.':'以上为已保存的资料与笔记，用于申请前请再次核对。'}</footer>
          </article>
          <aside className={styles.profileAside}>
            <section className={styles.documentPanel}>
              <header><h2>{en?'Documents':'文档'}</h2><span>{profile.documents.length}</span></header>
              <p>{en?'Originals linked to your profile.':'已关联至个人资料的原件。'}</p>
              {profile.documents.length?<ul className={styles.linkedDocuments}>{profile.documents.map(doc=><li key={doc.document_id}><DocumentDownload documentId={doc.document_id} filename={doc.filename}>{doc.display_name||doc.filename}</DocumentDownload><span>{documentKinds[doc.kind as keyof typeof documentKinds]??documentKinds.other} · {en?'Local original':'本地原件'}</span></li>)}</ul>:<div className={styles.emptyDocuments}>{en?'No originals linked yet. Add a transcript, CV or language result when you are ready.':'尚未关联原件。准备好后可添加成绩单、简历或语言成绩。'}</div>}
              <button className="outline-button" onClick={()=>onDocuments?.()}>{en?'Manage documents':'管理文档'}</button>
            </section>
            <section className={styles.marginNote}><h2>{en?'Yours to confirm':'由你确认'}</h2><p>{en?'Editing this profile does not overwrite saved applications. Linked documents do not automatically fill your facts.':'修改个人资料不会覆盖已保存的申请。关联文档不会自动填写个人资料。'}</p></section>
          </aside>
        </div>
      </div>
      {editingProfile&&<div className={styles.editHeading}><h2>{section==='experience'?(en?'Edit experience':'编辑经历'):(en?'Edit profile facts':'编辑个人资料')}</h2><button className="outline-button" onClick={()=>setEditingProfile(false)}>{en?'View saved profile':'查看已保存资料'}</button></div>}
      <form hidden={!editingProfile} className={`profile-form ${styles.form}`} onSubmit={event => {event.preventDefault(); void save()}}>
        {section==='experience'&&<fieldset disabled={inputsBlocked}><legend>{en?'Experience & achievements':'经历与成就'}</legend><p className={styles.help}>{en?'Record research, work, projects, volunteering and achievements. Include your role, dates, contribution and results.':'记录科研、工作、项目、志愿服务与成就，注明角色、日期、贡献和结果。'}</p><label className={styles.experienceField}>{en?'Your experience':'个人经历'}<textarea rows={12} value={fields.background} maxLength={4000} onChange={event=>edit('background',event.target.value)}/></label><p className={styles.help}>{en?'These notes remain in your confirmed profile. They are not automatically sent to a model.':'这些笔记保存在已确认资料中，不会自动发送给模型。'}</p></fieldset>}
        <fieldset disabled={inputsBlocked} hidden={section==='experience'}>
          <legend>{t("我的教育经历")}</legend>
          <div className={styles.grid}>
            <ProfileLookup label={labels.school} value={fields.school} search={schoolOptions} suggestions={schoolSuggestions}
              placeholder={t("搜索学校名称或简称")} selectedDetail={selectedSchool ? schoolOption(selectedSchool).detail : undefined}
              manualLabel={t("手动保留校名")} error={errors.school} onChange={value => edit('school', value)}/>
            <ProfileLookup label={labels.prior_major} value={fields.prior_major} search={majorOptions}
              placeholder={t("搜索中国本科专业名称或代码")} selectedDetail={selectedMajor ? t("专业代码 {0}", selectedMajor.source.code) : undefined}
              manualLabel={t("手动保留原专业")} error={errors.prior_major} onChange={value => edit('prior_major', value)}/>
            <small className={styles.wide}><a href="/profile-reference-sources.txt" target="_blank" rel="noopener noreferrer">{t("参考数据来源")}</a></small>
            <div className={styles.wide}>
              <label>{labels.education}
                <textarea value={fields.education} rows={3} maxLength={4000} aria-describedby="profile-education-help"
                  onChange={event => edit('education', event.target.value)}/>
              </label>
              <small id="profile-education-help" className={styles.help}>{t("例如：目前本科大三，预计 2028 年 6 月毕业；也可补充交换或其他学习经历。")}</small>
            </div>
            <div className={styles.wide}>
              <label>{labels.background}
                <textarea value={fields.background} rows={3} maxLength={4000} aria-describedby="profile-background-help"
                  onChange={event => edit('background', event.target.value)}/>
              </label>
              <small id="profile-background-help" className={styles.help}>{t("例如：GPA 3.6/4.0、雅思 7.0，以及相关课程、项目、科研或实习。成绩请注明满分或评分标准。")}</small>
            </div>
          </div>
        </fieldset>
        <fieldset disabled={inputsBlocked} hidden={section==='experience'}>
          <legend>{t("我的申请意向")}</legend>
          <div className={styles.grid}>
            <label>{labels.degree_goal}
              <select value={fields.degree_goal ?? ''} onChange={event => edit('degree_goal', event.target.value as ProfileFields['degree_goal'] || null)}>
                <option value="">{t("尚未确定")}</option>
                {Object.entries(degreeNames).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
              </select>
            </label>
            <div>
              <ProfileLookup label={labels.intended_subject} value={fields.intended_subject} search={searchIntendedSubjects}
                placeholder={t("搜索学习方向或保留自己的描述")}
                manualLabel={t("手动保留意向专业")} error={errors.intended_subject} onChange={value => updateDraft({
                  intended_subject: value,
                  subject_goal: value.selected?.label ??
                    (profile.fields.intended_subject || fields.intended_subject.selected ? '' : fields.subject_goal),
                })}/>
              {originalSubject && !fields.intended_subject.selected && <div className={styles.legacy}>
                <small>{t("已保存的意向专业 ·")} {originalSubject}</small>
                <div className="action-row">
                  <button type="button" className="outline-button" onClick={() => edit('intended_subject', {query: originalSubject, selected: null})}>{t("查找此专业")}</button>
                  <button type="button" className="outline-button" onClick={() =>
                    updateDraft({subject_goal: '', intended_subject: emptyReference})}>{t("清除原有意向专业")}</button>
                </div>
              </div>}
            </div>
            <DestinationPicker value={fields.destination_choices} legacy={fields.destinations}
              onChange={value => edit('destination_choices', !value.length && !fields.destinations.length &&
                profile.fields.destination_choices == null ? null : value)}/>
            <div>
              <IntakePicker value={fields.intake_choice} onChange={value => updateDraft({
                intake_choice: value, intake_goal: value.kind ? fields.intake_goal : '',
              })}
                error={errors.intake_choice}/>
              {originalIntake && !fields.intake_choice.kind && <div className={styles.legacy}>
                <small>{t("已保存的入学时间 ·")} {originalIntake}</small>
                <button type="button" className="outline-button" onClick={() => edit('intake_goal', '')}>{t("清除原有入学时间")}</button>
              </div>}
            </div>
            <div className={styles.wide}>
              <label>{labels.study_preferences}
                <textarea value={fields.study_preferences} rows={3} maxLength={4000} aria-describedby="profile-preferences-help"
                  onChange={event => edit('study_preferences', event.target.value)}/>
              </label>
              <small id="profile-preferences-help" className={styles.help}>{t("例如：偏好英语授课、实践课程或研究方向；毕业后希望从事什么工作，也可写下尚在考虑的问题。")}</small>
            </div>
          </div>
        </fieldset>
        <fieldset disabled={inputsBlocked} hidden={section==='experience'}>
          <legend>{t("预算（选填）")}</legend>
          <label className={styles.budgetToggle}>
            <input type="checkbox" checked={fields.budget !== null} onChange={event => edit('budget',
              event.target.checked ? {amount: '', currency: 'CNY', period: 'year'} : null)}/>
            {t("记录预算")}
          </label>
          {fields.budget && <BudgetFields budget={fields.budget} onChange={value => edit('budget', value)}/>}
        </fieldset>
        <ProfileRecords fields={fields} documents={profile.documents} section={section} editing disabled={inputsBlocked} errors={errors} onChange={updateDraft}/>
        <div className={styles.saveBar}>
          <div className={`action-row ${styles.actions}`}>
            <button className="primary-button" disabled={blocked || !dirty || Boolean(external)}>{t("确认并保存资料")}</button>
            <button type="button" className="outline-button" disabled={blocked} onClick={() => void reset()}>{t("重新读取已保存版本")}</button>
            <span role="status">{reloading ? t("正在读取已保存资料…") : external ? t("资料有更新，请先核对上方的最新资料") : notice || (dirty ? t("有未保存的修改") : t("所有修改已保存"))}</span>
          </div>
          <p className={styles.help}>{t("保存即确认这份资料。在申请中预览并确认后，才会用于该申请。")}</p>
        </div>
      </form>
      <div hidden={!editingProfile||section==='experience'}><ProfileDocuments workspace={w} profile={external ?? profile} reloading={reloading}
        reloadProfile={load}
        onProfile={value => setEditor(previous => receiveProfile(previous, value))}/></div>
    </>}
  </div>
}

function ProfileRows({rows}:{rows:{label:string;value:unknown}[]}) {
  return <dl className={styles.profileRows}>{rows.map(({label,value})=><div key={label}><dt>{label}</dt><dd data-empty={value==null||value===''||(Array.isArray(value)&&!value.length)}>{formatValue(value)}</dd></div>)}</dl>
}

function BudgetFields({budget, onChange}: {
  budget: NonNullable<ProfileFields['budget']>
  onChange: (value: NonNullable<ProfileFields['budget']>) => void
}) {
  return <div className={styles.grid}>
    <label>{t("预算金额")}<input type="number" min="0.01" max="1000000000" step="0.01" required value={budget.amount}
      onChange={event => onChange({...budget, amount: event.target.value})}/></label>
    <label>{t("币种")}<select value={budget.currency} onChange={event => onChange({...budget, currency: event.target.value})}>
      {[...new Set([...currencies, budget.currency])].map(currency => <option key={currency}>{currency}</option>)}
    </select></label>
    <label>{t("预算周期")}<select value={budget.period} onChange={event => onChange({...budget, period: event.target.value})}>
      {Object.entries(budgetPeriods).map(([period, label]) => <option key={period} value={period}>{label}</option>)}
    </select></label>
  </div>
}

const documentKinds = localizedLabels({other: '其他', transcript: '成绩单', language_test: '语言成绩', cv: '简历', statement: '个人陈述'})

function ProfileDocuments({workspace: w, profile, reloading, reloadProfile, onProfile}: {
  workspace: Workspace; profile: ProfileData; reloading: boolean
  reloadProfile: () => Promise<void>; onProfile: (profile: ProfileData) => void
}) {
  const chinese = useAcademicLabel()
  const [file, setFile] = useState<File | null>(null)
  const [kind, setKind] = useState('other')
  const [chosen, setChosen] = useState('')
  const [notice, setNotice] = useNotice()
  const [stored, setStored] = useState<Document | null>(null)
  const [conflictVersion, setConflictVersion] = useState<number | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const blocked = w.busy || w.uncertain || reloading
  const needsRefresh = conflictVersion !== null && profile.version <= conflictVersion
  const linked = new Set(profile.documents.map(document => document.document_id))

  async function link(original: Document, actionId: string, expectedVersion: number, uploaded: boolean) {
    try {
      onProfile(await api<ProfileData>('/profile/documents', json({
        action_id: actionId, expected_version: expectedVersion,
        document_id: original.document_id, document_version: original.version,
      })))
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'profile_conflict') throw error
      setConflictVersion(expectedVersion)
      await reloadProfile()
      return
    }
    setConflictVersion(null)
    if (uploaded) setStored(null)
    setChosen('')
    setNotice(uploaded ? "原件已保存到文档库并关联资料。" : "已关联同一份本地原件。")
  }

  async function upload() {
    if (blocked || needsRefresh || (!file && !stored)) return
    setNotice('')
    if (stored) {
      const linkId = crypto.randomUUID()
      await w.execute(() => link(stored, linkId, profile.version, true))
      return
    }
    if (!file) return
    const uploadId = crypto.randomUUID(), linkId = crypto.randomUUID(), expectedVersion = profile.version
    // An uncertain response replays the same action IDs. Once upload returns,
    // both replay and a new association attempt use its original receipt.
    let receipt: Document | null = null
    await w.execute(async () => {
      if (!receipt) receipt = await api<Document>('/documents', {
        method: 'POST', body: file, headers: {
          'Content-Type': 'application/octet-stream', 'X-Document-Name': encodeURIComponent(file.name),
          'X-Document-Kind': kind, 'X-Action-ID': uploadId,
        },
      })
      setStored(receipt)
      setFile(null)
      if (fileRef.current) fileRef.current.value = ''
      await link(receipt, linkId, expectedVersion, true)
    })
  }

  return <section className={`profile-documents ${styles.documents}`}>
    <h2>{t("关联资料原件")}</h2>
    <p>{t("上传的原件会保存在文档库并关联到资料。目前不会自动填写上方表单，请手动填写需要使用的信息。")}</p>
    <form className="preparation-form" onSubmit={event => {event.preventDefault(); void upload()}}>
      <label>{t("上传原件（最多 20 MiB）")}
        <input ref={fileRef} type="file" accept=".pdf,.docx,.jpg,.jpeg,.png" disabled={blocked || Boolean(stored)}
          onChange={event => setFile(event.target.files?.[0] ?? null)}/>
      </label>
      <label>{t("文档类型")}<select value={kind} disabled={blocked || Boolean(stored)} onChange={event => setKind(event.target.value)}>
        {Object.entries(documentKinds).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
      </select></label>
      {stored && <p role="status">「{stored.display_name || stored.filename}{t("」原件已保存在文档库。")}</p>}
      <button className="primary-button" disabled={(!file && !stored) || blocked || needsRefresh}>
        {stored ? t("重试关联此原件") : t("上传并关联资料")}
      </button>
      {stored && <button type="button" className="outline-button" disabled={blocked} onClick={() => {
        setNotice("原件已保留在文档库。")
        setStored(null)
        setConflictVersion(null)
      }}>{t("稍后关联")}</button>}
    </form>
    {conflictVersion !== null && <div className="connection-notice">
      <p role="status">{needsRefresh ? t("已保存的资料有更新。请读取最新版本后再关联。")
        : t("已读取最新资料（版本 {0}）。请核对后重试关联。", profile.version)}</p>
      {needsRefresh ? <button type="button" className="outline-button" disabled={blocked}
        onClick={() => void reloadProfile()}>{t("读取最新资料以关联原件")}</button>
        : <details><summary>{t("核对最新资料")}</summary><dl className={styles.changedFields}>
          {savedFields(profile.fields, chinese).map(({label, value}) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl></details>}
    </div>}
    <form className="preparation-form" onSubmit={event => {
      event.preventDefault()
      const document = w.documents.find(item => item.document_id === chosen)
      if (!document || blocked || stored || needsRefresh || linked.has(document.document_id)) return
      const actionId = crypto.randomUUID()
      setNotice('')
      void w.execute(() => link(document, actionId, profile.version, false))
    }}>
      <label>{t("从文档库选择已有原件")}<select value={chosen} disabled={blocked || Boolean(stored)} onChange={event => setChosen(event.target.value)}>
        <option value="">{t("选择原件")}</option>
        {w.documents.filter(document => !linked.has(document.document_id)).map(document => <option key={document.document_id} value={document.document_id}>
          {document.filename} {t("· 版本")} {document.version}
        </option>)}
      </select></label>
      <button className="outline-button" disabled={!chosen || blocked || Boolean(stored) || needsRefresh || linked.has(chosen)}>{t("关联已有原件")}</button>
    </form>
    {notice && <p role="status" className="success-notice">{notice}</p>}
    {profile.documents.length ? <ul className="profile-document-list">{profile.documents.map(document => <li key={document.document_id}>
      <a href={`/api/documents/${document.document_id}/download`}>{document.filename}</a><span>{t("版本")} {document.version} {t("· 本地原件")}</span>
    </li>)}</ul> : <p className="section-description">{t("尚未关联资料原件。")}</p>}
  </section>
}

type SnapshotPreview={target_id?:string;expected_profile_version:number; expected_application_version:number; changes:{key:string;previous:unknown;proposed:unknown;status:string}[]; warnings:string[];profile:{documents:Document[]}}
export function ProfileSnapshot({workspace:w}:{workspace:Workspace}) {
  const [preview,setPreview]=useState<SnapshotPreview|null>(null),[error,setError]=useNotice(),[done,setDone]=useState(false)
  const identity=useRef({id:w.applicationId,version:w.detail?.application.version});identity.current={id:w.applicationId,version:w.detail?.application.version}
  const request=useRef(0)
  useEffect(()=>{request.current++;setPreview(null);setError('');setDone(false);return()=>{request.current++}},[w.applicationId,w.detail?.application.version])
  async function review(){if(!w.detail)return;const id=w.detail.application.application_id,version=w.detail.application.version,sequence=++request.current;try{const result=await api<SnapshotPreview>(`/applications/${id}/profile-snapshot`);if(sequence!==request.current||identity.current.id!==id||identity.current.version!==version)return;setPreview({...result,target_id:id});setError('')}catch(e){if(sequence===request.current)setError((e as Error).message)}}
  async function apply(){if(!w.detail||!preview||preview.target_id!==w.detail.application.application_id||preview.expected_application_version!==w.detail.application.version)return;const id=preview.target_id,body={action_id:crypto.randomUUID(),expected_profile_version:preview.expected_profile_version,expected_application_version:preview.expected_application_version,confirmed:true};await w.execute(async()=>{await api(`/applications/${id}/profile-snapshot`,json(body));setPreview(null);setDone(true)})}
  return <section className="profile-snapshot"><h2>{t("使用已确认的个人资料")}</h2><p>{t("先预览将用于本申请的资料，核对后再确认。以后修改个人资料不会自动改写本申请。")}</p><button className="outline-button" disabled={w.busy||w.uncertain} onClick={()=>void review()}>{t("预览将用于本申请的资料")}</button>{error&&<p role="alert">{error}</p>}{done&&<p role="status">{t("这些资料已用于当前申请。")}</p>}{preview&&<div className="snapshot-review"><p>{t("资料版本")} {preview.expected_profile_version} {t("· 申请版本")} {preview.expected_application_version}</p><h3>{t("将使用的个人资料")}</h3><dl className="snapshot-fields">{preview.changes.map(c=><div key={c.key}><dt>{labels[c.key.replace(/^profile\./, '') as keyof ProfileFields] || c.key}</dt><dd>{t("已保存：")}{formatValue(c.previous)}</dd><dd>{t("将使用：")}{formatValue(c.proposed)}</dd><dd>{c.status==='unchanged'?t("无变化"):t("请核对变更")}</dd></div>)}</dl><h3>{t("将关联的资料原件")}</h3>{preview.profile.documents.length?<ul>{preview.profile.documents.map(doc=><li key={doc.document_id}>{doc.filename} {t("· 版本")} {doc.version} · {w.detail?.documents.some(d=>d.document_id===doc.document_id)?t("已关联到本申请"):t("确认后新增关联")}</li>)}</ul>:<p>{t("这份资料没有关联原件。")}</p>}{preview.warnings.map((text,i)=><p className="connection-notice" key={i}>{text}</p>)}<p>{t("这里只使用你已确认的资料。是否符合录取条件、材料是否齐全，仍需逐项核对。")}</p><button className="primary-button" disabled={w.busy||w.uncertain} onClick={()=>void apply()}>{t("确认使用这些资料")}</button><button className="outline-button" onClick={()=>setPreview(null)}>{t("取消")}</button></div>}</section>
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return t("未填写")
  if (Array.isArray(value)) return value.join('、') || t("未填写")
  if (typeof value === 'object') {
    const budget = value as NonNullable<ProfileFields['budget']>
    return `${budget.amount} ${budget.currency} ${budgetPeriods[budget.period as keyof typeof budgetPeriods]}`
  }
  const label = String(value)
  return degreeNames[label as keyof typeof degreeNames] ?? label
}
