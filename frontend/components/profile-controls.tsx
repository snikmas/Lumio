'use client'

import {t, currentLanguage} from '../lib/language'
import {useEffect, useId, useRef, useState, type KeyboardEvent} from 'react'
import {
  emptyIntake, intakePreview, intakeTerms,
  type Destination, type IntakeEdit, type IntakeKind, type IntakeTerm,
  type ReferenceEdit, type ProfileSelection,
} from '@/lib/profile-editor'
import styles from './profile-workspace.module.css'

type Match = {id: string; label: string; detail?: string}

export function ProfileLookup({label, placeholder, value, search, onChange, manualLabel, suggestions = [], selectedDetail, error}: {
  label: string
  placeholder?: string
  value: ReferenceEdit
  search: (query: string) => Match[]
  onChange: (value: ReferenceEdit) => void
  manualLabel: string
  suggestions?: Match[]
  selectedDetail?: string
  error?: string
}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const optionRefs = useRef<(HTMLLIElement | null)[]>([])
  const composing = useRef(false)
  const [compositionActive, setCompositionActive] = useState(false)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const query = value.query.trim()
  const suggestionsVisible = !query && !value.selected && suggestions.length > 0
  const matches = suggestionsVisible ? suggestions : !value.selected && !compositionActive && query ? search(query) : []
  const visible = open && !compositionActive && !value.selected && Boolean(query || suggestionsVisible)
  const optionsVisible = visible && matches.length > 0
  const resultStatus = !visible || error ? '' : optionsVisible
    ? t("找到 {0} 条匹配结果。", matches.length)
    : t("本地索引中没有匹配结果。")

  useEffect(() => {
    if (optionsVisible && active >= 0) optionRefs.current[active]?.scrollIntoView({block: 'nearest'})
  }, [active, optionsVisible])

  function choose(selected: ProfileSelection) {
    input.current?.focus()
    setOpen(false)
    setActive(-1)
    onChange({selected, query: selected.label})
  }

  function chooseMatch(match: Match) {
    choose({kind: 'reference', entity_id: match.id, label: match.label})
  }

  function type(next: string) {
    onChange({query: next, selected: null})
    setOpen(true)
    setActive(-1)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (composing.current) {
      if (event.key === 'Enter') event.preventDefault()
      return
    }
    if (event.key === 'Escape' && visible) {
      event.stopPropagation()
      event.preventDefault()
      setOpen(false)
      setActive(-1)
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !value.selected) {
      event.preventDefault()
      setOpen(true)
      if (matches.length) {
        const next = event.key === 'ArrowDown'
          ? (active + 1) % matches.length
          : (active <= 0 ? matches.length - 1 : active - 1)
        setActive(next)
      }
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (optionsVisible && matches[active]) chooseMatch(matches[active])
    }
  }

  return <div className={styles.lookup} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) {
      setOpen(false)
      setActive(-1)
    }
  }}>
    <label htmlFor={id}>{label}</label>
    <input
      id={id}
      ref={input}
      role="combobox"
      aria-autocomplete="list"
      aria-expanded={optionsVisible}
      aria-controls={`${id}-results`}
      aria-activedescendant={optionsVisible && active >= 0 ? `${id}-result-${active}` : undefined}
      aria-invalid={Boolean(error)}
      aria-describedby={error ? `${id}-error` : undefined}
      autoComplete="off"
      placeholder={placeholder}
      value={value.selected?.kind === 'reference' ? t(value.query) : value.query}
      maxLength={200}
      onFocus={() => setOpen(true)}
      onClick={() => setOpen(true)}
      onKeyDown={onKeyDown}
      onChange={event => type(event.target.value)}
      onCompositionStart={() => {
        composing.current = true
        setCompositionActive(true)
        setActive(-1)
      }}
      onCompositionEnd={event => {
        composing.current = false
        setCompositionActive(false)
        if (event.currentTarget.value !== value.query) type(event.currentTarget.value)
      }}
    />
    {value.selected && <small>{value.selected.kind === 'custom' ? t("手动填写") : selectedDetail ?? t("已选参考条目")}</small>}
    {error && <small role="alert" id={`${id}-error`} className={styles.fieldError}>{error}</small>}
    <div className={styles.lookupPopup} data-open={visible}>
      <small role="status" aria-atomic="true" className={resultStatus ? undefined : 'sr-only'}>{resultStatus}</small>
      {visible && suggestionsVisible && <small>{t("根据原有教育背景找到的候选学校。请选择要保留的学校。")}</small>}
      <ul id={`${id}-results`} role="listbox" aria-label={t("{0}匹配结果", label)} className={styles.listbox} hidden={!optionsVisible}>
        {optionsVisible && matches.map((match, index) => <li
          ref={node => {optionRefs.current[index] = node}}
          id={`${id}-result-${index}`}
          key={match.id}
          role="option"
          aria-selected={index === active}
          onMouseDown={event => event.preventDefault()}
          onClick={() => chooseMatch(match)}
        ><span>{t(match.label)}</span>{match.detail && <small>{match.detail}</small>}</li>)}
      </ul>
      {visible && query && <div className={styles.manualChoice}>
        <small>{matches.length ? t("没有合适的结果？可保留你输入的内容。") : t("可保留你输入的内容，无需从索引中选择。")}</small>
        <button type="button" className="outline-button" onClick={() => choose({kind: 'custom', label: query})}>
          {manualLabel}
        </button>
      </div>}
    </div>
  </div>
}

// ISO 3166-1 alpha-2. Display names use the runtime’s local CLDR data.
const regionCodes = `
  AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ
  BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR
  CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR
  GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU
  ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ
  LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ
  MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF
  PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI
  SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR
  TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW
`.trim().split(/\s+/)
const zhRegions = new Intl.DisplayNames('zh-CN', {type: 'region', style: 'short'})
const enRegions = new Intl.DisplayNames('en', {type: 'region'})
const regions = regionCodes.map(code => ({code, label: zhRegions.of(code) ?? code}))
const regionSort = new Intl.Collator('zh-CN')
regions.sort((a, b) => regionSort.compare(a.label, b.label))
const legacyRegionAliases: Record<string, string> = {uk: 'GB', usa: 'US', '中国香港': 'HK', '中国澳门': 'MO', '中国台湾': 'TW'}

function legacyDestinations(labels: string[]): Destination[] {
  const choices: Destination[] = []
  for (const [index, label] of labels.entries()) {
    const key = label.trim().toLowerCase()
    const match = regions.find(region => [
      region.code.toLowerCase(), region.label.toLowerCase(), enRegions.of(region.code)?.toLowerCase(),
    ].includes(key) || region.code === legacyRegionAliases[key])
    if (match && !choices.some(choice => choice.code === match.code)) choices.push({code: match.code, label})
    else choices.push({code: `legacy:${index + 1}`, label})
  }
  return choices
}

// Common study destinations first, followed by the full Chinese-name index.
const commonCodes = ['HK', 'GB', 'US', 'SG', 'AU', 'CA', 'JP', 'NZ', 'DE', 'FR', 'NL', 'KR', 'MO']
const orderedRegions = [...commonCodes.map(code => regions.find(region => region.code === code)!),
  ...regions.filter(region => !commonCodes.includes(region.code))]
const destinationIndex = orderedRegions.map(region => ({
  region,
  terms: [region.label, region.code, enRegions.of(region.code) ?? '',
    ...Object.keys(legacyRegionAliases).filter(alias => legacyRegionAliases[alias] === region.code),
  ].map(term => term.toLowerCase()),
}))

export function DestinationPicker({value, legacy, onChange}: {
  value?: Destination[] | null
  legacy: string[]
  onChange: (value: Destination[]) => void
}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const options = useRef<HTMLUListElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(-1)
  const selected = value ?? legacyDestinations(legacy)
  const regionName = (item: Destination) => currentLanguage() === 'en' && /^[A-Z]{2}$/.test(item.code)
    ? enRegions.of(item.code) ?? item.label : item.label
  const selectedCodes = new Set(selected.map(item => item.code))
  const term = query.trim().normalize('NFKC').toLowerCase()
  const matches = destinationIndex.filter(item => item.terms.some(text => text.includes(term)))
  const full = selected.length >= 20

  useEffect(() => {
    if (open && active >= 0) options.current?.children[active]?.scrollIntoView({block: 'nearest'})
  }, [open, active])

  function toggle(region: Destination) {
    if (selectedCodes.has(region.code)) onChange(selected.filter(item => item.code !== region.code))
    else if (!full) onChange([...selected, region])
  }

  function handleKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setOpen(true)
      if (matches.length) setActive(event.key === 'ArrowDown' ? (active + 1) % matches.length
        : active <= 0 ? matches.length - 1 : active - 1)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (open && matches[active]) toggle(matches[active].region)
      else setOpen(true)
    }
  }

  return <div className={styles.destination} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) {setOpen(false); setActive(-1)}
  }}>
    <label htmlFor={id}>{t("意向国家或地区")}</label>
    <div className={styles.destinationSearch}>
      <input ref={input} id={id} role="combobox" aria-autocomplete="list" aria-expanded={open}
        aria-controls={id + '-options'} aria-activedescendant={open && matches[active] ? id + '-' + active : undefined}
        placeholder={t("搜索目的地，可多选")} autoComplete="off" value={query}
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onKeyDown={handleKeys}
        onChange={event => {setQuery(event.target.value); setActive(-1); setOpen(true)}} />
      {open && <div className={styles.destinationPopup}>
        <small>{term ? (matches.length ? t("搜索结果") : t("没有找到，试试国家或地区的全称。")) : t("常用留学目的地排在前面")}</small>
        <ul id={id + '-options'} ref={options} role="listbox" aria-label={t("可选目的地")} aria-multiselectable="true">
          {matches.map(({region}, index) => <li key={region.code} id={id + '-' + index} role="option"
            aria-selected={selectedCodes.has(region.code)} aria-disabled={full && !selectedCodes.has(region.code)}
            data-active={index === active} onMouseDown={event => event.preventDefault()}
            onClick={() => {toggle(region); input.current?.focus()}}>
            <span>{currentLanguage() === 'en' ? enRegions.of(region.code) : region.label}</span><span aria-hidden="true">{selectedCodes.has(region.code) ? '✓' : ''}</span>
          </li>)}
        </ul>
        <button type="button" className="text-action" onClick={() => {input.current?.focus(); setOpen(false); setActive(-1); setQuery('')}}>{t("完成选择")}</button>
      </div>}
    </div>
    {full && <small>{t("最多可保留 20 个目的地。移除一个后可继续添加。")}</small>}
    {selected.length > 0 && <ul className={styles.chips} aria-label={t("已选目的地")}>
      {selected.map(item => <li key={item.code}>
        <button type="button" className="outline-button" aria-label={t("移除{0}", regionName(item))} onClick={() => onChange(selected.filter(choice => choice.code !== item.code))}>
          {regionName(item)}<span aria-hidden="true"> ×</span>
        </button>
      </li>)}
    </ul>}
  </div>
}

export function IntakePicker({value, onChange, error, previous}: {value: IntakeEdit; previous?: string; onChange: (value: IntakeEdit) => void; error?: string}) {
  const id = useId()
  const withYear = value.kind !== '' && value.kind !== 'undecided'
  const preview = intakePreview(value)
  return <div className={styles.intake}>
    <label>{t("预计入学时间")}<select value={value.kind} onChange={event => {
      const kind = event.target.value as IntakeKind | ''
      onChange(kind && kind !== 'undecided'
        ? {...emptyIntake, kind, year: value.year, term: kind === 'term' ? value.term : emptyIntake.term, month: kind === 'month' ? value.month : emptyIntake.month}
        : {...emptyIntake, kind})
    }}>
      <option value="">{previous
        ? currentLanguage() === 'en' ? `Keep saved intake · ${previous}` : `保留已保存的入学时间 · ${previous}`
        : t("未填写")}</option><option value="undecided">{t("尚未确定")}</option><option value="year">{t("年份")}</option>
      <option value="term">{t("季节")}</option><option value="month">{t("月份")}</option><option value="academic_year">{t("学年")}</option>
    </select></label>
    {withYear && <div className={styles.intakeParts}>
      <label>{t("入学年份")}<input value={value.year} maxLength={4} inputMode="numeric" aria-invalid={Boolean(error)}
        aria-describedby={error ? id : undefined} onChange={event => onChange({...value, year: event.target.value})}/></label>
      {value.kind === 'term' && <label>{t("入学季节")}<select value={value.term} onChange={event => onChange({...value, term: event.target.value as IntakeTerm})}>
        {Object.entries(intakeTerms).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
      </select></label>}
      {value.kind === 'month' && <label>{t("入学月份")}<select value={value.month} onChange={event => onChange({...value, month: Number(event.target.value)})}>
        {Array.from({length: 12}, (_, index) => <option value={index + 1} key={index}>{index + 1} {t("月")}</option>)}
      </select></label>}
    </div>}
    {error ? <small id={id} role="alert" className={styles.fieldError}>{error}</small> : withYear && preview && <small>{preview}</small>}
  </div>
}
