import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { cronFields } from '../shared/cron.ts'
import { LABEL_PREFIX, exec, label, type Backend, type Exec, type Job } from './backend.ts'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** cron → one systemd OnCalendar value, e.g. "Mon,Fri *-*-* 9:0,30:00". */
export function onCalendar(cron: string): string {
  const [min, hour, day, month, weekday] = cronFields(cron)
  const list = (v: number[] | null) => (v ? v.join(',') : '*')
  return `${weekday ? `${weekday.map(d => DAYS[d]).join(',')} ` : ''}*-${list(month)}-${list(day)} ${list(hour)}:${list(min)}:00`
}

/** A unit-file value: one line, with systemd's % specifiers escaped. */
function value(s: string): string {
  if (/[\r\n]/.test(s)) throw new Error(`Line breaks aren't allowed here: ${JSON.stringify(s)}`)
  return s.replace(/%/g, '%%')
}
/** One ExecStart word, quoted so spaces, quotes and $ reach the program unchanged. */
const word = (s: string) => `"${value(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '$$$$')}"`

export function buildUnits(job: Job): { service: string; timer: string } {
  const description = `Description=Voiden schedule: ${value(job.name)}`
  return {
    // oneshot: the timer won't start it again while a run is still going.
    service: `[Unit]
${description}

[Service]
Type=oneshot
ExecStart=${job.args.map(word).join(' ')}
StandardOutput=append:${value(job.log)}
StandardError=append:${value(job.log)}
`,
    // Persistent: a run missed while asleep or shut down happens once at the next chance.
    timer: `[Unit]
${description}

[Timer]
OnCalendar=${onCalendar(job.cron)}
Persistent=true
AccuracySec=1s

[Install]
WantedBy=timers.target
`,
  }
}

/** Jobs are a .service + .timer pair in ~/.config/systemd/user, run by the user's systemd. */
export function systemd(unitDir: string, run: Exec = exec): Backend {
  const unit = (slug: string, kind: 'service' | 'timer') => `${label(slug)}.${kind}`
  const paths = (slug: string) => [join(unitDir, unit(slug, 'service')), join(unitDir, unit(slug, 'timer'))]
  const ctl = (...args: string[]) => run('systemctl', ['--user', ...args])
  return {
    files(job) {
      const { service, timer } = buildUnits(job)
      const [s, t] = paths(job.slug)
      return { [s]: service, [t]: timer }
    },
    installed: () => (existsSync(unitDir) ? readdirSync(unitDir) : [])
      .filter(f => f.startsWith(LABEL_PREFIX) && f.endsWith('.timer'))
      .map(f => f.slice(LABEL_PREFIX.length, -'.timer'.length)),
    async load(slug) {
      await ctl('daemon-reload')
      await ctl('enable', unit(slug, 'timer'))
      // restart, not start, so an edited OnCalendar applies to an already-running timer
      await ctl('restart', unit(slug, 'timer'))
    },
    async unload(slug) {
      await ctl('disable', '--now', unit(slug, 'timer')).catch(() => {})
      await ctl('stop', unit(slug, 'service')).catch(() => {})
      for (const p of paths(slug)) rmSync(p, { force: true })
      await ctl('daemon-reload').catch(() => {})
    },
    start: slug => ctl('start', '--no-block', unit(slug, 'service')),
    // The launcher is the running service, so only the timer is stopped.
    selfRemoval: slug => ({
      files: paths(slug),
      before: [['systemctl', '--user', 'disable', '--now', unit(slug, 'timer')]],
      after: [['systemctl', '--user', 'daemon-reload']],
    }),
  }
}
