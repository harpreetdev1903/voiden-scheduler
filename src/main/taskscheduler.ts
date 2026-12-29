import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cronFields } from '../shared/cron.ts'
import { exec, xml, type Backend, type Exec, type Job } from './backend.ts'

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const MAX_TRIGGERS = 48 // Task Scheduler's limit per task
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
const pad = (n: number) => String(n).padStart(2, '0')
const duration = (min: number) => `PT${Math.floor(min / 60) ? `${Math.floor(min / 60)}H` : ''}${min % 60 ? `${min % 60}M` : ''}`

/**
 * cron → CalendarTriggers. Evenly spaced times of day (every N minutes/hours, 8:00–9:30 every 30
 * minutes, …) become one trigger that repeats; other sets get one trigger per time.
 */
export function buildTriggers(cron: string, today = new Date()): string {
  const [min, hour, day, month, weekday] = cronFields(cron)
  const times = (hour ?? range(0, 23)).flatMap(h => (min ?? range(0, 59)).map(m => h * 60 + m))
  const step = times.length > 1 ? times[1] - times[0] : 0
  const even = times.every((t, i) => i === 0 || t - times[i - 1] === step)
  const starts = even ? [times[0]] : times
  if (starts.length > MAX_TRIGGERS) throw new Error('This schedule has too many run times for Windows; simplify it')

  const repeat = even && step
    ? `<Repetition><Interval>${duration(step)}</Interval><Duration>${duration(times.at(-1)! - times[0] + 1)}</Duration><StopAtDurationEnd>true</StopAtDurationEnd></Repetition>`
    : ''
  const days = (weekday ?? []).map(d => `<${DAYS[d]} />`).join('')
  const months = `<Months>${(month ?? range(1, 12)).map(m => `<${MONTHS[m - 1]} />`).join('')}</Months>`
  const schedule = weekday && month
    ? `<ScheduleByMonthDayOfWeek><Weeks><Week>1</Week><Week>2</Week><Week>3</Week><Week>4</Week><Week>Last</Week></Weeks><DaysOfWeek>${days}</DaysOfWeek>${months}</ScheduleByMonthDayOfWeek>`
    : weekday
      ? `<ScheduleByWeek><WeeksInterval>1</WeeksInterval><DaysOfWeek>${days}</DaysOfWeek></ScheduleByWeek>`
      : day || month
        ? `<ScheduleByMonth><DaysOfMonth>${(day ?? range(1, 31)).map(d => `<Day>${d}</Day>`).join('')}</DaysOfMonth>${months}</ScheduleByMonth>`
        : '<ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay>'

  const date = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`
  return starts
    .map(t => `<CalendarTrigger><StartBoundary>${date}T${pad(Math.floor(t / 60))}:${pad(t % 60)}:00</StartBoundary>${repeat}${schedule}</CalendarTrigger>`)
    .join('\n    ')
}

/** Windows command-line quoting for paths (which can't contain `"`). */
function quote(arg: string): string {
  if (arg.includes('"') || arg.endsWith('\\')) throw new Error(`Can't pass this path to Task Scheduler: ${arg}`)
  return `"${arg}"`
}

/**
 * A per-user task that runs only while the user is logged in (no stored password), never runs two
 * copies at once, and catches up once on a run missed while the PC was asleep or off.
 */
export function buildTask(job: Job, today?: Date): string {
  const [command, ...args] = job.args
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>${xml(`Voiden schedule: ${job.name}`)}</Description></RegistrationInfo>
  <Triggers>
    ${buildTriggers(job.cron, today)}
  </Triggers>
  <Principals><Principal id="Author"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT1H</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec><Command>${xml(quote(command))}</Command><Arguments>${xml(args.map(quote).join(' '))}</Arguments></Exec>
  </Actions>
</Task>
`
}

/** Jobs are tasks in the "Voiden Scheduler" folder of Task Scheduler; their XML is kept in tasksDir. */
export function taskScheduler(tasksDir: string, run: Exec = exec): Backend {
  const task = (slug: string) => `\\Voiden Scheduler\\${slug}`
  const file = (slug: string) => join(tasksDir, `${slug}.xml`)
  return {
    // Task Scheduler keeps no log for us; the launcher records its own errors in the run file.
    files: job => ({ [file(job.slug)]: buildTask(job) }),
    installed: () => (existsSync(tasksDir) ? readdirSync(tasksDir) : [])
      .filter(f => /^[a-z0-9-]+\.xml$/.test(f))
      .map(f => f.slice(0, -'.xml'.length)),
    async load(slug) {
      // schtasks only reads task XML reliably as UTF-16 with a BOM.
      const utf16 = join(tasksDir, `${slug}.utf16.tmp`)
      writeFileSync(utf16, `﻿${readFileSync(file(slug), 'utf8')}`, 'utf16le')
      try {
        await run('schtasks', ['/Create', '/TN', task(slug), '/XML', utf16, '/F'])
      } finally {
        rmSync(utf16, { force: true })
      }
    },
    async unload(slug) {
      await run('schtasks', ['/Delete', '/TN', task(slug), '/F']).catch(() => {})
      rmSync(file(slug), { force: true })
    },
    start: slug => run('schtasks', ['/Run', '/TN', task(slug)]),
    selfRemoval: slug => ({ files: [file(slug)], before: [], after: [['schtasks', '/Delete', '/TN', task(slug), '/F']] }),
  }
}
