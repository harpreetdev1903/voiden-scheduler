import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { calendarIntervals } from '../shared/cron.ts'
import { LABEL_PREFIX, exec, label, xml, type Backend, type Exec, type Job } from './backend.ts'

const str = (s: string) => `<string>${xml(s)}</string>`

/** A per-user LaunchAgent. launchd never starts a second copy while one is running. */
export function buildPlist(job: Job): string {
  const intervals = calendarIntervals(job.cron)
    .map(i => `<dict>${Object.entries(i).map(([k, v]) => `<key>${k}</key><integer>${v}</integer>`).join('')}</dict>`)
    .join('\n    ')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${str(label(job.slug))}
  <key>ProgramArguments</key>
  <array>
    ${job.args.map(str).join('\n    ')}
  </array>
  <key>StartCalendarInterval</key>
  <array>
    ${intervals}
  </array>
  <key>StandardOutPath</key>${str(job.log)}
  <key>StandardErrorPath</key>${str(job.log)}
</dict>
</plist>
`
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const LAUNCHCTL = '/bin/launchctl'

/** Jobs are plists in ~/Library/LaunchAgents, loaded into the user's GUI session. */
export function launchd(agentsDir: string, uid: number, run: Exec = exec): Backend {
  const domain = `gui/${uid}`
  const plist = (slug: string) => join(agentsDir, `${label(slug)}.plist`)
  return {
    files: job => ({ [plist(job.slug)]: buildPlist(job) }),
    installed: () => (existsSync(agentsDir) ? readdirSync(agentsDir) : [])
      .filter(f => f.startsWith(LABEL_PREFIX) && f.endsWith('.plist'))
      .map(f => f.slice(LABEL_PREFIX.length, -'.plist'.length)),
    async load(slug) {
      await run(LAUNCHCTL, ['bootout', `${domain}/${label(slug)}`]).catch(() => {})
      // bootout returns before launchd has finished removing the job; bootstrap then
      // fails with "5: Input/output error" for a moment.
      for (let attempt = 0; ; attempt++) {
        try {
          return await run(LAUNCHCTL, ['bootstrap', domain, plist(slug)])
        } catch (e) {
          if (attempt >= 4) throw e
          await sleep(250)
        }
      }
    },
    async unload(slug) {
      await run(LAUNCHCTL, ['bootout', `${domain}/${label(slug)}`]).catch(() => {})
      rmSync(plist(slug), { force: true })
    },
    start: slug => run(LAUNCHCTL, ['kickstart', `${domain}/${label(slug)}`]),
    // Delete the plist first so the job can't come back at login; bootout then ends the launcher.
    selfRemoval: slug => ({ files: [plist(slug)], before: [], after: [[LAUNCHCTL, 'bootout', `${domain}/${label(slug)}`]] }),
  }
}
