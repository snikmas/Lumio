'use client'

import {useEffect, useId, useState} from 'react'
import * as responses from '@/lib/response-schemas'
import {currentLanguage} from '@/lib/language'
import {savedSourceWarning} from '@/lib/opportunity-facts'
import {targetDetails} from './assessment-identity'
import styles from './assessment-panel.module.css'
import {api} from '@/lib/workspace-api'

type SavedItem = responses.ResponseOf<typeof responses.SavedItemSchema>
export type WritingTarget = Pick<SavedItem['snapshot'], 'opportunity_id' | 'name' | 'kind'>
type Selection =
  | {single: true; value: WritingTarget | null; onChange: (target: WritingTarget | null) => void}
  | {single?: false; matches?: boolean; value: string[]; onChange: (ids: string[]) => void; onAvailable: (ids: ReadonlySet<string>) => void}

export function AssessmentOpportunities(props: Selection & {disabled?: boolean}) {
  const {disabled, single, value, onChange} = props
  const onAvailable = single ? undefined : props.onAvailable
  const en = currentLanguage() === 'en'
  const group = useId()
  const [saved, setSaved] = useState<SavedItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let current = true
    setLoading(true)
    setError('')
    void api('/saved', responses.SavedItemListSchema).then(result => {
      if (!current) return
      setSaved(result)
      onAvailable?.(new Set(result.map(item => item.opportunity_id)))
    })
      .catch(cause => {if (current) setError(cause instanceof Error ? cause.message : 'Saved options could not be read.')})
      .finally(() => {if (current) setLoading(false)})
    return () => {current = false}
  }, [reload, onAvailable])
  const matches = !single && props.matches
  if (!loading && !error && !saved.length) {
    if (single && !value) return null
    if (!single) return <p>{en
      ? 'Only saved records with requirements can be assessed. A course or award with only “Save link” stays in Saved for you to check manually.'
      : '只有含申请条件的收藏记录可用于评估。若课程或奖学金只有“收藏链接”，请到收藏中打开原网页自行核实。'}</p>
  }
  const options = saved.map(item => {
    const {name, kind, target} = item.current ?? item.snapshot
    return {name, kind, item, details: targetDetails(kind, target)}
  })
  const byName = new Set<string>()
  const repeated = new Set<string>()
  for (const option of options) {
    if (byName.has(option.name)) repeated.add(option.name)
    byName.add(option.name)
  }
  return <fieldset disabled={disabled || loading}>
    <legend>{single ? (en ? 'Course or award (optional)' : '课程或奖学金（选填）')
      : matches ? (en ? 'Choose 1–4 saved courses or scholarships' : '选择 1 至 4 项已收藏的课程或奖学金')
      : (en ? 'Saved courses or awards (up to four)' : '已收藏的课程或奖学金（最多四项）')}</legend>
    {loading && <p role="status">{en ? 'Loading saved options…' : '正在读取收藏…'}</p>}
    {error && <p role="alert">{en ? 'Saved options could not be read.' : '暂时无法读取收藏。'} {error}
      <button type="button" onClick={() => setReload(value => value + 1)}>{en ? 'Retry saved options' : '重新读取收藏'}</button></p>}
    {options.map(({name, kind, item, details}) => {
      const id = item.opportunity_id
      const caption = group + '-' + id
      const sameTitle = repeated.has(name)
      const needsReference = sameTitle && options.some(other => other.item !== item && other.name === name && other.details === details)
      const accessible = sameTitle ? {} : {'aria-labelledby': caption + '-name', 'aria-describedby': caption}
      return <label key={id} className={styles.option}>
        {single
          ? <input type="radio" name={group} {...accessible} checked={value?.opportunity_id === id}
              onChange={() => onChange({opportunity_id: id, name, kind})}/>
          : <input type="checkbox" {...accessible} checked={value.includes(id)} disabled={!value.includes(id) && value.length >= 4}
              onChange={event => onChange(event.target.checked ? [...value, id] : value.filter(key => key !== id))}/>}
        <span><span id={caption + '-name'}>{name}{item.status === 'changed' ? (en ? ' · saved source changed' : ' · 收藏来源有更新') : ''}</span>
          <small id={caption}>{details}{item.stale && ' · ' + savedSourceWarning(item)}{needsReference ? ' · ' + (item.current ?? item.snapshot).target.candidate_url : ''}</small>
        </span>
      </label>
    })}
    {single && value && <>
      {!loading && !saved.some(item => item.opportunity_id === value.opportunity_id) && <p>{en ? 'Current target' : '当前目标'} · {value.name}</p>}
      <button type="button" className="outline-button" onClick={() => onChange(null)}>{en ? 'Use a custom target' : '自定义申请目标'}</button>
    </>}
  </fieldset>
}
