'use client'



import { t } from '../lib/language'




import { type ReactNode } from 'react'

import { ArrowLeft } from 'lucide-react'

import {
filters,
type CatalogueFilters
} from '@/lib/catalogue'





















import styles from './discovery-styles'

import { type DiscoveryModel } from './use-discovery'

export function ReadStatus({resource, label}: {resource: DiscoveryModel['context'] | DiscoveryModel['saved'] | DiscoveryModel['schoolSaves']['resource']; label: string}) {
  if (resource.error) return <div className={`connection-notice ${styles.readStatus}`} role="alert">
    <p>{t("暂时无法读取{0}。", label)}{resource.data && t("正在显示上次读取的内容。")}</p>
    <button className="outline-button" onClick={() => void resource.load()}>{t("重试")}</button>
  </div>
  const hasContent = resource.data !== null && (!Array.isArray(resource.data) || resource.data.length > 0)
  return resource.loading && !hasContent ? <p role="status" className={styles.readStatus}>{t("正在读取{0}…", label)}</p> : null
}

export function Empty({title, action, onAction, children}: {title: string; action: string; onAction: () => void; children?: ReactNode}) {
  return <div className={`empty-state ${styles.empty}`}><h2>{title}</h2>{children && <p>{children}</p>}<button className="primary-button" onClick={onAction}>{action}</button></div>
}

export function BackButton({onClick, children}: {onClick: () => void; children: ReactNode}) {
  return <button className="outline-button back-to-results" onClick={onClick}><ArrowLeft aria-hidden size={16}/>{children}</button>
}

export const cdeAwardId = 'e6df2755-7d2e-5c39-b605-5890b6bf1f32'

export const filterKeys = Object.keys(filters) as (keyof CatalogueFilters)[]

export function programmeRestriction(scope?: string | null) {
  if (scope === 'domestic_only') return t('仅限本地申请者')
  if (scope === 'not_listed_for_international') return t('官网未列为国际生可申请项目')
  return null
}
