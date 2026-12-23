'use client'

import {useState, type ReactNode} from 'react'
import {calendarDay} from '@/lib/calendar-day'
import {
  ArrowRight, ArrowUpRight, Bookmark, BookmarkCheck, Building2, CalendarDays, ChevronLeft, ChevronRight,
  GraduationCap, Languages, MapPin, Wallet,
} from 'lucide-react'
import {type Opportunity, type University} from '@/lib/catalogue'
import {intakeLabel} from '@/lib/catalogue-display'
import {contentText as copy, publicHttps, type CampusPhoto, type ProfileField} from '@/lib/catalogue-content'
import {reviewedTuition} from '@/lib/explore-university-filters'
import type {ExploreProgramme, ExploreUniversity} from '@/lib/explore-catalogue'
import {t} from '@/lib/language'
import {opportunityValue} from '@/lib/opportunity-facts'
import {publicName} from '@/lib/public-names'
import {teachingLanguageLabel} from '@/lib/teaching-languages'
import {universityMedia, universityPhotoCredits} from '@/lib/university-media'
import {directoryDegree} from './connected-workspace'
import {BackButton, programmeRestriction} from './discovery-common'
import type {CampusContent} from './university-content'
import type {Directory} from './university-programme-directory'
import type {DiscoveryModel} from './use-discovery'
import styles from './campus-profile.module.css'

export type CampusTab = 'overview' | 'programmes' | 'scholarships' | 'admissions'
type ChangeTab = (tab: CampusTab) => void

export function CampusTabs({section, change}: {section: CampusTab; change: ChangeTab}) {
  const tabs: [CampusTab, string][] = [
    ['overview', copy('Overview', '概览')], ['programmes', copy('Programmes', '项目')],
    ['scholarships', copy('Costs & funding', '费用与资助')], ['admissions', copy('Admissions', '招生')],
  ]
  return <div className={styles.tabs} role="group" aria-label={t('浏览本校目录')}>
    {tabs.map(([key, label]) => <button key={key} id={'campus-tab-' + key} type="button"
      aria-pressed={section === key} aria-controls={'campus-' + key} onClick={() => change(key)}>{label}</button>)}
  </div>
}

type HeroProps = {
  name: string
  location: string
  university: University
  model: DiscoveryModel
  fromSaved: boolean
  content: CampusContent
}

export function CampusHero({name, location, university, model, fromSaved, content}: HeroProps) {
  const {photos, index, select, hero} = content
  const count = photos.length
  const id = university.university_id
  const {schoolSaves} = model
  const saved = schoolSaves.isSaved(id)
  const Icon = saved ? BookmarkCheck : Bookmark
  return <div className={styles.hero}>
    {hero}
    <div className={styles.tools}>
      <BackButton onClick={model.navigation.back}>{fromSaved ? t('返回列表') : t('返回大学列表')}</BackButton>
      <button type="button" aria-label={copy(`Save ${name}`, `收藏 ${name}`)}
        aria-pressed={saved} aria-disabled={schoolSaves.busy(id)}
        onClick={() => {if (!schoolSaves.busy(id)) void schoolSaves.toggle(id)}}>
        <Icon aria-hidden size={17}/>{saved ? copy('Saved', '已收藏') : copy('Save', '收藏')}
      </button>
    </div>
    <div className={styles.identity}>
      <div>
        <h1 tabIndex={-1} data-catalogue-title>{name}</h1>
        {location && <p><MapPin aria-hidden size={15}/>{location}</p>}
      </div>
      {count > 1 && <div className={styles.counter}>
        <button type="button" aria-label={copy('Previous campus photo', '上一张校园照片')}
          onClick={() => select((index + count - 1) % count)}><ChevronLeft aria-hidden size={17}/></button>
        <span aria-live="polite" aria-atomic="true">{index + 1} / {count}</span>
        <button type="button" aria-label={copy('Next campus photo', '下一张校园照片')}
          onClick={() => select((index + 1) % count)}><ChevronRight aria-hidden size={17}/></button>
      </div>}
    </div>
  </div>
}

function Site({url, children}: {url?: string | null; children: ReactNode}) {
  const href = url && publicHttps(url)
  return href ? <a href={href} className={styles.external} target="_blank" rel="noreferrer">
    {children}<ArrowUpRight size={14} aria-hidden/>
  </a> : null
}

function fact(content: CampusContent, field: ProfileField) {
  return content.enrichment?.facts.find(item => item.field === field)?.value?.toString()
}

function Thumbnail({photo, show}: {photo: CampusPhoto; show: () => void}) {
  const [failed, setFailed] = useState(false)
  if (failed) return null
  return <button type="button" onClick={show} aria-label={copy('Show campus photo', '查看校园照片') + ' · ' + photo.alt}>
    <img src={photo.local_path} alt="" onError={() => setFailed(true)}/>
  </button>
}

function CampusLife({content, university}: {content: CampusContent; university: University}) {
  const {photos, index, select} = content
  const year = fact(content, 'founded_year')
  const summary = fact(content, 'campus_overview') || fact(content, 'student_life_overview')
    || (year ? copy(`The university traces its history to ${year}.`, `学校的历史可追溯至 ${year} 年。`) : fact(content, 'description'))
  const about = fact(content, 'about_url')
  const website = fact(content, 'official_website') || university.official_url
  return <section className={styles.life}>
    <h3>{copy('On campus', '校园生活')}</h3>
    {photos.length > 1 && <div className={styles.pair}>
      {photos.map((photo, i) => i !== index && <Thumbnail key={photo.id} photo={photo} show={() => {
        select(i)
        document.querySelector<HTMLElement>('.university-profile [data-catalogue-title]')?.focus()
      }}/>).filter(Boolean).slice(0, 2)}
    </div>}
    {summary && <p>{summary}</p>}
    <div className={styles.links}>
      <Site url={about || website}>{about ? copy('About the university', '关于学校') : copy('University website', '大学官网')}</Site>
      <Site url={fact(content, 'campus_url')}>{copy('Campus information', '校园信息')}</Site>
      <Site url={fact(content, 'student_life_url')}>{copy('Student life', '学生生活')}</Site>
    </div>
    {!summary && !about && !website && photos.length < 2 &&
      <p>{copy('Campus information has not been verified.', '校园信息尚待核实。')}</p>}
  </section>
}

export function CoverCredit({university}: {university: University}) {
  const image = universityMedia[university.university_id]?.image
  const credit = image && universityPhotoCredits.find(item => item.image === image)
  return credit ? <details className={styles.credit}>
    <summary>{t('图片署名')}</summary>
    <p><Site url={credit.sourceUrl}>{credit.fileTitle.replace(/^File:/, '')}</Site> ·{' '}
      <Site url={credit.creatorUrl || credit.sourceUrl}>{credit.credit}</Site> ·{' '}
      <Site url={credit.licenseUrl}>{credit.license}</Site></p>
    <p>{credit.localEdits}</p>
  </details> : null
}

type Featured = {
  name: string
  levels: string[]
  languages: string[]
  location?: string | null
  unit?: string | null
  intake?: string | null
  checked?: string
  source?: string | null
  restriction?: string | null
  note?: string | null
  tuition?: string
  opportunity?: Opportunity
  waiver?: ExploreProgramme['tuition_waiver']
  awardClosed?: boolean
}

export function featuredProgramme(programmes: Opportunity[], directory: Directory | null,
  matches: ExploreUniversity | null | undefined, today: Date): Featured | undefined {
  if (matches !== undefined) {
    const match = matches?.matching_programmes[0]
    if (!match) return
    const record = programmes.find(entry => entry.opportunity_id === match.opportunity_id)
    const restricted = match.opportunity_id && matches?.restricted_opportunity_ids?.includes(match.opportunity_id)
    const price = reviewedTuition(match, today)[0]
    const waiver = price && match.tuition_waiver
    return {
      name: publicName(match), levels: match.levels, languages: match.languages ?? [],
      location: match.campus, unit: match.unit, intake: match.intake || record?.target.intake,
      checked: match.checked_on || record?.catalogue.checked_at.slice(0, 10),
      source: match.url || match.source_url || record?.target.candidate_url,
      restriction: programmeRestriction(match.applicant_scope || (restricted ? 'restricted' : null)),
      note: match.admissions_note,
      tuition: price ? copy(`CNY ${price.amount} / year`, `每年 ${price.amount} 元人民币`) : undefined,
      waiver, awardClosed: waiver && waiver.award_close < calendarDay(today, waiver.time_zone), opportunity: record,
    }
  }
  const record = programmes[0]
  const rows = directory?.programmes ?? []
  const row = record ? rows.find(item => item.opportunity_id === record.opportunity_id)
    : rows.find(item => !item.applicant_scope && item.languages.length && item.level)
      ?? rows.find(item => !item.applicant_scope && item.languages.length) ?? rows[0]
  const title = record ?? row
  if (!title) return
  const source = directory?.sources.find(item => item.key === row?.source_key)
  const degree = record?.target.qualification || row?.level
  return {
    name: publicName(title), levels: degree ? [degree, ...(row?.additional_levels ?? [])] : [],
    languages: row?.languages ?? [], location: record?.target.campus || row?.campus, unit: row?.unit,
    intake: record?.target.intake, checked: record?.catalogue.checked_at.slice(0, 10) || source?.checked_on,
    source: record?.target.candidate_url || row?.url || source?.url,
    restriction: programmeRestriction(row?.applicant_scope), note: row?.admissions_note, opportunity: record,
  }
}

function tuition(course: Featured) {
  return course.opportunity ? opportunityValue(course.opportunity) : course.tuition || copy('Unverified', '待核实')
}

type OverviewProps = {
  content: CampusContent
  university: University
  course?: Featured
  change: ChangeTab
  open: DiscoveryModel['navigation']['openOpportunity']
  loading: boolean
  failed: boolean
}

export function CampusOverview({content, university, course, change, open, loading, failed}: OverviewProps) {
  const entry = course?.opportunity
  return <div className={styles.overview}>
    <section>
      {course ? <>
        <div className={styles.overline}><GraduationCap size={18} aria-hidden/>{directoryDegree(course.levels)}
          {course.checked && <span>· &nbsp;{copy('Checked', '核对日期')} {course.checked}</span>}
        </div>
        <h2>{entry ? <button type="button" id={'featured-' + entry.opportunity_id}
          onClick={event => open(entry.opportunity_id, event.currentTarget)}>{course.name}</button> : course.name}</h2>
        {course.restriction && <strong>{course.restriction}</strong>}
        {course.note && !course.waiver && <p>{course.note}</p>}
        <dl className={styles.facts}>
          <div><dt><Languages aria-hidden size={17}/>{copy('Teaching language', '授课语言')}</dt>
            <dd>{course.languages.map(teachingLanguageLabel).join(' / ') || copy('Unverified','待核实')}</dd></div>
          <div><dt><Building2 aria-hidden size={17}/>{course.unit ? copy('Academic unit', '院系') : copy('Campus', '校区')}</dt>
            <dd>{course.unit || course.location || copy('Unverified', '待核实')}</dd></div>
          <div><dt><CalendarDays aria-hidden size={17}/>{copy('Intake', '入学时间')}</dt><dd>{intakeLabel(course.intake)}</dd></div>
          <div><dt><Wallet aria-hidden size={17}/>{copy('Tuition', '学费')}</dt><dd>{tuition(course)}</dd></div>
        </dl>
        <Site url={course.source}>{copy('Programme source', '项目来源')}</Site>
      </> : <p role="status">{failed ? copy('Open Programmes to retry loading the listings.', '请打开“项目”重试加载。')
        : loading ? copy('Loading programmes…', '正在读取项目…')
        : copy('Check the university’s programme directory for current options.', '请查看学校的项目目录，确认当前招生项目。')}</p>}
      <div className={styles.actions}>
        <button type="button" className="primary-button" onClick={() => change('programmes')}>
          {copy('View programmes', '查看项目')}<ArrowRight aria-hidden size={16}/>
        </button>
        <button type="button" className="outline-button" onClick={() => change('scholarships')}>{copy('Check costs', '查看费用')}</button>
      </div>
    </section>
    <CampusLife content={content} university={university}/>
  </div>
}

export function CampusCosts({course, university, compare}: {course?: Featured; university: University; compare?: ReactNode}) {
  const waiver = course?.waiver
  return <section className={styles.costs}>
    <h2>{course?.name || copy('Tuition and living costs', '学费与生活费')}</h2>
    {course && <p>{copy('Tuition', '学费')} · {tuition(course)}</p>}
    {course?.restriction && <strong>{course.restriction}</strong>}
    {waiver && <>
      <p><Site url={waiver.award_url}>{copy(waiver.award, waiver.award_zh)}</Site>{' '}
        {copy(waiver.terms, waiver.terms_zh)} {copy(waiver.next_check, waiver.next_check_zh)}</p>
      <p>{copy('Admission deadline', '入学申请截止日期')} · {waiver.admission_close}
        {' · '}{course?.awardClosed ? copy('Award closed', '奖学金申请已截止') : copy('Award deadline', '奖学金申请截止日期')} · {waiver.award_close}
        {' · '}{waiver.time_zone || copy('Time zone unconfirmed', '时区待核实')}</p>
    </>}
    <p>{copy('Check fees for your intake and fee category. Include housing, food, insurance and travel in your budget before counting on an award.',
      '请核实入学批次和收费类别，先按未获资助的情况估算住宿、餐饮、保险和交通开支。')}</p>
    <div className={styles.links}>
      <Site url={course?.source}>{copy('Programme source', '项目来源')}</Site>
      {course?.checked && <small>{copy('Checked', '核对日期')} {course.checked}</small>}
      {compare}
      <Site url={university.funding_directory_url}>{copy('Official funding information', '官方资助信息')}</Site>
    </div>
  </section>
}

export function CampusAdmissions({university, content, course, ask}: {
  university: University; content: CampusContent; course?: Featured; ask?: () => void
}) {
  return <section className={styles.admissions}>
    <h2>{copy('Before you apply', '申请前核对')}</h2>
    {course && <p>{course.name}{course.restriction && ' · ' + course.restriction}</p>}
    {course?.note && <p>{course.note}</p>}
    <div><GraduationCap aria-hidden size={20}/><p>{copy('Does your qualification meet the subject and grade requirements?', '你的学历、所学专业和成绩是否符合要求？')}</p></div>
    <div><Languages aria-hidden size={20}/><p>{copy('Which language tests or exemptions does the programme accept?', '项目接受哪些语言考试成绩或豁免证明？')}</p></div>
    <div><CalendarDays aria-hidden size={20}/><p>{copy('Check admission and scholarship deadlines separately, including time zones.', '分别核实入学申请和奖学金申请的截止时间及时区。')}</p></div>
    <div className={styles.links}>
      <Site url={course?.source || university.programme_directory_url}>{copy('Programme source', '项目来源')}</Site>
      <Site url={fact(content, 'admissions_url')}>{copy('Admissions', '招生')}</Site>
      <Site url={fact(content, 'official_website') || university.official_url}>{copy('University website', '大学官网')}</Site>
      {ask && <button type="button" className="outline-button" onClick={ask}>{copy('Ask Wren', '问小渡')}</button>}
    </div>
  </section>
}
