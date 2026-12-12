'use client'

import { documentKinds } from './profile-documents'
import { budgetPeriods,degreeNames,formatValue,labels,savedFields } from './profile-field-display'

import { ProfileDocuments } from './profile-documents'

import { useAcademicLabel } from '@/lib/academic-names'
import { applicantName,defaultApplicantName } from '@/lib/applicant-name'
import { countryLabel } from '@/lib/catalogue'
import {
profileCompleteness,profileFactValues,adoptProfile,confirmSavedProfile,emptyReference,hasProfileEdits,intakeLabel,
receiveProfile,saveProfileFields,startEditor,validateProfileDraft,
type Editor,
type ProfileDraft,type ProfileErrors,type ProfileFields
} from '@/lib/profile-editor'
import {
findPriorMajor,findSchool,searchIntendedSubjects,searchPriorMajors,searchSchools,suggestSchoolsFromEducation,
type SchoolReference,
} from '@/lib/profile-reference'
import * as responses from '@/lib/response-schemas'
import type { Workspace } from '@/lib/use-workspace'
import { api,ApiError,json } from '@/lib/workspace-api'
import { ArrowRight,Pencil,Upload } from 'lucide-react'
import { useCallback,useEffect,useRef,useState } from 'react'
import { currentLanguage,t } from '../lib/language'
import { useNotice } from "../lib/use-notice"
import { DestinationPicker,IntakePicker,ProfileLookup } from './profile-controls'
import styles from './profile-workspace.module.css'

const WORDS: Record<string, number> = {one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,eleven:11,twelve:12}
const DEGREE = /\b(BSc|B\.Sc|BA|B\.A|BEng|B\.Eng|BBA|LLB|MSc|M\.Sc|MA|M\.A|MBA|MEng|M\.Eng|PhD|EdD)\b/i
const GRADE = /(first class(?: honours)?|second class upper|second class lower|upper second|lower second|2:1|2:2|first division|distinction|merit)/i
const SPAN = /\b((?:19|20)\d{2})\s*[–—-]\s*((?:19|20)\d{2}|present|now)\b/i
const INSTITUTION = /\b((?:University|College|Institute|Polytechnic|Academy) of [A-Z][\w'-]+|[A-Z][\w'&.-]*(?:\s+[A-Z][\w'&.-]*)*\s+(?:University|College|Institute|Polytechnic|Academy))\b/
const SKILLS = ['SQL','Excel','Python','R','Tableau','Power BI','Bloomberg','SAS','KYC','reconciliation','settlement','payments','merchant support','risk','compliance','modelling','forecasting','audit','payroll','customer support']

/** Reads what the free-text notes already state. It extracts, never invents: no match, no row. */
function notesFacts(education: string, background: string) {
  const all = `${education} ${background}`
  const degree = DEGREE.exec(all)?.[1] ?? null
  const field = degree ? new RegExp(`${degree.replace('.', '\\.')}\\s+([^,.;]+)`, 'i').exec(all)?.[1]?.trim() ?? null : null
  const cgpa = /\bCGPA\s*:?\s*([0-9.]+\s*\/\s*[0-9.]+)/i.exec(all)?.[1] ?? /\bGPA\s*:?\s*([0-9.]+\s*\/\s*[0-9.]+)/i.exec(all)?.[1] ?? null
  const grade = GRADE.exec(all)?.[1] ?? null
  const yearsMatch = /\b([0-9]{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*(?:\+\s*)?years?\b/i.exec(background)
  const years = yearsMatch ? (/^[0-9]+$/.test(yearsMatch[1]) ? Number(yearsMatch[1]) : WORDS[yearsMatch[1].toLowerCase()] ?? null) : null
  const sector = /\byears?\s+(?:of\s+)?(?:in|working in)\s+([^,(.]+)/i.exec(background)?.[1]?.trim() ?? null
  const roleRaw = /\bcurrently\s+([^,.;:]+)/i.exec(background)?.[1]?.trim() ?? null
  const role = roleRaw ? roleRaw.replace(/\s+at\s+.*$/i, '').trim() : null
  const team = /\bteam of\s+(\d+)/i.exec(background)?.[1] ?? null
  const span = SPAN.exec(education)?.[0] ?? null
  const institution = INSTITUTION.exec(education)?.[1] ?? null
  const skills = SKILLS.filter(skill => new RegExp(`\\b${skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(background))
  return {degree, field, cgpa, grade, years, sector, role, team, span, institution, skills}
}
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

export function Profile({workspace: w, onDirtyChange, onFactsChange, section='facts',onDocuments}: {workspace: Workspace; onDirtyChange?: (dirty: boolean) => void; onFactsChange?: (fields: ProfileFields) => void; section?:'facts'|'experience';onDocuments?:()=>void}) {
  const chinese = useAcademicLabel()
  const en=currentLanguage()==='en'
  const [name,setName]=useState(defaultApplicantName)
  useEffect(()=>{setName(applicantName())},[])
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
        const profile = await api('/profile', responses.ProfileDataSchema, json(body, 'PUT'))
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
  useEffect(() => {if (profile) onFactsChange?.(profile.fields)}, [profile, onFactsChange])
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

  // Completeness counts only the eight facts the rest of the workspace actually reads.
  const savedFact = profile?.fields
  const destinationsText = savedFact ? (savedFact.destination_choices?.map(choice => countryLabel(choice.code || choice.label)).join(', ') || (savedFact.destinations ?? []).map(value => countryLabel(value)).join(', ')) : ''
  const intakeText = savedFact?.intake_choice ? intakeLabel(savedFact.intake_choice) : (savedFact?.intake_goal || '')
  const budgetValue = savedFact?.budget ? `${Number(savedFact.budget.amount).toLocaleString('en-GB')} ${savedFact.budget.currency} · ${(budgetPeriods[savedFact.budget.period as keyof typeof budgetPeriods] ?? '').toLowerCase()}` : ''
  const factRows = savedFact ? {
    school: formatValue(chinese(savedFact.school?.label)),
    major: formatValue(chinese(savedFact.prior_major?.label)),
    education: formatValue(savedFact.education),
    background: formatValue(savedFact.background),
    degree: formatValue(savedFact.degree_goal),
    subject: formatValue(chinese(savedFact.intended_subject?.label ?? savedFact.subject_goal)),
    destinations: formatValue(destinationsText),
    intake: formatValue(intakeText),
    preferences: formatValue(savedFact.study_preferences),
    budget: formatValue(budgetValue),
  } : null
  const facts = profileFactValues(savedFact)
  const completeness = profileCompleteness(savedFact)
  // An empty profile is a starting point, not a broken page: it never renders a
  // column of "Not set" rows.
  const hasFacts = Object.values(facts).some(Boolean) || Boolean(savedFact?.school?.label || savedFact?.prior_major?.label)
  const gaps = factRows ? [
    !facts.education?(en?'education history':'教育经历'):null,
    !facts.background?(en?'grades and tests':'成绩与考试'):null,
    !facts.degree_goal?(en?'degree goal':'目标学位'):null,
    !facts.intended_subject?(en?'intended subject':'意向专业'):null,
    !facts.destinations?(en?'destinations':'意向地区'):null,
    !facts.intake_goal?(en?'intake':'入学时间'):null,
    !facts.study_preferences?(en?'study preferences':'学习偏好'):null,
    !facts.budget?(en?'budget':'预算'):null,
  ].filter(Boolean) as string[] : []


  // The read view states facts; anything taken from the free-text notes is labelled
  // as such, so a parsed value is never mistaken for a typed field.
  const savedForView = profile?.fields
  const factsFromNotes = notesFacts(savedForView?.education ?? '', savedForView?.background ?? '')
  const [conflictDismissed, setConflictDismissed] = useState(false)
  const schoolName = chinese(savedForView?.school?.label)
  const notesText = `${savedForView?.education ?? ''} ${savedForView?.background ?? ''}`.toLowerCase()
  const conflict = schoolName && !notesText.includes(schoolName.toLowerCase())
    ? {field: schoolName, text: chinese(factsFromNotes.institution) || (en ? 'another institution' : '另一所学校')}
    : null
  function resolveConflict(value: string) {
    edit('school', {query: value, selected: {kind: 'custom', label: value}})
    setEditingProfile(true)
  }

  const experienceRows: {label: string; value: string}[] = [
    {label: en ? 'Years of experience' : '工作年限', value: factsFromNotes.years !== null ? `${factsFromNotes.years} ${en ? 'years' : '年'}` : ''},
    {label: en ? 'Current role' : '当前职位', value: factsFromNotes.role ?? ''},
    {label: en ? 'Industry' : '行业', value: factsFromNotes.sector ? t(factsFromNotes.sector) : ''},
    {label: en ? 'Team size' : '团队规模', value: factsFromNotes.team ? `${factsFromNotes.team} ${en ? 'people' : '人'}` : ''},
  ]
  const skills = factsFromNotes.skills

  // Read view: the four target facts, then one card per real fact group. Every
  // source label names where the value came from; parsed notes are never passed
  // off as a transcript.
  const factsView = section !== 'experience'
  const notSet = en ? 'Not set' : '未设置'
  const sourceYou = en ? 'You entered' : '你填写'
  const sourceNotes = en ? 'From your notes' : '来自备注'
  const sourceCheck = en ? 'Check this' : '请核对'
  const degreeName = savedForView?.degree_goal ? degreeNames[savedForView.degree_goal] : ''
  const subjectName = chinese(savedForView?.intended_subject?.label ?? savedForView?.subject_goal)
  const destinationLine = destinationsText ? destinationsText.split(', ').map(value => chinese(value)).join(', ') : ''
  const targetLine = [degreeName, subjectName].filter(Boolean)
  const contextLine = [targetLine.join(' '), intakeText, destinationLine].filter(Boolean).join(', ')
  const stripCells = [
    {label: en ? 'Target' : '目标', value: targetLine.join(' · ')},
    {label: en ? 'Intake' : '入学', value: intakeText},
    {label: en ? 'Destination' : '地区', value: destinationLine},
    {label: en ? 'Budget' : '预算', value: budgetValue},
  ]
  const institutionValue = chinese(savedForView?.school?.label) || (factsFromNotes.institution ? chinese(factsFromNotes.institution) : '')
  const degreeValue = [factsFromNotes.degree, factsFromNotes.field ? chinese(factsFromNotes.field) : '']
    .filter(Boolean).join(' ') + (factsFromNotes.span ? `, ${factsFromNotes.span}` : '')
  const educationFacts: {label: string; value: string; source?: string; tone?: 'brand' | 'clay'}[] = [
    {label: en ? 'Institution' : '学校', value: institutionValue,
      source: institutionValue ? (savedForView?.school ? (conflict ? sourceCheck : sourceYou) : sourceNotes) : undefined,
      tone: conflict ? 'clay' : 'brand'},
    {label: en ? 'Degree' : '学位', value: degreeValue, source: degreeValue ? sourceNotes : undefined, tone: 'brand'},
    {label: en ? 'Prior major' : '原专业', value: chinese(savedForView?.prior_major?.label) || '',
      source: savedForView?.prior_major ? sourceYou : undefined, tone: 'brand'},
    {label: en ? 'GPA' : 'GPA', value: [factsFromNotes.cgpa, factsFromNotes.grade].filter(Boolean).join(' · '),
      source: factsFromNotes.cgpa ? sourceNotes : undefined, tone: 'brand'},
    {label: en ? 'Relevant modules' : '相关课程', value: ''},
  ]
  const experienceFacts = experienceRows.map(row => ({...row, source: row.value ? sourceNotes : undefined, tone: 'brand' as const}))
  const goalChips = [
    {label: en ? 'Role' : '职位', value: factsFromNotes.role ?? ''},
    {label: en ? 'Sector' : '行业', value: factsFromNotes.sector ? t(factsFromNotes.sector) : ''},
    {label: en ? 'Location' : '地区', value: destinationLine},
  ]
  const profileDocs = profile?.documents ?? []
  const docCount = profileDocs.length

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
      <div className={styles.view} hidden={editingProfile}>
        <header className={styles.header}>
          <div className={styles.identity}>
            <span className={styles.avatar} aria-hidden="true">{name?<img src="/workspace/art/ada.webp" alt=""/>:<span className={styles.avatarMark}>W</span>}</span>
            <div className={styles.nameBlock}>
              <h1 className={styles.name}>{section==='experience'?(en?'Experience':'个人经历'):(name||(en?'Your profile':'你的资料'))}</h1>
              <p className={styles.context}>{contextLine || (factsView&&!hasFacts
                ? (en?'Nothing saved yet. Start with your education and goals.':'还没有已保存的资料。先从教育背景和目标开始。')
                : notSet)}</p>
            </div>
          </div>
          <div className={styles.headerActions}>
            {/* An empty profile has one way in, and it sits in the card that explains it. */}
            {factsView&&!hasFacts?null:<>
              <button type="button" className={styles.outlineBtn} onClick={()=>setEditingProfile(true)}>
                {section==='experience'?(en?'Edit experience':'编辑经历'):(en?'Edit facts':'编辑资料')}
              </button>
              {factsView&&gaps.length>0?<button type="button" className={styles.primaryBtn} onClick={()=>setEditingProfile(true)}>
                {en?`Review ${gaps.length} gaps`:`核对 ${gaps.length} 项缺口`}<ArrowRight size={15} aria-hidden="true"/>
              </button>:null}
            </>}
          </div>
        </header>

        {hasFacts||!factsView?<ul className={styles.strip} aria-label={en?'Profile targets':'申请目标'}>
          {stripCells.map(cell=><li className={styles.stripCell} key={cell.label}>
            <span className={styles.stripLabel}>{cell.label}</span>
            <span className={styles.stripValue} data-empty={!cell.value}>{cell.value||notSet}</span>
          </li>)}
        </ul>:null}

        <div className={styles.columns}>
          <div className={styles.stack}>
            {factsView&&!hasFacts?<section className={styles.startCard} aria-labelledby="profile-start">
              <h2 className={styles.startTitle} id="profile-start">{en?'Start with your education':'从教育背景开始'}</h2>
              <p className={styles.startNote}>{en
                ?'These facts are entered once and read by Match, Review, Writing and Funding. Anything you leave out simply stays unverified.'
                :'这些信息只需填写一次，匹配、审阅、写作与资助都会读取。没有填写的部分会保持“未核实”。'}</p>
              <ul className={styles.startList}>
                <li>{en?'Institution, degree and grades':'学校、学位与成绩'}</li>
                <li>{en?'Destinations, intake and budget':'意向地区、入学时间与预算'}</li>
                <li>{en?'Experience and skills, in your own words':'用自己的话记录经历与技能'}</li>
              </ul>
              <div className={styles.startActions}>
                <button type="button" className={styles.primaryBtn} onClick={()=>setEditingProfile(true)}>
                  {en?'Add your facts':'填写资料'}<ArrowRight size={15} aria-hidden="true"/>
                </button>
                {onDocuments?<button type="button" className={styles.outlineBtn} onClick={()=>onDocuments()}>
                  {en?'Add a document instead':'改为添加文档'}
                </button>:null}
              </div>
            </section>:<>
            <section className={styles.card} aria-labelledby="profile-education">
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle} id="profile-education">{en?'Education':'教育背景'}</h2>
                <button type="button" className={styles.iconBtn} aria-label={en?'Edit education':'编辑教育背景'} onClick={()=>setEditingProfile(true)}><Pencil size={15} aria-hidden="true"/></button>
              </div>
              {conflict&&!conflictDismissed?<div className={styles.conflict} role="alert">
                <b>{en?'Check this':'请核对'}</b>
                <p>{en?`Your institution field says ${conflict.field}, but your notes say ${conflict.text}. Only one can be your current degree.`:`“学校”字段是 ${conflict.field}，但备注里写的是 ${conflict.text}。两者只能有一个是你当前的学历。`}</p>
                <div className={styles.conflictActions}>
                  <button onClick={()=>resolveConflict(conflict.text)}>{en?`Use ${conflict.text}`:`使用 ${conflict.text}`}</button>
                  <button onClick={()=>setConflictDismissed(true)}>{en?'Keep my field':'保留我的填写'}</button>
                </div>
              </div>:null}
              <div className={styles.rows}>
                {educationFacts.map(row=><div className={styles.row} key={row.label}>
                  <span className={styles.rowLabel}>{row.label}</span>
                  <span className={styles.rowValue} data-empty={!row.value}>{row.value||notSet}</span>
                  {row.value&&row.source?<span className={styles.rowSource} data-tone={row.tone}>{row.source}</span>:null}
                </div>)}
              </div>
            </section>

            {factsView?<section className={styles.card} aria-labelledby="profile-tests">
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle} id="profile-tests">{en?'Test scores':'考试成绩'}</h2>
                <button type="button" className={styles.iconBtn} aria-label={en?'Edit test scores':'编辑考试成绩'} onClick={()=>setEditingProfile(true)}><Pencil size={15} aria-hidden="true"/></button>
              </div>
              <p className={styles.empty}>{en?'Not added yet':'尚未添加'}
                <button type="button" className={styles.emptyAction} onClick={()=>setEditingProfile(true)}>{en?'Add a score':'添加成绩'}</button>
              </p>
            </section>:null}

            {factsView?<section className={styles.card} aria-labelledby="profile-languages">
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle} id="profile-languages">{en?'Languages':'语言'}</h2>
                <button type="button" className={styles.iconBtn} aria-label={en?'Edit languages':'编辑语言'} onClick={()=>setEditingProfile(true)}><Pencil size={15} aria-hidden="true"/></button>
              </div>
              <p className={styles.empty}>{en?'Not added yet':'尚未添加'}
                <button type="button" className={styles.emptyAction} onClick={()=>setEditingProfile(true)}>{en?'Add a language':'添加语言'}</button>
              </p>
            </section>:null}

            {!factsView?<section className={styles.card} aria-labelledby="profile-experience">
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle} id="profile-experience">{en?'Experience':'经历与能力'}</h2>
                <button type="button" className={styles.iconBtn} aria-label={en?'Edit experience':'编辑经历'} onClick={()=>setEditingProfile(true)}><Pencil size={15} aria-hidden="true"/></button>
              </div>
              <div className={styles.rows}>
                {experienceFacts.map(row=><div className={styles.row} key={row.label}>
                  <span className={styles.rowLabel}>{row.label}</span>
                  <span className={styles.rowValue} data-empty={!row.value}>{row.value||notSet}</span>
                  {row.value?<span className={styles.rowSource}>{row.source}</span>:null}
                </div>)}
                {skills.length?<div className={styles.row}>
                  <span className={styles.rowLabel}>{en?'Skills and tools':'技能与工具'}</span>
                  <ul className={styles.skillChips}>{skills.map(skill=><li key={skill}>{skill}</li>)}</ul>
                </div>:null}
              </div>
            </section>:null}

            <section className={`${styles.card} ${styles.goalsCard}`} aria-labelledby="profile-goals">
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle} id="profile-goals">{en?'Goals':'目标'}</h2>
                <button type="button" className={styles.iconBtn} aria-label={en?'Edit goals':'编辑目标'} onClick={()=>setEditingProfile(true)}><Pencil size={15} aria-hidden="true"/></button>
              </div>
              <ul className={styles.goalChips}>
                {goalChips.map(chip=><li className={styles.goalChip} key={chip.label}>
                  <span>{chip.label}</span><b data-empty={!chip.value}>{chip.value||notSet}</b>
                </li>)}
              </ul>
              <p className={styles.goalNote}>{en?'Facts entered once and read by Match, Review, Writing and Funding.':'这些信息只需填写一次，会被匹配、审阅、写作和资助功能读取。'}</p>
            </section>

            {!factsView?<section className={styles.card} aria-labelledby="profile-budget">
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle} id="profile-budget">{en?'Budget':'预算'}</h2>
                <button type="button" className={styles.iconBtn} aria-label={en?'Edit budget':'编辑预算'} onClick={()=>setEditingProfile(true)}><Pencil size={15} aria-hidden="true"/></button>
              </div>
              <div className={styles.rows}>
                <div className={styles.row}>
                  <span className={styles.rowLabel}>{en?'Per period':'按周期'}</span>
                  <span className={styles.rowValue} data-empty={!budgetValue}>{budgetValue||notSet}</span>
                  {budgetValue?<span className={styles.rowSource}>{sourceYou}</span>:null}
                </div>
              </div>
            </section>:null}
            </>}
          </div>

          <aside className={styles.aside}>
            <section className={styles.docCard} aria-labelledby="profile-documents">
              <div className={styles.docHead}>
                <h2 className={styles.cardTitle} id="profile-documents">{en?'Documents':'文档'}</h2>
                <span className={styles.docCount}>{docCount} {en?(docCount===1?'file':'files'):'份文件'}</span>
              </div>
              <div className={styles.progress}>
                <div className={styles.progressHead}><span>{en?'Profile facts':'资料完整度'}</span><span>{completeness}%</span></div>
                <div className={styles.track}><i style={{width:`${completeness}%`}}/></div>
                <p className={styles.progressNote}>{!hasFacts
                  ?(en?'Nothing entered yet. The count starts once you add your first fact.':'还没有填写内容。添加第一条信息后开始统计。')
                  :gaps.length
                    ?(en?`${gaps.length} fields missing. Evidence is counted separately.`:`还差 ${gaps.length} 项信息。佐证另行统计。`)
                    :(en?'No fields missing. Evidence is counted separately.':'信息已完整。佐证另行统计。')}</p>
              </div>
              <div className={styles.evidence}>
                <h3 className={styles.evidenceTitle}>{en?'Evidence':'佐证'}</h3>
                <p className={styles.evidenceValue}>{docCount
                  ?(en?`${docCount} ${docCount===1?'document':'documents'}, not fact-checked`:`${docCount} 份文档，未核对内容`)
                  :(en?'0 documents':'0 份文档')}</p>
              </div>
              {docCount?<ul className={styles.files}>
                {profileDocs.slice(0,3).map(doc=><li className={styles.file} key={doc.document_id}>
                  <div className={styles.fileTop}>
                    <span className={styles.fileName}>{doc.display_name||doc.filename}</span>
                    <span className={styles.fileMeta}>{documentKinds[doc.kind as keyof typeof documentKinds]??doc.kind}</span>
                  </div>
                  <a className={styles.openFile} href={`/api/documents/${doc.document_id}/download`} target="_blank" rel="noreferrer">{en?'Open file':'打开文件'}</a>
                </li>)}
                {docCount>3?<li className={styles.file}>
                  <button type="button" className={styles.textLink} onClick={()=>onDocuments?.()}>{en?`View all ${docCount} files`:`查看全部 ${docCount} 份文件`}</button>
                </li>:null}
              </ul>:<div className={styles.docEmpty}>
                <svg className={styles.docArt} viewBox="0 0 64 78" role="img" aria-label={en?'A blank transcript page':'一页空白成绩单'}>
                  <path d="M10 4h30l14 14v56H10z" fill="#FBF3E6" stroke="#8C6A4E" strokeWidth="1.4" strokeLinejoin="round"/>
                  <path d="M40 4v14h14" fill="none" stroke="#8C6A4E" strokeWidth="1.4" strokeLinejoin="round"/>
                  <path d="M18 26h20M18 34h28M18 42h24M18 50h18" stroke="#C08A5E" strokeWidth="1.6" strokeLinecap="round"/>
                  <circle cx="44" cy="62" r="7" fill="#E8DCCF" stroke="#B0532E" strokeWidth="1.2"/>
                  <path d="M41 62l2.2 2.4 4-4.6" fill="none" stroke="#B0532E" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
                <div className={styles.docEmptyText}>
                  <b>{en?'No documents yet':'还没有文档'}</b>
                  <span>{en?'Add a transcript, a test report or a statement to support these facts.':'添加成绩单、成绩报告或个人陈述，为这些信息提供佐证。'}</span>
                </div>
              </div>}
              <button type="button" className={styles.addDoc} disabled={!onDocuments} onClick={()=>onDocuments?.()}>
                {en?'Add document':'添加文档'}<Upload size={15} aria-hidden="true"/>
              </button>
              <p className={styles.docNote}>{en?'Uploading a file never changes confirmed facts without your approval.':'上传文件不会在未经你确认的情况下改变已确认的资料。'}</p>
            </section>
          </aside>
        </div>
        {factsView&&!hasFacts?<section className={styles.uses} aria-labelledby="profile-uses">
          <div className={styles.usesHead}>
            <h2 className={styles.usesTitle} id="profile-uses">{en?'Where these facts are used':'这些信息用在哪里'}</h2>
            <p className={styles.usesNote}>{en?'One set of facts, read by every part of the workspace.':'一套资料，工作区的每个部分都会读取。'}</p>
          </div>
          <ul className={styles.usesList}>
            {[
              {name:en?'Match':'匹配', text:en?'Ranks universities against your grades, subject and budget.':'按成绩、专业和预算为你排列大学。'},
              {name:en?'Review':'审阅', text:en?'Checks each programme’s entry requirements against your record.':'逐条比对你与项目的录取要求。'},
              {name:en?'Writing':'写作', text:en?'Drafts statements from your own material, not templates.':'用你自己的材料起草文书，而不是套模板。'},
              {name:en?'Funding':'资助', text:en?'Keeps awards you actually qualify for in view.':'只保留你确实符合条件的奖学金。'}
            ].map(item => <li key={item.name} className={styles.useItem}>
              <b>{item.name}</b>
              <span>{item.text}</span>
            </li>)}
          </ul>
        </section>:null}
      </div>
      {editingProfile&&<div className={styles.editHeading}><h2 className={styles.editTitle}>{section==='experience'?(en?'Edit experience':'编辑经历'):(en?'Edit profile facts':'编辑个人资料')}</h2><button type="button" className={styles.outlineBtn} onClick={()=>setEditingProfile(false)}>{en?'View saved profile':'查看已保存资料'}</button></div>}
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
        <div className={styles.saveBar}>
          <div className={`action-row ${styles.actions}`}>
            <button className="primary-button" disabled={blocked || !dirty || Boolean(external)}>{t("确认并保存资料")}</button>
            <button type="button" className="outline-button" disabled={blocked} onClick={() => void reset()}>{t("重新读取已保存版本")}</button>
            <span role="status">{reloading ? t("正在读取已保存资料…") : external ? t("资料有更新，请先核对上方的最新资料") : notice || (dirty ? t("有未保存的修改") : t("所有修改已保存"))}</span>
          </div>
        </div>
      </form>
      <div hidden={!editingProfile||section==='experience'}><ProfileDocuments workspace={w} profile={external ?? profile} reloading={reloading}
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
    <label>{t("预算周期")}<select value={budget.period} onChange={event => onChange({...budget, period: event.target.value})}>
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
