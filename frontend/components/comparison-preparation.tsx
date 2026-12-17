'use client'

import {useRef, useState} from 'react'
import type {SavedComparison} from '@/lib/funding-comparisons'
import type {Workspace} from '@/lib/use-workspace'
import {publicHttps} from '@/lib/catalogue-content'
import {PreparationPanel, type DirectoryPreparationSource} from './connected-workspace'
import {copy} from './pen-explore-controls'
import styles from './funding-planner.module.css'

export function ComparisonPreparation({item, workspace, onPrepare, onOpenAssistant}: {
  item: SavedComparison
  workspace: Workspace
  onPrepare: (applicationId?: string) => void
  onOpenAssistant?: () => void
}) {
  const [open, setOpen] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const {route, intake} = item.snapshot
  const url = publicHttps(route.url)
  if (!url) return <p>{copy('Check the programme link before preparing.', '准备前请核对项目链接。')}</p>
  const source: DirectoryPreparationSource = {
    title: route.title, levels: route.level ? [route.level] : [], campus: route.campus,
    source_key: 'comparison:' + item.comparison_id, intake, url,
    listing_url: route.review?.course ?? url, checked_on: route.checked,
    admissions_note: route.review && copy(route.review.nextCheck, route.review.nextCheckZh),
  }
  return <>
    <button ref={opener} type="button" className="outline-button" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? copy('Close preview', '关闭预览') : copy('Preview preparation', '预览申请准备')}
    </button>
    {open && <section className={styles.preparation}>
      <p>{copy('Check the programme and intake before starting research. This preview creates no application and submits nothing.',
        '开始研究前请核对项目和入学批次。预览不会创建或提交申请。')}</p>
      <PreparationPanel workspace={workspace} directorySource={source} openApplication={onPrepare}
        institutionContext={{id: route.universityId, name: route.university}} onOpenAssistant={onOpenAssistant}/>
      <button type="button" className="outline-button" onClick={() => {setOpen(false); opener.current?.focus()}}>
        {copy('Back to comparison', '返回比较')}
      </button>
    </section>}
  </>
}
