import type { ReactNode, Ref } from 'react'
import styles from './studio-heading.module.css'

interface StudioHeadingProps {
  title: ReactNode
  deck?: ReactNode
  metric: ReactNode
  detail: ReactNode
  headingRef?: Ref<HTMLHeadingElement>
}

export function StudioHeading({title, deck, metric, detail, headingRef}: StudioHeadingProps) {
  return <header className={styles.heading}>
    <div className={styles.lead}>
      <h1 ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{title}</h1>
      {deck && <p className={styles.deck}>{deck}</p>}
    </div>
    {metric != null && <div className={styles.stat}>
      <span>{metric}</span>
      {detail}
    </div>}
  </header>
}
