'use client'

import {useRef} from 'react'
import {t} from '@/lib/language'
import {universityPhotoCredits} from '../lib/university-media'
import styles from './photo-credits.module.css'

/** Keyboard-accessible attribution for every selected local campus cover. */
export default function PhotoCredits() {
  const dialog = useRef<HTMLDialogElement>(null)
  const credits = universityPhotoCredits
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
