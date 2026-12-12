import type { ReactNode, Ref } from 'react'
import styles from './studio-heading.module.css'

interface StudioHeadingProps {
  eyebrow: ReactNode
  title: ReactNode
  deck: ReactNode
  metric: ReactNode
  detail: ReactNode
  headingRef?: Ref<HTMLHeadingElement>
}

export function StudioHeading({eyebrow, title, deck, metric, detail, headingRef}: StudioHeadingProps) {
  return <header className={styles.heading}>
    <div className={styles.lead}>
      <p className={styles.eyebrow}>{eyebrow}</p>
      <h1 ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{title}</h1>
      <p className={styles.deck}>{deck}</p>
    </div>
    <div className={styles.stat}>
      <span>{metric}</span>
      {detail}
    </div>
  </header>
}
