import { useCallback, useEffect, useState } from 'react'
import { describeCron, ended } from '../shared/cron.ts'
import type { SavedRun, Schedule } from '../shared/types.ts'
import { getContext } from './context.ts'
import { api, errorText, onRunsChanged, type ListedSchedule } from './ipc.ts'
import { RunView } from './RunView.tsx'
import { ScheduleForm } from './ScheduleForm.tsx'
import { Button, ERROR, ErrorLine, Muted, WARN, ago } from './ui.tsx'

// The launcher stops a run after 15 minutes; a "running" record older than this was cut off
// (computer shut down or the process was killed) and will never finish.
const STALE_MS = 20 * 60_000
const filesLabel = (files: string[]) => (files.length > 1 ? `${files[0]} + ${files.length - 1} more` : files[0] ?? '')

function whenLabel(s: Schedule): string {
  if (ended(s.until)) return `Ended ${s.until}`
  if (s.paused) return 'Paused'
  return describeCron(s.cron) + (s.until ? ` · until ${s.until}` : '')
}

const interrupted = (r: SavedRun) => r.status === 'running' && Date.now() - new Date(r.startedAt).getTime() > STALE_MS

function runLabel(r: SavedRun): { text: string; failed: boolean } {
  if (interrupted(r)) return { text: 'Interrupted', failed: true }
  if (r.status === 'running') return { text: 'Running…', failed: false }
  const counts = r.result ? ` ${r.result.summary.passed}/${r.result.summary.total}` : ''
  return { text: `${r.conclusion === 'success' ? '✅' : '❌'}${counts}`, failed: r.conclusion !== 'success' }
}

export function SchedulerTab() {
  const [status, setStatus] = useState<{ supported: boolean; reason: string | null } | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => { api.status().then(setStatus).catch(e => setError(errorText(e))) }, [])

  if (error) return <div className="p-3"><ErrorLine error={error} /></div>
  if (!status) return <div className="p-3"><Muted>Loading…</Muted></div>
  if (!status.supported) return <div className="p-3"><Muted>{status.reason}</Muted></div>
  return <Schedules />
}

function Schedules() {
  const [items, setItems] = useState<ListedSchedule[] | null>(null)
  const [runs, setRuns] = useState<Record<string, SavedRun[]>>({})
  const [open, setOpen] = useState<string | null>(null)
  const [form, setForm] = useState<{ editing?: Schedule } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    try {
      const list = await api.list()
      const entries = await Promise.all(list.map(async s => [s.slug, await api.runs(s.slug)] as const))
      setItems(list)
      setRuns(Object.fromEntries(entries))
    } catch (e) {
      setError(errorText(e))
    }
  }, [])

  useEffect(() => { reload() }, [reload])
  useEffect(() => onRunsChanged(reload), [reload])
  // The project shown as "open" follows the window; re-check when the user comes back.
  useEffect(() => {
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [reload])

  async function act(fn: () => Promise<unknown>) {
    setBusy(true)
    setError(null)
    try {
      await fn()
      await reload()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  function viewRun(name: string, slug: string, run: SavedRun) {
    const ctx = getContext()
    ctx.addTab?.('main', { id: `voiden-scheduler-run-${slug}-${run.runId}`, title: `${name} · ${new Date(run.startedAt).toLocaleDateString()}`, component: () => <RunView name={name} run={run} /> })
  }

  if (form) return <ScheduleForm editing={form.editing} onDone={saved => { setForm(null); if (saved) reload() }} />

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border">
        <span className="text-xs text-comment truncate">Runs on this computer</span>
        <Button primary onClick={() => setForm({})}>+ New</Button>
      </div>
      <div className="flex-1 overflow-auto p-3 flex flex-col gap-2">
        <ErrorLine error={error} />
        {!items && <Muted>Loading schedules…</Muted>}
        {items?.length === 0 && <Muted>No schedules yet. Click “+ New” to schedule a .void file.</Muted>}
        {items?.map(s => {
          const list = runs[s.slug] ?? []
          const last = list[0] ? runLabel(list[0]) : null
          return (
            <div key={s.slug} className="flex flex-col gap-1 border-b border-border pb-2">
              <div className="flex items-center justify-between gap-2 cursor-pointer" onClick={() => setOpen(open === s.slug ? null : s.slug)}>
                <div className="flex flex-col">
                  <span className="text-sm font-medium truncate">{s.name}</span>
                  <span className="text-xs text-comment truncate" title={s.files.join('\n')}>{filesLabel(s.files)} · {whenLabel(s)}</span>
                </div>
                <span className="text-xs whitespace-pre-wrap" style={last?.failed ? ERROR : undefined}>
                  {last ? `${last.text} ${list[0].status === 'running' && !interrupted(list[0]) ? '' : ago(list[0].startedAt)}` : <span className="text-comment">No runs yet</span>}
                </span>
              </div>
              {s.projectMissing && <div className="text-xs" style={WARN}>Project folder not found: {s.projectPath}</div>}
              {open === s.slug && (
                <div className="flex flex-col gap-1">
                  <div className="flex gap-1">
                    <Button disabled={busy || s.paused || ended(s.until)} onClick={() => act(() => api.runNow(s.slug))}>Run now</Button>
                    <Button disabled={busy || !s.projectOpen} title={s.projectOpen ? undefined : 'Open the project this schedule came from to edit it'} onClick={() => setForm({ editing: s })}>Edit</Button>
                    {!ended(s.until) && <Button disabled={busy} onClick={() => act(() => (s.paused ? api.resume(s.slug) : api.pause(s.slug)))}>{s.paused ? 'Resume' : 'Pause'}</Button>}
                    <Button disabled={busy} onClick={() => { if (confirm(`Delete the "${s.name}" schedule and its run history?`)) act(() => api.remove(s.slug)) }}>Delete</Button>
                  </div>
                  {ended(s.until) && <Muted>This schedule ended. Edit it and pick a later end date (or clear it) to start it again.</Muted>}
                  {list.length === 0 && <Muted>No runs yet. Use Run now, or wait for the schedule.</Muted>}
                  {list.slice(0, 20).map(r => {
                    const l = runLabel(r)
                    return (
                      <div key={r.runId} className={`flex items-center justify-between text-xs px-2 py-1 rounded ${r.status === 'done' ? 'cursor-pointer hover:bg-hover' : ''}`}
                        onClick={() => { if (r.status === 'done') viewRun(s.name, s.slug, r) }}>
                        <span>{new Date(r.startedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                        <span style={l.failed ? ERROR : undefined}>{l.text}</span>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
      {!!items?.length && (
        <div className="px-3 py-2 border-t border-border">
          <Muted>Uninstalling this plugin or Voiden? Delete your schedules here first. If you forget, each one removes itself from your system the next time it's due.</Muted>
        </div>
      )}
    </div>
  )
}
