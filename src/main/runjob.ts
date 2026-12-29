// The program the system scheduler starts for each run (built to its own file, written to
// <userData>/voiden-scheduler/bin/run-job.cjs). Plain Node, no Electron: Voiden may be closed.
//
//   node run-job.cjs <job config .json>
//
// Writes <runDir>/<runId>.json as "running", runs the command with --output-json added,
// then rewrites the file with the result. Voiden watches runDir to show runs live.
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ended } from '../shared/cron.ts'
import type { RunnerReport, SavedRun } from '../shared/types.ts'

const TIMEOUT_MS = 15 * 60_000
const KEEP_RUNS = 200
const OUTPUT_TAIL = 4000

// Write-then-rename so Voiden never reads a half-written file.
function save(file: string, run: SavedRun) {
  writeFileSync(`${file}.tmp`, JSON.stringify(run))
  renameSync(`${file}.tmp`, file)
}

function prune(runDir: string) {
  const runs = readdirSync(runDir).filter(f => /^\d+\.json$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b))
  for (const f of runs.slice(0, Math.max(0, runs.length - KEEP_RUNS))) rmSync(join(runDir, f), { force: true })
}

/** <userData>/voiden-scheduler/jobs/<slug>.json, written by the service. */
export interface JobConfig {
  runDir: string
  /** The project; the runner resolves the .void files from here */
  cwd: string
  /** PATH from the user's login shell; schedulers otherwise start jobs with a bare one */
  path?: string
  command: string[]
  /** The installed plugin's main file and the Voiden executable; the job removes itself once either is gone */
  pluginFile?: string
  appFile?: string
  /** Last day to run (YYYY-MM-DD) */
  until?: string
  /** How to unregister this job: commands run before and after deleting its files */
  remove: { files: string[]; before: string[][]; after: string[][] }
}

export function runJob(runDir: string, command: string, args: string[], { timeoutMs = TIMEOUT_MS, cwd }: { timeoutMs?: number; cwd?: string } = {}): Promise<SavedRun> {
  mkdirSync(runDir, { recursive: true })
  const runId = String(Date.now())
  const file = join(runDir, `${runId}.json`)
  const report = join(runDir, `${runId}.report`)
  const run: SavedRun = { runId, startedAt: new Date().toISOString(), status: 'running', conclusion: null, result: null }
  save(file, run)

  return new Promise(resolve => {
    let output = ''
    const keep = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-OUTPUT_TAIL) }
    const child = spawn(command, [...args, '--output-json', report], { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM') }, timeoutMs)

    let finished = false
    // A command that can't start emits 'error' and then 'close'; record it once.
    const finish = (code: number | null, startError?: Error) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      let result: RunnerReport | null = null
      try { result = JSON.parse(readFileSync(report, 'utf8')) } catch {}
      rmSync(report, { force: true })
      const passed = code === 0 && !!result && result.summary.failed === 0
      const error = timedOut
        ? `Stopped after ${Math.round(timeoutMs / 60_000)} minutes`
        : startError
          ? `Could not start the runner: ${startError.message}`
          : result ? undefined : output.replace(/\x1b\[[0-9;]*m/g, '').trim() || `Runner exited with code ${code}`
      Object.assign(run, { status: 'done', finishedAt: new Date().toISOString(), conclusion: passed ? 'success' : 'failure', result, ...(error ? { error } : {}) })
      save(file, run)
      prune(runDir)
      resolve(run)
    }
    child.on('error', e => finish(null, e))
    child.on('close', code => finish(code))
  })
}

type Exec = (argv: string[]) => Promise<void>
// Errors are ignored: removal is best effort, and the job must not run either way.
const execIgnore: Exec = ([bin, ...args]) =>
  new Promise(resolve => execFile(bin, args, { timeout: 15_000, windowsHide: true }, () => resolve()))

/**
 * Remove the job instead of running when the plugin that created it or Voiden is gone, or its
 * `until` date has passed. On macOS the last command (bootout) ends this process.
 */
export async function orphaned(
  job: Pick<JobConfig, 'pluginFile' | 'appFile' | 'until' | 'remove'>,
  exec: Exec = execIgnore,
  exists: (p: string) => boolean = existsSync,
  now = new Date(),
): Promise<boolean> {
  // The plugin's files live in Voiden's data folder, which survives deleting the app itself,
  // so check both: the plugin was uninstalled, or Voiden was.
  const gone = (!!job.pluginFile && !exists(job.pluginFile)) || (!!job.appFile && !exists(job.appFile))
  if (!gone && !ended(job.until, now)) return false
  for (const argv of job.remove.before) await exec(argv)
  for (const f of job.remove.files) rmSync(f, { force: true })
  for (const argv of job.remove.after) await exec(argv)
  return true
}

// Entry point when the scheduler runs the built file (the bundle is CJS; tests import runJob instead).
if (typeof require !== 'undefined' && require.main === module) {
  const file = process.argv[2]
  let job: JobConfig
  try {
    job = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    console.error(`run-job: can't read job config ${file}: ${(e as Error).message}`)
    process.exit(2)
  }
  if (job.path) process.env.PATH = job.path
  orphaned(job)
    .then(gone => (gone ? process.exit(0) : runJob(job.runDir, job.command[0], job.command.slice(1), { cwd: job.cwd }).then(r => process.exit(r.conclusion === 'success' ? 0 : 1))))
}
