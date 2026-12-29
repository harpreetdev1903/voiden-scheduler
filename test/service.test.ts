import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createService, inspectFile, scheduleEnv } from '../src/main/service.ts'
import type { Backend } from '../src/main/backend.ts'
import { launchd } from '../src/main/launchd.ts'

const linked = (p: string) => `\`\`\`void\ntype: linkedFile\nattrs:\n  originalFile: ${p}\n\`\`\`\n`
const tmp = (p: string) => mkdtempSync(join(tmpdir(), p))

function project() {
  const dir = tmp('vs-proj-')
  mkdirSync(join(dir, 'requests'))
  mkdirSync(join(dir, 'shared'))
  writeFileSync(join(dir, 'requests/sync.void'), `GET {{BASE_URL}}/sync\n${linked('shared/auth.void')}`)
  writeFileSync(join(dir, 'shared/auth.void'), 'Authorization: Bearer {{API_KEY}}\n')
  return dir
}

const svcDataDir = (svc: { runsDir: string }) => join(svc.runsDir, '..')

/** The real launchd backend's files, with load/unload/start recorded instead of run. */
function recording(agentsDir: string, calls: string[], load?: Backend['load']): Backend {
  const real = launchd(agentsDir, 501, async () => {})
  return {
    ...real,
    load: load ?? (async slug => { calls.push(`load app.voiden.scheduler.${slug} ${existsSync(join(agentsDir, `app.voiden.scheduler.${slug}.plist`))}`) }),
    unload: async slug => { calls.push(`unload app.voiden.scheduler.${slug}`); await real.unload(slug) },
    start: async slug => { calls.push(`start app.voiden.scheduler.${slug}`) },
  }
}

function setup() {
  const calls: string[] = []
  const dataDir = tmp('vs-data-')
  const agentsDir = tmp('vs-agents-')
  const runtime = { node: '/usr/local/bin/node', path: '/usr/local/bin:/usr/bin:/bin', runner: '/r/index.js', launcher: '/d/bin/run-job.cjs' }
  const svc = createService({ dataDir, backend: recording(agentsDir, calls), runtime: async () => runtime })
  return { svc, calls, dataDir, agentsDir, proj: project(), runtime }
}

const configOf = (dataDir: string, slug: string) => JSON.parse(readFileSync(join(dataDir, 'jobs', `${slug}.json`), 'utf8'))

const input = (proj: string, extra = {}) => ({
  name: 'Weekly Sync', files: ['requests/sync.void'], projectPath: proj, cron: '0 9 * * 1', activeEnv: 'staging', activeProfile: null, ...extra,
})
const plistOf = (agentsDir: string, slug: string) => readFileSync(join(agentsDir, `app.voiden.scheduler.${slug}.plist`), 'utf8')

test('save writes a job that runs the file in place with the active environment', async () => {
  const { svc, calls, agentsDir, proj, dataDir } = setup()
  const s = await svc.save(input(proj))
  assert.equal(s.slug, 'weekly-sync')
  assert.deepEqual(s.env, { profile: 'default', environment: 'staging', envFile: null })
  assert.deepEqual(calls, ['load app.voiden.scheduler.weekly-sync true'])

  const plist = plistOf(agentsDir, 'weekly-sync')
  const args = [...plist.matchAll(/<string>([^<]*)<\/string>/g)].map(m => m[1])
  assert.deepEqual(args.slice(1, 4), ['/usr/local/bin/node', '/d/bin/run-job.cjs', join(dataDir, 'jobs', 'weekly-sync.json')])
  assert.match(plist, /<dict><key>Minute<\/key><integer>0<\/integer><key>Hour<\/key><integer>9<\/integer><key>Weekday<\/key><integer>1<\/integer><\/dict>/)
  assert.deepEqual(configOf(dataDir, 'weekly-sync'), {
    runDir: join(dataDir, 'runs', 'weekly-sync'),
    cwd: proj,
    path: '/usr/local/bin:/usr/bin:/bin',
    command: ['/usr/local/bin/node', '/r/index.js', 'run', 'requests/sync.void', '--profile', 'default', '--environment', 'staging', '--no-session', '--fail-on-error'],
    remove: {
      files: [join(agentsDir, 'app.voiden.scheduler.weekly-sync.plist'), join(dataDir, 'jobs', 'weekly-sync.json')],
      before: [],
      after: [['/bin/launchctl', 'bootout', 'gui/501/app.voiden.scheduler.weekly-sync']],
    },
  })
  assert.deepEqual(svc.list(), [s])
})

test('the plist is valid for launchd', { skip: process.platform !== 'darwin' }, async () => {
  const { svc, agentsDir, proj } = setup()
  await svc.save(input(proj, { name: 'a & <b>', cron: '*/30 8-9 * * 1-5' }))
  const { execFileSync } = await import('node:child_process')
  execFileSync('/usr/bin/plutil', ['-lint', join(agentsDir, 'app.voiden.scheduler.a-b.plist')])
})

test('jobs carry the plugin and app paths so they can remove themselves after an uninstall', async () => {
  const dataDir = tmp('vs-data-'), agentsDir = tmp('vs-agents-'), proj = project()
  const svc = createService({
    dataDir,
    backend: recording(agentsDir, []),
    runtime: async () => ({ node: '/n', path: '/usr/bin', runner: '/r.js', launcher: '/l.cjs', plugin: '/Plugins/voiden-scheduler/main-process.js', app: '/Applications/Voiden.app/Contents/MacOS/Voiden' }),
  })
  await svc.save(input(proj))
  const config = configOf(dataDir, 'weekly-sync')
  assert.equal(config.pluginFile, '/Plugins/voiden-scheduler/main-process.js')
  assert.equal(config.appFile, '/Applications/Voiden.app/Contents/MacOS/Voiden')
})

test('environment choices map to runner flags', () => {
  assert.deepEqual(scheduleEnv(null, null), { profile: null, environment: null, envFile: null })
  assert.deepEqual(scheduleEnv('eu', 'staging'), { profile: 'staging', environment: 'eu', envFile: null })
  assert.deepEqual(scheduleEnv('/p/.env.dev', null), { profile: null, environment: null, envFile: '/p/.env.dev' })
  assert.throws(() => scheduleEnv('x', 'Bad Name'), /profile/)
})

test('save rejects duplicates, missing files and bad cron, and stores nothing', async () => {
  const { svc, calls, proj } = setup()
  await svc.save(input(proj))
  await assert.rejects(svc.save(input(proj)), /already exists/)
  await assert.rejects(svc.save(input(proj, { name: 'x', files: ['nope.void'] })), /File not found: nope\.void/)
  writeFileSync(join(proj, 'requests/broken.void'), linked('shared/gone.void'))
  await assert.rejects(svc.save(input(proj, { name: 'y', files: ['requests/broken.void'] })), /Linked file not found: shared\/gone\.void/)
  await assert.rejects(svc.save(input(proj, { name: 'z', cron: '0 9 1 * 1' })), /weekday/)
  assert.equal(svc.list().length, 1)
  assert.equal(calls.length, 1)
})

test('editing keeps the slug and paused state', async () => {
  const { svc, calls, proj, agentsDir } = setup()
  await svc.save(input(proj))
  await svc.pause('weekly-sync')
  const s = await svc.save(input(proj, { slug: 'weekly-sync', cron: '0 10 * * *' }))
  assert.equal(s.paused, true)
  assert.equal(svc.list()[0].cron, '0 10 * * *')
  assert.ok(!existsSync(join(agentsDir, 'app.voiden.scheduler.weekly-sync.plist')), 'paused schedules have no job')
  assert.deepEqual(calls.slice(-1), ['unload app.voiden.scheduler.weekly-sync'])
  await assert.rejects(svc.save(input(proj, { slug: 'other' })), /No schedule named/)
})

test('pause, resume, run now and delete', async () => {
  const { svc, calls, proj, agentsDir, dataDir } = setup()
  await svc.save(input(proj))
  await svc.pause('weekly-sync')
  await assert.rejects(svc.runNow('weekly-sync'), /Resume/)
  await svc.resume('weekly-sync')
  assert.equal(svc.list()[0].paused, false)
  await svc.runNow('weekly-sync')
  mkdirSync(join(dataDir, 'runs', 'weekly-sync'), { recursive: true })
  await svc.remove('weekly-sync')
  assert.deepEqual(calls, [
    'load app.voiden.scheduler.weekly-sync true',
    'unload app.voiden.scheduler.weekly-sync',
    'load app.voiden.scheduler.weekly-sync true',
    'start app.voiden.scheduler.weekly-sync',
    'unload app.voiden.scheduler.weekly-sync',
  ])
  assert.deepEqual(svc.list(), [])
  assert.ok(!existsSync(join(agentsDir, 'app.voiden.scheduler.weekly-sync.plist')))
  assert.ok(!existsSync(join(dataDir, 'runs', 'weekly-sync')))
  assert.ok(!existsSync(join(dataDir, 'jobs', 'weekly-sync.json')))
})

test('runs are read newest first and unreadable files are skipped', async () => {
  const { svc, dataDir } = setup()
  writeFileSync(join(dataDir, 'schedules.json'), JSON.stringify([{ slug: 'a' }]))
  const dir = join(dataDir, 'runs', 'a')
  mkdirSync(dir, { recursive: true })
  for (const id of ['900', '1000', '20']) writeFileSync(join(dir, `${id}.json`), JSON.stringify({ runId: id, status: 'done' }))
  writeFileSync(join(dir, '5.json'), '{half')
  writeFileSync(join(dir, '6.json.tmp'), '{}')
  assert.deepEqual(svc.runs('a').map(r => r.runId), ['1000', '900', '20'])
  assert.throws(() => svc.runs('missing'), /No schedule named/)
})

test('reconcile rewrites changed jobs, leaves matching ones, removes orphans', async () => {
  const { svc, calls, proj, agentsDir, runtime } = setup()
  await svc.save(input(proj))
  await svc.save(input(proj, { name: 'other' }))
  writeFileSync(join(agentsDir, 'app.voiden.scheduler.gone.plist'), 'x')
  writeFileSync(join(agentsDir, 'com.someone.else.plist'), 'x')
  calls.length = 0

  await svc.reconcile()
  assert.deepEqual(calls, ['unload app.voiden.scheduler.gone'])
  assert.ok(existsSync(join(agentsDir, 'com.someone.else.plist')), 'never touches other jobs')

  calls.length = 0
  runtime.node = '/opt/homebrew/bin/node'
  await svc.reconcile()
  assert.deepEqual(calls.sort(), ['load app.voiden.scheduler.other true', 'load app.voiden.scheduler.weekly-sync true'])
  assert.match(plistOf(agentsDir, 'other'), /\/opt\/homebrew\/bin\/node/)
})

test('inspectFile lists files and whether variables have values, never the values', async () => {
  const proj = project()
  const out = await inspectFile(proj, ['requests/sync.void'], async v => (v === 'BASE_URL' ? 'https://api.test' : undefined))
  assert.deepEqual(out, {
    files: ['requests/sync.void', 'shared/auth.void'],
    variables: [{ name: 'API_KEY', hasValue: false }, { name: 'BASE_URL', hasValue: true }],
  })
})

test('actions refuse names that are not an existing schedule, and touch no files', async () => {
  const { svc, dataDir, proj } = setup()
  await svc.save(input(proj))
  const victim = join(dataDir, '..', `victim-${Date.now()}`)
  mkdirSync(victim)
  writeFileSync(join(victim, 'keep.txt'), 'x')
  const rel = `../../${victim.split('/').pop()}`
  for (const bad of [rel, '../x', 'a/b', '', '.', 'Weekly Sync', 'nope']) {
    await assert.rejects(svc.remove(bad), /No schedule named/, `remove(${JSON.stringify(bad)})`)
    await assert.rejects(svc.pause(bad), /No schedule named/)
    await assert.rejects(svc.resume(bad), /No schedule named/)
    await assert.rejects(svc.runNow(bad), /No schedule named/)
    assert.throws(() => svc.runs(bad), /No schedule named/)
  }
  assert.ok(existsSync(join(victim, 'keep.txt')), 'nothing outside the schedule was deleted')
  assert.equal(svc.list().length, 1)
})

test('editing keeps the saved environment unless asked to switch', async () => {
  const { svc, proj } = setup()
  await svc.save(input(proj, { activeEnv: 'staging' }))
  const kept = await svc.save(input(proj, { slug: 'weekly-sync', cron: '0 10 * * *', activeEnv: 'production', useActiveEnv: false }))
  assert.equal(kept.env.environment, 'staging')
  const switched = await svc.save(input(proj, { slug: 'weekly-sync', activeEnv: 'production', useActiveEnv: true }))
  assert.equal(switched.env.environment, 'production')
})

test('a failed edit puts the previous job back', async () => {
  const { svc, proj, agentsDir, calls } = setup()
  await svc.save(input(proj))
  const before = plistOf(agentsDir, 'weekly-sync')
  let fail = true
  const flaky = createService({
    dataDir: join(agentsDir, '..', 'unused'),
    backend: recording(agentsDir, calls, async slug => { if (fail) { fail = false; throw new Error('launchd said no') } calls.push(`reload app.voiden.scheduler.${slug}`) }),
    runtime: async () => ({ node: '/usr/local/bin/node', path: '/usr/bin', runner: '/r/index.js', launcher: '/d/bin/run-job.cjs' }),
  })
  // Same agents dir and a store that knows the schedule, so the edit replaces a live job.
  const store = join(agentsDir, '..', 'unused')
  mkdirSync(store, { recursive: true })
  writeFileSync(join(store, 'schedules.json'), JSON.stringify(svc.list()))
  await assert.rejects(flaky.save(input(proj, { slug: 'weekly-sync', cron: '0 10 * * *' })), /launchd said no/)
  assert.equal(plistOf(agentsDir, 'weekly-sync'), before, 'old plist restored')
  assert.deepEqual(calls.slice(-1), ['reload app.voiden.scheduler.weekly-sync'], 'old job loaded again')
  assert.equal(flaky.list()[0].cron, '0 9 * * 1', 'stored schedule unchanged')
})

test('a schedule can run several files in the chosen order', async () => {
  const { svc, proj, agentsDir } = setup()
  writeFileSync(join(proj, 'requests/login.void'), 'POST /login\n')
  const s = await svc.save(input(proj, { files: ['requests/login.void', 'requests/sync.void'] }))
  assert.deepEqual(s.files, ['requests/login.void', 'requests/sync.void'])
  assert.deepEqual(configOf(svcDataDir(svc), 'weekly-sync').command.slice(2, 5), ['run', 'requests/login.void', 'requests/sync.void'])
  await assert.rejects(svc.save(input(proj, { name: 'none', files: [] })), /Pick at least one file/)
  await assert.rejects(svc.save(input(proj, { name: 'dup', files: ['requests/sync.void', 'requests/sync.void'] })), /more than once/)
})

test('schedules saved before multi-file support still load', async () => {
  const { svc, dataDir } = setup()
  writeFileSync(join(dataDir, 'schedules.json'), JSON.stringify([{ slug: 'old', name: 'old', cron: '0 9 * * *', file: 'a.void', projectPath: '/p', env: { profile: null, environment: null, envFile: null }, paused: false }]))
  assert.deepEqual(svc.list()[0].files, ['a.void'])
  assert.equal(svc.list()[0].until, null)
})

test('until: validated on save, ended schedules lose their job and refuse Run now', async () => {
  const { svc, proj, agentsDir, calls } = setup()
  await assert.rejects(svc.save(input(proj, { until: '2001-01-01' })), /already passed/)
  await assert.rejects(svc.save(input(proj, { until: '24/12/2099' })), /YYYY-MM-DD/)
  const s = await svc.save(input(proj, { until: '2099-01-31' }))
  assert.equal(s.until, '2099-01-31')
  assert.equal(configOf(svcDataDir(svc), 'weekly-sync').until, '2099-01-31')
  // Pretend the date passed: reconcile removes the job but keeps the schedule.
  writeFileSync(join(svcDataDir(svc), 'schedules.json'), JSON.stringify(svc.list().map(x => ({ ...x, until: '2001-01-01' }))))
  await svc.reconcile()
  assert.ok(!existsSync(join(agentsDir, 'app.voiden.scheduler.weekly-sync.plist')))
  assert.equal(svc.list().length, 1)
  assert.equal(calls.at(-1), 'unload app.voiden.scheduler.weekly-sync')
  await assert.rejects(svc.runNow('weekly-sync'), /ended on 2001-01-01/)
  await assert.rejects(svc.resume('weekly-sync'), /ended on 2001-01-01/)
})
