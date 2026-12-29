// Schedules are cron expressions in the user's local time; launchd runs them in local time too,
// so daylight-saving changes need no handling here.

export type When =
  | { kind: 'minutes'; every: number }
  | { kind: 'hours'; every: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; days: number[]; time: string }
  | { kind: 'cron'; expr: string }

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const pad = (n: number) => String(n).padStart(2, '0')

/** Steps that divide an hour evenly, so runs stay evenly spaced across the hour boundary. */
export const MINUTE_STEPS = [1, 2, 5, 10, 15, 20, 30]

export const to24h = (hour: number, minute: number, ampm: 'AM' | 'PM') =>
  `${pad((hour % 12) + (ampm === 'PM' ? 12 : 0))}:${pad(minute)}`

export function from24h(time: string): { hour: number; minute: number; ampm: 'AM' | 'PM' } {
  const [h, m] = parseTime(time)
  return { hour: h % 12 || 12, minute: m, ampm: h < 12 ? 'AM' : 'PM' }
}

const clock = (h: number, m: number) => { const t = from24h(`${pad(h)}:${pad(m)}`); return `${t.hour}:${pad(t.minute)} ${t.ampm}` }

/** True once the whole `until` day (YYYY-MM-DD, local) is over. */
export function ended(until: string | null | undefined, now = new Date()): boolean {
  if (!until) return false
  const [y, mo, d] = until.split('-').map(Number)
  return now.getTime() >= new Date(y, mo - 1, d + 1).getTime()
}

function parseTime(time: string): [number, number] {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time)
  if (!m || +m[1] > 23 || +m[2] > 59) throw new Error(`Invalid time: ${time}`)
  return [+m[1], +m[2]]
}

export function toCron(when: When): string {
  switch (when.kind) {
    case 'cron': {
      const expr = when.expr.trim().replace(/\s+/g, ' ')
      calendarIntervals(expr)
      return expr
    }
    case 'minutes':
      if (!MINUTE_STEPS.includes(when.every)) throw new Error('Every 1, 2, 5, 10, 15, 20 or 30 minutes')
      return when.every === 1 ? '* * * * *' : `*/${when.every} * * * *`
    case 'hours':
      if (!Number.isInteger(when.every) || when.every < 1 || when.every > 23) throw new Error('Every 1–23 hours')
      return `0 */${when.every} * * *`
    case 'daily':
    case 'weekly': {
      const [h, m] = parseTime(when.time)
      if (when.kind === 'daily') return `${m} ${h} * * *`
      if (!when.days.length) throw new Error('Pick at least one day')
      return `${m} ${h} * * ${[...new Set(when.days)].sort((a, b) => a - b).join(',')}`
    }
  }
}

/** Human label for the shapes toCron produces; anything else is returned as-is. */
export function describeCron(expr: string): string {
  if (expr === '* * * * *') return 'Every minute'
  const minutes = /^\*\/(\d+) \* \* \* \*$/.exec(expr)
  if (minutes) return `Every ${minutes[1]} minutes`
  const hours = /^0 \*\/(\d+) \* \* \*$/.exec(expr)
  if (hours) return hours[1] === '1' ? 'Every hour' : `Every ${hours[1]} hours`
  const m = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-6](?:,[0-6])*)$/.exec(expr)
  if (!m) return expr
  const time = clock(+m[2], +m[1])
  if (m[3] === '*') return `Daily ${time}`
  return `${m[3].split(',').map(d => DAY_NAMES[+d]).join(', ')} ${time}`
}

/** The form choice that produces `expr`; anything toCron wouldn't produce stays custom cron. */
export function whenFromCron(expr: string): When {
  if (expr === '* * * * *') return { kind: 'minutes', every: 1 }
  const min = /^\*\/(\d+) \* \* \* \*$/.exec(expr)
  if (min && MINUTE_STEPS.includes(+min[1])) return { kind: 'minutes', every: +min[1] }
  const hrs = /^0 \*\/(\d+) \* \* \*$/.exec(expr)
  if (hrs && +hrs[1] >= 1 && +hrs[1] <= 23) return { kind: 'hours', every: +hrs[1] }
  const m = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-6](?:,[0-6])*)$/.exec(expr)
  if (m && +m[1] <= 59 && +m[2] <= 23) {
    const time = `${pad(+m[2])}:${pad(+m[1])}`
    return m[3] === '*' ? { kind: 'daily', time } : { kind: 'weekly', days: m[3].split(',').map(Number), time }
  }
  return { kind: 'cron', expr }
}

/** One launchd StartCalendarInterval entry; a missing key means "every". */
export type CalendarInterval = Partial<Record<'Minute' | 'Hour' | 'Day' | 'Month' | 'Weekday', number>>

const FIELDS = [['Minute', 0, 59], ['Hour', 0, 23], ['Day', 1, 31], ['Month', 1, 12], ['Weekday', 0, 7]] as const
const MAX_INTERVALS = 500

/** Values of one cron field, or null for a bare `*`. Supports lists, ranges and steps. */
function expand(field: string, name: string, min: number, max: number): number[] | null {
  if (field === '*') return null
  const out = new Set<number>()
  for (const part of field.split(',')) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part)
    if (!m) throw new Error(`Can't read the ${name.toLowerCase()} field: ${field}`)
    const from = m[1] === '*' ? min : +m[2]
    const to = m[1] === '*' ? max : m[3] !== undefined ? +m[3] : m[4] !== undefined ? max : from
    const step = m[4] !== undefined ? +m[4] : 1
    if (from < min || to > max || from > to || step < 1) throw new Error(`The ${name.toLowerCase()} field is out of range: ${field}`)
    for (let v = from; v <= to; v += step) out.add(v)
  }
  return [...out].sort((a, b) => a - b)
}

/** The values of each field (Minute, Hour, Day, Month, Weekday 0–6); null = every. */
export function cronFields(expr: string): (number[] | null)[] {
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5) throw new Error('A cron expression has 5 fields')
  const lists = parts.map((p, i) => expand(p, FIELDS[i][0], FIELDS[i][1], FIELDS[i][2]))
  // cron ORs day-of-month with weekday; launchd and Task Scheduler can't, so ask for one or the other.
  if (lists[2] && lists[4]) throw new Error('Use a day of the month or a weekday, not both')
  if (lists[4]) lists[4] = [...new Set(lists[4].map(d => d % 7))].sort((a, b) => a - b)
  return lists
}

/** 5-field cron → launchd calendar entries (every combination of the listed values). */
export function calendarIntervals(expr: string): CalendarInterval[] {
  const lists = cronFields(expr)
  let out: CalendarInterval[] = [{}]
  lists.forEach((values, i) => {
    if (!values) return
    out = out.flatMap(entry => values.map(v => ({ ...entry, [FIELDS[i][0]]: v })))
    if (out.length > MAX_INTERVALS) throw new Error('This schedule has too many run times; simplify it')
  })
  return out
}
