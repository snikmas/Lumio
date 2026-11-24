'use client'

import {useCallback, useMemo, useRef, useState} from 'react'
import {ExternalLink} from 'lucide-react'
import {degreeLabels} from '@/lib/catalogue'
import {useCatalogueRead} from '@/lib/use-catalogue'
import {api} from '@/lib/workspace-api'
import styles from './university-programme-directory.module.css'

type DirectoryReference = {
  key: string
  label: string
  url: string
  checked_on: string
  coverage: 'linked' | 'partial' | 'complete'
  scope: string
}

type DirectorySource = DirectoryReference & {
  audience: 'international' | 'general'
  international_admissions?: {url: string; scope: string} | null
}

type DirectoryProgramme = {
  applicant_scope?: 'domestic_only' | 'not_listed_for_international' | null
  name: string
  campus?: string | null
  additional_levels?: ('bachelor' | 'master' | 'phd' | 'other')[]
  level: 'bachelor' | 'master' | 'phd' | 'other' | null
  unit: string | null
  languages: string[]
  url: string | null
  source_key: string
}

const unitKinds = {
  faculty: '学部', school: '学院', institute: '研究所', college: '学院',
  department: '系', division: '学部', centre: '研究中心', other: '学术机构',
}

type AcademicUnits = {
  sources: DirectoryReference[]
  units: {name: string; kind: keyof typeof unitKinds; url: string | null; source_key: string; parent?: string | null}[]
}

type Directory = {sources: DirectorySource[]; programmes: DirectoryProgramme[]; academic_units?: AcademicUnits | null}

const pageSize = 24
const unspecified = '__unspecified__'
const coverageLabels = {linked: '仅提供官方链接', partial: '部分收录', complete: '已收录来源所列全部项目'}
const levels: Record<string, string> = {...degreeLabels, other: '其他学位或方向', [unspecified]: '学位待核实'}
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
      <p>{labels[source.coverage]}{'audience' in source && (source.audience === 'international' ? ' · 面向国际申请人' : ' · 通用课程目录')} · 核对日期 {source.checked_on}</p>
      <p>{source.scope}</p>
      {'international_admissions' in source && source.international_admissions && <p>
        <a href={source.international_admissions.url} target="_blank" rel="noreferrer">国际申请说明 <ExternalLink aria-hidden size={14}/></a>
        {' · '}{source.international_admissions.scope}
      </p>}
    </li>)}</ul>
}

function AcademicUnitList({academic, counts, mapped, programmeCount, choose}: {academic: AcademicUnits; counts: Map<string, number>; mapped: number; programmeCount: number; choose: (name: string) => void}) {
  if (!academic.sources.length) return null
  const sources = new Map(academic.sources.map(source => [source.key, source.url]))
  const labels = {...coverageLabels, complete: '已收录来源所列全部机构'}
  return <details className={styles.sourcePanel}>
    <summary>院系、学院与研究机构{academic.units.length > 0 && `（${academic.units.length}）`}</summary>
    {academic.units.length > 0 && <>
      {programmeCount > 0 && mapped < programmeCount && <p>{mapped
        ? '已标注院系的项目可以按机构筛选。其余项目的所属院系有待核实。'
        : '项目来源暂未提供与本名单对应的院系信息。'}</p>}
      {mapped > 0 && academic.units.some(unit => unit.parent) && <p>项目数量包含已核实的下属机构。</p>}
      <ul className={styles.academicUnits}>{academic.units.map(unit => {
        const count = counts.get(unit.name) ?? 0
        return <li key={unit.name}>
          <a href={unit.url ?? sources.get(unit.source_key)} target="_blank" rel="noreferrer">{unit.name}{!unit.url && ' · 查看来源'} <ExternalLink aria-hidden size={14}/></a>
          <p>{unitKinds[unit.kind]}{unit.parent && ` · ${unit.parent}`}</p>
          {count > 0 && <button className="outline-button" aria-label={`浏览 ${unit.name} 的 ${count} 个项目`} onClick={() => choose(unit.name)}>浏览 {count} 个项目</button>}
        </li>
      })}</ul>
    </>}
    <details className={styles.unitSources} open={!academic.units.length || undefined}>
      <summary>学术机构来源与收录范围</summary>
      <SourceList sources={academic.sources} labels={labels}/>
    </details>
  </details>
}

function DirectoryListings({directory}: {directory: Directory}) {
  const [filters, setFilters] = useState(emptyFilters)
  const [limit, setLimit] = useState(pageSize)
  const queryInput = useRef<HTMLInputElement>(null)
  const catalog = useMemo(() => {
    const collator = new Intl.Collator(undefined, {sensitivity: 'base', numeric: true})
    const academic = new Map(directory.academic_units?.units.map(unit => [unit.name, unit.parent ?? null]))
    const rows = [...directory.programmes].sort((a, b) => {
      if (a.unit !== b.unit) return a.unit && b.unit ? collator.compare(a.unit, b.unit) : a.unit ? -1 : 1
      return collator.compare(a.name, b.name)
    }).map((row, id) => {
      const units = row.unit ? programmeUnits(row.unit, academic) : new Set([unspecified])
      return {...row, id, units, degreeLevels: [row.level ?? unspecified, ...(row.additional_levels ?? [])], search: searchText([row.name, row.campus ?? '', ...units, ...row.languages].join(' '))}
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
  }, [directory])

  const searchTerms = searchText(filters.query.trim()).split(/\s+/).filter(Boolean)
  const results = catalog.rows.filter(row => (
    (!filters.unit || row.units.has(filters.unit)) &&
    (!filters.level || row.degreeLevels.includes(filters.level)) &&
    (!filters.language || (filters.language === unspecified ? row.languages.length === 0 : row.languages.includes(filters.language))) &&
    searchTerms.every(term => row.search.includes(term))
  ))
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
    {directory.programmes.length > 0 && <>
    <div className={styles.filters} role="search" aria-label="本校学位项目">
      <div><label htmlFor="directory-query">搜索项目</label>
        <input id="directory-query" ref={queryInput} type="search" value={filters.query} placeholder="项目或院系名称" onChange={event => update('query', event.target.value)}/>
      </div>
      <div><label htmlFor="directory-unit">院系</label>
        <select id="directory-unit" value={filters.unit} onChange={event => update('unit', event.target.value)}>
          <option value="">全部院系</option>
          {catalog.units.map(unit => <option value={unit} key={unit}>{unit === unspecified ? unitUnspecified : unit}</option>)}
        </select>
      </div>
      <div><label htmlFor="directory-level">学位</label>
        <select id="directory-level" value={filters.level} onChange={event => update('level', event.target.value)}>
          <option value="">全部学位</option>
          {catalog.degrees.map(level => <option value={level} key={level}>{levels[level]}</option>)}
        </select>
      </div>
      <div><label htmlFor="directory-language">授课语言</label>
        <select id="directory-language" value={filters.language} onChange={event => update('language', event.target.value)}>
          <option value="">全部语言</option>
          {catalog.languages.map(language => <option value={language} key={language}>{language}</option>)}
          {catalog.hasUnspecifiedLanguage && <option value={unspecified}>语言待核实</option>}
        </select>
      </div>
    </div>
    <div className={styles.resultSummary}>
      <p role="status">{results.length ? `显示 ${displayed.length} 个，共 ${results.length} 个匹配项目` : '没有符合当前筛选的项目。'}</p>
      {Object.values(filters).some(Boolean) && <button className="outline-button" onClick={() => {setFilters(emptyFilters); setLimit(pageSize)}}>重置项目筛选</button>}
    </div>
    {[...groups].map(([unit, rows]) => <div className={styles.group} key={unit ?? unspecified}>
      <h3>{unit ?? unitUnspecified}</h3>
      <ul>{rows.map(row => {
        const source = catalog.sources.get(row.source_key)!
        return <li key={row.id}>
          <a href={row.url ?? source.url} target="_blank" rel="noreferrer">
            {row.name}{!row.url && ' · 查看来源'} <ExternalLink aria-hidden size={14}/>
          </a>
          {row.campus && <p>校区 · {row.campus}</p>}
          {row.applicant_scope && <p><strong>{row.applicant_scope === 'domestic_only' ? '仅限本地申请者' : '官网未列为国际生可申请项目'}</strong></p>}
          <p>{row.degreeLevels.map(level => levels[level]).join(' / ')} · {row.languages.length ? row.languages.join(' / ') : '授课语言待核实'}</p>
          <p><a href={source.url} target="_blank" rel="noreferrer">{source.label}</a>{source.audience === 'international' ? ' · 国际申请目录' : !source.international_admissions && !row.applicant_scope && ' · 国际申请资格待核实'}</p>
        </li>
      })}</ul>
    </div>)}
    {displayed.length < results.length && <button className="outline-button" onClick={() => setLimit(current => current + pageSize)}>显示更多项目</button>}
    </>}
  </>
}

export function UniversityProgrammeDirectory({universityId}: {universityId: string}) {
  const read = useCallback(() => api<Directory>(`/catalogue/universities/${universityId}/programme-directory`), [universityId])
  const {data, loading, error, load} = useCatalogueRead(read)
  return <section className={styles.directory} aria-labelledby="university-programme-directory">
    <h2 className="section-title" id="university-programme-directory" tabIndex={-1}>专业与学位目录</h2>
    {error && <div className="connection-notice" role="alert">
      <p>暂时无法读取专业与学位目录。{data && '正在显示上次读取的内容。'}</p>
      <button className="outline-button" onClick={() => void load()}>重试</button>
    </div>}
    {!data && loading && <p className={styles.note} role="status">正在读取专业与学位目录…</p>}
    {data && <>
      <p className={styles.note}>{data.programmes.length
        ? `已收录 ${data.programmes.length} 条学位、专业或研究方向记录。申请资格请查看各项目的官方说明。`
        : '项目条目尚未收录。请查看大学官方来源。'}</p>
      {data.academic_units === null && <p className={styles.note} role="status">暂时无法读取大学的学术机构名单。</p>}
      {data.sources.length > 0 && <details className={styles.sourcePanel} open={data.programmes.length === 0 ? true : undefined}>
        <summary>官方来源与收录范围（{data.sources.length}）</summary>
        <SourceList sources={data.sources} labels={coverageLabels}/>
      </details>}
      <DirectoryListings directory={data}/>
    </>}
  </section>
}
