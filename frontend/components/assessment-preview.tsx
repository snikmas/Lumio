import type {Assessment} from '@/lib/use-assessments'
import {currentLanguage} from '@/lib/language'
import {assessmentTarget} from './assessment-identity'
import styles from './assessment-panel.module.css'

type Fact = Assessment['inputs']['data']['profile']['fields'][string]

const fieldNames: Record<string, [string, string]> = {
  education: ['Education', '教育背景'], school: ['School', '学校'], prior_major: ['Prior major', '原专业'],
  background: ['Experience and grades', '经历与成绩'], budget: ['Budget', '预算'], degree_goal: ['Target degree', '目标学位'],
  subject_goal: ['Subject', '专业'], intended_subject: ['Intended subject', '意向专业'], destinations: ['Destinations', '意向地区'],
  destination_choices: ['Places selected', '已选地区'], intake_goal: ['Entry date', '计划入学时间'],
  intake_choice: ['Intake', '入学时间'], study_preferences: ['Preferences', '学习偏好'],
  education_records: ['Education records', '教育记录'], test_scores: ['Test scores', '考试成绩'],
  languages: ['Languages', '语言'], experiences: ['Experience', '经历'], referees: ['Referees', '推荐人'],
}

function factValue(value: Fact, en: boolean): string {
  if (value === null) return ''
  if (Array.isArray(value)) return value.map(item => factValue(item, en)).filter(Boolean).join(' · ')
  if (typeof value !== 'object') return String(value)
  if (typeof value.label === 'string') return value.label
  if (typeof value.amount === 'string' && typeof value.currency === 'string') {
    const period = value.period === 'year' ? en ? 'per year' : '每年'
      : value.period === 'month' ? en ? 'per month' : '每月'
        : value.period === 'total' ? en ? 'entire programme' : '全程' : ''
    return [value.amount, value.currency, period].filter(Boolean).join(' ')
  }
  return Object.entries(value).flatMap(([key, item]) => {
    const text = factValue(item, en)
    return text ? [key.replaceAll('_', ' ') + ' · ' + text] : []
  }).join(', ')
}

export function AssessmentPreview({record}: {record: Assessment}) {
  const en = currentLanguage() === 'en'
  const {profile, writing} = record.inputs.data
  const facts = Object.entries(profile.fields).map(([key, value]) => ({
    key, label: fieldNames[key]?.[en ? 0 : 1] ?? key.replaceAll('_', ' '), text: factValue(value, en),
  })).filter(item => item.text)
  const preview = record.status === 'preview'
  return <div className={styles.preview}>
    {preview && <section className={styles.summary} aria-label={en ? 'Assessment inputs' : '评估内容'}>
      <h3>{en ? 'What will be reviewed' : '将用于评估的资料'}</h3>
      <p>{record.fixture
        ? (en ? 'This sample runs locally. No information goes to an AI provider.' : '本次为本地演示，不会向 AI 服务提供方发送资料。')
        : <>{en ? 'AI provider and model route' : 'AI 服务及模型路线'} <strong>{record.route}</strong></>}</p>
      {record.review_mode === 'independent_v1' && <p>{record.fixture
        ? en ? 'Four sample reviews run locally. No model requests.' : '四份示例审阅均在本地生成，不调用模型。'
        : en ? 'Lin, Eli, Noor and Finn each receive the same preview in four separate AI requests. They cannot see each other’s reviews.'
          : 'Lin、Eli、Noor 和 Finn 将分别收到相同的预览资料，共发出四次独立的 AI 请求。各位审阅者看不到其他人的意见。'}</p>}
      <details>
        <summary>{en ? 'Confirmed profile' : '已确认的个人资料'} v{profile.version} · {en ? `${facts.length} ${facts.length === 1 ? 'field' : 'fields'} in this preview` : `本次预览包含 ${facts.length} 个字段`}</summary>
        <dl>{facts.map(({key, label, text}) => <div key={key}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
      </details>
      {record.inputs.opportunities.length > 0 && <>
        <h4>{en ? 'Selected options and their sources' : '已选项目及来源'}</h4>
        <ul>{record.inputs.opportunities.map(item => <li key={item.id}>{assessmentTarget(record, item.id)}</li>)}</ul>
      </>}
      {writing && <>
        <h4>{writing.title} · v{writing.version}</h4>
        <p>{en ? 'Prompt' : '写作要求'} v{writing.brief_version} · {factValue(writing.brief.target_label ?? null, en)}</p>
        <blockquote>{factValue(writing.brief.prompt ?? null, en)}</blockquote>
        <details><summary>{en ? 'Read the full draft' : '查看完整文稿'}</summary><p>{writing.text}</p></details>
      </>}
      <p>{en ? 'Original files are excluded. Check any personal details you entered in the text before approving.'
        : '不包含原始文件。授权前，请核对你在文字中填写的个人信息。'}</p>
    </section>}
    <details>
      <summary>{en ? 'Exact assessment input and source references' : '完整评估内容及来源引用'}</summary>
      <p>{en ? 'Provider route' : '服务路线'} · <b>{record.route}</b></p>
      <p>{en ? 'Preview fingerprint:' : '预览指纹'} <code>{record.fingerprint}</code></p>
      <pre tabIndex={0}>{JSON.stringify(record.inputs.data, null, 2)}</pre>
    </details>
  </div>
}
