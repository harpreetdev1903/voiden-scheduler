import { useEffect, useMemo, useState } from 'react'
import { MINUTE_STEPS, describeCron, from24h, to24h, toCron, whenFromCron, type When } from '../shared/cron.ts'
import type { Schedule } from '../shared/types.ts'
import { getContext } from './context.ts'
import { activeEnvironment, api, errorText } from './ipc.ts'
import { Button, ErrorLine, Muted, WARN } from './ui.tsx'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const HOURS_12 = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
const MINUTES = Array.from({ length: 12 }, (_, i) => i * 5)
const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12]
type Kind = When['kind']

async function projectVoidFiles(): Promise<string[]> {
  const ctx = getContext()
  const root = (await ctx.project.getActiveProject()) ?? ''
  const files = await ctx.project.getVoidFiles()
  return files
    .map(f => (typeof f === 'string' ? f : (f as any).source ?? (f as any).path ?? ''))
    .filter(Boolean)
    .map(p => (root && p.startsWith(root) ? p.slice(root.length).replace(/^[\\/]+/, '') : p).replace(/\\/g, '/'))
    .sort()
}

const envLabel = (activeEnv: string | null) =>
  !activeEnv ? 'No environment' : activeEnv.startsWith('/') ? activeEnv.split('/').pop()! : activeEnv

const savedEnvLabel = (env: Schedule['env']) =>
  env.envFile ? env.envFile.split('/').pop()! : env.environment ?? 'No environment'

const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function ScheduleForm({ editing, onDone }: { editing?: Schedule; onDone: (saved: boolean) => void }) {
  const initial = editing ? whenFromCron(editing.cron) : ({ kind: 'daily', time: '09:00' } as When)
  const initialTime = 'time' in initial ? initial.time : '09:00'

  const [name, setName] = useState(editing?.name ?? '')
  const [picked, setPicked] = useState<string[]>(editing?.files ?? [])
  const [allFiles, setAllFiles] = useState<string[]>([])
  const [filter, setFilter] = useState('')
  const [kind, setKind] = useState<Kind>(initial.kind)
  const [minutesEvery, setMinutesEvery] = useState(initial.kind === 'minutes' ? initial.every : 15)
  const [hoursEvery, setHoursEvery] = useState(initial.kind === 'hours' ? initial.every : 6)
  const [time, setTime] = useState(from24h(initialTime))
  const [days, setDays] = useState<number[]>(initial.kind === 'weekly' ? initial.days : [1])
  const [expr, setExpr] = useState(initial.kind === 'cron' ? initial.expr : editing?.cron ?? '0 9 * * *')
  const [until, setUntil] = useState(editing?.until ?? '')
  const [env, setEnv] = useState<Awaited<ReturnType<typeof activeEnvironment>> | null>(null)
  const [inspect, setInspect] = useState<Awaited<ReturnType<typeof api.inspect>> | null>(null)
  const [inspectError, setInspectError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // Editing keeps the environment the schedule was saved with; switching is explicit.
  const [useActiveEnv, setUseActiveEnv] = useState(false)

  useEffect(() => {
    projectVoidFiles().then(setAllFiles).catch(e => setError(errorText(e)))
    activeEnvironment().then(setEnv).catch(e => setError(errorText(e)))
  }, [])

  useEffect(() => {
    setInspect(null)
    setInspectError(null)
    if (!picked.length) return
    api.inspect(picked).then(setInspect).catch(e => setInspectError(errorText(e)))
  }, [picked.join('\n')])

  const time24 = to24h(time.hour, time.minute, time.ampm)
  const when: When =
    kind === 'minutes' ? { kind, every: minutesEvery }
      : kind === 'hours' ? { kind, every: hoursEvery }
        : kind === 'daily' ? { kind, time: time24 }
          : kind === 'weekly' ? { kind, days, time: time24 }
            : { kind, expr }
  const cron = useMemo(() => { try { return toCron(when) } catch (e) { return e as Error } }, [JSON.stringify(when)])

  const savedLabel = editing ? savedEnvLabel(editing.env) : null
  const activeLabel = env ? envLabel(env.activeEnv) : null
  const envDiffers = !!editing && !!env && savedLabel !== activeLabel
  // Variables are checked against the active environment, so only block when that's the one used.
  const checksApply = !editing || !envDiffers || useActiveEnv
  const missing = inspect?.variables.filter(v => !v.hasValue) ?? []
  const untilError = until && until < today() ? 'The end date has already passed' : null
  const canSave = !saving && name.trim() && picked.length && !(cron instanceof Error) && !untilError && inspect && env && !(checksApply && missing.length)

  const toggle = (f: string) => setPicked(picked.includes(f) ? picked.filter(x => x !== f) : [...picked, f])
  const move = (i: number, by: -1 | 1) => {
    const next = [...picked]
    ;[next[i], next[i + by]] = [next[i + by], next[i]]
    setPicked(next)
  }

  async function save() {
    if (cron instanceof Error || !env) return
    setSaving(true)
    setError(null)
    try {
      await api.save({ slug: editing?.slug, name: name.trim(), files: picked, cron, until: until || null, ...env, useActiveEnv })
      onDone(true)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSaving(false)
    }
  }

  const input = 'w-full px-2 py-1 rounded text-sm bg-bg border border-border'
  const select = 'px-2 py-1 rounded text-sm bg-bg border border-border'
  const shown = allFiles.filter(f => f.toLowerCase().includes(filter.toLowerCase()))

  const timePicker = (
    <div className="flex items-center gap-1">
      <select className={select} value={time.hour} onChange={e => setTime({ ...time, hour: +e.target.value })}>
        {HOURS_12.map(h => <option key={h} value={h}>{h}</option>)}
      </select>
      <span className="text-sm">:</span>
      <select className={select} value={time.minute} onChange={e => setTime({ ...time, minute: +e.target.value })}>
        {/* Keep an off-grid minute from an existing schedule selectable. */}
        {[...new Set([...MINUTES, time.minute])].sort((a, b) => a - b).map(m => <option key={m} value={m}>{String(m).padStart(2, '0')}</option>)}
      </select>
      <select className={select} value={time.ampm} onChange={e => setTime({ ...time, ampm: e.target.value as 'AM' | 'PM' })}>
        <option>AM</option>
        <option>PM</option>
      </select>
    </div>
  )

  return (
    <div className="p-3 flex flex-col gap-2">
      <div className="text-sm font-medium">{editing ? `Edit ${editing.name}` : 'New schedule'}</div>

      <label className="text-xs text-comment">Name</label>
      <input className={input} value={name} disabled={!!editing} onChange={e => setName(e.target.value)} placeholder="weekly sync" />

      <label className="text-xs text-comment">.void files (run in this order)</label>
      {picked.map((f, i) => (
        <div key={f} className="flex items-center justify-between gap-1 text-xs">
          <span className="truncate">{i + 1}. {f}</span>
          <span className="flex gap-1">
            <Button disabled={i === 0} onClick={() => move(i, -1)}>↑</Button>
            <Button disabled={i === picked.length - 1} onClick={() => move(i, 1)}>↓</Button>
            <Button onClick={() => toggle(f)}>✕</Button>
          </span>
        </div>
      ))}
      <input className={input} value={filter} onChange={e => setFilter(e.target.value)} placeholder={allFiles.length ? `Add files — search ${allFiles.length} .void files` : 'No .void files in this project'} />
      <div className="flex flex-col border border-border rounded overflow-auto" style={{ maxHeight: 160 }}>
        {shown.map(f => (
          <label key={f} className="flex items-center gap-2 px-2 py-1 text-xs cursor-pointer hover:bg-hover">
            <input type="checkbox" checked={picked.includes(f)} onChange={() => toggle(f)} />
            <span className="truncate">{f}</span>
          </label>
        ))}
        {!shown.length && <div className="px-2 py-1"><Muted>No matching files</Muted></div>}
      </div>

      <label className="text-xs text-comment">When</label>
      <select className={input} value={kind} onChange={e => setKind(e.target.value as Kind)}>
        <option value="minutes">Every N minutes</option>
        <option value="hours">Every N hours</option>
        <option value="daily">Daily</option>
        <option value="weekly">Weekly</option>
        <option value="cron">Custom (cron)</option>
      </select>
      {kind === 'minutes' && (
        <div className="flex items-center gap-2 text-sm">
          Every
          <select className={select} value={minutesEvery} onChange={e => setMinutesEvery(+e.target.value)}>
            {MINUTE_STEPS.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
          {minutesEvery === 1 ? 'minute' : 'minutes'}
        </div>
      )}
      {kind === 'hours' && (
        <div className="flex items-center gap-2 text-sm">
          Every
          <select className={select} value={hoursEvery} onChange={e => setHoursEvery(+e.target.value)}>
            {[...new Set([...HOUR_STEPS, hoursEvery])].sort((a, b) => a - b).map(n => <option key={n} value={n}>{n}</option>)}
          </select>
          {hoursEvery === 1 ? 'hour' : 'hours'}, on the hour
        </div>
      )}
      {(kind === 'daily' || kind === 'weekly') && timePicker}
      {kind === 'weekly' && (
        <div className="flex gap-1">
          {DAYS.map((d, i) => (
            <Button key={d} primary={days.includes(i)} onClick={() => setDays(days.includes(i) ? days.filter(x => x !== i) : [...days, i])}>{d}</Button>
          ))}
        </div>
      )}
      {kind === 'cron' && <input className={`${input} font-mono`} value={expr} onChange={e => setExpr(e.target.value)} />}
      {cron instanceof Error
        ? <ErrorLine error={cron.message} />
        : <Muted>Runs {describeCron(cron).replace(/^E/, 'e').replace(/^D/, 'd')} on this computer, with Voiden open or closed, while you're logged in. A run missed while the computer is asleep happens once when it wakes.</Muted>}

      <label className="text-xs text-comment">Until (optional)</label>
      <div className="flex items-center gap-2">
        <input className={select} type="date" min={today()} value={until} onChange={e => setUntil(e.target.value)} />
        {until && <Button onClick={() => setUntil('')}>Clear</Button>}
      </div>
      {untilError ? <ErrorLine error={untilError} /> : <Muted>{until ? `Last runs on ${until}, then stops by itself.` : 'Keeps running until you pause or delete it.'}</Muted>}

      {env && !envDiffers && <Muted>Environment: {activeLabel}{editing ? '' : ' (the one active in Voiden now)'}. Values are read from the project each run.</Muted>}
      {envDiffers && (
        <div className="flex flex-col gap-1">
          <div className="text-xs" style={useActiveEnv ? WARN : undefined}>
            Environment: {useActiveEnv ? activeLabel : savedLabel} {useActiveEnv ? `(switching from ${savedLabel})` : '(saved with this schedule)'}
          </div>
          <label className="text-xs text-comment flex items-center gap-1 cursor-pointer">
            <input type="checkbox" checked={useActiveEnv} onChange={e => setUseActiveEnv(e.target.checked)} />
            Switch to {activeLabel}, the environment active in Voiden now
          </label>
          {!useActiveEnv && <Muted>The variable check below uses {activeLabel}; runs keep using {savedLabel}.</Muted>}
        </div>
      )}
      {inspectError && <ErrorLine error={inspectError} />}
      {inspect && (
        <div className="flex flex-col gap-1">
          <label className="text-xs text-comment">Uses {inspect.files.length} file{inspect.files.length === 1 ? '' : 's'} in place, including linked ones: {inspect.files.join(', ')}</label>
          {inspect.variables.map(v => (
            <div key={v.name} className="text-xs font-mono" style={v.hasValue ? undefined : WARN}>
              {v.hasValue ? '✓' : '✗'} {v.name}{v.hasValue ? '' : ' — no value in the active environment'}
            </div>
          ))}
        </div>
      )}

      <div className="flex gap-2 mt-2">
        <Button primary disabled={!canSave} onClick={save}>{saving ? 'Saving…' : editing ? 'Update' : 'Save'}</Button>
        <Button onClick={() => onDone(false)}>Cancel</Button>
      </div>
      {saving && <Muted>The first schedule sets up the Voiden runner on this computer, which takes a few seconds.</Muted>}
      <ErrorLine error={error} />
    </div>
  )
}
