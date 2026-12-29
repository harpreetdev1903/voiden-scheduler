import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import { cronFields, ended } from '../shared/cron.ts'
import { findLinkedFiles, findVariables } from '../shared/scan.ts'
import type { SavedRun, Schedule, ScheduleEnv } from '../shared/types.ts'
import type { Backend } from './backend.ts'
import type { JobConfig } from './runjob.ts'

/** Where scheduled runs get their programs from; resolved lazily (finding Node takes a second). */
export interface Runtime {
  node: string; path: string; runner: string; launcher: string
  /** The installed plugin's main file; a job removes itself once this is gone (plugin uninstalled). */
  plugin?: string
  /** The Voiden executable; a job removes itself once the app is deleted. */
  app?: string
}

export interface SaveInput {
  /** Set when editing; new schedules get slugify(name). */
  slug?: string
  name: string
  /** Run in this order */
  files: string[]
  projectPath: string
  cron: string
  /** Last day to run, YYYY-MM-DD (local); omit or null for no end */
  until?: string | null
  /** As returned by Voiden's env:load for the project */
  activeEnv: string | null
  activeProfile: string | null
  /** When editing: replace the saved environment with the active one. Otherwise it's kept. */
  useActiveEnv?: boolean
}

// Slugs end up in file paths (plists, run folders), so only these shapes are ever accepted.
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function slugify(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  if (!slug) throw new Error('Name needs at least one letter or number')
  return slug
}

/** Voiden's active environment → what the runner needs. An absolute activeEnv is a legacy .env file. */
export function scheduleEnv(activeEnv: string | null, activeProfile: string | null): ScheduleEnv {
  if (!activeEnv) return { profile: null, environment: null, envFile: null }
  if (isAbsolute(activeEnv)) return { profile: null, environment: null, envFile: activeEnv }
  const profile = activeProfile || 'default'
  if (!/^[a-z0-9][a-z0-9-]*$/.test(profile)) throw new Error(`Unexpected environment profile name: ${profile}`)
  return { profile, environment: activeEnv, envFile: null }
}

const envArgs = (env: ScheduleEnv) =>
  env.envFile ? ['--env', env.envFile]
    : env.environment ? ['--profile', env.profile ?? 'default', '--environment', env.environment]
      : []

function checkUntil(until: string | null | undefined): string | null {
  if (!until) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || Number.isNaN(new Date(until).getTime())) throw new Error('The end date must be YYYY-MM-DD')
  if (ended(until)) throw new Error(`The end date ${until} has already passed`)
  return until
}

function checkFiles(files: unknown): string[] {
  if (!Array.isArray(files) || !files.length || files.some(f => typeof f !== 'string' || !f)) throw new Error('Pick at least one file')
  if (new Set(files).size !== files.length) throw new Error('A file is picked more than once')
  return files
}

/** The .void files plus everything they link to, recursively, as project-relative paths → contents. */
function collectFiles(projectPath: string, files: string[]): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  const roots = new Set(files)
  const queue = [...files]
  while (queue.length) {
    const rel = normalize(queue.shift()!).replace(/\\/g, '/')
    if (out.has(rel)) continue
    if (rel.startsWith('..') || rel.startsWith('/')) throw new Error(`Linked file is outside the project: ${rel}`)
    const abs = join(projectPath, rel)
    if (!existsSync(abs)) throw new Error(roots.has(rel) ? `File not found: ${rel}` : `Linked file not found: ${rel}`)
    const buf = readFileSync(abs)
    out.set(rel, buf)
    queue.push(...findLinkedFiles(buf.toString('utf8')))
  }
  return out
}

export function createService({ dataDir, backend, runtime }: {
  dataDir: string
  backend: Backend
  runtime: () => Promise<Runtime>
}) {
  const storeFile = join(dataDir, 'schedules.json')
  const runsDir = join(dataDir, 'runs')
  const logsDir = join(dataDir, 'logs')
  const runDir = (slug: string) => join(runsDir, slug)
  /** What the launcher reads on each run; the system scheduler only knows its path. */
  const configFile = (slug: string) => join(dataDir, 'jobs', `${slug}.json`)

  // Older records had a single `file` and no `until`.
  const read = (): Schedule[] => {
    let raw: any[]
    try { raw = JSON.parse(readFileSync(storeFile, 'utf8')) } catch { return [] }
    return raw.map(({ file, ...s }) => ({ ...s, files: s.files ?? (file ? [file] : []), until: s.until ?? null }))
  }
  const write = (list: Schedule[]) => {
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(storeFile, JSON.stringify(list, null, 2))
  }
  /** The stored schedule; anything else (unknown name, path-like input) is refused before any file is touched. */
  const get = (slug: string) => {
    const s = typeof slug === 'string' && SLUG_RE.test(slug) ? read().find(s => s.slug === slug) : undefined
    if (!s) throw new Error(`No schedule named "${slug}"`)
    return s
  }
  const update = (slug: string, patch: Partial<Schedule>) => write(read().map(s => (s.slug === slug ? { ...s, ...patch } : s)))
  const notEnded = (s: Schedule) => {
    if (ended(s.until)) throw new Error(`This schedule ended on ${s.until}. Edit its end date to run it again.`)
    return s
  }

  /** Every file that defines the job: the launcher's config plus the scheduler's own. */
  async function filesFor(s: Schedule): Promise<Record<string, string>> {
    const rt = await runtime()
    const removal = backend.selfRemoval(s.slug)
    const config: JobConfig = {
      runDir: runDir(s.slug),
      cwd: s.projectPath,
      path: rt.path,
      command: [rt.node, rt.runner, 'run', ...s.files, ...envArgs(s.env), '--no-session', '--fail-on-error'],
      pluginFile: rt.plugin,
      appFile: rt.app,
      until: s.until ?? undefined,
      remove: { ...removal, files: [...removal.files, configFile(s.slug)] },
    }
    return {
      [configFile(s.slug)]: `${JSON.stringify(config, null, 2)}\n`,
      ...backend.files({ slug: s.slug, name: s.name, cron: s.cron, args: [rt.node, rt.launcher, configFile(s.slug)], log: join(logsDir, `${s.slug}.log`) }),
    }
  }

  /** Current contents of these files, or null if none exist. */
  const snapshot = (paths: string[]) => {
    const out = Object.fromEntries(paths.filter(p => existsSync(p)).map(p => [p, readFileSync(p, 'utf8')]))
    return Object.keys(out).length ? out : null
  }

  async function install(s: Schedule, files?: Record<string, string>) {
    mkdirSync(logsDir, { recursive: true })
    for (const [path, content] of Object.entries(files ?? (await filesFor(s)))) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content)
    }
    await backend.load(s.slug)
  }

  async function uninstall(slug: string) {
    await backend.unload(slug)
    rmSync(configFile(slug), { force: true })
  }

  return {
    runsDir,

    async save(input: SaveInput): Promise<Schedule> {
      const name = input.name.trim()
      const list = read()
      const previous = input.slug !== undefined ? get(input.slug) : undefined
      const slug = previous?.slug ?? slugify(name)
      if (!previous && list.some(s => s.slug === slug)) throw new Error(`A schedule named "${slug}" already exists`)
      cronFields(input.cron)
      const files = checkFiles(input.files)
      const until = checkUntil(input.until)
      collectFiles(input.projectPath, files)

      const schedule: Schedule = {
        slug,
        name,
        cron: input.cron,
        files,
        until,
        projectPath: input.projectPath,
        env: previous && !input.useActiveEnv ? previous.env : scheduleEnv(input.activeEnv, input.activeProfile),
        paused: previous?.paused ?? false,
      }
      // Install first, so a schedule the system refused is never listed as active. If that fails
      // while editing a live schedule, put its previous job back so it keeps running.
      if (!schedule.paused) {
        const files = await filesFor(schedule)
        const old = previous ? snapshot(Object.keys(files)) : null
        try {
          await install(schedule, files)
        } catch (e) {
          if (old) await install(previous!, old).catch(() => {})
          else await uninstall(slug)
          throw e
        }
      }
      write(previous ? list.map(s => (s.slug === slug ? schedule : s)) : [...list, schedule])
      return schedule
    },

    list: read,

    async remove(slug: string) {
      get(slug)
      await uninstall(slug)
      write(read().filter(s => s.slug !== slug))
      rmSync(runDir(slug), { recursive: true, force: true })
      rmSync(join(logsDir, `${slug}.log`), { force: true })
    },

    async pause(slug: string) {
      get(slug)
      await uninstall(slug)
      update(slug, { paused: true })
    },

    async resume(slug: string) {
      await install({ ...notEnded(get(slug)), paused: false })
      update(slug, { paused: false })
    },

    async runNow(slug: string) {
      if (notEnded(get(slug)).paused) throw new Error('Resume this schedule to run it')
      await backend.start(slug)
    },

    runs(slug: string): SavedRun[] {
      const dir = runDir(get(slug).slug)
      if (!existsSync(dir)) return []
      const out: SavedRun[] = []
      for (const f of readdirSync(dir).filter(f => /^\d+\.json$/.test(f))) {
        try { out.push(JSON.parse(readFileSync(join(dir, f), 'utf8'))) } catch {}
      }
      return out.sort((a, b) => Number(b.runId) - Number(a.runId))
    },

    /**
     * Make the system scheduler match schedules.json: rewrite jobs whose files changed (e.g. Node
     * moved), and remove Voiden jobs that no longer have a schedule. Run when Voiden starts.
     */
    async reconcile() {
      const active = read().filter(s => !s.paused && !ended(s.until))
      const keep = new Set(active.map(s => s.slug))
      for (const slug of backend.installed()) {
        if (SLUG_RE.test(slug) && !keep.has(slug)) await uninstall(slug)
      }
      for (const s of active) {
        const files = await filesFor(s)
        if (Object.entries(files).some(([p, c]) => !existsSync(p) || readFileSync(p, 'utf8') !== c)) await install(s, files)
      }
    },
  }
}

export type Service = ReturnType<typeof createService>

/** For the form: which files the run uses and whether each variable has a value (never the value). */
export async function inspectFile(projectPath: string, picked: string[], resolveVar: (name: string) => Promise<string | undefined>) {
  const files = collectFiles(projectPath, checkFiles(picked))
  const names = findVariables([...files.values()].map(b => b.toString('utf8')).join('\n'))
  const variables = []
  for (const name of names) {
    const value = await resolveVar(name)
    variables.push({ name, hasValue: value !== undefined && value !== '' })
  }
  return { files: [...files.keys()], variables }
}
