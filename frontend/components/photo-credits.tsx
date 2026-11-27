'use client'

import {useRef} from 'react'
import {t} from '@/lib/language'
import campusAttributions from '../public/universities/attributions.json'
import styles from './photo-credits.module.css'

/**
 * The attribution entry point for a surface that shows a campus photograph.
 * The manifest covers 50 photos: 40 CC BY-SA, 4 CC BY, 5 CC0 and 1 public
 * domain, so the creator, source and licence links must stay reachable
 * wherever those images appear.
 */
export default function PhotoCredits() {
  const dialog = useRef<HTMLDialogElement>(null)
  const credits = campusAttributions
  if (!credits.length) return null
  const title = t('图片署名')
  return <div className={styles.creditsNote}>
    <button type="button" className={styles.creditsTrigger} aria-haspopup="dialog"
      onClick={() => dialog.current?.showModal()}>{title}</button>
    <dialog ref={dialog} className={styles.creditsDialog} aria-label={title}>
      <header><h2>{title}</h2><form method="dialog"><button className="outline-button">{t('关闭')}</button></form></header>
      <ul>{credits.map(credit => <li key={credit.key}>
        <strong>{credit.university}</strong>
        <p><a href={credit.sourceUrl} target="_blank" rel="noreferrer">{credit.fileTitle.replace(/^File:/, '')}</a></p>
        <p><a href={credit.creatorUrl || credit.sourceUrl} target="_blank" rel="noreferrer">{credit.credit}</a> · <a href={credit.licenseUrl} target="_blank" rel="noreferrer">{credit.license}</a></p>
        <p>{credit.localEdits}</p>
      </li>)}</ul>
    </dialog>
  </div>
}
