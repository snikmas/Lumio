'use client'



import { t } from '../lib/language'




import { useState } from 'react'


import {
countryLabel,
type University
} from '@/lib/catalogue'





import { universityMedia } from '@/lib/university-media'


















import styles from './discovery-styles'

export function UniversityVisual({university, eager = false}: {university: University; eager?: boolean}) {
  const [failed, setFailed] = useState<string | null>(null)
  const media = universityMedia[university.university_id]
  const photograph = media?.image && failed !== media.image ? media.image : undefined
  const initials = university.name.split(/\s+/).filter(word => !['of', 'the', 'and'].includes(word.toLowerCase())).slice(0, 3).map(word => word[0]).join('')
  return <div className={`university-visual ${styles.campusVisual} ${photograph ? 'has-photo' : 'university-visual-fallback'}`}>
    <img src={photograph || '/illustrations/world-land.svg'} alt={photograph ? media?.imageAlt || university.name : ''} onError={() => {if (photograph) setFailed(photograph)}} loading={eager ? 'eager' : 'lazy'}/>
    {!photograph && <><span className="university-cover-country">{countryLabel(university.country)}</span><span className="university-initials" aria-hidden>{initials}</span><small>{t("暂无校园照片")}</small></>}
  </div>
}
