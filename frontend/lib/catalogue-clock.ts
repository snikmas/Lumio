import type * as responses from './response-schemas'

export type CatalogueDate = responses.ResponseOf<typeof responses.SourcedDeadlineSchema> & {date: string}

export type SourceDate = Pick<CatalogueDate, 'date' | 'time' | 'timezone' | 'phase'>

// Keep offset abbreviations consistent with source_dates.py, including in summer.
const fixedMinutes = new Map([['CET', 60], ['CEST', 120], ['EST', -300], ['EDT', -240]])

function sourceClock(zone: string) {
  const offset = zone.match(/^(?:GMT|UTC)?([+-])([01]\d|2[0-3]):([0-5]\d)$/)
  const minutes = offset ? (offset[1] === '+' ? 1 : -1) * (Number(offset[2]) * 60 + Number(offset[3]))
    : fixedMinutes.get(zone)
  if (minutes !== undefined) return (instant: number) => instant + minutes * 60_000
  try {
    const formatter = new Intl.DateTimeFormat('sv-SE', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
    return (instant: number) => {
      const parts = Object.fromEntries(formatter.formatToParts(instant).map(({type, value}) => [type, Number(value)]))
      return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, instant % 1000)
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    return null
  }
}

export function sourceCalendarDay(event: SourceDate, when: Date | string) {
  if (typeof when === 'string') return when
  const localTime = event.timezone ? sourceClock(event.timezone)?.(when.valueOf()) : undefined
  return localTime === undefined ? null : new Date(localTime).toISOString().slice(0, 10)
}

export function catalogueDay(event: SourceDate, when: Date | string) {
  if (typeof when === 'string') return when
  // Match the reminder service. Without a published zone, the source day
  // can still be current until midnight in UTC−12.
  return sourceCalendarDay(event, when) ?? new Date(when.valueOf() - 12 * 3_600_000).toISOString().slice(0, 10)
}

function boundary(event: SourceDate) {
  if (!event.timezone || !event.time) return null
  const clock = sourceClock(event.timezone)
  const local = Date.parse(event.date + 'T' + event.time + 'Z')
  if (!clock || !Number.isFinite(local)) return null
  // Around an offset change a wall time can be repeated or skipped. Require
  // one unambiguous instant before using the clock to expire a listing.
  const possible = new Set<number>()
  for (const sample of [local - 86_400_000, local, local + 86_400_000]) {
    const instant = local - (clock(sample) - sample)
    if (clock(instant) === local) possible.add(instant)
  }
  if (possible.size !== 1) return null
  const [instant] = possible
  const minutePrecision = /^\d\d:\d\d(?::00(?:\.0+)?)?$/.test(event.time)
  return instant + (minutePrecision && event.phase !== 'opening' ? 60_000 : 0)
}

export function cataloguePassed(event: SourceDate, when: Date | string) {
  if (typeof when !== 'string') {
    const cutoff = boundary(event)
    if (cutoff !== null) return when.valueOf() >= cutoff
  }
  return event.date < catalogueDay(event, when)
}

export function compareCatalogueDates(left: SourceDate, right: SourceDate) {
  const a = boundary(left)
  const b = boundary(right)
  return a !== null && b !== null ? a - b : left.date.localeCompare(right.date)
}
