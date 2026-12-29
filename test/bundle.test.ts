import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { execSync, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = (f: string) => join(root, 'dist', f)

before(() => { execSync('npm run build', { cwd: root, stdio: 'pipe' }) })

test('UI bundle uses host shims and carries the manifest', () => {
  const ui = readFileSync(dist('voiden-scheduler.js'), 'utf8')
  assert.ok(ui.startsWith('export const __voiden_bundle_version__=2;'))
  assert.match(ui, /__voiden_manifest__=\{"id":"voiden-scheduler"/)
  assert.match(ui, /__voiden_shims__/)
  assert.doesNotMatch(ui, /__SECRET_INTERNALS|react\.production/)
  // Voiden's installer rewrites every quoted bare specifier (rewriteBareImports), even inside
  // shim lookups, so the bundle must not contain these as string literals.
  assert.doesNotMatch(ui, /["'](react|react\/jsx-runtime|react-dom|react-dom\/client)["']/)
  const manifest = JSON.parse(readFileSync(dist('manifest.json'), 'utf8'))
  assert.equal(manifest.id, 'voiden-scheduler')
  assert.equal(manifest.mainProcess, true)
})

test('main bundle loads with Electron stubbed and registers its channels', async () => {
  const require = createRequire(import.meta.url)
  const Module = require('node:module')
  const userData = mkdtempSync(join(tmpdir(), 'vs-ud-'))
  const electron = { app: { getPath: () => userData } }
  const load = Module._load
  Module._load = function (req: string, ...rest: unknown[]) {
    return req === 'electron' ? electron : load.call(this, req, ...rest)
  }
  try {
    const mod = require(dist('voiden-scheduler-main.cjs'))
    const factory = mod.default ?? mod
    assert.equal(typeof factory, 'function')

    const handlers = new Map<string, (...a: unknown[]) => unknown>()
    const ctx = {
      ipc: { handle: (c: string, h: any) => handlers.set(c, h), removeHandler: (c: string) => handlers.delete(c), send: () => {} },
      env: { replaceVariables: async (t: string) => t },
      project: { getActive: async () => undefined },
    }
    const plugin = factory(ctx)
    await plugin.onload()
    assert.deepEqual([...handlers.keys()].sort(), [
      'runs:list', 'schedules:delete', 'schedules:inspect', 'schedules:list', 'schedules:pause',
      'schedules:resume', 'schedules:runNow', 'schedules:save', 'setup:status',
    ])
    try {
      assert.deepEqual(await handlers.get('setup:status')!({}), { ok: true, data: { supported: true, reason: null } })
      assert.deepEqual(await handlers.get('schedules:list')!({}), { ok: true, data: [] })
      const save = (await handlers.get('schedules:save')!({}, { name: 'x', files: ['a.void'], cron: '0 9 * * *', activeEnv: null, activeProfile: null })) as any
      assert.deepEqual(save, { ok: false, error: { message: 'Open a project in Voiden first' } })
    } finally {
      await plugin.onunload()
    }
    assert.equal(handlers.size, 0)
  } finally {
    Module._load = load
  }
})

test('the plugin writes a launcher that runs on its own', async () => {
  const require = createRequire(import.meta.url)
  const Module = require('node:module')
  const userData = mkdtempSync(join(tmpdir(), 'vs-ud-'))
  const load = Module._load
  Module._load = function (req: string, ...rest: unknown[]) {
    return req === 'electron' ? { app: { getPath: () => userData } } : load.call(this, req, ...rest)
  }
  try {
    // A fresh copy, so the bundle picks up this test's electron stub (userData dir).
    delete require.cache[dist('voiden-scheduler-main.cjs')]
    const mod = require(dist('voiden-scheduler-main.cjs'))
    const plugin = (mod.default ?? mod)({ ipc: { handle() {}, removeHandler() {}, send() {} }, env: {}, project: {} })
    await plugin.onload()
    await plugin.onunload()
  } finally {
    Module._load = load
  }
  const launcher = join(userData, 'voiden-scheduler', 'bin', 'run-job.cjs')
  const usage = spawnSync(process.execPath, [launcher, join(userData, 'missing.json')], { encoding: 'utf8' })
  assert.equal(usage.status, 2)
  assert.match(usage.stderr, /can't read job config/)

  const runDir = join(userData, 'runs')
  const runner = join(userData, 'runner.cjs')
  writeFileSync(runner, 'require("fs").writeFileSync(process.argv.at(-1), JSON.stringify({summary:{total:1,passed:1,failed:0},requests:[{file:process.cwd(),success:true}]}))')
  const config = join(userData, 'job.json')
  writeFileSync(config, JSON.stringify({ runDir, cwd: tmpdir(), command: [process.execPath, runner], remove: { files: [], before: [], after: [] } }))
  const ok = spawnSync(process.execPath, [launcher, config], { encoding: 'utf8' })
  assert.equal(ok.status, 0, ok.stderr)
  const [file] = readdirSync(runDir)
  const run = JSON.parse(readFileSync(join(runDir, file), 'utf8'))
  assert.equal(run.conclusion, 'success')
  assert.equal(realpathSync(run.result.requests[0].file), realpathSync(tmpdir()), 'runs in the project folder')
})
