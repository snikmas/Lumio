'use client'

import {useRef} from 'react'
import {Image} from 'lucide-react'
import {t} from '@/lib/language'
import campusAttributions from '../public/universities/attributions.json'
import styles from './photo-credits.module.css'

export default function PhotoCredits({collapsed = false}: {collapsed?: boolean}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const credits = campusAttributions
  if (!credits.length) return null
  const title = t('图片署名')
  return <>
    <button type="button" className={styles.creditsTrigger} aria-label={title} title={title} aria-haspopup="dialog"
      onClick={() => dialog.current?.showModal()}><Image size={18} aria-hidden="true"/>{!collapsed && <span>{title}</span>}</button>
    <dialog ref={dialog} className={styles.creditsDialog} aria-label={title}>
      <header><h2>{title}</h2><form method="dialog"><button className="outline-button">{t('关闭')}</button></form></header>
      <ul>{credits.map(credit => <li key={credit.key}>
        <strong>{credit.university}</strong>
        <p><a href={credit.sourceUrl} target="_blank" rel="noreferrer">{credit.fileTitle.replace(/^File:/, '')}</a></p>
        <p><a href={credit.creatorUrl || credit.sourceUrl} target="_blank" rel="noreferrer">{credit.credit}</a> · <a href={credit.licenseUrl} target="_blank" rel="noreferrer">{credit.license}</a></p>
        <p>{credit.localEdits}</p>
      </li>)}</ul>
    </dialog>
  </>
}
