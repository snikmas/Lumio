import {programmeReference} from '@/lib/programme-references'
import {currentLanguage} from '@/lib/language'
import {teachingLanguageLabel} from '@/lib/teaching-languages'
import type {Route} from '@/lib/funding-routes'

export function CourseFacts({url, levels, edition, expanded=false}: {
  url?: string | null; levels:string[]; edition?: string; expanded?:boolean
}) {
  const guide = programmeReference(url, levels, edition)
  if (!guide) return null
  const en = currentLanguage() === 'en'
  const title = en ? `University guidance · ${guide.intake} entry` : `学校说明 · ${guide.intake} 年入学`
  const facts = <>
    {guide.points.map((point, i) => <p key={i}>{en ? point.en : point.zh}{' '}
      <a href={point.source} target="_blank" rel="noreferrer">{expanded ? point.source : en ? 'Source' : '来源'}</a>
    </p>)}
    <small>{en ? 'Checked ' : '核对日期 '}{guide.checked}</small>
  </>
  return expanded ? <><h4>{title}</h4>{facts}</> : <details><summary>{title}</summary>{facts}</details>
}

export function CourseContext({route, family=false}: {route:Route;family?:boolean}) {
  const en = currentLanguage() === 'en'
  return <>
    {route.languages?.length ? <p>{en?'Teaching languages':'授课语言'} · {route.languages.map(teachingLanguageLabel).join(' / ')}</p> : null}
    {route.referenceDate && <CourseFacts url={route.url} levels={[route.level]} edition={route.referenceDate} expanded={family}/>}
  </>
}
