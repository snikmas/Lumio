'use client'

/** The six route vignettes from the Pen design: flat paper shapes, one accent per scene. */
export type RouteStage = 'shortlist' | 'profile' | 'plan' | 'write' | 'funding' | 'submit'

export default function StageArt({stage}:{stage:RouteStage}) {
  const common = {viewBox:'0 0 150 84', preserveAspectRatio:'xMidYMid slice'} as const
  if (stage === 'shortlist') return <svg {...common} aria-hidden="true">
    <rect width="150" height="84" fill="#F6E5D1"/>
    <path d="M0 60c26-16 44-4 62-14 22-12 44-18 88-8v46H0z" fill="#EBC9A8"/>
    <path d="M0 72c30-12 52 4 74-4 26-9 48-10 76-2v18H0z" fill="#DBA97E"/>
    <circle cx="112" cy="24" r="6.7" fill="#DCA653"/>
    <rect x="46" y="26" width="2.5" height="38" fill="#A8562F"/>
    <path d="M48.5 27l22 7-22 7z" fill="#A8562F"/>
  </svg>
  if (stage === 'profile') return <svg {...common} aria-hidden="true">
    <rect width="150" height="84" fill="#F6E5D1"/>
    <circle cx="75" cy="42" r="35" fill="#EBC9A8"/>
    <rect x="54" y="26" width="63" height="52" rx="4" fill="#DBA97E"/>
    <rect x="50" y="22" width="63" height="53" rx="4" fill="#FFF9EF"/>
    <rect x="50" y="22" width="63" height="5" rx="3" fill="#A8562F"/>
    <rect x="58" y="36" width="48" height="2.5" rx="2" fill="#DBA97E"/>
    <rect x="58" y="45" width="39" height="2.5" rx="2" fill="#DBA97E"/>
    <rect x="58" y="54" width="30" height="2.5" rx="2" fill="#DBA97E"/>
  </svg>
  if (stage === 'plan') return <svg {...common} aria-hidden="true">
    <rect width="150" height="84" fill="#F6E5D1"/>
    <circle cx="112" cy="22" r="8.4" fill="#DCA653"/>
    <path d="M0 58c34-22 56-6 78-16 20-9 42-12 72-4v46H0z" fill="#EBC9A8"/>
    <path d="M0 70c38-14 58 6 84-2 24-7 42-8 66-2v18H0z" fill="#DBA97E"/>
    <circle cx="46" cy="52" r="2" fill="#A8562F"/>
    <circle cx="70" cy="45" r="2" fill="#A8562F"/>
    <circle cx="94" cy="48" r="2" fill="#A8562F"/>
  </svg>
  if (stage === 'write') return <svg {...common} aria-hidden="true">
    <rect width="150" height="84" fill="#F6E5D1"/>
    <path d="M0 66c40-8 62 6 88-2 20-6 40-6 62 0v20H0z" fill="#DBA97E"/>
    <rect x="40" y="16" width="70" height="46" rx="3" fill="#FFF9EF" transform="rotate(-3 75 39)"/>
    <rect x="48" y="30" width="30" height="2.5" rx="2" fill="#EBC9A8"/>
    <rect x="48" y="39" width="25.5" height="2.5" rx="2" fill="#EBC9A8"/>
    <rect x="48" y="48" width="21" height="2.5" rx="2" fill="#EBC9A8"/>
    <path d="M108 54l12-12 6 6-12 12-8 2z" fill="#A8562F"/>
  </svg>
  if (stage === 'funding') return <svg {...common} aria-hidden="true">
    <rect width="150" height="84" fill="#F6E5D1"/>
    <circle cx="48" cy="46" r="15" fill="#EBC9A8"/>
    <circle cx="78" cy="46" r="15" fill="#A8562F"/>
    <circle cx="108" cy="46" r="15" fill="#EBC9A8"/>
    <rect x="0" y="72" width="150" height="12" fill="#DBA97E"/>
    <circle cx="78" cy="46" r="9.24" fill="#DCA653"/>
  </svg>
  return <svg {...common} aria-hidden="true">
    <rect width="150" height="84" fill="#F6E5D1"/>
    <path d="M0 62c30-14 54-6 78-14 22-8 46-8 72-2v38H0z" fill="#EBC9A8"/>
    <path d="M48 62c0-16 12-26 27-26s27 10 27 26z" fill="#DBA97E"/>
    <rect x="70" y="26" width="15" height="38" fill="#FFF9EF"/>
    <path d="M64 27l13-11 13 11z" fill="#A8562F"/>
  </svg>
}
