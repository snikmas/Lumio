'use client'

import type {ExploreResponse} from '@/lib/explore-catalogue'
import {currentLanguage} from '@/lib/language'

export function CatalogueCoverageNotice({coverage, loading, retry}: {
  coverage: ExploreResponse['coverage']
  loading: boolean
  retry: () => void
}) {
  if (!coverage || coverage.complete) return null
  const english = currentLanguage() === 'en'
  return <div role="status" className="notice">
    <p>{english
      ? 'Partial catalogue results. Counts and filter options are incomplete because some directories could not be read.'
      : '目录结果不完整：部分目录无法读取，数量和筛选选项可能有缺失。'}</p>
    <ul>{coverage.unavailable_sources.map(source => <li key={`${source.university_id}-${source.directory}`}>
      {source.university_name} · {english
        ? (source.directory === 'programmes' ? 'Programme directory' : 'Scholarship directory')
        : (source.directory === 'programmes' ? '项目目录' : '奖学金目录')}
    </li>)}</ul>
    <button type="button" className="outline-button" disabled={loading} onClick={retry}>
      {english ? 'Retry unavailable directories' : '重试未能读取的目录'}
    </button>
  </div>
}
