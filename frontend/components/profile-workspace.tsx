'use client'

import { ProfileOverview } from './profile-overview'
import { budgetPeriods,degreeNames,formatValue,labels,savedFields } from './profile-field-display'

import { ProfileDocuments } from './profile-documents'

import { useAcademicLabel } from '@/lib/academic-names'
import {
adoptProfile,confirmSavedProfile,emptyReference,editedProfileFields,
receiveProfile,saveProfileFields,startEditor,validateProfileDraft,experienceConflict,experienceKeys,
type Editor,type Experience,type ExperienceChoice,type ExperienceKey,
type ProfileDraft,type ProfileErrors,type ProfileFields
} from '@/lib/profile-editor'
import {
findPriorMajor,findSchool,searchIntendedSubjects,searchPriorMajors,searchSchools,suggestSchoolsFromEducation,
type SchoolReference,
} from '@/lib/profile-reference'
import * as responses from '@/lib/response-schemas'
import type { Workspace } from '@/lib/use-workspace'
import { api,ApiError,json } from '@/lib/workspace-api'
import {BriefcaseBusiness, Globe2, GraduationCap, Wallet} from 'lucide-react'
import { useCallback,useEffect,useRef,useState,type ReactNode } from 'react'
import { currentLanguage,t } from '../lib/language'
import { useNotice } from "../lib/use-notice"
import { DestinationPicker,IntakePicker,ProfileLookup } from './profile-controls'
import styles from './profile-workspace.module.css'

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

type ProfileProps = {
  workspace: Workspace
  onDirtyChange?: (dirty: boolean) => void
  onFactsChange?: (fields: ProfileFields) => void
  section?: 'facts' | 'experience'
  onDocuments?: () => void
  tabs?: (counts: {Experience: number; Documents?: number}) => ReactNode
  onAsk?: () => void
  onSectionChange?: (section: 'facts' | 'experience') => void
}

export function Profile({
  workspace: w, onDirtyChange, onFactsChange, section = 'facts', onDocuments, tabs, onAsk, onSectionChange,
}: ProfileProps) {
  const chinese = useAcademicLabel()
  const en=currentLanguage()==='en'
  const [editingProfile,setEditingProfile]=useState(false)
  const [editSection, setEditSection] = useState('profile-education')
  const [editor, setEditor] = useState<Editor | null>(null)
  const changed = editor ? editedProfileFields(editor) : []
  const dirty = changed.length > 0
  const [experienceId, setExperienceId] = useState<string>()
  const pendingExperience = editor?.draft.experienceEdit
  const blankContribution = Boolean(pendingExperience?.contribution && !pendingExperience.contribution.trim())
  const pendingFacts = changed.some(key => key !== 'experienceEdit')
  const notesOnly = !changed.some(key => key !== 'background' && key !== 'experienceEdit') && (editSection === 'profile-tests' || editSection === 'profile-languages')
  const editingExperience = editSection === 'profile-experience'
  const showFacts = !notesOnly && (pendingFacts || !editingExperience)
  const editorHeading = useRef<HTMLHeadingElement>(null)
  const focusOnOpen = useRef<'heading' | 'section' | 'field'>('section')
  const notesInput = useRef<HTMLTextAreaElement>(null)
  const experienceInput = useRef<HTMLTextAreaElement>(null)
  const backgroundInput = useRef<HTMLTextAreaElement>(null)
  const editorForm = useRef<HTMLFormElement>(null)
  const budgetInput = useRef<HTMLInputElement>(null)
  const returnTo = useRef<HTMLButtonElement | null>(null)
  function openEditor(id: string, button: HTMLButtonElement, keyboard: boolean, exactField = false) {
    returnTo.current = button
    focusOnOpen.current = exactField ? 'field'
      : !keyboard && window.matchMedia('(any-pointer: coarse)').matches ? 'heading' : 'section'
    setEditSection(id)
    if (id !== 'profile-experience') setExperienceId(undefined)
    setNotice('')
    setEditingProfile(true)
  }
  useEffect(() => {
    if (!editingProfile) {
      const opener = returnTo.current
      if (opener?.isConnected) opener.focus()
      else if (opener) {
        const card = document.getElementById(editSection)?.closest('section')
        const fallback = card?.querySelector('button') ?? document.getElementById('edit-profile')
        fallback?.focus()
      }
      returnTo.current = null
      return
    }
    const target = focusOnOpen.current === 'heading' ? editorHeading.current
      : notesOnly ? notesInput.current
      : (editSection === 'profile-education' || editSection === 'profile-about') && focusOnOpen.current === 'section'
        ? editorForm.current?.querySelector<HTMLElement>('[data-education] input')
      : editSection === 'profile-background' ? backgroundInput.current
      : editSection === 'profile-experience' ? experienceInput.current
      : editSection === 'profile-budget' ? budgetInput.current
      : editorForm.current?.querySelector<HTMLElement>(`[data-profile-field="${editSection}"] input, [data-profile-field="${editSection}"] select, [data-profile-field="${editSection}"] textarea`) ?? editorHeading.current
    target?.focus({preventScroll: true})
    if (focusOnOpen.current === 'field') target?.scrollIntoView({block: 'center'})
    else editorHeading.current?.scrollIntoView({block: 'start'})
  }, [editSection, editingProfile, notesOnly])
  const [readError, setReadError] = useNotice()
  const [notice, setNotice] = useNotice()
  const [reportedErrors, setErrors] = useState<ProfileErrors>({})
  const [reloading, setReloading] = useState(false)
  const conflictDetails = useRef<HTMLDetailsElement>(null)
  const saving = useRef(false)
  const manualReload = useRef(false)
  const loadSequence = useRef(0)
  const mounted = useRef(false)

  useEffect(() => {onDirtyChange?.(dirty)}, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  const load = useCallback(async (discard = false) => {
    const sequence = ++loadSequence.current
    try {
      const profile = await api('/profile', responses.ProfileDataSchema)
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

  function adopt(keepDraft: boolean, choice?: ExperienceChoice) {
    const next = editor && adoptProfile(editor, keepDraft, choice)
    setEditor(previous => previous === editor ? next : previous)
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

  async function save(returnAfterSave: boolean) {
    if (!editor || editor.external || !dirty || w.busy || w.uncertain || manualReload.current) return
    if (blankContribution) {
      experienceInput.current?.focus()
      return
    }
    const validation = validateProfileDraft(editor.draft)
    setErrors(validation)
    if (Object.keys(validation).length) {
      requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.profile-form [aria-invalid="true"]')?.focus())
      return
    }

    const body = {
      action_id: crypto.randomUUID(), expected_version: editor.profile.version, confirmed: true,
      fields: saveProfileFields(editor.draft, editor.profile.fields.experiences),
    }
    await w.execute(async () => {
      saving.current = true
      loadSequence.current++
      try {
        const profile = await api('/profile', responses.ProfileDataSchema, json(body, 'PUT'))
        if (mounted.current) {
          if (pendingExperience) setExperienceId(pendingExperience.id)
          setEditor(previous => confirmSavedProfile(previous, profile))
          setNotice("资料已保存。已有申请不会自动改写。")
          if (returnAfterSave) setEditingProfile(false)
        }
      } catch (failure) {
        if (failure instanceof ApiError && failure.code === 'profile_conflict' && mounted.current) {
          setNotice(en ? 'Your changes weren’t saved. Review the latest version.' : '修改未保存，请核对最新版本。')
          await load()
          return
        }
        throw failure
      } finally {
        saving.current = false
      }
    })
  }

  const profile = editor?.profile
  useEffect(() => {if (profile) onFactsChange?.(profile.fields)}, [profile, onFactsChange])
  const fields = editor?.draft
  const currentErrors = fields ? validateProfileDraft(fields) : {}
  const errors = Object.fromEntries(Object.keys(reportedErrors).map(key => [key, currentErrors[key as keyof ProfileErrors]]))
  const external = editor?.external
  const pendingValues = external && fields ? savedFields({
    ...external.fields, ...saveProfileFields(fields), intake_goal: fields.intake_goal,
    destinations: fields.destinations, subject_goal: fields.subject_goal,
  }, chinese) : []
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

  function resolveConflict(value: string) {
    returnTo.current = document.getElementById('profile-education')?.closest('section')?.querySelector('button') ?? null
    focusOnOpen.current = 'section'
    edit('school', {query: value, selected: {kind: 'custom', label: value}})
    setEditSection('profile-education')
    setEditingProfile(true)
  }

  const experiences = profile?.fields.experiences ?? []
  const editingRecord = experiences.find(record => record.id === experienceId)
  const canAddExperience = experiences.length < 30
  const experience = pendingExperience ?? editingRecord
  const incomingExperience = editor && experienceConflict(editor)
  const needsChoice = incomingExperience && (incomingExperience.kind !== 'updated' || incomingExperience.conflicts.length > 0)
  const experienceLabels: Record<ExperienceKey, string> = {
    role: en ? 'Role or project name' : '角色或项目名称',
    organisation: en ? 'Organisation' : '机构',
    dates: en ? 'Dates' : '时间',
    contribution: en ? 'Contribution' : '工作内容',
    outcome: en ? 'Outcome' : '成果',
    evidence: en ? 'Evidence' : '证明材料',
  }
  function editExperience(key: ExperienceKey, value: string) {
    const initial: Experience = experience ?? {
      id: crypto.randomUUID(), role: '', contribution: '', organisation: '', dates: '', outcome: '', evidence: '',
    }
    edit('experienceEdit', {...initial, [key]: value})
  }

  const notSet = en ? 'Not added' : '尚未添加'
  const docCount = w.recordsLoaded && !w.recordsReadError ? w.documents.length : undefined

  return <div className={`page-content profile-content ${styles.profile}`} data-section={section}>

    {external && <section className="connection-notice" aria-label={t("资料更新冲突")}>
      <p role="status">{t("助手或其他窗口已更新已保存资料。你的未保存修改仍保留，请核对后再保存。")}</p>
      {incomingExperience?.kind === 'updated' && <>
        <strong>{en ? 'Latest saved experience' : '最新保存的经历'}</strong>
        <dl className={styles.changedFields}>
          {experienceKeys.map(key => {
            const {latest, edit, conflicts} = incomingExperience
            if (!latest[key] && !conflicts.includes(key)) return null
            return <div key={key}>
              <dt>{experienceLabels[key]}</dt>
              <dd>{latest[key] || notSet}</dd>
              {conflicts.includes(key) && <dd>{en ? 'Your edit' : '你的修改'} · {edit[key] || notSet}</dd>}
            </div>
          })}
          {incomingExperience.latest.source_document_version &&
            <div><dt>{en ? 'Source document version' : '来源文档版本'}</dt><dd>{incomingExperience.latest.source_document_version}</dd></div>}
        </dl>
      </>}
      {incomingExperience?.kind === 'deleted' && <p>{en
        ? `“${incomingExperience.edit.role}” was removed elsewhere. You can restore your edits as a new entry without the old document link.`
        : `“${incomingExperience.edit.role}”已在其他页面删除。你可以将修改保存为新经历，不会恢复原文档关联。`}</p>}
      {incomingExperience?.kind === 'full' && <p>{en
        ? 'The latest profile already has 30 experiences. Copy your unsaved experience before accepting the latest records.'
        : '最新资料已有 30 条经历。采用最新记录前，请先复制未保存的经历。'}</p>}
      <details ref={conflictDetails}><summary>{t("查看最新保存的资料")}</summary><dl className={styles.changedFields}>
        {savedFields(external.fields, chinese).map(({label, value}, index) => <div key={label}>
          <dt>{label}</dt><dd>{value}</dd>
          {pendingValues[index]?.value !== value && <dd>{en ? 'In your draft' : '当前草稿'} · {pendingValues[index]?.value}</dd>}
        </div>)}
      </dl></details>
      <div className="action-row">
        <button className="outline-button" disabled={blocked} onClick={() => adopt(false)}>{t("采用最新资料，替换未保存修改")}</button>
        {needsChoice ? <>
          <button className="outline-button" disabled={blocked} onClick={() => adopt(true, 'latest')}>
            {incomingExperience.kind === 'updated' ? (en ? 'Use saved values for conflicts' : '冲突项采用已保存内容')
              : (en ? 'Discard this experience edit' : '放弃本条经历的修改')}
          </button>
          {incomingExperience.kind !== 'full' && <button className="outline-button" disabled={blocked} onClick={() => adopt(true, 'mine')}>
            {incomingExperience.kind === 'deleted' ? (en ? 'Restore as a new entry' : '恢复为新经历')
              : (en ? 'Use my edits for conflicts' : '冲突项采用我的修改')}
          </button>}
        </> : <button className="outline-button" disabled={blocked} onClick={() => adopt(true)}>{t("保留我的修改并核对最新资料")}</button>}
      </div>
    </section>}
    {readError && <div role="alert" className="connection-notice">{readError} <button className="outline-button" disabled={blocked} onClick={() => void load()}>{t("重新读取资料")}</button></div>}
    {!profile && !readError && <p role="status">{t("正在读取资料…")}</p>}
    {profile && fields && <>
      {!editingProfile && notice && <p role="status" className={styles.notice}>{notice}</p>}
      <div hidden={editingProfile}><ProfileOverview workspace={w} profile={profile} resume={section === 'experience'}
        tabs={tabs?.({Experience: experiences.length, Documents: docCount})}
        onSectionChange={onSectionChange} onDocuments={onDocuments} onAsk={onAsk}
        openEditor={openEditor} selectExperience={setExperienceId} onResolve={resolveConflict}/></div>
      {editingProfile && <div className={styles.editHeading}>
        <h1 ref={editorHeading} tabIndex={-1} className={styles.editTitle}>
          {notesOnly ? (en ? 'Edit notes' : '编辑备注') : editingExperience ? (en ? 'Edit experience' : '编辑经历')
            : en ? (editSection === 'profile-about' ? 'Edit profile' : 'Edit profile facts') : '编辑个人资料'}
        </h1>
        <button type="button" disabled={blocked} className={styles.cancel} onClick={() => {
          if (dirty && !window.confirm(en ? 'Discard unsaved changes?' : '放弃未保存的修改？')) return
          setEditor(startEditor(external ?? profile))
          setErrors({})
          setNotice('')
          setEditingProfile(false)
        }}>{dirty || editSection === 'profile-about' ? (en ? 'Cancel' : '取消') : (en ? 'View saved profile' : '查看已保存资料')}</button>
        <button type="submit" form="edit-profile-form" className={styles.primaryBtn}
          disabled={blocked || !dirty || Boolean(external)}>{en ? 'Save changes' : '保存修改'}</button>
      </div>}
      <form ref={editorForm} id="edit-profile-form" hidden={!editingProfile} className={`profile-form ${styles.form}`}
        onSubmit={event => {
          event.preventDefault()
          const submitter = event.nativeEvent instanceof SubmitEvent ? event.nativeEvent.submitter : null
          void save(Boolean(submitter && !event.currentTarget.contains(submitter)))
        }}>
        {!notesOnly && (editingExperience || pendingExperience || canAddExperience) && <nav className={styles.sections}
          aria-label={en ? 'Edit sections' : '编辑分区'}>
          <button type="button" aria-pressed={!editingExperience} onClick={() => {
            focusOnOpen.current = 'section'
            setEditSection('profile-about')
          }}>{en ? 'Facts' : '基本资料'}</button>
          <button type="button" aria-pressed={editingExperience} onClick={() => {
            focusOnOpen.current = 'section'
            setEditSection('profile-experience')
          }}>{en ? 'Experience' : '经历'}</button>
        </nav>}
        {((editingExperience && pendingFacts) || (pendingExperience && showFacts)) && <p role="status" className={styles.help}>{en
          ? 'You also have unsaved changes in Facts. Saving will confirm both your experience and the profile fields below.'
          : '基本资料中还有未保存的修改。保存时将同时确认个人经历和下方的基本资料。'}</p>}
        {notesOnly && <fieldset disabled={inputsBlocked}>
          <legend>{en ? 'Tests and languages' : '考试和语言'}</legend>
          <label className={styles.experienceField}>{labels.background}
            <textarea ref={notesInput} rows={8} value={fields.background} maxLength={4000}
              aria-describedby="shared-notes-help" onChange={event => edit('background', event.target.value)}/>
          </label>
          <p id="shared-notes-help" className={styles.help}>{en
            ? 'Include the test name, score and date or language level. Existing document records stay separate.'
            : '请填写考试名称、成绩和日期，或语言水平。已有文档记录会单独保留。'}</p>
        </fieldset>}
        {((editingExperience && (canAddExperience || editingRecord)) || pendingExperience) && <fieldset disabled={inputsBlocked}>
          <legend><BriefcaseBusiness size={18} aria-hidden="true"/>{en ? 'Project, work or volunteering' : '项目、工作或志愿活动'}</legend>
          <div className={styles.grid}>
            <label className={styles.wide}>{en ? 'Your experience' : '个人经历'}
              <textarea ref={experienceInput} rows={5} maxLength={4000} required={Boolean(pendingExperience)}
                placeholder={en ? 'Describe your contribution' : '请说明你负责的工作'}
                aria-invalid={blankContribution} aria-describedby={blankContribution ? 'experience-contribution-error' : undefined}
                value={experience?.contribution ?? ''} onChange={event => editExperience('contribution', event.target.value)}/>
            </label>
            {blankContribution && <p className={styles.wide} id="experience-contribution-error" role="alert">{en ? 'Describe what you did.' : '请说明你的工作内容。'}</p>}
            <label>{experienceLabels.role}
              <input maxLength={200} required={Boolean(pendingExperience)} pattern=".*\S.*" value={experience?.role ?? ''}
                onChange={event => editExperience('role', event.target.value)}/>
            </label>
            <label>{en ? 'Organisation (optional)' : '机构（选填）'}
              <input maxLength={200} value={experience?.organisation ?? ''} onChange={event => editExperience('organisation', event.target.value)}/>
            </label>
            <label>{en ? 'Dates (optional)' : '时间（选填）'}
              <input maxLength={200} value={experience?.dates ?? ''} onChange={event => editExperience('dates', event.target.value)}/>
            </label>
            <label>{en ? 'Outcome (optional)' : '成果（选填）'}
              <textarea maxLength={4000} value={experience?.outcome ?? ''} onChange={event => editExperience('outcome', event.target.value)}/>
            </label>
            <label>{en ? 'Evidence (optional)' : '证明材料（选填）'}
              <textarea maxLength={4000} value={experience?.evidence ?? ''} onChange={event => editExperience('evidence', event.target.value)}/>
            </label>
          </div>
          <p className={styles.help}>{en ? 'Your experience stays in your confirmed profile. It is not automatically sent to a model.' : '个人经历保存在已确认资料中，不会自动发送给模型。'}</p>
        </fieldset>}
        <fieldset data-education disabled={inputsBlocked || !showFacts} hidden={!showFacts}>
          <legend><GraduationCap size={18} aria-hidden="true"/>{t("我的教育经历")}</legend>
          <div className={styles.grid}>
            <ProfileLookup label={labels.school} value={fields.school} search={schoolOptions} suggestions={schoolSuggestions}
              placeholder={t("搜索学校名称或简称")} selectedDetail={selectedSchool ? schoolOption(selectedSchool).detail : undefined}
              manualLabel={t("手动保留校名")} error={errors.school} onChange={value => edit('school', value)}/>
            <ProfileLookup label={labels.prior_major} value={fields.prior_major} search={majorOptions}
              placeholder={t("搜索中国本科专业名称或代码")} selectedDetail={selectedMajor ? t("专业代码 {0}", selectedMajor.source.code) : undefined}
              manualLabel={t("手动保留原专业")} error={errors.prior_major} onChange={value => edit('prior_major', value)}/>
            <small className={styles.wide}><a href="/profile-reference-sources.txt" target="_blank" rel="noopener noreferrer">{t("参考数据来源")}</a></small>
            <div className={styles.wide}>
              <label data-profile-field="profile-education">{labels.education}
                <textarea value={fields.education} rows={3} maxLength={4000} aria-describedby="profile-education-help"
                  onChange={event => edit('education', event.target.value)}/>
              </label>
              <small id="profile-education-help" className={styles.help}>{fields.degree_goal==='phd'
                ? (en?'Include your degree, institution, graduation date, thesis topic and grade with its scale.':'请注明学位、学校、毕业时间、论文题目，以及成绩和评分标准。')
                : t("例如：目前本科大三，预计 2028 年 6 月毕业；也可补充交换或其他学习经历。")}</small>
            </div>
            {(!editingExperience || changed.includes('background')) && <div className={styles.wide}>
              <label>{labels.background}
                <textarea ref={backgroundInput} value={fields.background} rows={3} maxLength={4000} aria-describedby="profile-background-help"
                  onChange={event => edit('background', event.target.value)}/>
              </label>
              <small id="profile-background-help" className={styles.help}>{fields.degree_goal==='phd'
                ? (en?'For research, note the question, methods, your contribution and results. Name any thesis, paper or project that supports it; add grades and language scores with their scales.':'科研经历请注明问题、方法、你的贡献和结果，并列出相关论文或项目作为佐证；成绩和语言分数请注明评分标准。')
                : t("例如：GPA 3.6/4.0、雅思 7.0，以及相关课程、项目、科研或实习。成绩请注明满分或评分标准。")}</small>
            </div>}
          </div>
        </fieldset>
        <fieldset disabled={inputsBlocked || !showFacts} hidden={!showFacts}>
          <legend><Globe2 size={18} aria-hidden="true"/>{en ? 'Study plans' : '学习计划'}</legend>
          <div className={styles.grid}>
            <label data-profile-field="profile-goals">{labels.degree_goal}
              <select value={fields.degree_goal ?? ''} onChange={event => edit('degree_goal', event.target.value as ProfileFields['degree_goal'] || null)}>
                <option value="">{t("尚未确定")}</option>
                {Object.entries(degreeNames).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
              </select>
            </label>
            <div data-profile-field="profile-subject">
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
            <div data-profile-field="profile-destinations"><DestinationPicker value={fields.destination_choices} legacy={fields.destinations}
              onChange={value => edit('destination_choices', !value.length && !fields.destinations.length &&
                profile.fields.destination_choices == null ? null : value)}/></div>
            <div data-profile-field="profile-intake">
              <IntakePicker previous={originalIntake || undefined} value={fields.intake_choice} onChange={value => updateDraft({
                intake_choice: value, intake_goal: value.kind ? fields.intake_goal : originalIntake ?? '',
              })}
                error={errors.intake_choice}/>
              {originalIntake && !fields.intake_choice.kind && <div className={styles.legacy}>
                <button type="button" className="outline-button" onClick={() => edit('intake_goal', '')}>{t("清除原有入学时间")}</button>
              </div>}
            </div>
            <div className={styles.wide}>
              <label data-profile-field="profile-preferences">{labels.study_preferences}
                <textarea value={fields.study_preferences} rows={3} maxLength={4000} aria-describedby="profile-preferences-help"
                  onChange={event => edit('study_preferences', event.target.value)}/>
              </label>
              <small id="profile-preferences-help" className={styles.help}>{t("例如：偏好英语授课、实践课程或研究方向；毕业后希望从事什么工作，也可写下尚在考虑的问题。")}</small>
            </div>
          </div>
        </fieldset>
        <fieldset disabled={inputsBlocked || !showFacts} hidden={!showFacts}>
          <legend><Wallet size={18} aria-hidden="true"/>{t("预算（选填）")}</legend>
          <label className={styles.budgetToggle}>
            <input type="checkbox" ref={budgetInput} checked={fields.budget !== null} onChange={event => edit('budget',
              event.target.checked ? {amount: '', currency: 'CNY', period: 'year'} : null)}/>
            {t("记录预算")}
          </label>
          {fields.budget && <BudgetFields budget={fields.budget} onChange={value => edit('budget', value)}/>}
        </fieldset>
        <div className={styles.saveBar}>
          <div className={`action-row ${styles.actions}`}>
            <button className="primary-button" disabled={blocked || !dirty || Boolean(external)}>{t("确认并保存资料")}</button>
            <button type="button" className="outline-button" disabled={blocked} onClick={() => void reset()}>{t("重新读取已保存版本")}</button>
            {external && <button type="button" className="outline-button" onClick={() => {
              const details = conflictDetails.current
              if (details) {
                details.open = true
                details.querySelector('summary')?.focus()
                details.scrollIntoView({block:'center'})
              }
            }}>{en ? 'Review changes' : '对比修改'}</button>}
            {!dirty && notice && <button type="button" className="outline-button" onClick={() => setEditingProfile(false)}>{en ? 'Return to profile' : '返回个人资料'}</button>}
            <span role="status">{reloading ? t("正在读取已保存资料…") : external ? (en ? 'Your changes weren’t saved. Another version is available.' : '修改未保存，已有更新版本。') : notice || (dirty ? t("有未保存的修改") : t("所有修改已保存"))}</span>
          </div>
        </div>
      </form>
      <div hidden={!editingProfile||editingExperience||notesOnly}><ProfileDocuments workspace={w} profile={external ?? profile} reloading={reloading}
        reloadProfile={load}
        onProfile={value => setEditor(previous => receiveProfile(previous, value))}/></div>
    </>}
  </div>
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
    <label>{t("预算周期")}<select value={budget.period} onChange={event => {
      const period = event.target.value
      if (period === 'month' || period === 'year' || period === 'total') onChange({...budget, period})
    }}>
      {Object.entries(budgetPeriods).map(([period, label]) => <option key={period} value={period}>{label}</option>)}
    </select></label>
  </div>
}

type SnapshotPreview = responses.ResponseOf<typeof responses.ProfileSnapshotPreviewSchema> & {target_id?: string}
export function ProfileSnapshot({workspace:w}:{workspace:Workspace}) {
  const [preview,setPreview]=useState<SnapshotPreview|null>(null),[error,setError]=useNotice(),[done,setDone]=useState(false)
  const identity=useRef({id:w.applicationId,version:w.detail?.application.version});identity.current={id:w.applicationId,version:w.detail?.application.version}
  const request=useRef(0)
  useEffect(()=>{request.current++;setPreview(null);setError('');setDone(false);return()=>{request.current++}},[w.applicationId,w.detail?.application.version])
  async function review(){if(!w.detail)return;const id=w.detail.application.application_id,version=w.detail.application.version,sequence=++request.current;try{const result=await api(`/applications/${id}/profile-snapshot`, responses.ProfileSnapshotPreviewSchema);if(sequence!==request.current||identity.current.id!==id||identity.current.version!==version)return;setPreview({...result,target_id:id});setError('')}catch(e){if(sequence===request.current)setError((e as Error).message)}}
  async function apply(){if(!w.detail||!preview||preview.target_id!==w.detail.application.application_id||preview.expected_application_version!==w.detail.application.version)return;const id=preview.target_id,body={action_id:crypto.randomUUID(),expected_profile_version:preview.expected_profile_version,expected_application_version:preview.expected_application_version,confirmed:true};await w.execute(async()=>{await api(`/applications/${id}/profile-snapshot`, responses.ProfileSnapshotReceiptSchema,json(body));setPreview(null);setDone(true)})}
  return <section className="profile-snapshot"><h2>{t("使用已确认的个人资料")}</h2><p>{t("先预览将用于本申请的资料，核对后再确认。以后修改个人资料不会自动改写本申请。")}</p><button className="outline-button" disabled={w.busy||w.uncertain} onClick={()=>void review()}>{t("预览将用于本申请的资料")}</button>{error&&<p role="alert">{error}</p>}{done&&<p role="status">{t("这些资料已用于当前申请。")}</p>}{preview&&<div className="snapshot-review"><p>{t("资料版本")} {preview.expected_profile_version} {t("· 申请版本")} {preview.expected_application_version}</p><h3>{t("将使用的个人资料")}</h3><dl className="snapshot-fields">{preview.changes.map(c=><div key={c.key}><dt>{labels[c.key.replace(/^profile\./, '') as keyof ProfileFields] || c.key}</dt><dd>{t("已保存：")}{formatValue(c.previous)}</dd><dd>{t("将使用：")}{formatValue(c.proposed)}</dd><dd>{c.status==='unchanged'?t("无变化"):t("请核对变更")}</dd></div>)}</dl><h3>{t("将关联的资料原件")}</h3>{preview.profile.documents.length?<ul>{preview.profile.documents.map(doc=><li key={doc.document_id}>{doc.filename} {t("· 版本")} {doc.version} · {w.detail?.documents.some(d=>d.document_id===doc.document_id)?t("已关联到本申请"):t("确认后新增关联")}</li>)}</ul>:<p>{t("这份资料没有关联原件。")}</p>}{preview.warnings.map((text,i)=><p className="connection-notice" key={i}>{text}</p>)}<p>{t("这里只使用你已确认的资料。是否符合录取条件、材料是否齐全，仍需逐项核对。")}</p><button className="primary-button" disabled={w.busy||w.uncertain} onClick={()=>void apply()}>{t("确认使用这些资料")}</button><button className="outline-button" onClick={()=>setPreview(null)}>{t("取消")}</button></div>}</section>
}
