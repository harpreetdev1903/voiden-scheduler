import { execFile } from 'node:child_process'

/** What the system scheduler runs: `args` (node, launcher, job config) on the cron schedule. */
export interface Job {
  slug: string
  name: string
  args: string[]
  cron: string
  /** stdout/stderr of the launcher itself, for when it can't even start (not kept on Windows) */
  log: string
}

/** One system scheduler: launchd (macOS), systemd user timers (Linux), Task Scheduler (Windows). */
export interface Backend {
  /** The job's definition files, absolute path → content. Written before load(). */
  files(job: Job): Record<string, string>
  /** Slugs of the jobs this plugin created that have definition files. */
  installed(): string[]
  /** Register the job from its files, replacing an earlier version. */
  load(slug: string): Promise<void>
  /** Unregister the job and delete its files. */
  unload(slug: string): Promise<void>
  /** Start now; does nothing if it's already running. */
  start(slug: string): Promise<void>
  /** How a job removes itself with Voiden gone: commands run before and after its files are deleted. */
  selfRemoval(slug: string): { files: string[]; before: string[][]; after: string[][] }
}

export const LABEL_PREFIX = 'app.voiden.scheduler.'
export const label = (slug: string) => LABEL_PREFIX + slug

export type Exec = (bin: string, args: string[]) => Promise<void>

export const exec: Exec = (bin, args) =>
  new Promise((resolve, reject) =>
    execFile(bin, args, { timeout: 15_000, windowsHide: true }, (err, _out, stderr) =>
      err ? reject(new Error(stderr.trim() || err.message)) : resolve()))

export const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
