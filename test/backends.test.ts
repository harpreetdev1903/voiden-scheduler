import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildUnits, onCalendar, systemd } from '../src/main/systemd.ts'
import { buildTask, buildTriggers, taskScheduler } from '../src/main/taskscheduler.ts'

const tmp = () => mkdtempSync(join(tmpdir(), 'vs-be-'))
const job = { slug: 'weekly-sync', name: 'Weekly 100% sync', args: ['/usr/bin/node', '/d/run job.cjs', '/d/jobs/weekly-sync.json'], cron: '0 9 * * 1', log: '/d/logs/weekly-sync.log' }

test('cron → systemd OnCalendar', () => {
  assert.equal(onCalendar('* * * * *'), '*-*-* *:*:00')
  assert.equal(onCalendar('*/15 * * * *'), '*-*-* *:0,15,30,45:00')
  assert.equal(onCalendar('0 */6 * * *'), '*-*-* 0,6,12,18:0:00')
  assert.equal(onCalendar('30 21 * * *'), '*-*-* 21:30:00')
  assert.equal(onCalendar('0 9 * * 1,3,5'), 'Mon,Wed,Fri *-*-* 9:0:00')
  assert.equal(onCalendar('0 9 * * 7'), 'Sun *-*-* 9:0:00')
  assert.equal(onCalendar('0 9 1,15 6 *'), '*-6-1,15 9:0:00')
})

test('systemd units quote arguments and escape specifiers', () => {
  const { service, timer } = buildUnits({ ...job, args: [...job.args, 'a"b$c\\d'] })
  assert.match(service, /^Description=Voiden schedule: Weekly 100%% sync$/m)
  assert.match(service, /^Type=oneshot$/m)
  assert.equal(service.match(/^ExecStart=(.*)$/m)![1], '"/usr/bin/node" "/d/run job.cjs" "/d/jobs/weekly-sync.json" "a\\"b$$c\\\\d"')
  assert.match(service, /^StandardOutput=append:\/d\/logs\/weekly-sync\.log$/m)
  assert.match(timer, /^OnCalendar=Mon \*-\*-\* 9:0:00$/m)
  assert.match(timer, /^Persistent=true$/m)
  assert.match(timer, /^WantedBy=timers\.target$/m)
  assert.throws(() => buildUnits({ ...job, name: 'two\nlines' }), /Line breaks/)
})

test('systemd backend: enable on load, disable and delete on unload', async () => {
  const dir = tmp()
  const calls: string[] = []
  const be = systemd(dir, async (bin, args) => { calls.push([bin, ...args].join(' ')) })
  for (const [p, c] of Object.entries(be.files(job))) writeFileSync(p, c)
  assert.deepEqual(be.installed(), ['weekly-sync'])
  await be.load('weekly-sync')
  await be.start('weekly-sync')
  await be.unload('weekly-sync')
  assert.deepEqual(calls, [
    'systemctl --user daemon-reload',
    'systemctl --user enable app.voiden.scheduler.weekly-sync.timer',
    'systemctl --user restart app.voiden.scheduler.weekly-sync.timer',
    'systemctl --user start --no-block app.voiden.scheduler.weekly-sync.service',
    'systemctl --user disable --now app.voiden.scheduler.weekly-sync.timer',
    'systemctl --user stop app.voiden.scheduler.weekly-sync.service',
    'systemctl --user daemon-reload',
  ])
  assert.deepEqual(be.installed(), [])
  assert.ok(!existsSync(join(dir, 'app.voiden.scheduler.weekly-sync.service')))
})

const triggers = (cron: string) => [...buildTriggers(cron, new Date(2026, 11, 25)).matchAll(/<CalendarTrigger>(.*?)<\/CalendarTrigger>/g)].map(m => m[1])

test('cron → Task Scheduler triggers', () => {
  assert.deepEqual(triggers('0 9 * * *'), ['<StartBoundary>2026-12-25T09:00:00</StartBoundary><ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay>'])
  // Evenly spaced times are one repeating trigger.
  assert.deepEqual(triggers('*/15 * * * *'), ['<StartBoundary>2026-12-25T00:00:00</StartBoundary><Repetition><Interval>PT15M</Interval><Duration>PT23H46M</Duration><StopAtDurationEnd>true</StopAtDurationEnd></Repetition><ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay>'])
  assert.match(triggers('* * * * *')[0], /<Interval>PT1M<\/Interval><Duration>PT24H<\/Duration>/)
  assert.match(triggers('0 */6 * * *')[0], /T00:00:00.*<Interval>PT6H<\/Interval><Duration>PT18H1M<\/Duration>/)
  assert.match(triggers('*/30 8-9 * * 1-5')[0], /T08:00:00.*<Interval>PT30M<\/Interval><Duration>PT1H31M<\/Duration>.*<ScheduleByWeek><WeeksInterval>1<\/WeeksInterval><DaysOfWeek><Monday \/><Tuesday \/><Wednesday \/><Thursday \/><Friday \/><\/DaysOfWeek>/)
  // Uneven times get one trigger each.
  assert.deepEqual(triggers('0 9,10,17 * * *').map(t => t.slice(0, 50)), [
    '<StartBoundary>2026-12-25T09:00:00</StartBoundary>',
    '<StartBoundary>2026-12-25T10:00:00</StartBoundary>',
    '<StartBoundary>2026-12-25T17:00:00</StartBoundary>',
  ].map(t => t.slice(0, 50)))
  assert.match(triggers('0 9 1,15 * *')[0], /<ScheduleByMonth><DaysOfMonth><Day>1<\/Day><Day>15<\/Day><\/DaysOfMonth><Months><January \/>.*<December \/><\/Months>/)
  assert.match(triggers('0 9 * 6 1')[0], /<ScheduleByMonthDayOfWeek>.*<Week>Last<\/Week>.*<Monday \/>.*<Months><June \/><\/Months>/)
  assert.throws(() => buildTriggers('0,7,9 1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17 * * *'), /too many run times for Windows/)
})

test('task XML: quoted command, no overlap, catch-up, logged-in only', () => {
  const xml = buildTask({ ...job, args: ['C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\a b\\run-job.cjs', 'C:\\Users\\a b\\jobs\\weekly-sync.json'] })
  assert.match(xml, /<Command>"C:\\Program Files\\nodejs\\node\.exe"<\/Command>/)
  assert.match(xml, /<Arguments>"C:\\Users\\a b\\run-job\.cjs" "C:\\Users\\a b\\jobs\\weekly-sync\.json"<\/Arguments>/)
  assert.match(xml, /<MultipleInstancesPolicy>IgnoreNew<\/MultipleInstancesPolicy>/)
  assert.match(xml, /<StartWhenAvailable>true<\/StartWhenAvailable>/)
  assert.match(xml, /<LogonType>InteractiveToken<\/LogonType>/)
  assert.match(xml, /Voiden schedule: Weekly 100% sync/)
  assert.throws(() => buildTask({ ...job, args: ['C:\\node.exe', 'C:\\dir\\'] }), /Can't pass this path/)
})

test('Task Scheduler backend: loads UTF-16 XML into its own folder, deletes on unload', async () => {
  const dir = tmp()
  const calls: string[] = []
  let loaded = ''
  const be = taskScheduler(dir, async (bin, args) => {
    calls.push([bin, ...args.map(a => (a.startsWith(dir) ? '<tmp>' : a))].join(' '))
    if (args[0] === '/Create') loaded = readFileSync(args[4], 'utf16le')
  })
  for (const [p, c] of Object.entries(be.files(job))) writeFileSync(p, c)
  assert.deepEqual(be.installed(), ['weekly-sync'])
  await be.load('weekly-sync')
  assert.ok(loaded.startsWith('\ufeff<?xml version="1.0" encoding="UTF-16"?>'))
  await be.start('weekly-sync')
  await be.unload('weekly-sync')
  assert.deepEqual(calls, [
    'schtasks /Create /TN \\Voiden Scheduler\\weekly-sync /XML <tmp> /F',
    'schtasks /Run /TN \\Voiden Scheduler\\weekly-sync',
    'schtasks /Delete /TN \\Voiden Scheduler\\weekly-sync /F',
  ])
  assert.deepEqual(be.installed(), [], 'xml and temp file gone')
})
