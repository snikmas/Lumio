'use client'

import campusAttributions from '../public/universities/attributions.json'
import styles from './photo-credits.module.css'

/**
 * Source acknowledgements kept in Settings, away from catalogue browsing.
 * The manifest covers 50 photos: 40 CC BY-SA, 4 CC BY, 5 CC0 and 1 public
 * domain, so the creator, source and licence links must stay reachable
 * through the workspace's persistent Settings entry point.
 */
export default function PhotoCredits() {
  const credits = campusAttributions
  if (!credits.length) return null
  return <details className={styles.creditsNote}>
      <summary className={styles.creditsTrigger}>Acknowledgements</summary>
      <div className={styles.creditsContent}>
      <ul>{credits.map(credit => <li key={credit.key}>
        <strong>{credit.university}</strong>
        <p><a href={credit.sourceUrl} target="_blank" rel="noreferrer">{credit.fileTitle.replace(/^File:/, '')}</a></p>
        <p><a href={credit.creatorUrl || credit.sourceUrl} target="_blank" rel="noreferrer">{credit.credit}</a> · <a href={credit.licenseUrl} target="_blank" rel="noreferrer">{credit.license}</a></p>
        <p>{credit.localEdits}</p>
      </li>)}</ul>
      </div>
  </details>
}
