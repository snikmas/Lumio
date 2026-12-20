import type {ReactNode} from 'react'
import styles from './library-intro.module.css'

const illustrations = {
  saved: 'workspace-riverwalk',
  writing: 'workspace-reading-room',
  documents: 'campus-autumn-background',
}

type LibraryIntroProps = {
  library: keyof typeof illustrations
  title: string
  description: string
  children?: ReactNode
}

export function LibraryIntro({library, title, description, children}: LibraryIntroProps) {
  return <div className={styles.intro} data-library={library}>
    <div className={styles.copy}>
      <h2>{title}</h2>
      <p>{description}</p>
      {children}
    </div>
    <img alt="" src={`/illustrations/${illustrations[library]}.webp`}/>
  </div>
}
