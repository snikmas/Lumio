'use client'

import * as responses from '@/lib/response-schemas'
import {useCallback, useMemo, useRef, useState} from 'react'
import {ExternalLink} from 'lucide-react'
import {currentLanguage, localizedLabels, t} from '@/lib/language'
import {PublicName, OriginalPublicName} from '@/lib/academic-names'
import {publicName, publicNameSearch} from '@/lib/public-names'
import {CourseFacts} from './programme-reference'
import {teachingLanguageLabel} from '@/lib/teaching-languages'
import {useCatalogueRead} from '@/lib/use-catalogue'
import {directoryOpportunity, type Opportunity} from '@/lib/catalogue'
import {api} from '@/lib/workspace-api'
import {contentText} from '../lib/catalogue-content'
import {programmeSource} from '@/lib/source-bookmarks'
import {SaveSource} from './source-bookmarks'
import styles from './university-programme-directory.module.css'
import type {DirectoryPreparationSource} from './connected-workspace'

type DirectoryReference = responses.ResponseOf<typeof responses.ProgrammeDirectoryReferenceSchema>

type DirectorySource = responses.ResponseOf<typeof responses.ProgrammeDirectorySourceSchema>

type DirectoryProgramme = responses.ResponseOf<typeof responses.ProgrammeDirectoryProgrammeSchema>

const unitKinds = localizedLabels({
  faculty: '学部', school: '学院', institute: '研究所', college: '学院',
  department: '系', division: '学部', centre: '研究中心', other: '学术机构',
})

type AcademicUnits = responses.ResponseOf<typeof responses.ProgrammeAcademicUnitsSchema>

export type Directory = responses.ResponseOf<typeof responses.ProgrammeDirectorySchema>

const pageSize = 24
const unspecified = '__unspecified__'
const coverageLabels = localizedLabels({linked: '仅提供官方链接', partial: '部分收录', complete: '已收录来源所列全部项目'})
const levels: Record<string, string> = localizedLabels({bachelor: '本科', master: '硕士', phd: '博士', other: '其他学位或方向', [unspecified]: '学位待核实'})
const unitUnspecified = '院系待核实'
const emptyFilters = {query: '', unit: '', level: '', language: ''}

function searchText(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
}

function programmeUnits(unit: string, academic: Map<string, string | null>) {
  const labels = new Set([unit])
  // Prefer an exact institutional name. Resolve a composite only when every part is a known unit.
  if (!academic.has(unit)) {
    const parts = unit.split(' / ')
    if (parts.length > 1 && parts.every(part => academic.has(part))) {
      for (const part of parts) labels.add(part)
    }
  }
  for (const label of [...labels]) {
    let parent = academic.get(label)
    while (parent && !labels.has(parent)) {
      labels.add(parent)
      parent = academic.get(parent)
    }
  }
  return labels
}

function SourceList({sources, labels}: {sources: (DirectoryReference | DirectorySource)[]; labels: typeof coverageLabels}) {
  return <ul>{sources.map(source => <li key={source.key}>
      <a href={source.url} target="_blank" rel="noreferrer">{source.label} <ExternalLink aria-hidden size={14}/></a>
      <p>{labels[source.coverage]}{'audience' in source && (source.audience === 'international' ? t(' · 面向国际申请人') : t(' · 通用课程目录'))}{t(' · 核对日期 {0}', source.checked_on)}</p>
      <p>{source.scope}</p>
      {'international_admissions' in source && source.international_admissions && <p>
        <a href={source.international_admissions.url} target="_blank" rel="noreferrer">{t('国际申请说明')} <ExternalLink aria-hidden size={14}/></a>
        {' · '}{source.international_admissions.scope}
      </p>}
    </li>)}</ul>
}

function AdmissionsNotes({sources}: {sources: DirectorySource[]}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const links = new Map<string, {label: string; notes: Set<string>; dates: Set<string>}>()
  function add(url: string, label: string, note: string, checked: string) {
    const entry = links.get(url) ?? {label, notes: new Set<string>(), dates: new Set<string>()}
    if (note) entry.notes.add(note)
    if (checked) entry.dates.add(checked)
    links.set(url, entry)
  }
  for (const source of sources) {
    add(source.url, source.label, source.scope, source.checked_on)
    if (source.international_admissions) add(source.international_admissions.url, t('国际申请说明'), source.international_admissions.scope, source.checked_on)
  }
  if (!links.size) return null
  const title = t('申请说明')
  return <>
    <button type="button" className="text-action" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>{title}</button>
    <dialog ref={dialog} className={styles.admissionsDialog} aria-label={title}>
      <header><h2>{title}</h2><form method="dialog"><button className="outline-button">{t('关闭')}</button></form></header>
      <ul>{[...links].map(([url, entry]) => <li key={url}>
        <a href={url} target="_blank" rel="noreferrer">{entry.label} <ExternalLink aria-hidden size={14}/></a>
        {[...entry.notes].map(note => <p key={note}>{note}</p>)}
        <small>{t('核对日期')} {[...entry.dates].join(' / ')}</small>
      </li>)}</ul>
    </dialog>
  </>
}

function AcademicUnitList({academic, counts, mapped, programmeCount, choose}: {academic: AcademicUnits; counts: Map<string, number>; mapped: number; programmeCount: number; choose: (name: string) => void}) {
  if (!academic.sources.length) return null
  const sources = new Map(academic.sources.map(source => [source.key, source.url]))
  const labels = {...coverageLabels, complete: t('已收录来源所列全部机构')}
  return <details className={styles.sourcePanel}>
    <summary>{academic.units.length > 0 ? t('院系、学院与研究机构（{0}）', academic.units.length) : t('院系、学院与研究机构')}</summary>
    {academic.units.length > 0 && <>
      {programmeCount > 0 && mapped < programmeCount && <p>{mapped
        ? t('已标注院系的项目可以按机构筛选。其余项目的所属院系有待核实。')
        : t('项目来源暂未提供与本名单对应的院系信息。')}</p>}
      {mapped > 0 && academic.units.some(unit => unit.parent) && <p>{t('项目数量包含已核实的下属机构。')}</p>}
      <ul className={styles.academicUnits}>{academic.units.map(unit => {
        const count = counts.get(unit.name) ?? 0
        return <li key={unit.name}>
          <a href={unit.url ?? sources.get(unit.source_key)} target="_blank" rel="noreferrer">{unit.name}{!unit.url && t(' · 查看来源')} <ExternalLink aria-hidden size={14}/></a>
          <p>{unitKinds[unit.kind]}{unit.parent && ` · ${unit.parent}`}</p>
          {count > 0 && <button className="outline-button" aria-label={t('浏览 {0} 的 {1} 个项目', unit.name, count)} onClick={() => choose(unit.name)}>{t('浏览 {0} 个项目', count)}</button>}
        </li>
      })}</ul>
    </>}
    <details className={styles.unitSources} open={!academic.units.length || undefined}>
      <summary>{t('学术机构来源与收录范围')}</summary>
      <SourceList sources={academic.sources} labels={labels}/>
    </details>
  </details>
}

type OpportunityLinks = {
  opportunities: Opportunity[]
  onOpen: (id: string, opener: HTMLElement) => void
  onPrepareSource?: (source: DirectoryPreparationSource, opener: HTMLElement) => void
}

function programmeOpportunity(row: DirectoryProgramme, opportunities: Opportunity[]) {
  if (row.opportunity_id) return opportunities.find(item => item.opportunity_id === row.opportunity_id)
  if (!row.url || row.additional_levels?.length) return undefined
  const candidates = opportunities.filter(({target}) =>
    (target.qualification ?? null) === row.level && (target.campus ?? '').trim().toLowerCase() === (row.campus ?? '').trim().toLowerCase(),
  )
  return directoryOpportunity(candidates, row.name, row.url)
}

function indexedProgramme(opportunity: Opportunity): DirectoryProgramme & {opportunity: Opportunity} {
  const {qualification, campus, candidate_url} = opportunity.target
  return {
    opportunity, opportunity_id: opportunity.opportunity_id,
    name: opportunity.name, name_en: opportunity.name_en, name_zh: opportunity.name_zh,
    url: candidate_url, source_key: '', unit: null, languages: [], campus,
    level: qualification === 'bachelor' || qualification === 'master' || qualification === 'phd' || qualification === 'other'
      ? qualification : null,
  }
}

function DirectoryListings({universityId, directory, opportunities, onOpen, onPrepareSource}: {universityId: string; directory: Directory} & OpportunityLinks) {
  const [filters, setFilters] = useState(emptyFilters)
  const [limit, setLimit] = useState(pageSize)
  const queryInput = useRef<HTMLInputElement>(null)
  const language = currentLanguage()
  const catalog = useMemo(() => {
    const collator = new Intl.Collator(language, {sensitivity: 'base', numeric: true})
    const academic = new Map(directory.academic_units?.units.map(unit => [unit.name, unit.parent ?? null]))
    const listed = directory.programmes.map(row => {
      const opportunity = programmeOpportunity(row, opportunities)
      return {...row, opportunity, name_en: row.name_en || opportunity?.name_en, name_zh: row.name_zh || opportunity?.name_zh}
    })
    const linked = new Set(listed.map(row => row.opportunity?.opportunity_id))
    const additional = opportunities.filter(item => !linked.has(item.opportunity_id)).map(indexedProgramme)
    const rows = [...listed, ...additional].sort((a, b) => {
      // Keep usable in-app actions on the first page when the full directory arrives.
      if (Boolean(a.opportunity) !== Boolean(b.opportunity)) return a.opportunity ? -1 : 1
      if (a.unit !== b.unit) return a.unit && b.unit ? collator.compare(a.unit, b.unit) : a.unit ? -1 : 1
      return collator.compare(publicName(a, language), publicName(b, language))
    }).map((row, id) => {
      const units = row.unit ? programmeUnits(row.unit, academic) : new Set([unspecified])
      return {...row, id, units, degreeLevels: [row.level ?? unspecified, ...(row.additional_levels ?? [])], search: searchText([publicNameSearch(row), row.campus ?? '', ...units, ...row.languages].join(' '))}
    })
    const counts = new Map<string, number>()
    let mapped = 0
    for (const row of rows) {
      const units = [...row.units]
      if (units.some(unit => academic.has(unit))) mapped++
      for (const unit of units) counts.set(unit, (counts.get(unit) ?? 0) + 1)
    }
    return {
      counts,
      mapped,
      sources: new Map(directory.sources.map(source => [source.key, source])),
      rows,
      units: [...counts.keys()].sort(collator.compare),
      degrees: Object.keys(levels).filter(level => rows.some(row => row.degreeLevels.includes(level))),
      languages: [...new Set(rows.flatMap(row => row.languages))].sort(collator.compare),
      hasUnspecifiedLanguage: rows.some(row => !row.languages.length),
    }
  }, [directory, opportunities, language])

  const searchTerms = searchText(filters.query.trim()).split(/\s+/).filter(Boolean)
  const results = catalog.rows.filter(row => (
    (!filters.unit || row.units.has(filters.unit)) &&
    (!filters.level || row.degreeLevels.includes(filters.level)) &&
    (!filters.language || (filters.language === unspecified ? row.languages.length === 0 : row.languages.includes(filters.language))) &&
    searchTerms.every(term => row.search.includes(term))
  ))
  const additionalFilterCount = [filters.unit, filters.level, filters.language].filter(Boolean).length
  const displayed = results.slice(0, limit)
  const groups = new Map<string | null, typeof displayed>()
  for (const row of displayed) {
    const group = groups.get(row.unit)
    if (group) group.push(row)
    else groups.set(row.unit, [row])
  }

  function update(field: keyof typeof emptyFilters, value: string) {
    setFilters(current => ({...current, [field]: value}))
    setLimit(pageSize)
  }

  return <>
    {directory.academic_units && <AcademicUnitList academic={directory.academic_units} counts={catalog.counts} mapped={catalog.mapped} programmeCount={directory.programmes.length} choose={unit => {
      setFilters({...emptyFilters, unit})
      setLimit(pageSize)
      queryInput.current?.focus()
    }}/>}
    {catalog.rows.length > 0 && <>
    <div className={styles.toolbar} role="search" aria-label={t('本校学位项目')}>
      <div className={`${styles.field} ${styles.queryField}`}>
        <label htmlFor="directory-query">{t('搜索项目')}</label>
        <input id="directory-query" ref={queryInput} type="search" value={filters.query} placeholder={t('项目或院系名称')} onChange={event => update('query', event.target.value)}/>
      </div>
      <details className={styles.moreFilters}>
        <summary>{contentText('Programme filters', '项目筛选')}{additionalFilterCount > 0 && <span>{additionalFilterCount}</span>}</summary>
        <div className={styles.filterFields}>
          <div className={styles.field}>
            <label htmlFor="directory-unit">{t('院系')}</label>
            <select id="directory-unit" value={filters.unit} onChange={event => update('unit', event.target.value)}>
              <option value="">{t('全部院系')}</option>
              {catalog.units.map(unit => <option value={unit} key={unit}>{unit === unspecified ? t(unitUnspecified) : unit}</option>)}
            </select>
          </div>
          <div className={styles.field}>
            <label htmlFor="directory-level">{t('学位')}</label>
            <select id="directory-level" value={filters.level} onChange={event => update('level', event.target.value)}>
              <option value="">{t('全部学位')}</option>
              {catalog.degrees.map(level => <option value={level} key={level}>{levels[level]}</option>)}
            </select>
          </div>
          <div className={styles.field}>
            <label htmlFor="directory-language">{t('授课语言')}</label>
            <select id="directory-language" value={filters.language} onChange={event => update('language', event.target.value)}>
              <option value="">{t('全部语言')}</option>
              {catalog.languages.map(language => <option value={language} key={language}>{teachingLanguageLabel(language)}</option>)}
              {catalog.hasUnspecifiedLanguage && <option value={unspecified}>{t('语言待核实')}</option>}
            </select>
          </div>
        </div>
      </details>
      <div className={styles.toolbarFoot}>
        <p role="status">{results.length ? t('显示 {0} 个，共 {1} 个匹配项目', displayed.length, results.length) : t('没有符合当前筛选的项目。')}</p>
        {Object.values(filters).some(Boolean) && <button className={styles.clearFilters} onClick={() => {setFilters(emptyFilters); setLimit(pageSize)}}>{t('重置项目筛选')}</button>}
      </div>
    </div>
    {catalog.rows.length > directory.programmes.length && <p className={styles.note}>{contentText(
      `${catalog.rows.length} programmes: ${directory.programmes.length} from the official directory and ${catalog.rows.length - directory.programmes.length} additional indexed ${catalog.rows.length - directory.programmes.length === 1 ? 'programme' : 'programmes'}.`,
      `共 ${catalog.rows.length} 个项目：官方目录收录 ${directory.programmes.length} 个，另有 ${catalog.rows.length - directory.programmes.length} 个已索引项目。`
    )}</p>}
    <div className={styles.programmeGrid}>
      {[...groups].map(([unit, rows]) => <div className={styles.group} key={unit ?? unspecified}>
        {unit && rows.length > 1 && !/^(majors? and degrees?|专业与学位)$/i.test(unit) && <h3>{unit}</h3>}
        <ul>{rows.map(row => {
          const source = catalog.sources.get(row.source_key)
          const opportunity = row.opportunity
          const preparationUrl = row.url || source?.url
          const unverified = source?.audience !== 'international' && !source?.international_admissions && !row.applicant_scope
          return <li key={row.id} data-programme-row>
            <h4 className={styles.programmeTitle}>
            {opportunity ? <button type="button" id={`title-${opportunity.opportunity_id}`} className={styles.programmeLink} onClick={event => onOpen(opportunity.opportunity_id, event.currentTarget)}><PublicName record={row}/></button> : <a href={row.url ?? source?.url} target="_blank" rel="noreferrer">
              <PublicName record={row}/>{!row.url && t(' · 查看来源')} <ExternalLink aria-hidden size={14}/>
            </a>}
            </h4>
            <OriginalPublicName record={row}/>
            <div className={styles.programmeFacts}>
              {/* A lone card carries its own unit, since no heading introduces it. */}
              {rows.length === 1 && row.unit && <span>{row.unit}</span>}
              <span>{row.degreeLevels.map(level => levels[level]).join(' / ')}</span>
              <span>{opportunity ? contentText('Programme record', '项目档案') : contentText('Directory listing', '目录条目')}
                {' · '}{opportunity?.target.intake || contentText('Intake unconfirmed', '入学批次待核实')}</span>
              <span>{row.languages.length ? row.languages.map(teachingLanguageLabel).join(' / ') : t('授课语言待核实')}</span>
              {row.campus && <span>{t('校区 · {0}', row.campus)}</span>}
            </div>
            {row.applicant_scope && <p className={styles.programmeFlag}>{row.applicant_scope === 'domestic_only' ? t('仅限本地申请者') : t('官网未列为国际生可申请项目')}</p>}
            <CourseFacts url={row.url} levels={row.degreeLevels}/>
            {row.admissions_note && <p className={styles.programmeNote}>{row.admissions_note}</p>}
            {source && <details><summary>{contentText('Programme source and coverage', '项目来源与范围')}</summary>
              <SourceList sources={[source]} labels={coverageLabels}/>
            </details>}
            {unverified && <p className={styles.programmeNote}>{t('国际申请资格待核实')}</p>}
            {!opportunity && source && <SaveSource title={publicName(row)} source={programmeSource(universityId, {
              ...row, levels: row.degreeLevels.filter(level => level !== unspecified), source_url: source.url,
            })}/>}
            {!opportunity && onPrepareSource && preparationUrl && <button type="button" className="outline-button"
              aria-label={contentText(`Prepare from source: ${publicName(row, language)}`, `从来源开始准备：${publicName(row, language)}`)}
              onClick={event => onPrepareSource({title: row.name, url: preparationUrl,
                levels: row.degreeLevels.filter(level => level !== unspecified),
                campus: row.campus, unit: row.unit, languages: row.languages,
                source_key: row.source_key, opportunity_id: row.opportunity_id,
                listing_url: source?.url ?? null, source_scope: source?.scope,
                checked_on: source?.checked_on, applicant_scope: row.applicant_scope,
                admissions_note: row.admissions_note}, event.currentTarget)}>
              {contentText('Prepare from source', '从来源开始准备')}
            </button>}
          </li>
        })}</ul>
      </div>)}
    </div>
    {displayed.length < results.length && <button className="outline-button" onClick={() => setLimit(current => current + pageSize)}>{t('显示更多项目')}</button>}
    </>}
  </>
}

type DirectoryProps = {universityId: string; compact?: boolean} & OpportunityLinks

export function useProgrammeDirectory(universityId: string) {
  const read = useCallback(() => api(`/catalogue/universities/${universityId}/programme-directory`, responses.ProgrammeDirectorySchema), [universityId])
  return useCatalogueRead(read)
}

export function UniversityProgrammeDirectory(props: DirectoryProps) {
  const resource = useProgrammeDirectory(props.universityId)
  return <ProgrammeDirectoryView {...props} resource={resource}/>
}

export function ProgrammeDirectoryView({universityId, opportunities, onOpen, onPrepareSource, compact = false, resource}:
  DirectoryProps & {resource: ReturnType<typeof useProgrammeDirectory>}) {
  const {data, loading, error, load} = resource
  return <section className={styles.directory} aria-labelledby="university-programme-directory">
    <h2 className={compact ? 'sr-only' : 'section-title'} id="university-programme-directory" tabIndex={-1}>{t('专业与学位目录')}</h2>
    {error && <div className="connection-notice" role="alert">
      <p>{data ? t('暂时无法读取专业与学位目录。正在显示上次读取的内容。') : t('暂时无法读取专业与学位目录。')}</p>
      <button className="outline-button" onClick={() => void load()}>{t('重试')}</button>
    </div>}
    {!data && loading && <p className={styles.note} role="status">{t('正在读取专业与学位目录…')}</p>}
    {data && <>
      {!data.programmes.length && !opportunities.length && <p className={styles.note}>{t('项目条目尚未收录。请查看大学官方来源。')}</p>}
      {data.sources.some(source => source.coverage === 'partial') && <p className={styles.note}>{t('仅显示部分项目。')}</p>}
      {data.academic_units === null && <p className={styles.note} role="status">{t('暂时无法读取大学的学术机构名单。')}</p>}
      <div className={styles.catalogueLinks}>{[...new Map(data.sources.filter(source =>
        !data.programmes.some(row => row.source_key === source.key),
      ).map(source => [source.url, source])).values()].map(source =>
        <a key={source.key} href={source.url} target="_blank" rel="noreferrer">{t('打开官方目录')} · {source.label} <ExternalLink aria-hidden size={14}/></a>,
      )}</div>
    </>}
    {(data || opportunities.length > 0) && <DirectoryListings universityId={universityId} directory={data ?? {sources: [], programmes: []}} opportunities={opportunities} onOpen={onOpen} onPrepareSource={onPrepareSource}/>}
    {data && <AdmissionsNotes sources={data.sources}/>}
  </section>
}
