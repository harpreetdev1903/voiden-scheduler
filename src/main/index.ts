import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import launcherSource from 'virtual:run-job'
import { ended } from '../shared/cron.ts'
import { exec, type Backend } from './backend.ts'
import { launchd } from './launchd.ts'
import { systemd } from './systemd.ts'
import { taskScheduler } from './taskscheduler.ts'
import { createService, inspectFile, type Runtime, type SaveInput } from './service.ts'
import { ensureRunner, findNode } from './setup.ts'

interface Ctx {
  ipc: { handle(c: string, h: (event: unknown, ...args: any[]) => unknown): void; removeHandler(c: string): void; send(c: string, ...args: unknown[]): void }
  env: { replaceVariables(text: string, projectPath: string): Promise<string> }
  project: { getActive(event?: unknown): Promise<string | undefined> }
}

export default function voidenScheduler(ctx: Ctx) {
  const dataDir = join(app.getPath('userData'), 'voiden-scheduler')

  const backend: Backend | null =
    process.platform === 'darwin' ? launchd(join(homedir(), 'Library', 'LaunchAgents'), process.getuid?.() ?? 0)
      : process.platform === 'win32' ? taskScheduler(join(dataDir, 'tasks'))
        : process.platform === 'linux' ? systemd(join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd', 'user'))
          : null

  /** Why scheduling can't work here, or null when it can. */
  const unsupported: Promise<string | null> = (async () => {
    // Snap's sandbox can't reach the user's systemd or write unit files.
    if (process.env.SNAP) return "The Snap version of Voiden can't schedule runs. Install the .deb, .rpm or AppImage version to use schedules."
    if (!backend) return `Scheduling isn't available on ${process.platform}.`
    if (process.platform === 'linux') {
      try { await exec('systemctl', ['--user', 'show-environment']) } catch {
        return "Schedules need systemd's user services (systemctl --user), which aren't running on this system."
      }
    }
    return null
  })()

  // A stable path for launchd to call, outside the app bundle (which moves on update).
  function writeLauncher(): string {
    const file = join(dataDir, 'bin', 'run-job.cjs')
    if (!existsSync(file) || readFileSync(file, 'utf8') !== launcherSource) {
      mkdirSync(join(dataDir, 'bin'), { recursive: true })
      writeFileSync(file, launcherSource)
    }
    return file
  }

  let runtimeReady: Promise<Runtime> | null = null
  const runtime = () => (runtimeReady ??= (async () => {
    const node = await findNode()
    // __filename is this bundle's installed path; jobs check it to notice an uninstalled plugin.
    // An AppImage runs from a temporary mount; APPIMAGE is the file the user actually has.
    return { ...node, runner: await ensureRunner(join(dataDir, 'runner'), node), launcher: writeLauncher(), plugin: typeof __filename === 'string' ? __filename : undefined, app: process.env.APPIMAGE || app.getPath('exe') }
  })().catch(e => { runtimeReady = null; throw e }))

  // With no backend every channel refuses before reaching svc (see `supported`).
  const svc = createService({ dataDir, backend: backend!, runtime })

  async function activeProject(event: unknown): Promise<string> {
    const p = await ctx.project.getActive(event)
    if (!p) throw new Error('Open a project in Voiden first')
    return p
  }

  const resolver = (projectPath: string) => async (name: string) => {
    const raw = `{{${name}}}`
    const value = await ctx.env.replaceVariables(raw, projectPath)
    return value === raw ? undefined : value
  }

  const supported = <A extends any[]>(fn: (event: unknown, ...args: A) => unknown) => async (event: unknown, ...args: A) => {
    const reason = await unsupported
    if (reason) throw new Error(reason)
    return fn(event, ...args)
  }

  const channels: Record<string, (event: unknown, ...args: any[]) => unknown> = {
    'setup:status': async () => {
      const reason = await unsupported
      return { supported: !reason, reason }
    },
    'schedules:list': supported(async event => {
      const active = await ctx.project.getActive(event)
      return svc.list().map(s => ({ ...s, projectOpen: s.projectPath === active, projectMissing: !existsSync(s.projectPath) }))
    }),
    'schedules:inspect': supported(async (event, files: string[]) => {
      const projectPath = await activeProject(event)
      return inspectFile(projectPath, files, resolver(projectPath))
    }),
    'schedules:save': supported(async (event, input: Omit<SaveInput, 'projectPath'>) =>
      svc.save({ ...input, projectPath: await activeProject(event) })),
    'schedules:delete': supported((_e, slug: string) => svc.remove(slug)),
    'schedules:pause': supported((_e, slug: string) => svc.pause(slug)),
    'schedules:resume': supported((_e, slug: string) => svc.resume(slug)),
    'schedules:runNow': supported((_e, slug: string) => svc.runNow(slug)),
    'runs:list': supported((_e, slug: string) => svc.runs(slug)),
  }

  let watcher: FSWatcher | null = null
  let stopped = false

  function startWatching() {
    writeLauncher()
    // The launcher writes run files even with Voiden closed; tell the UI as they change.
    mkdirSync(svc.runsDir, { recursive: true })
    let pending: ReturnType<typeof setTimeout> | undefined
    watcher = watch(svc.runsDir, { recursive: true }, () => {
      clearTimeout(pending)
      pending = setTimeout(() => ctx.ipc.send('runs:changed'), 150)
    })

    if (svc.list().some(s => !s.paused)) {
      svc.reconcile().catch(e => console.error('[voiden-scheduler] could not sync schedules with the system scheduler:', (e as Error).message))
    }
  }

  return {
    onload() {
      for (const [name, fn] of Object.entries(channels)) {
        ctx.ipc.handle(name, async (event, ...args) => {
          try {
            return { ok: true, data: (await fn(event, ...args)) ?? null }
          } catch (e) {
            return { ok: false, error: { message: (e as Error).message } }
          }
        })
      }
      // The Linux check runs a command, so start once it's done (unless unloaded meanwhile).
      return unsupported.then(reason => { if (!reason && !stopped) startWatching() })
    },
    /**
     * Voiden asks this before the plugin is removed or disabled. Active schedules live in the
     * system scheduler and keep running without the plugin, so they must be deleted or paused first.
     */
    getActiveRemovalBlockers() {
      const count = svc.list().filter(s => !s.paused && !ended(s.until)).length
      return count > 0 ? { count, label: count === 1 ? 'scheduled API' : 'scheduled APIs' } : null
    },
    onunload() {
      stopped = true
      watcher?.close()
      watcher = null
      for (const name of Object.keys(channels)) ctx.ipc.removeHandler(name)
    },
  }
}
