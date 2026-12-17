export function localDay(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`
}

const beijing = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
})

// A supplied calendar date is already in the desired zone. Convert instants only.
export function calendarDay(when: Date | string, zone?: 'Asia/Shanghai' | null) {
  if (typeof when === 'string') return when
  return zone ? beijing.format(when) : localDay(when)
}
