type CompanionArtwork = 'portrait' | 'welcome' | 'working' | 'girl-01' | 'boy-01'

const artwork: Record<CompanionArtwork, string> = {
  portrait: 'girl-02-portrait',
  welcome: 'girl-02',
  working: 'girl-02-working',
  'girl-01': 'girl-01',
  'boy-01': 'boy-01',
}

// Decorative artwork: surrounding text and button labels identify the assistant.
export default function CompanionArt({variant = 'portrait', className = ''}: {
  variant?: CompanionArtwork
  className?: string
}) {
  return <span className={`companion-art companion-art-${variant} ${className}`} aria-hidden="true">
    <img src={`/avatars/${artwork[variant]}.png`} alt="" draggable={false}/>
  </span>
}
