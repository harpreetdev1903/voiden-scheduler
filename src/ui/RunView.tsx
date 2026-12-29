import { useState, type ReactNode } from 'react'
import type { SavedRun } from '../shared/types.ts'
import { Button, ERROR, Muted } from './ui.tsx'

const pretty = (v: unknown): string => {
  if (typeof v !== 'string') return JSON.stringify(v, null, 2)
  try { return JSON.stringify(JSON.parse(v), null, 2) } catch { return v }
}

function Headers({ headers }: { headers?: Record<string, string> }) {
  const entries = Object.entries(headers ?? {})
  if (!entries.length) return <Muted>None</Muted>
  return (
    <div className="flex flex-col text-xs font-mono">
      {entries.map(([k, v]) => <div key={k} className="truncate" title={`${k}: ${v}`}><span className="text-comment">{k}:</span> {v}</div>)}
    </div>
  )
}

const Body = ({ body }: { body: unknown }) =>
  body == null || body === '' ? <Muted>Empty</Muted> : <pre className="text-xs font-mono whitespace-pre-wrap overflow-auto">{pretty(body)}</pre>

type Req = {
  file: string; success: boolean; method?: string; url?: string; status?: number; statusText?: string; durationMs?: number
  requestHeaders?: Record<string, string>; requestBody?: string; responseHeaders?: Record<string, string>; body?: unknown; error?: string
  reportEntries?: Array<{ type: string; passed?: boolean; message: string }>; assertions?: Array<{ passed: boolean; message: string }>
}

const SECTIONS = ['Request headers', 'Request body (payload)', 'Response headers', 'Response body'] as const
type SectionName = (typeof SECTIONS)[number]
// What's open when a request is first expanded: the two bodies, not the header lists.
const DEFAULT_OPEN: SectionName[] = ['Request body (payload)', 'Response body']

function Toggle({ open, onClick, children }: { open: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1 cursor-pointer text-xs text-comment hover:bg-hover rounded px-2 py-1" onClick={onClick}>
      <span>{open ? '▾' : '▸'}</span>{children}
    </div>
  )
}

export function RunView({ name, run }: { name: string; run: SavedRun }) {
  const r = run.result
  const requests = (r?.requests ?? []) as Req[]
  const took = run.finishedAt ? `${((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000).toFixed(1)} s` : null

  // Failed requests start expanded (that's usually what you came to look at); a single request too.
  const [cards, setCards] = useState<Set<number>>(() => new Set(requests.flatMap((q, i) => (!q.success || requests.length === 1 ? [i] : []))))
  const [sections, setSections] = useState<Record<string, boolean>>({})
  const sectionOpen = (i: number, s: SectionName) => sections[`${i}:${s}`] ?? DEFAULT_OPEN.includes(s)
  const toggleCard = (i: number) => { const next = new Set(cards); next.has(i) ? next.delete(i) : next.add(i); setCards(next) }
  const toggleSection = (i: number, s: SectionName) => setSections({ ...sections, [`${i}:${s}`]: !sectionOpen(i, s) })

  function expandAll() {
    setCards(new Set(requests.map((_, i) => i)))
    setSections(Object.fromEntries(requests.flatMap((_, i) => SECTIONS.map(s => [`${i}:${s}`, true]))))
  }

  return (
    <div className="p-3 flex flex-col gap-2 h-full overflow-auto">
      <div className="text-sm font-medium">
        {run.conclusion === 'success' ? '✅' : '❌'} {name} · {new Date(run.startedAt).toLocaleString()}
      </div>
      {r && (
        <div className="text-xs text-comment">
          {r.summary.passed}/{r.summary.total} requests passed{took ? ` · ${took}` : ''}
        </div>
      )}
      {run.error && <pre className="text-xs font-mono whitespace-pre-wrap" style={ERROR}>{run.error}</pre>}
      <Muted>Tokens, API keys, cookies and passwords are hidden by the runner before results are saved.</Muted>
      {requests.length > 1 && (
        <div className="flex gap-1">
          <Button onClick={expandAll}>Expand all</Button>
          <Button onClick={() => setCards(new Set())}>Collapse all</Button>
        </div>
      )}

      {requests.map((q, i) => {
        // Runner result fields (@voiden/executors RunResult + runner reportEntries); older runners used `assertions`.
        const assertions = q.reportEntries?.length
          ? q.reportEntries.filter(e => e.type === 'assertion') as Array<{ passed: boolean; message: string }>
          : q.assertions ?? []
        const open = cards.has(i)
        const content: Record<SectionName, ReactNode> = {
          'Request headers': <Headers headers={q.requestHeaders} />,
          'Request body (payload)': <Body body={q.requestBody} />,
          'Response headers': <Headers headers={q.responseHeaders} />,
          'Response body': <Body body={q.body} />,
        }
        return (
          <div key={i} className="border border-border rounded flex flex-col">
            <div className="flex items-center justify-between gap-2 text-sm cursor-pointer hover:bg-hover rounded p-3" onClick={() => toggleCard(i)}>
              <span className="truncate">{open ? '▾' : '▸'} {q.success ? '✅' : '❌'} {q.method ? `${q.method} ` : ''}{q.url ?? q.file}</span>
              <span className="text-xs text-comment whitespace-pre-wrap">
                {q.status != null ? `${q.status}${q.statusText ? ` ${q.statusText}` : ''} · ` : ''}{q.durationMs != null ? `${Math.round(Number(q.durationMs))} ms` : ''}
              </span>
            </div>
            {open && (
              <div className="flex flex-col gap-1 px-3 pb-3">
                <Muted>{q.file}</Muted>
                {q.error && <div className="text-xs" style={ERROR}>{q.error}</div>}
                {assertions.map((a, j) => (
                  <div key={j} className="text-xs" style={a.passed ? undefined : ERROR}>{a.passed ? '✓' : '✗'} {a.message}</div>
                ))}
                {SECTIONS.map(s => (
                  <div key={s} className="flex flex-col">
                    <Toggle open={sectionOpen(i, s)} onClick={() => toggleSection(i, s)}>{s}</Toggle>
                    {sectionOpen(i, s) && <div className="px-2 pb-1">{content[s]}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
