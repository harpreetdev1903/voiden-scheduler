import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { orphaned, runJob } from '../src/main/runjob.ts'

const tmp = () => mkdtempSync(join(tmpdir(), 'vs-job-'))

/** A stand-in runner: writes the given report to the --output-json path, prints, and exits with code. */
function fakeRunner(report: object | null, code: number, print = ''): string[] {
  const script = join(tmp(), 'runner.mjs')
  writeFileSync(script, `
    import { writeFileSync } from 'node:fs'
    const out = process.argv[process.argv.indexOf('--output-json') + 1]
    ${report ? `writeFileSync(out, ${JSON.stringify(JSON.stringify(report))})` : ''}
    console.error(${JSON.stringify(print)})
    process.exit(${code})
  `)
  return [process.execPath, script]
}

const report = (failed: number) => ({ summary: { total: 2, passed: 2 - failed, failed }, requests: [] })
const saved = (dir: string) => readdirSync(dir).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')))

test('a passing run is saved with its report', async () => {
  const dir = tmp()
  const [cmd, ...args] = fakeRunner(report(0), 0)
  const run = await runJob(dir, cmd, args)
  assert.equal(run.status, 'done')
  assert.equal(run.conclusion, 'success')
  assert.deepEqual(run.result?.summary, { total: 2, passed: 2, failed: 0 })
  assert.equal(run.error, undefined)
  assert.deepEqual(saved(dir), [run])
  assert.deepEqual(readdirSync(dir), [`${run.runId}.json`], 'no report or tmp files left behind')
})

test('a failed assertion is a failure with the report kept', async () => {
  const [cmd, ...args] = fakeRunner(report(1), 1)
  const run = await runJob(tmp(), cmd, args)
  assert.equal(run.conclusion, 'failure')
  assert.equal(run.result?.summary.failed, 1)
})

test('a runner crash keeps the end of its output as the error', async () => {
  const [cmd, ...args] = fakeRunner(null, 2, '\x1b[31m  ✗  No .void files found\x1b[0m')
  const run = await runJob(tmp(), cmd, args)
  assert.equal(run.conclusion, 'failure')
  assert.equal(run.result, null)
  assert.equal(run.error, '✗  No .void files found')
})

test('a command that cannot start is recorded once', async () => {
  const dir = tmp()
  const run = await runJob(dir, '/nonexistent/node', [])
  assert.equal(run.conclusion, 'failure')
  assert.match(run.error!, /Could not start the runner: .*ENOENT/)
  assert.equal(saved(dir).length, 1)
})

test('a run that hangs is stopped at the timeout', async () => {
  const script = join(tmp(), 'hang.mjs')
  writeFileSync(script, 'setInterval(() => {}, 1000)')
  const run = await runJob(tmp(), process.execPath, [script], { timeoutMs: 300 })
  assert.equal(run.conclusion, 'failure')
  assert.match(run.error!, /^Stopped after/)
})

test('the runner starts in the project folder', async () => {
  const proj = tmp()
  const script = join(tmp(), 'cwd.mjs')
  writeFileSync(script, `import { writeFileSync } from 'node:fs'
    writeFileSync(process.argv[process.argv.indexOf('--output-json') + 1], JSON.stringify({ summary: { total: 1, passed: 1, failed: 0 }, requests: [{ file: process.cwd(), success: true }] }))`)
  const run = await runJob(tmp(), process.execPath, [script], { cwd: proj })
  assert.equal(realpathSync(run.result!.requests[0].file), realpathSync(proj))
})

/** A job config's removal part, with its files created, and the commands it runs recorded. */
function removable() {
  const dir = tmp()
  const files = [join(dir, 'job.plist'), join(dir, 'job.json')]
  for (const f of files) writeFileSync(f, 'x')
  const calls: string[] = []
  const exec = async (argv: string[]) => { calls.push(`${argv.join(' ')} files=${files.filter(f => existsSync(f)).length}`) }
  return { dir, files, calls, exec, remove: { files, before: [['disable', 'timer']], after: [['bootout', 'job']] } }
}

test('a job whose plugin was uninstalled removes itself instead of running', async () => {
  const { remove, exec, calls, files } = removable()
  assert.equal(await orphaned({ pluginFile: '/still-here.js', remove }, exec, () => true), false)
  assert.deepEqual(calls, [])
  assert.equal(await orphaned({ pluginFile: '/gone.js', remove }, exec, () => false), true)
  assert.deepEqual(calls, ['disable timer files=2', 'bootout job files=0'], 'before, delete files, after')
  assert.ok(files.every(f => !existsSync(f)))
  assert.equal(await orphaned({ remove }, exec, () => false), false, 'no plugin or app path → never removes')
})

test('a job past its until date removes itself instead of running', async () => {
  const { remove, exec, calls } = removable()
  assert.equal(await orphaned({ until: '2099-01-01', remove }, exec, () => true, new Date(2026, 11, 24)), false)
  assert.equal(await orphaned({ until: '2026-12-23', remove }, exec, () => true, new Date(2026, 11, 24)), true)
  assert.equal(calls.length, 2)
})

test('a job removes itself when the Voiden app itself was deleted', async () => {
  const { remove, exec, calls } = removable()
  const job = { pluginFile: '/plugin.js', appFile: '/Applications/Voiden.app/Contents/MacOS/Voiden', remove }
  assert.equal(await orphaned(job, exec, () => true), false, 'both present')
  assert.equal(await orphaned(job, exec, p => p === '/plugin.js'), true, 'plugin still there, app gone')
  assert.equal(calls.length, 2)
})
