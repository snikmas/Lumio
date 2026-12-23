import {applicantName} from '@/lib/applicant-name'
import {useAcademicLabel} from '@/lib/academic-names'
import {countryLabel} from '@/lib/catalogue'
import {duplicateFileName, fileDetails} from '@/lib/file-reference'
import {currentLanguage} from '@/lib/language'
import {intakeLabel, profileFactValues, type ProfileData} from '@/lib/profile-editor'
import {notesFacts} from '@/lib/profile-notes'
import type {Workspace} from '@/lib/use-workspace'
import {
  BookOpen, BriefcaseBusiness, CircleCheck, Files, FileCheck2, Globe2, GraduationCap,
  Languages, Pencil, Printer, Wallet, type LucideIcon,
} from 'lucide-react'
import {type ReactNode, useState} from 'react'
import {degreeNames} from './profile-field-display'
import styles from './profile-overview.module.css'

type Props = {
  workspace: Workspace
  profile: ProfileData
  resume: boolean
  openEditor: (id: string, button: HTMLButtonElement, keyboard: boolean, exactField?: boolean) => void
  selectExperience: (id?: string) => void
  onDocuments?: () => void
  onAsk?: () => void
  onSectionChange?: (section: 'facts' | 'experience') => void
  tabs?: ReactNode
  onResolve: (institution: string) => void
}

function Card({id, title, icon: Icon, action, children}: {
  id: string; title: string; icon: LucideIcon; action?: ReactNode; children: ReactNode
}) {
  return <section className={styles.card} data-card={id} aria-labelledby={id}>
    <div className={styles.heading}>
      <Icon size={17} aria-hidden="true"/>
      <h2 id={id}>{title}</h2>
      {action}
    </div>
    {children}
  </section>
}

export function ProfileOverview({
  workspace: w, profile, resume, openEditor, selectExperience, onDocuments, onAsk,
  onSectionChange, tabs, onResolve,
}: Props) {
  const en = currentLanguage() === 'en'
  const localize = useAcademicLabel()
  const [dismissed, setDismissed] = useState('')
  const [name] = useState(applicantName)
  const fields = profile.fields
  const notes = notesFacts(fields.education, fields.background)
  const facts = profileFactValues(fields)
  const school = localize(fields.school?.label)
  const major = localize(fields.prior_major?.label)
  const institution = localize(notes.institution)
  const conflict = school && institution && school.toLowerCase() !== institution.toLowerCase()
  const conflictKey = JSON.stringify([school, institution])
  const qualification = [notes.degree, notes.field].filter(Boolean).join(' ')
  const grade = [notes.cgpa, notes.grade].filter(Boolean).join(' · ')
  const records = fields.education_records ?? []
  const hasEducation = Boolean(records.length || school || major || fields.education)
  const experiences = fields.experiences ?? []
  const languages = fields.languages ?? []
  const tests = fields.test_scores ?? []
  const documents = w.recordsLoaded && !w.recordsReadError ? w.documents : undefined
  const {budget} = fields
  const destinations = fields.destination_choices?.map(item => countryLabel(item.code || item.label))
  const goals = [
    [en ? 'Subject' : '专业', localize(fields.intended_subject?.label ?? fields.subject_goal)],
    [en ? 'Degree' : '学位', fields.degree_goal && degreeNames[fields.degree_goal]],
    [en ? 'Destination' : '意向地区', (destinations?.length ? destinations : fields.destinations.map(item => countryLabel(item))).join(en ? ', ' : '、')],
    [en ? 'Intake' : '入学时间', fields.intake_choice ? intakeLabel(fields.intake_choice) : fields.intake_goal],
  ].filter(([,value]) => value)
  const gaps = [
    {value: facts.education, label: en ? 'education history' : '教育经历', section: 'profile-education'},
    {value: facts.background, label: en ? 'experience and grades' : '经历与成绩', section: 'profile-tests'},
    {value: facts.degree_goal, label: en ? 'degree goal' : '目标学位', section: 'profile-goals'},
    {value: facts.intended_subject, label: en ? 'intended subject' : '意向专业', section: 'profile-subject'},
    {value: facts.destinations, label: en ? 'destinations' : '意向地区', section: 'profile-destinations'},
    {value: facts.intake_goal, label: en ? 'intake' : '入学时间', section: 'profile-intake'},
    {value: facts.study_preferences, label: en ? 'study preferences' : '学习偏好', section: 'profile-preferences'},
    {value: facts.budget, label: en ? 'budget' : '预算', section: 'profile-budget'},
  ].filter(item => !item.value)
  const firstVisit = gaps.length === 8
  const source = (id?: string | null) => id && profile.documents.some(doc => doc.document_id === id)
    ? (en ? 'From document' : '来自文档') : (en ? 'Profile record' : '资料记录')
  const add = (id: string, label: string) => <button type="button" className={styles.link}
    onClick={event => openEditor(id, event.currentTarget, event.detail === 0, ['profile-goals', 'profile-destinations', 'profile-budget'].includes(id))}>{label}</button>
  const experienceButton = (id?: string, role?: string) => <button type="button" className={styles.link}
    aria-label={role ? (en ? 'Edit ' : '编辑 ') + role : undefined} onClick={event => {
      selectExperience(id)
      openEditor('profile-experience', event.currentTarget, event.detail === 0)
    }}>{role ? (en ? 'Edit' : '编辑') : (en ? 'Add experience' : '添加经历')}</button>

  const plansCard = <Card id="profile-goals" icon={Globe2} title={en ? 'Study plans' : '学习计划'}>
    {!!goals.length && <dl>{goals.map(([label, value]) =>
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}

    {!goals.length && add('profile-goals', en ? 'Add study plans' : '添加学习计划')}
  </Card>
  const budgetCard = <Card id="profile-budget" icon={Wallet} title={en ? 'Budget' : '预算'}>
    {budget ? <div className={styles.amount}>
      <span>{budget.currency === 'CNY' ? '¥' : budget.currency + ' '}{Number(budget.amount).toLocaleString(en ? 'en-GB' : 'zh-CN')}</span>
      <small>{budget.period === 'year' ? (en ? '/ year' : '/ 年') :
        budget.period === 'month' ? (en ? '/ month' : '/ 月') : (en ? 'total' : '总计')}</small>
    </div> : add('profile-budget', en ? 'Set a budget' : '填写预算')}
  </Card>
  const educationCard = <Card id="profile-education" icon={GraduationCap} title={en ? 'Education' : '教育背景'}>
    {records.map(record => <article key={record.id}>
      <div className={styles.titleRow}>
        <h3>{[record.degree, record.grade_scale].filter(Boolean).join(' · ')}</h3>
        {record.dates && <small>{record.dates}</small>}
      </div>
      <p>{record.institution}</p>
      {record.relevant_modules && <p>{record.relevant_modules}</p>}
      <small>{source(record.source_document_id)}</small>
    </article>)}
    {hasEducation ? <>
      {(school || major) && <div>
        {major && <h3>{major}</h3>}
        {school && <p>{school}</p>}
        <small>{en ? 'You entered' : '你填写'}</small>
      </div>}
      {!records.length && (qualification || grade || institution || notes.span) && <article>
        <div className={styles.titleRow}>
          {qualification && <h3>{qualification}</h3>}
          {notes.span && <small>{notes.span}</small>}
        </div>
        {institution && !school && <p>{institution}</p>}
        {grade && <p>{grade}</p>}
        <small>{en ? 'From your notes' : '来自备注'}</small>
      </article>}
      {fields.education && (records.length || qualification || institution || grade || notes.span
        ? <details><summary>{en ? 'Education notes' : '教育备注'}</summary><p className={styles.prose}>{fields.education}</p></details>
        : <div><p className={styles.prose}>{fields.education}</p><small>{en ? 'From your notes' : '来自备注'}</small></div>)}
      {conflict && dismissed !== conflictKey && <div role="alert" className={styles.conflict}>
        <p>{en ? `You entered ${school}. Your notes mention ${institution}. Which school is correct?`
          : `你填写了 ${school}，备注提到 ${institution}。请确认学校。`}</p>
        <button type="button" onClick={() => onResolve(institution)}>{en ? `Use ${institution}` : `使用 ${institution}`}</button>
        <button type="button" onClick={() => setDismissed(conflictKey)}>{en ? 'Keep my field' : '保留我的填写'}</button>
      </div>}
    </> : add('profile-education', en ? 'Add education' : '添加教育背景')}
  </Card>
  const experienceCard = <Card id="profile-experience" icon={BriefcaseBusiness} title={en ? 'Experience' : '个人经历'}>
    {experiences.map(record => <article key={record.id}>
      <div className={styles.titleRow}><h3>{record.role}</h3>{record.dates && <small>{record.dates}</small>}</div>
      {record.organisation && <p>{record.organisation}</p>}
      <p className={styles.prose}>{record.contribution}</p>
      {record.outcome && <p className={styles.prose}>{record.outcome}</p>}
      {record.evidence && <p>{record.evidence}</p>}
      {record.source_document_id && <small>{source(record.source_document_id)}</small>}
      {experienceButton(record.id, record.role)}
    </article>)}
    {!experiences.length && <p>{en ? 'Include projects, work or volunteering.' : '可填写项目、工作或志愿活动。'}</p>}
    {experiences.length < 30 ? experienceButton() :
      <p>{en ? 'You have saved the maximum of 30 experiences.' : '已达到 30 条经历的上限。'}</p>}
  </Card>
  const languageCard = <Card id="profile-languages" icon={Languages} title={en ? 'Languages' : '语言'}>
    {!!languages.length && <dl>{languages.map(record => {
      const level = record.level === 'native' ? (en ? 'Native' : '母语') :
        record.level === 'other' ? (record.level_note ? '' : en ? 'Other' : '其他') : record.level
      return <div key={record.id}>
        <dt>{record.language}</dt>
        <dd>{[level, record.level_note, record.certification].filter(Boolean).join(' · ')}
          <small>{source(record.source_document_id)}</small>
        </dd>
      </div>
    })}</dl>}
    {!languages.length && add('profile-languages', fields.background ? (en ? 'Edit language notes' : '编辑语言备注') :
      (en ? 'Add language notes' : '添加语言备注'))}
  </Card>
  const testCard = <Card id="profile-tests" icon={BookOpen} title={en ? 'Test scores' : '考试成绩'}>
    {tests.map(record => <article key={record.id}>
      <h3>{record.test_name || record.test_type}</h3>
      <p>{[record.overall, ...Object.entries(record.component_scores).map(([key, value]) => `${key}: ${value}`)].filter(Boolean).join(' · ')}</p>
      <small>{[record.test_date, record.scale].filter(Boolean).join(' · ')}</small>
      <small>{source(record.source_document_id)}</small>
    </article>)}
    {fields.background && <p className={styles.prose}>{fields.background}</p>}
    {add('profile-tests', fields.background ? (en ? 'Edit grade notes' : '编辑成绩备注') : (en ? 'Add a test score' : '添加考试成绩'))}
  </Card>
  const documentCard = <Card id="profile-documents" icon={Files} title={en ? 'Documents' : '文档'}
    action={onDocuments && <button type="button" onClick={onDocuments}>
      {documents?.length === 0 ? (en ? 'Add document' : '添加文档') : (en ? 'View' : '查看')}
    </button>}>
    {documents ? documents.length ? <ul>{documents.slice(0, 3).map(doc => {
      const name = doc.display_name || doc.filename
      return <li key={doc.document_id}>
        <CircleCheck size={15} aria-hidden="true"/>
        <a href={`/api/documents/${doc.document_id}/download`} target="_blank" rel="noreferrer">
          <span>{name}</span>
          {duplicateFileName(doc, documents) && <small>{fileDetails(doc)}</small>}
        </a>
      </li>
    })}</ul> : <p>{en ? 'Keep transcripts and test reports here.' : '可在这里保存成绩单和考试报告。'}</p>
      : <p>{w.recordsReadError ? (en ? 'Could not check the document list.' : '暂时无法读取文档列表。')
        : (en ? 'Loading documents…' : '正在读取文档…')}</p>}
  </Card>

  return <div className={styles.view} data-resume={resume}>
    <div className={styles.toolbar} data-custom-tabs={Boolean(tabs)}>
      {tabs ?? (onSectionChange && <nav aria-label={en ? 'Profile sections' : '个人资料分区'}>
        <button type="button" aria-current={!resume ? 'page' : undefined} onClick={() => onSectionChange('facts')}>{en ? 'Overview' : '概览'}</button>
        <button type="button" aria-current={resume ? 'page' : undefined} onClick={() => onSectionChange('experience')}>{en ? 'Résumé' : '简历'}</button>
      </nav>)}
      {resume && <button type="button" className={styles.print} aria-label={en ? 'Print résumé' : '打印简历'} onClick={() => window.print()}>
        <Printer size={17} aria-hidden="true"/>
      </button>}
      <button type="button" id="edit-profile" className={styles.edit} onClick={event => openEditor('profile-about', event.currentTarget, event.detail === 0)}>
        <Pencil size={14} aria-hidden="true"/>{en ? 'Edit profile' : '编辑个人资料'}
      </button>
    </div>
    <div className={styles.cover}>
      <div className={styles.identity}>
        <img src="/workspace/art/ada.webp" alt="" width={78} height={78}/>
        <div>
          <h1>{name || (en ? 'Your profile' : '你的资料')}</h1>
          {(school || major) && <p className={styles.contact}>{[school, major].filter(Boolean).join(' · ')}</p>}
        </div>
      </div>
      {!resume && (fields.study_preferences || firstVisit) && <p>{fields.study_preferences || (en
        ? 'Start with your study plans. You can add grades, experience and documents later.'
        : '先填写学习计划，之后再补充成绩、经历和文档。')}</p>}
    </div>
    {!resume && <div className={styles.next}>
      <FileCheck2 size={20} aria-hidden="true"/>
      <strong>{firstVisit ? (en ? 'Where would you like to study?' : '你想去哪里留学？')
        : en ? `${8 - gaps.length} of 8 facts saved` : `已保存 ${8 - gaps.length} / 8 项资料`}</strong>
      {firstVisit ? add('profile-destinations', en ? 'Choose destination' : '选择地区') : gaps.length ?
        <button type="button" onClick={() => document.getElementById('profile-missing')?.focus()}>{en ? 'Review profile' : '核对资料'}</button>
        : onAsk && <button type="button" onClick={onAsk}>{en ? 'Ask Wren' : '问小渡'}</button>}
    </div>}
    {resume ? <div className={styles.resume}>
      <div>
        {fields.study_preferences && <p className={styles.bio}>{fields.study_preferences}</p>}
        {educationCard}{experienceCard}{languageCard}{testCard}
      </div>
      <div>{plansCard}{budgetCard}{documentCard}</div>
    </div> : <div className={styles.grid}>
      {plansCard}{educationCard}{budgetCard}{documentCard}{experienceCard}{languageCard}{testCard}
      {!!gaps.length && <Card id="profile-progress" title={en ? 'Profile progress' : '资料进度'} icon={FileCheck2}>
        <div className={styles.gaps} id="profile-missing" tabIndex={-1}>
          {gaps.map(({label, section}) => <button type="button" key={section}
            onClick={event => openEditor(section, event.currentTarget, event.detail === 0, true)}>
            {en ? `Add ${label}` : `添加${label}`}
          </button>)}
        </div>
      </Card>}
    </div>}
    <footer>
      <span>{en ? `Profile v${profile.version}` : `资料版本 ${profile.version}`}</span>
      {onAsk && (resume || gaps.length > 0) && <button type="button" onClick={onAsk}>{en ? 'Ask about your profile' : '咨询个人资料'}</button>}
    </footer>
  </div>
}
