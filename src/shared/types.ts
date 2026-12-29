/** Which Voiden environment a schedule runs with, captured from the project when it was saved. */
export interface ScheduleEnv {
  /** Env profile (`.voiden/env-<profile>-*.yaml`); 'default' for env-public/private.yaml */
  profile: string | null
  /** Environment inside the profile, e.g. "staging" or "staging.eu"; null = no environment */
  environment: string | null
  /** Legacy `.env` file (absolute path), used instead of a profile */
  envFile: string | null
}

export interface Schedule {
  slug: string
  name: string
  /** cron expression, local time */
  cron: string
  /** .void files relative to projectPath, run in this order. Run in place, so edits apply to the next run. */
  files: string[]
  /** Last day it runs (YYYY-MM-DD, local); null = no end */
  until: string | null
  /** Absolute path of the Voiden project the file is in */
  projectPath: string
  env: ScheduleEnv
  paused: boolean
}

export interface SavedRun {
  /** Date.now() when the run started, as a string; also the file name */
  runId: string
  startedAt: string
  finishedAt?: string
  status: 'running' | 'done'
  conclusion: 'success' | 'failure' | null
  /** Why there is no result: the runner crashed, timed out, or could not start */
  error?: string
  result: RunnerReport | null
}

/** Shape of `voiden-runner --output-json`. */
export interface RunnerReport {
  schemaVersion?: number
  summary: { total: number; passed: number; failed: number; totalDurationMs?: number }
  requests: Array<{ file: string; success: boolean; [key: string]: unknown }>
}
