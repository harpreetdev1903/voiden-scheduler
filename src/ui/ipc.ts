import type { SavedRun, Schedule } from '../shared/types.ts'

declare global {
  interface Window {
    electron?: {
      ipc?: {
        invoke(channel: string, ...args: unknown[]): Promise<any>
        on(channel: string, listener: (event: unknown, ...args: any[]) => void): void
        removeListener(channel: string, listener: (event: unknown, ...args: any[]) => void): void
      }
      /** Voiden's own environment API (preload envApi). */
      env?: { load(): Promise<{ activeEnv: string | null; activeProfile: string | null }> }
    }
  }
}

const PREFIX = 'ext:voiden-scheduler:'

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const ipc = window.electron?.ipc
  if (!ipc) throw new Error('Voiden IPC is not available')
  const res = await ipc.invoke(PREFIX + channel, ...args)
  if (!res) throw new Error('The scheduler background service is not running. Restart Voiden.')
  if (!res.ok) throw new Error(res.error.message)
  return res.data as T
}

export interface ListedSchedule extends Schedule { projectOpen: boolean; projectMissing: boolean }

export interface SaveInput { slug?: string; name: string; files: string[]; cron: string; until: string | null; activeEnv: string | null; activeProfile: string | null; useActiveEnv?: boolean }

export const api = {
  status: () => call<{ supported: boolean; reason: string | null }>('setup:status'),
  list: () => call<ListedSchedule[]>('schedules:list'),
  inspect: (files: string[]) => call<{ files: string[]; variables: Array<{ name: string; hasValue: boolean }> }>('schedules:inspect', files),
  save: (input: SaveInput) => call<Schedule>('schedules:save', input),
  remove: (slug: string) => call<void>('schedules:delete', slug),
  pause: (slug: string) => call<void>('schedules:pause', slug),
  resume: (slug: string) => call<void>('schedules:resume', slug),
  runNow: (slug: string) => call<void>('schedules:runNow', slug),
  runs: (slug: string) => call<SavedRun[]>('runs:list', slug),
}

/** The active project's environment, as the Voiden toolbar shows it. */
export async function activeEnvironment(): Promise<{ activeEnv: string | null; activeProfile: string | null }> {
  const r = await window.electron?.env?.load()
  return { activeEnv: r?.activeEnv ?? null, activeProfile: r?.activeProfile ?? null }
}

/** Fires when a run starts or finishes, including runs the system scheduler started while Voiden was closed. */
export function onRunsChanged(cb: () => void): () => void {
  const ipc = window.electron?.ipc
  if (!ipc) return () => {}
  const listener = () => cb()
  ipc.on(PREFIX + 'runs:changed', listener)
  return () => ipc.removeListener(PREFIX + 'runs:changed', listener)
}

export const errorText = (e: unknown): string => (e as Error)?.message ?? String(e)
