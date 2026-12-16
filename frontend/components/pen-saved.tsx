'use client'

import {useState} from 'react'
import {ArrowRight,Check,Download,GripVertical,X} from 'lucide-react'
import {PublicName} from '@/lib/academic-names'
import {nextCatalogueDeadline,type Opportunity,type SavedItem} from '@/lib/catalogue'
import {readComparisons} from '@/lib/funding-comparisons'
import {useCatalogueRead} from '@/lib/use-catalogue'
import {currentLanguage} from '@/lib/language'
import {daysUntil,lengthOf,money,shortDate,tuitionOf} from '@/lib/opportunity-facts'
import {DeviceLeads, useLeads} from './funding-leads'
import {LibraryIntro} from './library-intro'
import {WorkspaceComparisons} from './workspace-funding'
import styles from './pen-saved.module.css'

const en = () => currentLanguage() === 'en'
const copy = (english: string, chinese: string) => en() ? english : chinese

export type SavedKind = 'all' | 'programme' | 'scholarship'
type Compare = {entries: Opportunity[]; selected: string[]; toggle: (id: string) => void; clear: () => void; full: boolean}
type School = {id: string; name: string; place: string | null}

export function PenSaved({kind,onKind,counts,courses,awards,schools,compare,savedItems,onOpen,onRemove,onNote,onOpenUniversity,onRemoveSchool,onExplore,onPlan,onPrepare,onExport,blocked=false,loading}:{
  kind: SavedKind
  onKind: (kind: SavedKind) => void
  counts: {all: number; programme: number; scholarship: number; schools: number}
  courses: Opportunity[]
  awards: Opportunity[]
  schools: School[]
  compare: Compare
  savedItems: SavedItem[]
  onOpen: (item: Opportunity) => void
  onRemove: (item: Opportunity) => void
  onNote: (item: SavedItem, value: string, revision: number) => void
  onOpenUniversity: (id: string) => void
  onRemoveSchool: (id: string) => void
  onExplore: () => void
  onPlan: () => void
  onPrepare: (item: Opportunity) => void
  onExport?: () => void
  blocked?: boolean
  loading: boolean
}) {
  const byId = new Map(savedItems.map(item => [item.opportunity_id, item]))
  const {saved: leads, loaded, message} = useLeads()
  const comparisons = useCatalogueRead(readComparisons)
  const workspaceLeads = comparisons.data ?? []
  const total = counts.all + counts.schools + leads.length + workspaceLeads.length
  const title = kind === 'scholarship' ? copy('Saved scholarships', '收藏的奖学金')
    : kind === 'programme' ? copy('Saved courses', '收藏的项目') : copy('Your shortlist', '收藏')
  const picked = compare.entries.length
  const sub = picked
    ? copy(`${picked} selected for comparison`, `已选择 ${picked} 项进行对比`)
    : copy('Compare saved options before starting an application.', '开始申请前，先对比收藏的选项。')

  function exportList() {
    const rows = [['Kind', 'Name', 'Institution', 'Deadline', 'Tuition', 'Length', 'Intake', 'Source', 'Source checked', 'Award', 'Award deadline', 'Award source', 'Award checked', 'Campus', 'Degree']]
    for (const item of [...courses, ...awards]) {
      const deadline = nextCatalogueDeadline(item)
      rows.push([item.kind, item.name, item.target.institution ?? '', deadline?.date ?? '',
        money(tuitionOf(item)), lengthOf(item) ?? '', item.target.intake ?? '', item.target.candidate_url,
        item.catalogue.checked_at.slice(0, 10), '', '', '', '', item.target.campus ?? '', item.target.qualification ?? ''])
    }
    for (const school of schools) rows.push(['university', school.name, school.name])
    for (const {snapshot: {route, award, intake}} of workspaceLeads) {
      rows.push(['workspace comparison', route.title, route.university, route.deadline, '', '', intake, route.url,
        route.checked, award?.title ?? '', award?.deadline ?? '', award?.url ?? '', award?.checked ?? '', route.campus, route.level])
    }
    for (const {route, award, intake} of leads) {
      rows.push(['browser lead', route.title, route.university, route.deadline, '', '', intake, route.url,
        route.checked, award?.title ?? '', award?.deadline ?? '', award?.url ?? '', award?.checked ?? '', route.campus, route.level])
    }
    const quote = (value: string) => {
      const text = /^\s*[=+@-]/.test(value) ? "'" + value : value
      return `"${text.replace(/"/g, '""')}"`
    }
    const csv = rows.map(row => rows[0].map((_, index) => quote(row[index] ?? '')).join(',')).join('\r\n')
    const url = URL.createObjectURL(new Blob([csv], {type: 'text/csv;charset=utf-8'}))
    const link = document.createElement('a')
    link.href = url
    link.download = 'lumio-saved-list.csv'
    link.click()
    URL.revokeObjectURL(url)
    onExport?.()
  }

  return <section className={styles.page} aria-label={copy('Saved list', '收藏列表')}>
    <header className={styles.head}>
      <div className={styles.headText}>
        <h1>{title}</h1>
        {total > 0 && <p>{sub}</p>}
        {(leads.length > 0 || workspaceLeads.length > 0) && <p>{copy('Export includes leads and sources. Private estimates and notes stay here.',
          '导出包含线索和来源。个人估算与备注保留在本地。')}</p>}
      </div>
      <div className={styles.headActions}>
        {total > 0 && <button type="button" className={styles.ghost} onClick={exportList}><Download size={13}/>{copy('Export list', '导出列表')}</button>}
        <button type="button" className={total ? styles.primary : styles.ghost} onClick={onPlan}>{copy('View applications', '查看申请')} <ArrowRight size={13}/></button>
      </div>
    </header>

    <nav className={styles.kinds} aria-label={copy('Saved type', '收藏类型')}>
      {([['all', copy('All saved', '全部'), total],
        ['programme', copy('Courses', '项目'), counts.programme],
        ['scholarship', copy('Scholarships', '奖学金'), counts.scholarship]] as const).map(([value, label, count]) =>
        <button key={value} type="button" aria-pressed={kind === value} className={styles.kind} onClick={() => onKind(value)}>
          {label} <span className={styles.kindCount}>{count}</span>
        </button>)}
    </nav>

    {loading && <p className={styles.status} role="status">{copy('Reading your saved list…', '正在读取收藏…')}</p>}

    {message && <p role="status">{message}</p>}
    {comparisons.error && <p role="alert">{copy('Could not read workspace comparisons.', '无法读取工作区比较。')}{' '}
      <button type="button" className={styles.ghost} onClick={() => void comparisons.load()}>{copy('Retry', '重试')}</button></p>}
    {kind === 'all' && <WorkspaceComparisons items={workspaceLeads} onCompare={onExplore}/>}
    {kind === 'all' && <DeviceLeads saved={leads} onCompare={onExplore}/>}
    {!loading && (total > 0) && kind !== 'all' && !counts[kind] && <div className={styles.status}>
      <p>{kind === 'programme' ? copy('No courses saved yet.', '尚未收藏项目。') : copy('No scholarships saved yet.', '尚未收藏奖学金。')}</p>
      <button type="button" className={styles.ghost} onClick={() => onKind('all')}>{copy('View all saved options', '查看全部收藏')}</button>
    </div>}
    {!loading && comparisons.data && loaded && total === 0 && !leads.length && <LibraryIntro library="saved"
      title={copy('Save your first option', '收藏第一个选项')}
      description={copy('Use the bookmark in Explore to keep universities, programmes and scholarships together here.', '在探索页点击收藏图标，即可在这里查看大学、项目和奖学金。')}>
      <button type="button" className={styles.primary} onClick={onExplore}>{copy('Explore universities', '去探索大学')} <ArrowRight size={14}/></button>
    </LibraryIntro>}

    {(kind !== 'scholarship' && courses.length > 0) && <div className={styles.block}>
      <div className={styles.blockHead}><h2>{copy('Courses', '项目')}</h2><span>{courses.length}</span></div>
      <div className={styles.table}>
        <div className={styles.rowHead} aria-hidden="true">
          <span>{copy('PROGRAMME', '项目')}</span>
          <span>{copy('DEADLINE', '截止')}</span>
          <span className={styles.tuitionCol}>{copy('TUITION', '学费')}</span>
          <span className={styles.lengthCol}>{copy('LENGTH', '时长')}</span>
          <span className={styles.compareOnly}>{copy('COMPARE', '对比')}</span>
          <span className={styles.spacer}/>
          <span/>
        </div>
        {courses.map(item => <CourseRow key={item.opportunity_id} item={item} compare={compare} saved={byId.get(item.opportunity_id)} blocked={blocked} onNote={onNote} onOpen={onOpen} onRemove={onRemove} onPrepare={onPrepare}/>)}
      </div>
    </div>}

    {(kind !== 'programme' && awards.length > 0) && <div className={styles.block}>
      <div className={styles.blockHead}><h2>{copy('Scholarships', '奖学金')}</h2><span>{awards.length}</span></div>
      <div className={styles.table}>
        <div className={styles.rowHead} aria-hidden="true">
          <span>{copy('AWARD', '奖学金')}</span>
          <span>{copy('DEADLINE', '截止')}</span>
          <span className={styles.tuitionCol}>{copy('AMOUNT', '金额')}</span>
          <span className={styles.lengthCol}>{copy('LENGTH', '时长')}</span>
          <span className={styles.compareOnly}>{copy('COMPARE', '对比')}</span>
          <span className={styles.spacer}/>
          <span/>
        </div>
        {awards.map(item => <CourseRow key={item.opportunity_id} item={item} compare={compare} saved={byId.get(item.opportunity_id)} blocked={blocked} onNote={onNote} onOpen={onOpen} onRemove={onRemove}/>)}
      </div>
    </div>}

    {(kind === 'all' && schools.length > 0) && <div className={styles.block}>
      <div className={styles.blockHead}><h2>{copy('Universities', '大学')}</h2><span>{schools.length}</span></div>
      <div className={styles.table}>
        {schools.map(school => <div key={school.id} className={styles.schoolRow}>
          <div>
            <button type="button" className={styles.name} onClick={() => onOpenUniversity(school.id)}>{school.name}</button>
            {school.place && <p>{school.place}</p>}
          </div>
          <button type="button" className={styles.remove} aria-label={copy(`Remove ${school.name} from saved`, `取消收藏：${school.name}`)} onClick={() => onRemoveSchool(school.id)}><X size={13}/></button>
        </div>)}
      </div>
    </div>}

    {compare.entries.length >= 2 && <section className={styles.compare} aria-label={copy('Side by side', '并排对比')}>
      <header className={styles.compareHead}>
        <div><h2>{copy('Side by side', '并排对比')}</h2><p>{picked} {copy('of 4 selected', '项已选中，最多 4 项')}</p></div>
        <button type="button" className={styles.clear} onClick={compare.clear}>{copy('Clear selection', '清空对比')}</button>
      </header>
      <div className={styles.compareGrid} style={{gridTemplateColumns: `110px repeat(${compare.entries.length}, minmax(0, 1fr))`}}>
        <span className={styles.corner}/>
        {compare.entries.map(item => <div key={item.opportunity_id} className={styles.compareCol}>
          <span>{item.name}</span>
          <button type="button" aria-label={copy(`Remove ${item.name} from comparison`, `移出对比：${item.name}`)} onClick={() => compare.toggle(item.opportunity_id)}><X size={11}/></button>
        </div>)}
        {([['tuition', copy('Tuition', '学费'), (item: Opportunity) => money(tuitionOf(item))],
          ['deadline', copy('Deadline', '截止'), (item: Opportunity) => { const d = nextCatalogueDeadline(item); return shortDate(d?.date) ?? copy('Not recorded', '未记录') }],
          ['length', copy('Length', '时长'), (item: Opportunity) => lengthOf(item) ?? copy('Not recorded', '未记录')],
          ['requirements', copy('Requirements', '要求'), (item: Opportunity) => item.catalogue.requirements.length ? `${item.catalogue.requirements.length} ${copy('recorded', '项已记录')}` : copy('Not recorded', '未记录')],
        ] as const).map(([key, label, value]) => <div key={key} className={styles.compareRow}>
          <span className={styles.compareLabel}>{label}</span>
          {compare.entries.map(item => <span key={item.opportunity_id} className={styles.compareCell}>{value(item)}</span>)}
        </div>)}
      </div>
    </section>}
  </section>
}

function CourseRow({item,compare,saved,blocked=false,onNote,onOpen,onRemove,onPrepare}:{item: Opportunity; compare: Compare; saved?: SavedItem; blocked?: boolean; onNote: (item: SavedItem, value: string, revision: number) => void; onOpen: (item: Opportunity) => void; onRemove: (item: Opportunity) => void; onPrepare?: (item: Opportunity) => void}) {
  const deadline = nextCatalogueDeadline(item)
  const days = daysUntil(deadline?.date)
  const soon = days !== null && days >= 0 && days <= 14
  const selected = compare.selected.includes(item.opportunity_id)
  const place = [item.target.institution, item.target.country].filter(Boolean).join(' · ')
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(saved?.note ?? '')
  const hasNote = Boolean(saved?.note)
  function edit() {
    setValue(saved?.note ?? '')
    setEditing(true)
  }
  return <div className={styles.row}>
    <div className={styles.nameCell}>
      <GripVertical size={13} className={styles.grip} aria-hidden="true"/>
      <div className={styles.nameBlock}>
        <div className={styles.nameLine}>
          <button type="button" className={styles.name} onClick={() => onOpen(item)}><PublicName record={item}/></button>
          {saved && !hasNote && !editing && <button type="button" className={styles.noteAdd} onClick={edit}>+ {copy('Note', '备注')}</button>}
        </div>
        {place && <p>{place}</p>}
        {onPrepare&&<button type="button" className={styles.noteAdd} disabled={blocked} onClick={()=>onPrepare(item)}>{copy('Start preparation', '开始准备')}</button>}
        {hasNote && !editing && <button type="button" className={styles.noteLine} onClick={edit} title={saved?.note ?? ''}>{saved?.note}</button>}
        {editing && saved && <div className={styles.noteEditor}>
          <textarea aria-label={copy(`Note for ${item.name}`, `备注：${item.name}`)} value={value} rows={2} maxLength={2000} onChange={event => setValue(event.target.value)}/>
          <div>
            <button type="button" className={styles.noteSave} disabled={blocked} onClick={() => {onNote(saved, value.trim(), saved.revision); setEditing(false)}}>{copy('Save note', '保存备注')}</button>
            <button type="button" className={styles.noteCancel} onClick={() => {setValue(saved.note ?? ''); setEditing(false)}}>{copy('Cancel', '取消')}</button>
          </div>
        </div>}
      </div>
    </div>
    <div className={styles.cell} data-soon={soon}>
      <strong>{shortDate(deadline?.date) ?? copy('Not recorded', '未记录')}</strong>
      {soon && <small>{copy(`due in ${days} days`, `${days} 天内截止`)}</small>}
    </div>
    <div className={`${styles.cell} ${styles.tuitionCol}`}>{money(tuitionOf(item))}</div>
    <div className={`${styles.cell} ${styles.lengthCol}`}>{lengthOf(item) ?? '—'}</div>
    <div className={`${styles.compareCellBox} ${styles.compareOnly}`}>
      <button type="button" className={styles.check} aria-pressed={selected}
        aria-label={selected ? copy(`Remove ${item.name} from comparison`, `移出对比：${item.name}`) : copy(`Add ${item.name} to comparison`, `加入对比：${item.name}`)}
        onClick={() => compare.toggle(item.opportunity_id)}>
        <span className={styles.box} data-checked={selected} aria-hidden="true">{selected ? <Check size={10}/> : null}</span>
      </button>
    </div>
    <span className={styles.spacer}/>
    <button type="button" className={styles.remove} aria-label={copy(`Remove ${item.name} from saved`, `取消收藏：${item.name}`)} onClick={() => onRemove(item)}><X size={13}/></button>
  </div>
}
